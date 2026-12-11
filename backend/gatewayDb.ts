import {
  buildGatewayAuthHeaders,
  type GatewayFieldMeta,
  type GatewayHealthResponse,
  type GatewayPoolSnapshot,
  type GatewayQueryResponse,
  type GatewayRealtimeEventRecord,
  type GatewayTxBeginResponse
} from './gatewayProtocol.js';
import {
  markActiveTxClient,
  markNonTxClient,
  unmarkActiveTxClient,
  type DbClient,
  type DbExecutor,
  type QueryResult,
  type QueryResultRow
} from './db.js';

export interface GatewayConfig {
  url: string;
  token: string;
  hmacSecret: string;
  timeoutMs: number;
}

const PG_OID_TIMESTAMP = 1114;
const PG_OID_TIMESTAMPTZ = 1184;

let lastGatewayPoolSnapshot: GatewayPoolSnapshot = {
  totalCount: 0,
  idleCount: 0,
  waitingCount: 0,
  maxPoolSize: 25,
  activeTransactions: 0
};

let gatewaySchemaEnsuredUrl = '';
let gatewaySchemaEnsurePromise: Promise<void> | null = null;

export function getGatewayConfig(): GatewayConfig {
  const url = String(process.env.DB_GATEWAY_URL || '').trim().replace(/\/+$/, '');
  const token = String(process.env.DB_GATEWAY_TOKEN || '').trim();
  const hmacSecret = String(process.env.DB_GATEWAY_HMAC_SECRET || '').trim();
  const timeoutMs = Number(process.env.DB_GATEWAY_TIMEOUT_MS || 25000) || 25000;
  return { url, token, hmacSecret, timeoutMs };
}

export function validateGatewayBaseUrl(rawUrl: string): string {
  const clean = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!clean) {
    throw new Error('GATEWAY_UNCONFIGURED: متغير DB_GATEWAY_URL غير مضبوط.');
  }
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error('GATEWAY_INVALID_URL: صيغة DB_GATEWAY_URL غير صالحة.');
  }
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  const isVercel = process.env.VERCEL === '1' || Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback && !isVercel)) {
    throw new Error('GATEWAY_HTTPS_REQUIRED: يجب أن يستخدم DB_GATEWAY_URL بروتوكول HTTPS الآمن.');
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

export function isGatewayConfigured(): boolean {
  const cfg = getGatewayConfig();
  return Boolean(cfg.url && cfg.token);
}

export function getGatewayPoolMetricsSnapshot() {
  return {
    initialized: lastGatewayPoolSnapshot.totalCount > 0 || isGatewayConfigured(),
    configured: isGatewayConfigured(),
    totalCount: lastGatewayPoolSnapshot.totalCount,
    idleCount: lastGatewayPoolSnapshot.idleCount,
    waitingCount: lastGatewayPoolSnapshot.waitingCount,
    maxPoolSize: lastGatewayPoolSnapshot.maxPoolSize
  };
}

export function resetGatewayClientStateForTesting(): void {
  gatewaySchemaEnsuredUrl = '';
  gatewaySchemaEnsurePromise = null;
  lastGatewayPoolSnapshot = {
    totalCount: 0,
    idleCount: 0,
    waitingCount: 0,
    maxPoolSize: 25,
    activeTransactions: 0
  };
}

function hydrateGatewayRows<T extends QueryResultRow = any>(
  rows: T[],
  fields?: GatewayFieldMeta[]
): T[] {
  if (!Array.isArray(rows) || rows.length === 0 || !Array.isArray(fields) || fields.length === 0) {
    return Array.isArray(rows) ? rows : [];
  }
  const tsColumns: string[] = [];
  for (const f of fields) {
    if (f && (f.dataTypeID === PG_OID_TIMESTAMP || f.dataTypeID === PG_OID_TIMESTAMPTZ) && f.name) {
      tsColumns.push(f.name);
    }
  }
  if (tsColumns.length === 0) return rows;

  return rows.map((row) => {
    if (!row || typeof row !== 'object') return row;
    let copy: Record<string, any> | null = null;
    for (const col of tsColumns) {
      const val = row[col];
      if (typeof val === 'string' && val) {
        const dt = new Date(val);
        if (!Number.isNaN(dt.getTime())) {
          if (!copy) copy = { ...row };
          copy[col] = dt;
        }
      }
    }
    return (copy || row) as T;
  });
}

function isRetryableNetworkOrStatus(errOrStatus: unknown): boolean {
  if (typeof errOrStatus === 'number') {
    return errOrStatus === 502 || errOrStatus === 503 || errOrStatus === 504;
  }
  const msg = String((errOrStatus as any)?.message || errOrStatus || '').toUpperCase();
  return (
    msg.includes('ECONNRESET') ||
    msg.includes('ECONNREFUSED') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('UND_ERR_SOCKET') ||
    msg.includes('FETCH FAILED') ||
    msg.includes('NETWORK')
  );
}

function isReadOnlySelectSql(sql: string): boolean {
  return /^\s*(?:WITH\b[\s\S]*?\bSELECT\b|SELECT\b)/i.test(String(sql || '')) &&
    !/\b(PG_NOTIFY|INSERT|UPDATE|DELETE|FOR\s+UPDATE)\b/i.test(String(sql || ''));
}

function isSavepointControlSql(sql: string): boolean {
  return /^\s*(SAVEPOINT|RELEASE\s+SAVEPOINT|ROLLBACK\s+TO\s+SAVEPOINT|ROLLBACK|COMMIT)\b/i.test(String(sql || ''));
}

async function sleepMs(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function callGatewayJson<T = any>(
  method: 'GET' | 'POST',
  pathWithQuery: string,
  bodyObj?: Record<string, any>,
  opts: { retryable?: boolean; timeoutMs?: number } = {}
): Promise<T> {
  const cfg = getGatewayConfig();
  if (!cfg.token) {
    throw new Error('GATEWAY_UNCONFIGURED: متغير DB_GATEWAY_TOKEN غير مضبوط.');
  }
  const baseUrl = validateGatewayBaseUrl(cfg.url);
  const fullUrl = `${baseUrl}${pathWithQuery}`;
  const bodyText = bodyObj !== undefined ? JSON.stringify(bodyObj) : '';
  const maxAttempts = opts.retryable ? 3 : 1;
  const timeoutMs = opts.timeoutMs || cfg.timeoutMs;

  let lastErr: any = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const authHeaders = buildGatewayAuthHeaders({
        token: cfg.token,
        hmacSecret: cfg.hmacSecret,
        method,
        pathWithQuery,
        bodyText
      });

      const resp = await fetch(fullUrl, {
        method,
        headers: {
          ...authHeaders,
          ...(bodyObj !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        body: method === 'POST' ? bodyText : undefined,
        signal: controller.signal
      });

      const rawText = await resp.text();
      let parsed: any = null;
      try {
        parsed = rawText ? JSON.parse(rawText) : {};
      } catch {
        parsed = null;
      }

      if (!resp.ok) {
        if (attempt < maxAttempts && isRetryableNetworkOrStatus(resp.status)) {
          await sleepMs(180 * attempt + Math.floor(Math.random() * 80));
          continue;
        }
        const errCode = parsed?.pgCode || parsed?.code;
        const errMsg = parsed?.error || parsed?.message || `GATEWAY_HTTP_${resp.status}`;
        const err: any = new Error(String(errMsg));
        if (errCode) err.code = String(errCode);
        err.status = resp.status;
        throw err;
      }

      if (parsed && parsed.pool && typeof parsed.pool === 'object') {
        lastGatewayPoolSnapshot = {
          totalCount: Number(parsed.pool.totalCount || 0),
          idleCount: Number(parsed.pool.idleCount || 0),
          waitingCount: Number(parsed.pool.waitingCount || 0),
          maxPoolSize: Number(parsed.pool.maxPoolSize || 25),
          activeTransactions: Number(parsed.pool.activeTransactions || 0)
        };
      }

      return parsed as T;
    } catch (err: any) {
      lastErr = err;
      if (attempt < maxAttempts && !err?.code && isRetryableNetworkOrStatus(err)) {
        await sleepMs(180 * attempt + Math.floor(Math.random() * 80));
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error('GATEWAY_REQUEST_FAILED');
}

export function createGatewayExecutor(): DbExecutor & { __isGatewayExecutor: true } {
  const exec: DbExecutor & { __isGatewayExecutor: true } = {
    __isGatewayExecutor: true,

    async query<T extends QueryResultRow = any>(text: string, params?: any[]): Promise<QueryResult<T>> {
      const sql = String(text || '');
      const cleanParams = Array.isArray(params) ? params : [];
      const res = await callGatewayJson<GatewayQueryResponse<T>>(
        'POST',
        '/v1/query',
        { sql, params: cleanParams },
        { retryable: isReadOnlySelectSql(sql) }
      );
      return {
        rows: hydrateGatewayRows<T>(res.rows, res.fields),
        rowCount: res.rowCount ?? (Array.isArray(res.rows) ? res.rows.length : 0)
      };
    },

    async withTransaction<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
      const beginRes = await callGatewayJson<GatewayTxBeginResponse>(
        'POST',
        '/v1/tx/begin',
        {},
        { retryable: true }
      );
      const txId = String(beginRes?.txId || '').trim();
      if (!txId) {
        throw new Error('GATEWAY_TX_BEGIN_FAILED: تعذر بدء معاملة على خادم قاعدة البيانات.');
      }

      let inTx = true;
      let txAborted = false;

      const txClient: DbClient = {
        async query<R extends QueryResultRow = any>(text: string, params?: any[]): Promise<QueryResult<R>> {
          const sql = String(text || '');
          const control = isSavepointControlSql(sql);
          if (txAborted && !control) {
            throw new Error('TRANSACTION_ABORTED: لا يمكن تنفيذ استعلام بعد فشل استعلام سابق داخل نفس المعاملة؛ تم إيقاف المعاملة لتنفيذ ROLLBACK.');
          }
          try {
            const cleanParams = Array.isArray(params) ? params : [];
            const res = await callGatewayJson<GatewayQueryResponse<R>>(
              'POST',
              '/v1/tx/query',
              { txId, sql, params: cleanParams },
              { retryable: false }
            );
            if (/^\s*ROLLBACK\s+TO\s+SAVEPOINT\b/i.test(sql)) {
              txAborted = false;
            }
            return {
              rows: hydrateGatewayRows<R>(res.rows, res.fields),
              rowCount: res.rowCount ?? (Array.isArray(res.rows) ? res.rows.length : 0)
            };
          } catch (qErr: any) {
            const isSpAttemptOutsideTx = /^\s*SAVEPOINT\b/i.test(sql) && String(qErr?.code || '') === '25P01';
            if (!isSpAttemptOutsideTx && !/^\s*(SAVEPOINT|RELEASE\s+SAVEPOINT)\b/i.test(sql)) {
              txAborted = true;
            }
            throw qErr;
          }
        }
      };

      markActiveTxClient(txClient);
      try {
        const out = await fn(txClient);
        if (txAborted) {
          throw new Error('TRANSACTION_ABORTED: المعاملة في حالة فشل ويجب التراجع عنها (ROLLBACK) بدلاً من الحفظ (COMMIT).');
        }
        await callGatewayJson('POST', '/v1/tx/commit', { txId }, { retryable: false });
        inTx = false;
        return out;
      } catch (err) {
        if (inTx) {
          await callGatewayJson('POST', '/v1/tx/rollback', { txId }, { retryable: false, timeoutMs: 8000 }).catch(() => undefined);
          inTx = false;
        }
        throw err;
      } finally {
        unmarkActiveTxClient(txClient);
      }
    }
  };
  markNonTxClient(exec);
  return exec;
}

export async function ensureGatewaySchema(): Promise<void> {
  const cfg = getGatewayConfig();
  if (!cfg.url) return;
  if (gatewaySchemaEnsuredUrl === cfg.url) return;
  if (gatewaySchemaEnsurePromise) return gatewaySchemaEnsurePromise;

  gatewaySchemaEnsurePromise = (async () => {
    try {
      await callGatewayJson('POST', '/v1/schema/ensure', {}, { retryable: true, timeoutMs: 30000 });
      gatewaySchemaEnsuredUrl = cfg.url;
    } finally {
      gatewaySchemaEnsurePromise = null;
    }
  })();

  return gatewaySchemaEnsurePromise;
}

export async function checkGatewayHealth(): Promise<{
  databaseConfigured: boolean;
  connected: boolean;
  error?: string;
  gatewayHealth?: GatewayHealthResponse;
}> {
  if (!isGatewayConfigured()) {
    return { databaseConfigured: false, connected: false };
  }
  try {
    const res = await callGatewayJson<GatewayHealthResponse>(
      'GET',
      '/v1/health',
      undefined,
      { retryable: true, timeoutMs: 10000 }
    );
    return {
      databaseConfigured: true,
      connected: Boolean(res?.connected ?? res?.ok),
      error: res?.error,
      gatewayHealth: res
    };
  } catch (err: any) {
    return {
      databaseConfigured: true,
      connected: false,
      error: String(err?.message || 'GATEWAY_CONNECTION_FAILED').slice(0, 200)
    };
  }
}

export async function fetchGatewayRealtimeEventsSince(sinceSeq: number): Promise<{
  events: GatewayRealtimeEventRecord[];
  latestSeq: number;
}> {
  const safeSince = Math.max(0, Math.floor(Number(sinceSeq) || 0));
  const res = await callGatewayJson<{ events: GatewayRealtimeEventRecord[]; latestSeq: number }>(
    'GET',
    `/v1/realtime/events?since=${safeSince}`,
    undefined,
    { retryable: true, timeoutMs: 8000 }
  );
  return {
    events: Array.isArray(res?.events) ? res.events : [],
    latestSeq: Number(res?.latestSeq || safeSince) || safeSince
  };
}

export async function openGatewayRealtimeStream(
  sinceSeq: number,
  signal: AbortSignal
): Promise<Response> {
  const cfg = getGatewayConfig();
  const baseUrl = validateGatewayBaseUrl(cfg.url);
  const safeSince = Math.max(0, Math.floor(Number(sinceSeq) || 0));
  const pathWithQuery = `/v1/realtime/stream?since=${safeSince}`;
  const headers = buildGatewayAuthHeaders({
    token: cfg.token,
    hmacSecret: cfg.hmacSecret,
    method: 'GET',
    pathWithQuery
  });

  return fetch(`${baseUrl}${pathWithQuery}`, {
    method: 'GET',
    headers: {
      ...headers,
      Accept: 'text/event-stream'
    },
    signal
  });
}
