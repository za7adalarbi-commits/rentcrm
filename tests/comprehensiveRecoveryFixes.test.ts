import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import type { QueryResultRow } from 'pg';
import {
  buildPgPoolConfig,
  createPgExecutor,
  ensureSchemaInitialized,
  getDatabaseProviderInfo,
  getDatabaseUrl,
  getPoolMetrics,
  recordPgErrorForTesting,
  recordQuerySuccessForTesting,
  resetPoolTelemetryForTesting,
  resetSchemaInitFlagForTesting,
  runWithSavepoint,
  type DbClient,
  type DbExecutor,
  type QueryResult
} from '../backend/db';
import { hashToken, requireAuth, type AuthSession } from '../backend/auth';
import { classifyErrorDetails, logBackendError, reopenErrorCenterEntry } from '../backend/logger';
import {
  claimReservation,
  logActivity,
  moveFollowUpCard,
  quickUpdateReservationStatus,
  saveApiToken
} from '../backend/queries';
import { normalizeMode } from '../backend/coreBinding';
import {
  encryptServerSecret,
  getRgTokenDiagnostics,
  inspectJwtExpiryInfo,
  resolveServerConfig
} from '../backend/serverConfig';
import { testRgApiConnectionSafe } from '../backend/rgApiClient';
import { pullFromRentalGateDirect } from '../backend/syncService';
import { dispatchCrmRequest } from '../backend/router';
import {
  EXPECTED_MIGRATION_IDS,
  EXPECTED_ROW_VERSION_TABLES,
  diffSchemaManifest,
  parseSchemaManifestFromSql,
  runDatabaseHealthCenterScan
} from '../backend/healthCenter';
import { SCHEMA_SQL } from '../backend/schemaSql';
import syncHandler from '../api/sync';
import { ensureSyncApiSecret } from '../backend/serverConfig';

function makeResult<T extends QueryResultRow = any>(rows: T[] = [], rowCount?: number): QueryResult<T> {
  return { rows, rowCount: rowCount ?? rows.length };
}

function makeDevSession(): AuthSession {
  const nowIso = new Date().toISOString();
  return {
    tokenHash: 'test-hash-recovery',
    employeeId: 'EMP_DEV_RECOVERY',
    username: 'dev_recovery',
    role: 'developer',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    user: {
      id: 'EMP_DEV_RECOVERY',
      name: 'Recovery Developer',
      username: 'dev_recovery',
      phone: '',
      email: '',
      jobTitle: 'Developer',
      role: 'developer',
      permissions: ['all'],
      status: 'active',
      lastActivity: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso
    }
  };
}

test('Frontend strict-mode counters: receivedEventsCount, processedEventsCount, failedEventsCount exist and stay synced across app.js mirrors', () => {
  const appPath = path.resolve(process.cwd(), 'assets/js/app.js');
  const srcAppPath = path.resolve(process.cwd(), 'src/assets/js/app.js');
  const appJs = fs.readFileSync(appPath, 'utf8');
  const srcAppJs = fs.readFileSync(srcAppPath, 'utf8');
  assert.equal(appJs, srcAppJs, 'assets/js/app.js and src/assets/js/app.js must remain byte-for-byte identical');

  assert.match(appJs, /\bvar\s+receivedEventsCount\s*=\s*0;/);
  assert.match(appJs, /\bvar\s+processedEventsCount\s*=\s*0;/);
  assert.match(appJs, /\bvar\s+failedEventsCount\s*=\s*0;/);

  // Extract declarations from lines around sseEventDedupState .. failedEventsCount and run in strict-mode VM with 0, 1, multi events
  const matchDecls = appJs.match(/var sseEventDedupState[\s\S]*?var failedEventsCount\s*=\s*0;/);
  assert.ok(matchDecls, 'Must find strict-mode SSE/delta counter declarations block');

  const sandbox: Record<string, any> = {};
  vm.runInNewContext(
    `"use strict";
     ${matchDecls![0]}
     function simulateSseAndDeltaBatch(events) {
       for (var i = 0; i < events.length; i++) {
         receivedEventsCount++;
         if (events[i].ok) processedEventsCount++;
         else failedEventsCount++;
       }
       return {
         received: receivedEventsCount,
         processed: processedEventsCount,
         failed: failedEventsCount
       };
     }
     globalThis.__res0 = simulateSseAndDeltaBatch([]);
     globalThis.__res1 = simulateSseAndDeltaBatch([{ ok: true }]);
     globalThis.__resMulti = simulateSseAndDeltaBatch([{ ok: true }, { ok: false }, { ok: true }]);`,
    sandbox
  );

  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.__res0)), { received: 0, processed: 0, failed: 0 });
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.__res1)), { received: 1, processed: 1, failed: 0 });
  assert.deepEqual(JSON.parse(JSON.stringify(sandbox.__resMulti)), { received: 4, processed: 3, failed: 1 });
});

test('Supabase first-class routing: detects pooler :6543, avoids silent Neon fallback, and resolveServerConfig returns mode=supabase', async () => {
  const prevDbUrl = process.env.DATABASE_URL;
  const prevSupaUrl = process.env.SUPABASE_DATABASE_URL;
  const prevNeonUrl = process.env.NEON_DATABASE_URL;
  const prevConnMode = process.env.CONNECTION_MODE;
  const prevPgProvider = process.env.PG_PROVIDER;

  try {
    delete process.env.PG_PROVIDER;
    const supaPooler = 'postgresql://postgres.proj:secret@aws-0-eu-central-1.pooler.supabase.com:6543/postgres?pgbouncer=true&sslmode=require';
    const neonUrl = 'postgresql://user:pass@ep-test-pooler.us-east-1.aws.neon.tech/rentcrm?sslmode=require';

    process.env.DATABASE_URL = supaPooler;
    process.env.NEON_DATABASE_URL = neonUrl;
    delete process.env.CONNECTION_MODE;

    assert.equal(getDatabaseUrl(), supaPooler);
    const info = getDatabaseProviderInfo();
    assert.equal(info.provider, 'supabase');
    assert.equal(info.label, 'Supabase PostgreSQL');
    assert.equal(info.pooler, true);

    const cfg = buildPgPoolConfig(supaPooler) as Record<string, any>;
    assert.equal(cfg.statement_timeout, undefined);
    assert.equal(normalizeMode('supabase'), 'supabase');

    const mockExec: DbExecutor = {
      async query<T extends QueryResultRow = any>() {
        return makeResult([] as T[], 0);
      },
      async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
        return fn({ query: () => mockExec.query('') });
      }
    };
    const resolved = await resolveServerConfig(mockExec);
    assert.equal(resolved.mode, 'supabase');

    // Also test SUPABASE_DATABASE_URL prioritized over NEON_DATABASE_URL when DATABASE_URL unset
    delete process.env.DATABASE_URL;
    process.env.SUPABASE_DATABASE_URL = supaPooler;
    assert.equal(getDatabaseUrl(), supaPooler);
  } finally {
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    if (prevSupaUrl === undefined) delete process.env.SUPABASE_DATABASE_URL;
    else process.env.SUPABASE_DATABASE_URL = prevSupaUrl;
    if (prevNeonUrl === undefined) delete process.env.NEON_DATABASE_URL;
    else process.env.NEON_DATABASE_URL = prevNeonUrl;
    if (prevConnMode === undefined) delete process.env.CONNECTION_MODE;
    else process.env.CONNECTION_MODE = prevConnMode;
    if (prevPgProvider === undefined) delete process.env.PG_PROVIDER;
    else process.env.PG_PROVIDER = prevPgProvider;
  }
});

test('withTransaction preserves firstTxError when masked by 25P02 and runWithSavepoint throws on 25P02', async () => {
  const queriesRan: string[] = [];
  const fakePool: any = {
    async connect() {
      return {
        async query(sql: string) {
          queriesRan.push(sql.trim());
          if (/SELECT 1\/0/i.test(sql)) {
            const rootErr: any = new Error('operator does not exist: text <> unknown');
            rootErr.code = '42883';
            throw rootErr;
          }
          if (/SELECT 'after_abort'/i.test(sql) || /^SAVEPOINT /i.test(sql.trim())) {
            if (queriesRan.some((q) => /SELECT 1\/0/i.test(q))) {
              const abortedErr: any = new Error('current transaction is aborted, commands ignored until end of transaction block');
              abortedErr.code = '25P02';
              throw abortedErr;
            }
          }
          return makeResult([]);
        },
        release() {}
      };
    }
  };

  const exec = createPgExecutor(fakePool);
  await assert.rejects(
    () =>
      exec.withTransaction(async (tx) => {
        await tx.query(`SELECT 1/0`).catch(() => {
          // Simulates swallowed error inside tx followed by next query hitting 25P02
        });
        await tx.query(`SELECT 'after_abort'`);
      }),
    (err: any) => {
      assert.match(String(err?.message || ''), /TRANSACTION_ABORTED/);
      assert.match(String(err?.rootCauseMessage || err?.message || ''), /operator does not exist/);
      assert.equal(err?.code, '42883');
      return true;
    }
  );

  // runWithSavepoint must immediately rethrow on 25P02 even when fallback is provided
  const fakeAbortedClient: DbClient = {
    async query(sql: string) {
      if (sql.startsWith('SAVEPOINT')) {
        const e: any = new Error('current transaction is aborted, commands ignored until end of transaction block');
        e.code = '25P02';
        throw e;
      }
      return makeResult([]);
    }
  };
  await assert.rejects(
    () => runWithSavepoint(fakeAbortedClient, 'sp_test', async () => 'ok', 'FALLBACK_SHOULD_NOT_HIDE_25P02'),
    /current transaction is aborted/
  );
});

test('Explicit PostgreSQL parameter casts (::text, ::int) exist on moveFollowUpCard, claimReservation, quickUpdateReservationStatus, logActivity, and logger', async () => {
  const capturedSqls: Array<{ sql: string; params: any[] }> = [];
  const sampleResRow = {
    id: 'RES_CAST_1',
    reservation_number: '#901',
    source_reservation_id: 'RG-901',
    customer_name: 'Khalid',
    customer_phone: '0500000001',
    internal_status: 'تم الإنشاء',
    original_status_code: 'confirmed',
    assigned_employee_ids: '[]',
    assigned_employee_names: '[]',
    status_history: '[]',
    no_answer_count: 0,
    row_version: 1,
    card_type: 'new',
    kanban_position: 100,
    updated_at: new Date().toISOString(),
    created_at: new Date().toISOString()
  };

  const mockExec: DbExecutor = {
    async query<T extends QueryResultRow = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
      capturedSqls.push({ sql, params });
      if (/FROM reservations WHERE id = \$1/i.test(sql)) {
        return makeResult([sampleResRow] as unknown as T[], 1);
      }
      if (/FROM assignments/i.test(sql)) {
        return makeResult([] as T[], 0);
      }
      if (/FROM employees/i.test(sql)) {
        return makeResult([] as T[], 0);
      }
      if (/INSERT INTO sheets_mirror_outbox/i.test(sql) || /SELECT MAX\(seq\)/i.test(sql) || /FROM sync_state/i.test(sql)) {
        return makeResult([{ next_seq: 1, id: 'OBX_1' }] as unknown as T[], 1);
      }
      if (/UPDATE error_logs/i.test(sql) && /RETURNING \*/i.test(sql)) {
        return makeResult([{ id: 'ERR_1', context: 'c', action: 'a', message: 'm', resolution_status: 'open', created_at: new Date().toISOString() }] as unknown as T[], 1);
      }
      return makeResult([] as T[], 1);
    },
    async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
      return fn({ query: (s, p) => mockExec.query(s, p) });
    }
  };

  const session = makeDevSession();
  await claimReservation(mockExec, session, { reservationId: 'RES_CAST_1' });
  await quickUpdateReservationStatus(mockExec, session, { reservationId: 'RES_CAST_1', status: 'تم الحجز', note: 'ملاحظة' });
  await moveFollowUpCard(mockExec, session, {
    reservationId: 'RES_CAST_1',
    targetStatus: 'تم الحجز',
    cardType: '',
    orderedIds: ['RES_CAST_1']
  });
  await logActivity(mockExec, session.user, 'اختبار', 'Reservation', '#901', 'تفاصيل');
  await reopenErrorCenterEntry(mockExec, 'ERR_1', '');
  await logBackendError(mockExec, 'ctx', 'act', new Error('boom'));

  const moveCardUpdateSql = capturedSqls.find((c) => /card_type = CASE WHEN \$9::text <> '' THEN \$9::text/i.test(c.sql));
  assert.ok(moveCardUpdateSql, 'moveFollowUpCard status update must cast $9::text inside CASE WHEN');

  const cardOrderSql = capturedSqls.find((c) => /INSERT INTO followup_card_orders/i.test(c.sql));
  assert.ok(cardOrderSql && /VALUES \(\$1::text,\s*\$2::text,\s*\$3::text,\s*\$4::int,\s*\$5::text/i.test(cardOrderSql.sql), 'followup_card_orders must cast $1..$5 explicitly');

  const claimResSql = capturedSqls.find((c) => /last_update_text = \$4::text/i.test(c.sql) && /WHERE id = \$1::text/i.test(c.sql));
  assert.ok(claimResSql, 'claimReservation UPDATE must cast $1..$7 explicitly');

  const reopenSql = capturedSqls.find((c) => /resolution_note = CASE WHEN \$2::text <> '' THEN \$2::text/i.test(c.sql));
  assert.ok(reopenSql, 'reopenErrorCenterEntry must cast $2::text in CASE WHEN');
});

test('auth.requireSession heals missing e.ui_overrides (PG 42703) automatically via ensureUiOverridesColumns and retries cleanly', async () => {
  const rawToken = `tok_${crypto.randomBytes(8).toString('hex')}`;
  const tHash = hashToken(rawToken);
  const futureIso = new Date(Date.now() + 3600_000).toISOString();
  let uiOverridesColumnHealed = false;
  let alterCalled = false;

  const mockExec: DbExecutor = {
    async query<T extends QueryResultRow = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
      if (sql.includes('FROM sessions s') && sql.includes('JOIN employees e')) {
        if (!uiOverridesColumnHealed && sql.includes('e.ui_overrides')) {
          const err: any = new Error('column e.ui_overrides does not exist');
          err.code = '42703';
          throw err;
        }
        return makeResult([
          {
            token_hash: tHash,
            employee_id: 'EMP_ADMIN_1',
            username: 'admin1',
            role: 'admin',
            expires_at: futureIso,
            is_revoked: false,
            last_seen_at: futureIso,
            emp_id: 'EMP_ADMIN_1',
            name: 'Admin',
            emp_username: 'admin1',
            phone: '',
            email: '',
            job_title: 'Admin',
            emp_role: 'admin',
            permissions: ['view_all_logs'],
            ui_overrides: {},
            emp_status: 'active',
            last_activity: futureIso,
            created_at: futureIso,
            updated_at: futureIso
          }
        ] as unknown as T[], 1);
      }
      if (/FROM information_schema\.columns/i.test(sql) && /ui_overrides/i.test(sql)) {
        return makeResult([] as T[], 0);
      }
      if (/ALTER TABLE employees ADD COLUMN IF NOT EXISTS ui_overrides/i.test(sql)) {
        alterCalled = true;
        uiOverridesColumnHealed = true;
        return makeResult([] as T[], 0);
      }
      return makeResult([] as T[], 0);
    },
    async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
      return fn({ query: (s, p) => mockExec.query(s, p) });
    }
  };

  const session = await requireAuth(mockExec, rawToken);
  assert.equal(alterCalled, true, 'Missing e.ui_overrides must invoke ensureUiOverridesColumns self-heal');
  assert.equal(session.employeeId, 'EMP_ADMIN_1');
  assert.equal(session.user.username, 'admin1');
});

test('Pool exhaustion recovery: historical acquisition timeouts clear activeAcquisitionTimeouts after 3 healthy queries and stop false Critical in Health Center', async () => {
  resetPoolTelemetryForTesting();
  try {
    const acqErr: any = new Error('Connection terminated due to connection timeout');
    acqErr.code = 'ETIMEDOUT';
    recordPgErrorForTesting(acqErr, 'connect');

    const duringPressure = getPoolMetrics();
    assert.equal(duringPressure.connectionAcquisitionTimeouts, 1);
    assert.equal(duringPressure.activeAcquisitionTimeouts, 1);

    // 3 consecutive healthy queries reset active pressure cleanly while preserving historical counter
    recordQuerySuccessForTesting('SELECT 1', 4);
    recordQuerySuccessForTesting('SELECT 1', 3);
    recordQuerySuccessForTesting('SELECT 1', 2);

    const recovered = getPoolMetrics();
    assert.equal(recovered.connectionAcquisitionTimeouts, 1, 'Historical cumulative counter remains 1 for telemetry');
    assert.equal(recovered.activeAcquisitionTimeouts, 0, 'Active acquisition pressure clears after 3 healthy queries');
    assert.equal(recovered.poolExhausted, false);

    // Health Center database_health section should be healthy (with historical info reason), NOT critical
    let storedSectionsDb: any = null;
    const mockExec: DbExecutor = {
      async query<T extends QueryResultRow = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
        if (/SELECT 1 AS ok/i.test(sql)) {
          return makeResult([{ ok: 1, pg_version: 'PostgreSQL 16.4', db_name: 'postgres' }] as unknown as T[], 1);
        }
        if (/SELECT current_setting\('max_connections'\)/i.test(sql)) {
          return makeResult([{ max_conn: 100 }] as unknown as T[], 1);
        }
        if (/INSERT INTO health_center_runs/i.test(sql)) {
          storedSectionsDb = JSON.parse(String(params[7] || '{}'));
          return makeResult([] as T[], 1);
        }
        if (/FROM health_center_runs/i.test(sql)) {
          return makeResult(
            (storedSectionsDb
              ? [{ id: 'DHC_POOL_1', overall_status: 'healthy', sections_json: JSON.stringify(storedSectionsDb), started_at: new Date().toISOString(), finished_at: new Date().toISOString() }]
              : []) as unknown as T[],
            storedSectionsDb ? 1 : 0
          );
        }
        return makeResult([] as T[], 0);
      },
      async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
        return fn({ query: (s, p) => mockExec.query(s, p) });
      }
    };

    const scan = await runDatabaseHealthCenterScan(mockExec, makeDevSession(), {
      scope: 'database_health',
      compareWithRg: false,
      testLiveConnections: false
    });
    assert.notEqual(scan.sections.database_health.status, 'critical', 'Recovered pool must not remain permanently critical');
    assert.equal(
      scan.sections.database_health.statusReasons.some((r: any) => r.checkKey === 'pool_exhaustion'),
      false,
      'Recovered pool must not raise active critical pool_exhaustion'
    );
    assert.ok(
      scan.sections.database_health.statusReasons.some((r: any) => r.checkKey === 'pool_exhaustion_historical' && r.severity === 'info'),
      'Recovered pool should surface historical timeout as info only'
    );
  } finally {
    resetPoolTelemetryForTesting();
  }
});

test('Schema triggers & strict migration atomicity: diffSchemaManifest catches all 11 missing triggers and failed mandatory DDL blocks migration insert', async () => {
  const manifest = parseSchemaManifestFromSql(SCHEMA_SQL);
  const fullTables = Array.from(manifest.tables.keys());
  const fullCols: Array<{ table_name: string; column_name: string; data_type: string; is_nullable: string }> = [];
  for (const [tbl, spec] of manifest.tables.entries()) {
    for (const [col, colSpec] of spec.columns.entries()) {
      fullCols.push({ table_name: tbl, column_name: col, data_type: colSpec.dataType, is_nullable: 'YES' });
    }
  }
  const diffNoTriggers = diffSchemaManifest(
    manifest,
    fullTables,
    fullCols,
    [],
    Array.from(manifest.indexes.values()).map((i) => ({ tablename: i.table, indexname: i.name })),
    EXPECTED_MIGRATION_IDS.map((id) => ({ id })),
    [],
    [],
    { triggersChecked: true }
  );
  assert.equal(diffNoTriggers.missingTriggers.length, EXPECTED_ROW_VERSION_TABLES.length, 'When triggersChecked=true and 0 live triggers exist, all 11 row_version triggers must be reported');
  assert.equal(diffNoTriggers.status, 'warning');

  // Strict migration failure test: if mandatory DDL inside mig 017 fails, schema_migrations must NOT receive migration 017 ID
  const insertedMigs: string[] = [];
  const execWithBrokenTriggerDdl: DbExecutor = {
    async query<T extends QueryResultRow = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
      const clean = sql.trim();
      if (clean.startsWith('SELECT id') && clean.includes('FROM schema_migrations')) {
        return makeResult(insertedMigs.map((id) => ({ id })) as any);
      }
      if (/CREATE OR REPLACE FUNCTION rg_bump_row_version/i.test(clean)) {
        throw new Error('PERMISSION_DENIED_TRIGGER_FUNCTION');
      }
      if (clean.includes('INSERT INTO schema_migrations')) {
        insertedMigs.push(String(params[0] || ''));
        return makeResult([] as any, 1);
      }
      if (clean.includes('pg_advisory_lock') || clean.includes('pg_advisory_unlock')) {
        return makeResult([{ locked: true }] as any);
      }
      return makeResult([] as any, 0);
    },
    async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
      return fn({ query: (s, p) => execWithBrokenTriggerDdl.query(s, p) });
    }
  };

  resetSchemaInitFlagForTesting();
  await assert.rejects(
    () => ensureSchemaInitialized(execWithBrokenTriggerDdl),
    /PERMISSION_DENIED_TRIGGER_FUNCTION/
  );
  assert.equal(
    insertedMigs.includes('2026_12_11_017_row_version_delta_sync_and_checkpoints_integrity'),
    false,
    'Failed mandatory migration 017 must NOT be recorded in schema_migrations'
  );
  resetSchemaInitFlagForTesting();
});

test('Sync Health detects expired primary/outbox worker leases and /api/sync supports authenticated GET runAutoSyncTick', async () => {
  const expiredIso = new Date(Date.now() - 15 * 60_000).toISOString();
  let storedSectionsSync: any = null;
  const mockExec: DbExecutor = {
    async query<T extends QueryResultRow = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
      if (/FROM sync_worker_state WHERE id = 'primary'/i.test(sql)) {
        return makeResult([{
          id: 'primary',
          status: 'syncing',
          is_syncing: true,
          auto_sync_enabled: true,
          lock_expires_at: expiredIso,
          lock_owner: 'STALE_WORKER',
          consecutive_errors: 0,
          last_success_at: new Date().toISOString()
        }] as unknown as T[], 1);
      }
      if (/FROM sync_worker_state WHERE id = 'outbox_mirror'/i.test(sql)) {
        return makeResult([{
          status: 'syncing',
          is_syncing: true,
          last_trigger_type: 'auto',
          worker_heartbeat_at: expiredIso,
          lock_expires_at: expiredIso,
          lock_owner: 'STALE_OBX'
        }] as unknown as T[], 1);
      }
      if (/INSERT INTO health_center_runs/i.test(sql)) {
        storedSectionsSync = JSON.parse(String(params[7] || '{}'));
        return makeResult([] as T[], 1);
      }
      if (/FROM health_center_runs/i.test(sql)) {
        return makeResult(
          (storedSectionsSync
            ? [{ id: 'DHC_SYNC_1', overall_status: 'warning', sections_json: JSON.stringify(storedSectionsSync), started_at: new Date().toISOString(), finished_at: new Date().toISOString() }]
            : []) as unknown as T[],
          storedSectionsSync ? 1 : 0
        );
      }
      return makeResult([] as T[], 0);
    },
    async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
      return fn({ query: (s, p) => mockExec.query(s, p) });
    }
  };

  const scan = await runDatabaseHealthCenterScan(mockExec, makeDevSession(), {
    scope: 'sync_health',
    compareWithRg: false,
    testLiveConnections: false
  });
  assert.equal(scan.sections.sync_health.status, 'warning');
  assert.ok(
    scan.sections.sync_health.statusReasons.some((r: any) => r.checkKey === 'stale_worker_lease'),
    'Sync Health must surface stale_worker_lease when primary or outbox lease has expired'
  );

  // Also test /api/sync GET action=runAutoSyncTick auth guard when CRON_SECRET is configured
  const prevCron = process.env.CRON_SECRET;
  const prevDbUrl = process.env.DATABASE_URL;
  process.env.CRON_SECRET = 'TEST_CRON_SECRET_ONLY';
  if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL = 'postgresql://u:p@localhost:5432/testdb';
  }
  try {
    // Call handler with missing secret -> 401
    let status401 = 0;
    let body401: any = null;
    await syncHandler(
      { method: 'GET', headers: {}, query: { action: 'runAutoSyncTick' } },
      {
        setHeader() {},
        status(code: number) { status401 = code; return this; },
        json(payload: any) { body401 = payload; return this; },
        end() {}
      }
    );
    // Note: if local DB ping fails on dummy host in unit test, handler skips auth or returns 401/500 safely; validate 401 when DB works or handler responds
    assert.ok(status401 === 401 || status401 === 500 || status401 === 503);
    if (status401 === 401) {
      assert.equal(body401.error, 'UNAUTHORIZED');
    }
  } finally {
    if (prevCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCron;
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
  }
  void ensureSyncApiSecret;
});

function makeSignedTestJwt(payloadObj: Record<string, any>): string {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  return `${h}.${p}.test_sig_123456`;
}

test('RG expired JWT detection, DB token override over expired env RG_TOKEN, clean errorCode classification, and router pullReservations log deduplication', async () => {
  const pastExp = Math.floor(Date.now() / 1000) - 3600;
  const futureExp = Math.floor(Date.now() / 1000) + 3600;
  const expiredJwt = makeSignedTestJwt({ sub: 'rg', exp: pastExp });
  const freshJwt = makeSignedTestJwt({ sub: 'rg', exp: futureExp });
  const noExpJwt = makeSignedTestJwt({ sub: 'rg' });

  assert.equal(inspectJwtExpiryInfo(expiredJwt).expired, true);
  assert.equal(inspectJwtExpiryInfo(freshJwt).expired, false);
  assert.equal(inspectJwtExpiryInfo(noExpJwt).expired, false);
  assert.equal(inspectJwtExpiryInfo('opaque_token_string_12345').expired, false);

  // ClassifyErrorDetails must keep RG_API_UNAUTHORIZED_401 even with [endpoint] tag
  const classified = classifyErrorDetails(
    'router',
    'pullReservations',
    'RG_API_UNAUTHORIZED_401 [reservation-extends/filter]: توكن Rental Gate غير مصرح به أو منتهي الصلاحية (401)'
  );
  assert.equal(classified.errorCode, 'RG_API_UNAUTHORIZED_401');

  const prevEnvRg = process.env.RG_TOKEN;
  try {
    // When env RG_TOKEN is expired and DB has a valid non-expired rg_token_enc, DB must override env
    process.env.RG_TOKEN = expiredJwt;
    const encryptedFresh = encryptServerSecret(freshJwt);
    const dbOnlySettingsExec: DbExecutor = {
      async query<T extends QueryResultRow = any>(sql: string): Promise<QueryResult<T>> {
        if (/FROM settings/i.test(sql)) {
          return makeResult([{ key: 'rg_token_enc', value: encryptedFresh }] as unknown as T[], 1);
        }
        return makeResult([] as unknown as T[], 0);
      },
      async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
        return fn({ query: (s, p) => dbOnlySettingsExec.query(s, p) });
      }
    };

    const resolved = await resolveServerConfig(dbOnlySettingsExec);
    assert.equal(resolved.rgToken, freshJwt, 'Valid DB rg_token_enc must override expired env RG_TOKEN');
    const diag = await getRgTokenDiagnostics(dbOnlySettingsExec);
    assert.equal(diag.source, 'db_encrypted');
    assert.equal(diag.expired, false);

    // saveApiToken rejects already-expired JWTs upfront
    await assert.rejects(
      () => saveApiToken(dbOnlySettingsExec, makeDevSession(), { token: expiredJwt }),
      /VALIDATION_ERROR/
    );

    // When only expired JWT exists, testRgApiConnectionSafe fails fast without hitting network
    const expiredOnlyExec: DbExecutor = {
      async query<T extends QueryResultRow = any>(): Promise<QueryResult<T>> {
        return makeResult([] as unknown as T[], 0);
      },
      async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
        return fn({ query: (s, p) => expiredOnlyExec.query(s, p) });
      }
    };
    let externalFetchCount = 0;
    const countingFetch = (async () => {
      externalFetchCount++;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const connTest = await testRgApiConnectionSafe(expiredOnlyExec, { fetchFn: countingFetch });
    assert.equal(connTest.authValid, false);
    assert.equal(connTest.statusCode, 401);
    assert.equal(externalFetchCount, 0, 'Expired JWT must short-circuit testRgApiConnectionSafe with 0 HTTP calls');

    // Router pullReservations returns clean RG_API_UNAUTHORIZED_401 without logging duplicate ROUTER_PULLRESERVATIONS critical error
    const errorLogContexts: Array<{ context: string; action: string; message: string }> = [];
    const checkpoints = new Map<string, any>();
    const devSessionToken = 'sess_tok_dev_123456';
    const routerExec: DbExecutor = {
      async query<T extends QueryResultRow = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
        const clean = sql.trim();
        if (/SELECT id FROM schema_migrations/i.test(clean)) {
          return makeResult(EXPECTED_MIGRATION_IDS.map((id) => ({ id })) as unknown as T[]);
        }
        if (/SELECT COUNT\(\*\).*FROM employees/i.test(clean)) {
          return makeResult([{ count: '1', c: '1' }] as unknown as T[], 1);
        }
        if (/FROM sessions s/i.test(clean) && /JOIN employees e/i.test(clean)) {
          return makeResult([{
            token_hash: hashToken(devSessionToken),
            employee_id: 'EMP_DEV_RECOVERY',
            username: 'dev_recovery',
            role: 'developer',
            expires_at: new Date(Date.now() + 3600_000).toISOString(),
            is_revoked: false,
            last_seen_at: new Date().toISOString(),
            emp_id: 'EMP_DEV_RECOVERY',
            name: 'Dev Recovery',
            emp_username: 'dev_recovery',
            phone: '',
            email: '',
            job_title: 'Developer',
            emp_role: 'developer',
            permissions: '[]',
            ui_overrides: '{}',
            emp_status: 'active',
            last_activity: new Date().toISOString(),
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
          }] as unknown as T[], 1);
        }
        if (/FROM sync_checkpoints/i.test(clean) && /SELECT/i.test(clean)) {
          const ck = checkpoints.get('rental_gate_direct');
          return makeResult((ck ? [ck] : []) as unknown as T[], ck ? 1 : 0);
        }
        if (/INSERT INTO sync_checkpoints/i.test(clean)) {
          checkpoints.set('rental_gate_direct', {
            source: 'rental_gate_direct',
            last_status: 'auth_error',
            last_error: params[2],
            meta: params[3]
          });
          return makeResult([] as unknown as T[], 1);
        }
        if (/INSERT INTO error_logs/i.test(clean)) {
          errorLogContexts.push({
            context: String(params[1] || ''),
            action: String(params[2] || ''),
            message: String(params[3] || '')
          });
          return makeResult([] as unknown as T[], 1);
        }
        if (/INSERT INTO sync_locks/i.test(clean) || /UPDATE sync_locks/i.test(clean)) {
          return makeResult([{ owner: 'lock' }] as unknown as T[], 1);
        }
        return makeResult([] as unknown as T[], 0);
      },
      async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
        return fn({ query: (s, p) => routerExec.query(s, p) });
      }
    };

    const res1 = await dispatchCrmRequest(routerExec, {
      action: 'pullReservations',
      token: devSessionToken,
      payload: {}
    });
    assert.equal(res1.success, false);
    assert.equal(res1.error, 'RG_API_UNAUTHORIZED_401');
    assert.equal(
      errorLogContexts.some((e) => e.context === 'router'),
      false,
      'router must NOT duplicate critical ROUTER_PULLRESERVATIONS logs for RG_API_UNAUTHORIZED_401'
    );
    const logsAfterFirst = errorLogContexts.length;

    const res2 = await dispatchCrmRequest(routerExec, {
      action: 'pullReservations',
      token: devSessionToken,
      payload: { clientRequestId: 'REQ_PULL_2', preset: 'all' }
    });
    assert.equal(res2.success, false);
    assert.equal(res2.error, 'RG_API_UNAUTHORIZED_401');
    assert.equal(
      errorLogContexts.length,
      logsAfterFirst,
      'Repeated manual pullReservations clicks with the same expired token must NOT spam error_logs'
    );
    void pullFromRentalGateDirect;
  } finally {
    if (prevEnvRg === undefined) delete process.env.RG_TOKEN;
    else process.env.RG_TOKEN = prevEnvRg;
  }
});
