import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  DEFAULT_AUTO_SYNC_SECONDS,
  SHORT_INTERVAL_WARNING_THRESHOLD_SECONDS,
  isShortIntervalWarning,
  normalizeAutoSyncConfig,
  validateAutoSyncSettingsInput
} from '../backend/autoSyncLogic';
import { hashToken, type AuthSession } from '../backend/auth';
import { AUDIT_AND_HEALTH_MIGRATIONS, type DbClient, type DbExecutor, type QueryResult, type QueryResultRow } from '../backend/db';
import {
  getDatabaseHealthCenterReport,
  retryHealthCenterFailedSync,
  runDatabaseHealthCenterScan
} from '../backend/healthCenter';
import {
  cancelOutboxPreview,
  getActiveOutboxPreviewState,
  getOutboxCleanupPreview
} from '../backend/outboxPreviewService';
import {
  getDeveloperSyncDiagnostics,
  getShiftHandoverDataset,
  pauseAutoSync,
  resumeAutoSync,
  stopCurrentSync
} from '../backend/queries';
import { dispatchCrmRequest } from '../backend/router';
import { getActiveSyncRunState } from '../backend/syncService';

const require = createRequire(import.meta.url);
const core = require('../assets/js/core.js');

function makeSession(role: string, permissions: string[] = []): AuthSession {
  const nowIso = new Date().toISOString();
  return {
    tokenHash: `hash_${role}`,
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

function createDevSession(): AuthSession {
  return makeSession('developer', ['manage_developer_tools', 'manage_settings', 'sync_data', 'view_reservations']);
}

function createSupervisorSession(): AuthSession {
  return makeSession('supervisor', ['view_reservations', 'sync_data', 'manage_settings']);
}

function createAgentSession(): AuthSession {
  return makeSession('agent', ['view_reservations']);
}

function createMockExecutor(
  handler: (sql: string, params?: any[]) => Promise<{ rows: any[]; rowCount: number }>
): DbExecutor {
  const query = async <T extends QueryResultRow = any>(sql: string, params?: any[]): Promise<QueryResult<T>> => {
    const res = await handler(sql, params);
    return res as QueryResult<T>;
  };
  return {
    query,
    async withTransaction<R>(fn: (tx: DbClient) => Promise<R>): Promise<R> {
      return fn({ query });
    }
  };
}

test('Auto-Sync optimization: 5-minute default, non-blocking <60s warning, pause/resume/stop, Run ID diagnostics, and api vs db ms', async () => {
  assert.equal(DEFAULT_AUTO_SYNC_SECONDS, 300, 'Safe default auto-sync interval must be 300s (5 minutes)');
  assert.equal(SHORT_INTERVAL_WARNING_THRESHOLD_SECONDS, 60);

  // <60s triggers UI warning flag but still validates cleanly (1s..12h range)
  assert.equal(isShortIntervalWarning(10), true);
  assert.equal(isShortIntervalWarning(59), true);
  assert.equal(isShortIntervalWarning(60), false);
  assert.equal(isShortIntervalWarning(300), false);

  const vShort = validateAutoSyncSettingsInput({ enabled: true, value: 15, unit: 'seconds' });
  assert.equal(vShort.valid, true);
  assert.equal(vShort.intervalSeconds, 15);

  const defaults = normalizeAutoSyncConfig({});
  assert.equal(defaults.intervalSeconds, 300);
  assert.equal(defaults.value, 5);
  assert.equal(defaults.unit, 'minutes');

  assert.ok(
    AUDIT_AND_HEALTH_MIGRATIONS.some((m) => m.id === '2026_11_29_014_sync_observability_and_control'),
    'Migration 014 must exist in AUDIT_AND_HEALTH_MIGRATIONS'
  );

  // Mock DB for pauseAutoSync, resumeAutoSync, stopCurrentSync, getDeveloperSyncDiagnostics
  const workerRow: Record<string, any> = {
    id: 'primary',
    status: 'running',
    is_syncing: true,
    locked_by: 'WORKER_HOST_1',
    lock_expires_at: new Date(Date.now() + 60_000).toISOString(),
    auto_sync_enabled: true,
    interval_seconds: 300,
    interval_value: 5,
    interval_unit: 'minutes',
    current_run_id: 'RUN_TEST_101',
    last_successful_run_id: 'RUN_TEST_100',
    api_response_ms: 420,
    db_processing_ms: 110,
    avg_duration_ms: 530,
    last_duration_ms: 530,
    failed_count: 0,
    retry_count: 0,
    remaining_count: 0,
    concurrent_detected_count: 1,
    paused_by: '',
    paused_at: null,
    stop_requested_at: null,
    last_run_at: new Date().toISOString(),
    last_success_at: new Date().toISOString(),
    next_run_at: new Date(Date.now() + 300_000).toISOString(),
    error_count: 0,
    consecutive_errors: 0,
    last_error: ''
  };
  const settingsKv: Record<string, string> = { auto_sync_enabled: 'true', auto_sync_interval_seconds: '300' };
  const logs = [
    {
      id: 'SLOG_1',
      run_id: 'RUN_TEST_100',
      triggered_by_id: 'EMP_DEVELOPER',
      triggered_by_name: 'Dev',
      status: 'success',
      imported_count: 10,
      updated_count: 5,
      extensions_count: 2,
      pages_fetched: 2,
      duration_ms: 530,
      api_response_ms: 420,
      db_processing_ms: 110,
      failed_count: 0,
      retry_count: 0,
      remaining_count: 0,
      cancelled: false,
      error_message: '',
      started_at: '2026-11-29T10:00:00.000Z',
      finished_at: '2026-11-29T10:00:01.000Z'
    },
    {
      id: 'SLOG_2',
      run_id: 'RUN_FAIL_99',
      triggered_by_id: 'SYSTEM',
      triggered_by_name: 'Auto',
      status: 'error',
      imported_count: 0,
      updated_count: 0,
      extensions_count: 0,
      pages_fetched: 1,
      duration_ms: 6100,
      api_response_ms: 5900,
      db_processing_ms: 200,
      failed_count: 3,
      retry_count: 1,
      remaining_count: 3,
      cancelled: false,
      error_message: 'RG_TIMEOUT',
      started_at: '2026-11-29T09:50:00.000Z',
      finished_at: '2026-11-29T09:50:06.000Z'
    }
  ];

  const exec = createMockExecutor(async (sql, params = []) => {
    const clean = sql.replace(/\s+/g, ' ').trim();
    if (clean.startsWith('INSERT INTO settings')) {
      if (clean.includes("'auto_sync_enabled', 'false'")) {
        settingsKv.auto_sync_enabled = 'false';
      } else if (clean.includes("'auto_sync_enabled', 'true'")) {
        settingsKv.auto_sync_enabled = 'true';
      } else if (params.length >= 2) {
        settingsKv[String(params[0] || '')] = String(params[1] || '');
      }
      return { rows: [], rowCount: 1 };
    }
    if (clean.includes('FROM settings')) {
      return {
        rows: Object.entries(settingsKv).map(([key, value]) => ({ key, value })),
        rowCount: Object.keys(settingsKv).length
      };
    }
    if (clean.startsWith("INSERT INTO sync_worker_state (id) VALUES ('primary')")) {
      return { rows: [], rowCount: 1 };
    }
    if (clean.includes('UPDATE sync_worker_state') && clean.includes("status = 'stopped'")) {
      workerRow.status = 'stopped';
      workerRow.auto_sync_enabled = false;
      workerRow.next_run_at = null;
      workerRow.paused_by = params[0];
      workerRow.paused_at = params[1];
      return { rows: [], rowCount: 1 };
    }
    if (clean.includes('UPDATE sync_worker_state') && clean.includes("status = 'running'")) {
      workerRow.status = 'running';
      workerRow.auto_sync_enabled = true;
      workerRow.next_run_at = params[3];
      workerRow.paused_by = '';
      workerRow.paused_at = null;
      return { rows: [], rowCount: 1 };
    }
    if (clean.includes('UPDATE sync_worker_state') && clean.includes('stop_requested_at')) {
      workerRow.stop_requested_at = params[0];
      return { rows: [], rowCount: 1 };
    }
    if (clean.includes('FROM sync_worker_state')) {
      return { rows: [workerRow], rowCount: 1 };
    }
    if (clean.includes('FROM sync_log')) {
      return { rows: logs, rowCount: logs.length };
    }
    if (clean.includes('FROM sync_checkpoints')) {
      return { rows: [], rowCount: 0 };
    }
    if (clean.includes('SELECT NOW() AS server_time')) {
      return { rows: [{ server_time: new Date() }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });

  const dev = createDevSession();
  const agent = createAgentSession();

  // RBAC: agent cannot control sync or view developer sync diagnostics
  await assert.rejects(() => pauseAutoSync(exec, agent), /FORBIDDEN/);
  await assert.rejects(() => resumeAutoSync(exec, agent), /FORBIDDEN/);
  await assert.rejects(() => stopCurrentSync(exec, agent), /FORBIDDEN/);
  await assert.rejects(() => getDeveloperSyncDiagnostics(exec, agent), /FORBIDDEN/);
  await assert.rejects(() => getDeveloperSyncDiagnostics(exec, createSupervisorSession()), /FORBIDDEN/);

  // Developer pauses -> stopped
  const paused = await pauseAutoSync(exec, dev);
  assert.equal(paused.paused, true);
  assert.equal(settingsKv.auto_sync_enabled, 'false');
  assert.equal(workerRow.status, 'stopped');

  // Developer resumes -> running
  const resumed = await resumeAutoSync(exec, dev);
  assert.equal(resumed.resumed, true);
  assert.equal(settingsKv.auto_sync_enabled, 'true');
  assert.equal(workerRow.status, 'running');

  // Stop active sync sets stop_requested_at cleanly
  const stopped = await stopCurrentSync(exec, dev);
  assert.equal(stopped.stopped, true);
  assert.ok(workerRow.stop_requested_at);
  assert.equal(getActiveSyncRunState(), null);

  // Diagnostics separates API vs DB ms, filters by Run ID, exposes failed/slow/locks
  const diagAll = await getDeveloperSyncDiagnostics(exec, dev, {});
  assert.equal(diagAll.lockState.currentRunId, 'RUN_TEST_101');
  assert.equal(diagAll.lockState.lastSuccessfulRunId, 'RUN_TEST_100');
  assert.equal(diagAll.lockState.concurrentDetectedCount, 1);
  assert.equal(diagAll.failedLogs.length, 1);
  assert.equal(diagAll.slowLogs.length, 1);

  const diagFiltered = await getDeveloperSyncDiagnostics(exec, dev, { runId: 'RUN_FAIL_99' });
  assert.equal(diagFiltered.logs.length, 1);
  assert.equal(diagFiltered.logs[0].runId, 'RUN_FAIL_99');
  assert.equal(diagFiltered.logs[0].apiResponseMs, 5900);
  assert.equal(diagFiltered.logs[0].dbProcessingMs, 200);
});

test('Outbox preview executes strict read-only SQL, assigns PRV_ Run ID, and supports developer cancelOutboxPreview', async () => {
  const executedSql: string[] = [];
  const exec = createMockExecutor(async (sql) => {
    executedSql.push(sql);
    if (/FROM sheets_mirror_outbox\s+GROUP BY/i.test(sql)) {
      return { rows: [], rowCount: 0 };
    }
    if (/FROM sheets_mirror_outbox/i.test(sql) && /COUNT\(\*\)::int AS total_cnt/i.test(sql)) {
      return {
        rows: [{
          total_cnt: 2,
          completed_cnt: 2,
          canonical_completed_cnt: 2,
          legacy_sent_cnt: 0,
          dead_letter_cnt: 0,
          canonical_dead_letter_cnt: 0,
          legacy_failed_cnt: 0,
          retry_cnt: 0,
          pending_cnt: 0,
          processing_cnt: 0,
          unknown_cnt: 0,
          safe_to_archive_cnt: 2,
          keep_active_cnt: 0,
          manual_review_cnt: 0,
          uncertain_cnt: 0,
          total_payload_bytes: 256,
          safe_archive_payload_bytes: 256
        }],
        rowCount: 1
      };
    }
    if (/pg_total_relation_size/i.test(sql)) {
      return { rows: [{ table_total_bytes: 8192, table_heap_bytes: 4096 }], rowCount: 1 };
    }
    if (/AS reservations_cnt/i.test(sql)) {
      return {
        rows: [{
          reservations_cnt: 459,
          customers_cnt: 210,
          extensions_cnt: 45,
          follow_ups_cnt: 120,
          problems_cnt: 12,
          customer_notes_cnt: 30,
          notifications_cnt: 8
        }],
        rowCount: 1
      };
    }
    if (/COUNT\(\*\)::int AS cnt FROM sheets_mirror_outbox/i.test(sql)) {
      return { rows: [{ cnt: 0 }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });

  const dev = createDevSession();
  const supervisor = createSupervisorSession();

  await assert.rejects(() => cancelOutboxPreview(exec, supervisor, {}), /FORBIDDEN/);

  const preview = await getOutboxCleanupPreview(exec, dev, { page: 1, pageSize: 25 });
  assert.equal(preview.previewOnly, true);
  assert.match(String(preview.runId), /^PRV_/);
  assert.equal(preview.state, 'completed');
  assert.equal(preview.processedCount, 2);
  assert.equal(preview.remainingCount, 0);

  const cancelled = await cancelOutboxPreview(exec, dev, { runId: preview.runId });
  assert.equal(cancelled.stopped, true);
  assert.equal(cancelled.state, 'stopped');

  const state = getActiveOutboxPreviewState();
  assert.equal(state.runId, preview.runId);
  assert.equal(state.state, 'completed');

  for (const sql of executedSql) {
    assert.ok(!/\b(INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE|CREATE)\b/i.test(sql));
  }
});

test('Database Health Center returns all 4 sections, enforces developer RBAC, and builds sanitized technical export', async () => {
  const dev = createDevSession();
  const healthRuns: any[] = [];
  const mockExec = createMockExecutor(async (sql, params = []) => {
    if (sql.includes('INSERT INTO health_center_runs')) {
      healthRuns.unshift({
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
    if (sql.includes('FROM health_center_runs')) return { rows: healthRuns, rowCount: healthRuns.length };
    if (sql.includes('SELECT 1 AS ok')) return { rows: [{ ok: 1, pg_version: 'PostgreSQL 16.4', db_name: 'neondb' }], rowCount: 1 };
    if (sql.includes("FROM sync_worker_state WHERE id = 'primary'")) {
      return {
        rows: [{
          id: 'primary',
          status: 'running',
          is_syncing: false,
          auto_sync_enabled: true,
          interval_seconds: 300,
          last_duration_ms: 410,
          error_count: 0,
          consecutive_errors: 0,
          last_error: ''
        }],
        rowCount: 1
      };
    }
    if (sql.includes('UPDATE sheets_mirror_outbox')) {
      return { rows: [{ id: 'OUT_1' }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });

  const repBefore = await getDatabaseHealthCenterReport(mockExec, dev);
  assert.equal(repBefore.hasScanned, false);
  assert.ok(repBefore.sections.database_health);
  assert.ok(repBefore.sections.schema_integrity);
  assert.ok(repBefore.sections.data_integrity);
  assert.ok(repBefore.sections.sync_health);

  const scanned = await runDatabaseHealthCenterScan(mockExec, dev, { section: 'database_health' });
  assert.equal(scanned.sections.database_health.connected, true);
  assert.equal(scanned.sections.database_health.status, 'healthy');

  const retryOut = await retryHealthCenterFailedSync(mockExec, dev, { mode: 'outbox_transient', limit: 5 });
  assert.equal(retryOut.requeuedCount, 1);

  // Router RBAC denies supervisor on healthCenter and outboxPreview routes
  const supTok = 'sup-hc-token';
  const supHash = hashToken(supTok);
  const rbacExec = createMockExecutor(async (sql) => {
    if (sql.includes('to_regclass(')) return { rows: [{ reg: 'employees', all_ok: true }], rowCount: 1 };
    if (sql.includes('COUNT(*)::int AS cnt FROM employees')) return { rows: [{ cnt: 1 }], rowCount: 1 };
    if (sql.includes('FROM sessions') && sql.includes('token_hash = $1')) {
      return {
        rows: [{
          token_hash: supHash,
          employee_id: 'EMP_SUP',
          username: 'sup',
          role: 'supervisor',
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
          id: 'EMP_SUP',
          name: 'Supervisor',
          emp_username: 'sup',
          phone: '',
          email: '',
          job_title: 'Supervisor',
          emp_role: 'supervisor',
          permissions_json: ['view_reservations', 'sync_data', 'manage_settings'],
          status: 'active',
          ui_overrides_json: {},
          last_activity: new Date().toISOString(),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        }],
        rowCount: 1
      };
    }
    return { rows: [], rowCount: 0 };
  });

  for (const action of ['getDatabaseHealthCenterReport', 'getOutboxCleanupPreview', 'cancelOutboxPreview', 'getDeveloperSyncDiagnostics']) {
    const res = await dispatchCrmRequest(rbacExec, { action, token: supTok, payload: {} });
    assert.equal(res.success, false, `Expected ${action} to deny supervisor`);
    assert.equal(res.error, 'FORBIDDEN');
  }
});

test('renderResultsCounterHtml formats Arabic/English zero, filtered, unfiltered, and paginated counts with tabular-nums', () => {
  const zeroFilteredAr = core.renderResultsCounterHtml({ total: 0, displayedCount: 0, isFiltered: true, lang: 'ar' });
  assert.match(zeroFilteredAr, /rg-results-counter/);
  assert.match(zeroFilteredAr, /لا توجد نتائج مطابقة/);

  const zeroUnfilteredEn = core.renderResultsCounterHtml({
    total: 0,
    displayedCount: 0,
    isFiltered: false,
    lang: 'en',
    entityLabelEn: 'bookings'
  });
  assert.match(zeroUnfilteredEn, /0 bookings/);

  const paginatedAr = core.renderResultsCounterHtml({
    total: 459,
    displayedCount: 50,
    page: 2,
    pageSize: 50,
    lang: 'ar',
    entityLabelAr: 'حجز'
  });
  assert.match(paginatedAr, /51–100/);
  assert.match(paginatedAr, /459/);
  assert.match(paginatedAr, /tabular-nums/);

  const paginatedEn = core.renderResultsCounterHtml({
    total: 459,
    displayedCount: 9,
    page: 10,
    pageSize: 50,
    lang: 'en',
    entityLabelEn: 'bookings'
  });
  assert.match(paginatedEn, /451–459/);
  assert.match(paginatedEn, /459/);

  const filteredTotalAr = core.renderResultsCounterHtml({
    total: 18,
    displayedCount: 18,
    isFiltered: true,
    lang: 'ar',
    entityLabelAr: 'عميل'
  });
  assert.match(filteredTotalAr, /عرض.*1–18.*من إجمالي.*18.*عميل/);
});

test('Shift Handover: getShiftHandoverDataset returns >200 active bookings without 200-row truncation + baselineStats', async () => {
  const manyRows = Array.from({ length: 260 }, (_, idx) => ({
    id: `RES_${idx + 1}`,
    reservation_number: `RG-${1000 + idx}`,
    source_reservation_id: String(1000 + idx),
    reference_number: String(1000 + idx),
    customer_name: `عميل ${idx + 1}`,
    customer_phone: '0501234567',
    customer_email: '',
    customer_id_number: '',
    company_name: 'بدجت',
    branch_name: 'الرياض',
    car_name: 'كامري',
    start_date: '2026-11-29',
    end_date: '2026-12-01',
    original_status_code: idx < 5 ? 'cancelled' : (idx < 9 ? 'rejected' : 'confirmed'),
    original_status_ar: idx < 5 ? 'ملغي' : (idx < 9 ? 'مرفوض' : 'مؤكد'),
    internal_status: idx < 5 ? 'ملغي' : (idx < 9 ? 'مرفوض' : 'تم الحجز'),
    is_source_cancelled: idx < 5,
    is_source_rejected: idx >= 5 && idx < 9,
    total_amount: 500,
    paid_amount: 500,
    extensions_count: 0,
    extensions_amount: 0,
    has_extensions: false,
    has_problem: false,
    assigned_employee_ids: [],
    assigned_employee_names: [],
    is_followed: false,
    created_at: '2026-11-29T08:00:00.000Z',
    updated_at: '2026-11-29T08:00:00.000Z'
  }));

  const exec = createMockExecutor(async (sql) => {
    if (sql.includes('FROM settings')) return { rows: [{ key: 'allow_agent_view_all', value: 'true' }], rowCount: 1 };
    if (sql.includes('FROM reservations r')) return { rows: manyRows, rowCount: manyRows.length };
    if (sql.includes('FROM sync_worker_state')) return { rows: [{ last_success_at: '2026-11-29T10:00:00.000Z' }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });

  const ds = await getShiftHandoverDataset(exec, createDevSession());
  assert.equal(ds.reservations.length, 260, 'Must return all 260 reservations without 200-row cap');
  assert.equal(ds.baselineStats.total, 260);
  assert.equal(ds.baselineStats.cancelled, 5);
  assert.equal(ds.baselineStats.rejected, 4);
  assert.equal(ds.baselineStats.active, 251);
  assert.equal(ds.baselineStats.lastPulledAt, '2026-11-29T10:00:00.000Z');
});

test('Shift Handover: Riyadh UTC+3 date-only full-day overlap and diagnoseShiftHandoverExclusions categorize every booking transparently', () => {
  // 2026-11-29 22:00 Riyadh (+03:00) == 2026-11-29T19:00:00.000Z
  // Previous window with 8h preset: 14:00..22:00 Riyadh -> should overlap date-only '2026-11-29' (00:00..23:59:59.999 Riyadh)
  // AND custom range 01:00..04:00 Riyadh on 2026-11-29 MUST STILL match date-only '2026-11-29' (unlike noon-coercion)!
  const nowMs = Date.parse('2026-11-29T19:00:00.000Z');
  const earlyMorningWin = core.resolveShiftWindow('custom', '2026-11-29', '2026-11-29', nowMs, {
    timeFrom: '01:00',
    timeTo: '04:00'
  });

  const reservations = [
    {
      id: 'R_DATEONLY_CLOSED',
      reservationNumber: 'RG-D1',
      customerName: 'سارة',
      internalStatus: 'تم الاستلام',
      endDate: '2026-11-29',
      lastUpdatedAt: ''
    },
    {
      id: 'R_OLD_CANCELLED',
      reservationNumber: 'RG-C1',
      customerName: 'فهد',
      internalStatus: 'ملغي',
      isSourceCancelled: true,
      endDate: '2026-11-20',
      lastUpdatedAt: '2026-11-20T10:00:00.000Z'
    },
    {
      id: 'R_OLD_CLOSED',
      reservationNumber: 'RG-CL1',
      customerName: 'ريم',
      internalStatus: 'تم الاستلام',
      endDate: '2026-11-20',
      lastUpdatedAt: '2026-11-20T10:00:00.000Z'
    },
    {
      id: 'R_HEALTHY_ACTIVE',
      reservationNumber: 'RG-ACT1',
      customerName: 'عمر',
      internalStatus: 'تم التسليم',
      assignedEmployeeIds: ['EMP_1'],
      isFollowed: true,
      startDate: '2026-11-25',
      endDate: '2026-12-10',
      lastUpdatedAt: '2026-11-25T10:00:00.000Z'
    },
    {
      id: 'R_PENDING',
      reservationNumber: 'RG-P1',
      customerName: 'سلمان',
      internalStatus: 'تم الإنشاء',
      assignedEmployeeIds: [],
      isFollowed: false,
      startDate: '2026-11-29',
      endDate: '2026-12-03'
    }
  ];

  const diag = core.diagnoseShiftHandoverExclusions({
    reservations,
    followUps: [],
    shiftWindow: earlyMorningWin,
    nowMs,
    baselineStats: { total: 5, active: 4, cancelled: 1, rejected: 0 }
  });

  // Date-only closed booking MUST be included even in 01:00..04:00 Riyadh window (full-day overlap, no noon bug!)
  assert.ok(diag.included.some((x: any) => x.id === 'R_DATEONLY_CLOSED' && x.includedInSections.includes('closedReservations')));
  assert.ok(diag.included.some((x: any) => x.id === 'R_PENDING' && x.includedInSections.includes('pendingReservations')));

  const excCancelled = diag.excluded.find((x: any) => x.id === 'R_OLD_CANCELLED');
  const excClosed = diag.excluded.find((x: any) => x.id === 'R_OLD_CLOSED');
  const excHealthy = diag.excluded.find((x: any) => x.id === 'R_HEALTHY_ACTIVE');

  assert.equal(excCancelled.exclusionReasonCode, 'cancelled_or_rejected_outside_window');
  assert.equal(excClosed.exclusionReasonCode, 'closed_outside_window');
  assert.equal(excHealthy.exclusionReasonCode, 'already_followed_healthy');
  assert.equal(diag.summary.totalEvaluated, 5);
  assert.equal(diag.summary.includedCount + diag.summary.excludedCount, 5);

  // Handover UI & stylesheet guard checks
  const handoverJs = fs.readFileSync(path.resolve(process.cwd(), 'assets/js/handover.js'), 'utf8');
  assert.match(handoverJs, /getShiftHandoverDataset/);
  assert.match(handoverJs, /ho-results-counter/);
  assert.match(handoverJs, /diagnoseShiftHandoverExclusions/);
});
