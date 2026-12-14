import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPgPoolConfig,
  createAsyncSemaphore,
  createPgExecutor,
  getDatabaseProviderInfo,
  getDatabaseUrl,
  getDirectDatabaseUrl,
  getPoolMetrics,
  isIdempotentReadSql,
  isTransientPgError,
  runBoundedPromises,
  runLifecycleAndNationalIdMaintenance,
  testDatabaseConnection,
  type DbExecutor,
  type QueryResult,
  type QueryResultRow
} from '../backend/db';
import {
  fetchRentalGateSnapshotReadOnly,
  flushSheetsMirrorOutbox,
  pullFromRentalGateDirect,
  slimOutboxMirrorItemPayload
} from '../backend/syncService';
import {
  getSheetsSyncControlStatus,
  setSheetsMirrorPausedState
} from '../backend/outboxPreviewService';
import {
  auditPostgres19AndLayerbaseCompatibility,
  inspectPostgresSchemaAndCounts,
  runPreMigrationOrphanChecks
} from '../backend/pgMigration';
import { getDashboard } from '../backend/queries';
import {
  getDatabaseHealthCenterReport,
  runDatabaseHealthCenterScan
} from '../backend/healthCenter';
import { normalizeMode } from '../backend/coreBinding';
import type { AuthSession } from '../backend/auth';

function createDevSession(): AuthSession {
  return {
    tokenHash: 'test-dev-token-hash',
    employeeId: 'EMP_DEV',
    username: 'dev',
    role: 'developer',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    user: {
      id: 'EMP_DEV',
      name: 'Developer Lead',
      username: 'dev',
      phone: '',
      email: 'dev@example.com',
      jobTitle: 'Developer Lead',
      role: 'developer',
      status: 'active',
      lastActivity: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      permissions: ['manage_developer_tools', 'view_dashboard', 'sync_data', 'manage_settings']
    }
  };
}

test('createAsyncSemaphore & runBoundedPromises enforce strict concurrency ceiling and release on error', async () => {
  const sem = createAsyncSemaphore(3);
  let active = 0;
  let peak = 0;

  const tasks = Array.from({ length: 12 }, (_, idx) => async () => {
    return sem.run(async () => {
      active += 1;
      if (active > peak) peak = active;
      await new Promise((r) => setTimeout(r, 8));
      active -= 1;
      if (idx === 4) throw new Error('BOOM_TASK_4');
      return idx * 2;
    });
  });

  const settled = await Promise.allSettled(tasks.map((t) => t()));
  assert.equal(peak <= 3, true, `Peak concurrency ${peak} must never exceed semaphore limit 3`);
  assert.equal(sem.activeCount, 0);
  assert.equal(sem.pendingCount, 0);
  assert.equal(settled[4].status, 'rejected');
  assert.equal((settled[11] as PromiseFulfilledResult<number>).value, 22);

  let boundedActive = 0;
  let boundedPeak = 0;
  const boundedOut = await runBoundedPromises(
    Array.from({ length: 10 }, (_, idx) => async () => {
      boundedActive += 1;
      if (boundedActive > boundedPeak) boundedPeak = boundedActive;
      await new Promise((r) => setTimeout(r, 5));
      boundedActive -= 1;
      return idx + 1;
    }),
    3
  );
  assert.equal(boundedPeak <= 3, true);
  assert.deepEqual(boundedOut, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test('isIdempotentReadSql & isTransientPgError classify read queries vs mutations cleanly', () => {
  assert.equal(isIdempotentReadSql('SELECT id FROM reservations WHERE id = $1'), true);
  assert.equal(isIdempotentReadSql('WITH cte AS (SELECT 1) SELECT * FROM cte'), true);
  assert.equal(isIdempotentReadSql('SELECT id FROM reservations FOR UPDATE'), false);
  assert.equal(isIdempotentReadSql('INSERT INTO reservations (id) VALUES ($1)'), false);
  assert.equal(isIdempotentReadSql('UPDATE reservations SET status = $1'), false);
  assert.equal(isIdempotentReadSql('DELETE FROM reservations WHERE id = $1'), false);

  assert.equal(isTransientPgError({ code: '53300', message: 'too many clients' }), true);
  assert.equal(isTransientPgError({ code: 'ECONNRESET', message: 'socket reset' }), true);
  assert.equal(isTransientPgError(new Error('no more connections allowed (max_client_conn)')), true);
  assert.equal(isTransientPgError({ code: '23505', message: 'duplicate key value' }), false);
});

test('createPgExecutor retries transient idempotent reads but NEVER retries writes or mid-transaction queries', async () => {
  let selectAttempts = 0;
  let insertAttempts = 0;
  let txSelectAttempts = 0;

  const mockPool = {
    async query<T extends QueryResultRow = any>(sql: string): Promise<QueryResult<T>> {
      if (/SELECT/i.test(sql)) {
        selectAttempts += 1;
        if (selectAttempts === 1) {
          throw Object.assign(new Error('no more connections allowed (max_client_conn)'), { code: '53300' });
        }
        return { rows: [{ ok: 1 }] as unknown as T[], rowCount: 1 };
      }
      insertAttempts += 1;
      throw Object.assign(new Error('Connection terminated unexpectedly'), { code: '08006' });
    },
    async connect() {
      return {
        async query<T extends QueryResultRow = any>(sql: string): Promise<QueryResult<T>> {
          if (/SELECT/i.test(sql)) {
            txSelectAttempts += 1;
            if (txSelectAttempts === 1) {
              throw Object.assign(new Error('Connection terminated unexpectedly'), { code: '08006' });
            }
          }
          return { rows: [] as T[], rowCount: 0 };
        },
        release() {}
      };
    }
  };

  const exec = createPgExecutor(mockPool as any);
  const readRes = await exec.query('SELECT 1 AS ok');
  assert.equal(readRes.rows[0].ok, 1);
  assert.equal(selectAttempts, 2, 'Idempotent read must retry once after transient 53300');

  await assert.rejects(() => exec.query('INSERT INTO settings (key, value) VALUES ($1, $2)', ['a', 'b']));
  assert.equal(insertAttempts, 1, 'Write query must NEVER be retried automatically');

  await assert.rejects(() => exec.withTransaction(async (tx) => {
    await tx.query('SELECT 1');
  }));
  assert.equal(txSelectAttempts, 1, 'In-transaction query must NEVER be retried inside withTransaction');
});

test('buildPgPoolConfig sets maxUses=7500 and getDatabaseProviderInfo detects Layerbase Cloud PostgreSQL vs Neon', () => {
  const prevUrl = process.env.DATABASE_URL;
  const prevProvider = process.env.PG_PROVIDER;
  try {
    delete process.env.PG_PROVIDER;
    const layerbaseUrl = 'postgresql://user:pass@crm-rent-pooler.cedar.cloud.layerbase.dev/crm_rent?sslmode=require';
    const cfg = buildPgPoolConfig(layerbaseUrl) as Record<string, any>;
    assert.equal(cfg.max, 3);
    assert.equal(cfg.maxUses, 7500);
    assert.equal(cfg.statement_timeout, undefined);

    const lbInfo = getDatabaseProviderInfo(layerbaseUrl);
    assert.equal(lbInfo.provider, 'layerbase');
    assert.equal(lbInfo.label, 'Layerbase Cloud PostgreSQL');
    assert.equal(lbInfo.pooler, true);

    const neonInfo = getDatabaseProviderInfo('postgresql://u:p@ep-demo-pooler.us-east-1.aws.neon.tech/rentcrm?sslmode=require');
    assert.equal(neonInfo.provider, 'neon');
    assert.equal(neonInfo.label, 'Neon PostgreSQL');
    assert.equal(neonInfo.pooler, true);

    const supaUrl = 'postgresql://postgres:secret@aws-0-eu-central-1.pooler.supabase.com:6543/postgres?pgbouncer=true';
    const supaInfo = getDatabaseProviderInfo(supaUrl);
    assert.equal(supaInfo.provider, 'supabase');
    assert.equal(supaInfo.label, 'Supabase PostgreSQL');
    assert.equal(supaInfo.pooler, true);
    const supaCfg = buildPgPoolConfig(supaUrl) as Record<string, any>;
    assert.equal(supaCfg.statement_timeout, undefined);

    process.env.DATABASE_URL = supaUrl;
    process.env.NEON_DATABASE_URL = 'postgresql://u:p@ep-demo-pooler.us-east-1.aws.neon.tech/rentcrm?sslmode=require';
    assert.equal(
      getDatabaseUrl(),
      supaUrl,
      'Supabase URL in DATABASE_URL must be honored as first-class primary without falling back to NEON_DATABASE_URL'
    );
  } finally {
    delete process.env.NEON_DATABASE_URL;
    if (prevUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevUrl;
    if (prevProvider === undefined) delete process.env.PG_PROVIDER;
    else process.env.PG_PROVIDER = prevProvider;
  }
});

test('setSheetsMirrorPausedState pauses and resumes Google Sheets Mirror cleanly while flushSheetsMirrorOutbox skips with MIRROR_PAUSED and keeps outbox intact', async () => {
  const prevGasUrl = process.env.GAS_WEBAPP_URL;
  const prevSecret = process.env.SYNC_API_SECRET;
  process.env.GAS_WEBAPP_URL = 'https://script.google.com/macros/s/MOCK_DEPLOY/exec';
  process.env.SYNC_API_SECRET = 'MOCK_TEST_SECRET_123456';

  try {
    const settingsStore = new Map<string, string>();
    const outboxRows = [
      { id: 'OBX_1', status: 'pending', retry_count: 0, last_error: '', created_at: new Date().toISOString() },
      { id: 'OBX_2', status: 'retry', retry_count: 1, last_error: 'HTTP_502', created_at: new Date().toISOString() }
    ];
    let gasFetchCalled = 0;

    const mockExec: DbExecutor = {
      async query<T extends QueryResultRow = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
        const clean = sql.trim();
        if (/INSERT INTO settings/i.test(clean)) {
          settingsStore.set(String(params[0]), String(params[1] ?? ''));
          return { rows: [] as T[], rowCount: 1 };
        }
        if (/SELECT value FROM settings WHERE key = 'sheets_mirror_paused'/i.test(clean)) {
          const val = settingsStore.get('sheets_mirror_paused');
          return {
            rows: (val !== undefined ? [{ value: val }] : []) as unknown as T[],
            rowCount: val !== undefined ? 1 : 0
          };
        }
        if (/FROM settings WHERE key = ANY/i.test(clean)) {
          const keys = Array.isArray(params[0]) ? params[0].map(String) : [];
          const rows = keys
            .filter((k) => settingsStore.has(k))
            .map((k) => ({ key: k, value: settingsStore.get(k) || '', updated_at: new Date().toISOString() }));
          return { rows: rows as unknown as T[], rowCount: rows.length };
        }
        if (/FROM sheets_mirror_outbox/i.test(clean) && /COUNT\(\*\)/i.test(clean)) {
          return {
            rows: [{
              total_cnt: outboxRows.length,
              pending_cnt: outboxRows.filter((r) => r.status === 'pending').length,
              processing_cnt: 0,
              retry_cnt: outboxRows.filter((r) => r.status === 'retry').length,
              completed_cnt: 0,
              failed_cnt: 0,
              cnt: outboxRows.length
            }] as unknown as T[],
            rowCount: 1
          };
        }
        return { rows: [] as T[], rowCount: 0 };
      },
      async withTransaction(fn) {
        return fn(mockExec);
      }
    };

    const devSession = createDevSession();
    const pausedRes = await setSheetsMirrorPausedState(mockExec, devSession, true, 'Layerbase cutover');
    assert.equal(pausedRes.paused, true);
    assert.equal(pausedRes.controlStatus.googleSheetsSync.paused, true);
    assert.equal(pausedRes.controlStatus.googleSheetsSync.state, 'paused');

    const flushWhilePaused = await flushSheetsMirrorOutbox(mockExec, (async () => {
      gasFetchCalled += 1;
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }) as any);

    assert.equal(flushWhilePaused.skipped, true);
    assert.equal(flushWhilePaused.skippedReason, 'MIRROR_PAUSED');
    assert.equal(gasFetchCalled, 0, 'Must never call GAS HTTP endpoint while mirror is paused');
    assert.equal(outboxRows.length, 2, 'Outbox queue records must remain untouched during pause');

    const resumedRes = await setSheetsMirrorPausedState(mockExec, devSession, false);
    assert.equal(resumedRes.paused, false);
    const statusAfterResume = await getSheetsSyncControlStatus(mockExec, devSession);
    assert.equal(statusAfterResume.googleSheetsSync.paused, false);
  } finally {
    if (prevGasUrl === undefined) delete process.env.GAS_WEBAPP_URL;
    else process.env.GAS_WEBAPP_URL = prevGasUrl;
    if (prevSecret === undefined) delete process.env.SYNC_API_SECRET;
    else process.env.SYNC_API_SECRET = prevSecret;
  }
});

test('pullFromRentalGateDirect and fetchRentalGateSnapshotReadOnly retain multiple company-change records for one reservation without INCOMPLETE_COUNT', async () => {
  const prevRgToken = process.env.RG_TOKEN;
  const prevRgBase = process.env.RG_API_BASE_URL;
  process.env.RG_TOKEN = 'test_rg_token_for_company_change_dedup';
  process.env.RG_API_BASE_URL = 'https://api.rentalgate.net/api';

  try {
    const dbReservations = new Map<string, any>();
    const syncLogs: any[] = [];
    const errorLogs: any[] = [];

    const mockExec: DbExecutor = {
      async query<T extends QueryResultRow = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
        const clean = sql.trim();
        if (/SELECT id, reservation_number, source_reservation_id/i.test(clean) && /FROM reservations/i.test(clean)) {
          return { rows: Array.from(dbReservations.values()) as unknown as T[], rowCount: dbReservations.size };
        }
        if (/SELECT \* FROM reservations/i.test(clean)) {
          return { rows: Array.from(dbReservations.values()) as unknown as T[], rowCount: dbReservations.size };
        }
        if (/INSERT INTO reservations/i.test(clean)) {
          const ids = Array.isArray(params[0]) ? params[0] : [params[0]];
          const srcIds = Array.isArray(params[1]) ? params[1] : [params[1]];
          const resNums = Array.isArray(params[2]) ? params[2] : [params[2]];
          const inserted: any[] = [];
          for (let i = 0; i < ids.length; i++) {
            const rec = {
              id: String(ids[i]),
              source_reservation_id: String(srcIds[i] ?? ''),
              reservation_number: String(resNums[i] ?? ''),
              original_status_code: 'CONFIRMED',
              original_status_ar: 'مؤكد',
              internal_status: 'تم الإنشاء',
              is_source_cancelled: false,
              is_source_rejected: false,
              rejected_at: null,
              cancelled_at: null,
              updated_at: new Date().toISOString()
            };
            dbReservations.set(rec.id, rec);
            inserted.push(rec);
          }
          return { rows: inserted as unknown as T[], rowCount: inserted.length };
        }
        if (/INSERT INTO sync_log/i.test(clean)) {
          syncLogs.push(params);
        }
        if (/INSERT INTO error_logs/i.test(clean)) {
          errorLogs.push({ action: params?.[2], msg: params?.[3] });
        }
        if (/FROM employees/i.test(clean)) {
          return {
            rows: [{ id: 'EMP_DEV', name: 'Dev', username: 'dev', role: 'developer', status: 'active' }] as unknown as T[],
            rowCount: 1
          };
        }
        return { rows: [] as T[], rowCount: 0 };
      },
      async withTransaction(fn) {
        return fn(mockExec);
      }
    };

    const mockFetch = async (input: string | URL | Request): Promise<Response> => {
      const urlStr = String(input);
      if (urlStr.includes('reservations/filter')) {
        return new Response(JSON.stringify({
          content: [
            {
              reservationId: '9001',
              reservationNumber: 'RG-9001',
              status: 'CONFIRMED',
              customerName: 'Ahmed Ali',
              customerPhone: '0550000001',
              carCompany: 'Key Rent',
              pickupDate: '2026-12-03',
              returnDate: '2026-12-06',
              totalPrice: 600
            }
          ],
          totalElements: 1,
          totalPages: 1,
          last: true
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (urlStr.includes('reservation-company-changes/admin/filter')) {
        // Two company change records for the SAME reservation RG-9001 with distinct ids
        return new Response(JSON.stringify({
          content: [
            { id: 101, reservationId: '9001', reservationNumber: 'RG-9001', newCompanyName: 'Key Rent', oldCompanyName: 'Lumi' },
            { id: 102, reservationId: '9001', reservationNumber: 'RG-9001', newCompanyName: 'Budget KSA', oldCompanyName: 'Key Rent' }
          ],
          totalElements: 2,
          totalPages: 1,
          last: true
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        content: [],
        totalElements: 0,
        totalPages: 1,
        last: true
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    const pullRes = await pullFromRentalGateDirect(
      mockExec,
      { id: 'EMP_DEV', name: 'Developer Lead', role: 'developer' },
      { triggerType: 'manual' },
      mockFetch as any
    );

    assert.deepEqual(
      pullRes.incompleteEndpoints,
      [],
      'Distinct company-change records for one reservation must not trigger INCOMPLETE_COUNT'
    );
    assert.equal(pullRes.syncComplete, true);
    assert.equal(
      errorLogs.filter((e) => String(e.action) === 'reconciliationDiscrepancy').length,
      0,
      'Zero discrepancy errors expected when counts match'
    );

    const roSnap = await fetchRentalGateSnapshotReadOnly(
      mockExec,
      { scopes: ['reservations', 'company_changes'] },
      mockFetch as any
    );
    assert.deepEqual(roSnap.incompleteEndpoints, []);
    assert.equal(roSnap.endpointStats?.company_changes?.complete, true);
  } finally {
    if (prevRgToken === undefined) delete process.env.RG_TOKEN;
    else process.env.RG_TOKEN = prevRgToken;
    if (prevRgBase === undefined) delete process.env.RG_API_BASE_URL;
    else process.env.RG_API_BASE_URL = prevRgBase;
  }
});

test('inspectPostgresSchemaAndCounts excludes Neon sample table playing_with_neon by default', async () => {
  const mockClient = {
    async query<T extends QueryResultRow = any>(sql: string): Promise<QueryResult<T>> {
      if (sql.includes('SELECT version()')) {
        return { rows: [{ ver: 'PostgreSQL 17.4', db: 'rentcrm' }] as unknown as T[], rowCount: 1 };
      }
      if (sql.includes('information_schema.tables')) {
        return {
          rows: [
            { table_name: 'customers' },
            { table_name: 'playing_with_neon' },
            { table_name: 'reservations' }
          ] as unknown as T[],
          rowCount: 3
        };
      }
      if (sql.includes('COUNT(*)::int AS cnt')) {
        if (sql.includes('playing_with_neon')) {
          throw new Error('Sample table playing_with_neon should not be inspected when excludeSampleTables=true');
        }
        return { rows: [{ cnt: 5 }] as unknown as T[], rowCount: 1 };
      }
      return { rows: [] as T[], rowCount: 0 };
    }
  };

  const report = await inspectPostgresSchemaAndCounts(mockClient as any);
  assert.deepEqual(report.tables, ['customers', 'reservations']);
  assert.equal('playing_with_neon' in report.rowCounts, false);
  assert.equal(report.totalRows, 10);
});

test('50-concurrent query and transaction burst stays bounded <= PG_POOL_MAX=3, leaks 0 connections, and rolls back cleanly', async () => {
  let activeConnections = 0;
  let peakConnections = 0;
  let releasedConnections = 0;
  let acquiredConnections = 0;
  let rollbackCount = 0;
  let commitCount = 0;

  const mockPool = {
    async query<T extends QueryResultRow = any>(): Promise<QueryResult<T>> {
      activeConnections += 1;
      if (activeConnections > peakConnections) peakConnections = activeConnections;
      await new Promise((r) => setTimeout(r, 4));
      activeConnections -= 1;
      return { rows: [{ ok: 1 }] as unknown as T[], rowCount: 1 };
    },
    async connect() {
      acquiredConnections += 1;
      activeConnections += 1;
      if (activeConnections > peakConnections) peakConnections = activeConnections;
      return {
        async query<T extends QueryResultRow = any>(sql: string): Promise<QueryResult<T>> {
          const clean = sql.trim().toUpperCase();
          if (clean === 'ROLLBACK') rollbackCount += 1;
          if (clean === 'COMMIT') commitCount += 1;
          await new Promise((r) => setTimeout(r, 3));
          return { rows: [] as T[], rowCount: 0 };
        },
        release() {
          releasedConnections += 1;
          activeConnections -= 1;
        }
      };
    }
  };

  const exec = createPgExecutor(mockPool as any);
  const ops: Array<Promise<any>> = [];
  for (let i = 0; i < 40; i++) {
    ops.push(exec.query('SELECT $1::int AS n', [i]));
  }
  for (let i = 0; i < 10; i++) {
    ops.push(
      exec.withTransaction(async (tx) => {
        await tx.query('INSERT INTO settings (key, value) VALUES ($1, $2)', [`k_${i}`, 'v']);
        if (i % 2 === 1) {
          throw new Error(`FORCE_ROLLBACK_${i}`);
        }
        return i;
      }).catch((e) => e)
    );
  }

  await Promise.all(ops);
  assert.equal(peakConnections <= 3, true, `Peak active connections ${peakConnections} must never exceed 3`);
  assert.equal(activeConnections, 0, 'Zero connections may remain checked out after burst');
  assert.equal(acquiredConnections, 10);
  assert.equal(releasedConnections, 10, 'Every checked-out transaction client must be released via try/finally');
  assert.equal(commitCount, 5);
  assert.equal(rollbackCount, 5);

  const metrics = getPoolMetrics();
  assert.equal(typeof metrics.transactionFailures, 'number');
  assert.equal(typeof metrics.connectionErrorsCount, 'number');
  assert.equal(typeof metrics.poolRecoveryCount, 'number');
  assert.equal(typeof metrics.poolExhausted, 'boolean');
  assert.equal(typeof metrics.poolUtilizationPct, 'number');
});

test('runLifecycleAndNationalIdMaintenance skips cold-start scan when version marker matches and caps scan with LIMIT 2000', async () => {
  const executedSqls: string[] = [];
  let marker = '2026_12_layerbase_v1';

  const mockExec: DbExecutor = {
    async query<T extends QueryResultRow = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
      executedSqls.push(sql);
      if (/SELECT value FROM settings WHERE key = 'lifecycle_maintenance_version'/i.test(sql)) {
        return { rows: (marker ? [{ value: marker }] : []) as unknown as T[], rowCount: marker ? 1 : 0 };
      }
      if (/INSERT INTO settings/i.test(sql) && /lifecycle_maintenance_version/i.test(sql)) {
        marker = String(params[0] || '');
      }
      return { rows: [] as T[], rowCount: 0 };
    },
    async withTransaction(fn) {
      return fn(mockExec);
    }
  };

  await runLifecycleAndNationalIdMaintenance(mockExec);
  assert.equal(executedSqls.length, 1, 'Should exit immediately when lifecycle_maintenance_version is current');

  executedSqls.length = 0;
  marker = '';
  await runLifecycleAndNationalIdMaintenance(mockExec);
  const rawScanSql = executedSqls.find((s) => /FROM reservations/i.test(s) && /raw_json LIKE/i.test(s));
  assert.ok(rawScanSql, 'Expected filtered raw_json backfill scan when version marker is absent');
  assert.match(rawScanSql!, /LIMIT 2000/i);
  assert.equal(marker, '2026_12_layerbase_v1');
});

test('pgMigration audits PostgreSQL 19.0.0 compatibility, catches removed types, and checks pre-migration orphans', async () => {
  const mockClient = {
    async query<T extends QueryResultRow = any>(sql: string): Promise<QueryResult<T>> {
      if (sql.includes('SELECT version()')) {
        return { rows: [{ ver: 'PostgreSQL 17.5 on x86_64-pc-linux-gnu', db: 'rentcrm' }] as unknown as T[], rowCount: 1 };
      }
      if (sql.includes('information_schema.tables')) {
        return {
          rows: [{ table_name: 'reservations' }, { table_name: 'follow_ups' }] as unknown as T[],
          rowCount: 2
        };
      }
      if (sql.includes('pg_extension')) {
        return { rows: [{ extname: 'plpgsql', extversion: '1.0' }] as unknown as T[], rowCount: 1 };
      }
      if (sql.includes('information_schema.triggers')) {
        return {
          rows: [{ trigger_name: 'trg_res_updated', event_object_table: 'reservations', action_timing: 'BEFORE', event_manipulation: 'UPDATE' }] as unknown as T[],
          rowCount: 1
        };
      }
      if (sql.includes('pg_proc')) {
        return { rows: [{ routine_name: 'set_updated_at', kind: 'f', arg_types: '' }] as unknown as T[], rowCount: 1 };
      }
      if (sql.includes('pg_constraint')) {
        return {
          rows: [
            { table_name: 'reservations', constraint_name: 'reservations_pkey', constraint_type: 'p', convalidated: true, definition: 'PRIMARY KEY (id)' },
            { table_name: 'follow_ups', constraint_name: 'follow_ups_pkey', constraint_type: 'p', convalidated: true, definition: 'PRIMARY KEY (id)' }
          ] as unknown as T[],
          rowCount: 2
        };
      }
      if (sql.includes('pg_indexes')) {
        return { rows: [{ indexname: 'idx_res_num', tablename: 'reservations', indexdef: 'CREATE INDEX idx_res_num ON reservations(reservation_number)' }] as unknown as T[], rowCount: 1 };
      }
      if (sql.includes('information_schema.columns')) {
        return {
          rows: [
            { table_name: 'reservations', column_name: 'id', data_type: 'text', is_nullable: 'NO', ordinal_position: 1 },
            { table_name: 'follow_ups', column_name: 'id', data_type: 'text', is_nullable: 'NO', ordinal_position: 1 }
          ] as unknown as T[],
          rowCount: 2
        };
      }
      if (sql.includes('LEFT JOIN reservations r ON r.id = f.reservation_id')) {
        return { rows: [{ cnt: 2 }] as unknown as T[], rowCount: 1 };
      }
      if (sql.includes('LEFT JOIN')) {
        return { rows: [{ cnt: 0 }] as unknown as T[], rowCount: 1 };
      }
      if (sql.includes('COUNT(*)::int AS cnt')) {
        return { rows: [{ cnt: 3 }] as unknown as T[], rowCount: 1 };
      }
      return { rows: [] as T[], rowCount: 0 };
    }
  };

  const report = await inspectPostgresSchemaAndCounts(mockClient as any);
  assert.equal(report.extensions?.length, 1);
  assert.equal(report.triggers?.length, 1);
  assert.equal(report.functions?.length, 1);
  assert.equal(report.constraints?.length, 2);

  const compatOk = auditPostgres19AndLayerbaseCompatibility(report, 19);
  assert.equal(compatOk.compatible, true);
  assert.equal(compatOk.sourcePgMajor, 17);
  assert.equal(compatOk.findings.some((f) => f.code === 'MAJOR_VERSION_UPGRADE'), true);

  report.columnsByTable.reservations.push({
    tableName: 'reservations',
    columnName: 'legacy_ts',
    dataType: 'abstime',
    udtName: 'abstime',
    isNullable: true,
    ordinalPosition: 99
  });
  const compatBlocked = auditPostgres19AndLayerbaseCompatibility(report, 19);
  assert.equal(compatBlocked.compatible, false);
  assert.equal(compatBlocked.findings.some((f) => f.code === 'REMOVED_PG_TYPE' && f.severity === 'blocker'), true);

  const orphans = await runPreMigrationOrphanChecks(mockClient as any);
  const fuOrphan = orphans.find((o) => o.name === 'follow_ups.reservation_id -> reservations.id');
  assert.equal(fuOrphan?.orphanCount, 2);
});

test('getDashboard computes leaderboard followUps from fuAggQuery without issuing a redundant follow_ups full-table scan', async () => {
  const seenSqls: string[] = [];
  const mockExec: DbExecutor = {
    async query<T extends QueryResultRow = any>(sql: string): Promise<QueryResult<T>> {
      seenSqls.push(sql);
      if (/FROM reservations r/i.test(sql) && /COUNT\(\*\)::int AS total_cnt/i.test(sql)) {
        return { rows: [{ total_cnt: 4, active_cnt: 3, today_cnt: 1, cancelled_cnt: 1, rejected_cnt: 0 }] as unknown as T[], rowCount: 1 };
      }
      if (/GROUP BY 1/i.test(sql) && /internal_status/i.test(sql)) {
        return { rows: [{ internal_status: 'تم الحجز', cnt: 3 }] as unknown as T[], rowCount: 1 };
      }
      if (/GROUP BY 1/i.test(sql) && /company_name/i.test(sql)) {
        return { rows: [{ company_name: 'Key Rent', cnt: 4 }] as unknown as T[], rowCount: 1 };
      }
      if (/FROM follow_ups/i.test(sql) && /GROUP BY follow_up_date, employee_id, employee_name/i.test(sql)) {
        return {
          rows: [
            { follow_up_date: '2026-12-03', employee_id: 'EMP_1', employee_name: 'Sara', cnt: 7 }
          ] as unknown as T[],
          rowCount: 1
        };
      }
      if (/FROM follow_ups/i.test(sql) && /COUNT\(\*\)::int AS today_cnt/i.test(sql)) {
        return { rows: [{ today_cnt: 7 }] as unknown as T[], rowCount: 1 };
      }
      if (/FROM employees WHERE status = 'active'/i.test(sql)) {
        return {
          rows: [
            { id: 'EMP_1', name: 'Sara', username: 'sara', role: 'agent', job_title: 'Agent', status: 'active' }
          ] as unknown as T[],
          rowCount: 1
        };
      }
      return { rows: [] as T[], rowCount: 0 };
    },
    async withTransaction(fn) {
      return fn(mockExec);
    }
  };

  const res = await getDashboard(mockExec, createDevSession(), { range: 'month' });
  const unaggregatedFollowUpScans = seenSqls.filter(
    (s) => /FROM follow_ups/i.test(s) && !/GROUP BY/i.test(s) && !/COUNT\(\*\)/i.test(s)
  );
  assert.equal(unaggregatedFollowUpScans.length, 0, 'getDashboard must not run a redundant full scan on follow_ups');
  assert.equal(res.charts.employeePerformance['Sara'], 7);
  const saraLb = Array.isArray(res.leaderboard) ? res.leaderboard.find((x: any) => x.employeeId === 'EMP_1') : null;
  assert.equal(saraLb?.followUpsCount, 7);
});

test('slimOutboxMirrorItemPayload strips raw JSON blobs and AbortError preserves Retry rows without data loss', async () => {
  const slimmed = slimOutboxMirrorItemPayload('upsertReservation', {
    id: 'RES_100',
    reservationNumber: 'RG-100',
    customerName: 'Nasser',
    totalAmount: 450,
    rawJson: '{"hugeBlob":true}',
    raw_json: '{"legacy":true}',
    _raw: { big: 1 },
    extensions: [
      { id: 'EXT_1', days: 2, rawJson: '{"nested":true}', _raw: {} }
    ]
  });
  assert.equal(slimmed.id, 'RES_100');
  assert.equal(slimmed.reservationNumber, 'RG-100');
  assert.equal('rawJson' in slimmed, false);
  assert.equal('raw_json' in slimmed, false);
  assert.equal('_raw' in slimmed, false);
  assert.equal('rawJson' in slimmed.extensions[0], false);
  assert.equal(slimmed.extensions[0].id, 'EXT_1');

  const prevGasUrl = process.env.GAS_WEBAPP_URL;
  const prevSecret = process.env.SYNC_API_SECRET;
  process.env.GAS_WEBAPP_URL = 'https://script.google.com/macros/s/MOCK_DEPLOY/exec';
  process.env.SYNC_API_SECRET = 'MOCK_TEST_SECRET_123456';

  try {
    const outboxRows = [
      {
        id: 'OBX_ABORT_1',
        entity_type: 'reservation',
        entity_id: 'RES_100',
        action: 'upsertReservation',
        payload: JSON.stringify({ id: 'RES_100', reservationNumber: 'RG-100', rawJson: '{"x":1}' }),
        status: 'pending',
        retry_count: 0,
        max_retries: 8,
        created_at: new Date().toISOString()
      }
    ];
    let deletedCount = 0;

    const mockExec: DbExecutor = {
      async query<T extends QueryResultRow = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
        if (/DELETE FROM sheets_mirror_outbox/i.test(sql)) deletedCount += 1;
        if (/SELECT pg_try_advisory_lock/i.test(sql)) return { rows: [{ ok: true }] as unknown as T[], rowCount: 1 };
        if (/SELECT value FROM settings WHERE key = 'sheets_mirror_paused'/i.test(sql)) return { rows: [] as T[], rowCount: 0 };
        if (/FROM sheets_mirror_outbox o/i.test(sql) && /FOR UPDATE SKIP LOCKED/i.test(sql)) {
          return { rows: outboxRows as unknown as T[], rowCount: outboxRows.length };
        }
        if (/UPDATE sheets_mirror_outbox/i.test(sql) && /SET status = \$2/i.test(sql)) {
          const targetId = String(params[0]);
          const row = outboxRows.find((r) => r.id === targetId);
          if (row) {
            row.status = String(params[1]);
            row.retry_count = Number(params[2]);
          }
          return { rows: [] as T[], rowCount: 1 };
        }
        return { rows: [] as T[], rowCount: 0 };
      },
      async withTransaction(fn) {
        return fn(mockExec);
      }
    };

    const abortFetch = async () => {
      const err = new Error('The operation was aborted.');
      err.name = 'AbortError';
      throw err;
    };

    const res = await flushSheetsMirrorOutbox(mockExec, abortFetch as any, {
      verifyAuthBeforeSend: false,
      verifyReceiptOnAbort: false,
      bypassPause: true
    });
    assert.equal(res.failed, 1);
    assert.equal(deletedCount, 0, 'AbortError must never delete outbox items');
    assert.equal(outboxRows[0].status, 'retry');
    assert.equal(outboxRows[0].retry_count, 1);
  } finally {
    if (prevGasUrl === undefined) delete process.env.GAS_WEBAPP_URL;
    else process.env.GAS_WEBAPP_URL = prevGasUrl;
    if (prevSecret === undefined) delete process.env.SYNC_API_SECRET;
    else process.env.SYNC_API_SECRET = prevSecret;
  }
});

test('normalizeMode maps Layerbase aliases cleanly, getDirectDatabaseUrl prefers direct URL, and Health Center exposes primaryPostgres + layerbasePostgres + neonPostgres', async () => {
  assert.equal(normalizeMode('layerbase'), 'neon');
  assert.equal(normalizeMode('supabase'), 'supabase');
  assert.equal(normalizeMode('postgres'), 'neon');
  assert.equal(normalizeMode('postgresql'), 'neon');
  assert.equal(normalizeMode('gas'), 'gas');
  assert.equal(normalizeMode('sandbox'), 'sandbox');

  await assert.rejects(
    () => testDatabaseConnection('postgresql://postgres:[YOUR-DATABASE-PASSWORD]@ep-example-pooler.us-east-1.aws.neon.tech:5432/rentcrm'),
    /YOUR-DATABASE-PASSWORD/
  );
  await assert.rejects(
    () => testDatabaseConnection('postgresql://postgres:[YOUR-DATABASE-PASSWORD]@db.example.supabase.co:5432/postgres'),
    /YOUR-DATABASE-PASSWORD/
  );

  const prevDbUrl = process.env.DATABASE_URL;
  const prevDirectUrl = process.env.DIRECT_DATABASE_URL;
  try {
    process.env.DATABASE_URL = 'postgresql://u:p@crm-pooler.cedar.cloud.layerbase.dev:6432/crm?sslmode=require';
    process.env.DIRECT_DATABASE_URL = 'postgresql://u:p@crm-direct.cedar.cloud.layerbase.dev:5432/crm?sslmode=require';
    assert.equal(getDirectDatabaseUrl(), process.env.DIRECT_DATABASE_URL);
  } finally {
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    if (prevDirectUrl === undefined) delete process.env.DIRECT_DATABASE_URL;
    else process.env.DIRECT_DATABASE_URL = prevDirectUrl;
  }

  let storedSections: any = null;
  const mockExec: DbExecutor = {
    async query<T extends QueryResultRow = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
      if (/SELECT 1 AS ok, version\(\) AS pg_version/i.test(sql)) {
        return { rows: [{ ok: 1, pg_version: 'PostgreSQL 19.0.0', db_name: 'crm_rent' }] as unknown as T[], rowCount: 1 };
      }
      if (/INSERT INTO health_center_runs/i.test(sql)) {
        storedSections = JSON.parse(String(params[7] || '{}'));
        return { rows: [] as T[], rowCount: 1 };
      }
      if (/SELECT \* FROM health_center_runs ORDER BY started_at DESC LIMIT 20/i.test(sql)) {
        return {
          rows: storedSections
            ? [{ id: 'DHC_1', status: 'healthy', sections_json: JSON.stringify(storedSections), started_at: new Date().toISOString(), finished_at: new Date().toISOString() }]
            : ([] as any[]),
          rowCount: storedSections ? 1 : 0
        };
      }
      return { rows: [] as T[], rowCount: 0 };
    },
    async withTransaction(fn) {
      return fn(mockExec);
    }
  };

  const scanRes = await runDatabaseHealthCenterScan(mockExec, createDevSession(), {
    scope: 'all',
    compareWithRg: false,
    testLiveConnections: false
  });
  assert.ok(scanRes.sections.database_health);
  assert.equal(typeof scanRes.sections.database_health.errorCounts.transactionFailures, 'number');
  assert.equal(typeof scanRes.sections.database_health.errorCounts.connectionErrorsCount, 'number');
  assert.equal(typeof scanRes.sections.database_health.errorCounts.poolRecoveryCount, 'number');
  assert.ok('primaryPostgres' in scanRes.sections.sync_health.lastSuccessBySource);
  assert.ok('layerbasePostgres' in scanRes.sections.sync_health.lastSuccessBySource);
  assert.ok('neonPostgres' in scanRes.sections.sync_health.lastSuccessBySource);

  const report = await getDatabaseHealthCenterReport(mockExec, createDevSession());
  assert.equal(report.hasScanned, true);
  assert.ok(report.poolSnapshot);
});
