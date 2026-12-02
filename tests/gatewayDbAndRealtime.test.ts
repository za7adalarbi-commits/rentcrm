import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import {
  NonceReplayGuard,
  buildGatewayAuthHeaders,
  validateGatewaySqlPolicy,
  verifyGatewayAuthHeaders
} from '../backend/gatewayProtocol.js';
import {
  createGatewayExecutor,
  resetGatewayClientStateForTesting
} from '../backend/gatewayDb.js';
import {
  checkDatabaseHealth,
  createPgExecutor,
  ensureSchemaInitialized,
  getDatabaseTransportMode,
  getPoolMetrics,
  isDatabaseConfigured,
  resetSchemaInitFlagForTesting,
  runWithSavepoint
} from '../backend/db.js';
import {
  broadcastCrmEvent,
  ensurePgRealtimeListener,
  publishPgNotify,
  stopPgRealtimeListener,
  subscribeCrmEvents
} from '../backend/realtime.js';
import {
  createGatewayServer,
  type GatewayPoolClientLike,
  type GatewayPoolLike
} from '../gateway/server.js';
import { hashToken } from '../backend/auth.js';
import { getSetupCapabilities } from '../backend/setupService.js';
import { testDatabaseHealth } from '../backend/queries.js';
import eventsHandler from '../api/events.js';
import healthHandler from '../api/health.js';

interface MockRow {
  id: string;
  name: string;
  created_at?: string;
}

function cloneItems<T>(val: T): T {
  return JSON.parse(JSON.stringify(val));
}

function createStatefulMockPool(): GatewayPoolLike & {
  items: MockRow[];
  employees: Array<Record<string, any>>;
  sessions: Array<Record<string, any>>;
  settings: Array<{ key: string; value: string }>;
  activeCheckouts: number;
  maxActiveCheckouts: number;
  failNextSelectOnce: boolean;
  onPgNotify?: (channel: string, payload: string) => void;
} {
  let state = {
    items: [{ id: 'item_1', name: 'Initial Item', created_at: '2026-11-29T10:00:00.000Z' }] as MockRow[],
    employees: [
      {
        id: 'EMP_ADMIN',
        name: 'المدير العام',
        username: 'admin',
        phone: '0500000000',
        email: 'admin@example.com',
        job_title: 'مدير',
        role: 'general_manager',
        permissions: ['*'],
        ui_overrides: {},
        status: 'active',
        last_activity: ''
      }
    ],
    sessions: [] as Array<Record<string, any>>,
    settings: [{ key: 'connection_mode', value: 'neon' }] as Array<{ key: string; value: string }>
  };

  let poolObj: any;

  async function executeSql(
    targetState: typeof state,
    text: string,
    params: any[] = [],
    ctx?: { txSnapshots?: Array<typeof state>; savepoints?: Map<string, typeof state>; aborted?: boolean }
  ) {
    const sql = String(text || '').trim();
    const upper = sql.toUpperCase();

    if (upper === 'SELECT 1 AS OK' || upper.startsWith('SELECT 1 AS OK,')) {
      if (poolObj.failNextSelectOnce) {
        poolObj.failNextSelectOnce = false;
        throw new Error('ECONNRESET simulated transient error');
      }
      return {
        rows: [{ ok: 1, pg_version: 'PostgreSQL 16.4 (Windows)', db_name: 'rentcrm' }],
        rowCount: 1,
        fields: [{ name: 'ok', dataTypeID: 23 }]
      };
    }

    if (upper.startsWith('SELECT PG_NOTIFY')) {
      const ch = String(params[0] || '');
      const payload = String(params[1] || '');
      if (typeof poolObj.onPgNotify === 'function') {
        poolObj.onPgNotify(ch, payload);
      }
      return { rows: [{ pg_notify: '' }], rowCount: 1, fields: [] };
    }

    if (upper.startsWith('SELECT TO_REGCLASS')) {
      return { rows: [{ reg: 'employees', all_ok: true }], rowCount: 1, fields: [] };
    }

    if (upper.includes('FROM INFORMATION_SCHEMA.COLUMNS')) {
      return {
        rows: [
          { table_name: 'employees', column_name: 'ui_overrides', data_type: 'jsonb', udt_name: 'jsonb', is_nullable: 'NO' },
          { table_name: 'users', column_name: 'ui_overrides', data_type: 'jsonb', udt_name: 'jsonb', is_nullable: 'NO' }
        ],
        rowCount: 2,
        fields: []
      };
    }

    if (upper.includes('FROM SCHEMA_MIGRATIONS')) {
      return {
        rows: [
          { id: '2026_11_27_001_data_integrity_run_mode' },
          { id: '2026_11_27_002_normalize_rg_reservation_numbers' },
          { id: '2026_11_27_003_audit_schema_alignment_and_indexes' },
          { id: '2026_11_27_004_health_center_runs' },
          { id: '2026_11_27_005_audit_indexes_and_constraints' },
          { id: '2026_11_28_006_customer_notes_cascade_and_attachment_limits' },
          { id: '2026_11_28_007_reservations_filter_sort_indexes' },
          { id: '2026_11_28_008_reservations_company_status_composite_index' },
          { id: '2026_11_28_009_reservations_status_source_composite_index' },
          { id: '2026_11_28_010_reservations_claim_covering_index' },
          { id: '2026_11_28_011_notifications_retention_indexes' },
          { id: '2026_11_28_012_notifications_and_problems_retention_indexes' },
          { id: '2026_11_28_013_knowledge_base_system' },
          { id: '2026_11_28_015_kb_companies_source_cars' },
          { id: '2026_11_29_014_sync_observability_and_control' },
          { id: '2026_11_29_015_performance_composite_indexes' }
        ],
        rowCount: 16,
        fields: []
      };
    }

    if (upper.includes('FROM SESSIONS S') && upper.includes('JOIN EMPLOYEES E')) {
      const tokenHash = String(params[0] || '');
      const sess = targetState.sessions.find((s) => s.token_hash === tokenHash && !s.is_revoked);
      if (!sess) return { rows: [], rowCount: 0, fields: [] };
      const emp = targetState.employees.find((e) => e.id === sess.employee_id);
      if (!emp) return { rows: [], rowCount: 0, fields: [] };
      return {
        rows: [{
          ...emp,
          token_hash: sess.token_hash,
          session_expires_at: sess.expires_at,
          is_revoked: sess.is_revoked
        }],
        rowCount: 1,
        fields: [{ name: 'session_expires_at', dataTypeID: 1184 }]
      };
    }

    if (upper.startsWith('UPDATE SESSIONS SET LAST_SEEN_AT')) {
      return { rows: [], rowCount: 1, fields: [] };
    }

    if (upper.includes('FROM SETTINGS WHERE KEY = ANY')) {
      const keys = Array.isArray(params[0]) ? params[0] : [];
      const rows = targetState.settings.filter((s) => keys.includes(s.key));
      return { rows, rowCount: rows.length, fields: [] };
    }

    if (upper.includes('FROM RESERVATIONS') && upper.includes('RES_CNT')) {
      return {
        rows: [{
          res_cnt: '42',
          emp_cnt: String(targetState.employees.length),
          sync_cnt: '3',
          max_res_upd: '2026-11-29T12:00:00.000Z',
          max_sync_fin: '2026-11-29T11:55:00.000Z',
          sync_ver: '7'
        }],
        rowCount: 1,
        fields: [
          { name: 'max_res_upd', dataTypeID: 1184 },
          { name: 'max_sync_fin', dataTypeID: 1184 }
        ]
      };
    }

    if (upper.startsWith('SELECT COUNT(*)::TEXT AS CNT FROM EMPLOYEES')) {
      return { rows: [{ cnt: String(targetState.employees.length) }], rowCount: 1, fields: [] };
    }

    if (upper.startsWith('SELECT COUNT(*) FROM RESERVATIONS') || upper.includes('FROM SETTINGS WHERE KEY = \'EXCLUDED_STATUSES\'')) {
      return { rows: [], rowCount: 0, fields: [] };
    }

    if (upper.startsWith('INSERT INTO TEST_ITEMS')) {
      const id = String(params[0] || '');
      const name = String(params[1] || '');
      if (id === 'FAIL_UNIQUE') {
        const err: any = new Error('duplicate key value violates unique constraint');
        err.code = '23505';
        throw err;
      }
      targetState.items.push({ id, name, created_at: '2026-11-29T12:34:56.000Z' });
      return { rows: [], rowCount: 1, fields: [] };
    }

    if (upper.startsWith('SELECT ID, NAME, CREATED_AT FROM TEST_ITEMS')) {
      if (poolObj.failNextSelectOnce) {
        poolObj.failNextSelectOnce = false;
        const err: any = new Error('ECONNRESET simulated transient error');
        throw err;
      }
      const rows = params.length > 0
        ? targetState.items.filter((it) => it.id === params[0])
        : targetState.items;
      return {
        rows: cloneItems(rows),
        rowCount: rows.length,
        fields: [
          { name: 'id', dataTypeID: 25 },
          { name: 'name', dataTypeID: 25 },
          { name: 'created_at', dataTypeID: 1184 }
        ]
      };
    }

    if (upper.startsWith('SELECT * FROM TEST_ITEMS_ERR')) {
      const err: any = new Error('relation "test_items_err" does not exist');
      err.code = '42P01';
      throw err;
    }

    return { rows: [], rowCount: 0, fields: [] };
  }

  poolObj = {
    get items() { return state.items; },
    get employees() { return state.employees; },
    get sessions() { return state.sessions; },
    get settings() { return state.settings; },
    activeCheckouts: 0,
    maxActiveCheckouts: 0,
    failNextSelectOnce: false,
    onPgNotify: undefined,
    totalCount: 4,
    idleCount: 4,
    waitingCount: 0,

    async query(text: string, params?: any[]) {
      return executeSql(state, text, params);
    },

    async connect(): Promise<GatewayPoolClientLike> {
      poolObj.activeCheckouts += 1;
      poolObj.maxActiveCheckouts = Math.max(poolObj.maxActiveCheckouts, poolObj.activeCheckouts);
      poolObj.idleCount = Math.max(0, 4 - poolObj.activeCheckouts);

      let txInsertedItems: MockRow[] = [];
      let inTx = false;
      let txAborted = false;
      const savepoints = new Map<string, number>();
      let released = false;

      return {
        async query(text: string, params?: any[]) {
          const upper = String(text || '').trim().toUpperCase();
          if (upper === 'BEGIN') {
            inTx = true;
            txAborted = false;
            txInsertedItems = [];
            savepoints.clear();
            return { rows: [], rowCount: 0, fields: [] };
          }
          if (upper === 'COMMIT') {
            if (txAborted) {
              inTx = false;
              txInsertedItems = [];
              savepoints.clear();
              return { rows: [], rowCount: 0, fields: [] };
            }
            if (inTx) {
              for (const row of txInsertedItems) {
                state.items.push(row);
              }
              inTx = false;
              txInsertedItems = [];
              savepoints.clear();
            }
            return { rows: [], rowCount: 0, fields: [] };
          }
          if (upper === 'ROLLBACK') {
            inTx = false;
            txAborted = false;
            txInsertedItems = [];
            savepoints.clear();
            return { rows: [], rowCount: 0, fields: [] };
          }
          if (/^SAVEPOINT\s+([A-Z0-9_]+)$/i.test(upper)) {
            if (txAborted) {
              const err: any = new Error('current transaction is aborted');
              err.code = '25P02';
              throw err;
            }
            const name = upper.replace(/^SAVEPOINT\s+/i, '').trim();
            savepoints.set(name, txInsertedItems.length);
            return { rows: [], rowCount: 0, fields: [] };
          }
          if (/^RELEASE\s+SAVEPOINT\s+([A-Z0-9_]+)$/i.test(upper)) {
            const name = upper.replace(/^RELEASE\s+SAVEPOINT\s+/i, '').trim();
            savepoints.delete(name);
            return { rows: [], rowCount: 0, fields: [] };
          }
          if (/^ROLLBACK\s+TO\s+SAVEPOINT\s+([A-Z0-9_]+)$/i.test(upper)) {
            const name = upper.replace(/^ROLLBACK\s+TO\s+SAVEPOINT\s+/i, '').trim();
            const offset = savepoints.get(name);
            if (typeof offset === 'number') {
              txInsertedItems.length = offset;
              txAborted = false;
            }
            return { rows: [], rowCount: 0, fields: [] };
          }

          if (inTx && txAborted) {
            const err: any = new Error('current transaction is aborted');
            err.code = '25P02';
            throw err;
          }

          try {
            if (inTx) {
              const tempState = {
                ...state,
                items: [...state.items, ...txInsertedItems]
              };
              const beforeLen = tempState.items.length;
              const res = await executeSql(tempState, text, params);
              if (tempState.items.length > beforeLen) {
                txInsertedItems.push(...tempState.items.slice(beforeLen));
              }
              return res;
            }
            return await executeSql(state, text, params);
          } catch (err) {
            if (inTx) txAborted = true;
            throw err;
          }
        },
        release() {
          if (!released) {
            released = true;
            poolObj.activeCheckouts = Math.max(0, poolObj.activeCheckouts - 1);
            poolObj.idleCount = Math.max(0, 4 - poolObj.activeCheckouts);
          }
        }
      };
    },

    async end() {
      // no-op
    }
  };

  return poolObj;
}

function createMockExpressRes() {
  const chunks: string[] = [];
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let jsonPayload: any = null;
  let ended = false;
  let onEndResolve: (() => void) | null = null;
  const endPromise = new Promise<void>((resolve) => {
    onEndResolve = resolve;
  });

  const res: any = {
    get statusCode() { return statusCode; },
    get writableEnded() { return ended; },
    get jsonPayload() { return jsonPayload; },
    get rawText() { return chunks.join(''); },
    get headers() { return headers; },
    endPromise,
    setHeader(k: string, v: string) {
      headers[String(k).toLowerCase()] = String(v);
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(body: any) {
      jsonPayload = body;
      ended = true;
      if (onEndResolve) onEndResolve();
      return res;
    },
    write(chunk: string) {
      chunks.push(String(chunk));
      return true;
    },
    flushHeaders() {},
    end(chunk?: string) {
      if (chunk) chunks.push(String(chunk));
      ended = true;
      if (onEndResolve) onEndResolve();
    }
  };
  return res;
}

test('Gateway protocol: HMAC auth verification, replay protection, and clock skew', () => {
  const token = 'test_gw_token_secret_123456';
  const hmacSecret = 'test_hmac_secret_abcdef_987654';
  const guard = new NonceReplayGuard();
  const now = 1_750_000_000_000;
  const bodyText = JSON.stringify({ sql: 'SELECT 1', params: [] });

  const headers = buildGatewayAuthHeaders({
    token,
    hmacSecret,
    method: 'POST',
    pathWithQuery: '/v1/query',
    bodyText,
    nowMs: now
  });

  const valid = verifyGatewayAuthHeaders({
    headers,
    method: 'POST',
    pathWithQuery: '/v1/query',
    bodyText,
    expectedToken: token,
    expectedHmacSecret: hmacSecret,
    nonceGuard: guard,
    nowMs: now
  });
  assert.equal(valid.ok, true);

  // Replay with exact same nonce must be rejected
  const replay = verifyGatewayAuthHeaders({
    headers,
    method: 'POST',
    pathWithQuery: '/v1/query',
    bodyText,
    expectedToken: token,
    expectedHmacSecret: hmacSecret,
    nonceGuard: guard,
    nowMs: now + 500
  });
  assert.equal(replay.ok, false);
  assert.equal(replay.error, 'REPLAY_NONCE_REJECTED');

  // Expired timestamp must be rejected
  const expiredHeaders = buildGatewayAuthHeaders({
    token,
    hmacSecret,
    method: 'POST',
    pathWithQuery: '/v1/query',
    bodyText,
    nowMs: now - 120_000
  });
  const expired = verifyGatewayAuthHeaders({
    headers: expiredHeaders,
    method: 'POST',
    pathWithQuery: '/v1/query',
    bodyText,
    expectedToken: token,
    expectedHmacSecret: hmacSecret,
    nowMs: now
  });
  assert.equal(expired.ok, false);
  assert.equal(expired.error, 'EXPIRED_TIMESTAMP');

  // Tampered body must fail HMAC signature
  const freshHeaders = buildGatewayAuthHeaders({
    token,
    hmacSecret,
    method: 'POST',
    pathWithQuery: '/v1/query',
    bodyText,
    nowMs: now
  });
  const tampered = verifyGatewayAuthHeaders({
    headers: freshHeaders,
    method: 'POST',
    pathWithQuery: '/v1/query',
    bodyText: JSON.stringify({ sql: 'SELECT 2', params: [] }),
    expectedToken: token,
    expectedHmacSecret: hmacSecret,
    nowMs: now
  });
  assert.equal(tampered.ok, false);
  assert.equal(tampered.error, 'INVALID_HMAC_SIGNATURE');
});

test('Gateway SQL policy blocks destructive SQL and allows CRM parameterized queries & savepoints', () => {
  // Blocked queries
  assert.equal(validateGatewaySqlPolicy('DROP TABLE reservations', 'query').allowed, false);
  assert.equal(validateGatewaySqlPolicy('DROP DATABASE rentcrm', 'tx').allowed, false);
  assert.equal(validateGatewaySqlPolicy('TRUNCATE TABLE employees', 'query').allowed, false);
  assert.equal(validateGatewaySqlPolicy('SELECT 1; DROP TABLE users;', 'query').allowed, false);
  assert.equal(validateGatewaySqlPolicy("COPY employees TO PROGRAM 'calc.exe'", 'query').allowed, false);
  assert.equal(validateGatewaySqlPolicy('GRANT ALL PRIVILEGES ON DATABASE rentcrm TO public', 'tx').allowed, false);
  assert.equal(validateGatewaySqlPolicy('LISTEN crm_sync_events', 'query').allowed, false);
  assert.equal(validateGatewaySqlPolicy('BEGIN', 'query').allowed, false);
  assert.equal(validateGatewaySqlPolicy('ROLLBACK', 'tx').allowed, false);

  // Allowed CRM queries & savepoints (including string literals containing words like drop/truncate)
  assert.equal(validateGatewaySqlPolicy('SELECT id, notes FROM reservations WHERE notes = $1', 'query').allowed, true);
  assert.equal(validateGatewaySqlPolicy("INSERT INTO follow_ups (id, notes) VALUES ($1, 'DROP TABLE inside literal text is safe')", 'tx').allowed, true);
  assert.equal(validateGatewaySqlPolicy('SAVEPOINT sp_step_1', 'tx').allowed, true);
  assert.equal(validateGatewaySqlPolicy('RELEASE SAVEPOINT sp_step_1', 'tx').allowed, true);
  assert.equal(validateGatewaySqlPolicy('ROLLBACK TO SAVEPOINT sp_step_1', 'tx').allowed, true);
  assert.equal(validateGatewaySqlPolicy('ALTER TABLE customer_note_history DROP CONSTRAINT IF EXISTS fk_note', 'tx').allowed, true);
  assert.equal(validateGatewaySqlPolicy('SELECT pg_notify($1, $2)', 'query').allowed, true);
});

test('End-to-end Gateway HTTP + Executor: CRUD, ACID Transactions, Savepoints, Concurrency, Watchdog, SSE & /api/events', async (t) => {
  const prevEnv = {
    DB_TRANSPORT: process.env.DB_TRANSPORT,
    DB_GATEWAY_URL: process.env.DB_GATEWAY_URL,
    DB_GATEWAY_TOKEN: process.env.DB_GATEWAY_TOKEN,
    DB_GATEWAY_HMAC_SECRET: process.env.DB_GATEWAY_HMAC_SECRET,
    DATABASE_URL: process.env.DATABASE_URL,
    POSTGRES_URL: process.env.POSTGRES_URL,
    NEON_DATABASE_URL: process.env.NEON_DATABASE_URL,
    VERCEL_SSE_WINDOW_MS: process.env.VERCEL_SSE_WINDOW_MS
  };

  const mockPool = createStatefulMockPool();
  const token = 'gw_test_token_' + crypto.randomBytes(12).toString('hex');
  const hmacSecret = 'gw_test_hmac_' + crypto.randomBytes(12).toString('hex');

  const gw = createGatewayServer({
    host: '127.0.0.1',
    port: 0,
    token,
    hmacSecret,
    pool: mockPool,
    disablePgListener: true,
    txIdleTimeoutMs: 250,
    txMaxLifetimeMs: 2000
  });
  mockPool.onPgNotify = (channel, payload) => {
    gw.pushRealtimeNotification(payload, channel);
  };

  await new Promise<void>((resolve) => {
    gw.server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = gw.server.address() as AddressInfo;
  const gwUrl = `http://127.0.0.1:${addr.port}`;

  delete process.env.DATABASE_URL;
  delete process.env.POSTGRES_URL;
  delete process.env.NEON_DATABASE_URL;
  process.env.DB_TRANSPORT = 'gateway';
  process.env.DB_GATEWAY_URL = gwUrl;
  process.env.DB_GATEWAY_TOKEN = token;
  process.env.DB_GATEWAY_HMAC_SECRET = hmacSecret;
  resetSchemaInitFlagForTesting();

  t.after(async () => {
    stopPgRealtimeListener();
    await gw.close();
    resetSchemaInitFlagForTesting();
    resetGatewayClientStateForTesting();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  // 1. Transport detection + Schema ensure
  assert.equal(getDatabaseTransportMode(), 'gateway');
  assert.equal(isDatabaseConfigured(), true);
  const exec = createPgExecutor();
  await ensureSchemaInitialized(exec);

  // 2. Date hydration & Parameterized query
  const selectRes = await exec.query<MockRow>(
    'SELECT id, name, created_at FROM test_items WHERE id = $1',
    ['item_1']
  );
  assert.equal(selectRes.rows.length, 1);
  assert.equal(selectRes.rows[0].name, 'Initial Item');
  assert.ok((selectRes.rows[0].created_at as unknown) instanceof Date, 'Timestamp OID 1184 must re-hydrate to Date');

  // 3. Transient retry on read-only SELECT
  mockPool.failNextSelectOnce = true;
  const retriedRes = await exec.query<MockRow>('SELECT id, name, created_at FROM test_items WHERE id = $1', ['item_1']);
  assert.equal(retriedRes.rows[0].id, 'item_1');

  // 4. withTransaction COMMIT
  await exec.withTransaction(async (tx) => {
    await tx.query('INSERT INTO test_items (id, name) VALUES ($1, $2)', ['item_tx_commit', 'Committed']);
  });
  assert.ok(mockPool.items.some((x) => x.id === 'item_tx_commit'));

  // 5. withTransaction ROLLBACK on error
  await assert.rejects(
    () =>
      exec.withTransaction(async (tx) => {
        await tx.query('INSERT INTO test_items (id, name) VALUES ($1, $2)', ['item_tx_rb', 'Should Rollback']);
        throw new Error('FORCE_TX_FAILURE');
      }),
    /FORCE_TX_FAILURE/
  );
  assert.equal(mockPool.items.some((x) => x.id === 'item_tx_rb'), false);

  // 6. SAVEPOINT + ROLLBACK TO SAVEPOINT partial rollback inside outer transaction
  await exec.withTransaction(async (tx) => {
    await tx.query('INSERT INTO test_items (id, name) VALUES ($1, $2)', ['item_outer_keep', 'Kept Outer']);
    const spFallback = await runWithSavepoint(
      tx,
      'step_fail',
      async () => {
        await tx.query('INSERT INTO test_items (id, name) VALUES ($1, $2)', ['FAIL_UNIQUE', 'Triggers 23505']);
        return 'ok';
      },
      'recovered'
    );
    assert.equal(spFallback, 'recovered');
    await tx.query('INSERT INTO test_items (id, name) VALUES ($1, $2)', ['item_after_sp', 'After Savepoint']);
  });
  assert.ok(mockPool.items.some((x) => x.id === 'item_outer_keep'));
  assert.ok(mockPool.items.some((x) => x.id === 'item_after_sp'));
  assert.equal(mockPool.items.some((x) => x.id === 'FAIL_UNIQUE'), false);

  // 7. txAborted guard when SQL fails without savepoint
  await assert.rejects(
    () =>
      exec.withTransaction(async (tx) => {
        await assert.rejects(() => tx.query('SELECT * FROM test_items_err'));
        await tx.query('SELECT id, name, created_at FROM test_items');
      }),
    /TRANSACTION_ABORTED/
  );

  // 8. Concurrent multi-user transactions + queries
  await Promise.all(
    Array.from({ length: 15 }, (_, idx) =>
      exec.withTransaction(async (tx) => {
        await tx.query('INSERT INTO test_items (id, name) VALUES ($1, $2)', [`conc_${idx}`, `Concurrent ${idx}`]);
      })
    )
  );
  for (let idx = 0; idx < 15; idx++) {
    assert.ok(mockPool.items.some((x) => x.id === `conc_${idx}`));
  }
  assert.equal(mockPool.activeCheckouts, 0, 'All pool clients must be released');

  // 9. Idle transaction timeout watchdog releases orphaned transaction
  const beginHeaders = buildGatewayAuthHeaders({
    token,
    hmacSecret,
    method: 'POST',
    pathWithQuery: '/v1/tx/begin',
    bodyText: '{}'
  });
  const beginResp = await fetch(`${gwUrl}/v1/tx/begin`, {
    method: 'POST',
    headers: { ...beginHeaders, 'Content-Type': 'application/json' },
    body: '{}'
  });
  const beginData = await beginResp.json() as { txId: string };
  assert.ok(beginData.txId);
  assert.equal(gw.getPoolSnapshot().activeTransactions, 1);
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(gw.getPoolSnapshot().activeTransactions, 0);
  assert.equal(mockPool.activeCheckouts, 0);

  // 10. Health endpoints & SetupCapabilities under Gateway mode
  const dbHealth = await checkDatabaseHealth();
  assert.equal(dbHealth.connected, true);
  assert.equal(dbHealth.transport, 'gateway');

  const hRes = createMockExpressRes();
  await healthHandler({ method: 'GET', headers: {}, query: {} }, hRes);
  assert.equal(hRes.statusCode, 200);
  assert.equal(hRes.jsonPayload.connected, true);
  assert.equal(hRes.jsonPayload.transport, 'gateway');
  assert.equal(hRes.jsonPayload.backendApiUrl, '/api/crm');

  const caps = await getSetupCapabilities(exec);
  assert.equal(caps.databaseConfigured, true);
  assert.equal(caps.databaseTransport, 'gateway');
  assert.equal(caps.hasGatewayUrl, true);
  assert.equal(caps.mode, 'neon');

  const poolMetrics = getPoolMetrics();
  assert.equal(poolMetrics.configured, true);

  const rawToken = 'sess_tok_' + crypto.randomBytes(12).toString('hex');
  mockPool.sessions.push({
    token_hash: hashToken(rawToken),
    employee_id: 'EMP_ADMIN',
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    is_revoked: false
  });
  const mockSession = {
    tokenHash: hashToken(rawToken),
    employeeId: 'EMP_ADMIN',
    username: 'admin',
    role: 'general_manager',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    user: mockPool.employees[0] as any
  };
  const healthActionRes = await testDatabaseHealth(exec, mockSession);
  assert.equal(healthActionRes.connected, true);
  assert.equal(healthActionRes.transport, 'gateway');

  // 11. /api/events unauthorized rejection
  const unauthEvRes = createMockExpressRes();
  await eventsHandler({ method: 'GET', headers: {}, query: {} }, unauthEvRes);
  assert.equal(unauthEvRes.statusCode, 401);

  // 12. publishPgNotify -> Gateway ring buffer -> /api/events SSE stream + rotate + ?since= replay
  process.env.VERCEL_SSE_WINDOW_MS = '1600';
  const evRes1 = createMockExpressRes();
  const handlers1: Record<string, () => void> = {};
  const evPromise1 = eventsHandler(
    {
      method: 'GET',
      headers: { authorization: `Bearer ${rawToken}` },
      query: {},
      on(ev: string, fn: () => void) { handlers1[ev] = fn; },
      off() {}
    },
    evRes1
  );

  // Wait briefly for SSE stream ready frame, then publish pg_notify
  await new Promise((r) => setTimeout(r, 150));
  await publishPgNotify(exec, {
    type: 'delta',
    action: 'updateReservationDetails',
    at: '2026-11-29T12:40:00.000Z',
    actorId: 'EMP_ADMIN',
    scopes: ['reservations'],
    version: 101
  });

  await evRes1.endPromise;
  await evPromise1;
  assert.ok(evRes1.rawText.includes('event: ready'));
  assert.ok(evRes1.rawText.includes('event: crm'));
  assert.ok(evRes1.rawText.includes('updateReservationDetails'));
  assert.ok(evRes1.rawText.includes('event: rotate'));

  // Emit a second event while client is between SSE windows, then reconnect with ?since=1
  await publishPgNotify(exec, {
    type: 'delta',
    action: 'addFollowUp_while_rotating',
    at: '2026-11-29T12:41:00.000Z',
    actorId: 'EMP_ADMIN',
    scopes: ['follow_ups'],
    version: 102
  });

  const evRes2 = createMockExpressRes();
  const evPromise2 = eventsHandler(
    {
      method: 'GET',
      headers: { authorization: `Bearer ${rawToken}` },
      query: { since: '1' },
      on() {},
      off() {}
    },
    evRes2
  );
  await evRes2.endPromise;
  await evPromise2;
  assert.ok(evRes2.rawText.includes('addFollowUp_while_rotating'), 'Missed event must be replayed on ?since=1 reconnect');
  assert.equal(evRes2.rawText.includes('updateReservationDetails'), false, 'Already-received seq 1 must not replay');

  // 13. ensurePgRealtimeListener works cleanly in gateway mode and pushes remote-instance events into subscribeCrmEvents
  const receivedEvents: any[] = [];
  const unsub = subscribeCrmEvents((ev) => receivedEvents.push(ev));
  ensurePgRealtimeListener('');
  await new Promise((r) => setTimeout(r, 200));
  await exec.query(`SELECT pg_notify($1, $2)`, [
    'crm_sync_events',
    JSON.stringify({
      type: 'announcement',
      action: 'saveShiftAnnouncement',
      at: '2026-11-29T12:42:00.000Z',
      actorId: 'EMP_2',
      scopes: ['announcements'],
      version: 103,
      instanceId: 'REMOTE_VERCEL_INSTANCE_1'
    })
  ]);
  await new Promise((r) => setTimeout(r, 200));
  unsub();
  broadcastCrmEvent({ type: 'delta', action: 'local_check', at: new Date().toISOString() });
  assert.ok(receivedEvents.some((e) => e.action === 'saveShiftAnnouncement'));
});
