import test from 'node:test';
import assert from 'node:assert/strict';
import type { AuthSession } from '../backend/auth';
import {
  markNonTxClient,
  runWithSavepoint,
  type DbClient,
  type DbExecutor,
  type QueryResult,
  type QueryResultRow
} from '../backend/db';
import { moveFollowUpCard } from '../backend/queries';
import {
  resolveDataIntegrityIssue,
  rollbackDataIntegrityAction
} from '../backend/integrityService';
import {
  flushSheetsMirrorOutbox,
  OUTBOX_RECEIPT_RESERVE_MS,
  requestPauseCurrentSync,
  resumeCurrentSync
} from '../backend/syncService';
import { createRequire } from 'node:module';
import {
  computePullButtonMode,
  computeSyncStagesProgress,
  createInitialSyncSnapshot,
  getSyncStageSubtitle,
  mapBackendPhaseToSyncState
} from '../src/utils/syncState';

const require = createRequire(import.meta.url);
const crmCore = require('../backend/coreBridge.cjs');

function makeSession(role = 'developer', permissions: string[] = ['all']): AuthSession {
  const nowIso = new Date().toISOString();
  return {
    tokenHash: 'hash-recovery-test',
    employeeId: 'EMP_DEV_1',
    username: role,
    role,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    user: {
      id: 'EMP_DEV_1',
      name: 'Recovery Engineer',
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

function createTxMockExecutor(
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

test('1. runWithSavepoint skips SAVEPOINT on non-tx executor (25P01 prevention) and uses SAVEPOINT inside tx', async () => {
  const nonTxSqls: string[] = [];
  const nonTxClient: DbClient = {
    async query<T extends QueryResultRow = any>(sql: string): Promise<QueryResult<T>> {
      nonTxSqls.push(sql);
      return { rows: [{ ok: 1 }], rowCount: 1 } as unknown as QueryResult<T>;
    }
  };
  markNonTxClient(nonTxClient);
  const nonTxOut = await runWithSavepoint(nonTxClient, 'non_tx_step', async () => {
    await nonTxClient.query('SELECT 1');
    return 'ok-non-tx';
  }, 'fallback');
  assert.equal(nonTxOut, 'ok-non-tx');
  assert.equal(nonTxSqls.some((s) => /SAVEPOINT/i.test(s)), false);

  const txSqls: string[] = [];
  const txClient: DbClient = {
    async query<T extends QueryResultRow = any>(sql: string): Promise<QueryResult<T>> {
      txSqls.push(sql);
      return { rows: [], rowCount: 0 } as unknown as QueryResult<T>;
    }
  };
  const fallbackVal = await runWithSavepoint(txClient, 'fail_step', async () => {
    throw new Error('simulated SQL error');
  }, 'safe-fallback');
  assert.equal(fallbackVal, 'safe-fallback');
  assert.ok(txSqls.some((s) => /^SAVEPOINT sp_fail_step/i.test(s)));
  assert.ok(txSqls.some((s) => /^ROLLBACK TO SAVEPOINT sp_fail_step/i.test(s)));
});

test('2. moveFollowUpCard persists orderedIds into followup_card_orders and isolates activity logging inside savepoint', async () => {
  const queriesSeen: Array<{ sql: string; params: any[] }> = [];
  const cardOrderUpserts: Array<{ cardId: string; bucket: string; sortOrder: number }> = [];
  const nowIso = '2026-12-09T10:00:00.000Z';

  const executor = createTxMockExecutor(async (sql, params = []) => {
    queriesSeen.push({ sql, params });
    if (/SELECT \* FROM reservations WHERE id = \$1 FOR UPDATE/i.test(sql)) {
      return {
        rows: [{
          id: 'RES_K1',
          reservation_number: '1463',
          customer_name: 'أحمد صالح',
          internal_status: 'جديد',
          original_status_ar: 'جديد',
          last_update_text: '',
          status_history: [],
          assigned_employee_ids: ['EMP_DEV_1'],
          assigned_employee_names: ['Recovery Engineer'],
          card_type: 'new',
          kanban_position: 100,
          updated_at: nowIso
        }],
        rowCount: 1
      };
    }
    if (/INSERT INTO followup_card_orders/i.test(sql)) {
      cardOrderUpserts.push({
        cardId: String(params[1] || ''),
        bucket: String(params[2] || ''),
        sortOrder: Number(params[3] || 0)
      });
      return { rows: [], rowCount: 1 };
    }
    if (/INSERT INTO activity_log/i.test(sql)) {
      throw new Error('simulated activity_log failure inside savepoint');
    }
    return { rows: [], rowCount: 1 };
  });

  const result = await moveFollowUpCard(executor, makeSession(), {
    reservationId: 'RES_K1',
    targetStatus: 'تم الحجز',
    targetBucket: 'active',
    targetIndex: 1,
    orderedIds: ['RES_K0', 'RES_K1'],
    expectedUpdatedAt: nowIso
  });

  assert.equal(result.bucketKey, 'active');
  assert.deepEqual(result.orderedIds, ['RES_K0', 'RES_K1']);
  assert.equal(result.reservation.internalStatus, 'تم الحجز');
  assert.equal(result.reservation.kanbanPosition, 200);
  assert.deepEqual(cardOrderUpserts, [
    { cardId: 'RES_K0', bucket: 'active', sortOrder: 100 },
    { cardId: 'RES_K1', bucket: 'active', sortOrder: 200 }
  ]);
  assert.ok(queriesSeen.some((q) => /SAVEPOINT sp_move_fu_log_activity/i.test(q.sql)));
  assert.ok(queriesSeen.some((q) => /RELEASE SAVEPOINT sp_move_fu_log_activity/i.test(q.sql)));
});

test('3. flushSheetsMirrorOutbox reserves OUTBOX_RECEIPT_RESERVE_MS, verifies receipt with reservationNumber, and releases unattempted rows without retry increment', async () => {
  assert.equal(OUTBOX_RECEIPT_RESERVE_MS, 4000);

  const outboxRows = [1, 2, 3, 4, 5].map((idx) => ({
    id: `OBX_${idx}`,
    action: 'upsertReservation',
    entity_type: 'Reservation',
    entity_id: `RES_146${idx}`,
    payload: {
      id: `RES_146${idx}`,
      reservationNumber: `146${idx}`
    },
    status: 'pending',
    retry_count: idx === 1 ? 1 : 0,
    error_category: idx === 1 ? 'timeout' : '',
    max_retries: 8,
    created_at: new Date(Date.now() + idx * 100).toISOString()
  }));

  const receiptRequests: any[] = [];
  const sentRowIds: string[] = [];
  const releasedToPending: string[] = [];

  const executor = createTxMockExecutor(async (sql, params = []) => {
    if (sql.includes('FROM settings')) {
      return {
        rows: [
          { key: 'gas_webapp_url', value: 'https://script.google.com/macros/s/test/exec' },
          { key: 'sync_api_secret', value: 'sec-test-123' }
        ],
        rowCount: 2
      };
    }
    if (sql.includes('FOR UPDATE SKIP LOCKED') && sql.includes("SET status = 'processing'")) {
      const pending = outboxRows.filter((r) => r.status === 'pending');
      pending.forEach((r) => { r.status = 'processing'; });
      return { rows: pending, rowCount: pending.length };
    }
    if ((sql.includes("SET status = 'sent'") || sql.includes("SET status = 'completed'")) && sql.includes('synced_at = NOW()')) {
      const ids = Array.isArray(params[0]) ? params[0] : [];
      ids.forEach((id: string) => {
        sentRowIds.push(id);
        const r = outboxRows.find((x) => x.id === id);
        if (r) r.status = 'sent';
      });
      return { rows: [], rowCount: ids.length };
    }
    if (sql.includes("SET status = 'pending'")) {
      const ids = Array.isArray(params[0]) ? params[0] : [];
      ids.forEach((id: string) => {
        releasedToPending.push(id);
        const r = outboxRows.find((x) => x.id === id);
        if (r) r.status = 'pending';
      });
      return { rows: [], rowCount: ids.length };
    }
    return { rows: [], rowCount: 0 };
  });

  let callCount = 0;
  let syncCalls = 0;
  const mockFetch = (async (_url: any, init: any) => {
    callCount += 1;
    const body = JSON.parse(String(init?.body || '{}'));
    const bodyPayload = body.payload && typeof body.payload === 'object' ? body.payload : body;
    if (body.action === 'verifyOutboxReceipt') {
      receiptRequests.push(bodyPayload);
      const hasChunk1 = Array.isArray(bodyPayload.items) && bodyPayload.items.some((i: any) => i.id === 'OBX_2');
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            appliedIds: hasChunk1 ? ['OBX_1'] : []
          }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    syncCalls += 1;
    return new Response(
      JSON.stringify({
        success: false,
        message: 'GAS HTTP 504 Timeout'
      }),
      { status: 504, headers: { 'Content-Type': 'application/json' } }
    );
  }) as unknown as typeof fetch;

  const res = await flushSheetsMirrorOutbox(executor, mockFetch, {
    verifyAuthBeforeSend: false,
    verifyReceiptOnAbort: true,
    maxBatches: 1,
    budgetMs: 16000
  });

  assert.ok(callCount >= 2);
  assert.equal(syncCalls, 1);
  assert.ok(receiptRequests.length >= 1);
  assert.equal(receiptRequests[0].items?.[0]?.reservationNumber, '1461');
  assert.ok(sentRowIds.includes('OBX_1'));
  assert.ok(releasedToPending.includes('OBX_5'));
  assert.equal(outboxRows.find((r) => r.id === 'OBX_5')?.retry_count, 0);
  assert.equal(res.sent, 1);
});

test('4. Booking 1463 endDate projection ignores inactive extensions and resolveDataIntegrityIssue requires explicit approval & supports rollback', async () => {
  const projected = crmCore.buildIntegrityRecordProjection({
    id: 'RES_1463',
    reservation_number: '1463',
    start_date: '2026-11-28',
    end_date: '2026-12-01',
    extended_until_date: '2026-12-10',
    original_status_code: '6',
    original_status_ar: 'منتهي',
    internal_status: 'تم الاستلام',
    extensions_count: 0,
    extensions: [
      { id: 'EXT_404', status_code: '7', payment_status: 'unpaid', end_date: '2026-12-10', total_price: 500 }
    ]
  }, false);
  assert.equal(projected.endDate, '2026-12-01');
  assert.equal(projected.extensionsCount, 0);

  let currentEndDate = '2026-12-10';
  let currentIssueStatus = 'open';
  let storedActionRow: any = null;

  const executor = createTxMockExecutor(async (sql, params = []) => {
    if (/SELECT \* FROM data_integrity_issues WHERE id = \$1/i.test(sql)) {
      return {
        rows: [{
          id: 'DI_1463',
          reservation_id: 'RES_1463',
          reservation_number: '1463',
          discrepancy_type: 'dates_mismatch',
          severity: 'high',
          rg_snapshot_json: {
            id: 'RG_1463',
            reservationNumber: '1463',
            startDate: '2026-11-28',
            endDate: '2026-12-01',
            status: 6,
            customerName: 'أحمد',
            customerPhone: '0500000000',
            carName: 'Camry',
            companyName: 'RentalCo'
          },
          neon_snapshot_json: { endDate: currentEndDate },
          resolution_status: currentIssueStatus
        }],
        rowCount: 1
      };
    }
    if (/SELECT \* FROM reservations WHERE deleted_at IS NULL/i.test(sql) || /SELECT \* FROM reservations WHERE id = \$1/i.test(sql)) {
      return {
        rows: [{
          id: 'RES_1463',
          reservation_number: '1463',
          customer_name: 'أحمد',
          customer_phone: '0500000000',
          car_name: 'Camry',
          company_name: 'RentalCo',
          start_date: '2026-11-28',
          end_date: currentEndDate,
          total_amount: 900,
          internal_status: 'تم الاستلام',
          original_status_ar: 'منتهي',
          original_status_code: '6',
          updated_at: '2026-12-01T10:00:00.000Z',
          status_history: [],
          extensions: [],
          extensions_count: 0,
          has_extensions: false
        }],
        rowCount: 1
      };
    }
    if (/UPDATE reservations\s+SET original_status_code = \$2/i.test(sql)) {
      currentEndDate = String(params[6] || currentEndDate);
      return { rows: [], rowCount: 1 };
    }
    if (/INSERT INTO data_integrity_actions/i.test(sql)) {
      storedActionRow = {
        id: String(params[0]),
        issue_id: String(params[1]),
        reservation_id: String(params[3]),
        reservation_number: String(params[4]),
        before_snapshot_json: JSON.parse(String(params[8] || '{}')),
        rollback_supported: Boolean(params[10]),
        rolled_back: false
      };
      return { rows: [], rowCount: 1 };
    }
    if (/SELECT \* FROM data_integrity_actions WHERE id = \$1/i.test(sql)) {
      return { rows: storedActionRow ? [storedActionRow] : [], rowCount: storedActionRow ? 1 : 0 };
    }
    if (/UPDATE data_integrity_issues/i.test(sql) && /SET resolution_status/i.test(sql)) {
      currentIssueStatus = /resolution_status = 'open'/i.test(sql) ? 'open' : String(params[1] || 'resolved');
      return { rows: [], rowCount: 1 };
    }
    if (/UPDATE data_integrity_actions\s+SET rolled_back = TRUE/i.test(sql)) {
      if (storedActionRow) storedActionRow.rolled_back = true;
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });

  // Preview without approved === true must NOT mutate DB
  const preview = await resolveDataIntegrityIssue(executor, makeSession(), {
    issueId: 'DI_1463',
    resolutionAction: 'sync_from_rg',
    previewOnly: true
  });
  assert.equal(preview.previewOnly, true);
  assert.equal(currentEndDate, '2026-12-10');
  assert.ok(preview.discrepantFields?.some((d: any) => d.field === 'endDate' && d.rgValue === '2026-12-01'));

  // Non-preview without explicit approved === true must fail
  await assert.rejects(
    () => resolveDataIntegrityIssue(executor, makeSession(), {
      issueId: 'DI_1463',
      resolutionAction: 'sync_from_rg'
    }),
    /VALIDATION_ERROR/
  );
  assert.equal(currentEndDate, '2026-12-10');

  // Explicit approval mutates target field cleanly
  const applied = await resolveDataIntegrityIssue(executor, makeSession(), {
    issueId: 'DI_1463',
    resolutionAction: 'sync_from_rg',
    approved: true
  });
  assert.equal(applied.resolved, true);
  assert.equal(currentEndDate, '2026-12-01');
  assert.equal(currentIssueStatus, 'resolved');

  // Rollback restores prior value
  const rolledBack = await rollbackDataIntegrityAction(executor, makeSession(), { actionId: applied.actionId });
  assert.equal(rolledBack.rolledBack, true);
  assert.equal(currentEndDate, '2026-12-10');
  assert.equal(currentIssueStatus, 'open');
});

test('5. Real sync progress avoids hardcoded milestone lookup, supports indeterminate loading, PAUSED state, and Pause/Resume controls', async () => {
  const pausedMapped = mapBackendPhaseToSyncState('paused', false, 'paused');
  assert.equal(pausedMapped.lifecycleState, 'PAUSED');

  const indeterminateSnap = {
    ...createInitialSyncSnapshot(),
    lifecycleState: 'FETCHING' as const,
    stageOrder: 2,
    isSyncing: true,
    fetchedCount: 45,
    totalExpected: 0,
    currentPage: 2,
    totalPages: 0
  };
  const indProg = computeSyncStagesProgress(indeterminateSnap);
  assert.equal(indProg.isIndeterminate, true);
  assert.ok(indProg.percent > 0 && indProg.percent < 100);

  const exactProg = computeSyncStagesProgress({
    ...indeterminateSnap,
    fetchedCount: 125,
    totalExpected: 500
  });
  assert.equal(exactProg.isIndeterminate, false);
  assert.equal(exactProg.percent, 25);

  const pausedSnap = {
    ...indeterminateSnap,
    lifecycleState: 'PAUSED' as const,
    isSyncing: false,
    isCollapsed: true
  };
  assert.equal(computePullButtonMode(pausedSnap), 'mini-car');
  assert.ok(getSyncStageSubtitle(pausedSnap, 'ar').includes('إيقاف المزامنة مؤقتاً'));

  // Test pause & resume sync service contracts against mock DB
  let workerStatus = 'running';
  let isSyncingDb = true;
  let savedCursor = JSON.stringify({ page: 3, fetchedCount: 120 });
  const executor = createTxMockExecutor(async (sql, params = []) => {
    if (/SELECT is_syncing.*FROM sync_worker_state/i.test(sql)) {
      return { rows: [{ is_syncing: isSyncingDb, current_run_id: 'RUN_99' }], rowCount: 1 };
    }
    if (/UPDATE sync_worker_state/i.test(sql) && /SET status = 'paused'/i.test(sql)) {
      workerStatus = 'paused';
      isSyncingDb = false;
      return { rows: [], rowCount: 1 };
    }
    if (/INSERT INTO sync_checkpoints/i.test(sql)) {
      if (params[5]) savedCursor = String(params[5]);
      return { rows: [], rowCount: 1 };
    }
    if (/SELECT last_cursor, last_status FROM sync_checkpoints/i.test(sql)) {
      return { rows: [{ last_cursor: savedCursor, last_status: workerStatus }], rowCount: 1 };
    }
    if (/UPDATE sync_worker_state/i.test(sql) && /status = 'running'/i.test(sql)) {
      workerStatus = 'running';
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });

  const pauseRes = await requestPauseCurrentSync(executor, { id: 'EMP_DEV_1', name: 'Dev' });
  assert.equal(pauseRes.paused, true);
  assert.equal(pauseRes.phase, 'paused');
  assert.equal(workerStatus, 'paused');

  // Verify resumeCurrentSync sets state back to running & invokes pull safely
  let resumeCalled = false;
  const mockResumeExec = createTxMockExecutor(async (sql, params = []) => {
    if (/SELECT last_cursor, last_status FROM sync_checkpoints/i.test(sql)) {
      return { rows: [{ last_cursor: JSON.stringify({ page: 4 }), last_status: 'paused' }], rowCount: 1 };
    }
    if (/UPDATE sync_worker_state/i.test(sql) && /status = 'running'/i.test(sql)) {
      resumeCalled = true;
      return { rows: [], rowCount: 1 };
    }
    if (/FROM settings|SELECT key, value FROM settings/i.test(sql)) {
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  });
  await resumeCurrentSync(mockResumeExec, { id: 'EMP_DEV_1', name: 'Dev' }, { autoCheckMissing: false }, (async () => new Response('{}', { status: 401 })) as any).catch(() => undefined);
  assert.equal(resumeCalled, true);
});
