import 'dotenv/config';
import crypto from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import pg from 'pg';
import { ensureSchemaInitialized, sanitizePostgresConnectionString, type DbClient, type DbExecutor, type QueryResult, type QueryResultRow } from '../backend/db.js';
import {
  NonceReplayGuard,
  type GatewayPoolSnapshot,
  type GatewayRealtimeEventRecord,
  validateGatewaySqlPolicy,
  verifyGatewayAuthHeaders
} from '../backend/gatewayProtocol.js';
import { ensureSeededDatabase } from '../backend/queries.js';

const { Pool, Client } = pg;

export interface GatewayPoolClientLike {
  query: (text: string, params?: any[]) => Promise<{ rows: any[]; rowCount: number | null; fields?: Array<{ name: string; dataTypeID: number }> }>;
  release: (err?: Error | boolean) => void;
}

export interface GatewayPoolLike {
  query: (text: string, params?: any[]) => Promise<{ rows: any[]; rowCount: number | null; fields?: Array<{ name: string; dataTypeID: number }> }>;
  connect: () => Promise<GatewayPoolClientLike>;
  end: () => Promise<void>;
  on?: (event: string, listener: (...args: any[]) => void) => any;
  totalCount?: number;
  idleCount?: number;
  waitingCount?: number;
}

export interface GatewayServerOptions {
  host?: string;
  port?: number;
  token?: string;
  hmacSecret?: string;
  connectionString?: string;
  pool?: GatewayPoolLike;
  disablePgListener?: boolean;
  txIdleTimeoutMs?: number;
  txMaxLifetimeMs?: number;
  maxBodyBytes?: number;
  maxPoolSize?: number;
}

interface ActiveTransaction {
  txId: string;
  client: GatewayPoolClientLike;
  idleTimer: ReturnType<typeof setTimeout>;
  maxTimer: ReturnType<typeof setTimeout>;
  closing: boolean;
}

const PG_CHANNEL = 'crm_sync_events';
const MAX_RING_EVENTS = 500;

export function resolveLocalPgConfigFromEnv(): {
  connectionString: string;
  ssl: boolean | { rejectUnauthorized: boolean } | undefined;
} {
  const explicitUrl = String(
    process.env.GATEWAY_DATABASE_URL ||
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    ''
  ).trim();

  if (explicitUrl) {
    const lower = explicitUrl.toLowerCase();
    const useSsl =
      lower.includes('sslmode=require') ||
      (!lower.includes('sslmode=disable') &&
        process.env.PGSSLMODE !== 'disable' &&
        !lower.includes('localhost') &&
        !lower.includes('127.0.0.1'));
    return {
      connectionString: explicitUrl,
      ssl: useSsl ? { rejectUnauthorized: false } : undefined
    };
  }

  const host = String(process.env.PGHOST || '127.0.0.1').trim();
  const port = Number(process.env.PGPORT || 5432) || 5432;
  const db = String(process.env.PGDATABASE || 'rentcrm').trim();
  const user = String(process.env.PGUSER || 'rentcrm_owner').trim();
  const password = String(process.env.PGPASSWORD || '').trim();
  if (!password) {
    throw new Error('DATABASE_URL or PGPASSWORD is required to start the local PostgreSQL Gateway.');
  }
  const encodedUser = encodeURIComponent(user);
  const encodedPass = encodeURIComponent(password);
  const isLoopback = host === '127.0.0.1' || host === 'localhost';
  return {
    connectionString: `postgresql://${encodedUser}:${encodedPass}@${host}:${port}/${encodeURIComponent(db)}?sslmode=${isLoopback ? 'disable' : 'require'}`,
    ssl: isLoopback ? undefined : { rejectUnauthorized: false }
  };
}

function sendJson(res: ServerResponse, statusCode: number, body: Record<string, any>): void {
  if (res.writableEnded) return;
  const json = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(json);
}

async function readRawBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => reject(err));
  });
}

function mapPgError(err: any): { status: number; error: string; pgCode?: string } {
  const pgCode = err?.code ? String(err.code) : undefined;
  const msg = String(err?.message || 'DATABASE_ERROR').slice(0, 400);
  if (pgCode && /^[0-9A-Z]{5}$/.test(pgCode)) {
    return { status: 400, error: msg, pgCode };
  }
  if (/SQL_|PAYLOAD_TOO_LARGE/i.test(msg)) {
    return { status: 400, error: msg };
  }
  return { status: 500, error: msg, pgCode };
}

export function createGatewayServer(options: GatewayServerOptions = {}) {
  const token = String(options.token ?? process.env.DB_GATEWAY_TOKEN ?? '').trim();
  const hmacSecret = String(options.hmacSecret ?? process.env.DB_GATEWAY_HMAC_SECRET ?? '').trim();
  if (!token) {
    throw new Error('DB_GATEWAY_TOKEN is required to start the Database Gateway.');
  }

  const maxPoolSize = Number(options.maxPoolSize ?? process.env.PG_POOL_MAX ?? 25) || 25;
  const txIdleTimeoutMs = Number(options.txIdleTimeoutMs ?? process.env.GATEWAY_TX_IDLE_MS ?? 45_000) || 45_000;
  const txMaxLifetimeMs = Number(options.txMaxLifetimeMs ?? process.env.GATEWAY_TX_MAX_MS ?? 180_000) || 180_000;
  const maxBodyBytes = Number(options.maxBodyBytes ?? process.env.GATEWAY_MAX_BODY_BYTES ?? 8 * 1024 * 1024) || 8 * 1024 * 1024;
  const startedAtMs = Date.now();

  let ownedPool = false;
  let pool: GatewayPoolLike;
  let pgConnStr = '';
  let pgSsl: boolean | { rejectUnauthorized: boolean } | undefined;

  if (options.pool) {
    pool = options.pool;
  } else {
    const resolved = options.connectionString
      ? {
          connectionString: options.connectionString,
          ssl: options.connectionString.toLowerCase().includes('sslmode=require')
            ? { rejectUnauthorized: false }
            : undefined
        }
      : resolveLocalPgConfigFromEnv();
    pgConnStr = resolved.connectionString;
    pgSsl = resolved.ssl;
    const realPool = new Pool({
      connectionString: sanitizePostgresConnectionString(pgConnStr),
      ssl: pgSsl,
      max: maxPoolSize,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      query_timeout: Number(process.env.PG_QUERY_TIMEOUT_MS || process.env.PG_STATEMENT_TIMEOUT_MS || 30_000) || 30_000,
      allowExitOnIdle: true
    });
    realPool.on('error', (err) => {
      console.error('[DB Gateway] PostgreSQL idle pool error:', err?.message || err);
    });
    pool = realPool as unknown as GatewayPoolLike;
    ownedPool = true;
  }

  const nonceGuard = new NonceReplayGuard();
  const activeTxs = new Map<string, ActiveTransaction>();
  const ringEvents: GatewayRealtimeEventRecord[] = [];
  const sseSubscribers = new Set<{ res: ServerResponse; send: (ev: GatewayRealtimeEventRecord) => void }>();

  let latestSeq = 0;
  let schemaEnsured = false;
  let schemaEnsureInFlight: Promise<void> | null = null;
  let shuttingDown = false;

  // Persistent PostgreSQL LISTEN/NOTIFY client
  let listenClient: pg.Client | null = null;
  let listenerActive = false;
  let listenRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let listenHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let listenRetryAttempt = 0;

  function getPoolSnapshot(): GatewayPoolSnapshot {
    return {
      totalCount: Number(pool.totalCount ?? 0),
      idleCount: Number(pool.idleCount ?? 0),
      waitingCount: Number(pool.waitingCount ?? 0),
      maxPoolSize,
      activeTransactions: activeTxs.size
    };
  }

  function pushRealtimeNotification(rawPayload: string, channel = PG_CHANNEL): GatewayRealtimeEventRecord {
    let parsed: Record<string, any> = {};
    try {
      const obj = JSON.parse(rawPayload);
      if (obj && typeof obj === 'object') parsed = obj;
    } catch {
      parsed = { raw: String(rawPayload || '') };
    }
    latestSeq += 1;
    const record: GatewayRealtimeEventRecord = {
      seq: latestSeq,
      at: new Date().toISOString(),
      channel,
      payload: parsed
    };
    ringEvents.push(record);
    if (ringEvents.length > MAX_RING_EVENTS) {
      ringEvents.splice(0, ringEvents.length - MAX_RING_EVENTS);
    }
    for (const sub of sseSubscribers) {
      try {
        sub.send(record);
      } catch {
        // Ignore broken SSE client; close handler removes it
      }
    }
    return record;
  }

  function startPgListener(): void {
    if (options.disablePgListener || shuttingDown || !pgConnStr) return;
    if (listenRetryTimer) {
      clearTimeout(listenRetryTimer);
      listenRetryTimer = null;
    }
    if (listenHeartbeatTimer) {
      clearInterval(listenHeartbeatTimer);
      listenHeartbeatTimer = null;
    }
    if (listenClient) {
      try {
        void listenClient.end().catch(() => undefined);
      } catch {}
      listenClient = null;
    }

    const client = new Client({
      connectionString: sanitizePostgresConnectionString(pgConnStr),
      ssl: pgSsl,
      connectionTimeoutMillis: 10_000
    });
    listenClient = client;

    const scheduleReconnect = () => {
      listenerActive = false;
      if (listenHeartbeatTimer) {
        clearInterval(listenHeartbeatTimer);
        listenHeartbeatTimer = null;
      }
      if (listenClient === client) {
        listenClient = null;
      }
      try {
        void client.end().catch(() => undefined);
      } catch {}
      if (shuttingDown || listenRetryTimer) return;
      listenRetryAttempt = Math.min(listenRetryAttempt + 1, 5);
      const delayMs = Math.min(10_000, 1000 * Math.pow(2, listenRetryAttempt - 1));
      listenRetryTimer = setTimeout(() => {
        listenRetryTimer = null;
        startPgListener();
      }, delayMs);
      if (typeof listenRetryTimer.unref === 'function') {
        listenRetryTimer.unref();
      }
    };

    client.on('notification', (msg) => {
      if (msg.channel !== PG_CHANNEL || !msg.payload) return;
      pushRealtimeNotification(msg.payload, msg.channel);
    });
    client.on('error', () => scheduleReconnect());
    client.on('end', () => scheduleReconnect());

    client
      .connect()
      .then(() => client.query(`LISTEN ${PG_CHANNEL}`))
      .then(() => {
        if (listenClient !== client) return;
        listenerActive = true;
        listenRetryAttempt = 0;
        listenHeartbeatTimer = setInterval(() => {
          if (listenClient !== client || shuttingDown) return;
          client.query('SELECT 1').catch(() => scheduleReconnect());
        }, 30_000);
        if (typeof listenHeartbeatTimer.unref === 'function') {
          listenHeartbeatTimer.unref();
        }
      })
      .catch(() => scheduleReconnect());
  }

  function createPoolExecutor(): DbExecutor {
    return {
      async query<T extends QueryResultRow = any>(text: string, params?: any[]): Promise<QueryResult<T>> {
        const res = await pool.query(text, params);
        return { rows: res.rows as T[], rowCount: res.rowCount };
      },
      async withTransaction<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
        const client = await pool.connect();
        let inTx = false;
        let releaseErr: Error | undefined;
        try {
          await client.query('BEGIN');
          inTx = true;
          const txClient: DbClient = {
            async query<R extends QueryResultRow = any>(text: string, params?: any[]): Promise<QueryResult<R>> {
              const res = await client.query(text, params);
              return { rows: res.rows as R[], rowCount: res.rowCount };
            }
          };
          const out = await fn(txClient);
          await client.query('COMMIT');
          inTx = false;
          return out;
        } catch (err) {
          if (inTx) {
            try {
              await client.query('ROLLBACK');
            } catch (rbErr: any) {
              releaseErr = rbErr instanceof Error ? rbErr : new Error(String(rbErr || 'ROLLBACK_FAILED'));
            }
          }
          throw err;
        } finally {
          client.release(releaseErr);
        }
      }
    };
  }

  async function ensureSchemaOnce(): Promise<void> {
    if (schemaEnsured) return;
    if (schemaEnsureInFlight) return schemaEnsureInFlight;
    schemaEnsureInFlight = (async () => {
      try {
        const exec = createPoolExecutor();
        await ensureSchemaInitialized(exec);
        await ensureSeededDatabase(exec);
        schemaEnsured = true;
      } finally {
        schemaEnsureInFlight = null;
      }
    })();
    return schemaEnsureInFlight;
  }

  async function abortAndReleaseTx(txId: string, reason: string): Promise<void> {
    const tx = activeTxs.get(txId);
    if (!tx || tx.closing) return;
    tx.closing = true;
    activeTxs.delete(txId);
    clearTimeout(tx.idleTimer);
    clearTimeout(tx.maxTimer);
    let releaseErr: Error | boolean | undefined;
    try {
      await tx.client.query('ROLLBACK');
    } catch (err: any) {
      releaseErr = err instanceof Error ? err : true;
    } finally {
      try {
        tx.client.release(releaseErr);
      } catch {}
    }
    if (reason !== 'explicit_rollback') {
      console.warn(`[DB Gateway] Transaction ${txId.slice(0, 8)} auto-rolled back (${reason}).`);
    }
  }

  function resetTxIdleTimer(tx: ActiveTransaction): void {
    clearTimeout(tx.idleTimer);
    tx.idleTimer = setTimeout(() => {
      void abortAndReleaseTx(tx.txId, 'idle_timeout');
    }, txIdleTimeoutMs);
    if (typeof tx.idleTimer.unref === 'function') {
      tx.idleTimer.unref();
    }
  }

  const server = http.createServer(async (req, res) => {
    const method = String(req.method || 'GET').toUpperCase();
    const rawUrl = String(req.url || '/');
    const parsedUrl = new URL(rawUrl, 'http://127.0.0.1');
    const pathname = parsedUrl.pathname;
    const pathWithQuery = parsedUrl.pathname + parsedUrl.search;

    if (pathname === '/healthz' && method === 'GET') {
      sendJson(res, 200, { ok: true, service: 'rg-db-gateway', status: shuttingDown ? 'stopping' : 'alive' });
      return;
    }

    let bodyText = '';
    if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
      try {
        bodyText = await readRawBody(req, maxBodyBytes);
      } catch (err: any) {
        sendJson(res, 413, { ok: false, error: err?.message || 'PAYLOAD_TOO_LARGE' });
        return;
      }
    }

    const authCheck = verifyGatewayAuthHeaders({
      headers: req.headers as Record<string, string | string[] | undefined>,
      method,
      pathWithQuery,
      bodyText,
      expectedToken: token,
      expectedHmacSecret: hmacSecret,
      nonceGuard
    });

    if (!authCheck.ok) {
      sendJson(res, authCheck.status, { ok: false, error: authCheck.error });
      return;
    }

    if (shuttingDown) {
      sendJson(res, 503, { ok: false, error: 'GATEWAY_SHUTTING_DOWN' });
      return;
    }

    try {
      if (pathname === '/v1/health' && method === 'GET') {
        const t0 = Date.now();
        try {
          const pingRes = await pool.query('SELECT 1 AS ok, version() AS pg_version, current_database() AS db_name');
          const row = pingRes.rows?.[0] || {};
          sendJson(res, 200, {
            ok: true,
            service: 'rg-db-gateway',
            connected: Number(row.ok) === 1,
            latencyMs: Math.max(1, Date.now() - t0),
            pgVersion: String(row.pg_version || '').split(',')[0],
            database: String(row.db_name || ''),
            listenerActive,
            latestSeq,
            pool: getPoolSnapshot(),
            uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000)
          });
        } catch (err: any) {
          sendJson(res, 503, {
            ok: false,
            service: 'rg-db-gateway',
            connected: false,
            latencyMs: Math.max(0, Date.now() - t0),
            listenerActive,
            latestSeq,
            pool: getPoolSnapshot(),
            uptimeSeconds: Math.floor((Date.now() - startedAtMs) / 1000),
            error: String(err?.message || 'POSTGRES_UNREACHABLE').slice(0, 200)
          });
        }
        return;
      }

      if (pathname === '/v1/realtime/events' && method === 'GET') {
        const since = Math.max(0, Math.floor(Number(parsedUrl.searchParams.get('since') || 0) || 0));
        const events = ringEvents.filter((ev) => ev.seq > since);
        sendJson(res, 200, { ok: true, latestSeq, events });
        return;
      }

      if (pathname === '/v1/realtime/stream' && method === 'GET') {
        const since = Math.max(0, Math.floor(Number(parsedUrl.searchParams.get('since') || req.headers['last-event-id'] || 0) || 0));
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no'
        });
        res.write(`retry: 1500\nevent: ready\ndata: ${JSON.stringify({ ok: true, latestSeq, listenerActive, at: new Date().toISOString() })}\n\n`);

        const missed = ringEvents.filter((ev) => ev.seq > since);
        for (const ev of missed) {
          const payloadWithSeq = { ...ev.payload, seq: ev.seq };
          res.write(`id: ${ev.seq}\nevent: crm\ndata: ${JSON.stringify(payloadWithSeq)}\n\n`);
        }

        const subscriber = {
          res,
          send(ev: GatewayRealtimeEventRecord) {
            if (res.writableEnded) return;
            const payloadWithSeq = { ...ev.payload, seq: ev.seq };
            res.write(`id: ${ev.seq}\nevent: crm\ndata: ${JSON.stringify(payloadWithSeq)}\n\n`);
          }
        };
        sseSubscribers.add(subscriber);

        const keepAlive = setInterval(() => {
          if (!res.writableEnded) {
            res.write(`: ping ${Date.now()}\n\n`);
          }
        }, 15_000);

        req.on('close', () => {
          clearInterval(keepAlive);
          sseSubscribers.delete(subscriber);
        });
        return;
      }

      const body = bodyText ? JSON.parse(bodyText) : {};

      if (pathname === '/v1/schema/ensure' && method === 'POST') {
        await ensureSchemaOnce();
        sendJson(res, 200, { ok: true, ensured: true, pool: getPoolSnapshot() });
        return;
      }

      if (pathname === '/v1/query' && method === 'POST') {
        const sql = String(body?.sql || '');
        const params = Array.isArray(body?.params) ? body.params : [];
        const policy = validateGatewaySqlPolicy(sql, 'query');
        if (!policy.allowed) {
          sendJson(res, 403, { ok: false, error: policy.reason });
          return;
        }
        try {
          const qRes = await pool.query(sql, params);
          sendJson(res, 200, {
            ok: true,
            rows: qRes.rows || [],
            rowCount: qRes.rowCount ?? 0,
            fields: Array.isArray(qRes.fields)
              ? qRes.fields.map((f) => ({ name: f.name, dataTypeID: f.dataTypeID }))
              : [],
            pool: getPoolSnapshot()
          });
        } catch (err: any) {
          const mapped = mapPgError(err);
          sendJson(res, mapped.status, { ok: false, error: mapped.error, pgCode: mapped.pgCode });
        }
        return;
      }

      if (pathname === '/v1/tx/begin' && method === 'POST') {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
        } catch (err: any) {
          try {
            client.release(err instanceof Error ? err : true);
          } catch {}
          const mapped = mapPgError(err);
          sendJson(res, mapped.status, { ok: false, error: mapped.error, pgCode: mapped.pgCode });
          return;
        }
        const txId = `TX_${crypto.randomBytes(16).toString('hex')}`;
        const maxTimer = setTimeout(() => {
          void abortAndReleaseTx(txId, 'max_lifetime');
        }, txMaxLifetimeMs);
        if (typeof maxTimer.unref === 'function') {
          maxTimer.unref();
        }
        const tx: ActiveTransaction = {
          txId,
          client,
          idleTimer: setTimeout(() => undefined, txIdleTimeoutMs),
          maxTimer,
          closing: false
        };
        clearTimeout(tx.idleTimer);
        resetTxIdleTimer(tx);
        activeTxs.set(txId, tx);
        sendJson(res, 200, { ok: true, txId, pool: getPoolSnapshot() });
        return;
      }

      if (pathname === '/v1/tx/query' && method === 'POST') {
        const txId = String(body?.txId || '').trim();
        const tx = activeTxs.get(txId);
        if (!tx || tx.closing) {
          sendJson(res, 404, { ok: false, error: 'TX_NOT_FOUND_OR_EXPIRED' });
          return;
        }
        const sql = String(body?.sql || '');
        const params = Array.isArray(body?.params) ? body.params : [];
        const policy = validateGatewaySqlPolicy(sql, 'tx');
        if (!policy.allowed) {
          sendJson(res, 403, { ok: false, error: policy.reason });
          return;
        }
        resetTxIdleTimer(tx);
        try {
          const qRes = await tx.client.query(sql, params);
          sendJson(res, 200, {
            ok: true,
            rows: qRes.rows || [],
            rowCount: qRes.rowCount ?? 0,
            fields: Array.isArray(qRes.fields)
              ? qRes.fields.map((f) => ({ name: f.name, dataTypeID: f.dataTypeID }))
              : [],
            pool: getPoolSnapshot()
          });
        } catch (err: any) {
          const mapped = mapPgError(err);
          sendJson(res, mapped.status, { ok: false, error: mapped.error, pgCode: mapped.pgCode });
        }
        return;
      }

      if (pathname === '/v1/tx/commit' && method === 'POST') {
        const txId = String(body?.txId || '').trim();
        const tx = activeTxs.get(txId);
        if (!tx || tx.closing) {
          sendJson(res, 404, { ok: false, error: 'TX_NOT_FOUND_OR_EXPIRED' });
          return;
        }
        tx.closing = true;
        activeTxs.delete(txId);
        clearTimeout(tx.idleTimer);
        clearTimeout(tx.maxTimer);
        let releaseErr: Error | undefined;
        try {
          await tx.client.query('COMMIT');
          sendJson(res, 200, { ok: true, committed: true, pool: getPoolSnapshot() });
        } catch (err: any) {
          releaseErr = err instanceof Error ? err : new Error(String(err || 'COMMIT_FAILED'));
          try {
            await tx.client.query('ROLLBACK');
          } catch {}
          const mapped = mapPgError(err);
          sendJson(res, mapped.status, { ok: false, error: mapped.error, pgCode: mapped.pgCode });
        } finally {
          try {
            tx.client.release(releaseErr);
          } catch {}
        }
        return;
      }

      if (pathname === '/v1/tx/rollback' && method === 'POST') {
        const txId = String(body?.txId || '').trim();
        if (!activeTxs.has(txId)) {
          sendJson(res, 200, { ok: true, rolledBack: false, alreadyClosed: true });
          return;
        }
        await abortAndReleaseTx(txId, 'explicit_rollback');
        sendJson(res, 200, { ok: true, rolledBack: true, pool: getPoolSnapshot() });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'GATEWAY_ROUTE_NOT_FOUND' });
    } catch (err: any) {
      sendJson(res, 500, { ok: false, error: String(err?.message || 'INTERNAL_GATEWAY_ERROR').slice(0, 300) });
    }
  });

  startPgListener();

  async function close(): Promise<void> {
    shuttingDown = true;
    if (listenRetryTimer) {
      clearTimeout(listenRetryTimer);
      listenRetryTimer = null;
    }
    if (listenHeartbeatTimer) {
      clearInterval(listenHeartbeatTimer);
      listenHeartbeatTimer = null;
    }
    for (const sub of sseSubscribers) {
      try {
        sub.res.end();
      } catch {}
    }
    sseSubscribers.clear();

    const openTxIds = Array.from(activeTxs.keys());
    await Promise.all(openTxIds.map((id) => abortAndReleaseTx(id, 'server_shutdown')));

    if (listenClient) {
      try {
        await listenClient.end().catch(() => undefined);
      } catch {}
      listenClient = null;
    }
    if (ownedPool) {
      await pool.end().catch(() => undefined);
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  return {
    server,
    pushRealtimeNotification,
    getPoolSnapshot,
    close
  };
}

export async function startGatewayServerFromEnv() {
  const host = String(process.env.GATEWAY_HOST || '127.0.0.1').trim();
  const port = Number(process.env.GATEWAY_PORT || 4100) || 4100;
  const gw = createGatewayServer({ host, port });

  await new Promise<void>((resolve, reject) => {
    gw.server.once('error', reject);
    gw.server.listen(port, host, () => resolve());
  });

  console.log(`[DB Gateway] Listening securely on http://${host}:${port} (local PostgreSQL bridge)`);

  const shutdown = () => {
    console.log('[DB Gateway] Shutting down gracefully...');
    void gw.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return gw;
}

const isDirectEntry =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop() || '');

if (isDirectEntry && process.env.GATEWAY_NO_AUTOSTART !== '1') {
  startGatewayServerFromEnv().catch((err) => {
    console.error('[DB Gateway] Fatal startup error:', err?.message || err);
    process.exit(1);
  });
}
