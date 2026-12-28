import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import pg from 'pg';
import { FIXED_SERVER_CONFIG } from './fixedConfig.js';
import {
  checkGatewayHealth,
  createGatewayExecutor,
  ensureGatewaySchema,
  getGatewayPoolMetricsSnapshot,
  isGatewayConfigured,
  resetGatewayClientStateForTesting
} from './gatewayDb.js';
import { SCHEMA_SQL } from './schemaSql.js';

const require = createRequire(import.meta.url);
const crmCore = require('./coreBridge.cjs');

const { Pool } = pg;

export interface QueryResultRow {
  [column: string]: any;
}

export interface QueryResult<T extends QueryResultRow = any> {
  rows: T[];
  rowCount: number | null;
}

export interface DbClient {
  query<T extends QueryResultRow = any>(text: string, params?: any[]): Promise<QueryResult<T>>;
}

export interface DbExecutor extends DbClient {
  withTransaction<T>(fn: (client: DbClient) => Promise<T>): Promise<T>;
}

interface SlowQueryEntry {
  query: string;
  durationMs: number;
  at: string;
  source: 'app_tracker';
}

export interface AsyncSemaphore {
  readonly maxConcurrent: number;
  readonly activeCount: number;
  readonly pendingCount: number;
  run<T>(fn: () => Promise<T>): Promise<T>;
}

export function createAsyncSemaphore(maxConcurrent: number): AsyncSemaphore {
  const limit = Math.max(1, Math.floor(Number(maxConcurrent) || 1));
  let active = 0;
  const waiters: Array<() => void> = [];

  const acquire = (): Promise<void> => {
    if (active < limit) {
      active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      waiters.push(() => {
        active += 1;
        resolve();
      });
    });
  };

  const release = (): void => {
    active = Math.max(0, active - 1);
    const next = waiters.shift();
    if (next) next();
  };

  return {
    get maxConcurrent() {
      return limit;
    },
    get activeCount() {
      return active;
    },
    get pendingCount() {
      return waiters.length;
    },
    async run<T>(fn: () => Promise<T>): Promise<T> {
      await acquire();
      try {
        return await fn();
      } finally {
        release();
      }
    }
  };
}

export async function runBoundedPromises<const T extends readonly (() => Promise<any>)[]>(
  tasks: T,
  maxConcurrent?: number
): Promise<{ -readonly [K in keyof T]: T[K] extends () => Promise<infer R> ? R : never }>;
export async function runBoundedPromises<T>(
  tasks: Array<() => Promise<T>>,
  maxConcurrent?: number
): Promise<T[]>;
export async function runBoundedPromises<T>(
  tasks: Array<() => Promise<T>>,
  maxConcurrent = 3
): Promise<T[]> {
  if (!Array.isArray(tasks) || tasks.length === 0) return [];
  const limit = Math.max(1, Math.min(tasks.length, Math.floor(Number(maxConcurrent) || 3)));
  const results: T[] = new Array(tasks.length);
  let nextIdx = 0;

  const workers = Array.from({ length: limit }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= tasks.length) break;
      results[idx] = await tasks[idx]();
    }
  });
  await Promise.all(workers);
  return results;
}

export function isIdempotentReadSql(sql: string): boolean {
  const clean = String(sql || '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .trim();
  if (!/^(?:SELECT|WITH)\b/i.test(clean)) return false;
  if (/\b(?:INSERT\s+INTO|UPDATE\s+|DELETE\s+FROM|CREATE\s+|ALTER\s+|DROP\s+|TRUNCATE\s+|FOR\s+UPDATE|pg_advisory_|setval)\b/i.test(clean)) {
    return false;
  }
  return true;
}

export function isPoolExhaustionError(err: unknown): boolean {
  const e = err as any;
  const code = String(e?.code || '').trim().toUpperCase();
  const msg = String(e?.message || err || '');
  if (code === '53300') return true;
  return /max_client_conn|too many clients|sorry, too many clients already|remaining connection slots|timeout exceeded when trying to connect/i.test(
    msg
  );
}

export function isTransientPgError(err: unknown): boolean {
  const e = err as any;
  const code = String(e?.code || '').trim().toUpperCase();
  const msg = String(e?.message || err || '');
  if (isPoolExhaustionError(err)) return true;
  if (
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'EPIPE' ||
    code === 'ECONNREFUSED' ||
    code === '08000' ||
    code === '08001' ||
    code === '08003' ||
    code === '08006' ||
    code === '57P01' ||
    code === '57P02' ||
    code === '57P03' ||
    code === '40001'
  ) {
    return true;
  }
  return /Connection terminated unexpectedly|Client has encountered a connection error|ECONNRESET|ETIMEDOUT|EPIPE|socket hang up/i.test(
    msg
  );
}

function redactSqlForLog(sql: string): string {
  return String(sql || '')
    .replace(/\s+/g, ' ')
    .replace(/'(?:''|[^'])*'/g, `'***'`)
    .replace(/postgres(?:ql)?:\/\/[^\s'"`]+/gi, 'postgresql://***REDACTED***')
    .trim()
    .slice(0, 200);
}

interface GlobalPgPoolState {
  pool: pg.Pool | null;
  poolConnKey: string;
  executor: DbExecutor | null;
  schemaInitialized: boolean;
  schemaInitPromise: Promise<void> | null;
  poolCreatedCount: number;
  activeQueries: number;
  activeTransactions: number;
  totalQueriesExecuted: number;
  totalQueryDurationMs: number;
  maxQueryTimeMs: number;
  concurrentRequests: number;
  peakConcurrentRequests: number;
  failedRequests: number;
  timeoutCount: number;
  slowQueriesCount: number;
  retriedQueriesCount: number;
  recentSlowQueries: SlowQueryEntry[];
  querySemaphore: AsyncSemaphore | null;
  querySemaphoreLimit: number;
  heavySemaphore: AsyncSemaphore | null;
  heavySemaphoreLimit: number;
  poolErrorsCount: number;
  lastPoolError: string;
  lastPoolErrorAt: string;
  sqlErrorsCount: number;
  lastSqlError: string;
  lastSqlErrorCode: string;
  lastSqlErrorQuery: string;
  lastSqlErrorAt: string;
  connectionErrorsCount: number;
  lastConnectionErrorAt: string;
  transactionFailures: number;
  poolRecoveryCount: number;
  connectionAcquisitionTimeouts: number;
  activeAcquisitionTimeouts: number;
  consecutiveHealthyQueriesSinceAcqTimeout: number;
  lastAcquisitionTimeoutAt: string;
  poolExhaustionCount: number;
  lastPoolExhaustionAt: string;
  lastQueryAt: string;
}

const PG_POOL_SINGLETON_SYMBOL = Symbol.for('rental_gate.pg_pool_singleton_v1');

function getPgSingletonState(): GlobalPgPoolState {
  const g = globalThis as Record<PropertyKey, any>;
  if (!g[PG_POOL_SINGLETON_SYMBOL]) {
    g[PG_POOL_SINGLETON_SYMBOL] = {
      pool: null,
      poolConnKey: '',
      executor: null,
      schemaInitialized: false,
      schemaInitPromise: null,
      poolCreatedCount: 0,
      activeQueries: 0,
      activeTransactions: 0,
      totalQueriesExecuted: 0,
      totalQueryDurationMs: 0,
      maxQueryTimeMs: 0,
      concurrentRequests: 0,
      peakConcurrentRequests: 0,
      failedRequests: 0,
      timeoutCount: 0,
      slowQueriesCount: 0,
      retriedQueriesCount: 0,
      recentSlowQueries: [],
      querySemaphore: null,
      querySemaphoreLimit: 0,
      heavySemaphore: null,
      heavySemaphoreLimit: 0,
      poolErrorsCount: 0,
      lastPoolError: '',
      lastPoolErrorAt: '',
      sqlErrorsCount: 0,
      lastSqlError: '',
      lastSqlErrorCode: '',
      lastSqlErrorQuery: '',
      lastSqlErrorAt: '',
      connectionErrorsCount: 0,
      lastConnectionErrorAt: '',
      transactionFailures: 0,
      poolRecoveryCount: 0,
      connectionAcquisitionTimeouts: 0,
      activeAcquisitionTimeouts: 0,
      consecutiveHealthyQueriesSinceAcqTimeout: 0,
      lastAcquisitionTimeoutAt: '',
      poolExhaustionCount: 0,
      lastPoolExhaustionAt: '',
      lastQueryAt: ''
    } satisfies GlobalPgPoolState;
  }
  const s = g[PG_POOL_SINGLETON_SYMBOL] as GlobalPgPoolState;
  // Backfill newer telemetry fields if symbol already initialized across hot reload
  if (typeof s.totalQueryDurationMs !== 'number') s.totalQueryDurationMs = 0;
  if (typeof s.maxQueryTimeMs !== 'number') s.maxQueryTimeMs = 0;
  if (typeof s.concurrentRequests !== 'number') s.concurrentRequests = 0;
  if (typeof s.peakConcurrentRequests !== 'number') s.peakConcurrentRequests = 0;
  if (typeof s.failedRequests !== 'number') s.failedRequests = 0;
  if (typeof s.timeoutCount !== 'number') s.timeoutCount = 0;
  if (typeof s.slowQueriesCount !== 'number') s.slowQueriesCount = 0;
  if (typeof s.retriedQueriesCount !== 'number') s.retriedQueriesCount = 0;
  if (typeof s.sqlErrorsCount !== 'number') s.sqlErrorsCount = 0;
  if (typeof s.lastSqlError !== 'string') s.lastSqlError = '';
  if (typeof s.lastSqlErrorCode !== 'string') s.lastSqlErrorCode = '';
  if (typeof s.lastSqlErrorQuery !== 'string') s.lastSqlErrorQuery = '';
  if (typeof s.lastSqlErrorAt !== 'string') s.lastSqlErrorAt = '';
  if (typeof s.connectionErrorsCount !== 'number') s.connectionErrorsCount = 0;
  if (typeof s.lastConnectionErrorAt !== 'string') s.lastConnectionErrorAt = '';
  if (typeof s.transactionFailures !== 'number') s.transactionFailures = 0;
  if (typeof s.poolRecoveryCount !== 'number') s.poolRecoveryCount = 0;
  if (typeof s.activeAcquisitionTimeouts !== 'number') s.activeAcquisitionTimeouts = 0;
  if (typeof s.consecutiveHealthyQueriesSinceAcqTimeout !== 'number') s.consecutiveHealthyQueriesSinceAcqTimeout = 0;
  if (!Array.isArray(s.recentSlowQueries)) s.recentSlowQueries = [];
  return s;
}

function hashConnectionKey(connectionString: string): string {
  if (!connectionString) return '';
  return crypto.createHash('sha256').update(connectionString, 'utf8').digest('hex').slice(0, 16);
}

function redactPgErrorMessage(raw: unknown): string {
  return String(raw instanceof Error ? raw.message : raw || 'UNKNOWN_PG_ERROR')
    .replace(/postgres(?:ql)?:\/\/[^\s'"`]+/gi, 'postgresql://***REDACTED***')
    .slice(0, 220);
}

const FATAL_PG_RECOVERY_CODES = new Set(['57P01', '57P02', '57P03']);
const CONNECTION_PG_ERROR_CODES = new Set(['08000', '08001', '08003', '08004', '08006', '53300', '57P01', '57P02', '57P03']);

function isConnectionPgError(err: any, phase: 'idle' | 'connect' | 'query'): boolean {
  if (phase === 'connect') return true;
  const code = String(err?.code || '').toUpperCase();
  if (CONNECTION_PG_ERROR_CODES.has(code)) return true;
  const msg = String(err?.message || err || '');
  return /max_client_conn|too many clients|connection timeout|timeout exceeded when trying to connect|ECONNRESET|ECONNREFUSED|EPIPE|socket hang up|Connection terminated|getaddrinfo/i.test(msg);
}

function isSqlPgError(err: any, phase: 'idle' | 'connect' | 'query'): boolean {
  if (phase !== 'query') return false;
  if (isConnectionPgError(err, phase)) return false;
  const code = String(err?.code || '').toUpperCase();
  if (/^(?:42|22|23|25|0A|XX)/.test(code)) return true;
  const msg = String(err?.message || err || '');
  return /could not determine data type of parameter|inconsistent types deduced|syntax error|column .* does not exist|relation .* does not exist|violates .* constraint|invalid input syntax|there is no parameter \$\d+/i.test(msg);
}

function recordPgPoolError(state: GlobalPgPoolState, err: any, phase: 'idle' | 'connect' | 'query', sql = ''): void {
  const msg = redactPgErrorMessage(err);
  const code = String(err?.code || '');
  const nowIso = new Date().toISOString();
  const isConn = isConnectionPgError(err, phase);
  const isSql = isSqlPgError(err, phase);
  const sqlSnippet = sql ? redactSqlForLog(sql) : '';

  if (err && typeof err === 'object' && sqlSnippet && !(err as any).pgSqlSnippet) {
    try {
      (err as any).pgSqlSnippet = sqlSnippet;
    } catch {
      // Ignore frozen error objects
    }
  }

  if (isSql) {
    state.sqlErrorsCount += 1;
    state.lastSqlError = msg;
    state.lastSqlErrorCode = code || 'SQL_ERROR';
    state.lastSqlErrorQuery = sqlSnippet;
    state.lastSqlErrorAt = nowIso;
    if (sqlSnippet) {
      console.error(JSON.stringify({
        level: 'error',
        ts: nowIso,
        context: 'pg_query',
        action: 'sql_error',
        pgCode: code || 'SQL_ERROR',
        message: msg,
        sql: sqlSnippet
      }));
    }
  }

  // Only record actual pool / transport / connection errors under poolErrorsCount & lastPoolError
  if (phase !== 'query' || isConn) {
    state.poolErrorsCount += 1;
    state.lastPoolError = msg;
    state.lastPoolErrorAt = nowIso;
  }

  const isTimeoutErr = /timeout|ETIMEDOUT|Query read timeout|statement timeout/i.test(`${msg} ${code}`);
  if (isTimeoutErr) {
    state.timeoutCount += 1;
  }

  if (isConn) {
    state.connectionErrorsCount += 1;
    state.lastConnectionErrorAt = nowIso;
  }

  const isAcqTimeout =
    phase === 'connect' ||
    /max_client_conn|too many clients|connection timeout|timeout exceeded when trying to connect|ETIMEDOUT|53300/i.test(
      `${msg} ${code}`
    );
  if (isAcqTimeout) {
    state.connectionAcquisitionTimeouts += 1;
    state.activeAcquisitionTimeouts += 1;
    state.consecutiveHealthyQueriesSinceAcqTimeout = 0;
    state.lastAcquisitionTimeoutAt = nowIso;
    state.poolExhaustionCount += 1;
    state.lastPoolExhaustionAt = nowIso;
  }
}

function recordQueryTiming(state: GlobalPgPoolState, sql: string, durationMs: number, ok: boolean): void {
  const dur = Math.max(0, Math.round(durationMs));
  state.totalQueryDurationMs += dur;
  if (dur > state.maxQueryTimeMs) {
    state.maxQueryTimeMs = dur;
  }
  if (ok) {
    const waitingNow = Number((state.pool as any)?.waitingCount ?? 0);
    if (state.activeAcquisitionTimeouts > 0 && waitingNow === 0) {
      state.consecutiveHealthyQueriesSinceAcqTimeout += 1;
      if (state.consecutiveHealthyQueriesSinceAcqTimeout >= 3) {
        state.activeAcquisitionTimeouts = 0;
      }
    }
  } else {
    state.failedRequests += 1;
  }
  const slowThreshold = parsePositiveIntEnv('PG_SLOW_QUERY_MS') ?? 500;
  if (dur >= slowThreshold) {
    state.slowQueriesCount += 1;
    state.recentSlowQueries.unshift({
      query: redactSqlForLog(sql),
      durationMs: dur,
      at: new Date().toISOString(),
      source: 'app_tracker'
    });
    if (state.recentSlowQueries.length > 20) {
      state.recentSlowQueries.length = 20;
    }
  }
}

export type DatabaseTransportMode = 'pg' | 'gateway' | 'none';

const UNSUPPORTED_STARTUP_PARAMS = new Set([
  'statement_timeout',
  'lock_timeout',
  'idle_in_transaction_session_timeout'
]);

export function sanitizePostgresConnectionString(rawUrl: string): string {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (UNSUPPORTED_STARTUP_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
    const rawOptions = parsed.searchParams.get('options');
    if (rawOptions) {
      // Strip -c statement_timeout=... / --statement_timeout=... from PG options startup string
      const cleanedOptions = rawOptions
        .replace(/(?:^|\s+)(?:-c\s*|--)(?:statement_timeout|lock_timeout|idle_in_transaction_session_timeout)(?:\s*=\s*|\s+)\S+/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (cleanedOptions) {
        parsed.searchParams.set('options', cleanedOptions);
      } else {
        parsed.searchParams.delete('options');
      }
    }
    return parsed.toString();
  } catch {
    return clean;
  }
}

export function isSupabaseApproved(): boolean {
  return String(process.env.PG_ALLOW_SUPABASE ?? '1').trim() !== '0';
}

export function isSupabaseHostUrl(rawUrl: string): boolean {
  const clean = String(rawUrl || '').trim();
  if (!clean) return false;
  try {
    const parsed = new URL(clean);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'supabase.co' ||
      host === 'supabase.com' ||
      host.endsWith('.supabase.co') ||
      host.endsWith('.supabase.com')
    );
  } catch {
    return /(?:^|[@./])supabase\.(?:co|com)(?:[:/?#]|$)/i.test(clean);
  }
}

function selectPreferredPostgresUrl(candidates: Array<string | undefined>): string {
  for (const raw of candidates) {
    const sanitized = sanitizePostgresConnectionString(String(raw || '').trim());
    if (!sanitized) continue;
    return sanitized;
  }
  return '';
}

export function getDatabaseUrl(): string {
  // Primary Neon PostgreSQL URL ONLY — NEVER silently fall back to Supabase.
  return selectPreferredPostgresUrl([
    process.env.DATABASE_URL,
    process.env.NEON_DATABASE_URL,
    FIXED_SERVER_CONFIG.databaseUrl
  ]);
}

export function getDirectDatabaseUrl(): string {
  return selectPreferredPostgresUrl([
    process.env.DIRECT_DATABASE_URL,
    process.env.DIRECT_URL,
    process.env.POSTGRES_URL_NON_POOLING,
    process.env.LAYERBASE_DIRECT_DATABASE_URL,
    getDatabaseUrl()
  ]);
}

export function getDatabaseTransportMode(): DatabaseTransportMode {
  const forced = String(process.env.DB_TRANSPORT || '').trim().toLowerCase();
  if (forced === 'gateway') {
    return isGatewayConfigured() ? 'gateway' : 'none';
  }
  if (forced === 'pg' || forced === 'postgres' || forced === 'direct') {
    return getDatabaseUrl() ? 'pg' : 'none';
  }
  if (getDatabaseUrl()) {
    return 'pg';
  }
  if (isGatewayConfigured()) {
    return 'gateway';
  }
  return 'none';
}

export function isDatabaseConfigured(): boolean {
  return getDatabaseTransportMode() !== 'none';
}

export function shouldUseSsl(connectionString: string): boolean {
  const lower = String(connectionString || '').toLowerCase();
  if (lower.includes('sslmode=disable') || process.env.PGSSLMODE === 'disable') {
    return false;
  }
  if (lower.includes('localhost') || lower.includes('127.0.0.1')) {
    return lower.includes('sslmode=require');
  }
  return true;
}

export interface BuildPoolConfigOptions {
  isServerless?: boolean;
  maxPoolSize?: number;
  idleTimeoutMillis?: number;
  connectionTimeoutMillis?: number;
  queryTimeoutMs?: number;
  maxUses?: number;
}

function parsePositiveIntEnv(...keys: string[]): number | undefined {
  for (const k of keys) {
    const raw = process.env[k];
    if (raw === undefined || raw === null || String(raw).trim() === '') continue;
    const n = Math.floor(Number(raw));
    if (Number.isFinite(n) && n > 0) return n;
  }
  return undefined;
}

function isServerlessRuntime(): boolean {
  return process.env.VERCEL === '1' || Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
}

function isPoolerConnectionString(connectionString: string): boolean {
  return /(?:-pooler\.|pgbouncer=true|pooler\.|pooler=true|:(?:6432|6543)(?:\/|\?|$))/i.test(String(connectionString || ''));
}

export function getDatabaseProviderInfo(connectionString?: string): {
  provider: string;
  label: string;
  pooler: boolean;
  serverless: boolean;
} {
  const serverless = isServerlessRuntime();
  if (getDatabaseTransportMode() === 'gateway') {
    return { provider: 'gateway', label: 'PostgreSQL Gateway', pooler: false, serverless };
  }
  const urlStr = String(connectionString !== undefined ? connectionString : getDatabaseUrl()).trim();
  const forced = String(process.env.PG_PROVIDER || '').trim().toLowerCase();
  const pooler = isPoolerConnectionString(urlStr);
  if (forced === 'supabase' || isSupabaseHostUrl(urlStr)) {
    return { provider: 'supabase', label: 'Supabase PostgreSQL', pooler, serverless };
  }
  if (forced === 'layerbase' || /layerbase\.dev|layerbase\.com/i.test(urlStr)) {
    return { provider: 'layerbase', label: 'Layerbase Cloud PostgreSQL', pooler, serverless };
  }
  if (forced === 'neon' || /neon\.tech/i.test(urlStr)) {
    return { provider: 'neon', label: 'Neon PostgreSQL', pooler, serverless };
  }
  return { provider: urlStr ? 'postgresql' : 'unconfigured', label: urlStr ? 'PostgreSQL' : 'غير مهيأ', pooler, serverless };
}

function getPoolQuerySemaphore(state: GlobalPgPoolState): AsyncSemaphore {
  const maxPool = Math.max(1, Math.min(25, parsePositiveIntEnv('PG_POOL_MAX') ?? 3));
  const limit = Math.max(1, Math.min(25, parsePositiveIntEnv('PG_QUERY_CONCURRENCY') ?? maxPool));
  if (!state.querySemaphore || state.querySemaphoreLimit !== limit) {
    state.querySemaphore = createAsyncSemaphore(limit);
    state.querySemaphoreLimit = limit;
  }
  return state.querySemaphore;
}

function getHeavyQuerySemaphore(state: GlobalPgPoolState): AsyncSemaphore {
  const limit = Math.max(1, Math.min(4, parsePositiveIntEnv('PG_HEAVY_CONCURRENCY') ?? 2));
  if (!state.heavySemaphore || state.heavySemaphoreLimit !== limit) {
    state.heavySemaphore = createAsyncSemaphore(limit);
    state.heavySemaphoreLimit = limit;
  }
  return state.heavySemaphore;
}

export async function runWithHeavyQueryQueue<T>(fn: () => Promise<T>): Promise<T> {
  const state = getPgSingletonState();
  return getHeavyQuerySemaphore(state).run(fn);
}

export function getRecentSlowQueries(): SlowQueryEntry[] {
  return [...getPgSingletonState().recentSlowQueries];
}

export function buildPgPoolConfig(
  connectionString: string,
  opts: BuildPoolConfigOptions = {}
): pg.PoolConfig {
  const sanitized = sanitizePostgresConnectionString(connectionString);
  const envMax = parsePositiveIntEnv('PG_POOL_MAX');
  const max =
    opts.maxPoolSize ??
    Math.max(1, Math.min(25, envMax ?? 4));
  const idleTimeoutMillis =
    opts.idleTimeoutMillis ?? (parsePositiveIntEnv('PG_IDLE_TIMEOUT_MS') ?? 15000);
  const connectionTimeoutMillis =
    opts.connectionTimeoutMillis ?? (parsePositiveIntEnv('PG_CONN_TIMEOUT_MS') ?? 15000);
  // Use client-side query_timeout (never startup parameter statement_timeout) for Neon serverless & pooler compatibility
  const query_timeout =
    opts.queryTimeoutMs ??
    (parsePositiveIntEnv('PG_QUERY_TIMEOUT_MS', 'PG_STATEMENT_TIMEOUT_MS') ?? 30000);
  const maxUses =
    opts.maxUses ?? (parsePositiveIntEnv('PG_POOL_MAX_USES') ?? 7500);

  return {
    connectionString: sanitized,
    ssl: shouldUseSsl(sanitized) ? { rejectUnauthorized: false } : undefined,
    max,
    idleTimeoutMillis,
    connectionTimeoutMillis,
    query_timeout,
    maxUses,
    allowExitOnIdle: true
  };
}

const foreignProbeSemaphore = createAsyncSemaphore(1);

export async function testDatabaseConnection(connectionString: string): Promise<{ ok: true }> {
  const raw = String(connectionString || '').trim();
  const clean = sanitizePostgresConnectionString(raw);
  if (!clean || !/^postgres(ql)?:\/\//i.test(clean)) {
    throw new Error('VALIDATION_ERROR: صيغة رابط قاعدة بيانات PostgreSQL غير صالحة (يجب أن يبدأ بـ postgresql://).');
  }
  if (/(\[|%5B)(?:YOUR-DATABASE-PASSWORD|YOUR_PASSWORD|PASSWORD)(\]|%5D)/i.test(raw) || /(\[|%5B)(?:YOUR-DATABASE-PASSWORD|YOUR_PASSWORD|PASSWORD)(\]|%5D)/i.test(clean)) {
    throw new Error('VALIDATION_ERROR: يرجى استبدال [YOUR-DATABASE-PASSWORD] بكلمة مرور قاعدة البيانات الفعلية قبل الاختبار أو الترحيل.');
  }
  const state = getPgSingletonState();
  const cleanKey = hashConnectionKey(clean);
  if (state.pool && state.poolConnKey === cleanKey && !(state.pool as any).ending) {
    const sem = getPoolQuerySemaphore(state);
    try {
      await sem.run(async () => {
        await state.pool!.query('SELECT 1 AS ok');
      });
      return { ok: true };
    } catch (err: any) {
      recordPgPoolError(state, err, 'query');
      throw new Error(`DATABASE_CONNECTION_ERROR: تعذر الاتصال بقاعدة بيانات PostgreSQL (${redactPgErrorMessage(err).slice(0, 180)}).`);
    }
  }
  return foreignProbeSemaphore.run(async () => {
    const testPool = new Pool(
      buildPgPoolConfig(clean, {
        maxPoolSize: 1,
        idleTimeoutMillis: 2000,
        connectionTimeoutMillis: 8000,
        queryTimeoutMs: 8000
      })
    );
    testPool.on('error', () => {
      // Prevent unhandled EventEmitter errors on temporary probe pools
    });
    try {
      await testPool.query('SELECT 1 AS ok');
      return { ok: true };
    } catch (err: any) {
      throw new Error(`DATABASE_CONNECTION_ERROR: تعذر الاتصال بقاعدة بيانات PostgreSQL (${redactPgErrorMessage(err).slice(0, 180)}).`);
    } finally {
      await testPool.end().catch(() => undefined);
    }
  });
}

export async function closePool(): Promise<void> {
  const state = getPgSingletonState();
  if (state.pool) {
    const oldPool = state.pool;
    state.pool = null;
    state.poolConnKey = '';
    state.executor = null;
    await oldPool.end().catch(() => undefined);
  }
}

export async function resetPoolForReconfig(nextDatabaseUrl?: string): Promise<void> {
  const state = getPgSingletonState();
  await closePool();
  state.schemaInitialized = false;
  state.schemaInitPromise = null;
  if (nextDatabaseUrl !== undefined) {
    const clean = sanitizePostgresConnectionString(nextDatabaseUrl);
    FIXED_SERVER_CONFIG.databaseUrl = clean;
    if (clean) process.env.DATABASE_URL = clean;
    else delete process.env.DATABASE_URL;
  }
}

function recycleStaleSingletonPool(state: GlobalPgPoolState, brokenPool: pg.Pool): void {
  if (state.pool !== brokenPool) return;
  state.pool = null;
  state.poolConnKey = '';
  state.poolRecoveryCount += 1;
  if (!(brokenPool as any).ending) {
    void brokenPool.end().catch(() => undefined);
  }
}

export function getPool(): pg.Pool {
  const state = getPgSingletonState();
  const connectionString = getDatabaseUrl();
  if (!connectionString) {
    throw new Error('DATABASE_UNCONFIGURED: متغير DATABASE_URL غير مضبوط في بيئة الخادم.');
  }
  const nextKey = hashConnectionKey(connectionString);
  if (state.pool && state.poolConnKey === nextKey && !(state.pool as any).ending) {
    return state.pool;
  }
  if (state.pool) {
    const stalePool = state.pool;
    state.pool = null;
    state.poolConnKey = '';
    void stalePool.end().catch(() => undefined);
  }
  const pool = new Pool(buildPgPoolConfig(connectionString));
  state.poolCreatedCount += 1;
  pool.on('error', (err) => {
    recordPgPoolError(state, err, 'idle');
    console.error('PostgreSQL pool idle error:', redactPgErrorMessage(err));
    const code = String((err as any)?.code || '').toUpperCase();
    if (state.pool === pool && ((pool as any).ending || FATAL_PG_RECOVERY_CODES.has(code))) {
      recycleStaleSingletonPool(state, pool);
    }
  });
  state.pool = pool;
  state.poolConnKey = nextKey;
  return state.pool;
}

export interface PoolMetricsSnapshot {
  initialized: boolean;
  configured: boolean;
  totalCount: number;
  idleCount: number;
  waitingCount: number;
  activeQueries: number;
  activeTransactions: number;
  totalQueriesExecuted: number;
  maxPoolSize: number;
  idleTimeoutMs: number;
  connectionTimeoutMs: number;
  queryTimeoutMs: number;
  maxUses: number;
  queryConcurrencyLimit: number;
  heavyConcurrencyLimit: number;
  semaphorePending: number;
  heavyQueuePending: number;
  avgQueryTimeMs: number;
  maxQueryTimeMs: number;
  concurrentRequests: number;
  peakConcurrentRequests: number;
  failedRequests: number;
  timeoutCount: number;
  slowQueriesCount: number;
  retriedQueriesCount: number;
  slowQueryThresholdMs: number;
  provider: string;
  providerLabel: string;
  poolCreatedCount: number;
  poolErrorsCount: number;
  lastPoolError: string;
  lastPoolErrorAt: string;
  sqlErrorsCount: number;
  lastSqlError: string;
  lastSqlErrorCode: string;
  lastSqlErrorQuery: string;
  lastSqlErrorAt: string;
  connectionErrorsCount: number;
  lastConnectionErrorAt: string;
  transactionFailures: number;
  poolRecoveryCount: number;
  connectionAcquisitionTimeouts: number;
  activeAcquisitionTimeouts: number;
  lastAcquisitionTimeoutAt: string;
  poolExhausted: boolean;
  poolExhaustionCount: number;
  lastPoolExhaustionAt: string;
  poolUtilizationPct: number;
  poolNearLimit: boolean;
  poolerDetected: boolean;
  serverlessMode: boolean;
  concurrencyFormulaNote: string;
}

export function getPoolMetrics(): PoolMetricsSnapshot {
  const state = getPgSingletonState();
  const serverlessMode = isServerlessRuntime();
  const maxPoolSize = Math.max(1, Math.min(25, parsePositiveIntEnv('PG_POOL_MAX') ?? 3));
  const idleTimeoutMs = parsePositiveIntEnv('PG_IDLE_TIMEOUT_MS') ?? 10000;
  const connectionTimeoutMs = parsePositiveIntEnv('PG_CONN_TIMEOUT_MS') ?? 10000;
  const queryTimeoutMs = parsePositiveIntEnv('PG_QUERY_TIMEOUT_MS', 'PG_STATEMENT_TIMEOUT_MS') ?? 30000;
  const maxUses = parsePositiveIntEnv('PG_POOL_MAX_USES') ?? 7500;
  const slowQueryThresholdMs = parsePositiveIntEnv('PG_SLOW_QUERY_MS') ?? 500;
  const querySem = getPoolQuerySemaphore(state);
  const heavySem = getHeavyQuerySemaphore(state);
  const providerInfo = getDatabaseProviderInfo();
  const poolerDetected = providerInfo.pooler;
  const avgQueryTimeMs =
    state.totalQueriesExecuted > 0
      ? Math.round((state.totalQueryDurationMs / state.totalQueriesExecuted) * 10) / 10
      : 0;
  const concurrencyFormulaNote =
    `PG_POOL_MAX=${maxPoolSize} · Concurrency=${querySem.maxConcurrent} · HeavyQueue=${heavySem.maxConcurrent} · maxUses=${maxUses} · idleTimeout=${idleTimeoutMs}ms · queryTimeout=${queryTimeoutMs}ms (${providerInfo.label}).`;

  if (getDatabaseTransportMode() === 'gateway') {
    const gw = getGatewayPoolMetricsSnapshot();
    const gwActive = Math.max(0, Number(gw.totalCount || 0) - Number(gw.idleCount || 0));
    const gwUtilPct = gw.maxPoolSize > 0 ? Math.min(100, Math.round((gwActive / gw.maxPoolSize) * 100)) : 0;
    return {
      ...gw,
      activeQueries: 0,
      activeTransactions: 0,
      totalQueriesExecuted: 0,
      idleTimeoutMs,
      connectionTimeoutMs,
      queryTimeoutMs,
      maxUses,
      queryConcurrencyLimit: querySem.maxConcurrent,
      heavyConcurrencyLimit: heavySem.maxConcurrent,
      semaphorePending: 0,
      heavyQueuePending: 0,
      avgQueryTimeMs: 0,
      maxQueryTimeMs: 0,
      concurrentRequests: 0,
      peakConcurrentRequests: 0,
      failedRequests: 0,
      timeoutCount: 0,
      slowQueriesCount: 0,
      retriedQueriesCount: 0,
      slowQueryThresholdMs,
      provider: providerInfo.provider,
      providerLabel: providerInfo.label,
      poolCreatedCount: gw.initialized ? 1 : 0,
      poolErrorsCount: 0,
      lastPoolError: '',
      lastPoolErrorAt: '',
      sqlErrorsCount: 0,
      lastSqlError: '',
      lastSqlErrorCode: '',
      lastSqlErrorQuery: '',
      lastSqlErrorAt: '',
      connectionErrorsCount: 0,
      lastConnectionErrorAt: '',
      transactionFailures: 0,
      poolRecoveryCount: 0,
      connectionAcquisitionTimeouts: 0,
      activeAcquisitionTimeouts: 0,
      lastAcquisitionTimeoutAt: '',
      poolExhausted: Boolean(gw.waitingCount > 0 && gw.totalCount >= gw.maxPoolSize),
      poolExhaustionCount: 0,
      lastPoolExhaustionAt: '',
      poolUtilizationPct: gwUtilPct,
      poolNearLimit: Boolean(gw.waitingCount > 0 || (gw.maxPoolSize > 4 && gwUtilPct >= 80)),
      poolerDetected: false,
      serverlessMode,
      concurrencyFormulaNote
    };
  }
  const pool = state.pool;
  const totalCount = pool ? Number((pool as any).totalCount ?? 0) : 0;
  const idleCount = pool ? Number((pool as any).idleCount ?? 0) : 0;
  const waitingCount = pool ? Number((pool as any).waitingCount ?? 0) : 0;
  const activeCheckedOut = Math.max(0, totalCount - idleCount);
  const poolUtilizationPct = maxPoolSize > 0 ? Math.min(100, Math.round((activeCheckedOut / maxPoolSize) * 100)) : 0;
  const lastTimeoutMs = state.lastAcquisitionTimeoutAt ? Date.parse(state.lastAcquisitionTimeoutAt) : 0;
  const cooldownExpired = !lastTimeoutMs || (Date.now() - lastTimeoutMs > 120_000);
  if (state.activeAcquisitionTimeouts > 0 && cooldownExpired && waitingCount === 0 && activeCheckedOut < maxPoolSize) {
    state.activeAcquisitionTimeouts = 0;
  }
  const poolExhausted = Boolean(
    (pool && maxPoolSize > 0 && totalCount >= maxPoolSize && waitingCount >= maxPoolSize * 2) ||
      (state.activeAcquisitionTimeouts > 0 && waitingCount > 0)
  );
  const poolNearLimit = Boolean(
    poolExhausted ||
      waitingCount > 0 ||
      (state.activeAcquisitionTimeouts > 0 && poolUtilizationPct >= 80) ||
      (maxPoolSize > 4 && poolUtilizationPct >= 80)
  );

  return {
    initialized: Boolean(pool),
    configured: isDatabaseConfigured(),
    totalCount,
    idleCount,
    waitingCount,
    activeQueries: state.activeQueries,
    activeTransactions: state.activeTransactions,
    totalQueriesExecuted: state.totalQueriesExecuted,
    maxPoolSize,
    idleTimeoutMs,
    connectionTimeoutMs,
    queryTimeoutMs,
    maxUses,
    queryConcurrencyLimit: querySem.maxConcurrent,
    heavyConcurrencyLimit: heavySem.maxConcurrent,
    semaphorePending: querySem.pendingCount,
    heavyQueuePending: heavySem.pendingCount,
    avgQueryTimeMs,
    maxQueryTimeMs: state.maxQueryTimeMs,
    concurrentRequests: state.concurrentRequests,
    peakConcurrentRequests: state.peakConcurrentRequests,
    failedRequests: state.failedRequests,
    timeoutCount: state.timeoutCount,
    slowQueriesCount: state.slowQueriesCount,
    retriedQueriesCount: state.retriedQueriesCount,
    slowQueryThresholdMs,
    provider: providerInfo.provider,
    providerLabel: providerInfo.label,
    poolCreatedCount: state.poolCreatedCount,
    poolErrorsCount: state.poolErrorsCount,
    lastPoolError: state.lastPoolError,
    lastPoolErrorAt: state.lastPoolErrorAt,
    sqlErrorsCount: state.sqlErrorsCount,
    lastSqlError: state.lastSqlError,
    lastSqlErrorCode: state.lastSqlErrorCode,
    lastSqlErrorQuery: state.lastSqlErrorQuery,
    lastSqlErrorAt: state.lastSqlErrorAt,
    connectionErrorsCount: state.connectionErrorsCount,
    lastConnectionErrorAt: state.lastConnectionErrorAt,
    transactionFailures: state.transactionFailures,
    poolRecoveryCount: state.poolRecoveryCount,
    connectionAcquisitionTimeouts: state.connectionAcquisitionTimeouts,
    activeAcquisitionTimeouts: state.activeAcquisitionTimeouts,
    lastAcquisitionTimeoutAt: state.lastAcquisitionTimeoutAt,
    poolExhausted,
    poolExhaustionCount: state.poolExhaustionCount,
    lastPoolExhaustionAt: state.lastPoolExhaustionAt,
    poolUtilizationPct,
    poolNearLimit,
    poolerDetected,
    serverlessMode,
    concurrencyFormulaNote
  };
}

const activeTxClients = new WeakSet<object>();
const nonTxClients = new WeakSet<object>();

export function markActiveTxClient(client: DbClient | null | undefined): void {
  if (client && typeof client === 'object') {
    activeTxClients.add(client);
  }
}

export function unmarkActiveTxClient(client: DbClient | null | undefined): void {
  if (client && typeof client === 'object') {
    activeTxClients.delete(client);
  }
}

export function isActiveTxClient(client: DbClient | null | undefined): boolean {
  if (!client || typeof client !== 'object') return false;
  return activeTxClients.has(client);
}

export function markNonTxClient(client: DbClient | DbExecutor | null | undefined): void {
  if (client && typeof client === 'object') {
    nonTxClients.add(client);
  }
}

function isKnownNonTxClient(client: DbClient | null | undefined): boolean {
  if (!client || typeof client !== 'object') return false;
  if (activeTxClients.has(client)) return false;
  if (nonTxClients.has(client)) return true;
  if (typeof (client as any).withTransaction === 'function') return true;
  if (typeof (client as any).connect === 'function') return true;
  return false;
}

function isSavepointControlSql(text: string): boolean {
  return /^\s*(SAVEPOINT|RELEASE\s+SAVEPOINT|ROLLBACK\s+TO\s+SAVEPOINT|ROLLBACK|COMMIT)\b/i.test(String(text || ''));
}

export async function runWithSavepoint<T>(
  client: DbClient,
  label: string,
  fn: () => Promise<T>,
  fallback?: T
): Promise<T> {
  if (isKnownNonTxClient(client)) {
    try {
      return await fn();
    } catch (err) {
      if (arguments.length >= 4) {
        return fallback as T;
      }
      throw err;
    }
  }

  const safeSp = `sp_${String(label || 'step').replace(/[^a-zA-Z0-9_]/g, '_')}`;
  let hasSavepoint = false;
  try {
    await client.query(`SAVEPOINT ${safeSp}`);
    hasSavepoint = true;
  } catch (spErr: any) {
    // 25P01 = SAVEPOINT can only be used in transaction blocks (safe to execute directly).
    // 25P02 = current transaction is ALREADY aborted — never swallow with fallback or mask the root error.
    if (String(spErr?.code || '') === '25P02' || /TRANSACTION_ABORTED/i.test(String(spErr?.message || ''))) {
      throw spErr;
    }
    hasSavepoint = false;
  }

  try {
    const out = await fn();
    if (hasSavepoint) {
      await client.query(`RELEASE SAVEPOINT ${safeSp}`).catch(() => undefined);
    }
    return out;
  } catch (err) {
    if (hasSavepoint) {
      try {
        await client.query(`ROLLBACK TO SAVEPOINT ${safeSp}`);
      } catch (rbSpErr: any) {
        // Savepoint rollback failed — transaction cannot safely proceed with fallback
        throw rbSpErr || err;
      }
    }
    if (arguments.length >= 4) {
      return fallback as T;
    }
    throw err;
  }
}

function createExecutorFromPoolResolver(
  resolvePool: () => pg.Pool,
  telemetryState: GlobalPgPoolState | null
): DbExecutor {
  const localSem = telemetryState ? null : createAsyncSemaphore(3);

  const runDirectQueryWithRetry = async <T extends QueryResultRow = any>(
    pool: pg.Pool,
    text: string,
    params?: any[]
  ): Promise<{ rows: T[]; rowCount: number | null }> => {
    const canRetry = isIdempotentReadSql(text);
    const maxRetries = canRetry ? Math.min(3, parsePositiveIntEnv('PG_READ_RETRY_MAX') ?? 2) : 0;
    let attempt = 0;
    while (true) {
      try {
        const res = await pool.query<T>(text, params);
        return { rows: res.rows, rowCount: res.rowCount };
      } catch (err: any) {
        if (canRetry && attempt < maxRetries && isTransientPgError(err)) {
          attempt += 1;
          if (telemetryState) {
            telemetryState.retriedQueriesCount += 1;
          }
          const baseDelay = isPoolExhaustionError(err) ? 120 : 70;
          const delayMs = baseDelay * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 50);
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }
        throw err;
      }
    }
  };

  const execObj: DbExecutor = {
    async query<T extends QueryResultRow = any>(text: string, params?: any[]): Promise<QueryResult<T>> {
      const pool = resolvePool();
      const sem = telemetryState ? getPoolQuerySemaphore(telemetryState) : localSem!;
      if (telemetryState) {
        telemetryState.concurrentRequests += 1;
        if (telemetryState.concurrentRequests > telemetryState.peakConcurrentRequests) {
          telemetryState.peakConcurrentRequests = telemetryState.concurrentRequests;
        }
      }
      try {
        return await sem.run(async () => {
          const startedMs = Date.now();
          if (telemetryState) {
            telemetryState.activeQueries += 1;
            telemetryState.totalQueriesExecuted += 1;
            telemetryState.lastQueryAt = new Date().toISOString();
          }
          let succeeded = false;
          try {
            const res = await runDirectQueryWithRetry<T>(pool, text, params);
            succeeded = true;
            return res;
          } catch (err: any) {
            if (telemetryState) {
              recordPgPoolError(telemetryState, err, 'query', text);
            }
            throw err;
          } finally {
            const elapsedMs = Date.now() - startedMs;
            if (telemetryState) {
              telemetryState.activeQueries = Math.max(0, telemetryState.activeQueries - 1);
              recordQueryTiming(telemetryState, text, elapsedMs, succeeded);
            }
          }
        });
      } finally {
        if (telemetryState) {
          telemetryState.concurrentRequests = Math.max(0, telemetryState.concurrentRequests - 1);
        }
      }
    },
    async withTransaction<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
      const pool = resolvePool();
      const sem = telemetryState ? getPoolQuerySemaphore(telemetryState) : localSem!;
      if (telemetryState) {
        telemetryState.concurrentRequests += 1;
        if (telemetryState.concurrentRequests > telemetryState.peakConcurrentRequests) {
          telemetryState.peakConcurrentRequests = telemetryState.concurrentRequests;
        }
      }
      try {
        return await sem.run(async () => {
          let activePool = pool;
          let client: pg.PoolClient;
          let connectAttempt = 0;
          const maxConnectRetries = 2;
          while (true) {
            try {
              client = await activePool.connect();
              break;
            } catch (connErr: any) {
              const code = String(connErr?.code || '').toUpperCase();
              const isFatal = FATAL_PG_RECOVERY_CODES.has(code);
              const canRetryConnect = connectAttempt < maxConnectRetries && (isPoolExhaustionError(connErr) || isFatal);
              if (telemetryState) {
                recordPgPoolError(telemetryState, connErr, 'connect');
                if (isFatal) {
                  recycleStaleSingletonPool(telemetryState, activePool);
                }
              }
              if (canRetryConnect) {
                connectAttempt += 1;
                if (telemetryState) {
                  telemetryState.retriedQueriesCount += 1;
                }
                const backoffMs = 110 * Math.pow(2, connectAttempt - 1) + Math.floor(Math.random() * 60);
                await new Promise((r) => setTimeout(r, backoffMs));
                if (isFatal) {
                  try { activePool = resolvePool(); } catch {}
                }
                continue;
              }
              if (telemetryState) {
                telemetryState.failedRequests += 1;
                telemetryState.transactionFailures += 1;
              }
              throw connErr;
            }
          }
          if (telemetryState) {
            telemetryState.activeTransactions += 1;
          }
          let inTx = false;
          let txAborted = false;
          let firstTxError: { message: string; code: string; sqlSnippet: string; originalError: any } | null = null;
          let releaseErr: Error | undefined;
          const buildTxAbortedError = (contextMsg: string) => {
            const rootSuffix = firstTxError
              ? ` | السبب الجذري [${firstTxError.code || 'SQL'}]: ${firstTxError.message}${firstTxError.sqlSnippet ? ` (SQL: ${firstTxError.sqlSnippet})` : ''}`
              : '';
            const abortedErr: any = new Error(`${contextMsg}${rootSuffix}`);
            if (firstTxError) {
              abortedErr.code = firstTxError.code || '25P02';
              abortedErr.pgSqlSnippet = firstTxError.sqlSnippet;
              abortedErr.rootCauseMessage = firstTxError.message;
              abortedErr.cause = firstTxError.originalError;
            } else {
              abortedErr.code = '25P02';
            }
            return abortedErr;
          };
          try {
            await client.query('BEGIN');
            inTx = true;
            const txClient: DbClient = {
              async query<R extends QueryResultRow = any>(text: string, params?: any[]): Promise<QueryResult<R>> {
                const control = isSavepointControlSql(text);
                if (txAborted && !control) {
                  throw buildTxAbortedError(
                    'TRANSACTION_ABORTED: لا يمكن تنفيذ استعلام بعد فشل استعلام سابق داخل نفس المعاملة؛ تم إيقاف المعاملة لتنفيذ ROLLBACK.'
                  );
                }
                const qStart = Date.now();
                if (telemetryState) {
                  telemetryState.activeQueries += 1;
                  telemetryState.totalQueriesExecuted += 1;
                  telemetryState.lastQueryAt = new Date().toISOString();
                }
                let qOk = false;
                try {
                  const res = await client.query<R>(text, params);
                  if (/^\s*ROLLBACK\s+TO\s+SAVEPOINT\b/i.test(String(text || ''))) {
                    txAborted = false;
                  }
                  qOk = true;
                  return { rows: res.rows, rowCount: res.rowCount };
                } catch (qErr: any) {
                  const isSpAttemptOutsideTx = /^\s*SAVEPOINT\b/i.test(String(text || '')) && String(qErr?.code || '') === '25P01';
                  if (!isSpAttemptOutsideTx && !/^\s*(SAVEPOINT|RELEASE\s+SAVEPOINT)\b/i.test(String(text || ''))) {
                    txAborted = true;
                    if (!firstTxError) {
                      firstTxError = {
                        message: redactPgErrorMessage(qErr),
                        code: String(qErr?.code || ''),
                        sqlSnippet: redactSqlForLog(text),
                        originalError: qErr
                      };
                    }
                    if (telemetryState) {
                      recordPgPoolError(telemetryState, qErr, 'query', text);
                    }
                  } else {
                    qOk = true;
                  }
                  throw qErr;
                } finally {
                  const qElapsed = Date.now() - qStart;
                  if (telemetryState) {
                    telemetryState.activeQueries = Math.max(0, telemetryState.activeQueries - 1);
                    recordQueryTiming(telemetryState, text, qElapsed, qOk);
                  }
                }
              }
            };
            markActiveTxClient(txClient);
            try {
              const out = await fn(txClient);
              if (txAborted) {
                throw buildTxAbortedError(
                  'TRANSACTION_ABORTED: المعاملة في حالة فشل ويجب التراجع عنها (ROLLBACK) بدلاً من الحفظ (COMMIT).'
                );
              }
              await client.query('COMMIT');
              inTx = false;
              return out;
            } finally {
              unmarkActiveTxClient(txClient);
            }
          } catch (err) {
            if (telemetryState) {
              telemetryState.transactionFailures += 1;
            }
            if (inTx) {
              try {
                await client.query('ROLLBACK');
              } catch (rbErr: any) {
                // Destroy connection rather than returning an open/aborted transaction socket to pg.Pool
                releaseErr = rbErr instanceof Error ? rbErr : new Error(String(rbErr || 'ROLLBACK_FAILED'));
              } finally {
                inTx = false;
              }
            }
            throw err;
          } finally {
            if (telemetryState) {
              telemetryState.activeTransactions = Math.max(0, telemetryState.activeTransactions - 1);
            }
            client.release(releaseErr);
          }
        });
      } finally {
        if (telemetryState) {
          telemetryState.concurrentRequests = Math.max(0, telemetryState.concurrentRequests - 1);
        }
      }
    }
  };
  markNonTxClient(execObj);
  return execObj;
}
export async function withTransientTransactionRetry<T>(
  executor: DbExecutor,
  fn: (client: DbClient) => Promise<T>,
  opts: { maxRetries?: number; baseDelayMs?: number } = {}
): Promise<T> {
  const safeExec = ensureDbExecutor(executor);
  const maxRetries = Math.max(0, Math.min(4, Math.floor(Number(opts.maxRetries ?? 2))));
  const baseDelayMs = Math.max(20, Math.min(2000, Math.floor(Number(opts.baseDelayMs ?? 90))));
  let attempt = 0;
  while (true) {
    try {
      return await safeExec.withTransaction(fn);
    } catch (err: any) {
      const code = String(err?.code || '').toUpperCase();
      const isRetryableCode =
        code === '40001' ||
        code === '40P01' ||
        code === '55P03' ||
        isTransientPgError(err) ||
        isPoolExhaustionError(err);
      const isNonRetryableLogic =
        code === '23505' ||
        code === '23503' ||
        code === '23502' ||
        code === '23514' ||
        code === '42703' ||
        code === '42P01' ||
        /^TRANSACTION_ABORTED|VALIDATION_ERROR|CONFLICT|FORBIDDEN|UNAUTHORIZED/i.test(String(err?.message || ''));
      if (!isRetryableCode || isNonRetryableLogic || attempt >= maxRetries) {
        throw err;
      }
      attempt += 1;
      const delayMs = Math.min(3500, baseDelayMs * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 60));
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}
export function createPgExecutor(poolInstance?: pg.Pool): DbExecutor {
  if (!poolInstance && getDatabaseTransportMode() === 'gateway') {
    return createGatewayExecutor();
  }
  if (poolInstance) {
    return createExecutorFromPoolResolver(() => poolInstance, null);
  }
  const state = getPgSingletonState();
  // Ensure the singleton pool is initialized lazily/shared across the runtime
  getPool();
  if (!state.executor) {
    state.executor = createExecutorFromPoolResolver(() => getPool(), state);
  }
  return state.executor;
}

export function ensureDbExecutor(executor: DbClient | DbExecutor | null | undefined): DbExecutor {
  if (executor && typeof (executor as DbExecutor).withTransaction === 'function') {
    markNonTxClient(executor as DbExecutor);
    return executor as DbExecutor;
  }
  if (executor && typeof executor.query === 'function') {
    // Wrap a plain DbClient without .withTransaction cleanly so callers never crash with "is not a function"
    if (isDatabaseConfigured()) {
      const poolExec = createPgExecutor();
      const wrapped: DbExecutor = {
        query: executor.query.bind(executor),
        withTransaction: poolExec.withTransaction.bind(poolExec)
      };
      markNonTxClient(wrapped);
      return wrapped;
    }
    const wrapped: DbExecutor = {
      query: executor.query.bind(executor),
      async withTransaction<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
        return fn(executor);
      }
    };
    markNonTxClient(wrapped);
    return wrapped;
  }
  return createPgExecutor();
}

function loadSchemaSql(): string {
  const diskPath = path.resolve(process.cwd(), 'database/schema.sql');
  try {
    if (fs.existsSync(diskPath)) {
      return fs.readFileSync(diskPath, 'utf8');
    }
  } catch {
    // Fall back to embedded schema on serverless deployments
  }
  return SCHEMA_SQL;
}

interface ColumnMetaRow {
  table_name: string;
  column_name: string;
  data_type: string;
  udt_name: string;
  is_nullable: string;
}

async function runOptionalDdl(executor: DbClient, sql: string): Promise<void> {
  try {
    await executor.query(sql);
  } catch (err: any) {
    console.warn('Non-fatal DDL migration warning:', String(err?.message || err).slice(0, 200));
  }
}

export async function ensureUiOverridesColumns(executor: DbClient): Promise<{
  employeesAdded: boolean;
  usersAdded: boolean;
}> {
  let employeesAdded = false;
  let usersAdded = false;

  const metaRes = await executor.query<ColumnMetaRow>(
    `SELECT table_name, column_name, data_type, udt_name, is_nullable
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name IN ('employees', 'users')
       AND column_name = 'ui_overrides'`
  );

  const metaRows = Array.isArray(metaRes?.rows) ? metaRes.rows : [];
  const byTable = new Map<string, ColumnMetaRow>();
  for (const r of metaRows) {
    if (r?.table_name) byTable.set(String(r.table_name), r);
  }

  // Ensure users table exists on legacy deployments before altering it
  await runOptionalDdl(
    executor,
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '',
      username TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      job_title TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'agent',
      permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
      ui_overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
      status TEXT NOT NULL DEFAULT 'active',
      last_activity TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`
  );

  for (const tbl of ['employees', 'users'] as const) {
    const col = byTable.get(tbl);
    if (!col) {
      await executor.query(
        `ALTER TABLE ${tbl} ADD COLUMN IF NOT EXISTS ui_overrides JSONB NOT NULL DEFAULT '{}'::jsonb;`
      );
      if (tbl === 'employees') employeesAdded = true;
      else usersAdded = true;
      continue;
    }

    const udt = String(col.udt_name || col.data_type || '').toLowerCase();
    if (udt && udt !== 'jsonb' && udt !== 'json') {
      // Preserve valid JSON text values while migrating legacy text/varchar column to JSONB
      await executor.query(
        `ALTER TABLE ${tbl}
         ALTER COLUMN ui_overrides TYPE JSONB
         USING (
           CASE
             WHEN ui_overrides IS NULL OR BTRIM(ui_overrides::text) = '' THEN '{}'::jsonb
             WHEN LEFT(BTRIM(ui_overrides::text), 1) = '{' THEN ui_overrides::jsonb
             ELSE '{}'::jsonb
           END
         );`
      );
    }

    if (String(col.is_nullable || '').toUpperCase() === 'YES') {
      await executor.query(
        `UPDATE ${tbl} SET ui_overrides = '{}'::jsonb WHERE ui_overrides IS NULL;`
      );
      await executor.query(
        `ALTER TABLE ${tbl} ALTER COLUMN ui_overrides SET DEFAULT '{}'::jsonb;`
      );
      await executor.query(
        `ALTER TABLE ${tbl} ALTER COLUMN ui_overrides SET NOT NULL;`
      );
    }
  }

  return { employeesAdded, usersAdded };
}

const INCREMENTAL_EXISTING_DB_MIGRATIONS: string[] = [
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS pinned_note TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS pinned_note_by_id TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS pinned_note_by_name TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS pinned_note_updated_at TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS no_answer_count INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS source_order INTEGER;`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS company_number TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS new_company_name TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS rejection_reason TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS car_status_at_request TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS refund_amount NUMERIC(12, 2) NOT NULL DEFAULT 0;`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS rejected_by_id TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS rejected_by_name TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS rejected_at TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS cancellation_reason TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS cancelled_by_id TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS cancelled_by_name TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS cancelled_at TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS reference_number TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS paid_amount NUMERIC(12, 2) NOT NULL DEFAULT 0;`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS delivery_failure_reason TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS driver_notes TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS is_source_cancelled BOOLEAN DEFAULT NULL;`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS is_source_rejected BOOLEAN DEFAULT NULL;`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS rcc_status TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS rcc_reason TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS cancelled_from_decline BOOLEAN NOT NULL DEFAULT FALSE;`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS cancelled_from_hold BOOLEAN NOT NULL DEFAULT FALSE;`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS penalty_amount NUMERIC(12, 2) NOT NULL DEFAULT 0;`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_source_order ON reservations (source_order ASC NULLS LAST);`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_is_source_cancelled ON reservations (is_source_cancelled) WHERE is_source_cancelled = TRUE;`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_is_source_rejected ON reservations (is_source_rejected) WHERE is_source_rejected = TRUE;`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_customer_id_number ON reservations (customer_id_number) WHERE customer_id_number <> '';`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_company_number ON reservations (company_number) WHERE company_number <> '';`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_new_company_name ON reservations (new_company_name) WHERE new_company_name <> '';`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_rejected_at ON reservations (rejected_at DESC) WHERE rejected_at <> '';`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_cancelled_at ON reservations (cancelled_at DESC) WHERE cancelled_at <> '';`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_reference_number ON reservations (reference_number) WHERE reference_number <> '';`,
  `ALTER TABLE follow_ups ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();`,
  `ALTER TABLE activity_log ADD COLUMN IF NOT EXISTS changes JSONB NOT NULL DEFAULT '[]'::jsonb;`,
  `CREATE TABLE IF NOT EXISTS shift_announcements (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    message TEXT NOT NULL DEFAULT '',
    tone TEXT NOT NULL DEFAULT 'warning',
    is_pinned BOOLEAN NOT NULL DEFAULT TRUE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    starts_at TEXT NOT NULL DEFAULT '',
    expires_at TEXT NOT NULL DEFAULT '',
    created_by_id TEXT NOT NULL DEFAULT '',
    created_by_name TEXT NOT NULL DEFAULT '',
    created_by_role TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE TABLE IF NOT EXISTS employee_delegations (
    id TEXT PRIMARY KEY,
    delegate_employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    delegate_employee_name TEXT NOT NULL DEFAULT '',
    delegated_role TEXT NOT NULL DEFAULT 'supervisor',
    granted_by_id TEXT NOT NULL DEFAULT '',
    granted_by_name TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '',
    starts_at TEXT NOT NULL DEFAULT '',
    expires_at TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active',
    revoked_at TEXT NOT NULL DEFAULT '',
    revoked_by_id TEXT NOT NULL DEFAULT '',
    revoked_by_name TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE TABLE IF NOT EXISTS reservation_locks (
    reservation_id TEXT PRIMARY KEY REFERENCES reservations(id) ON DELETE CASCADE,
    locked_by_id TEXT NOT NULL DEFAULT '',
    locked_by_name TEXT NOT NULL DEFAULT '',
    locked_by_role TEXT NOT NULL DEFAULT '',
    locked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '2 minutes')
  );`,
  `CREATE TABLE IF NOT EXISTS sync_tombstones (
    id TEXT PRIMARY KEY,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL DEFAULT '',
    meta JSONB NOT NULL DEFAULT '{}'::jsonb,
    deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_status_updated ON reservations (internal_status, updated_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_company_updated ON reservations (company_name, updated_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications (recipient_employee_id, is_read, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_role_read ON notifications (recipient_role, is_read, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_shift_announcements_active ON shift_announcements (is_active, is_pinned, updated_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_employee_delegations_emp ON employee_delegations (delegate_employee_id, status);`,
  `CREATE INDEX IF NOT EXISTS idx_reservation_locks_expires ON reservation_locks (expires_at);`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_start_status ON reservations (start_date, internal_status);`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_end_status ON reservations (end_date, internal_status);`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_ext_until ON reservations (extended_until_date) WHERE extended_until_date <> '';`,
  `CREATE INDEX IF NOT EXISTS idx_follow_ups_created_desc ON follow_ups (created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_follow_ups_updated_desc ON follow_ups (updated_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_problems_created_desc ON problems (created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_employees_status_role ON employees (status, role);`,
  `CREATE INDEX IF NOT EXISTS idx_sync_tombstones_type_deleted ON sync_tombstones (entity_type, deleted_at DESC);`,
  `ALTER TABLE notifications ADD COLUMN IF NOT EXISTS event_key TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE notifications ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;`,
  `ALTER TABLE notifications ADD COLUMN IF NOT EXISTS deleted_by_id TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE notifications ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();`,
  `CREATE TABLE IF NOT EXISTS notification_dismissals (
    notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
    employee_id TEXT NOT NULL,
    deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (notification_id, employee_id)
  );`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_active_emp ON notifications (recipient_employee_id, created_at DESC) WHERE deleted_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_active_role ON notifications (recipient_role, created_at DESC) WHERE BTRIM(COALESCE(recipient_employee_id, '')) = '' AND deleted_at IS NULL;`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_event_key_unique ON notifications (event_key, recipient_employee_id, recipient_role) WHERE event_key <> '';`,
  `CREATE INDEX IF NOT EXISTS idx_notification_dismissals_emp ON notification_dismissals (employee_id, notification_id);`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower_unique ON users (LOWER(username));`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_employees_username_lower_unique ON employees (LOWER(username));`,
  `CREATE TABLE IF NOT EXISTS sync_worker_state (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'stopped',
    is_syncing BOOLEAN NOT NULL DEFAULT FALSE,
    locked_by TEXT NOT NULL DEFAULT '',
    lock_expires_at TIMESTAMPTZ,
    auto_sync_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    interval_seconds INTEGER NOT NULL DEFAULT 300,
    interval_value INTEGER NOT NULL DEFAULT 5,
    interval_unit TEXT NOT NULL DEFAULT 'minutes',
    last_run_at TIMESTAMPTZ,
    last_success_at TIMESTAMPTZ,
    next_run_at TIMESTAMPTZ,
    last_duration_ms INTEGER NOT NULL DEFAULT 0,
    last_imported_count INTEGER NOT NULL DEFAULT 0,
    last_updated_count INTEGER NOT NULL DEFAULT 0,
    last_extensions_count INTEGER NOT NULL DEFAULT 0,
    error_count INTEGER NOT NULL DEFAULT 0,
    consecutive_errors INTEGER NOT NULL DEFAULT 0,
    last_error TEXT NOT NULL DEFAULT '',
    last_trigger_type TEXT NOT NULL DEFAULT '',
    worker_heartbeat_at TIMESTAMPTZ,
    current_run_id TEXT NOT NULL DEFAULT '',
    last_successful_run_id TEXT NOT NULL DEFAULT '',
    api_response_ms INTEGER NOT NULL DEFAULT 0,
    db_processing_ms INTEGER NOT NULL DEFAULT 0,
    avg_duration_ms INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    retry_count INTEGER NOT NULL DEFAULT 0,
    remaining_count INTEGER NOT NULL DEFAULT 0,
    paused_by TEXT NOT NULL DEFAULT '',
    paused_at TIMESTAMPTZ DEFAULT NULL,
    stop_requested_at TIMESTAMPTZ DEFAULT NULL,
    concurrent_detected_count INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY,
    description TEXT NOT NULL DEFAULT '',
    checksum TEXT NOT NULL DEFAULT '',
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE TABLE IF NOT EXISTS data_integrity_runs (
    id TEXT PRIMARY KEY,
    trigger_type TEXT NOT NULL DEFAULT 'manual',
    run_mode TEXT NOT NULL DEFAULT 'manual',
    status TEXT NOT NULL DEFAULT 'completed',
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ DEFAULT NULL,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    rg_total_count INTEGER NOT NULL DEFAULT 0,
    neon_total_count INTEGER NOT NULL DEFAULT 0,
    reviewed_count INTEGER NOT NULL DEFAULT 0,
    discrepancies_count INTEGER NOT NULL DEFAULT 0,
    summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    scopes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    error_message TEXT NOT NULL DEFAULT '',
    triggered_by_id TEXT NOT NULL DEFAULT '',
    triggered_by_name TEXT NOT NULL DEFAULT ''
  );`,
  `CREATE TABLE IF NOT EXISTS data_integrity_issues (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL DEFAULT '',
    reservation_id TEXT NOT NULL DEFAULT '',
    reservation_number TEXT NOT NULL DEFAULT '',
    discrepancy_type TEXT NOT NULL DEFAULT '',
    severity TEXT NOT NULL DEFAULT 'medium',
    source_scope TEXT NOT NULL DEFAULT 'reservations',
    field_name TEXT NOT NULL DEFAULT '',
    rg_value TEXT NOT NULL DEFAULT '',
    neon_value TEXT NOT NULL DEFAULT '',
    rg_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    neon_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    resolution_status TEXT NOT NULL DEFAULT 'open',
    resolved_by_id TEXT NOT NULL DEFAULT '',
    resolved_by_name TEXT NOT NULL DEFAULT '',
    resolved_at TIMESTAMPTZ DEFAULT NULL,
    resolution_note TEXT NOT NULL DEFAULT '',
    last_checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE TABLE IF NOT EXISTS data_integrity_actions (
    id TEXT PRIMARY KEY,
    issue_id TEXT NOT NULL DEFAULT '',
    run_id TEXT NOT NULL DEFAULT '',
    reservation_id TEXT NOT NULL DEFAULT '',
    reservation_number TEXT NOT NULL DEFAULT '',
    action_type TEXT NOT NULL DEFAULT '',
    before_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    after_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    rolled_back BOOLEAN NOT NULL DEFAULT FALSE,
    rolled_back_at TIMESTAMPTZ DEFAULT NULL,
    rolled_back_by_id TEXT NOT NULL DEFAULT '',
    rolled_back_by_name TEXT NOT NULL DEFAULT '',
    actor_id TEXT NOT NULL DEFAULT '',
    actor_name TEXT NOT NULL DEFAULT '',
    rollback_supported BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `ALTER TABLE data_integrity_runs ADD COLUMN IF NOT EXISTS run_mode TEXT NOT NULL DEFAULT 'manual';`,
  `ALTER TABLE data_integrity_actions ADD COLUMN IF NOT EXISTS rollback_supported BOOLEAN NOT NULL DEFAULT FALSE;`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS customer_id TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS external_id TEXT DEFAULT NULL;`,
  `UPDATE reservations SET external_id = NULLIF(BTRIM(source_reservation_id), '') WHERE (external_id IS NULL OR BTRIM(external_id) = '') AND COALESCE(BTRIM(source_reservation_id), '') <> '';`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_external_id_lookup ON reservations (external_id) WHERE deleted_at IS NULL AND external_id IS NOT NULL;`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS last_sync_at TIMESTAMPTZ DEFAULT NULL;`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;`,
  `ALTER TABLE employees ADD COLUMN IF NOT EXISTS last_sync_at TIMESTAMPTZ DEFAULT NULL;`,
  `ALTER TABLE employees ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;`,
  `ALTER TABLE follow_ups ADD COLUMN IF NOT EXISTS last_sync_at TIMESTAMPTZ DEFAULT NULL;`,
  `ALTER TABLE problems ADD COLUMN IF NOT EXISTS last_sync_at TIMESTAMPTZ DEFAULT NULL;`,
  `ALTER TABLE problems ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;`,
  `ALTER TABLE problems ADD COLUMN IF NOT EXISTS customer_id TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE problems ADD COLUMN IF NOT EXISTS ticket_type TEXT NOT NULL DEFAULT 'problem';`,
  `CREATE TABLE IF NOT EXISTS issues (
    id TEXT PRIMARY KEY,
    problem_number TEXT NOT NULL UNIQUE,
    reservation_id TEXT REFERENCES reservations(id) ON DELETE SET NULL,
    reservation_number TEXT NOT NULL DEFAULT '',
    customer_name TEXT NOT NULL DEFAULT '',
    created_by_id TEXT NOT NULL DEFAULT '',
    created_by_name TEXT NOT NULL DEFAULT '',
    assigned_employee_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    assigned_employee_names JSONB NOT NULL DEFAULT '[]'::jsonb,
    description TEXT NOT NULL DEFAULT '',
    priority TEXT NOT NULL DEFAULT 'متوسط',
    status TEXT NOT NULL DEFAULT 'جديدة',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    customer_id TEXT NOT NULL DEFAULT '',
    ticket_type TEXT NOT NULL DEFAULT 'problem'
  );`,
  `ALTER TABLE issues ADD COLUMN IF NOT EXISTS customer_id TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE issues ADD COLUMN IF NOT EXISTS ticket_type TEXT NOT NULL DEFAULT 'problem';`,
  `CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    customer_key TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    country_code TEXT NOT NULL DEFAULT '+966',
    normalized_phone TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    id_number TEXT NOT NULL DEFAULT '',
    id_type TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'جديد',
    status_override BOOLEAN NOT NULL DEFAULT FALSE,
    assigned_employee_id TEXT NOT NULL DEFAULT '',
    assigned_employee_name TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    tags JSONB NOT NULL DEFAULT '[]'::jsonb,
    source TEXT NOT NULL DEFAULT 'sync',
    last_contact_at TEXT NOT NULL DEFAULT '',
    last_contact_ts TIMESTAMPTZ DEFAULT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE TABLE IF NOT EXISTS customer_note_statuses (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '#3b82f6',
    sort_order INTEGER NOT NULL DEFAULT 100,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    allow_agent_select BOOLEAN NOT NULL DEFAULT TRUE,
    is_closed_status BOOLEAN NOT NULL DEFAULT FALSE,
    created_by_id TEXT NOT NULL DEFAULT '',
    created_by_name TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE TABLE IF NOT EXISTS customer_notes (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    reservation_id TEXT REFERENCES reservations(id) ON DELETE SET NULL,
    reservation_number TEXT NOT NULL DEFAULT '',
    note_type TEXT NOT NULL DEFAULT 'ملاحظة',
    content TEXT NOT NULL DEFAULT '',
    created_by_id TEXT NOT NULL DEFAULT '',
    created_by_name TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    problem_id TEXT NOT NULL DEFAULT '',
    problem_number TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    status_id TEXT NOT NULL DEFAULT '',
    status_name TEXT NOT NULL DEFAULT 'جديدة',
    status_color TEXT NOT NULL DEFAULT '#3b82f6',
    assigned_employee_id TEXT NOT NULL DEFAULT '',
    assigned_employee_name TEXT NOT NULL DEFAULT '',
    is_internal BOOLEAN NOT NULL DEFAULT FALSE,
    is_closed BOOLEAN NOT NULL DEFAULT FALSE,
    closed_at TIMESTAMPTZ DEFAULT NULL,
    closed_by_id TEXT NOT NULL DEFAULT '',
    closed_by_name TEXT NOT NULL DEFAULT '',
    source_section TEXT NOT NULL DEFAULT 'customers',
    updated_by_id TEXT NOT NULL DEFAULT '',
    updated_by_name TEXT NOT NULL DEFAULT '',
    deleted_at TIMESTAMPTZ DEFAULT NULL,
    deleted_by_id TEXT NOT NULL DEFAULT '',
    deleted_by_name TEXT NOT NULL DEFAULT ''
  );`,
  `CREATE TABLE IF NOT EXISTS customer_note_attachments (
    id TEXT PRIMARY KEY,
    note_id TEXT NOT NULL REFERENCES customer_notes(id) ON DELETE CASCADE,
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    file_name TEXT NOT NULL DEFAULT '',
    mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    file_size INTEGER NOT NULL DEFAULT 0,
    data_url TEXT NOT NULL DEFAULT '',
    storage_url TEXT NOT NULL DEFAULT '',
    uploaded_by_id TEXT NOT NULL DEFAULT '',
    uploaded_by_name TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted_at TIMESTAMPTZ DEFAULT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS customer_note_history (
    id TEXT PRIMARY KEY,
    note_id TEXT NOT NULL REFERENCES customer_notes(id) ON DELETE RESTRICT,
    customer_id TEXT NOT NULL DEFAULT '',
    action_type TEXT NOT NULL DEFAULT 'update',
    field_name TEXT NOT NULL DEFAULT '',
    old_value TEXT NOT NULL DEFAULT '',
    new_value TEXT NOT NULL DEFAULT '',
    details TEXT NOT NULL DEFAULT '',
    source_section TEXT NOT NULL DEFAULT 'customers',
    actor_id TEXT NOT NULL DEFAULT '',
    actor_name TEXT NOT NULL DEFAULT '',
    actor_role TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE TABLE IF NOT EXISTS realtime_events (
    seq BIGSERIAL PRIMARY KEY,
    id TEXT NOT NULL DEFAULT '',
    event_type TEXT NOT NULL DEFAULT '',
    entity_type TEXT NOT NULL DEFAULT '',
    record_id TEXT NOT NULL DEFAULT '',
    operation TEXT NOT NULL DEFAULT '',
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    actor_id TEXT NOT NULL DEFAULT '',
    actor_name TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE TABLE IF NOT EXISTS idempotency_requests (
    idempotency_key TEXT PRIMARY KEY,
    action TEXT NOT NULL DEFAULT '',
    response JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE TABLE IF NOT EXISTS health_center_runs (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL DEFAULT 'all',
    overall_status TEXT NOT NULL DEFAULT 'unknown',
    triggered_by_id TEXT NOT NULL DEFAULT '',
    triggered_by_name TEXT NOT NULL DEFAULT '',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    sections_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    error_message TEXT NOT NULL DEFAULT '',
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ DEFAULT NULL
  );`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS last_contact_ts TIMESTAMPTZ DEFAULT NULL;`,
  `ALTER TABLE kb_companies ADD COLUMN IF NOT EXISTS source_company_id TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE kb_companies ADD COLUMN IF NOT EXISTS cars_json JSONB NOT NULL DEFAULT '[]'::jsonb;`,
  `ALTER TABLE kb_companies ADD COLUMN IF NOT EXISTS cars_count INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE kb_companies ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMPTZ DEFAULT NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_kb_companies_source_id_active ON kb_companies (source_company_id) WHERE deleted_at IS NULL AND source_company_id <> '';`,
  `CREATE INDEX IF NOT EXISTS idx_data_integrity_runs_started ON data_integrity_runs (started_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_data_integrity_issues_status ON data_integrity_issues (resolution_status, discrepancy_type, updated_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_data_integrity_issues_run ON data_integrity_issues (run_id, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_data_integrity_actions_created ON data_integrity_actions (created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_expires_revoked ON sessions (expires_at, is_revoked);`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_deleted_at ON notifications (deleted_at, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_sync_tombstones_deleted_at ON sync_tombstones (deleted_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_sheets_outbox_status_created ON sheets_mirror_outbox (status, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_customer_note_attachments_note ON customer_note_attachments (note_id, created_at ASC) WHERE deleted_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_customer_note_history_note ON customer_note_history (note_id, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_customers_phone_norm ON customers (normalized_phone) WHERE normalized_phone <> '';`,
  `CREATE INDEX IF NOT EXISTS idx_customers_id_num ON customers (id_number) WHERE id_number <> '';`,
  `CREATE INDEX IF NOT EXISTS idx_realtime_events_created ON realtime_events (created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_health_center_runs_started ON health_center_runs (started_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_deleted_at ON reservations (deleted_at) WHERE deleted_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_src_id_active ON reservations (source_reservation_id) WHERE deleted_at IS NULL AND COALESCE(source_reservation_id, '') <> '';`,
  `CREATE INDEX IF NOT EXISTS idx_error_logs_created ON error_logs (created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_sync_log_started ON sync_log (started_at DESC);`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS card_type TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS kanban_position INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE follow_ups ADD COLUMN IF NOT EXISTS card_type TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE follow_ups ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE activity_log ADD COLUMN IF NOT EXISTS operation_source TEXT NOT NULL DEFAULT 'ui';`,
  `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS error_code TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'application';`,
  `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS severity TEXT NOT NULL DEFAULT 'error';`,
  `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS affected_service TEXT NOT NULL DEFAULT 'backend';`,
  `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW();`,
  `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW();`,
  `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS occurrences INTEGER NOT NULL DEFAULT 1;`,
  `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS root_cause TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS suggested_fix TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS resolution_status TEXT NOT NULL DEFAULT 'open';`,
  `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS resolved_by_id TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS resolved_by_name TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ DEFAULT NULL;`,
  `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS resolution_note TEXT NOT NULL DEFAULT '';`,
  `CREATE TABLE IF NOT EXISTS followup_card_orders (
    employee_id TEXT NOT NULL,
    card_id TEXT NOT NULL,
    status_bucket TEXT NOT NULL DEFAULT 'new',
    sort_order INTEGER NOT NULL DEFAULT 0,
    card_type TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (employee_id, card_id)
  );`,
  `CREATE INDEX IF NOT EXISTS idx_followup_card_orders_emp_bucket ON followup_card_orders (employee_id, status_bucket, sort_order ASC);`,
  `CREATE TABLE IF NOT EXISTS api_request_logs (
    id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL DEFAULT '',
    correlation_id TEXT NOT NULL DEFAULT '',
    direction TEXT NOT NULL DEFAULT 'inbound',
    endpoint TEXT NOT NULL DEFAULT '',
    method TEXT NOT NULL DEFAULT 'POST',
    status_code INTEGER NOT NULL DEFAULT 200,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    actor_id TEXT NOT NULL DEFAULT '',
    actor_role TEXT NOT NULL DEFAULT '',
    error_message TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`,
  `CREATE INDEX IF NOT EXISTS idx_api_request_logs_created ON api_request_logs (created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_api_request_logs_status_created ON api_request_logs (status_code, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_error_logs_res_status_seen ON error_logs (resolution_status, last_seen_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_last_sync_at ON reservations (last_sync_at DESC) WHERE deleted_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_number_active ON reservations (reservation_number) WHERE deleted_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_sync_checkpoints_updated ON sync_checkpoints (updated_at DESC);`,
  `CREATE TABLE IF NOT EXISTS change_events (
    seq BIGSERIAL UNIQUE,
    event_id TEXT PRIMARY KEY,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL DEFAULT '',
    operation_type TEXT NOT NULL DEFAULT 'update',
    changed_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
    payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    version BIGINT NOT NULL DEFAULT 1,
    row_version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    employee_id TEXT NOT NULL DEFAULT '',
    transaction_id TEXT NOT NULL DEFAULT '',
    delivered_count INTEGER NOT NULL DEFAULT 0,
    delivery_status TEXT NOT NULL DEFAULT 'recorded',
    last_error TEXT NOT NULL DEFAULT ''
  );`,
  `CREATE INDEX IF NOT EXISTS idx_change_events_seq_asc ON change_events (seq ASC);`,
  `CREATE INDEX IF NOT EXISTS idx_change_events_created_desc ON change_events (created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_change_events_entity_created ON change_events (entity_type, created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_change_events_tx_id ON change_events (transaction_id) WHERE transaction_id <> '';`,
  `CREATE INDEX IF NOT EXISTS idx_change_events_delivery_status ON change_events (delivery_status, created_at DESC);`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;`,
  `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS source_updated_at TIMESTAMPTZ DEFAULT NULL;`,
  `ALTER TABLE follow_ups ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;`,
  `ALTER TABLE problems ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;`,
  `ALTER TABLE issues ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;`,
  `ALTER TABLE customers ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;`,
  `ALTER TABLE customer_notes ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;`,
  `ALTER TABLE employees ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;`,
  `ALTER TABLE settings ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;`,
  `ALTER TABLE shift_announcements ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;`,
  `ALTER TABLE employee_delegations ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;`,
  `ALTER TABLE extensions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();`,
  `ALTER TABLE extensions ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;`,
  `ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS entity_type TEXT NOT NULL DEFAULT 'reservations';`,
  `ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS last_updated_at_cursor TIMESTAMPTZ DEFAULT NULL;`,
  `ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS last_run_id TEXT NOT NULL DEFAULT '';`,
  `ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS last_page INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS processed_count INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS inserted_count INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS updated_count INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS skipped_count INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS error_count INTEGER NOT NULL DEFAULT 0;`,
  `CREATE INDEX IF NOT EXISTS idx_reservations_source_updated_desc ON reservations (source_updated_at DESC NULLS LAST) WHERE deleted_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_customers_updated_desc ON customers (updated_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_customer_notes_updated_desc ON customer_notes (updated_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_follow_up_history_changed_desc ON follow_up_history (changed_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_problem_updates_created_desc ON problem_updates (created_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_extensions_updated_desc ON extensions (updated_at DESC, synced_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_employees_updated_desc ON employees (updated_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_settings_updated_desc ON settings (updated_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_roles_updated_desc ON roles (updated_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_employee_delegations_updated_desc ON employee_delegations (updated_at DESC);`
];

export async function ensureNotificationsSchemaAndIndexes(executor: DbClient): Promise<{
  deduplicatedGroups: number;
  removedDuplicateRows: number;
}> {
  let deduplicatedGroups = 0;
  let removedDuplicateRows = 0;

  await runOptionalDdl(executor, `ALTER TABLE notifications ADD COLUMN IF NOT EXISTS event_key TEXT NOT NULL DEFAULT '';`);
  await runOptionalDdl(executor, `ALTER TABLE notifications ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;`);
  await runOptionalDdl(executor, `ALTER TABLE notifications ADD COLUMN IF NOT EXISTS deleted_by_id TEXT NOT NULL DEFAULT '';`);
  await runOptionalDdl(executor, `ALTER TABLE notifications ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();`);
  await runOptionalDdl(
    executor,
    `CREATE TABLE IF NOT EXISTS notification_dismissals (
      notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
      employee_id TEXT NOT NULL,
      deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (notification_id, employee_id)
    );`
  );

  // Normalize padded whitespace in key recipient/event columns so lookups and unique indexes stay consistent
  await runOptionalDdl(
    executor,
    `UPDATE notifications
     SET recipient_employee_id = BTRIM(COALESCE(recipient_employee_id, '')),
         recipient_role = CASE
           WHEN BTRIM(COALESCE(recipient_employee_id, '')) <> '' THEN ''
           ELSE BTRIM(COALESCE(recipient_role, ''))
         END,
         event_key = BTRIM(COALESCE(event_key, ''))
     WHERE recipient_employee_id IS DISTINCT FROM BTRIM(COALESCE(recipient_employee_id, ''))
        OR recipient_role IS DISTINCT FROM (CASE WHEN BTRIM(COALESCE(recipient_employee_id, '')) <> '' THEN '' ELSE BTRIM(COALESCE(recipient_role, '')) END)
        OR event_key IS DISTINCT FROM BTRIM(COALESCE(event_key, ''));`
  );

  // Safely merge any pre-existing duplicate (event_key, recipient_employee_id, recipient_role) groups before creating unique index
  try {
    const dupGroupsRes = await executor.query<{
      event_key: string;
      recipient_employee_id: string;
      recipient_role: string;
    }>(
      `SELECT event_key, recipient_employee_id, recipient_role
       FROM notifications
       WHERE event_key <> ''
       GROUP BY event_key, recipient_employee_id, recipient_role
       HAVING COUNT(*) > 1`
    );

    for (const grp of dupGroupsRes?.rows || []) {
      const evKey = String(grp?.event_key || '');
      const recEmp = String(grp?.recipient_employee_id || '');
      const recRole = String(grp?.recipient_role || '');
      if (!evKey) continue;

      const rowsRes = await executor.query<{
        id: string;
        deleted_at: any;
        deleted_by_id: string;
        is_read: boolean;
      }>(
        `SELECT id, deleted_at, deleted_by_id, is_read
         FROM notifications
         WHERE event_key = $1
           AND recipient_employee_id = $2
           AND recipient_role = $3
         ORDER BY (deleted_at IS NOT NULL) DESC, created_at DESC, id DESC`,
        [evKey, recEmp, recRole]
      );
      const grpRows = rowsRes?.rows || [];
      if (grpRows.length <= 1) continue;

      const keepId = String(grpRows[0].id);
      const loseIds = grpRows.slice(1).map((r) => String(r.id)).filter(Boolean);
      if (!keepId || loseIds.length === 0) continue;

      const firstDeleted = grpRows.find((r) => r.deleted_at != null);
      const anyRead = grpRows.some((r) => Boolean(r.is_read));

      if (firstDeleted && !grpRows[0].deleted_at) {
        await executor.query(
          `UPDATE notifications
           SET deleted_at = $2::timestamptz,
               deleted_by_id = COALESCE(NULLIF(deleted_by_id, ''), $3::text),
               is_read = CASE WHEN $4::boolean THEN TRUE ELSE is_read END,
               updated_at = NOW()
           WHERE id = $1::text`,
          [keepId, firstDeleted.deleted_at, String(firstDeleted.deleted_by_id || ''), anyRead]
        );
      } else if (anyRead && !grpRows[0].is_read) {
        await executor.query(
          `UPDATE notifications SET is_read = TRUE, updated_at = NOW() WHERE id = $1::text`,
          [keepId]
        );
      }

      await runOptionalDdl(
        executor,
        `INSERT INTO notification_dismissals (notification_id, employee_id, deleted_at)
         SELECT '${keepId.replace(/'/g, "''")}', employee_id, deleted_at
         FROM notification_dismissals
         WHERE notification_id IN (${loseIds.map((id) => `'${id.replace(/'/g, "''")}'`).join(',')})
         ON CONFLICT (notification_id, employee_id) DO UPDATE
           SET deleted_at = LEAST(notification_dismissals.deleted_at, EXCLUDED.deleted_at);`
      );

      const delRes = await executor.query(
        `DELETE FROM notifications WHERE id = ANY($1::text[])`,
        [loseIds]
      );
      deduplicatedGroups += 1;
      removedDuplicateRows += Number((delRes as any)?.rowCount ?? loseIds.length);
    }
  } catch (err: any) {
    console.warn('Notification deduplication migration warning:', String(err?.message || err).slice(0, 200));
  }

  await runOptionalDdl(
    executor,
    `CREATE INDEX IF NOT EXISTS idx_notifications_active_emp ON notifications (recipient_employee_id, created_at DESC) WHERE deleted_at IS NULL;`
  );
  await runOptionalDdl(
    executor,
    `CREATE INDEX IF NOT EXISTS idx_notifications_active_role ON notifications (recipient_role, created_at DESC) WHERE BTRIM(COALESCE(recipient_employee_id, '')) = '' AND deleted_at IS NULL;`
  );
  await runOptionalDdl(
    executor,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_event_key_unique ON notifications (event_key, recipient_employee_id, recipient_role) WHERE event_key <> '';`
  );
  await runOptionalDdl(
    executor,
    `CREATE INDEX IF NOT EXISTS idx_notification_dismissals_emp ON notification_dismissals (employee_id, notification_id);`
  );

  return { deduplicatedGroups, removedDuplicateRows };
}

export interface SchemaMigrationDef {
  id: string;
  description: string;
  run: (tx: DbClient) => Promise<void>;
}

const VERSIONED_SCHEMA_MIGRATIONS: SchemaMigrationDef[] = [
  {
    id: '2026_11_27_001_data_integrity_run_mode',
    description: 'Ensure data_integrity_runs, data_integrity_issues, data_integrity_actions and run_mode column exist with indexes',
    async run(tx) {
      await tx.query(`
        CREATE TABLE IF NOT EXISTS data_integrity_runs (
          id TEXT PRIMARY KEY,
          trigger_type TEXT NOT NULL DEFAULT 'manual',
          run_mode TEXT NOT NULL DEFAULT 'manual',
          status TEXT NOT NULL DEFAULT 'completed',
          started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          finished_at TIMESTAMPTZ DEFAULT NULL,
          duration_ms INTEGER NOT NULL DEFAULT 0,
          rg_total_count INTEGER NOT NULL DEFAULT 0,
          neon_total_count INTEGER NOT NULL DEFAULT 0,
          reviewed_count INTEGER NOT NULL DEFAULT 0,
          discrepancies_count INTEGER NOT NULL DEFAULT 0,
          summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          scopes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
          error_message TEXT NOT NULL DEFAULT '',
          triggered_by_id TEXT NOT NULL DEFAULT '',
          triggered_by_name TEXT NOT NULL DEFAULT ''
        );
      `);
      await tx.query(`ALTER TABLE data_integrity_runs ADD COLUMN IF NOT EXISTS run_mode TEXT NOT NULL DEFAULT 'manual';`);
      await tx.query(`CREATE INDEX IF NOT EXISTS idx_data_integrity_runs_started ON data_integrity_runs (started_at DESC);`);
      await tx.query(`CREATE INDEX IF NOT EXISTS idx_data_integrity_issues_status ON data_integrity_issues (resolution_status, discrepancy_type, updated_at DESC);`);
      await tx.query(`CREATE INDEX IF NOT EXISTS idx_data_integrity_actions_created ON data_integrity_actions (created_at DESC);`);
    }
  },
  {
    id: '2026_11_27_002_normalize_rg_reservation_numbers',
    description: 'Restore numeric booking numbers on active reservations whose reservation_number held RG reference strings (e.g. #474)',
    async run(tx) {
      await normalizeSwappedRgReservationNumbers(tx);
    }
  }
];

export async function runVersionedMigrations(executor: DbExecutor): Promise<string[]> {
  const safeExec = ensureDbExecutor(executor);
  const appliedIds: string[] = [];
  await runOptionalDdl(
    safeExec,
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      description TEXT NOT NULL DEFAULT '',
      checksum TEXT NOT NULL DEFAULT '',
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`
  );
  let alreadyApplied = new Set<string>();
  try {
    const res = await safeExec.query<{ id: string }>(`SELECT id FROM schema_migrations`);
    alreadyApplied = new Set((res?.rows || []).map((r) => String(r.id || '')));
  } catch {
    return appliedIds;
  }

  for (const mig of VERSIONED_SCHEMA_MIGRATIONS) {
    if (alreadyApplied.has(mig.id)) continue;
    const checksum = crypto.createHash('sha256').update(`${mig.id}:${mig.description}`).digest('hex').slice(0, 16);
    try {
      await safeExec.withTransaction(async (tx) => {
        await mig.run(tx);
        await tx.query(
          `INSERT INTO schema_migrations (id, description, checksum, applied_at)
           VALUES ($1, $2, $3, NOW())
           ON CONFLICT (id) DO NOTHING`,
          [mig.id, mig.description, checksum]
        );
      });
      appliedIds.push(mig.id);
    } catch (err: any) {
      console.warn(`Migration ${mig.id} deferred:`, String(err?.message || err).slice(0, 200));
    }
  }
  return appliedIds;
}

export const AUDIT_AND_HEALTH_MIGRATIONS: SchemaMigrationDef[] = [
  {
    id: '2026_11_27_003_audit_schema_alignment_and_indexes',
    description: 'Create missing customer/realtime/idempotency tables if needed, align customer_note_attachments, customer_note_history, data_integrity_actions.rollback_supported, operational tables, performance indexes, and prune expired sessions',
    async run(tx) {
      await tx.query(`
        CREATE TABLE IF NOT EXISTS customers (
          id TEXT PRIMARY KEY,
          customer_key TEXT NOT NULL UNIQUE,
          full_name TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          country_code TEXT NOT NULL DEFAULT '+966',
          normalized_phone TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '',
          id_number TEXT NOT NULL DEFAULT '',
          id_type TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'جديد',
          status_override BOOLEAN NOT NULL DEFAULT FALSE,
          assigned_employee_id TEXT NOT NULL DEFAULT '',
          assigned_employee_name TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          tags JSONB NOT NULL DEFAULT '[]'::jsonb,
          source TEXT NOT NULL DEFAULT 'sync',
          last_contact_at TEXT NOT NULL DEFAULT '',
          last_contact_ts TIMESTAMPTZ DEFAULT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await tx.query(`
        CREATE TABLE IF NOT EXISTS customer_note_statuses (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          description TEXT NOT NULL DEFAULT '',
          color TEXT NOT NULL DEFAULT '#3b82f6',
          sort_order INTEGER NOT NULL DEFAULT 100,
          is_active BOOLEAN NOT NULL DEFAULT TRUE,
          is_default BOOLEAN NOT NULL DEFAULT FALSE,
          allow_agent_select BOOLEAN NOT NULL DEFAULT TRUE,
          is_closed_status BOOLEAN NOT NULL DEFAULT FALSE,
          created_by_id TEXT NOT NULL DEFAULT '',
          created_by_name TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await tx.query(`
        CREATE TABLE IF NOT EXISTS customer_notes (
          id TEXT PRIMARY KEY,
          customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          reservation_id TEXT REFERENCES reservations(id) ON DELETE SET NULL,
          reservation_number TEXT NOT NULL DEFAULT '',
          note_type TEXT NOT NULL DEFAULT 'ملاحظة',
          content TEXT NOT NULL DEFAULT '',
          created_by_id TEXT NOT NULL DEFAULT '',
          created_by_name TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          problem_id TEXT NOT NULL DEFAULT '',
          problem_number TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL DEFAULT '',
          status_id TEXT NOT NULL DEFAULT '',
          status_name TEXT NOT NULL DEFAULT 'جديدة',
          status_color TEXT NOT NULL DEFAULT '#3b82f6',
          assigned_employee_id TEXT NOT NULL DEFAULT '',
          assigned_employee_name TEXT NOT NULL DEFAULT '',
          is_internal BOOLEAN NOT NULL DEFAULT FALSE,
          is_closed BOOLEAN NOT NULL DEFAULT FALSE,
          closed_at TIMESTAMPTZ DEFAULT NULL,
          closed_by_id TEXT NOT NULL DEFAULT '',
          closed_by_name TEXT NOT NULL DEFAULT '',
          source_section TEXT NOT NULL DEFAULT 'customers',
          updated_by_id TEXT NOT NULL DEFAULT '',
          updated_by_name TEXT NOT NULL DEFAULT '',
          deleted_at TIMESTAMPTZ DEFAULT NULL,
          deleted_by_id TEXT NOT NULL DEFAULT '',
          deleted_by_name TEXT NOT NULL DEFAULT ''
        );
      `);
      await tx.query(`
        CREATE TABLE IF NOT EXISTS customer_note_attachments (
          id TEXT PRIMARY KEY,
          note_id TEXT NOT NULL REFERENCES customer_notes(id) ON DELETE CASCADE,
          customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          file_name TEXT NOT NULL DEFAULT '',
          mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
          file_size INTEGER NOT NULL DEFAULT 0,
          data_url TEXT NOT NULL DEFAULT '',
          storage_url TEXT NOT NULL DEFAULT '',
          uploaded_by_id TEXT NOT NULL DEFAULT '',
          uploaded_by_name TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          deleted_at TIMESTAMPTZ DEFAULT NULL
        );
      `);
      await tx.query(`
        CREATE TABLE IF NOT EXISTS customer_note_history (
          id TEXT PRIMARY KEY,
          note_id TEXT NOT NULL REFERENCES customer_notes(id) ON DELETE RESTRICT,
          customer_id TEXT NOT NULL DEFAULT '',
          action_type TEXT NOT NULL DEFAULT 'update',
          field_name TEXT NOT NULL DEFAULT '',
          old_value TEXT NOT NULL DEFAULT '',
          new_value TEXT NOT NULL DEFAULT '',
          details TEXT NOT NULL DEFAULT '',
          source_section TEXT NOT NULL DEFAULT 'customers',
          actor_id TEXT NOT NULL DEFAULT '',
          actor_name TEXT NOT NULL DEFAULT '',
          actor_role TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await tx.query(`
        CREATE TABLE IF NOT EXISTS data_integrity_actions (
          id TEXT PRIMARY KEY,
          issue_id TEXT NOT NULL DEFAULT '',
          run_id TEXT NOT NULL DEFAULT '',
          reservation_id TEXT NOT NULL DEFAULT '',
          reservation_number TEXT NOT NULL DEFAULT '',
          action_type TEXT NOT NULL DEFAULT '',
          before_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          after_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          rolled_back BOOLEAN NOT NULL DEFAULT FALSE,
          rolled_back_at TIMESTAMPTZ DEFAULT NULL,
          rolled_back_by_id TEXT NOT NULL DEFAULT '',
          rolled_back_by_name TEXT NOT NULL DEFAULT '',
          actor_id TEXT NOT NULL DEFAULT '',
          actor_name TEXT NOT NULL DEFAULT '',
          rollback_supported BOOLEAN NOT NULL DEFAULT FALSE,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await tx.query(`
        CREATE TABLE IF NOT EXISTS issues (
          id TEXT PRIMARY KEY,
          problem_number TEXT NOT NULL UNIQUE,
          reservation_id TEXT REFERENCES reservations(id) ON DELETE SET NULL,
          reservation_number TEXT NOT NULL DEFAULT '',
          customer_name TEXT NOT NULL DEFAULT '',
          created_by_id TEXT NOT NULL DEFAULT '',
          created_by_name TEXT NOT NULL DEFAULT '',
          assigned_employee_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
          assigned_employee_names JSONB NOT NULL DEFAULT '[]'::jsonb,
          description TEXT NOT NULL DEFAULT '',
          priority TEXT NOT NULL DEFAULT 'متوسط',
          status TEXT NOT NULL DEFAULT 'جديدة',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          customer_id TEXT NOT NULL DEFAULT '',
          ticket_type TEXT NOT NULL DEFAULT 'problem'
        );
      `);

      await tx.query(`ALTER TABLE customer_note_attachments ADD COLUMN IF NOT EXISTS data_url TEXT NOT NULL DEFAULT '';`);
      await tx.query(`ALTER TABLE customer_note_attachments ADD COLUMN IF NOT EXISTS storage_url TEXT NOT NULL DEFAULT '';`);
      await tx.query(`ALTER TABLE customer_note_attachments ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;`);
      await tx.query(`UPDATE customer_note_attachments SET storage_url = data_url WHERE COALESCE(storage_url, '') = '' AND COALESCE(data_url, '') <> '';`);

      await tx.query(`ALTER TABLE customer_note_history ADD COLUMN IF NOT EXISTS actor_role TEXT NOT NULL DEFAULT '';`);
      await runWithSavepoint(tx, 'cnh_defaults', async () => {
        await tx.query(`ALTER TABLE customer_note_history ALTER COLUMN customer_id SET DEFAULT '';`);
        await tx.query(`ALTER TABLE customer_note_history ALTER COLUMN details SET DEFAULT '';`);
        await tx.query(`ALTER TABLE customer_note_history ALTER COLUMN source_section SET DEFAULT 'customers';`);
      }, undefined);

      await tx.query(`ALTER TABLE data_integrity_actions ADD COLUMN IF NOT EXISTS rollback_supported BOOLEAN NOT NULL DEFAULT FALSE;`);
      await tx.query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS last_sync_at TIMESTAMPTZ DEFAULT NULL;`);
      await tx.query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;`);
      await tx.query(`ALTER TABLE follow_ups ADD COLUMN IF NOT EXISTS last_sync_at TIMESTAMPTZ DEFAULT NULL;`);
      await tx.query(`ALTER TABLE problems ADD COLUMN IF NOT EXISTS last_sync_at TIMESTAMPTZ DEFAULT NULL;`);
      await tx.query(`ALTER TABLE problems ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;`);
      await tx.query(`ALTER TABLE problems ADD COLUMN IF NOT EXISTS customer_id TEXT NOT NULL DEFAULT '';`);
      await tx.query(`ALTER TABLE problems ADD COLUMN IF NOT EXISTS ticket_type TEXT NOT NULL DEFAULT 'problem';`);
      await tx.query(`ALTER TABLE issues ADD COLUMN IF NOT EXISTS customer_id TEXT NOT NULL DEFAULT '';`);
      await tx.query(`ALTER TABLE issues ADD COLUMN IF NOT EXISTS ticket_type TEXT NOT NULL DEFAULT 'problem';`);
      await tx.query(`ALTER TABLE reservations ADD COLUMN IF NOT EXISTS last_sync_at TIMESTAMPTZ DEFAULT NULL;`);
      await tx.query(`ALTER TABLE reservations ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;`);
      await tx.query(`ALTER TABLE notifications ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;`);

      await tx.query(`
        CREATE TABLE IF NOT EXISTS realtime_events (
          seq BIGSERIAL PRIMARY KEY,
          id TEXT NOT NULL DEFAULT '',
          event_type TEXT NOT NULL DEFAULT '',
          entity_type TEXT NOT NULL DEFAULT '',
          record_id TEXT NOT NULL DEFAULT '',
          operation TEXT NOT NULL DEFAULT '',
          payload JSONB NOT NULL DEFAULT '{}'::jsonb,
          actor_id TEXT NOT NULL DEFAULT '',
          actor_name TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await tx.query(`
        CREATE TABLE IF NOT EXISTS idempotency_requests (
          idempotency_key TEXT PRIMARY KEY,
          action TEXT NOT NULL DEFAULT '',
          response JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      await tx.query(`CREATE INDEX IF NOT EXISTS idx_sessions_expires_revoked ON sessions (expires_at, is_revoked);`);
      await tx.query(`CREATE INDEX IF NOT EXISTS idx_notifications_deleted_at ON notifications (deleted_at, created_at DESC);`);
      await tx.query(`CREATE INDEX IF NOT EXISTS idx_sync_tombstones_deleted_at ON sync_tombstones (deleted_at DESC);`);
      await tx.query(`CREATE INDEX IF NOT EXISTS idx_sheets_outbox_status_created ON sheets_mirror_outbox (status, created_at DESC);`);
      await tx.query(`CREATE INDEX IF NOT EXISTS idx_customer_note_attachments_note ON customer_note_attachments (note_id, created_at ASC) WHERE deleted_at IS NULL;`);
      await tx.query(`CREATE INDEX IF NOT EXISTS idx_customer_note_history_note ON customer_note_history (note_id, created_at DESC);`);
      await tx.query(`CREATE INDEX IF NOT EXISTS idx_customers_phone_norm ON customers (normalized_phone) WHERE normalized_phone <> '';`);
      await tx.query(`CREATE INDEX IF NOT EXISTS idx_customers_id_num ON customers (id_number) WHERE id_number <> '';`);
      await tx.query(`CREATE INDEX IF NOT EXISTS idx_realtime_events_created ON realtime_events (created_at DESC);`);

      await runWithSavepoint(tx, 'prune_stale_sessions', async () => {
        await tx.query(
          `DELETE FROM sessions
           WHERE expires_at < NOW() - INTERVAL '7 days'
              OR (is_revoked = TRUE AND last_seen_at < NOW() - INTERVAL '7 days')`
        );
      }, undefined);
    }
  },
  {
    id: '2026_11_27_004_health_center_runs',
    description: 'Create health_center_runs persistence table and index for Developer Database Health Center',
    async run(tx) {
      await tx.query(`
        CREATE TABLE IF NOT EXISTS health_center_runs (
          id TEXT PRIMARY KEY,
          scope TEXT NOT NULL DEFAULT 'all',
          overall_status TEXT NOT NULL DEFAULT 'unknown',
          triggered_by_id TEXT NOT NULL DEFAULT '',
          triggered_by_name TEXT NOT NULL DEFAULT '',
          duration_ms INTEGER NOT NULL DEFAULT 0,
          summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          sections_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          error_message TEXT NOT NULL DEFAULT '',
          started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          finished_at TIMESTAMPTZ DEFAULT NULL
        );
      `);
      await tx.query(`CREATE INDEX IF NOT EXISTS idx_health_center_runs_started ON health_center_runs (started_at DESC);`);
    }
  },
  {
    id: '2026_11_27_005_audit_indexes_and_constraints',
    description: 'Ensure partial active reservation, integrity issue run_id, error_logs, and sync_log lookup indexes exist idempotently',
    async run(tx) {
      await tx.query(`ALTER TABLE reservations ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;`);
      await tx.query(`CREATE INDEX IF NOT EXISTS idx_reservations_deleted_at ON reservations (deleted_at) WHERE deleted_at IS NULL;`);
      await tx.query(`CREATE INDEX IF NOT EXISTS idx_reservations_src_id_active ON reservations (source_reservation_id) WHERE deleted_at IS NULL AND COALESCE(source_reservation_id, '') <> '';`);
      await tx.query(`CREATE INDEX IF NOT EXISTS idx_data_integrity_issues_run ON data_integrity_issues (run_id, created_at DESC);`);
      await tx.query(`CREATE INDEX IF NOT EXISTS idx_error_logs_created ON error_logs (created_at DESC);`);
      await tx.query(`CREATE INDEX IF NOT EXISTS idx_sync_log_started ON sync_log (started_at DESC);`);
    }
  },
  {
    id: '2026_11_27_006_integrity_schema_and_extensions_recalc',
    description: 'Enforce ON DELETE RESTRICT on customer_note_history.note_id, align customers.last_contact_ts TIMESTAMPTZ, verify notifications unique index & outbox columns, and recalculate reservations.extensions_count from extensions rows',
    async run(tx) {
      await tx.query(`
        CREATE TABLE IF NOT EXISTS data_integrity_runs (
          id TEXT PRIMARY KEY,
          trigger_type TEXT NOT NULL DEFAULT 'manual',
          run_mode TEXT NOT NULL DEFAULT 'manual',
          status TEXT NOT NULL DEFAULT 'completed',
          started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          finished_at TIMESTAMPTZ DEFAULT NULL,
          duration_ms INTEGER NOT NULL DEFAULT 0,
          rg_total_count INTEGER NOT NULL DEFAULT 0,
          neon_total_count INTEGER NOT NULL DEFAULT 0,
          reviewed_count INTEGER NOT NULL DEFAULT 0,
          discrepancies_count INTEGER NOT NULL DEFAULT 0,
          summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          scopes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
          error_message TEXT NOT NULL DEFAULT '',
          triggered_by_id TEXT NOT NULL DEFAULT '',
          triggered_by_name TEXT NOT NULL DEFAULT ''
        );
      `);
      await tx.query(`
        CREATE TABLE IF NOT EXISTS customers (
          id TEXT PRIMARY KEY,
          customer_key TEXT NOT NULL UNIQUE,
          full_name TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          country_code TEXT NOT NULL DEFAULT '+966',
          normalized_phone TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '',
          id_number TEXT NOT NULL DEFAULT '',
          id_type TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'جديد',
          status_override BOOLEAN NOT NULL DEFAULT FALSE,
          assigned_employee_id TEXT NOT NULL DEFAULT '',
          assigned_employee_name TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          tags JSONB NOT NULL DEFAULT '[]'::jsonb,
          source TEXT NOT NULL DEFAULT 'sync',
          last_contact_at TEXT NOT NULL DEFAULT '',
          last_contact_ts TIMESTAMPTZ DEFAULT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await tx.query(`
        CREATE TABLE IF NOT EXISTS customer_notes (
          id TEXT PRIMARY KEY,
          customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          reservation_id TEXT REFERENCES reservations(id) ON DELETE SET NULL,
          reservation_number TEXT NOT NULL DEFAULT '',
          note_type TEXT NOT NULL DEFAULT 'ملاحظة',
          content TEXT NOT NULL DEFAULT '',
          created_by_id TEXT NOT NULL DEFAULT '',
          created_by_name TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          problem_id TEXT NOT NULL DEFAULT '',
          problem_number TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL DEFAULT '',
          status_id TEXT NOT NULL DEFAULT '',
          status_name TEXT NOT NULL DEFAULT 'جديدة',
          status_color TEXT NOT NULL DEFAULT '#3b82f6',
          assigned_employee_id TEXT NOT NULL DEFAULT '',
          assigned_employee_name TEXT NOT NULL DEFAULT '',
          is_internal BOOLEAN NOT NULL DEFAULT FALSE,
          is_closed BOOLEAN NOT NULL DEFAULT FALSE,
          closed_at TIMESTAMPTZ DEFAULT NULL,
          closed_by_id TEXT NOT NULL DEFAULT '',
          closed_by_name TEXT NOT NULL DEFAULT '',
          source_section TEXT NOT NULL DEFAULT 'customers',
          updated_by_id TEXT NOT NULL DEFAULT '',
          updated_by_name TEXT NOT NULL DEFAULT '',
          deleted_at TIMESTAMPTZ DEFAULT NULL,
          deleted_by_id TEXT NOT NULL DEFAULT '',
          deleted_by_name TEXT NOT NULL DEFAULT ''
        );
      `);
      await tx.query(`
        CREATE TABLE IF NOT EXISTS customer_note_history (
          id TEXT PRIMARY KEY,
          note_id TEXT NOT NULL REFERENCES customer_notes(id) ON DELETE RESTRICT,
          customer_id TEXT NOT NULL DEFAULT '',
          action_type TEXT NOT NULL DEFAULT 'update',
          field_name TEXT NOT NULL DEFAULT '',
          old_value TEXT NOT NULL DEFAULT '',
          new_value TEXT NOT NULL DEFAULT '',
          details TEXT NOT NULL DEFAULT '',
          source_section TEXT NOT NULL DEFAULT 'customers',
          actor_id TEXT NOT NULL DEFAULT '',
          actor_name TEXT NOT NULL DEFAULT '',
          actor_role TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await tx.query(`ALTER TABLE data_integrity_runs ADD COLUMN IF NOT EXISTS run_mode TEXT NOT NULL DEFAULT 'manual';`);
      await tx.query(`ALTER TABLE customers ADD COLUMN IF NOT EXISTS last_contact_ts TIMESTAMPTZ DEFAULT NULL;`);

      // Ensure customers.last_contact_ts is TIMESTAMPTZ even if created earlier as TEXT
      const colQ = await tx.query<{ data_type: string }>(
        `SELECT data_type FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'customers' AND column_name = 'last_contact_ts'
         LIMIT 1`
      );
      const dt = String(colQ?.rows?.[0]?.data_type || '').toLowerCase();
      if (dt && dt !== 'timestamp with time zone') {
        await tx.query(
          `ALTER TABLE customers
           ALTER COLUMN last_contact_ts TYPE TIMESTAMPTZ
           USING CASE
             WHEN BTRIM(COALESCE(last_contact_ts::text, '')) ~ '^\\d{4}-\\d{2}-\\d{2}'
               THEN last_contact_ts::timestamptz
             ELSE NULL::timestamptz
           END;`
        );
      }

      // Ensure notifications deduplication & event_key partial unique index exist
      await ensureNotificationsSchemaAndIndexes(tx);

      // Enforce ON DELETE RESTRICT FK on customer_note_history.note_id -> customer_notes(id) non-destructively
      const fkQ = await tx.query<{ conname: string; condef: string }>(
        `SELECT c.conname, pg_get_constraintdef(c.oid) AS condef
         FROM pg_constraint c
         JOIN pg_class tbl ON tbl.oid = c.conrelid
         JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
         WHERE ns.nspname = 'public'
           AND tbl.relname = 'customer_note_history'
           AND c.contype = 'f'`
      );
      let hasRestrictFk = false;
      for (const fk of fkQ?.rows || []) {
        const def = String(fk.condef || '');
        const name = String(fk.conname || '');
        if (/REFERENCES\s+customer_notes\s*\(/i.test(def)) {
          if (/ON\s+DELETE\s+CASCADE/i.test(def)) {
            const safeIdent = `"${name.replace(/"/g, '""')}"`;
            await tx.query(`ALTER TABLE customer_note_history DROP CONSTRAINT IF EXISTS ${safeIdent};`);
          } else {
            hasRestrictFk = true;
          }
        }
      }
      if (!hasRestrictFk) {
        const orphanQ = await tx.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt
           FROM customer_note_history h
           LEFT JOIN customer_notes n ON n.id = h.note_id
           WHERE n.id IS NULL`
        );
        const orphanCount = Number(orphanQ?.rows?.[0]?.cnt || 0);
        await tx.query(
          `ALTER TABLE customer_note_history
           ADD CONSTRAINT fk_customer_note_history_note_id
           FOREIGN KEY (note_id) REFERENCES customer_notes(id) ON DELETE RESTRICT NOT VALID;`
        );
        if (orphanCount === 0) {
          await tx.query(`ALTER TABLE customer_note_history VALIDATE CONSTRAINT fk_customer_note_history_note_id;`);
        }
      }

      // Align sheets_mirror_outbox operational columns and claim index
      await tx.query(`ALTER TABLE sheets_mirror_outbox ADD COLUMN IF NOT EXISTS synced_at TIMESTAMPTZ DEFAULT NULL;`);
      await tx.query(`ALTER TABLE sheets_mirror_outbox ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ DEFAULT NULL;`);
      await tx.query(`ALTER TABLE sheets_mirror_outbox ADD COLUMN IF NOT EXISTS worker_id TEXT NOT NULL DEFAULT '';`);
      await tx.query(`ALTER TABLE sheets_mirror_outbox ADD COLUMN IF NOT EXISTS max_retries INTEGER NOT NULL DEFAULT 8;`);
      await tx.query(`ALTER TABLE sheets_mirror_outbox ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();`);
      await tx.query(
        `CREATE INDEX IF NOT EXISTS idx_sheets_outbox_pending_entity
         ON sheets_mirror_outbox (status, next_retry_at, created_at ASC)
         WHERE status IN ('pending', 'retry', 'processing');`
      );

      // Idempotent recalculation of extensions_count & has_extensions from extensions table
      await recalculateReservationExtensionCounts(tx);
    }
  },
  {
    id: '2026_11_27_007_customers_backfill_and_outbox_reliability',
    description: 'Backfill unlinked reservations to customers safely, normalize empty phone/id_type metadata, and add outbox error_history_json & idempotency index',
    run: async (tx) => {
      await tx.query(`ALTER TABLE sheets_mirror_outbox ADD COLUMN IF NOT EXISTS error_history_json JSONB NOT NULL DEFAULT '[]'::jsonb;`);
      await tx.query(
        `UPDATE sheets_mirror_outbox o
         SET idempotency_key = NULL
         WHERE COALESCE(o.idempotency_key, '') <> ''
           AND o.id IN (
             SELECT id FROM (
               SELECT id, ROW_NUMBER() OVER (PARTITION BY idempotency_key ORDER BY created_at DESC, id DESC) AS rn
               FROM sheets_mirror_outbox
               WHERE COALESCE(idempotency_key, '') <> ''
             ) dup WHERE dup.rn > 1
           )`
      );
      await tx.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_sheets_outbox_idempotency_key
         ON sheets_mirror_outbox (idempotency_key)
         WHERE COALESCE(idempotency_key, '') <> '';`
      );

      // Idempotently normalize customers.normalized_phone only when currently empty and phone has digits
      await runWithSavepoint(
        tx,
        'mig007_cust_norm_phone',
        () =>
          tx.query(
            `UPDATE customers
             SET normalized_phone = RIGHT(REGEXP_REPLACE(phone, '[^0-9]', '', 'g'), 12),
                 updated_at = NOW()
             WHERE COALESCE(TRIM(normalized_phone), '') = ''
               AND LENGTH(REGEXP_REPLACE(COALESCE(phone, ''), '[^0-9]', '', 'g')) >= 7`
          ),
        undefined
      );

      // Idempotently backfill unlinked reservations into customers without overwriting non-empty profile fields
      await runWithSavepoint(
        tx,
        'mig007_cust_backfill',
        async () => {
          const { backfillCustomersFromReservations } = await import('./customerHelpers.js');
          await backfillCustomersFromReservations(tx as any, { maxRows: 5000 });
        },
        undefined
      );
    }
  },
  {
    id: '2026_11_27_008_outbox_attempt_and_error_category',
    description: 'Add last_attempt_at and error_category columns + index to sheets_mirror_outbox',
    async run(tx) {
      await tx.query(`ALTER TABLE sheets_mirror_outbox ADD COLUMN IF NOT EXISTS error_category TEXT NOT NULL DEFAULT '';`);
      await tx.query(`ALTER TABLE sheets_mirror_outbox ADD COLUMN IF NOT EXISTS last_attempt_at TIMESTAMPTZ DEFAULT NULL;`);
      await tx.query(
        `UPDATE sheets_mirror_outbox
         SET error_category = CASE
           WHEN COALESCE(last_error, '') ~* 'UNAUTHORIZED|SYNC_API_SECRET|FORBIDDEN|HTTP_401|HTTP_403' THEN 'auth'
           WHEN COALESCE(last_error, '') ~* 'non-frozen' THEN 'sheet_frozen'
           WHEN COALESCE(last_error, '') ~* 'VALIDATION_ERROR|INVALID_GAS_URL|BLOCKED_BULK_DELETE|HTTP_400' THEN 'validation'
           WHEN COALESCE(last_error, '') ~* 'AbortError|timeout|ETIMEDOUT|aborted' THEN 'timeout'
           WHEN COALESCE(last_error, '') ~* '429|RATE_LIMIT' THEN 'rate_limit'
           WHEN COALESCE(last_error, '') ~* 'GAS HTTP 5' THEN 'upstream_5xx'
           ELSE error_category
         END
         WHERE status IN ('failed', 'retry') AND COALESCE(error_category, '') = '' AND COALESCE(last_error, '') <> ''`
      );
    }
  },
  {
    id: '2026_11_27_009_reclassify_outbox_auth_and_quarantine_bulk_delete',
    description: 'Reclassify historical outbox auth/frozen/bulk-delete errors cleanly without losing error text or timestamps',
    async run(tx) {
      await tx.query(
        `UPDATE sheets_mirror_outbox
         SET error_category = CASE
           WHEN COALESCE(last_error, '') ~* 'UNAUTHORIZED|SYNC_API_SECRET|FORBIDDEN|GAS_AUTH_REQUIRED|GAS_FORBIDDEN|HTTP_401|HTTP_403|INVALID_SECRET|غير صالح|غير متطابق|مفتاح المزامنة|accounts\\.google\\.com|ServiceLogin' THEN 'auth'
           WHEN COALESCE(last_error, '') ~* 'non-frozen|delete all non-frozen|الصفوف المجمدة|cannot delete all' THEN 'sheet_frozen'
           WHEN COALESCE(action, '') = 'deleteAllReservations' OR COALESCE(last_error, '') ~* 'VALIDATION_ERROR|INVALID_GAS_URL|BLOCKED_BULK_DELETE|QUARANTINED_BULK_DELETE|GAS_NOT_FOUND|HTTP_400|HTTP_404|HTTP_422' THEN 'validation'
           WHEN COALESCE(last_error, '') ~* 'AbortError|timeout|ETIMEDOUT|aborted' THEN 'timeout'
           WHEN COALESCE(last_error, '') ~* '429|RATE_LIMIT|TOO MANY REQUESTS' THEN 'rate_limit'
           WHEN COALESCE(last_error, '') ~* 'GAS HTTP 5' THEN 'upstream_5xx'
           WHEN COALESCE(last_error, '') ~* 'ECONN|ENOTFOUND|FETCH|NETWORK' THEN 'network'
           ELSE COALESCE(NULLIF(TRIM(error_category), ''), 'unknown')
         END
         WHERE status IN ('failed', 'retry')`
      );
    }
  },
  {
    id: '2026_11_28_010_outbox_lifecycle_and_classification_repair',
    description: 'Add Outbox lifecycle columns (started_at, finished_at, last_success_at, last_error_details_json), fix timeout misclassified as validation, and annotate empty stale-lock retries',
    async run(tx) {
      await tx.query(`ALTER TABLE sheets_mirror_outbox ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ DEFAULT NULL;`);
      await tx.query(`ALTER TABLE sheets_mirror_outbox ADD COLUMN IF NOT EXISTS finished_at TIMESTAMPTZ DEFAULT NULL;`);
      await tx.query(`ALTER TABLE sheets_mirror_outbox ADD COLUMN IF NOT EXISTS last_success_at TIMESTAMPTZ DEFAULT NULL;`);
      await tx.query(`ALTER TABLE sheets_mirror_outbox ADD COLUMN IF NOT EXISTS last_error_details_json JSONB NOT NULL DEFAULT '{}'::jsonb;`);
      // Fix rows where AbortError / 'This operation was aborted' was misclassified as validation
      await tx.query(
        `UPDATE sheets_mirror_outbox
         SET error_category = 'timeout',
             updated_at = NOW()
         WHERE status IN ('failed', 'dead_letter', 'retry')
           AND COALESCE(last_error, '') ~* 'AbortError|timeout|ETIMEDOUT|aborted|TimeoutError|LOCK_TIMEOUT_RECOVERED|operation was aborted'
           AND COALESCE(error_category, '') <> 'timeout'`
      );
      // Backfill last_success_at on already sent/completed rows
      await tx.query(
        `UPDATE sheets_mirror_outbox
         SET last_success_at = COALESCE(last_success_at, synced_at, processed_at, updated_at),
             finished_at = COALESCE(finished_at, synced_at, processed_at, updated_at)
         WHERE status IN ('sent', 'completed')
           AND (last_success_at IS NULL OR finished_at IS NULL)`
      );
      // Annotate existing stale-lock 'retry' rows that were recovered with empty last_error & retry_count=0
      await tx.query(
        `UPDATE sheets_mirror_outbox
         SET last_error = 'LOCK_TIMEOUT_RECOVERED: تعثرت عملية المعالجة السابقة (انتهاء مهلة الخادم/القفل) قبل تسجيل النتيجة؛ تمت جدولتها لإعادة المحاولة بأمان.',
             error_category = 'timeout',
             retry_count = GREATEST(COALESCE(retry_count, 0), 1),
             last_attempt_at = COALESCE(last_attempt_at, locked_at, updated_at, NOW()),
             finished_at = COALESCE(finished_at, updated_at, NOW()),
             updated_at = NOW()
         WHERE status = 'retry'
           AND COALESCE(TRIM(last_error), '') = ''`
      );
    }
  },
  {
    id: '2026_11_28_011_outbox_correlation_batch_and_canonical_status',
    description: 'Add correlation_id and batch_id to sheets_mirror_outbox, canonicalize sent/failed statuses to completed/dead_letter without deleting rows, and quarantine any deleteAllReservations entries',
    async run(tx) {
      await tx.query(`ALTER TABLE sheets_mirror_outbox ADD COLUMN IF NOT EXISTS correlation_id TEXT NOT NULL DEFAULT '';`);
      await tx.query(`ALTER TABLE sheets_mirror_outbox ADD COLUMN IF NOT EXISTS batch_id TEXT NOT NULL DEFAULT '';`);
      await tx.query(`CREATE INDEX IF NOT EXISTS idx_sheets_outbox_corr_id ON sheets_mirror_outbox (correlation_id) WHERE COALESCE(correlation_id, '') <> '';`);
      await tx.query(
        `UPDATE sheets_mirror_outbox
         SET status = 'dead_letter',
             error_category = 'validation',
             locked_at = NULL,
             worker_id = '',
             last_error = CASE
               WHEN COALESCE(NULLIF(TRIM(last_error), ''), '') <> '' THEN last_error
               ELSE 'QUARANTINED_BULK_DELETE: عملية deleteAllReservations محظورة لحماية بيانات Google Sheets.'
             END,
             updated_at = NOW()
         WHERE COALESCE(action, '') = 'deleteAllReservations'
           AND status IN ('pending', 'processing', 'retry', 'failed')`
      );
      await tx.query(
        `UPDATE sheets_mirror_outbox
         SET status = 'completed',
             updated_at = NOW()
         WHERE status = 'sent'`
      );
      await tx.query(
        `UPDATE sheets_mirror_outbox
         SET status = 'dead_letter',
             updated_at = NOW()
         WHERE status = 'failed'`
      );
    }
  },
  {
    id: '2026_11_28_012_outbox_idempotency_backfill',
    description: 'Backfill deterministic unique idempotency_key on all sheets_mirror_outbox rows with missing keys without altering retry_count or status',
    async run(tx) {
      await tx.query(
        `UPDATE sheets_mirror_outbox
         SET idempotency_key = LEFT(
               COALESCE(NULLIF(TRIM(entity_type), ''), 'Record') || ':' ||
               COALESCE(NULLIF(TRIM(entity_id), ''), id) || ':' ||
               COALESCE(NULLIF(TRIM(action), ''), 'unknown') || ':legacy:' || id,
               180
             ),
             updated_at = NOW()
         WHERE COALESCE(TRIM(idempotency_key), '') = ''`
      );
    }
  },
  {
    id: '2026_11_28_013_knowledge_base_module',
    description: 'Create Knowledge Base normalized tables (kb_companies, kb_branches, kb_policies, kb_faqs, kb_quick_replies, kb_revisions) and indexes idempotently',
    async run(tx) {
      const ddls = [
        `CREATE TABLE IF NOT EXISTS kb_companies (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL DEFAULT '',
          normalized_name TEXT NOT NULL DEFAULT '',
          logo_url TEXT NOT NULL DEFAULT '',
          short_description TEXT NOT NULL DEFAULT '',
          images_json JSONB NOT NULL DEFAULT '[]'::jsonb,
          phone TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '',
          website TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'active',
          cities_json JSONB NOT NULL DEFAULT '[]'::jsonb,
          service_types_json JSONB NOT NULL DEFAULT '[]'::jsonb,
          internal_notes TEXT NOT NULL DEFAULT '',
          created_by_id TEXT NOT NULL DEFAULT '',
          created_by_name TEXT NOT NULL DEFAULT '',
          updated_by_id TEXT NOT NULL DEFAULT '',
          updated_by_name TEXT NOT NULL DEFAULT '',
          deleted_at TIMESTAMPTZ DEFAULT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS kb_branches (
          id TEXT PRIMARY KEY,
          company_id TEXT NOT NULL REFERENCES kb_companies(id) ON DELETE CASCADE,
          branch_name TEXT NOT NULL DEFAULT '',
          normalized_key TEXT NOT NULL DEFAULT '',
          city TEXT NOT NULL DEFAULT '',
          district TEXT NOT NULL DEFAULT '',
          full_address TEXT NOT NULL DEFAULT '',
          google_maps_url TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          working_hours TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'active',
          services_json JSONB NOT NULL DEFAULT '[]'::jsonb,
          notes TEXT NOT NULL DEFAULT '',
          created_by_id TEXT NOT NULL DEFAULT '',
          created_by_name TEXT NOT NULL DEFAULT '',
          updated_by_id TEXT NOT NULL DEFAULT '',
          updated_by_name TEXT NOT NULL DEFAULT '',
          deleted_at TIMESTAMPTZ DEFAULT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS kb_policies (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL DEFAULT '',
          normalized_key TEXT NOT NULL DEFAULT '',
          description_html TEXT NOT NULL DEFAULT '',
          description_text TEXT NOT NULL DEFAULT '',
          section_key TEXT NOT NULL DEFAULT 'rental_gate_policies',
          category TEXT NOT NULL DEFAULT 'rental_gate',
          company_id TEXT NOT NULL DEFAULT '',
          city TEXT NOT NULL DEFAULT '',
          keywords_json JSONB NOT NULL DEFAULT '[]'::jsonb,
          attachments_json JSONB NOT NULL DEFAULT '[]'::jsonb,
          publish_status TEXT NOT NULL DEFAULT 'published',
          usage_count INTEGER NOT NULL DEFAULT 0,
          search_hit_count INTEGER NOT NULL DEFAULT 0,
          created_by_id TEXT NOT NULL DEFAULT '',
          created_by_name TEXT NOT NULL DEFAULT '',
          updated_by_id TEXT NOT NULL DEFAULT '',
          updated_by_name TEXT NOT NULL DEFAULT '',
          deleted_at TIMESTAMPTZ DEFAULT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS kb_faqs (
          id TEXT PRIMARY KEY,
          question TEXT NOT NULL DEFAULT '',
          normalized_key TEXT NOT NULL DEFAULT '',
          answer_html TEXT NOT NULL DEFAULT '',
          answer_text TEXT NOT NULL DEFAULT '',
          category TEXT NOT NULL DEFAULT 'general',
          company_id TEXT NOT NULL DEFAULT '',
          keywords_json JSONB NOT NULL DEFAULT '[]'::jsonb,
          publish_status TEXT NOT NULL DEFAULT 'published',
          usage_count INTEGER NOT NULL DEFAULT 0,
          search_hit_count INTEGER NOT NULL DEFAULT 0,
          created_by_id TEXT NOT NULL DEFAULT '',
          created_by_name TEXT NOT NULL DEFAULT '',
          updated_by_id TEXT NOT NULL DEFAULT '',
          updated_by_name TEXT NOT NULL DEFAULT '',
          deleted_at TIMESTAMPTZ DEFAULT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS kb_quick_replies (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL DEFAULT '',
          normalized_key TEXT NOT NULL DEFAULT '',
          message_text TEXT NOT NULL DEFAULT '',
          category TEXT NOT NULL DEFAULT 'greeting',
          keywords_json JSONB NOT NULL DEFAULT '[]'::jsonb,
          language TEXT NOT NULL DEFAULT 'ar',
          company_id TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'active',
          usage_count INTEGER NOT NULL DEFAULT 0,
          created_by_id TEXT NOT NULL DEFAULT '',
          created_by_name TEXT NOT NULL DEFAULT '',
          updated_by_id TEXT NOT NULL DEFAULT '',
          updated_by_name TEXT NOT NULL DEFAULT '',
          deleted_at TIMESTAMPTZ DEFAULT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE TABLE IF NOT EXISTS kb_revisions (
          id TEXT PRIMARY KEY,
          entity_type TEXT NOT NULL DEFAULT '',
          entity_id TEXT NOT NULL DEFAULT '',
          action_type TEXT NOT NULL DEFAULT '',
          title_snapshot TEXT NOT NULL DEFAULT '',
          before_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          after_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          actor_id TEXT NOT NULL DEFAULT '',
          actor_name TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_kb_companies_norm_name_active ON kb_companies (normalized_name) WHERE deleted_at IS NULL AND normalized_name <> ''`,
        `CREATE INDEX IF NOT EXISTS idx_kb_companies_status_upd ON kb_companies (status, updated_at DESC) WHERE deleted_at IS NULL`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_kb_branches_norm_key_active ON kb_branches (normalized_key) WHERE deleted_at IS NULL AND normalized_key <> ''`,
        `CREATE INDEX IF NOT EXISTS idx_kb_branches_company_city ON kb_branches (company_id, city, status) WHERE deleted_at IS NULL`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_kb_policies_norm_key_active ON kb_policies (normalized_key) WHERE deleted_at IS NULL AND normalized_key <> ''`,
        `CREATE INDEX IF NOT EXISTS idx_kb_policies_sec_cat ON kb_policies (section_key, category, publish_status, updated_at DESC) WHERE deleted_at IS NULL`,
        `CREATE INDEX IF NOT EXISTS idx_kb_policies_company ON kb_policies (company_id, city) WHERE deleted_at IS NULL`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_kb_faqs_norm_key_active ON kb_faqs (normalized_key) WHERE deleted_at IS NULL AND normalized_key <> ''`,
        `CREATE INDEX IF NOT EXISTS idx_kb_faqs_cat_usage ON kb_faqs (category, publish_status, usage_count DESC, updated_at DESC) WHERE deleted_at IS NULL`,
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_kb_quick_replies_norm_key_active ON kb_quick_replies (normalized_key) WHERE deleted_at IS NULL AND normalized_key <> ''`,
        `CREATE INDEX IF NOT EXISTS idx_kb_quick_replies_cat_lang ON kb_quick_replies (category, language, status, usage_count DESC) WHERE deleted_at IS NULL`,
        `CREATE INDEX IF NOT EXISTS idx_kb_revisions_entity_created ON kb_revisions (entity_type, entity_id, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_kb_revisions_created ON kb_revisions (created_at DESC)`
      ];
      for (const ddl of ddls) {
        await tx.query(ddl);
      }
    }
  },
  {
    id: '2026_11_28_015_kb_companies_source_cars',
    description: 'Add source_company_id, cars_json, cars_count, and last_synced_at columns and index on kb_companies',
    async run(tx) {
      await tx.query(`ALTER TABLE kb_companies ADD COLUMN IF NOT EXISTS source_company_id TEXT NOT NULL DEFAULT ''`);
      await tx.query(`ALTER TABLE kb_companies ADD COLUMN IF NOT EXISTS cars_json JSONB NOT NULL DEFAULT '[]'::jsonb`);
      await tx.query(`ALTER TABLE kb_companies ADD COLUMN IF NOT EXISTS cars_count INTEGER NOT NULL DEFAULT 0`);
      await tx.query(`ALTER TABLE kb_companies ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMPTZ DEFAULT NULL`);
      await tx.query(`CREATE INDEX IF NOT EXISTS idx_kb_companies_source_id_active ON kb_companies (source_company_id) WHERE deleted_at IS NULL AND source_company_id <> ''`);
    }
  },
  {
    id: '2026_11_29_014_sync_observability_and_control',
    description: 'Add sync run telemetry, performance breakdown, pause/stop control columns to sync_worker_state and sync_log, and align safe 5m default',
    async run(tx) {
      const ddls = [
        `ALTER TABLE sync_worker_state ADD COLUMN IF NOT EXISTS current_run_id TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE sync_worker_state ADD COLUMN IF NOT EXISTS last_successful_run_id TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE sync_worker_state ADD COLUMN IF NOT EXISTS api_response_ms INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE sync_worker_state ADD COLUMN IF NOT EXISTS db_processing_ms INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE sync_worker_state ADD COLUMN IF NOT EXISTS avg_duration_ms INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE sync_worker_state ADD COLUMN IF NOT EXISTS failed_count INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE sync_worker_state ADD COLUMN IF NOT EXISTS retry_count INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE sync_worker_state ADD COLUMN IF NOT EXISTS remaining_count INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE sync_worker_state ADD COLUMN IF NOT EXISTS paused_by TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE sync_worker_state ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ DEFAULT NULL`,
        `ALTER TABLE sync_worker_state ADD COLUMN IF NOT EXISTS stop_requested_at TIMESTAMPTZ DEFAULT NULL`,
        `ALTER TABLE sync_worker_state ADD COLUMN IF NOT EXISTS concurrent_detected_count INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE sync_worker_state ALTER COLUMN interval_seconds SET DEFAULT 300`,
        `ALTER TABLE sync_worker_state ALTER COLUMN interval_value SET DEFAULT 5`,
        `ALTER TABLE sync_worker_state ALTER COLUMN interval_unit SET DEFAULT 'minutes'`,
        `ALTER TABLE sync_log ADD COLUMN IF NOT EXISTS run_id TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE sync_log ADD COLUMN IF NOT EXISTS api_response_ms INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE sync_log ADD COLUMN IF NOT EXISTS db_processing_ms INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE sync_log ADD COLUMN IF NOT EXISTS failed_count INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE sync_log ADD COLUMN IF NOT EXISTS retry_count INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE sync_log ADD COLUMN IF NOT EXISTS remaining_count INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE sync_log ADD COLUMN IF NOT EXISTS cancelled BOOLEAN NOT NULL DEFAULT FALSE`,
        `CREATE INDEX IF NOT EXISTS idx_sync_log_run_id ON sync_log (run_id) WHERE COALESCE(run_id, '') <> ''`
      ];
      for (const ddl of ddls) {
        await tx.query(ddl);
      }
    }
  },
  {
    id: '2026_11_29_015_performance_composite_indexes',
    description: 'Add composite indexes for paginated lists, outbox filtered preview, follow-ups, problems, and activity_log',
    async run(tx) {
      const ddls = [
        `CREATE INDEX IF NOT EXISTS idx_follow_ups_status_date_created ON follow_ups (status, follow_up_date, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_problems_updated_desc ON problems (updated_at DESC, id)`,
        `CREATE INDEX IF NOT EXISTS idx_activity_log_entity_date_created ON activity_log (entity_type, log_date, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_sheets_outbox_status_action_created ON sheets_mirror_outbox (status, action, created_at DESC)`
      ];
      for (const ddl of ddls) {
        await tx.query(ddl);
      }
    }
  },
  {
    id: '2026_12_09_016_kanban_categories_error_center_and_request_monitor',
    description: 'Add followup_card_orders, api_request_logs, card_type/kanban_position, activity operation_source, and Error Center metadata columns',
    async run(tx) {
      const ddls = [
        `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS card_type TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS kanban_position INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE follow_ups ADD COLUMN IF NOT EXISTS card_type TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE follow_ups ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE activity_log ADD COLUMN IF NOT EXISTS operation_source TEXT NOT NULL DEFAULT 'ui'`,
        `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS error_code TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'application'`,
        `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS severity TEXT NOT NULL DEFAULT 'error'`,
        `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS affected_service TEXT NOT NULL DEFAULT 'backend'`,
        `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
        `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
        `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS occurrences INTEGER NOT NULL DEFAULT 1`,
        `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS root_cause TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS suggested_fix TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS resolution_status TEXT NOT NULL DEFAULT 'open'`,
        `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS resolved_by_id TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS resolved_by_name TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ DEFAULT NULL`,
        `ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS resolution_note TEXT NOT NULL DEFAULT ''`,
        `CREATE TABLE IF NOT EXISTS followup_card_orders (
          employee_id TEXT NOT NULL,
          card_id TEXT NOT NULL,
          status_bucket TEXT NOT NULL DEFAULT 'new',
          sort_order INTEGER NOT NULL DEFAULT 0,
          card_type TEXT NOT NULL DEFAULT '',
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (employee_id, card_id)
        )`,
        `CREATE INDEX IF NOT EXISTS idx_followup_card_orders_emp_bucket ON followup_card_orders (employee_id, status_bucket, sort_order ASC)`,
        `CREATE TABLE IF NOT EXISTS api_request_logs (
          id TEXT PRIMARY KEY,
          request_id TEXT NOT NULL DEFAULT '',
          correlation_id TEXT NOT NULL DEFAULT '',
          direction TEXT NOT NULL DEFAULT 'inbound',
          endpoint TEXT NOT NULL DEFAULT '',
          method TEXT NOT NULL DEFAULT 'POST',
          status_code INTEGER NOT NULL DEFAULT 200,
          duration_ms INTEGER NOT NULL DEFAULT 0,
          actor_id TEXT NOT NULL DEFAULT '',
          actor_role TEXT NOT NULL DEFAULT '',
          error_message TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_api_request_logs_created ON api_request_logs (created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_api_request_logs_status_created ON api_request_logs (status_code, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_error_logs_res_status_seen ON error_logs (resolution_status, last_seen_at DESC)`
      ];
      for (const ddl of ddls) {
        await tx.query(ddl);
      }
    }
  },
  {
    id: '2026_12_11_017_row_version_delta_sync_and_checkpoints_integrity',
    description: 'Ensure change_events, row_version columns + BEFORE UPDATE triggers across all 11 versioned tables, reservations.source_updated_at, sync_checkpoints metrics columns, and delta sync indexes',
    async run(tx) {
      const ddls = [
        `CREATE TABLE IF NOT EXISTS change_events (
          seq BIGSERIAL UNIQUE,
          event_id TEXT PRIMARY KEY,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL DEFAULT '',
          operation_type TEXT NOT NULL DEFAULT 'update',
          changed_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
          payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          version BIGINT NOT NULL DEFAULT 1,
          row_version INTEGER NOT NULL DEFAULT 1,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          employee_id TEXT NOT NULL DEFAULT '',
          transaction_id TEXT NOT NULL DEFAULT '',
          delivered_count INTEGER NOT NULL DEFAULT 0,
          delivery_status TEXT NOT NULL DEFAULT 'recorded',
          last_error TEXT NOT NULL DEFAULT ''
        )`,
        `CREATE INDEX IF NOT EXISTS idx_change_events_seq_asc ON change_events (seq ASC)`,
        `CREATE INDEX IF NOT EXISTS idx_change_events_created_desc ON change_events (created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_change_events_entity_created ON change_events (entity_type, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_change_events_tx_id ON change_events (transaction_id) WHERE transaction_id <> ''`,
        `CREATE INDEX IF NOT EXISTS idx_change_events_delivery_status ON change_events (delivery_status, created_at DESC)`,
        `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1`,
        `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS source_updated_at TIMESTAMPTZ DEFAULT NULL`,
        `ALTER TABLE follow_ups ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1`,
        `ALTER TABLE problems ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1`,
        `ALTER TABLE issues ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1`,
        `ALTER TABLE customers ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1`,
        `ALTER TABLE customer_notes ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1`,
        `ALTER TABLE employees ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1`,
        `ALTER TABLE settings ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1`,
        `ALTER TABLE shift_announcements ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1`,
        `ALTER TABLE employee_delegations ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1`,
        `ALTER TABLE extensions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
        `ALTER TABLE extensions ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1`,
        `ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS entity_type TEXT NOT NULL DEFAULT 'reservations'`,
        `ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS last_updated_at_cursor TIMESTAMPTZ DEFAULT NULL`,
        `ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS last_run_id TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS last_page INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS processed_count INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS inserted_count INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS updated_count INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS skipped_count INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS error_count INTEGER NOT NULL DEFAULT 0`,
        `CREATE INDEX IF NOT EXISTS idx_reservations_source_updated_desc ON reservations (source_updated_at DESC NULLS LAST) WHERE deleted_at IS NULL`,
        `CREATE INDEX IF NOT EXISTS idx_customers_updated_desc ON customers (updated_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_customer_notes_updated_desc ON customer_notes (updated_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_follow_up_history_changed_desc ON follow_up_history (changed_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_problem_updates_created_desc ON problem_updates (created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_extensions_updated_desc ON extensions (updated_at DESC, synced_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_employees_updated_desc ON employees (updated_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_settings_updated_desc ON settings (updated_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_roles_updated_desc ON roles (updated_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_employee_delegations_updated_desc ON employee_delegations (updated_at DESC)`
      ];
      for (const ddl of ddls) {
        await tx.query(ddl);
      }

      const triggerFnSql = `CREATE OR REPLACE FUNCTION rg_bump_row_version() RETURNS trigger AS $$
BEGIN
  IF NEW.row_version IS NULL THEN
    NEW.row_version := COALESCE(OLD.row_version, 1) + 1;
  ELSIF NEW.row_version IS NOT DISTINCT FROM OLD.row_version THEN
    NEW.row_version := COALESCE(OLD.row_version, 1) + 1;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql`;
      await tx.query(triggerFnSql);

      const rvTables = [
        'reservations',
        'follow_ups',
        'problems',
        'issues',
        'customers',
        'customer_notes',
        'employees',
        'settings',
        'shift_announcements',
        'employee_delegations',
        'extensions'
      ];
      for (const tbl of rvTables) {
        await tx.query(`DROP TRIGGER IF EXISTS trg_rg_bump_rv_${tbl} ON ${tbl}`);
        await tx.query(`CREATE TRIGGER trg_rg_bump_rv_${tbl} BEFORE UPDATE ON ${tbl} FOR EACH ROW EXECUTE FUNCTION rg_bump_row_version()`);
      }
    }
  },
  {
    id: '2026_12_14_018_created_reservations_workflow',
    description: 'Add Created (CREATED) reservations workflow columns, audit history table, and partial composite indexes',
    run: async (tx) => {
      const ddls = [
        `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS created_workflow_state TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS created_claimed_by_id TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS created_claimed_by_name TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS created_claimed_at TIMESTAMPTZ DEFAULT NULL`,
        `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS created_transferred_at TIMESTAMPTZ DEFAULT NULL`,
        `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS created_source_status TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS created_last_checked_at TIMESTAMPTZ DEFAULT NULL`,
        `CREATE TABLE IF NOT EXISTS created_reservation_history (
          id TEXT PRIMARY KEY,
          reservation_id TEXT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
          source_reservation_id TEXT NOT NULL DEFAULT '',
          reservation_number TEXT NOT NULL DEFAULT '',
          event_type TEXT NOT NULL DEFAULT '',
          from_state TEXT NOT NULL DEFAULT '',
          to_state TEXT NOT NULL DEFAULT '',
          api_status_code TEXT NOT NULL DEFAULT '',
          actor_id TEXT NOT NULL DEFAULT '',
          actor_name TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          meta JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
        `CREATE INDEX IF NOT EXISTS idx_reservations_created_wf_state ON reservations (created_workflow_state, updated_at DESC) WHERE deleted_at IS NULL AND created_workflow_state <> ''`,
        `CREATE INDEX IF NOT EXISTS idx_reservations_created_claimer ON reservations (created_claimed_by_id, created_workflow_state) WHERE deleted_at IS NULL AND created_workflow_state IN ('created', 'claimed')`,
        `CREATE INDEX IF NOT EXISTS idx_created_res_history_res_created ON created_reservation_history (reservation_id, created_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_created_res_history_event_created ON created_reservation_history (event_type, created_at DESC)`
      ];
      for (const ddl of ddls) {
        await tx.query(ddl);
      }
    }
  },
  {
    id: '2026_12_15_019_autosync_modes_dates_and_indexes',
    description: 'Add auto_sync_mode, sync_log & worker unchanged/canonical columns, and Riyadh-TZ date/lifecycle indexes',
    run: async (tx) => {
      const ddls = [
        `INSERT INTO settings (key, value, updated_by, updated_at)
         VALUES ('auto_sync_mode', 'fetch_new_and_update_existing', 'SYSTEM', NOW())
         ON CONFLICT (key) DO NOTHING`,
        `ALTER TABLE sync_log ADD COLUMN IF NOT EXISTS sync_mode TEXT NOT NULL DEFAULT 'fetch_new_and_update_existing'`,
        `ALTER TABLE sync_log ADD COLUMN IF NOT EXISTS unchanged_count INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE sync_log ADD COLUMN IF NOT EXISTS canonical_status TEXT NOT NULL DEFAULT ''`,
        `ALTER TABLE sync_worker_state ADD COLUMN IF NOT EXISTS auto_sync_mode TEXT NOT NULL DEFAULT 'fetch_new_and_update_existing'`,
        `ALTER TABLE sync_worker_state ADD COLUMN IF NOT EXISTS last_unchanged_count INTEGER NOT NULL DEFAULT 0`,
        `ALTER TABLE sync_worker_state ADD COLUMN IF NOT EXISTS canonical_status TEXT NOT NULL DEFAULT 'Idle'`,
        `CREATE INDEX IF NOT EXISTS idx_reservations_created_at_riyadh_date ON reservations (((created_at AT TIME ZONE 'Asia/Riyadh')::date)) WHERE deleted_at IS NULL`,
        `CREATE INDEX IF NOT EXISTS idx_reservations_updated_at_riyadh_date ON reservations (((updated_at AT TIME ZONE 'Asia/Riyadh')::date)) WHERE deleted_at IS NULL`,
        `CREATE INDEX IF NOT EXISTS idx_reservations_start_date_prefix ON reservations (LEFT(start_date, 10), source_order ASC NULLS LAST) WHERE deleted_at IS NULL`,
        `CREATE INDEX IF NOT EXISTS idx_reservations_created_wf_created_at ON reservations (created_workflow_state, created_at DESC) WHERE deleted_at IS NULL AND created_workflow_state IN ('created', 'claimed')`,
        `CREATE INDEX IF NOT EXISTS idx_sync_log_mode_started ON sync_log (sync_mode, started_at DESC)`
      ];
      for (const ddl of ddls) {
        await tx.query(ddl);
      }
    }
  }
];

export async function runAuditAndHealthMigrations(executor: DbExecutor): Promise<string[]> {
  const safeExec = ensureDbExecutor(executor);
  const appliedIds: string[] = [];
  let alreadyApplied = new Set<string>();
  try {
    const res = await safeExec.query<{ id: string }>(`SELECT id FROM schema_migrations`);
    alreadyApplied = new Set((res?.rows || []).map((r) => String(r.id || '')));
  } catch {
    return appliedIds;
  }

  for (const mig of AUDIT_AND_HEALTH_MIGRATIONS) {
    if (alreadyApplied.has(mig.id)) continue;
    const checksum = crypto.createHash('sha256').update(`${mig.id}:${mig.description}`).digest('hex').slice(0, 16);
    try {
      await safeExec.withTransaction(async (tx) => {
        await mig.run(tx);
        await tx.query(
          `INSERT INTO schema_migrations (id, description, checksum, applied_at)
           VALUES ($1, $2, $3, NOW())
           ON CONFLICT (id) DO NOTHING`,
          [mig.id, mig.description, checksum]
        );
      });
      appliedIds.push(mig.id);
    } catch (err: any) {
      console.warn(`Audit migration ${mig.id} deferred:`, String(err?.message || err).slice(0, 200));
    }
  }
  return appliedIds;
}

export async function ensureSchemaInitialized(executor: DbExecutor): Promise<void> {
  const safeExec = ensureDbExecutor(executor);
  if ((safeExec as any)?.__isGatewayExecutor === true) {
    await ensureGatewaySchema();
    return;
  }

  const state = getPgSingletonState();
  if (state.schemaInitialized) return;
  if (state.schemaInitPromise) return state.schemaInitPromise;

  state.schemaInitPromise = (async () => {
    try {
      const check = await safeExec.query<{ reg: string | null; all_ok?: boolean }>(
        `SELECT
          to_regclass('public.employees') AS reg,
          (
            to_regclass('public.employees') IS NOT NULL AND
            to_regclass('public.activity_log') IS NOT NULL AND
            to_regclass('public.sync_log') IS NOT NULL AND
            to_regclass('public.reservations') IS NOT NULL AND
            to_regclass('public.settings') IS NOT NULL AND
            to_regclass('public.sessions') IS NOT NULL
          ) AS all_ok`
      );
      const row = check.rows[0];
      const exists = Boolean(row && row.reg && row.all_ok !== false);
      if (!exists) {
        const schemaSql = loadSchemaSql();
        await safeExec.query(schemaSql);
      } else {
        await ensureUiOverridesColumns(safeExec);
        for (const ddl of INCREMENTAL_EXISTING_DB_MIGRATIONS) {
          await runOptionalDdl(safeExec, ddl);
        }
      }
      await runVersionedMigrations(safeExec);
      await runAuditAndHealthMigrations(safeExec);
      await ensureNotificationsSchemaAndIndexes(safeExec);
      await runLifecycleAndNationalIdMaintenance(safeExec);
      state.schemaInitialized = true;
    } finally {
      state.schemaInitPromise = null;
    }
  })();

  return state.schemaInitPromise;
}

const NEVER_EXCLUDED_LIFECYCLE = new Set([
  'cancelled', 'canceled', 'declined', 'rejected', 'refused',
  'cancelled_by_customer', 'canceled_by_customer', 'cancelled_by_client', 'canceled_by_client',
  'cancelled_by_user', 'canceled_by_user', 'cancelled_by_admin', 'canceled_by_admin',
  'cancelled_by_provider', 'canceled_by_provider', 'cancelled_by_company', 'canceled_by_company',
  'customer_cancelled', 'customer_canceled', 'user_cancelled', 'user_canceled',
  'client_cancelled', 'client_canceled', 'admin_cancelled', 'admin_canceled',
  'provider_cancelled', 'provider_canceled', 'company_cancelled', 'company_canceled',
  'system_cancelled', 'system_canceled', 'auto_cancelled', 'auto_canceled',
  'rejected_by_admin', 'rejected_by_company', 'rejected_by_provider',
  'rejected_by_customer', 'rejected_by_client', 'rejected_by_user',
  'provider_rejected', 'admin_rejected', 'company_rejected',
  'customer_rejected', 'client_rejected', 'user_rejected',
  'auto_rejected', 'system_rejected',
  'declined_by_admin', 'declined_by_company', 'declined_by_provider',
  'refused_by_admin', 'refused_by_company', 'refused_by_provider',
  'ملغي', 'ملغى', 'ملغاة', 'ملغي من العميل', 'ملغى من العميل', 'ملغي من الشركة', 'ملغى من الشركة',
  'ملغي من الادارة', 'ملغي من الإدارة', 'تم الإلغاء', 'تم الالغاء', 'تم الالغاء من العميل', 'تم الإلغاء من العميل',
  'مرفوض', 'مرفوضة', 'مرفوض من الموقع', 'تم الرفض', 'تم الرفض من الشركة', 'تم الرفض من المزود',
  'مرفوض من الشركة', 'مرفوض من المزود', 'مرفوض من الإدارة', 'مرفوض تلقائيا', 'مرفوض تلقائياً'
]);

const EXPLICIT_ACTIVE_SOURCE_CODES = `('confirmed','completed','finished','finished_by_driver','closed','ended','active','started','in_progress','booked','reserved','delivered','picked_up','received','on_rent','rented','car_received','ongoing','returned','extended','automatically_extended','approved','accepted','admin_approved','paid','wallet_paid','paid_by_wallet','paid_wallet','hold','on_hold','onhold','pending','new','created')`;
const EXPLICIT_CANCELLED_SOURCE_CODES = `('cancelled','canceled','cancelled_by_customer','canceled_by_customer','cancelled_by_client','canceled_by_client','cancelled_by_user','canceled_by_user','cancelled_by_admin','canceled_by_admin','cancelled_by_provider','canceled_by_provider','cancelled_by_company','canceled_by_company','customer_cancelled','customer_canceled','user_cancelled','user_canceled','client_cancelled','client_canceled','admin_cancelled','admin_canceled','provider_cancelled','provider_canceled','company_cancelled','company_canceled','system_cancelled','system_canceled','auto_cancelled','auto_canceled')`;
const EXPLICIT_REJECTED_SOURCE_CODES = `('rejected','declined','refused','rejected_by_admin','rejected_by_company','rejected_by_provider','rejected_by_customer','rejected_by_client','rejected_by_user','provider_rejected','company_rejected','admin_rejected','customer_rejected','client_rejected','user_rejected','auto_rejected','system_rejected','declined_by_admin','declined_by_company','declined_by_provider','declined_by_user','declined_by_client','declined_by_customer','refused_by_admin','refused_by_company','refused_by_provider','refused_by_user','refused_by_client','refused_by_customer')`;

export async function normalizeSwappedRgReservationNumbers(client: DbClient): Promise<number> {
  let repairedCount = 0;
  try {
    const candRes = await client.query<{
      id: string;
      source_reservation_id: string;
      reservation_number: string;
      reference_number: string;
    }>(
      `SELECT id, source_reservation_id, reservation_number, reference_number
       FROM reservations
       WHERE COALESCE(source_reservation_id, '') <> ''
         AND reservation_number <> source_reservation_id
         AND UPPER(TRIM(COALESCE(reservation_number, ''))) LIKE 'RG-%'
         AND (
           COALESCE(reference_number, '') = ''
           OR reference_number = reservation_number
           OR reference_number = source_reservation_id
         )`
    );
    const candidates = candRes?.rows || [];
    if (candidates.length === 0) return 0;

    const existingNumsRes = await client.query<{ reservation_number: string }>(`SELECT reservation_number FROM reservations`);
    const usedNums = new Set((existingNumsRes?.rows || []).map((r) => String(r.reservation_number || '').trim()).filter(Boolean));

    for (const c of candidates) {
      const oldNum = String(c.reservation_number || '').trim();
      const targetNum = String(c.source_reservation_id || '').trim();
      const targetRef = oldNum.toUpperCase().startsWith('RG-') ? oldNum : String(c.reference_number || '').trim();
      if (!oldNum || !targetNum || oldNum === targetNum || usedNums.has(targetNum)) continue;

      await runWithSavepoint(client, `norm_rg_${targetNum}`, async () => {
        await client.query(
          `UPDATE reservations
           SET reservation_number = $2::text,
               reference_number = CASE WHEN COALESCE(reference_number, '') IN ('', $2::text) AND $3::text <> '' THEN $3::text ELSE reference_number END,
               updated_at = NOW()
           WHERE id = $1::text`,
          [c.id, targetNum, targetRef]
        );
        const crmChildTables = ['assignments', 'follow_ups', 'follow_up_history', 'problems', 'issues', 'problem_updates', 'customer_notes'];
        for (const tbl of crmChildTables) {
          await runWithSavepoint(client, `norm_rg_child_${tbl}_${targetNum}`, async () => {
            if (tbl === 'problem_updates') {
              await client.query(`UPDATE problem_updates SET reservation_number = $1 WHERE reservation_number = $2`, [targetNum, oldNum]);
            } else {
              await client.query(
                `UPDATE ${tbl} SET reservation_number = $2 WHERE reservation_id = $1 OR reservation_number = $3`,
                [c.id, targetNum, oldNum]
              );
            }
          }, undefined);
        }
        usedNums.delete(oldNum);
        usedNums.add(targetNum);
        repairedCount++;
      }, undefined);
    }
  } catch {
    // Non-fatal in mock/unit environments
  }
  return repairedCount;
}

const LIFECYCLE_MAINTENANCE_VERSION = '2026_12_layerbase_v1';

export async function runLifecycleAndNationalIdMaintenance(
  executor: DbExecutor,
  opts: { force?: boolean } = {}
): Promise<void> {
  if (!opts.force) {
    try {
      const markerRes = await executor.query<{ value: string }>(
        `SELECT value FROM settings WHERE key = 'lifecycle_maintenance_version' LIMIT 1`
      );
      if (String(markerRes?.rows?.[0]?.value || '') === LIFECYCLE_MAINTENANCE_VERSION) {
        return;
      }
    } catch {
      // Proceed cleanly in mock/first-boot environments
    }
  }

  // 1) Remove rejected/cancelled statuses from settings.excluded_statuses if seeded earlier
  try {
    const setRes = await executor.query<{ value: string }>(
      `SELECT value FROM settings WHERE key = 'excluded_statuses' LIMIT 1`
    );
    const rawVal = setRes?.rows?.[0]?.value;
    if (rawVal) {
      const parsed = JSON.parse(rawVal);
      if (Array.isArray(parsed)) {
        const cleaned = parsed
          .map((x) => String(x || '').trim().toLowerCase())
          .filter((x) => x && !NEVER_EXCLUDED_LIFECYCLE.has(x));
        if (cleaned.length !== parsed.length) {
          await executor.query(
            `UPDATE settings SET value = $1, updated_at = NOW() WHERE key = 'excluded_statuses'`,
            [JSON.stringify(cleaned)]
          );
        }
      }
    }
  } catch {
    // Non-fatal in mock/unit environments
  }

  // 2) Clear stale flags on explicit active bookings, enforce mutual exclusion on dual cancelled+rejected rows, clear stale timestamps, and scrub placeholder reasons
  try {
    await executor.query(
      `UPDATE reservations
       SET is_source_rejected = FALSE,
           is_source_cancelled = FALSE
       WHERE LOWER(TRIM(COALESCE(original_status_code, ''))) IN ${EXPLICIT_ACTIVE_SOURCE_CODES}
         AND (COALESCE(is_source_rejected, FALSE) = TRUE OR COALESCE(is_source_cancelled, FALSE) = TRUE)`
    );
    await executor.query(
      `UPDATE reservations
       SET is_source_rejected = FALSE
       WHERE COALESCE(is_source_cancelled, FALSE) = TRUE
         AND COALESCE(is_source_rejected, FALSE) = TRUE`
    );
    await executor.query(
      `UPDATE reservations
       SET rejected_at = '', rejected_by_id = '', rejected_by_name = ''
       WHERE COALESCE(rejected_at, '') <> ''
         AND COALESCE(is_source_rejected, FALSE) = FALSE
         AND (
           LOWER(TRIM(COALESCE(original_status_code, ''))) IN ${EXPLICIT_CANCELLED_SOURCE_CODES}
           OR COALESCE(is_source_cancelled, FALSE) = TRUE
         )`
    );
    await executor.query(
      `UPDATE reservations
       SET cancelled_at = '', cancelled_by_id = '', cancelled_by_name = ''
       WHERE COALESCE(cancelled_at, '') <> ''
         AND COALESCE(is_source_cancelled, FALSE) = FALSE
         AND LOWER(TRIM(COALESCE(original_status_code, ''))) IN ${EXPLICIT_REJECTED_SOURCE_CODES}`
    );
    await executor.query(
      `UPDATE reservations
       SET cancelled_at = '', cancelled_by_id = '', cancelled_by_name = '',
           rejected_at = '', rejected_by_id = '', rejected_by_name = '',
           internal_status = CASE
             WHEN LOWER(TRIM(COALESCE(internal_status, ''))) IN ('تم الإلغاء','تم الالغاء','ملغي','ملغى','ملغاة','مرفوض','مرفوضة','تم الرفض')
               AND TRIM(COALESCE(original_status_ar, '')) NOT IN ('', 'غير محدد')
             THEN original_status_ar
             ELSE internal_status
           END
       WHERE LOWER(TRIM(COALESCE(original_status_code, ''))) IN ${EXPLICIT_ACTIVE_SOURCE_CODES}
         AND COALESCE(is_source_rejected, FALSE) = FALSE
         AND COALESCE(is_source_cancelled, FALSE) = FALSE
         AND (
           COALESCE(cancelled_at, '') <> ''
           OR COALESCE(rejected_at, '') <> ''
           OR LOWER(TRIM(COALESCE(internal_status, ''))) IN ('تم الإلغاء','تم الالغاء','ملغي','ملغى','ملغاة','مرفوض','مرفوضة','تم الرفض')
         )`
    );
    await executor.query(
      `UPDATE reservations
       SET rejection_reason = ''
       WHERE TRIM(COALESCE(rejection_reason, '')) IN ('-', '—', '–', '--', '---', 'N/A', 'n/a', 'NA', 'na', 'null', 'undefined', 'none', 'غير متاح', 'غير محدد', 'لا يوجد', 'لايوجد', 'بدون سبب', 'غير مسجل', 'غير مذكور')`
    );
    await executor.query(
      `UPDATE reservations
       SET cancellation_reason = ''
       WHERE TRIM(COALESCE(cancellation_reason, '')) IN ('-', '—', '–', '--', '---', 'N/A', 'n/a', 'NA', 'na', 'null', 'undefined', 'none', 'غير متاح', 'غير محدد', 'لا يوجد', 'لايوجد', 'بدون سبب', 'غير مسجل', 'غير مذكور')`
    );
  } catch {
    // Non-fatal
  }

  // 3) Backfill missing national ID & lifecycle detail fields (including rejection/cancellation reasons) safely from each reservation's own raw_json
  try {
    const rowsRes = await executor.query<{
      id: string;
      source_reservation_id: string;
      reservation_number: string;
      customer_id_number: string;
      reference_number: string;
      paid_amount: string | number;
      delivery_failure_reason: string;
      driver_notes: string;
      new_company_name: string;
      rejection_reason: string;
      cancellation_reason: string;
      rejected_by_name: string;
      cancelled_by_name: string;
      rejected_at: string;
      cancelled_at: string;
      payment_status: string;
      total_amount: string | number;
      original_status_code: string;
      original_status_ar: string;
      internal_status: string;
      is_source_rejected: boolean | null;
      is_source_cancelled: boolean | null;
      raw_json: string;
    }>(
      `SELECT id, source_reservation_id, reservation_number, customer_id_number, reference_number, paid_amount, delivery_failure_reason,
              driver_notes, new_company_name, rejection_reason, cancellation_reason,
              rejected_by_name, cancelled_by_name, rejected_at, cancelled_at,
              payment_status, total_amount, original_status_code, original_status_ar, internal_status,
              is_source_rejected, is_source_cancelled, raw_json
       FROM reservations
       WHERE raw_json LIKE '{%'
         AND (
           COALESCE(customer_id_number, '') IN ('', '-', '—', '0', 'غير متاح', 'غير محدد')
           OR COALESCE(reference_number, '') = ''
           OR COALESCE(paid_amount, 0) = 0
           OR COALESCE(delivery_failure_reason, '') = ''
           OR COALESCE(driver_notes, '') = ''
           OR COALESCE(new_company_name, '') = ''
           OR COALESCE(rejection_reason, '') IN ('', '-', '—', 'غير متاح', 'غير محدد', 'لا يوجد', 'لايوجد', 'بدون سبب', 'غير مسجل', 'غير مذكور')
           OR COALESCE(cancellation_reason, '') IN ('', '-', '—', 'غير متاح', 'غير محدد', 'لا يوجد', 'لايوجد', 'بدون سبب', 'غير مسجل', 'غير مذكور')
           OR COALESCE(rejected_by_name, '') = ''
           OR COALESCE(cancelled_by_name, '') = ''
           OR COALESCE(rejected_at, '') = ''
           OR COALESCE(cancelled_at, '') = ''
         )
       LIMIT 2000`
    );
    const ids: string[] = [];
    const cids: string[] = [];
    const refs: string[] = [];
    const paidAmts: number[] = [];
    const failReasons: string[] = [];
    const dNotes: string[] = [];
    const newComps: string[] = [];
    const rejReasons: string[] = [];
    const canReasons: string[] = [];
    const rejByNames: string[] = [];
    const canByNames: string[] = [];
    const rejAts: string[] = [];
    const canAts: string[] = [];

    for (const r of rowsRes?.rows || []) {
      try {
        const parsed = JSON.parse(String(r.raw_json || '{}'));
        const curCid = String(r.customer_id_number || '').trim();
        const cidInvalid = !curCid || curCid === '-' || curCid === '—' || curCid === 'غير متاح' || curCid === 'غير محدد' || /^0+$/.test(curCid);
        const extractedCid = cidInvalid && typeof crmCore.extractCustomerNationalId === 'function'
          ? String(crmCore.extractCustomerNationalId(parsed, null) || '')
          : '';
        const lcKind = typeof crmCore.classifyReservationLifecycle === 'function'
          ? crmCore.classifyReservationLifecycle({
              originalStatusCode: r.original_status_code,
              originalStatusAr: r.original_status_ar,
              internalStatus: r.internal_status,
              isSourceRejected: Boolean(r.is_source_rejected),
              isSourceCancelled: Boolean(r.is_source_cancelled)
            })
          : 'active';
        const refCand = !String(r.reference_number || '').trim()
          ? (lcKind !== 'active' && typeof crmCore.extractExplicitReferenceNumber === 'function'
              ? crmCore.extractExplicitReferenceNumber(parsed, null, [r.reservation_number, r.source_reservation_id])
              : String(parsed.referenceNumber || parsed.reference_number || parsed.refNumber || parsed.ref_number || parsed.sourceReference || parsed.externalReference || parsed.orderRef || parsed.reference || '').trim())
          : '';
        const failCand = !String(r.delivery_failure_reason || '').trim()
          ? crmCore.sanitizeReasonText(parsed.deliveryFailureReason || parsed.delivery_failure_reason || parsed.failedDeliveryReason || parsed.failed_delivery_reason || parsed.deliverFailReason || parsed.failReason || '')
          : '';
        const notesCand = !String(r.driver_notes || '').trim()
          ? crmCore.sanitizeReasonText(parsed.driverNotes || parsed.driver_notes || parsed.driverNote || parsed.driver_note || parsed.deliveryNotes || parsed.delivery_notes || parsed.driverComment || '')
          : '';
        const newCompCand = (lcKind === 'rejected' && !crmCore.sanitizeReasonText(r.new_company_name))
          ? crmCore.sanitizeReasonText(parsed.newCompanyName || parsed.new_company_name || parsed.transferCompanyName || parsed.alternativeCompanyName || '')
          : '';
        const rejReasonCand = (lcKind === 'rejected' && !crmCore.sanitizeReasonText(r.rejection_reason))
          ? crmCore.extractRejectionReason(parsed, null)
          : '';
        const canReasonCand = (lcKind === 'cancelled' && !crmCore.sanitizeReasonText(r.cancellation_reason))
          ? crmCore.extractCancellationReason(parsed, null)
          : '';
        const rejByCand = (lcKind === 'rejected' && !String(r.rejected_by_name || '').trim())
          ? String(parsed.rejectedByName || parsed.rejected_by_name || parsed.rejectedBy || parsed.confirmedByName || parsed.confirmed_by_name || parsed.actionByName || parsed.action_by_name || parsed.adminName || '').trim()
          : '';
        const canByCand = (lcKind === 'cancelled' && !String(r.cancelled_by_name || '').trim())
          ? String(parsed.cancelledByName || parsed.cancelled_by_name || parsed.canceledByName || parsed.canceled_by_name || parsed.cancelledBy || parsed.actionByName || parsed.action_by_name || '').trim()
          : '';
        const rejAtCand = (lcKind === 'rejected' && !String(r.rejected_at || '').trim())
          ? String(parsed.rejectedAt || parsed.rejected_at || parsed.actionAt || '').trim()
          : '';
        const canAtCand = (lcKind === 'cancelled' && !String(r.cancelled_at || '').trim())
          ? String(parsed.cancelledAt || parsed.cancelled_at || parsed.canceledAt || parsed.canceled_at || parsed.actionAt || '').trim()
          : '';

        let paidCand = 0;
        if (Number(r.paid_amount || 0) <= 0) {
          const rawPaid = parsed.paidAmount ?? parsed.paid_amount ?? parsed.amountPaid ?? parsed.amount_paid;
          if (rawPaid !== undefined && rawPaid !== null && rawPaid !== '' && Number(rawPaid) > 0) {
            paidCand = Math.round(Number(rawPaid) * 100) / 100;
          } else {
            const pSt = String(r.payment_status || parsed.paymentStatus || parsed.paymentResult || '').trim().toLowerCase();
            if (['paid', 'wallet_paid', 'paid_by_wallet', 'paid_wallet', 'refunded', 'مدفوع', 'مدفوع عن طريق المحفظة', 'مسترد'].includes(pSt)) {
              paidCand = Math.max(0, Math.round(Number(r.total_amount || parsed.total || 0) * 100) / 100);
            }
          }
        }

        if (extractedCid || refCand || paidCand > 0 || failCand || notesCand || newCompCand || rejReasonCand || canReasonCand || rejByCand || canByCand || rejAtCand || canAtCand) {
          ids.push(String(r.id));
          cids.push(extractedCid);
          refs.push(refCand);
          paidAmts.push(paidCand);
          failReasons.push(failCand);
          dNotes.push(notesCand);
          newComps.push(newCompCand);
          rejReasons.push(rejReasonCand);
          canReasons.push(canReasonCand);
          rejByNames.push(rejByCand);
          canByNames.push(canByCand);
          rejAts.push(rejAtCand);
          canAts.push(canAtCand);
        }
      } catch {
        // Skip malformed JSON
      }
    }
    if (ids.length > 0) {
      await executor.query(
        `UPDATE reservations AS t
         SET customer_id_number = CASE WHEN COALESCE(t.customer_id_number, '') IN ('', '-', '—', '0', 'غير متاح', 'غير محدد') AND NULLIF(v.cid, '') IS NOT NULL THEN v.cid ELSE t.customer_id_number END,
             reference_number = CASE WHEN COALESCE(t.reference_number, '') = '' AND NULLIF(v.ref_num, '') IS NOT NULL THEN v.ref_num ELSE t.reference_number END,
             paid_amount = CASE WHEN COALESCE(t.paid_amount, 0) = 0 AND v.paid_amt > 0 THEN v.paid_amt ELSE t.paid_amount END,
             delivery_failure_reason = CASE WHEN COALESCE(t.delivery_failure_reason, '') = '' AND NULLIF(v.fail_reason, '') IS NOT NULL THEN v.fail_reason ELSE t.delivery_failure_reason END,
             driver_notes = CASE WHEN COALESCE(t.driver_notes, '') = '' AND NULLIF(v.drv_notes, '') IS NOT NULL THEN v.drv_notes ELSE t.driver_notes END,
             new_company_name = CASE WHEN COALESCE(t.new_company_name, '') = '' AND NULLIF(v.new_comp, '') IS NOT NULL THEN v.new_comp ELSE t.new_company_name END,
             rejection_reason = CASE WHEN COALESCE(t.rejection_reason, '') IN ('', '-', '—', 'غير متاح', 'غير محدد') AND NULLIF(v.rej_reason, '') IS NOT NULL THEN v.rej_reason ELSE t.rejection_reason END,
             cancellation_reason = CASE WHEN COALESCE(t.cancellation_reason, '') IN ('', '-', '—', 'غير متاح', 'غير محدد') AND NULLIF(v.can_reason, '') IS NOT NULL THEN v.can_reason ELSE t.cancellation_reason END,
             rejected_by_name = CASE WHEN COALESCE(t.rejected_by_name, '') = '' AND NULLIF(v.rej_by, '') IS NOT NULL THEN v.rej_by ELSE t.rejected_by_name END,
             cancelled_by_name = CASE WHEN COALESCE(t.cancelled_by_name, '') = '' AND NULLIF(v.can_by, '') IS NOT NULL THEN v.can_by ELSE t.cancelled_by_name END,
             rejected_at = CASE WHEN COALESCE(t.rejected_at, '') = '' AND NULLIF(v.rej_at, '') IS NOT NULL THEN v.rej_at ELSE t.rejected_at END,
             cancelled_at = CASE WHEN COALESCE(t.cancelled_at, '') = '' AND NULLIF(v.can_at, '') IS NOT NULL THEN v.can_at ELSE t.cancelled_at END
         FROM unnest($1::text[], $2::text[], $3::text[], $4::numeric[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[], $11::text[], $12::text[], $13::text[]) AS v(id, cid, ref_num, paid_amt, fail_reason, drv_notes, new_comp, rej_reason, can_reason, rej_by, can_by, rej_at, can_at)
         WHERE t.id = v.id`,
        [ids, cids, refs, paidAmts, failReasons, dNotes, newComps, rejReasons, canReasons, rejByNames, canByNames, rejAts, canAts]
      );
    }
  } catch {
    // Non-fatal
  }

  // 4) Repair historical swapped / duplicated booking vs. reference numbers
  try {
    await normalizeSwappedRgReservationNumbers(executor);

    const lifecycleRes = await executor.query<{
      id: string;
      source_reservation_id: string;
      reservation_number: string;
      reference_number: string;
      original_status_code: string;
      original_status_ar: string;
      internal_status: string;
      is_source_rejected: boolean | null;
      is_source_cancelled: boolean | null;
      raw_json: string;
    }>(
      `SELECT id, source_reservation_id, reservation_number, reference_number,
              original_status_code, original_status_ar, internal_status,
              is_source_rejected, is_source_cancelled, raw_json
       FROM reservations
       WHERE deleted_at IS NULL
         AND (
           COALESCE(is_source_rejected, FALSE) = TRUE
           OR COALESCE(is_source_cancelled, FALSE) = TRUE
           OR LOWER(COALESCE(original_status_code, '') || ' ' || COALESCE(original_status_ar, '') || ' ' || COALESCE(internal_status, '')) ~ '(cancel|reject|declin|refus|ملغ|مرفوض)'
         )
       LIMIT 2000`
    );

    const allRows = lifecycleRes?.rows || [];
    let usedResNumbers = new Set<string>();
    if (allRows.length > 0) {
      const existingNumsRes = await executor.query<{ reservation_number: string }>(
        `SELECT reservation_number FROM reservations WHERE COALESCE(reservation_number, '') <> ''`
      );
      usedResNumbers = new Set(
        (existingNumsRes?.rows || []).map((row) => String(row.reservation_number || '').trim()).filter(Boolean)
      );
    }

    for (const r of allRows) {
      const lcKind = typeof crmCore.classifyReservationLifecycle === 'function'
        ? crmCore.classifyReservationLifecycle({
            originalStatusCode: r.original_status_code,
            originalStatusAr: r.original_status_ar,
            internalStatus: r.internal_status,
            isSourceRejected: Boolean(r.is_source_rejected),
            isSourceCancelled: Boolean(r.is_source_cancelled)
          })
        : 'active';
      const isProtected = Boolean(r.is_source_rejected) || Boolean(r.is_source_cancelled) || lcKind === 'rejected' || lcKind === 'cancelled';
      if (!isProtected) continue;

      const curResNum = String(r.reservation_number || '').trim();
      const curRefNum = String(r.reference_number || '').trim();
      let effSrcId = String(r.source_reservation_id || '').trim();
      let targetResNum = curResNum;
      let targetRefNum = curRefNum;

      const rawStr = String(r.raw_json || '').trim();
      if (rawStr.startsWith('{')) {
        try {
          const parsedRaw = JSON.parse(rawStr);
          const probe = {
            ...parsedRaw,
            isSourceRejected: Boolean(r.is_source_rejected),
            isSourceCancelled: Boolean(r.is_source_cancelled),
            originalStatusCode: r.original_status_code || parsedRaw.originalStatusCode || parsedRaw.reservationStatus || parsedRaw.status,
            originalStatusAr: r.original_status_ar || parsedRaw.originalStatusAr,
            internalStatus: r.internal_status || parsedRaw.internalStatus
          };
          if (!effSrcId && typeof crmCore.extractSourceReservationId === 'function') {
            effSrcId = String(crmCore.extractSourceReservationId(probe) || '').trim();
          }
          const extractedBooking = typeof crmCore.extractReservationNumber === 'function'
            ? String(crmCore.extractReservationNumber(probe) || '').trim()
            : '';
          if (extractedBooking) {
            targetResNum = extractedBooking;
          } else if (effSrcId) {
            targetResNum = effSrcId;
          }
          const refFromRaw = typeof crmCore.extractExplicitReferenceNumber === 'function'
            ? String(crmCore.extractExplicitReferenceNumber(probe, { referenceNumber: curRefNum }, [targetResNum, effSrcId]) || '').trim()
            : '';
          if (refFromRaw) {
            targetRefNum = refFromRaw;
          } else if (
            effSrcId &&
            targetResNum === effSrcId &&
            curResNum &&
            curResNum !== effSrcId &&
            (!curRefNum || curRefNum === effSrcId || curRefNum === curResNum)
          ) {
            // Historical swap where external reference was placed into reservation_number and source_reservation_id into reference_number
            targetRefNum = curResNum;
          } else if (curRefNum === targetResNum || (effSrcId && curRefNum === effSrcId)) {
            targetRefNum = '';
          }
        } catch {
          // Malformed raw_json: fall back to column-level repair below
          if (effSrcId && curResNum && curRefNum && curResNum === curRefNum && curResNum !== effSrcId) {
            targetResNum = effSrcId;
            targetRefNum = curResNum;
          } else if (effSrcId && curRefNum === effSrcId && curResNum && curResNum !== effSrcId) {
            targetResNum = effSrcId;
            targetRefNum = curResNum;
          } else if (curRefNum && (curRefNum === targetResNum || (effSrcId && curRefNum === effSrcId))) {
            targetRefNum = '';
          }
        }
      } else {
        if (effSrcId && curResNum && curRefNum && curResNum === curRefNum && curResNum !== effSrcId) {
          targetResNum = effSrcId;
          targetRefNum = curResNum;
        } else if (effSrcId && curRefNum === effSrcId && curResNum && curResNum !== effSrcId) {
          targetResNum = effSrcId;
          targetRefNum = curResNum;
        } else if (curRefNum && (curRefNum === targetResNum || (effSrcId && curRefNum === effSrcId))) {
          targetRefNum = '';
        }
      }

      if (targetRefNum && (targetRefNum === targetResNum || (effSrcId && targetRefNum === effSrcId))) {
        targetRefNum = '';
      }

      let finalResNum = curResNum;
      if (targetResNum && targetResNum !== curResNum && !usedResNumbers.has(targetResNum)) {
        await executor.query(`UPDATE reservations SET reservation_number = $2::text WHERE id = $1::text`, [r.id, targetResNum]);
        const childTables = ['extensions', 'assignments', 'follow_ups', 'follow_up_history', 'problems', 'problem_updates'];
        for (const tbl of childTables) {
          if (tbl === 'problem_updates') {
            await executor.query(
              `UPDATE problem_updates SET reservation_number = $1::text WHERE reservation_number = $2::text`,
              [targetResNum, curResNum]
            );
          } else {
            await executor.query(
              `UPDATE ${tbl} SET reservation_number = $2::text WHERE reservation_id = $1::text OR reservation_number = $3::text`,
              [r.id, targetResNum, curResNum]
            );
          }
        }
        if (curResNum) usedResNumbers.delete(curResNum);
        usedResNumbers.add(targetResNum);
        finalResNum = targetResNum;
      }

      if (targetRefNum === finalResNum || (effSrcId && targetRefNum === effSrcId)) {
        targetRefNum = '';
      }
      if (targetRefNum !== curRefNum) {
        await executor.query(`UPDATE reservations SET reference_number = $2::text WHERE id = $1::text`, [r.id, targetRefNum]);
      }
    }
  } catch {
    // Non-fatal
  }

  try {
    await executor.query(
      `INSERT INTO settings (key, value, updated_by, updated_at)
       VALUES ('lifecycle_maintenance_version', $1, 'SYSTEM_MAINTENANCE', NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [LIFECYCLE_MAINTENANCE_VERSION]
    );
  } catch {
    // Non-fatal in unit/mock environments without writable settings table
  }
}

export async function recalculateReservationExtensionCounts(
  client: DbClient,
  targetReservationIds?: string[]
): Promise<{ linkedOrphans: number; updatedCounts: number }> {
  const cleanIds = Array.isArray(targetReservationIds)
    ? Array.from(new Set(targetReservationIds.map((x) => String(x || '').trim()).filter(Boolean)))
    : [];

  return runWithSavepoint(
    client,
    'recalc_ext_counts',
    async () => {
      // 1) Non-destructively link extensions missing a valid reservation_id to their parent reservation
      const linkSql = cleanIds.length > 0
        ? `UPDATE extensions e
           SET reservation_id = r.id
           FROM reservations r
           WHERE r.deleted_at IS NULL
             AND r.id = ANY($1::text[])
             AND (
               e.reservation_id IS NULL
               OR BTRIM(e.reservation_id) = ''
               OR NOT EXISTS (SELECT 1 FROM reservations chk WHERE chk.id = e.reservation_id AND chk.deleted_at IS NULL)
             )
             AND (
               (COALESCE(BTRIM(e.reservation_number), '') <> '' AND (
                 e.reservation_number = r.reservation_number
                 OR REGEXP_REPLACE(BTRIM(e.reservation_number), '^#+', '') = REGEXP_REPLACE(BTRIM(COALESCE(r.reservation_number, '')), '^#+', '')
                 OR REGEXP_REPLACE(BTRIM(e.reservation_number), '^#+', '') = REGEXP_REPLACE(BTRIM(COALESCE(r.source_reservation_id, '')), '^#+', '')
               ))
               OR (COALESCE(BTRIM(e.source_reservation_id), '') <> '' AND (
                 e.source_reservation_id = r.source_reservation_id
                 OR REGEXP_REPLACE(BTRIM(e.source_reservation_id), '^#+', '') = REGEXP_REPLACE(BTRIM(COALESCE(r.source_reservation_id, '')), '^#+', '')
                 OR REGEXP_REPLACE(BTRIM(e.source_reservation_id), '^#+', '') = REGEXP_REPLACE(BTRIM(COALESCE(r.reservation_number, '')), '^#+', '')
               ))
             )
             AND e.reservation_id IS DISTINCT FROM r.id`
        : `UPDATE extensions e
           SET reservation_id = r.id
           FROM reservations r
           WHERE r.deleted_at IS NULL
             AND (
               e.reservation_id IS NULL
               OR BTRIM(e.reservation_id) = ''
               OR NOT EXISTS (SELECT 1 FROM reservations chk WHERE chk.id = e.reservation_id AND chk.deleted_at IS NULL)
             )
             AND (
               (COALESCE(BTRIM(e.reservation_number), '') <> '' AND (
                 e.reservation_number = r.reservation_number
                 OR REGEXP_REPLACE(BTRIM(e.reservation_number), '^#+', '') = REGEXP_REPLACE(BTRIM(COALESCE(r.reservation_number, '')), '^#+', '')
                 OR REGEXP_REPLACE(BTRIM(e.reservation_number), '^#+', '') = REGEXP_REPLACE(BTRIM(COALESCE(r.source_reservation_id, '')), '^#+', '')
               ))
               OR (COALESCE(BTRIM(e.source_reservation_id), '') <> '' AND (
                 e.source_reservation_id = r.source_reservation_id
                 OR REGEXP_REPLACE(BTRIM(e.source_reservation_id), '^#+', '') = REGEXP_REPLACE(BTRIM(COALESCE(r.source_reservation_id, '')), '^#+', '')
                 OR REGEXP_REPLACE(BTRIM(e.source_reservation_id), '^#+', '') = REGEXP_REPLACE(BTRIM(COALESCE(r.reservation_number, '')), '^#+', '')
               ))
             )
             AND e.reservation_id IS DISTINCT FROM r.id`;

      const linkRes = await client.query(linkSql, cleanIds.length > 0 ? [cleanIds] : undefined);
      const linkedOrphans = Number((linkRes as any)?.rowCount ?? 0);

      // 2) Recompute exact extensions_count & has_extensions from extensions table ONLY where mismatched
      const recalcSql = cleanIds.length > 0
        ? `WITH ext_counts AS (
             SELECT r.id AS res_id, COUNT(e.id)::int AS actual_cnt
             FROM reservations r
             LEFT JOIN extensions e ON e.reservation_id = r.id
             WHERE r.deleted_at IS NULL
               AND r.id = ANY($1::text[])
             GROUP BY r.id
           )
           UPDATE reservations r
           SET extensions_count = ec.actual_cnt,
               has_extensions = (ec.actual_cnt > 0)
           FROM ext_counts ec
           WHERE r.id = ec.res_id
             AND (
               COALESCE(r.extensions_count, 0) IS DISTINCT FROM ec.actual_cnt
               OR COALESCE(r.has_extensions, FALSE) IS DISTINCT FROM (ec.actual_cnt > 0)
             )`
        : `WITH ext_counts AS (
             SELECT r.id AS res_id, COUNT(e.id)::int AS actual_cnt
             FROM reservations r
             LEFT JOIN extensions e ON e.reservation_id = r.id
             WHERE r.deleted_at IS NULL
             GROUP BY r.id
           )
           UPDATE reservations r
           SET extensions_count = ec.actual_cnt,
               has_extensions = (ec.actual_cnt > 0)
           FROM ext_counts ec
           WHERE r.id = ec.res_id
             AND (
               COALESCE(r.extensions_count, 0) IS DISTINCT FROM ec.actual_cnt
               OR COALESCE(r.has_extensions, FALSE) IS DISTINCT FROM (ec.actual_cnt > 0)
             )`;

      const updRes = await client.query(recalcSql, cleanIds.length > 0 ? [cleanIds] : undefined);
      const updatedCounts = Number((updRes as any)?.rowCount ?? 0);
      return { linkedOrphans, updatedCounts };
    },
    { linkedOrphans: 0, updatedCounts: 0 }
  );
}

export function resetSchemaInitFlagForTesting(): void {
  const state = getPgSingletonState();
  state.schemaInitialized = false;
  state.schemaInitPromise = null;
  resetGatewayClientStateForTesting();
}

export function resetPoolTelemetryForTesting(): void {
  const state = getPgSingletonState();
  state.activeQueries = 0;
  state.activeTransactions = 0;
  state.totalQueriesExecuted = 0;
  state.totalQueryDurationMs = 0;
  state.maxQueryTimeMs = 0;
  state.concurrentRequests = 0;
  state.peakConcurrentRequests = 0;
  state.failedRequests = 0;
  state.timeoutCount = 0;
  state.slowQueriesCount = 0;
  state.retriedQueriesCount = 0;
  state.recentSlowQueries = [];
  state.poolErrorsCount = 0;
  state.lastPoolError = '';
  state.lastPoolErrorAt = '';
  state.sqlErrorsCount = 0;
  state.lastSqlError = '';
  state.lastSqlErrorCode = '';
  state.lastSqlErrorQuery = '';
  state.lastSqlErrorAt = '';
  state.connectionErrorsCount = 0;
  state.lastConnectionErrorAt = '';
  state.transactionFailures = 0;
  state.poolRecoveryCount = 0;
  state.connectionAcquisitionTimeouts = 0;
  state.activeAcquisitionTimeouts = 0;
  state.consecutiveHealthyQueriesSinceAcqTimeout = 0;
  state.lastAcquisitionTimeoutAt = '';
  state.poolExhaustionCount = 0;
  state.lastPoolExhaustionAt = '';
  state.lastQueryAt = '';
}

export function recordPgErrorForTesting(
  err: any,
  phase: 'idle' | 'connect' | 'query',
  sql = ''
): void {
  recordPgPoolError(getPgSingletonState(), err, phase, sql);
}

export function recordQuerySuccessForTesting(sql = 'SELECT 1', durationMs = 5): void {
  recordQueryTiming(getPgSingletonState(), sql, durationMs, true);
}

export async function checkDatabaseHealth(): Promise<{
  databaseConfigured: boolean;
  connected: boolean;
  transport: DatabaseTransportMode;
  provider?: string;
  providerLabel?: string;
  latencyMs?: number;
  legacySupabaseUrlWarning?: boolean;
  error?: string;
}> {
  const transport = getDatabaseTransportMode();
  const providerInfo = getDatabaseProviderInfo();
  const legacySupabaseUrlWarning = isSupabaseHostUrl(getDatabaseUrl());
  if (transport === 'none') {
    return {
      databaseConfigured: false,
      connected: false,
      transport,
      provider: providerInfo.provider,
      providerLabel: providerInfo.label,
      legacySupabaseUrlWarning: false,
      error: 'DATABASE_UNCONFIGURED: متغير DATABASE_URL الخاص بـ Neon PostgreSQL غير مضبوط.'
    };
  }
  if (transport === 'gateway') {
    const gwHealth = await checkGatewayHealth();
    return {
      databaseConfigured: gwHealth.databaseConfigured,
      connected: gwHealth.connected,
      transport,
      provider: providerInfo.provider,
      providerLabel: providerInfo.label,
      error: gwHealth.error
    };
  }
  const startedMs = Date.now();
  try {
    const exec = createPgExecutor();
    await exec.query('SELECT 1 AS ok');
    return {
      databaseConfigured: true,
      connected: true,
      transport,
      provider: providerInfo.provider,
      providerLabel: providerInfo.label,
      latencyMs: Math.max(1, Date.now() - startedMs),
      legacySupabaseUrlWarning
    };
  } catch (err: any) {
    return {
      databaseConfigured: true,
      connected: false,
      transport,
      provider: providerInfo.provider,
      providerLabel: providerInfo.label,
      latencyMs: Math.max(1, Date.now() - startedMs),
      legacySupabaseUrlWarning,
      error: String(err?.message || 'CONNECTION_FAILED').slice(0, 200)
    };
  }
}
