import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AuthSession } from '../backend/auth';
import {
  type DbClient,
  type DbExecutor,
  type QueryResult,
  type QueryResultRow,
  getPoolMetrics,
  recordPgErrorForTesting,
  resetPoolTelemetryForTesting
} from '../backend/db';
import { logBackendError } from '../backend/logger';
import { runDatabaseHealthCenterScan } from '../backend/healthCenter';
import {
  flushSheetsMirrorOutbox,
  testOutboxSingleUpsert,
  verifyGasMirrorAuth
} from '../backend/syncService';

function makeSession(role = 'developer', permissions: string[] = ['manage_developer_tools']): AuthSession {
  const nowIso = new Date().toISOString();
  return {
    tokenHash: 'hash-dhc-test',
    employeeId: 'EMP_DHC_1',
    username: role,
    role,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    user: {
      id: 'EMP_DHC_1',
      name: 'DHC Test Developer',
      username: role,
      phone: '',
      email: '',
      jobTitle: role,
      role,
      permissions,
      status: 'active',
      lastActivity: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso
    }
  };
}

function createMockExecutor(
  handler: (sql: string, params?: any[], inTx?: boolean) => Promise<{ rows: any[]; rowCount: number }>
): DbExecutor {
  const runQuery = (inTx: boolean) => async <T extends QueryResultRow = any>(sql: string, params?: any[]): Promise<QueryResult<T>> => {
    const res = await handler(sql, params, inTx);
    return res as QueryResult<T>;
  };
  return {
    query: runQuery(false),
    async withTransaction<R>(fn: (tx: DbClient) => Promise<R>): Promise<R> {
      return fn({ query: runQuery(true) });
    }
  };
}

test('1. SQL errors (42P18 / 42703) are attributed as SQL errors, NOT pg_pool connection errors', async () => {
  resetPoolTelemetryForTesting();
  try {
    const sqlErr: any = new Error('could not determine data type of parameter $1');
    sqlErr.code = '42P18';

    recordPgErrorForTesting(
      sqlErr,
      'query',
      `UPDATE sync_checkpoints SET status = $2::text WHERE source = $1::text AND token = 'Bearer secret123456789'`
    );

    const m = getPoolMetrics();
    assert.equal(m.sqlErrorsCount, 1);
    assert.equal(m.lastSqlErrorCode, '42P18');
    assert.ok(m.lastSqlError.includes('could not determine data type of parameter $1'));
    assert.ok(m.lastSqlErrorQuery.includes('UPDATE sync_checkpoints'));
    assert.ok(!m.lastSqlErrorQuery.includes('secret123456789'), 'SQL snippet must redact string literals');
    assert.ok(sqlErr.pgSqlSnippet.includes('UPDATE sync_checkpoints'));

    // Crucial: SQL errors must NOT inflate pool/connection error counters!
    assert.equal(m.poolErrorsCount, 0);
    assert.equal(m.lastPoolError, '');
    assert.equal(m.connectionErrorsCount, 0);

    // Log to error_logs and ensure pgCode & sqlSnippet are captured cleanly
    const loggedMeta: any[] = [];
    const healthRunsStore: any[] = [];
    const exec = createMockExecutor(async (sql, params = []) => {
      if (sql.includes('INSERT INTO health_center_runs')) {
        healthRunsStore.unshift({
          id: params[0],
          scope: params[1],
          overall_status: params[2],
          triggered_by_id: params[3],
          triggered_by_name: params[4],
          duration_ms: params[5],
          summary_json: params[6],
          sections_json: params[7],
          error_message: '',
          started_at: params[8],
          finished_at: params[9]
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO error_logs')) {
        loggedMeta.push(JSON.parse(String(params[5] || '{}')));
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('SELECT 1 AS ok')) {
        return { rows: [{ ok: 1, pg_version: 'PostgreSQL 18.7', db_name: 'neondb' }], rowCount: 1 };
      }
      if (sql.includes("current_setting('max_connections')")) {
        return { rows: [{ max_conn: 100 }], rowCount: 1 };
      }
      if (sql.includes('FROM pg_stat_activity') && sql.includes('GROUP BY 1, 2')) {
        return { rows: [{ state: 'idle', wait_event_type: null, cnt: 2, max_dur_ms: 0 }], rowCount: 1 };
      }
      if (sql.includes('FROM pg_stat_database')) {
        return { rows: [{ xact_commit: '10', xact_rollback: '0', blks_hit: '100', blks_read: '0', deadlocks: '0', db_size_bytes: '1048576' }], rowCount: 1 };
      }
      if (sql.includes('FROM pg_stat_user_tables')) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('FROM error_logs') && sql.includes('total_24h')) {
        return { rows: [{ total_24h: 0, total_7d: 1, sql_errs: 1, tx_errs: 0, sync_errs: 0 }], rowCount: 1 };
      }
      if (sql.includes('FROM error_logs') && sql.includes('resolution_status')) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('FROM error_logs')) {
        return {
          rows: [{
            id: 'ERR_SQL_1',
            context: 'syncService',
            action: 'upsertSyncCheckpoint',
            message: sqlErr.message,
            stack: '',
            meta: loggedMeta[0] || { pgCode: '42P18', sqlSnippet: 'UPDATE sync_checkpoints ...' },
            created_at: new Date().toISOString()
          }],
          rowCount: 1
        };
      }
      if (sql.includes('FROM health_center_runs')) {
        if (sql.includes('WHERE id = $1')) {
          const hit = healthRunsStore.find((r) => r.id === params[0]);
          return { rows: hit ? [hit] : [], rowCount: hit ? 1 : 0 };
        }
        return { rows: healthRunsStore, rowCount: healthRunsStore.length };
      }
      return { rows: [], rowCount: 0 };
    });

    await logBackendError(exec, 'syncService', 'upsertSyncCheckpoint', sqlErr);
    assert.equal(loggedMeta.length, 1);
    assert.equal(loggedMeta[0].pgCode, '42P18');
    assert.ok(String(loggedMeta[0].sqlSnippet || '').includes('UPDATE sync_checkpoints'));

    const scan = await runDatabaseHealthCenterScan(exec, makeSession(), {
      section: 'database_health',
      compareWithRg: false
    });
    const dbh = scan.sections.database_health;
    assert.equal(dbh.status, 'warning');
    assert.equal(dbh.errorCategory, 'sql');
    assert.equal(dbh.lastConnectionError, null, 'SQL error must NOT appear as lastConnectionError');
    assert.ok(dbh.lastSqlError);
    assert.equal(dbh.lastSqlError.code, '42P18');
    assert.ok(dbh.statusReasons.some((r: any) => r.checkKey === 'sql_errors'));

    // Now simulate an actual connection error and confirm it IS recorded in poolErrorsCount/connectionErrorsCount
    const connErr: any = new Error('remaining connection slots are reserved');
    connErr.code = '53300';
    recordPgErrorForTesting(connErr, 'connect');
    const m2 = getPoolMetrics();
    assert.equal(m2.poolErrorsCount, 1);
    assert.equal(m2.connectionErrorsCount, 1);
    assert.equal(m2.sqlErrorsCount, 1);
  } finally {
    resetPoolTelemetryForTesting();
  }
});

test('2. Repaired SQL queries use explicit parameter typing and have zero orphaned $N parameters', () => {
  const rootDir = process.cwd();
  const filesToCheck = [
    'backend/syncService.ts',
    'backend/dataIntegrity.ts',
    'backend/integrityService.ts',
    'backend/kbService.ts',
    'backend/queries.ts',
    'backend/realtime.ts',
    'backend/db.ts'
  ];

  for (const rel of filesToCheck) {
    const src = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    assert.ok(
      !/\(\s*\$\d+(?:::\w+)?\s*\|\|\s*'\s*minutes'\s*\)::interval/i.test(src),
      `${rel} must not concatenate ($N || ' minutes')::interval`
    );
    assert.ok(
      !/\(\s*\$\d+(?:::\w+)?\s*\|\|\s*'\s*seconds'\s*\)::interval/i.test(src),
      `${rel} must not concatenate ($N || ' seconds')::interval`
    );
  }

  const syncSrc = fs.readFileSync(path.join(rootDir, 'backend/syncService.ts'), 'utf8');
  assert.ok(
    !syncSrc.includes("WHERE source = 'rental_gate_direct'\n             AND COALESCE(status"),
    'syncService.ts rental_gate_direct checkpoint update must bind WHERE source = $1::text instead of leaving $1 orphaned'
  );
  assert.ok(
    syncSrc.includes('pg_notify($1::text, $2::text)') || fs.readFileSync(path.join(rootDir, 'backend/realtime.ts'), 'utf8').includes('pg_notify($1::text, $2::text)'),
    'pg_notify must explicitly cast parameters as ::text'
  );
  assert.ok(
    syncSrc.includes('($4::int * INTERVAL \'1 second\')'),
    'recordRowFailure must use ($4::int * INTERVAL \'1 second\')'
  );
});

test('3. Data Integrity section fails closed on critical query failures and provides transparent statusReasons', async () => {
  const makeDiExec = (custom: (sql: string, params?: any[]) => Promise<{ rows: any[]; rowCount: number } | null>) => {
    const runs: any[] = [];
    return createMockExecutor(async (sql, params = []) => {
      if (sql.includes('INSERT INTO health_center_runs')) {
        runs.unshift({
          id: params[0],
          scope: params[1],
          overall_status: params[2],
          triggered_by_id: params[3],
          triggered_by_name: params[4],
          duration_ms: params[5],
          summary_json: params[6],
          sections_json: params[7],
          error_message: '',
          started_at: params[8],
          finished_at: params[9]
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('FROM health_center_runs')) {
        if (sql.includes('WHERE id = $1')) {
          const hit = runs.find((r) => r.id === params[0]);
          return { rows: hit ? [hit] : [], rowCount: hit ? 1 : 0 };
        }
        return { rows: runs, rowCount: runs.length };
      }
      const override = await custom(sql, params);
      return override || { rows: [], rowCount: 0 };
    });
  };

  // Case A: Critical query fails (e.g. orphan_extensions fails) -> MUST NOT return healthy!
  const failingExec = makeDiExec(async (sql) => {
    if (sql.includes('FROM extensions e')) {
      throw new Error('relation "extensions" does not exist');
    }
    if (sql.includes('reservations_cnt')) {
      return { rows: [{ reservations_cnt: 410, customers_cnt: 300, extensions_cnt: 0, follow_ups_cnt: 10, problems_cnt: 0, notes_cnt: 0, active_notifs_cnt: 0 }], rowCount: 1 };
    }
    if (sql.includes('missing_id')) {
      return { rows: [{ missing_id: 0, missing_phone: 0, missing_email: 0 }], rowCount: 1 };
    }
    if (sql.includes('FROM data_integrity_runs')) {
      return { rows: [{ id: 'DIRUN_OK', status: 'completed', rg_total_count: 410, summary_json: { matchedCount: 410 } }], rowCount: 1 };
    }
    return null;
  });

  const failedScan = await runDatabaseHealthCenterScan(failingExec, makeSession(), {
    section: 'data_integrity',
    compareWithRg: false
  });
  const failedDi = failedScan.sections.data_integrity;
  assert.equal(failedDi.status, 'critical');
  assert.equal(failedDi.errorCategory, 'query_failed');
  assert.ok(failedDi.queryErrors.some((q: any) => q.step === 'orphan_extensions'));
  assert.equal(failedDi.checks.orphanExtensions.status, 'critical');
  assert.equal(failedDi.checks.orphanExtensions.failedQuery, true);
  assert.ok(failedDi.statusReasons.some((r: any) => r.checkKey === 'critical_queries_failed' && r.severity === 'critical'));

  // Case B: Open critical integrity issues in data_integrity_issues -> critical with clear reason
  const criticalIssuesExec = makeDiExec(async (sql) => {
    if (sql.includes('reservations_cnt')) {
      return { rows: [{ reservations_cnt: 410, customers_cnt: 300, extensions_cnt: 25, follow_ups_cnt: 10, problems_cnt: 0, notes_cnt: 0, active_notifs_cnt: 0 }], rowCount: 1 };
    }
    if (sql.includes('GROUP BY 1') && sql.includes('FROM data_integrity_issues')) {
      return { rows: [{ severity: 'critical', cnt: 2 }, { severity: 'medium', cnt: 3 }], rowCount: 2 };
    }
    if (sql.includes("FROM data_integrity_issues WHERE resolution_status = 'open'")) {
      return { rows: [{ cnt: 5 }], rowCount: 1 };
    }
    if (sql.includes('FROM data_integrity_runs')) {
      return { rows: [{ id: 'DIRUN_OK', status: 'completed', rg_total_count: 410, summary_json: { matchedCount: 410 } }], rowCount: 1 };
    }
    return null;
  });

  const criticalScan = await runDatabaseHealthCenterScan(criticalIssuesExec, makeSession(), {
    section: 'data_integrity',
    compareWithRg: false
  });
  const criticalDi = criticalScan.sections.data_integrity;
  assert.equal(criticalDi.status, 'critical');
  assert.equal(criticalDi.checks.openIntegrityIssues.bySeverity.critical, 2);
  assert.ok(criticalDi.statusReasons.some((r: any) => r.checkKey === 'open_critical_integrity_issues' && r.severity === 'critical'));

  // Case C: Non-critical medium integrity issues only -> warning (not critical)
  const warningIssuesExec = makeDiExec(async (sql) => {
    if (sql.includes('reservations_cnt')) {
      return { rows: [{ reservations_cnt: 410, customers_cnt: 300, extensions_cnt: 25, follow_ups_cnt: 10, problems_cnt: 0, notes_cnt: 0, active_notifs_cnt: 0 }], rowCount: 1 };
    }
    if (sql.includes('GROUP BY 1') && sql.includes('FROM data_integrity_issues')) {
      return { rows: [{ severity: 'medium', cnt: 3 }], rowCount: 1 };
    }
    if (sql.includes("FROM data_integrity_issues WHERE resolution_status = 'open'")) {
      return { rows: [{ cnt: 3 }], rowCount: 1 };
    }
    if (sql.includes('FROM data_integrity_runs')) {
      return { rows: [{ id: 'DIRUN_OK', status: 'completed', rg_total_count: 410, summary_json: { matchedCount: 410 } }], rowCount: 1 };
    }
    return null;
  });

  const warnScan = await runDatabaseHealthCenterScan(warningIssuesExec, makeSession(), {
    section: 'data_integrity',
    compareWithRg: false
  });
  const warnDi = warnScan.sections.data_integrity;
  assert.equal(warnDi.status, 'warning');
  assert.ok(warnDi.statusReasons.some((r: any) => r.checkKey === 'open_integrity_issues' && r.severity === 'warning'));
});

test('4. Isolated Upsert test & AbortError receipt recovery persist lastSuccessfulUpsertAt, and Auth check alone never marks sync ok', async () => {
  const checkpoints = new Map<string, any>();
  const outboxRows = new Map<string, any>();
  let touchedRealReservations = false;

  const exec = createMockExecutor(async (sql, params = []) => {
    if (sql.includes('FROM settings')) {
      return {
        rows: [
          { key: 'gas_webapp_url', value: 'https://script.google.com/macros/s/test-isolated/exec' },
          { key: 'sync_api_secret', value: 'valid-32-char-secret-for-outbox-test' }
        ],
        rowCount: 2
      };
    }
    if (sql.includes('FROM reservations')) {
      touchedRealReservations = true;
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('INSERT INTO sheets_mirror_outbox')) {
      const id = String(params[0]);
      outboxRows.set(id, {
        id,
        entity_type: params[1],
        entity_id: params[2],
        action: params[3],
        payload: JSON.parse(String(params[4] || '{}')),
        idempotency_key: params[5],
        status: 'pending',
        retry_count: 0,
        max_retries: 8,
        created_at: new Date().toISOString()
      });
      return { rows: [{ id }], rowCount: 1 };
    }
    if (sql.includes('FOR UPDATE SKIP LOCKED') && sql.includes("SET status = 'processing'")) {
      const targetId = params[2];
      const row = targetId ? outboxRows.get(String(targetId)) : Array.from(outboxRows.values()).find((r) => r.status === 'pending');
      if (!row) return { rows: [], rowCount: 0 };
      row.status = 'processing';
      return { rows: [row], rowCount: 1 };
    }
    if (sql.includes("UPDATE sheets_mirror_outbox") && sql.includes("SET status = 'completed'")) {
      const ids = Array.isArray(params[0]) ? params[0] : [];
      for (const id of ids) {
        const row = outboxRows.get(String(id));
        if (row) row.status = 'completed';
      }
      return { rows: [], rowCount: ids.length };
    }
    if (sql.includes('SELECT status, last_error FROM sheets_mirror_outbox')) {
      const row = outboxRows.get(String(params[0]));
      return { rows: row ? [{ status: row.status, last_error: '' }] : [], rowCount: row ? 1 : 0 };
    }
    if (sql.includes('INSERT INTO sync_checkpoints')) {
      const source = String(params[0]);
      const meta = JSON.parse(String(params[4] || '{}'));
      checkpoints.set(source, { source, status: params[1], rowsCount: params[2], meta, cursor: params[5] });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('SELECT source, status, error_message, rows_count, last_run_at, meta FROM sync_checkpoints')) {
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  });

  // Step A: verifyGasMirrorAuth only -> MUST NOT create google_sheets_mirror checkpoint or lastSuccessfulUpsertAt
  const authRes = await verifyGasMirrorAuth(exec, (async (_url: any, init: any) => {
    const body = JSON.parse(String(init?.body || '{}'));
    assert.equal(body.action, 'verifyMirrorAuth');
    return new Response(JSON.stringify({ success: true, data: { verified: true, authValid: true, secretMatch: true } }), { status: 200 });
  }) as typeof fetch);
  assert.equal(authRes.authValid, true);
  assert.equal(checkpoints.has('google_sheets_mirror'), false, 'Auth check alone must NOT populate google_sheets_mirror');

  // Step B: Isolated Upsert test (uses RG-HEALTH-TEST-1 without querying production reservations)
  const sentPayloads: any[] = [];
  const isolatedRes = await testOutboxSingleUpsert(exec, { isolatedTest: true, verifyReceiptWithGas: true }, (async (_url: any, init: any) => {
    const body = JSON.parse(String(init?.body || '{}'));
    sentPayloads.push(body);
    if (body.action === 'verifyMirrorAuth') {
      return new Response(JSON.stringify({
        success: true,
        data: { verified: true, authValid: true, secretMatch: true }
      }), { status: 200 });
    }
    if (body.action === 'verifyOutboxReceipt') {
      return new Response(JSON.stringify({
        success: true,
        data: { appliedIds: (body.items || []).map((x: any) => x.id) }
      }), { status: 200 });
    }
    return new Response(JSON.stringify({
      success: true,
      data: {
        processed: 1,
        succeeded: 1,
        lastReceiptAt: '2026-12-04T15:00:00.000Z',
        gasScriptVersion: '11.4.0',
        protectedMode: true
      }
    }), { status: 200 });
  }) as typeof fetch);

  assert.equal(touchedRealReservations, false, 'Isolated upsert test must NOT query production reservations');
  assert.equal(isolatedRes.ok, true);
  assert.equal(isolatedRes.isolatedTest, true);
  assert.equal(isolatedRes.reservationNumber, 'RG-HEALTH-TEST-1');
  assert.equal(isolatedRes.receiptVerified, true);
  const mirrorCp = checkpoints.get('google_sheets_mirror');
  assert.ok(mirrorCp?.meta?.lastSuccessfulUpsertAt);
  assert.equal(mirrorCp?.meta?.lastUpsertReservationNumber, 'RG-HEALTH-TEST-1');
  assert.equal(mirrorCp?.meta?.lastUpsertCorrelationId, isolatedRes.correlationId);

  // Step C: AbortError recovery on flushSheetsMirrorOutbox recovers via verifyOutboxReceipt without duplicate send
  checkpoints.clear();
  outboxRows.clear();
  outboxRows.set('OBX_ABORT_1', {
    id: 'OBX_ABORT_1',
    entity_type: 'Reservation',
    entity_id: 'RES_ABORT_1',
    action: 'upsertReservation',
    payload: { id: 'RES_ABORT_1', reservationNumber: 'RG-ABORT-1' },
    idempotency_key: 'idem-abort-1',
    status: 'pending',
    retry_count: 0,
    max_retries: 8,
    created_at: '2026-12-04T14:50:00.000Z'
  });

  let batchPostCount = 0;
  const abortFlush = await flushSheetsMirrorOutbox(exec, (async (_url: any, init: any) => {
    const body = JSON.parse(String(init?.body || '{}'));
    if (body.action === 'syncFromNeonMirror') {
      batchPostCount += 1;
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'AbortError';
      throw err;
    }
    if (body.action === 'verifyOutboxReceipt') {
      return new Response(JSON.stringify({
        success: true,
        data: { appliedIds: ['OBX_ABORT_1'] }
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ success: true }), { status: 200 });
  }) as typeof fetch, {
    targetOutboxId: 'OBX_ABORT_1',
    verifyAuthBeforeSend: false,
    verifyReceiptOnAbort: true
  });

  assert.equal(batchPostCount, 1, 'AbortError recovery must NOT resend duplicate batch');
  assert.equal(abortFlush.sent, 1);
  assert.equal(abortFlush.failed, 0);
  assert.equal(outboxRows.get('OBX_ABORT_1')?.status, 'completed');
  assert.ok(checkpoints.get('google_sheets_mirror')?.meta?.lastSuccessfulUpsertAt, 'AbortError receipt recovery must persist lastSuccessfulUpsertAt');
});

test('5. Database Health stays healthy on unrelated RG_API_HTTP_404 logs & cold small cache, and poolNearLimit ignores zero-wait PG_POOL_MAX=3', async () => {
  resetPoolTelemetryForTesting();
  const prevPoolMax = process.env.PG_POOL_MAX;
  process.env.PG_POOL_MAX = '3';
  try {
    const m = getPoolMetrics();
    if (m.waitingCount === 0 && m.connectionAcquisitionTimeouts === 0 && !m.poolExhausted) {
      assert.equal(m.poolNearLimit, false, 'Zero-wait PG_POOL_MAX=3 must NOT trigger poolNearLimit');
    }

    const runs: any[] = [];
    const exec = createMockExecutor(async (sql, params = []) => {
      if (sql.includes('INSERT INTO health_center_runs')) {
        runs.unshift({
          id: params[0], scope: params[1], overall_status: params[2], triggered_by_id: params[3],
          triggered_by_name: params[4], duration_ms: params[5], summary_json: params[6], sections_json: params[7],
          error_message: '', started_at: params[8], finished_at: params[9]
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('FROM health_center_runs')) {
        return { rows: runs, rowCount: runs.length };
      }
      if (sql.includes('SELECT 1 AS ok')) {
        return { rows: [{ ok: 1, pg_version: 'PostgreSQL 17.7', db_name: 'neondb' }], rowCount: 1 };
      }
      if (sql.includes("current_setting('max_connections')")) {
        return { rows: [{ max_conn: 100 }], rowCount: 1 };
      }
      if (sql.includes('FROM pg_stat_activity') && sql.includes('GROUP BY 1, 2')) {
        return { rows: [{ state: 'idle', wait_event_type: null, cnt: 2, max_dur_ms: 0 }], rowCount: 1 };
      }
      if (sql.includes('FROM pg_stat_database')) {
        // Cold small compute: 400 blocks total with 80% cache hit -> should NOT trigger cache_hit warning
        return { rows: [{ xact_commit: '100', xact_rollback: '0', blks_hit: '320', blks_read: '80', deadlocks: '0', db_size_bytes: '2097152' }], rowCount: 1 };
      }
      if (sql.includes('FROM error_logs') && sql.includes('total_24h')) {
        return { rows: [{ total_24h: 358, db_24h: 0, total_7d: 358, sql_errs: 0, tx_errs: 0, sync_errs: 358 }], rowCount: 1 };
      }
      if (sql.includes('FROM error_logs')) {
        return {
          rows: [
            {
              id: 'ERR_RG_404',
              context: 'worker/scheduled',
              action: 'sync',
              message: 'RG_API_HTTP_404 (/reservations/filter): Not Found',
              stack: '',
              meta: {},
              created_at: new Date().toISOString()
            }
          ],
          rowCount: 1
        };
      }
      return { rows: [], rowCount: 0 };
    });

    const scan = await runDatabaseHealthCenterScan(exec, makeSession(), {
      section: 'database_health',
      compareWithRg: false
    });
    const dbh = scan.sections.database_health;
    assert.equal(dbh.status, 'healthy');
    assert.equal(dbh.errorCounts.total24h, 358);
    assert.equal(dbh.errorCounts.db24h, 0);
    assert.equal(dbh.errorCounts.nonDb24h, 358);
    assert.equal(dbh.recentDbErrors.length, 0);
    assert.equal(dbh.statusReasons.length, 0);
  } finally {
    if (prevPoolMax === undefined) delete process.env.PG_POOL_MAX;
    else process.env.PG_POOL_MAX = prevPoolMax;
    resetPoolTelemetryForTesting();
  }
});

test('6. Data Integrity cleanly separates 0-anomaly healthy state vs CRITICAL missingFromNeonCount > 5', async () => {
  const runsMissing: any[] = [];
  const execMissing = createMockExecutor(async (sql, params = []) => {
    if (sql.includes('INSERT INTO health_center_runs')) {
      runsMissing.unshift({
        id: params[0], scope: params[1], overall_status: params[2], triggered_by_id: params[3],
        triggered_by_name: params[4], duration_ms: params[5], summary_json: params[6], sections_json: params[7],
        error_message: '', started_at: params[8], finished_at: params[9]
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('FROM health_center_runs')) return { rows: runsMissing, rowCount: runsMissing.length };
    if (sql.includes('FROM settings')) {
      return {
        rows: [
          { key: 'rg_token', value: 'valid_test_rg_token_123456' },
          { key: 'rg_api_base_url', value: 'https://api.rentalgate.net/api' }
        ],
        rowCount: 2
      };
    }
    if (sql.includes('reservations_cnt')) {
      return { rows: [{ reservations_cnt: 1, customers_cnt: 1, extensions_cnt: 0, follow_ups_cnt: 0, problems_cnt: 0, notes_cnt: 0, active_notifs_cnt: 0 }], rowCount: 1 };
    }
    if (sql.includes('missing_id')) {
      return { rows: [{ missing_id: 0, missing_phone: 0, missing_email: 0 }], rowCount: 1 };
    }
    if (sql.includes('SELECT id, source_reservation_id, reservation_number')) {
      return {
        rows: [{
          id: 'R1', source_reservation_id: '500', reservation_number: 'RG-500',
          reference_number: 'REF500', internal_status: 'active', original_status_code: 'ACTIVE',
          original_status_ar: 'نشط', is_source_cancelled: false, is_source_rejected: false,
          customer_name: 'A', customer_phone: '050', start_date: '2026-12-01', end_date: '2026-12-05',
          car_name: 'Car', company_name: 'Co', extensions_count: 0
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });

  const rgRows = Array.from({ length: 8 }, (_, idx) => ({
    id: 500 + idx,
    reservationNumber: `RG-${500 + idx}`,
    referenceNumber: `REF${500 + idx}`,
    status: 'ACTIVE',
    customerName: 'A',
    customerPhone: '0500000000',
    fromDate: '2026-12-01',
    toDate: '2026-12-05'
  }));
  const mockRgFetch = (async (input: any) => {
    const u = String(input);
    if (u.includes('reservations/filter')) {
      return new Response(JSON.stringify({ content: rgRows, totalElements: rgRows.length, totalPages: 1, last: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ content: [], totalElements: 0, totalPages: 1, last: true }), { status: 200 });
  }) as typeof fetch;

  const scan = await runDatabaseHealthCenterScan(execMissing, makeSession(), {
    section: 'data_integrity',
    compareWithRg: true,
    fetchFn: mockRgFetch
  });
  const di = scan.sections.data_integrity;
  assert.equal(di.status, 'critical');
  assert.equal(di.anomalies.missingFromNeonCount, 7);
  assert.equal(di.rgComparison.missingFromNeonCount, 7);
  assert.equal(di.checks.rgLiveComparison.status, 'critical');
  assert.ok(di.statusReasons.some((r: any) => r.checkKey === 'missing_from_db' && r.summary.includes('RG=8 · DB=1')));
});

test('7. Frozen Rows Protection never sets protectedMode=true when actualTestPassed is null', async () => {
  const runsUnverified: any[] = [];
  const execUnverified = createMockExecutor(async (sql, params = []) => {
    if (sql.includes('INSERT INTO health_center_runs')) {
      runsUnverified.unshift({
        id: params[0], scope: params[1], overall_status: params[2], triggered_by_id: params[3],
        triggered_by_name: params[4], duration_ms: params[5], summary_json: params[6], sections_json: params[7],
        error_message: '', started_at: params[8], finished_at: params[9]
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('FROM health_center_runs')) return { rows: runsUnverified, rowCount: runsUnverified.length };
    if (sql.includes('FROM sync_worker_state') && sql.includes("id = 'primary'")) {
      return { rows: [{ id: 'primary', status: 'running', is_syncing: false, auto_sync_enabled: true, consecutive_errors: 0 }], rowCount: 1 };
    }
    if (sql.includes('FROM sheets_mirror_outbox')) {
      return {
        rows: [{
          sent_cnt: 10, pending_cnt: 0, processing_cnt: 0, retry_cnt: 0, retry_with_error_cnt: 0,
          failed_cnt: 0, permanent_failed_cnt: 0, quarantined_bulk_cnt: 0,
          missing_idempotency_cnt: 0, missing_idempotency_total_cnt: 0, stale_processing_cnt: 0,
          failed_attempts_cnt: 0, total_cnt: 10
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });

  const scan = await runDatabaseHealthCenterScan(execUnverified, makeSession(), {
    section: 'sync_health',
    testLiveConnections: false
  });
  const fp = scan.sections.sync_health.outbox.frozenRowsProtection;
  assert.equal(fp.actualTestPassed, null);
  assert.equal(fp.protectedMode, false, 'Unverified frozen rows check must report protectedMode=false');
  assert.equal(fp.deleteRowCallsBlocked, false);
  assert.equal(fp.codeGuardOnly, true);
  assert.equal(scan.sections.sync_health.checks.frozen_rows_protection.status, 'warning');
});

test('8. testOutboxSingleUpsert does not enqueue rows when GAS is unconfigured, and settings.js bundle includes diagnostic reasons & rgComparison', async () => {
  let insertedOutbox = false;
  const execNoGas = createMockExecutor(async (sql) => {
    if (sql.includes('INSERT INTO sheets_mirror_outbox')) {
      insertedOutbox = true;
    }
    return { rows: [], rowCount: 0 };
  });
  const res = await testOutboxSingleUpsert(execNoGas, { isolatedTest: true });
  assert.equal(res.ok, false);
  assert.equal(res.outboxStatus, 'not_configured');
  assert.equal(insertedOutbox, false, 'Must NOT insert test rows into sheets_mirror_outbox when GAS is unconfigured');

  const settingsSrc = fs.readFileSync(path.join(process.cwd(), 'assets/js/settings.js'), 'utf8');
  assert.ok(settingsSrc.includes('statusReasons: diH.statusReasons || []'));
  assert.ok(settingsSrc.includes('rgComparison: {'));
  assert.ok(settingsSrc.includes('missingFromNeonCount:'));
  assert.ok(settingsSrc.includes('Unverified (لم يُختبر)'));
});

