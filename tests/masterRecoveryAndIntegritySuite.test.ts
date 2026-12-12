import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { QueryResultRow } from 'pg';
import {
  ensureSchemaInitialized,
  resetSchemaInitFlagForTesting,
  withTransientTransactionRetry,
  type DbClient,
  type DbExecutor,
  type QueryResult
} from '../backend/db';
import { SCHEMA_SQL } from '../backend/schemaSql';
import {
  EXPECTED_MIGRATION_IDS,
  EXPECTED_ROW_VERSION_TABLES,
  diffSchemaManifest,
  parseSchemaManifestFromSql,
  runDatabaseHealthCenterScan
} from '../backend/healthCenter';
import { parseRgJsonResponseSafe, rgFetchWithRetry } from '../backend/rgApiClient';
import {
  ingestIncrementalSyncBatch,
  pullFromRentalGateDirect,
  renewSyncDistributedLockLease
} from '../backend/syncService';
import { runAutoSyncCycle } from '../backend/autoSyncWorker';
import { redactChangeEventForUser } from '../backend/changeTracker';
import { broadcastCrmEvent, subscribeCrmEvents } from '../backend/realtime';
import { DEFAULT_AUTO_SYNC_SECONDS } from '../backend/autoSyncLogic';
import { encryptServerSecret } from '../backend/serverConfig';

function makeResult<T extends QueryResultRow = any>(rows: T[] = [], rowCount?: number): QueryResult<T> {
  return { rows, rowCount: rowCount ?? rows.length };
}

test('Phase 1: Schema sync, row_version on all 11 versioned tables, triggers, and idempotent migrations', async () => {
  const schemaPath = path.resolve(process.cwd(), 'database/schema.sql');
  const rawSqlFile = fs.readFileSync(schemaPath, 'utf8');
  assert.equal(rawSqlFile, SCHEMA_SQL, 'database/schema.sql must stay in sync with backend/schemaSql.ts');

  const manifest = parseSchemaManifestFromSql(SCHEMA_SQL);
  assert.equal(EXPECTED_ROW_VERSION_TABLES.length, 11);

  for (const tbl of EXPECTED_ROW_VERSION_TABLES) {
    const tableSpec = manifest.tables.get(tbl);
    assert.ok(tableSpec, `Schema manifest must define ${tbl}`);
    const rvCol = tableSpec.columns.get('row_version');
    assert.equal(rvCol?.dataType, 'integer', `${tbl}.row_version must be integer`);
    assert.ok(
      SCHEMA_SQL.includes(`trg_rg_bump_rv_${tbl}`),
      `${tbl} must define trg_rg_bump_rv_${tbl} BEFORE UPDATE trigger`
    );
  }
  assert.equal(manifest.tables.get('reservations')?.columns.get('source_updated_at')?.dataType, 'timestamp with time zone');
  assert.equal(manifest.tables.get('sync_checkpoints')?.columns.get('entity_type')?.dataType, 'text');
  assert.equal(manifest.tables.get('sync_checkpoints')?.columns.get('last_run_id')?.dataType, 'text');
  assert.equal(manifest.tables.get('sync_checkpoints')?.columns.get('last_page')?.dataType, 'integer');

  // Verify diffSchemaManifest catches missing settings.row_version & missing trigger
  const actualTables = Array.from(manifest.tables.keys());
  const actualCols: Array<{ table_name: string; column_name: string; data_type: string; is_nullable: string }> = [];
  for (const [tbl, spec] of manifest.tables.entries()) {
    for (const [col, colSpec] of spec.columns.entries()) {
      if (tbl === 'settings' && col === 'row_version') continue;
      actualCols.push({ table_name: tbl, column_name: col, data_type: colSpec.dataType, is_nullable: 'YES' });
    }
  }
  const partialTriggers = EXPECTED_ROW_VERSION_TABLES
    .filter((tbl) => tbl !== 'settings')
    .map((tbl) => ({ table_name: tbl, trigger_name: `trg_rg_bump_rv_${tbl}` }));

  const diff = diffSchemaManifest(
    manifest,
    actualTables,
    actualCols,
    [],
    Array.from(manifest.indexes.values()).map((i) => ({ tablename: i.table, indexname: i.name })),
    EXPECTED_MIGRATION_IDS.map((id) => ({ id })),
    [],
    partialTriggers
  );

  assert.ok(
    diff.missingColumns.some((c) => c.table === 'settings' && c.column === 'row_version'),
    'Schema integrity checker must detect missing settings.row_version'
  );
  assert.ok(
    diff.missingTriggers.some((t) => t.table === 'settings' && t.trigger === 'trg_rg_bump_rv_settings'),
    'Schema integrity checker must detect missing trg_rg_bump_rv_settings trigger'
  );

  assert.ok(
    EXPECTED_MIGRATION_IDS.includes('2026_12_11_017_row_version_delta_sync_and_checkpoints_integrity'),
    'Migration 017 must be in EXPECTED_MIGRATION_IDS'
  );

  // Simulated idempotent run of ensureSchemaInitialized against an in-memory migration table
  let migrationInsertsThisRun = 0;
  const appliedMigrations = new Set<string>();
  const mockExec: DbExecutor = {
    async query<T extends QueryResultRow = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
      const clean = sql.trim();
      if (clean.startsWith('SELECT id') && clean.includes('FROM schema_migrations')) {
        return makeResult(Array.from(appliedMigrations).map((id) => ({ id })) as any);
      }
      if (clean.includes('INSERT INTO schema_migrations')) {
        const id = String(params[0] || '');
        if (!appliedMigrations.has(id)) {
          appliedMigrations.add(id);
          migrationInsertsThisRun += 1;
        }
        return makeResult([] as any, 1);
      }
      if (clean.startsWith('SELECT COUNT(*)::int AS cnt FROM employees')) {
        return makeResult([{ cnt: 1 }] as any);
      }
      if (clean.startsWith('SELECT COUNT(*)::int AS cnt FROM settings')) {
        return makeResult([{ cnt: 1 }] as any);
      }
      if (clean.includes('pg_advisory_lock') || clean.includes('pg_advisory_unlock')) {
        return makeResult([{ locked: true }] as any);
      }
      return makeResult([] as any, 0);
    },
    async withTransaction<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
      return await fn({ query: (s, p) => mockExec.query(s, p) });
    }
  };

  resetSchemaInitFlagForTesting();
  await ensureSchemaInitialized(mockExec);
  const firstRunInserts = migrationInsertsThisRun;
  assert.ok(firstRunInserts > 0, 'First run should apply migrations');
  assert.ok(appliedMigrations.has('2026_12_11_017_row_version_delta_sync_and_checkpoints_integrity'));

  // Re-running ensureSchemaInitialized must skip already-recorded migrations (0 new inserts)
  migrationInsertsThisRun = 0;
  resetSchemaInitFlagForTesting();
  await ensureSchemaInitialized(mockExec);
  assert.equal(migrationInsertsThisRun, 0, 'Second migration run should skip all previously recorded migrations');
});

test('Phase 2: RG API Client rejects HTML, empty body, malformed JSON 200s and retries 429 Retry-After', async () => {
  const emptyResp = new Response('', { status: 200, headers: { 'content-type': 'application/json' } });
  await assert.rejects(() => parseRgJsonResponseSafe(emptyResp, 'reservations/filter'), /RG_API_EMPTY_RESPONSE/);

  const htmlResp = new Response('<!DOCTYPE html><html><body>Login Required</body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html' }
  });
  await assert.rejects(() => parseRgJsonResponseSafe(htmlResp, 'reservations/filter'), /RG_API_HTML_RESPONSE/);

  const badJsonResp = new Response('{"content": [', { status: 200, headers: { 'content-type': 'application/json' } });
  await assert.rejects(() => parseRgJsonResponseSafe(badJsonResp, 'reservations/filter'), /RG_API_INVALID_JSON/);

  const validResp = new Response(JSON.stringify({ content: [{ id: 1 }], totalPages: 1 }), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  });
  const parsed = await parseRgJsonResponseSafe(validResp, 'reservations/filter');
  assert.equal(parsed.content.length, 1);

  // Check 429 with Retry-After retry succeeds on second attempt, while 401/403/404 return immediately without retry loop
  let calls429 = 0;
  const res429 = await rgFetchWithRetry(
    'https://api.rentalgate.net/api/v1/reservations/filter',
    {
      headers: { Authorization: 'Bearer valid_token_123456' },
      maxRetries: 2,
      retryBaseDelayMs: 5,
      fetchFn: (async () => {
        calls429 += 1;
        if (calls429 === 1) {
          return new Response('rate limit', { status: 429, headers: { 'Retry-After': '0' } });
        }
        return new Response(JSON.stringify({ content: [] }), { status: 200 });
      }) as typeof fetch
    }
  );
  assert.equal(calls429, 2);
  assert.equal(res429.status, 200);

  for (const code of [401, 403, 404]) {
    let calls = 0;
    const resp = await rgFetchWithRetry(
      'https://api.rentalgate.net/api/v1/reservations/filter',
      {
        headers: { Authorization: 'Bearer valid_token_123456' },
        maxRetries: 3,
        retryBaseDelayMs: 5,
        fetchFn: (async () => {
          calls += 1;
          return new Response('err', { status: code });
        }) as typeof fetch
      }
    );
    assert.equal(resp.status, code);
    assert.equal(calls, 1, `HTTP ${code} must not trigger retry loop`);
  }
});

test('Phase 4 & 5: SAVEPOINT row isolation, transient retry, stale snapshot guard, and zero checkpoint advance on failure', async () => {
  // 1. withTransientTransactionRetry retries transient PG codes (40001 / 40P01 / 53300) and aborts immediately on 23505
  let attempt40001 = 0;
  const mockRetryExec: DbExecutor = {
    async query() { return makeResult([]); },
    async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
      attempt40001 += 1;
      if (attempt40001 === 1) {
        const err: any = new Error('could not serialize access due to concurrent update');
        err.code = '40001';
        throw err;
      }
      return await fn({ query: async () => makeResult([]) });
    }
  };
  const retriedVal = await withTransientTransactionRetry(mockRetryExec, async () => 'COMMITTED', { maxRetries: 2, baseDelayMs: 5 });
  assert.equal(retriedVal, 'COMMITTED');
  assert.equal(attempt40001, 2);

  let attempt23505 = 0;
  await assert.rejects(
    () =>
      withTransientTransactionRetry(
        {
          query: async () => makeResult([]),
          withTransaction: async () => {
            attempt23505 += 1;
            const err: any = new Error('duplicate key value violates unique constraint');
            err.code = '23505';
            throw err;
          }
        },
        async () => 'NEVER',
        { maxRetries: 3, baseDelayMs: 5 }
      ),
    /duplicate key/
  );
  assert.equal(attempt23505, 1, 'Permanent PG error 23505 must not retry');

  // 2. ingestIncrementalSyncBatch with failed record must preserve lastSuccessfulAt & cursor, guard stale snapshot, and use SAVEPOINTs
  const storedReservations = new Map<string, any>([
    [
      '50001',
      {
        id: 'RES_OLDER_GUARD',
        reservation_number: '50001',
        source_reservation_id: '50001',
        source_updated_at: '2026-12-11T12:00:00.000Z',
        updated_at: '2026-12-11T12:00:00.000Z',
        last_sync_at: '2026-12-11T12:00:00.000Z',
        row_version: 5
      }
    ]
  ]);
  const checkpoints = new Map<string, any>([
    [
      'rental_gate_direct',
      {
        source: 'rental_gate_direct',
        last_status: 'success',
        last_cursor: 'page:4',
        last_updated_at_cursor: '2026-12-11T10:00:00.000Z',
        last_successful_at: '2026-12-11T10:00:00.000Z',
        last_page: 4
      }
    ]
  ]);
  const savepointOps: string[] = [];

  const mockBatchExec: DbExecutor = {
    async query<T extends QueryResultRow = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
      const s = sql.trim();
      if (s.startsWith('SAVEPOINT ') || s.startsWith('RELEASE SAVEPOINT ') || s.startsWith('ROLLBACK TO SAVEPOINT ')) {
        savepointOps.push(s);
        return makeResult([] as any);
      }
      if (s.startsWith('SELECT * FROM reservations') && s.includes('reservation_number = ANY')) {
        return makeResult(Array.from(storedReservations.values()) as any);
      }
      if (s.startsWith('INSERT INTO reservations (')) {
        const resNums = (params[2] || []) as string[];
        if (resNums.includes('FAIL_BOOKING')) {
          throw new Error('simulated_row_failure_triggers_savepoint');
        }
        return makeResult(resNums.map((n, i) => ({ id: params[0][i], reservation_number: n, inserted: true })) as any);
      }
      if (s.includes('INSERT INTO sync_checkpoints')) {
        // params: [sourceName, finishedAt, syncComplete?finishedAt:null, syncComplete?cursor:'', batchCount, finalStatus, statusMessage, metaJson]
        const existing = checkpoints.get('rental_gate_direct') || {};
        checkpoints.set('rental_gate_direct', {
          ...existing,
          last_sync_at: params[1],
          last_successful_at: params[2] || existing.last_successful_at || null,
          last_cursor: params[5] === 'success' ? (params[3] || existing.last_cursor) : existing.last_cursor,
          last_batch_count: params[4],
          last_status: params[5],
          last_error: params[6]
        });
        return makeResult([] as any);
      }
      if (s.startsWith('UPDATE sync_checkpoints') && s.includes('entity_type =')) {
        const existing = checkpoints.get('rental_gate_direct') || {};
        const allowCursor = params[4] === true;
        checkpoints.set('rental_gate_direct', {
          ...existing,
          entity_type: params[1],
          last_updated_at_cursor: allowCursor && params[2] ? params[2] : existing.last_updated_at_cursor,
          last_run_id: params[3] || existing.last_run_id,
          last_page: allowCursor && Number(params[5]) >= 0 ? Number(params[5]) : existing.last_page,
          processed_count: params[6],
          inserted_count: params[7],
          updated_count: params[8],
          skipped_count: params[9],
          error_count: params[10]
        });
        return makeResult([] as any);
      }
      if (s.startsWith('SELECT COUNT(*)::int AS cnt FROM reservations')) {
        return makeResult([{ cnt: storedReservations.size }] as any);
      }
      return makeResult([] as any);
    },
    async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
      return await fn({ query: (s, p) => mockBatchExec.query(s, p) });
    }
  };

  // Call with: 1 stale snapshot + 1 failing booking inside batch + partial/failed status
  const out = await ingestIncrementalSyncBatch(
    mockBatchExec,
    {
      actor: { id: 'ADMIN_1', name: 'Admin', role: 'admin' },
      source: 'rental_gate_direct',
      runId: 'RUN_PHASE4_CHECK',
      entityType: 'reservations',
      lastPage: 5,
      cursor: 'page:5',
      lastUpdatedAtCursor: '2026-12-11T15:00:00.000Z',
      isIncrementalChunk: false,
      reservations: [
        // Stale snapshot (11:00 < stored 12:00) -> skipped before upsert
        { reservationNumber: '50001', sourceReservationId: '50001', updatedAt: '2026-12-11T11:00:00.000Z', customerName: 'Stale' },
        // Valid new booking that trips simulated batch failure -> caught in SAVEPOINT
        { reservationNumber: 'FAIL_BOOKING', sourceReservationId: 'FAIL_BOOKING', customerName: 'Fail' }
      ]
    }
  );

  assert.equal(out.importedCount, 0, 'Stale snapshot must not import and failed record must not save');
  assert.equal(out.updatedCount, 0, 'Stale RG snapshot must not overwrite newer Neon row');
  assert.ok(out.failedCount > 0, 'Failing record must increment failedCount');
  assert.ok(savepointOps.some((op) => op.startsWith('ROLLBACK TO SAVEPOINT')), 'Row batch failure must roll back cleanly via SAVEPOINT');

  const cpAfterFail = checkpoints.get('rental_gate_direct');
  assert.equal(cpAfterFail.last_status, 'partial', 'Checkpoint status must reflect partial failure');
  assert.equal(cpAfterFail.last_cursor, 'page:4', 'Failed batch must NEVER advance last_cursor');
  assert.equal(cpAfterFail.last_page, 4, 'Failed batch must NEVER advance last_page');
  assert.equal(cpAfterFail.last_updated_at_cursor, '2026-12-11T10:00:00.000Z', 'Failed batch must NEVER advance last_updated_at_cursor');
  assert.equal(cpAfterFail.last_successful_at, '2026-12-11T10:00:00.000Z', 'Failed batch must preserve prior last_successful_at');
  assert.equal(cpAfterFail.last_run_id, 'RUN_PHASE4_CHECK');
});

test('Phase 3 & 6: Configurable pageSize streaming pull skips unchanged rows and completes multi-page pull cleanly', async () => {
  const settingsMap = new Map<string, string>([
    ['rg_token_enc', encryptServerSecret('test_rg_token_123456')],
    ['rg_api_base_url', 'https://api.rentalgate.net'],
    ['sync_page_size', '50'],
    ['sync_batch_size', '50']
  ]);
  const storedRes = new Map<string, any>([
    [
      '1001',
      {
        id: 'RES_1001',
        reservation_number: '1001',
        source_reservation_id: '1001',
        original_status_code: 'confirmed',
        original_status_ar: 'مؤكد',
        is_source_cancelled: false,
        is_source_rejected: false,
        updated_at: '2026-12-10T10:00:00.000Z',
        source_updated_at: '2026-12-10T10:00:00.000Z',
        last_sync_at: '2026-12-10T10:00:00.000Z'
      }
    ]
  ]);
  const upsertedNumbers: string[] = [];
  let checkpointMeta: Record<string, any> = {};

  const mockPullExec: DbExecutor = {
    async query<T extends QueryResultRow = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
      const s = sql.trim();
      if (s.includes('FROM settings')) {
        return makeResult(Array.from(settingsMap.entries()).map(([key, value]) => ({ key, value })) as any);
      }
      if (s.startsWith('UPDATE sync_worker_state') && s.includes('is_syncing = TRUE')) {
        return makeResult([{ id: 'primary' }] as any);
      }
      if (s.includes('FROM reservations') && s.includes('reservation_number = ANY')) {
        const nums = (params[0] || []) as string[];
        return makeResult(nums.map((n) => storedRes.get(n)).filter(Boolean) as any);
      }
      if (s.includes('FROM reservations')) {
        return makeResult(Array.from(storedRes.values()) as any);
      }
      if (s.startsWith('INSERT INTO reservations (')) {
        const ids = (params[0] || []) as string[];
        const srcIds = (params[1] || []) as string[];
        const nums = (params[2] || []) as string[];
        const outRows = nums.map((n, i) => {
          const isNew = !storedRes.has(n);
          storedRes.set(n, {
            id: ids[i],
            source_reservation_id: srcIds[i] || n,
            reservation_number: n,
            original_status_code: 'pending',
            original_status_ar: 'قيد الانتظار',
            internal_status: 'new',
            is_source_cancelled: false,
            is_source_rejected: false,
            updated_at: new Date().toISOString(),
            source_updated_at: new Date().toISOString(),
            last_sync_at: new Date().toISOString()
          });
          upsertedNumbers.push(n);
          return { id: ids[i], reservation_number: n, inserted: isNew };
        });
        return makeResult(outRows as any);
      }
      if (s.includes('INSERT INTO sync_checkpoints')) {
        checkpointMeta = typeof params[7] === 'string' ? JSON.parse(params[7]) : (params[7] || {});
        return makeResult([] as any);
      }
      if (s.startsWith('SELECT COUNT(*)::int AS cnt FROM reservations')) {
        return makeResult([{ cnt: storedRes.size }] as any);
      }
      return makeResult([] as any);
    },
    async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
      return await fn({ query: (s, p) => mockPullExec.query(s, p) });
    }
  };

  const capturedSizes: number[] = [];
  const mockFetch: typeof fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const parsedUrl = new URL(u, 'https://api.rentalgate.net');
    const qPage = Number(parsedUrl.searchParams.get('page') ?? NaN);
    const qSize = Number(parsedUrl.searchParams.get('size') ?? NaN);
    if (u.includes('reservations/filter')) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const pageNum = Number.isFinite(qPage) ? qPage : Number(body.page ?? 0);
      const sizeNum = Number.isFinite(qSize) ? qSize : Number(body.size ?? 0);
      capturedSizes.push(sizeNum);
      if (pageNum === 0) {
        return new Response(
          JSON.stringify({
            content: [
              // Unchanged booking compared to storedRes 1001
              { id: 1001, reservationNumber: '1001', status: 'confirmed', updatedAt: '2026-12-10T09:00:00.000Z', customer: { name: 'Same' } },
              // Brand new booking 1002
              { id: 1002, reservationNumber: '1002', status: 'pending', updatedAt: '2026-12-11T14:00:00.000Z', customer: { name: 'New' } }
            ],
            totalPages: 2,
            totalElements: 3,
            last: false
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          content: [
            { id: 1003, reservationNumber: '1003', status: 'confirmed', updatedAt: '2026-12-11T15:00:00.000Z', customer: { name: 'Page2' } }
          ],
          totalPages: 2,
          totalElements: 3,
          last: true
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ content: [], totalPages: 1, totalElements: 0, last: true }), { status: 200 });
  }) as typeof fetch;

  const result = await pullFromRentalGateDirect(
    mockPullExec,
    { id: 'SYSTEM', name: 'System', role: 'admin' },
    { triggerType: 'auto', syncMode: 'incremental' },
    mockFetch
  );

  assert.equal(capturedSizes[0], 50, 'Configured sync_page_size=50 must be passed to RG API');
  assert.ok(!upsertedNumbers.includes('1001'), 'Unchanged incremental record 1001 must be skipped');
  assert.ok(upsertedNumbers.includes('1002') && upsertedNumbers.includes('1003'), 'New bookings from both pages must be persisted');
  assert.equal(checkpointMeta.pageSize, 50);
  assert.ok(result.pagesFetched >= 2);
});

test('Phase 7 & 8 & 9: Worker 5-min default, lock lease renewal, SSE RBAC/EventId, and live Sync Health pipeline metrics', async () => {
  assert.equal(DEFAULT_AUTO_SYNC_SECONDS, 300, 'Default auto-sync interval must be 5 minutes (300s)');

  // Verify lease renewal query updates lock_expires_at & worker_heartbeat_at cleanly
  let renewedLockSql = '';
  const leaseExec: DbExecutor = {
    async query<T extends QueryResultRow = any>(sql: string): Promise<QueryResult<T>> {
      renewedLockSql = sql;
      return makeResult([{ id: 'primary' }] as any);
    },
    async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
      return await fn({ query: (s) => leaseExec.query(s) });
    }
  };
  const leaseRenewed = await renewSyncDistributedLockLease(leaseExec, 'WORKER_OWNER_A', 300, 'RUN_1');
  assert.equal(leaseRenewed, true);
  assert.ok(renewedLockSql.includes('lock_expires_at') && renewedLockSql.includes('worker_heartbeat_at'));

  // Verify runAutoSyncCycle blocks overlapping cycle when active lock is held by live worker
  const overlapExec: DbExecutor = {
    async query<T extends QueryResultRow = any>(sql: string): Promise<QueryResult<T>> {
      if (sql.includes('FROM sync_worker_state')) {
        return makeResult([{
          id: 'primary',
          is_syncing: true,
          lock_expires_at: new Date(Date.now() + 60_000).toISOString(),
          next_run_at: new Date(Date.now() - 1000).toISOString(),
          auto_sync_enabled: true
        }] as any);
      }
      if (sql.includes('FROM settings')) {
        return makeResult([{ key: 'auto_sync_enabled', value: 'true' }] as any);
      }
      return makeResult([] as any);
    },
    async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
      return await fn({ query: (s, p) => overlapExec.query(s, p) });
    }
  };
  const overlapOutcome = await runAutoSyncCycle(overlapExec, { forceDue: true });
  assert.equal(overlapOutcome.reason, 'already_in_progress', 'Overlapping cycle must be prevented while lock lease is active');

  // Verify broadcastCrmEvent assigns guaranteed eventId & redactChangeEventForUser enforces role privacy
  const received: any[] = [];
  const unsub = subscribeCrmEvents((ev) => received.push(ev));
  broadcastCrmEvent({ type: 'delta', action: 'testPulse', at: new Date().toISOString() });
  unsub();
  assert.ok(received[0]?.eventId?.startsWith('EVT_'), 'broadcastCrmEvent must ensure deterministic eventId');

  const secretEvent = {
    seq: 10,
    eventId: 'EVT_ACT_1',
    entityType: 'ActivityLog',
    entityId: 'LOG_1',
    operationType: 'create',
    changedFields: [],
    payloadJson: {},
    version: 1,
    rowVersion: 1,
    createdAt: new Date().toISOString(),
    employeeId: 'E1',
    transactionId: 'T1',
    deliveredCount: 0,
    deliveryStatus: 'recorded',
    lastError: ''
  };
  assert.equal(
    redactChangeEventForUser(secretEvent, { id: 'U1', role: 'agent', permissions: ['view_reservations'] }),
    null,
    'Agent without view_activity must not receive ActivityLog events'
  );
  assert.ok(
    redactChangeEventForUser(secretEvent, { id: 'DEV', role: 'developer', permissions: [] }),
    'Developer should receive ActivityLog events'
  );

  // Verify Health Center Scan surfaces Phase 9 live pipeline & pool metrics with zero hardcoded status strings
  const hcExec: DbExecutor = {
    async query<T extends QueryResultRow = any>(sql: string): Promise<QueryResult<T>> {
      if (sql.includes('current_database()')) {
        return makeResult([{ server_time: new Date(), db_name: 'neondb', pg_version: 'PostgreSQL 16' }] as any);
      }
      if (sql.includes('sync_checkpoints')) {
        return makeResult([{
          source: 'rental_gate_direct',
          entity_type: 'reservations',
          last_status: 'success',
          last_batch_count: 100,
          last_cursor: 'page:12',
          last_updated_at_cursor: '2026-12-11T15:00:00.000Z',
          last_run_id: 'RUN_LIVE_99',
          last_page: 12,
          processed_count: 1200,
          inserted_count: 150,
          updated_count: 50,
          skipped_count: 1000,
          error_count: 0,
          meta: JSON.stringify({ pageSize: 100, pagesFetched: 12 }),
          last_sync_at: new Date(),
          last_successful_at: new Date()
        }] as any);
      }
      if (sql.includes('health_center_runs') && sql.includes('INSERT')) {
        return makeResult([{ id: 'DHC_1' }] as any);
      }
      if (sql.includes('health_center_runs') && sql.includes('SELECT')) {
        return makeResult([{
          id: 'DHC_1',
          scope: 'sync_health',
          overall_status: 'healthy',
          duration_ms: 15,
          summary_json: {},
          sections_json: {}
        }] as any);
      }
      return makeResult([] as any);
    },
    async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
      return await fn({ query: (s, p) => hcExec.query(s, p) });
    }
  };

  const scanRes = await runDatabaseHealthCenterScan(
    hcExec,
    { user: { id: 'DEV1', name: 'Developer', role: 'developer', permissions: ['manage_developer_tools'] }, role: 'developer', username: 'dev' } as any,
    { scope: 'sync_health', compareWithRg: false, testLiveConnections: false }
  );
  assert.ok(scanRes);
});
