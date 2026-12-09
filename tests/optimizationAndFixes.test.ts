import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { crmCore, type AuthSession } from '../backend/auth';
import type { DbClient, DbExecutor, QueryResult, QueryResultRow } from '../backend/db';
import {
  cancelOutboxPreview,
  getOutboxCleanupPreview
} from '../backend/outboxPreviewService';
import * as queries from '../backend/queries';
import { rgFetchWithRetry } from '../backend/rgApiClient';
import { ingestIncrementalSyncBatch } from '../backend/syncService';

function createSession(role = 'developer', permissions: string[] = []): AuthSession {
  const nowIso = new Date().toISOString();
  return {
    tokenHash: 'opt-test-hash',
    employeeId: `EMP_${role.toUpperCase()}`,
    username: role,
    role,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    user: {
      id: `EMP_${role.toUpperCase()}`,
      name: `${role} User`,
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
  handler: (sql: string, params?: any[]) => Promise<{ rows: any[]; rowCount: number }>,
  onTxCommitOrRollback?: (phase: 'start' | 'commit' | 'rollback', idx: number) => void
): DbExecutor {
  let txSeq = 0;
  const query = async <T extends QueryResultRow = any>(sql: string, params?: any[]): Promise<QueryResult<T>> => {
    const res = await handler(sql, params);
    return res as QueryResult<T>;
  };
  return {
    query,
    async withTransaction<R>(fn: (tx: DbClient) => Promise<R>): Promise<R> {
      const idx = ++txSeq;
      onTxCommitOrRollback?.('start', idx);
      try {
        const result = await fn({ query });
        onTxCommitOrRollback?.('commit', idx);
        return result;
      } catch (err) {
        onTxCommitOrRollback?.('rollback', idx);
        throw err;
      }
    }
  };
}

test('rgFetchWithRetry uses exponential backoff with jitter and aborts cleanly via signal', async () => {
  let calls = 0;
  let retries = 0;
  const timestamps: number[] = [];
  const resp = await rgFetchWithRetry('https://example.invalid/test', {
    headers: { Authorization: 'Bearer valid_token_value_here' },
    maxRetries: 3,
    retryBaseDelayMs: 30,
    onRetry: () => {
      retries += 1;
    },
    fetchFn: (async () => {
      calls += 1;
      timestamps.push(Date.now());
      if (calls < 3) {
        return new Response('retry', { status: 503 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as any
  });
  assert.equal(resp.status, 200);
  assert.equal(calls, 3);
  assert.equal(retries, 2);
  const firstGap = timestamps[1] - timestamps[0];
  const secondGap = timestamps[2] - timestamps[1];
  assert.ok(firstGap >= 20, `expected first retry wait >= 20ms, got ${firstGap}`);
  assert.ok(secondGap >= 45, `expected second exponential retry wait >= 45ms, got ${secondGap}`);

  // External AbortSignal cancels retry sleep immediately
  const ac = new AbortController();
  let abortedAttempts = 0;
  setTimeout(() => ac.abort(), 15);
  await assert.rejects(
    () =>
      rgFetchWithRetry('https://example.invalid/abort', {
        headers: { Authorization: 'Bearer valid_token_value_here' },
        maxRetries: 4,
        retryBaseDelayMs: 500,
        signal: ac.signal,
        fetchFn: (async () => {
          abortedAttempts += 1;
          return new Response('fail', { status: 503 });
        }) as any
      }),
    (err: any) => Boolean(err && err.isSyncCancelled)
  );
  assert.equal(abortedAttempts, 1);
});

test('Sync decouples Phase 1 Reservations TX from Phase 2 Extensions TX so extension errors never roll back committed reservations', async () => {
  const txEvents: string[] = [];
  const committedReservations = new Map<string, any>();
  const exec = createMockExecutor(
    async (sql, params = []) => {
      if (sql.includes('INSERT INTO reservations') && sql.includes('ON CONFLICT')) {
        const id = String(params[0] || '');
        const resNum = String(params[1] || '');
        committedReservations.set(id, { id, reservationNumber: resNum });
        return { rows: [{ id, inserted: true }], rowCount: 1 };
      }
      if (sql.includes('INSERT INTO customers') && sql.includes('ON CONFLICT')) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes('SELECT id, reservation_number, source_reservation_id') && sql.includes('FROM reservations')) {
        throw new Error('SIMULATED_EXTENSION_DB_TIMEOUT');
      }
      if (sql.includes('SELECT COUNT(*)::int AS cnt FROM reservations')) {
        return { rows: [{ cnt: committedReservations.size }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    (phase, idx) => {
      txEvents.push(`${phase}#${idx}`);
    }
  );

  const session = createSession('developer', ['sync_data', 'pull_reservations']);
  const res = await ingestIncrementalSyncBatch(exec, {
    actor: session.user,
    source: 'test_decoupled_tx',
    reservations: [
      {
        reservationId: '551100',
        reservationNumber: 'RG-DECOUPLED-1',
        clientName: 'خالد المنصور',
        clientMobile: '0551122334',
        companyArName: 'ذيب',
        receiveBranchArName: 'الرياض',
        carNameAr: 'كامري',
        startDate: '2026-11-29T10:00:00',
        endDate: '2026-12-01T10:00:00',
        reservationStatus: 'confirmed',
        total: 600
      }
    ],
    extensions: [
      {
        id: 'EXT_FAIL_1',
        extensionNumber: 'EXT-900-1',
        reservationNumber: 'RG-DECOUPLED-1',
        sourceReservationId: '551100',
        extendDays: 2,
        amount: 300,
        startDate: '2026-12-01',
        endDate: '2026-12-03'
      }
    ]
  });

  assert.equal(committedReservations.size, 1, 'Phase 1 Reservations TX must stay committed');
  assert.equal(res.importedCount, 1);
  assert.ok(txEvents.includes('commit#1'), 'Phase 1 TX must commit');
  assert.ok(txEvents.includes('rollback#2'), 'Phase 2 Extensions TX rollback must stay isolated');
  assert.ok(txEvents.includes('commit#3'), 'Phase 3 Audit/Log TX must still commit');
  assert.ok(res.failedCount >= 1, 'Extension failure must be surfaced in failedCount');
  assert.ok(res.failedRecords.some((f) => f.entityType === 'extension'));
});

test('Outbox Preview: prevents concurrent active runs, handles lightweight SQL fallback, cancels cooperatively, and stays strictly Read-Only', async () => {
  const devSession = createSession('developer', ['manage_developer_tools', 'manage_settings']);
  let triggerSlowBreakdown: () => void = () => undefined;
  let sawForbiddenWriteSql = false;

  const exec = createMockExecutor(async (sql) => {
    if (/^\s*(DELETE|UPDATE|INSERT|TRUNCATE|DROP|ALTER)\b/i.test(sql)) {
      sawForbiddenWriteSql = true;
    }
    if (sql.includes('pg_column_size') && !sql.includes('COALESCE(NULLIF(action')) {
      throw new Error('pg_column_size permission denied');
    }
    if (sql.includes('MIN(created_at) AS oldest_created_at')) {
      return {
        rows: [
          {
            total_cnt: 3,
            completed_cnt: 2,
            canonical_completed_cnt: 2,
            legacy_sent_cnt: 0,
            dead_letter_cnt: 0,
            canonical_dead_letter_cnt: 0,
            legacy_failed_cnt: 0,
            retry_cnt: 1,
            pending_cnt: 0,
            processing_cnt: 0,
            unknown_cnt: 0
          }
        ],
        rowCount: 1
      };
    }
    if (sql.includes('COALESCE(NULLIF(action')) {
      return new Promise((resolve) => {
        triggerSlowBreakdown = () => resolve({ rows: [], rowCount: 0 });
      });
    }
    return { rows: [], rowCount: 0 };
  });

  // Start run #1 (stalls on breakdown query)
  const p1 = getOutboxCleanupPreview(exec, devSession, { runId: 'PRV_LOCK_1' });
  await new Promise((r) => setTimeout(r, 15));

  // Concurrent run #2 without forceRestart is rejected cleanly
  await assert.rejects(
    () => getOutboxCleanupPreview(exec, devSession, { runId: 'PRV_LOCK_2' }),
    /PREVIEW_IN_PROGRESS/
  );

  // Stop Preview cooperates cleanly & releases lock
  const cancelRes = await cancelOutboxPreview(exec, devSession, { runId: 'PRV_LOCK_1' });
  assert.equal(cancelRes.wasRunning, true);
  assert.equal(cancelRes.state, 'stopping');

  triggerSlowBreakdown();
  const r1 = await p1;
  assert.equal(r1.state, 'stopped');
  assert.equal(r1.cancelled, true);
  assert.equal(r1.previewOnly, true);
  assert.equal(sawForbiddenWriteSql, false);

  // Run #3 after stop succeeds using fallback summary query cleanly
  const fastExec = createMockExecutor(async (sql) => {
    if (/^\s*(DELETE|UPDATE|INSERT|TRUNCATE|DROP|ALTER)\b/i.test(sql)) {
      sawForbiddenWriteSql = true;
    }
    if (sql.includes('pg_column_size') && !sql.includes('COUNT(*) FILTER (WHERE LOWER')) {
      throw new Error('pg_column_size unavailable');
    }
    if (sql.includes('pg_column_size')) {
      throw new Error('pg_column_size unavailable');
    }
    if (sql.includes('FROM sheets_mirror_outbox') && sql.includes('AS total_cnt')) {
      return {
        rows: [
          {
            total_cnt: 1,
            completed_cnt: 1,
            canonical_completed_cnt: 1,
            legacy_sent_cnt: 0,
            dead_letter_cnt: 0,
            canonical_dead_letter_cnt: 0,
            legacy_failed_cnt: 0,
            retry_cnt: 0,
            pending_cnt: 0,
            processing_cnt: 0,
            unknown_cnt: 0
          }
        ],
        rowCount: 1
      };
    }
    if (sql.includes('FROM sheets_mirror_outbox') && sql.includes('ORDER BY created_at DESC')) {
      return {
        rows: [
          {
            id: 'OB_FALLBACK_1',
            action: 'upsertReservation',
            entity_type: 'Reservation',
            entity_id: 'RES_1',
            status: 'completed',
            retry_count: 0,
            max_retries: 5,
            last_success_at: '2026-11-01T10:00:00.000Z',
            created_at: '2026-11-01T09:55:00.000Z',
            payload: { reservationNumber: 'RG-1' }
          }
        ],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });

  const okRes = await getOutboxCleanupPreview(fastExec, devSession, { runId: 'PRV_OK_AFTER_FALLBACK' });
  assert.equal(okRes.state, 'completed');
  assert.equal(okRes.summary.total, 1);
  assert.equal(okRes.items.length, 1);
  assert.equal(okRes.items[0].id, 'OB_FALLBACK_1');
  assert.equal(sawForbiddenWriteSql, false);
});

test('Results Counter renders standardized Arabic & English strings and queries return true paginated COUNT totals', async () => {
  const arHtml = crmCore.renderResultsCounterHtml({
    total: 156,
    displayedCount: 20,
    page: 1,
    pageSize: 20,
    lang: 'ar',
    entityLabelAr: 'نتيجة'
  });
  assert.match(arHtml, /عرض.*1–20.*من إجمالي.*156.*نتيجة/);

  const enHtml = crmCore.renderResultsCounterHtml({
    total: 156,
    displayedCount: 20,
    page: 2,
    pageSize: 20,
    lang: 'en',
    entityLabelEn: 'results'
  });
  assert.match(enHtml, /Showing.*21–40.*of.*156.*results/);

  const session = createSession('general_manager', ['view_all_logs']);
  const exec = createMockExecutor(async (sql, params = []) => {
    if (sql.includes('FROM notifications') && sql.includes('COUNT(DISTINCT id)')) {
      return { rows: [{ total_cnt: 42, unread_cnt: 7 }], rowCount: 1 };
    }
    if (sql.includes('FROM notifications') && sql.includes('LIMIT')) {
      assert.equal(params[2], 20);
      assert.equal(params[3], 20);
      return {
        rows: [
          { id: 'NTF_21', title: 'اختبار', message: 'رسالة', is_read: false, created_at: '2026-11-29T10:00:00Z' }
        ],
        rowCount: 1
      };
    }
    if (sql.includes('FROM activity_log') && sql.includes('COUNT(*)')) {
      return { rows: [{ cnt: 88 }], rowCount: 1 };
    }
    if (sql.includes('FROM activity_log') && sql.includes('LIMIT')) {
      return {
        rows: [{ id: 'ACT_1', user_id: 'EMP_1', user_name: 'أحمد', action_type: 'تعديل', created_at: '2026-11-29T10:00:00Z' }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });

  const notifData = await queries.getNotifications(exec, session, { page: 2, pageSize: 20 });
  assert.equal(notifData.total, 42);
  assert.equal(notifData.unreadCount, 7);
  assert.equal(notifData.page, 2);
  assert.equal(notifData.pageSize, 20);
  assert.equal(notifData.totalPages, 3);
  assert.equal(notifData.items.length, 1);

  const actData = await queries.getActivityLogs(exec, session, { page: 1, pageSize: 20 });
  assert.equal(actData.total, 88);
  assert.equal(actData.totalPages, 5);
  assert.equal(actData.items.length, 1);
});

test('Shift Handover fixes Asia/Riyadh naive timestamps, multi-day movement windows, Arabic problem statuses, and diagnostic metadata', async () => {
  // 1) Naive timestamp '2026-11-29T00:30:00' is Asia/Riyadh (+03:00), NOT UTC -> 2026-11-28T21:30:00.000Z
  const riyadhMidnight = crmCore.parseTimestampRangeLoose('2026-11-29T00:30:00');
  assert.equal(new Date(riyadhMidnight.startMs).toISOString(), '2026-11-28T21:30:00.000Z');

  // 2) Multi-day / yesterday shift window includes yesterday pickup/return movements AND closed bookings with extended dates inside window
  const nowRef = Date.parse('2026-11-29T11:00:00+03:00');
  const reservations = [
    {
      id: 'RES_YEST_PICKUP',
      reservationNumber: 'RG-YEST-1',
      customerName: 'سعد العتيبي',
      customerPhone: '0500001111',
      companyName: 'بدجت',
      branchName: 'الرياض',
      carName: 'أكسنت',
      startDate: '2026-11-28',
      startTime: '14:00',
      endDate: '2026-12-02',
      endTime: '14:00',
      internalStatus: 'تم الحجز',
      assignedEmployeeIds: ['EMP_1'],
      assignedEmployeeNames: ['فهد الحربي'],
      isFollowed: false
    },
    {
      id: 'RES_EXT_CLOSED',
      reservationNumber: 'RG-EXT-2',
      customerName: 'ناصر القحطاني',
      customerPhone: '0500002222',
      companyName: 'ذيب',
      branchName: 'جدة',
      carName: 'سوناتا',
      startDate: '2026-11-25',
      endDate: '2026-11-27',
      originalEndDate: '2026-11-27',
      extendedUntilDate: '2026-11-29',
      internalStatus: 'تم الإرجاع',
      originalStatusCode: 'completed',
      assignedEmployeeIds: ['EMP_2'],
      assignedEmployeeNames: ['سالم الدوسري'],
      isFollowed: true,
      updatedAt: '2026-11-29T09:00:00+03:00'
    },
    {
      id: 'RES_HEALTHY_EXCLUDED',
      reservationNumber: 'RG-EXCL-3',
      customerName: 'ماجد السبيعي',
      customerPhone: '0500003333',
      companyName: 'يلو',
      branchName: 'الدمام',
      carName: 'كامري',
      startDate: '2026-11-20',
      endDate: '2026-12-10',
      internalStatus: 'متابعة مستمرة',
      assignedEmployeeIds: ['EMP_1'],
      isFollowed: true
    }
  ];
  const employees = [
    { id: 'EMP_1', name: 'فهد الحربي' },
    { id: 'EMP_2', name: 'سالم الدوسري' }
  ];

  const summary = crmCore.computeShiftHandoverSummary({
    reservations,
    problems: [{ id: 'P1', reservationId: 'RES_YEST_PICKUP', status: 'جديدة', priority: 'مرتفع' }],
    followUps: [],
    preset: 'custom',
    dateFrom: '2026-11-28',
    dateTo: '2026-11-29',
    nowMs: nowRef
  });

  assert.ok(summary.todayMovements.some((m: any) => m.reservation.id === 'RES_YEST_PICKUP'), 'Multi-day custom window must include yesterday pickup');
  assert.ok(summary.closedReservations.some((r: any) => r.id === 'RES_EXT_CLOSED'), 'Closed booking with extendedUntilDate in window must appear');
  assert.equal(summary.openProblems.length, 1, 'Problem with status جديدة must appear in openProblems');

  const diag = crmCore.diagnoseShiftHandoverExclusions({
    reservations,
    followUps: [],
    employees,
    shiftWindow: summary.shiftWindow,
    preset: 'custom',
    dateFrom: '2026-11-28',
    dateTo: '2026-11-29',
    nowMs: nowRef
  });
  const exclRow = diag.excluded.find((x: any) => x.id === 'RES_HEALTHY_EXCLUDED');
  assert.ok(exclRow, 'Excluded booking must be listed in diagnostics');
  assert.equal(exclRow.employeeNamesLabel, 'فهد الحربي');
  assert.equal(exclRow.startDate, '2026-11-20');
  assert.equal(exclRow.endDate, '2026-12-10');
  assert.equal(exclRow.exclusionReasonCode, 'already_followed_healthy');

  // 3) getShiftHandoverDataset SQL query must NOT filter problems to hardcoded 'مفتوحة'/'جاري المعالجة'
  let capturedProblemsSql = '';
  const dsExec = createMockExecutor(async (sql) => {
    if (sql.includes('FROM problems')) capturedProblemsSql = sql;
    if (sql.includes('FROM reservations')) {
      return {
        rows: [
          {
            id: 'RES_1',
            reservation_number: 'RG-100',
            customer_name: 'عميل',
            customer_phone: '0500000000',
            assigned_employee_ids: [],
            assigned_employee_names: [],
            start_date: '2026-11-29',
            end_date: '2026-12-01'
          }
        ],
        rowCount: 1
      };
    }
    if (sql.includes('FROM problems')) {
      return {
        rows: [{ id: 'PRB_NEW', problem_number: 'PRB-1', status: 'جديدة', priority: 'مرتفع' }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });
  const ds = await queries.getShiftHandoverDataset(dsExec, createSession('developer', ['view_reservations']));
  assert.doesNotMatch(capturedProblemsSql, /مفتوحة/);
  assert.equal(ds.problems.length, 1);
  assert.equal(ds.problems[0].status, 'جديدة');
});

test('Core JS / Backend coreBridge & App JS mirrors remain byte-identical', () => {
  const coreA = fs.readFileSync(path.join(process.cwd(), 'assets/js/core.js'), 'utf8');
  const coreB = fs.readFileSync(path.join(process.cwd(), 'backend/coreBridge.cjs'), 'utf8');
  assert.equal(coreA, coreB, 'core.js and backend/coreBridge.cjs must stay byte-identical');

  const appA = fs.readFileSync(path.join(process.cwd(), 'assets/js/app.js'), 'utf8');
  const appB = fs.readFileSync(path.join(process.cwd(), 'src/assets/js/app.js'), 'utf8');
  assert.equal(appA, appB, 'assets/js/app.js and src/assets/js/app.js must stay byte-identical');
});
