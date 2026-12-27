import { crmCore, type AuthSession } from './auth.js';
import { runBoundedPromises, type DbExecutor } from './db.js';
import { redactSensitiveText } from './logger.js';
import {
  classifyOutboxPreviewItem,
  getStaticSchemaTimestampAuditFindings,
  type OutboxPreviewInputRow
} from './outboxPreviewLogic.js';
import { getRgTokenDiagnostics, getSyncSecretDiagnostics, resolveServerConfig } from './serverConfig.js';

function str(v: unknown, fallback = ''): string {
  if (v === null || v === undefined) return fallback;
  return String(v).trim();
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function toIso(v: unknown): string {
  if (!v) return '';
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? v.toISOString() : '';
  return String(v).trim();
}

export function assertDeveloperPreviewAccess(session: AuthSession | null | undefined): void {
  if (
    !session ||
    session.role !== 'developer' ||
    !crmCore.canUserPerform(session.user, 'manage_developer_tools')
  ) {
    throw new Error('FORBIDDEN: معاينة Outbox والتحكم في المزامنة متاحة للمبرمج (Developer) فقط.');
  }
}

interface ActiveOutboxPreviewRun {
  runId: string;
  state: 'running' | 'stopping' | 'stopped' | 'completed' | 'failed';
  cancelRequested: boolean;
  startedAt: string;
  startedMs: number;
  processedCount: number;
  remainingCount: number;
  currentStep: string;
  lastTable: string;
}

let activeOutboxPreviewRun: ActiveOutboxPreviewRun | null = null;
let latestOutboxPreviewSnapshot: Record<string, any> | null = null;

function generatePreviewRunId(): string {
  return `PRV_${Date.now().toString(36).toUpperCase()}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

export function getActiveOutboxPreviewState() {
  return activeOutboxPreviewRun
    ? { ...activeOutboxPreviewRun }
    : latestOutboxPreviewSnapshot
      ? { ...latestOutboxPreviewSnapshot }
      : {
          runId: '',
          state: 'ready',
          cancelRequested: false,
          startedAt: '',
          processedCount: 0,
          remainingCount: 0,
          currentStep: '',
          lastTable: ''
        };
}

function createPreviewCancelledError(runId: string, step: string): Error & { isPreviewCancelled?: boolean; runId?: string } {
  const err: any = new Error('PREVIEW_CANCELLED: تم إيقاف المعاينة يدوياً بواسطة المطور.');
  err.isPreviewCancelled = true;
  err.runId = runId;
  err.step = step;
  return err;
}

function throwIfPreviewCancelled(run: ActiveOutboxPreviewRun, step: string): void {
  if (run.cancelRequested) {
    run.state = 'stopped';
    run.currentStep = step;
    throw createPreviewCancelledError(run.runId, step);
  }
}

export async function cancelOutboxPreview(
  _executor: DbExecutor,
  session: AuthSession,
  payload: Record<string, any> = {}
) {
  assertDeveloperPreviewAccess(session);
  const targetRunId = str(payload.runId);
  if (activeOutboxPreviewRun && (!targetRunId || activeOutboxPreviewRun.runId === targetRunId)) {
    activeOutboxPreviewRun.cancelRequested = true;
    activeOutboxPreviewRun.state = 'stopping';
    return {
      stopped: true,
      wasRunning: true,
      runId: activeOutboxPreviewRun.runId,
      state: 'stopping',
      processedCount: activeOutboxPreviewRun.processedCount,
      remainingCount: activeOutboxPreviewRun.remainingCount,
      message: 'تم إرسال طلب إيقاف معاينة Outbox، جاري الإيقاف بأمان...'
    };
  }
  return {
    stopped: true,
    wasRunning: false,
    runId: latestOutboxPreviewSnapshot?.runId || targetRunId || '',
    state: 'stopped',
    processedCount: num(latestOutboxPreviewSnapshot?.processedCount, 0),
    remainingCount: 0,
    message: 'تم إيقاف المعاينة بنجاح.'
  };
}

async function queryOptionalReadOnly<T = any>(
  executor: DbExecutor,
  sql: string,
  params: any[] = []
): Promise<{ ok: boolean; rows: T[]; error?: string; durationMs: number }> {
  const t0 = Date.now();
  try {
    const res = await executor.query(sql, params);
    return { ok: true, rows: (res?.rows || []) as T[], durationMs: Math.max(0, Date.now() - t0) };
  } catch (err: any) {
    return { ok: false, rows: [], error: redactSensitiveText(err?.message || err), durationMs: Math.max(0, Date.now() - t0) };
  }
}

export async function getOutboxCleanupPreview(
  executor: DbExecutor,
  session: AuthSession,
  payload: Record<string, any> = {}
) {
  assertDeveloperPreviewAccess(session);

  const runId = str(payload.runId) || generatePreviewRunId();
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();

  if (
    activeOutboxPreviewRun &&
    activeOutboxPreviewRun.state === 'running' &&
    !activeOutboxPreviewRun.cancelRequested &&
    !payload?.forceRestart &&
    (Date.now() - activeOutboxPreviewRun.startedMs) < 120000
  ) {
    throw new Error(`CONFLICT: PREVIEW_IN_PROGRESS (${activeOutboxPreviewRun.runId}) معاينة Outbox قيد التنفيذ بالفعل — أوقف المعاينة الحالية أو انتظر انتهاءها.`);
  }

  // If a superseded/stopping preview run was still flagged, mark stopped without mutating DB
  if (activeOutboxPreviewRun) {
    activeOutboxPreviewRun.cancelRequested = true;
    activeOutboxPreviewRun.state = 'stopped';
  }

  const runState: ActiveOutboxPreviewRun = {
    runId,
    state: 'running',
    cancelRequested: false,
    startedAt,
    startedMs,
    processedCount: 0,
    remainingCount: 5,
    currentStep: 'init',
    lastTable: 'sheets_mirror_outbox'
  };
  activeOutboxPreviewRun = runState;

  const statusFilter = str(payload.status || 'all').toLowerCase();
  const classFilter = str(payload.classification || 'all').toLowerCase();
  const actionType = str(payload.actionType || '');
  const entityType = str(payload.entityType || '');
  const search = str(payload.search || '');
  const dateFrom = str(payload.dateFrom || '');
  const dateTo = str(payload.dateTo || '');
  const olderThanDays = Math.max(0, Math.min(3650, Math.round(num(payload.olderThanDays, 0))));
  const pageSize = Math.min(100, Math.max(10, Math.round(num(payload.pageSize, 25))));
  const requestedPage = Math.max(1, Math.round(num(payload.page, 1)));

  const queryErrors: Array<{ step: string; tableName: string; message: string; durationMs: number }> = [];
  let recordsRead = 0;

  try {
    throwIfPreviewCancelled(runState, 'summary');
    runState.currentStep = 'summary';
    runState.lastTable = 'sheets_mirror_outbox';

    // 1. Aggregate summary directly from Neon sheets_mirror_outbox (Read-Only, fast pg_column_size)
    const summarySql = `
      SELECT
        COUNT(*)::int AS total_cnt,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) IN ('completed', 'sent'))::int AS completed_cnt,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'completed')::int AS canonical_completed_cnt,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'sent')::int AS legacy_sent_cnt,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) IN ('dead_letter', 'failed'))::int AS dead_letter_cnt,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'dead_letter')::int AS canonical_dead_letter_cnt,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'failed')::int AS legacy_failed_cnt,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'retry')::int AS retry_cnt,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'pending')::int AS pending_cnt,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'processing')::int AS processing_cnt,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) NOT IN ('completed', 'sent', 'dead_letter', 'failed', 'retry', 'pending', 'processing'))::int AS unknown_cnt,
        COUNT(*) FILTER (
          WHERE LOWER(COALESCE(status, '')) IN ('completed', 'sent')
            AND COALESCE(action, '') <> 'deleteAllReservations'
            AND (last_success_at IS NOT NULL OR synced_at IS NOT NULL OR processed_at IS NOT NULL OR finished_at IS NOT NULL)
            AND ($1::int = 0 OR COALESCE(last_success_at, synced_at, processed_at, finished_at, updated_at, created_at) <= NOW() - ($1::int * INTERVAL '1 day'))
        )::int AS safe_to_archive_cnt,
        COUNT(*) FILTER (
          WHERE COALESCE(action, '') <> 'deleteAllReservations'
            AND (
              LOWER(COALESCE(status, '')) IN ('pending', 'processing', 'retry')
              OR (
                LOWER(COALESCE(status, '')) IN ('completed', 'sent')
                AND (last_success_at IS NOT NULL OR synced_at IS NOT NULL OR processed_at IS NOT NULL OR finished_at IS NOT NULL)
                AND $1::int > 0
                AND COALESCE(last_success_at, synced_at, processed_at, finished_at, updated_at, created_at) > NOW() - ($1::int * INTERVAL '1 day')
              )
            )
        )::int AS keep_active_cnt,
        COUNT(*) FILTER (
          WHERE COALESCE(action, '') = 'deleteAllReservations'
            OR LOWER(COALESCE(status, '')) IN ('dead_letter', 'failed')
            OR LOWER(COALESCE(status, '')) NOT IN ('completed', 'sent', 'dead_letter', 'failed', 'retry', 'pending', 'processing')
            OR (
              LOWER(COALESCE(status, '')) IN ('completed', 'sent')
              AND last_success_at IS NULL
              AND synced_at IS NULL
              AND processed_at IS NULL
              AND finished_at IS NULL
            )
        )::int AS manual_review_cnt,
        COUNT(*) FILTER (
          WHERE (
            LOWER(COALESCE(status, '')) IN ('completed', 'sent')
            AND last_success_at IS NULL
            AND synced_at IS NULL
            AND processed_at IS NULL
            AND finished_at IS NULL
          )
          OR (
            LOWER(COALESCE(status, '')) IN ('dead_letter', 'failed')
            AND LOWER(COALESCE(error_category, '') || ' ' || COALESCE(last_error, '')) ~ '(timeout|network|unknown|5xx|upstream)'
          )
          OR LOWER(COALESCE(status, '')) = 'processing'
          OR LOWER(COALESCE(status, '')) NOT IN ('completed', 'sent', 'dead_letter', 'failed', 'retry', 'pending', 'processing')
          OR (
            LOWER(COALESCE(status, '')) IN ('pending', 'processing', 'retry')
            AND COALESCE(idempotency_key, '') = ''
          )
        )::int AS uncertain_cnt,
        COALESCE(SUM(
          COALESCE(pg_column_size(payload), 0) +
          COALESCE(pg_column_size(error_history_json), 0) +
          COALESCE(pg_column_size(last_error_details_json), 0)
        ), 0)::bigint AS total_payload_bytes,
        COALESCE(SUM(
          CASE WHEN (
            LOWER(COALESCE(status, '')) IN ('completed', 'sent')
            AND COALESCE(action, '') <> 'deleteAllReservations'
            AND (last_success_at IS NOT NULL OR synced_at IS NOT NULL OR processed_at IS NOT NULL OR finished_at IS NOT NULL)
            AND ($1::int = 0 OR COALESCE(last_success_at, synced_at, processed_at, finished_at, updated_at, created_at) <= NOW() - ($1::int * INTERVAL '1 day'))
          ) THEN (
            COALESCE(pg_column_size(payload), 0) +
            COALESCE(pg_column_size(error_history_json), 0) +
            COALESCE(pg_column_size(last_error_details_json), 0)
          ) ELSE 0 END
        ), 0)::bigint AS safe_archive_payload_bytes,
        MIN(created_at) AS oldest_created_at,
        MAX(created_at) AS newest_created_at,
        MIN(COALESCE(last_success_at, synced_at, processed_at, finished_at, created_at)) FILTER (
          WHERE LOWER(COALESCE(status, '')) IN ('completed', 'sent')
            AND COALESCE(action, '') <> 'deleteAllReservations'
            AND (last_success_at IS NOT NULL OR synced_at IS NOT NULL OR processed_at IS NOT NULL OR finished_at IS NOT NULL)
        ) AS oldest_safe_archive_at,
        MAX(COALESCE(last_success_at, synced_at, processed_at, finished_at, created_at)) FILTER (
          WHERE LOWER(COALESCE(status, '')) IN ('completed', 'sent')
            AND COALESCE(action, '') <> 'deleteAllReservations'
            AND (last_success_at IS NOT NULL OR synced_at IS NOT NULL OR processed_at IS NOT NULL OR finished_at IS NOT NULL)
        ) AS newest_safe_archive_at,
        MAX(COALESCE(last_success_at, synced_at, processed_at, finished_at)) AS last_success_at,
        MAX(last_attempt_at) AS last_attempt_at
      FROM sheets_mirror_outbox
    `;

    const [summaryQ, sizeQ, coreCountsQ] = await runBoundedPromises([
      () => queryOptionalReadOnly(executor, summarySql, [olderThanDays]),
      () => queryOptionalReadOnly(
        executor,
        `SELECT
          CASE WHEN to_regclass('public.sheets_mirror_outbox') IS NOT NULL
            THEN pg_total_relation_size('sheets_mirror_outbox')::bigint
            ELSE 0::bigint
          END AS table_total_bytes,
          CASE WHEN to_regclass('public.sheets_mirror_outbox') IS NOT NULL
            THEN pg_relation_size('sheets_mirror_outbox')::bigint
            ELSE 0::bigint
          END AS table_heap_bytes`
      ),
      () => queryOptionalReadOnly(
        executor,
        `SELECT
          (SELECT COUNT(*)::int FROM reservations WHERE deleted_at IS NULL) AS reservations_cnt,
          (SELECT COUNT(*)::int FROM customers) AS customers_cnt,
          (SELECT COUNT(*)::int FROM extensions) AS extensions_cnt,
          (SELECT COUNT(*)::int FROM follow_ups) AS follow_ups_cnt,
          (SELECT COUNT(*)::int FROM problems) AS problems_cnt,
          (SELECT COUNT(*)::int FROM customer_notes WHERE deleted_at IS NULL) AS customer_notes_cnt,
          (SELECT COUNT(*)::int FROM notifications WHERE deleted_at IS NULL) AS notifications_cnt`
      )
    ], 2);

    let effectiveSummaryQ = summaryQ;
    if (!summaryQ.ok) {
      if (summaryQ.error) {
        queryErrors.push({ step: 'summary', tableName: 'sheets_mirror_outbox', message: summaryQ.error, durationMs: summaryQ.durationMs });
      }
      // Resilient lightweight Read-Only fallback when optional JSON size or extension columns aren't available
      const fallbackSummarySql = `
        SELECT
          COUNT(*)::int AS total_cnt,
          COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) IN ('completed', 'sent'))::int AS completed_cnt,
          COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'completed')::int AS canonical_completed_cnt,
          COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'sent')::int AS legacy_sent_cnt,
          COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) IN ('dead_letter', 'failed'))::int AS dead_letter_cnt,
          COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'dead_letter')::int AS canonical_dead_letter_cnt,
          COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'failed')::int AS legacy_failed_cnt,
          COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'retry')::int AS retry_cnt,
          COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'pending')::int AS pending_cnt,
          COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'processing')::int AS processing_cnt,
          COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) NOT IN ('completed', 'sent', 'dead_letter', 'failed', 'retry', 'pending', 'processing'))::int AS unknown_cnt,
          MIN(created_at) AS oldest_created_at,
          MAX(created_at) AS newest_created_at
        FROM sheets_mirror_outbox
      `;
      const fallbackSummaryQ = await queryOptionalReadOnly(executor, fallbackSummarySql);
      if (fallbackSummaryQ.ok) {
        effectiveSummaryQ = fallbackSummaryQ;
      } else if (fallbackSummaryQ.error) {
        queryErrors.push({ step: 'summary_fallback', tableName: 'sheets_mirror_outbox', message: fallbackSummaryQ.error, durationMs: fallbackSummaryQ.durationMs });
      }
    }
    if (!sizeQ.ok && sizeQ.error) {
      queryErrors.push({ step: 'table_size', tableName: 'sheets_mirror_outbox', message: sizeQ.error, durationMs: sizeQ.durationMs });
    }
    if (!coreCountsQ.ok && coreCountsQ.error) {
      queryErrors.push({ step: 'core_counts', tableName: 'reservations,customers,extensions,follow_ups,problems,customer_notes,notifications', message: coreCountsQ.error, durationMs: coreCountsQ.durationMs });
    }

    const totalOutboxRows = num(effectiveSummaryQ.rows[0]?.total_cnt, 0);
    runState.processedCount = totalOutboxRows;
    runState.remainingCount = 2;

    throwIfPreviewCancelled(runState, 'breakdown');
    runState.currentStep = 'breakdown';
    runState.lastTable = 'sheets_mirror_outbox';

    const [breakdownQ, facetsQ] = await runBoundedPromises([
      () => queryOptionalReadOnly(
        executor,
        `SELECT
          COALESCE(NULLIF(action, ''), 'unknown') AS action,
          COALESCE(NULLIF(entity_type, ''), 'unknown') AS entity_type,
          COUNT(*)::int AS total_cnt,
          COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) IN ('completed', 'sent'))::int AS completed_cnt,
          COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) IN ('dead_letter', 'failed'))::int AS dead_letter_cnt,
          COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'retry')::int AS retry_cnt,
          COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'pending')::int AS pending_cnt,
          COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'processing')::int AS processing_cnt,
          COUNT(*) FILTER (
            WHERE LOWER(COALESCE(status, '')) IN ('completed', 'sent')
              AND COALESCE(action, '') <> 'deleteAllReservations'
              AND (last_success_at IS NOT NULL OR synced_at IS NOT NULL OR processed_at IS NOT NULL OR finished_at IS NOT NULL)
              AND ($1::int = 0 OR COALESCE(last_success_at, synced_at, processed_at, finished_at, updated_at, created_at) <= NOW() - ($1::int * INTERVAL '1 day'))
          )::int AS safe_to_archive_cnt,
          COUNT(*) FILTER (
            WHERE COALESCE(action, '') = 'deleteAllReservations'
              OR LOWER(COALESCE(status, '')) IN ('dead_letter', 'failed')
              OR LOWER(COALESCE(status, '')) NOT IN ('completed', 'sent', 'dead_letter', 'failed', 'retry', 'pending', 'processing')
              OR (
                LOWER(COALESCE(status, '')) IN ('completed', 'sent')
                AND last_success_at IS NULL
                AND synced_at IS NULL
                AND processed_at IS NULL
                AND finished_at IS NULL
              )
          )::int AS manual_review_cnt,
          COALESCE(SUM(
            COALESCE(pg_column_size(payload), 0) +
            COALESCE(pg_column_size(error_history_json), 0) +
            COALESCE(pg_column_size(last_error_details_json), 0)
          ), 0)::bigint AS estimated_payload_bytes
        FROM sheets_mirror_outbox
        GROUP BY 1, 2
        ORDER BY total_cnt DESC`,
        [olderThanDays]
      ),
      () => queryOptionalReadOnly(
        executor,
        `SELECT
          ARRAY(SELECT DISTINCT action FROM sheets_mirror_outbox WHERE COALESCE(action, '') <> '' ORDER BY action) AS actions,
          ARRAY(SELECT DISTINCT entity_type FROM sheets_mirror_outbox WHERE COALESCE(entity_type, '') <> '' ORDER BY entity_type) AS entity_types`
      )
    ], 2);

    if (!breakdownQ.ok && breakdownQ.error) {
      queryErrors.push({ step: 'breakdown', tableName: 'sheets_mirror_outbox', message: breakdownQ.error, durationMs: breakdownQ.durationMs });
    }
    if (!facetsQ.ok && facetsQ.error) {
      queryErrors.push({ step: 'facets', tableName: 'sheets_mirror_outbox', message: facetsQ.error, durationMs: facetsQ.durationMs });
    }

    throwIfPreviewCancelled(runState, 'filtered_rows');
    runState.currentStep = 'filtered_rows';
    runState.remainingCount = 1;

    // 2. Build parameterized WHERE clause for paginated filtered preview rows
    const params: any[] = [];
    const whereClauses: string[] = [];

    if (statusFilter && statusFilter !== 'all') {
      if (statusFilter === 'completed') {
        whereClauses.push(`LOWER(COALESCE(status, '')) IN ('completed', 'sent')`);
      } else if (statusFilter === 'dead_letter') {
        whereClauses.push(`LOWER(COALESCE(status, '')) IN ('dead_letter', 'failed')`);
      } else {
        params.push(statusFilter);
        whereClauses.push(`LOWER(COALESCE(status, '')) = $${params.length}`);
      }
    }

    if (classFilter && classFilter !== 'all') {
      if (classFilter === 'safe_to_archive') {
        params.push(olderThanDays);
        const daysParam = `$${params.length}::int`;
        whereClauses.push(
          `LOWER(COALESCE(status, '')) IN ('completed', 'sent')
           AND COALESCE(action, '') <> 'deleteAllReservations'
           AND (last_success_at IS NOT NULL OR synced_at IS NOT NULL OR processed_at IS NOT NULL OR finished_at IS NOT NULL)
           AND (${daysParam} = 0 OR COALESCE(last_success_at, synced_at, processed_at, finished_at, updated_at, created_at) <= NOW() - (${daysParam} * INTERVAL '1 day'))`
        );
      } else if (classFilter === 'keep_active') {
        params.push(olderThanDays);
        const daysParam = `$${params.length}::int`;
        whereClauses.push(
          `COALESCE(action, '') <> 'deleteAllReservations'
           AND (
             LOWER(COALESCE(status, '')) IN ('pending', 'processing', 'retry')
             OR (
               LOWER(COALESCE(status, '')) IN ('completed', 'sent')
               AND (last_success_at IS NOT NULL OR synced_at IS NOT NULL OR processed_at IS NOT NULL OR finished_at IS NOT NULL)
               AND ${daysParam} > 0
               AND COALESCE(last_success_at, synced_at, processed_at, finished_at, updated_at, created_at) > NOW() - (${daysParam} * INTERVAL '1 day')
             )
           )`
        );
      } else if (classFilter === 'manual_review') {
        whereClauses.push(
          `(
            COALESCE(action, '') = 'deleteAllReservations'
            OR LOWER(COALESCE(status, '')) IN ('dead_letter', 'failed')
            OR LOWER(COALESCE(status, '')) NOT IN ('completed', 'sent', 'dead_letter', 'failed', 'retry', 'pending', 'processing')
            OR (
              LOWER(COALESCE(status, '')) IN ('completed', 'sent')
              AND last_success_at IS NULL
              AND synced_at IS NULL
              AND processed_at IS NULL
              AND finished_at IS NULL
            )
          )`
        );
      } else if (classFilter === 'uncertain_result') {
        whereClauses.push(
          `(
            (
              LOWER(COALESCE(status, '')) IN ('completed', 'sent')
              AND last_success_at IS NULL
              AND synced_at IS NULL
              AND processed_at IS NULL
              AND finished_at IS NULL
            )
            OR (
              LOWER(COALESCE(status, '')) IN ('dead_letter', 'failed')
              AND LOWER(COALESCE(error_category, '') || ' ' || COALESCE(last_error, '')) ~ '(timeout|network|unknown|5xx|upstream)'
            )
            OR LOWER(COALESCE(status, '')) = 'processing'
            OR LOWER(COALESCE(status, '')) NOT IN ('completed', 'sent', 'dead_letter', 'failed', 'retry', 'pending', 'processing')
            OR (
              LOWER(COALESCE(status, '')) IN ('pending', 'processing', 'retry')
              AND COALESCE(idempotency_key, '') = ''
            )
          )`
        );
      }
    }

    if (actionType && actionType !== 'all') {
      params.push(actionType);
      whereClauses.push(`action = $${params.length}`);
    }
    if (entityType && entityType !== 'all') {
      params.push(entityType);
      whereClauses.push(`entity_type = $${params.length}`);
    }
    if (dateFrom) {
      params.push(dateFrom);
      whereClauses.push(`created_at >= $${params.length}::timestamptz`);
    }
    if (dateTo) {
      const endTs = /^\d{4}-\d{2}-\d{2}$/.test(dateTo) ? `${dateTo}T23:59:59.999Z` : dateTo;
      params.push(endTs);
      whereClauses.push(`created_at <= $${params.length}::timestamptz`);
    }
    if (search) {
      params.push(`%${search}%`);
      const sp = `$${params.length}`;
      whereClauses.push(
        `(
          id ILIKE ${sp}
          OR entity_id ILIKE ${sp}
          OR entity_type ILIKE ${sp}
          OR action ILIKE ${sp}
          OR COALESCE(correlation_id, '') ILIKE ${sp}
          OR COALESCE(batch_id, '') ILIKE ${sp}
          OR COALESCE(idempotency_key, '') ILIKE ${sp}
          OR COALESCE(last_error, '') ILIKE ${sp}
          OR COALESCE(payload::text, '') ILIKE ${sp}
        )`
      );
    }

    const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const countSql = `SELECT COUNT(*)::int AS cnt FROM sheets_mirror_outbox ${whereSql}`;
    const filteredCountQ = await queryOptionalReadOnly(executor, countSql, params);
    if (!filteredCountQ.ok && filteredCountQ.error) {
      queryErrors.push({ step: 'filtered_count', tableName: 'sheets_mirror_outbox', message: filteredCountQ.error, durationMs: filteredCountQ.durationMs });
    }

    throwIfPreviewCancelled(runState, 'list_rows');

    const totalFiltered = num(filteredCountQ.rows[0]?.cnt, 0);
    const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
    const page = Math.min(totalPages, requestedPage);
    const offset = (page - 1) * pageSize;

    const listParams = [...params, pageSize, offset];
    const listSql = `
      SELECT
        id,
        entity_type,
        entity_id,
        action,
        status,
        retry_count,
        max_retries,
        idempotency_key,
        correlation_id,
        batch_id,
        error_category,
        last_error,
        payload,
        (
          COALESCE(pg_column_size(payload), 0) +
          COALESCE(pg_column_size(error_history_json), 0) +
          COALESCE(pg_column_size(last_error_details_json), 0)
        )::bigint AS payload_bytes,
        created_at,
        updated_at,
        last_attempt_at,
        last_success_at,
        synced_at,
        processed_at,
        finished_at,
        next_retry_at
      FROM sheets_mirror_outbox
      ${whereSql}
      ORDER BY created_at DESC, id DESC
      LIMIT $${listParams.length - 1}
      OFFSET $${listParams.length}
    `;

    let effectiveRowsQ = await queryOptionalReadOnly(executor, listSql, listParams);
    if (!effectiveRowsQ.ok) {
      if (effectiveRowsQ.error) {
        queryErrors.push({ step: 'rows', tableName: 'sheets_mirror_outbox', message: effectiveRowsQ.error, durationMs: effectiveRowsQ.durationMs });
      }
      const fallbackListSql = `
        SELECT
          id, entity_type, entity_id, action, status, retry_count, max_retries,
          idempotency_key, correlation_id, batch_id, error_category, last_error, payload,
          0::bigint AS payload_bytes, created_at, updated_at, last_attempt_at,
          last_success_at, synced_at, processed_at, finished_at, next_retry_at
        FROM sheets_mirror_outbox
        ${whereSql}
        ORDER BY created_at DESC, id DESC
        LIMIT $${listParams.length - 1}
        OFFSET $${listParams.length}
      `;
      const fallbackRowsQ = await queryOptionalReadOnly(executor, fallbackListSql, listParams);
      if (fallbackRowsQ.ok) {
        effectiveRowsQ = fallbackRowsQ;
      }
    }

    throwIfPreviewCancelled(runState, 'classify');

    const rawPreviewRows = effectiveRowsQ.rows || [];
    const classifiedRows: ReturnType<typeof classifyOutboxPreviewItem>[] = [];
    const classifyBatchSize = 25;
    runState.remainingCount = rawPreviewRows.length;
    for (let idx = 0; idx < rawPreviewRows.length; idx += classifyBatchSize) {
      throwIfPreviewCancelled(runState, 'classify_batch');
      const chunk = rawPreviewRows.slice(idx, idx + classifyBatchSize);
      for (const r of chunk) {
        const input: OutboxPreviewInputRow = {
          id: str(r.id),
          entityType: str(r.entity_type),
          entityId: str(r.entity_id),
          action: str(r.action),
          status: str(r.status),
          retryCount: num(r.retry_count, 0),
          maxRetries: num(r.max_retries, 5),
          idempotencyKey: str(r.idempotency_key),
          correlationId: str(r.correlation_id),
          batchId: str(r.batch_id),
          errorCategory: str(r.error_category),
          lastError: redactSensitiveText(r.last_error),
          payload: r.payload,
          payloadBytes: num(r.payload_bytes, 0),
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
          lastAttemptAt: toIso(r.last_attempt_at),
          lastSuccessAt: toIso(r.last_success_at),
          syncedAt: toIso(r.synced_at),
          processedAt: toIso(r.processed_at),
          finishedAt: toIso(r.finished_at),
          nextRetryAt: toIso(r.next_retry_at)
        };
        classifiedRows.push(classifyOutboxPreviewItem(input, olderThanDays));
      }
      runState.processedCount = totalOutboxRows + classifiedRows.length;
      runState.remainingCount = Math.max(0, rawPreviewRows.length - classifiedRows.length);
      if (idx + classifyBatchSize < rawPreviewRows.length) {
        await Promise.resolve();
      }
    }

    recordsRead = totalOutboxRows + classifiedRows.length;
    const durationMs = Math.max(1, Date.now() - startedMs);
    const hasFatalSummaryError = !effectiveSummaryQ.ok && queryErrors.some((q) => q.step === 'summary');
    const finalState = hasFatalSummaryError ? 'failed' : 'completed';

    runState.state = finalState;
    runState.remainingCount = 0;

    const sumRow = effectiveSummaryQ.rows[0] || {};
    const result = {
      previewOnly: true,
      isSandboxMode: false,
      databaseConnected: !hasFatalSummaryError,
      cancelled: false,
      runId,
      state: finalState,
      startedAt,
      durationMs,
      processedCount: totalOutboxRows,
      remainingCount: 0,
      recordsRead,
      diagnostics: {
        runId,
        endpoint: 'getOutboxCleanupPreview',
        tableName: runState.lastTable,
        httpStatus: hasFatalSummaryError ? 500 : 200,
        durationMs,
        recordsRead,
        dbError: queryErrors.length ? queryErrors.map((e) => `${e.step} (${e.tableName}): ${e.message}`).join(' | ') : ''
      },
      mutationsDisabledReason:
        'المرحلة 1 و2 مخصصة للتدقيق والمعاينة غير التعديلية فقط — لا يتم حذف أو أرشفة أي سجل حتى موافقة المبرمج على المرحلة 3.',
      spaceEstimationNote:
        'الحجم المعروض هو الحجم المقدّر لبيانات JSON القابلة للأرشفة (Payload Size)، ولا يساوي مساحة القرص الفعلية المستردة من PostgreSQL إلا بعد الحذف الفعلي وتشغيل VACUUM.',
      generatedAt: new Date().toISOString(),
      olderThanDays,
      summary: {
        total: num(sumRow.total_cnt, 0),
        statusCounts: {
          completed: num(sumRow.completed_cnt, 0),
          canonicalCompleted: num(sumRow.canonical_completed_cnt, 0),
          legacySent: num(sumRow.legacy_sent_cnt, 0),
          dead_letter: num(sumRow.dead_letter_cnt, 0),
          canonicalDeadLetter: num(sumRow.canonical_dead_letter_cnt, 0),
          legacyFailed: num(sumRow.legacy_failed_cnt, 0),
          retry: num(sumRow.retry_cnt, 0),
          pending: num(sumRow.pending_cnt, 0),
          processing: num(sumRow.processing_cnt, 0),
          unknown: num(sumRow.unknown_cnt, 0)
        },
        classificationCounts: {
          safeToArchive: num(sumRow.safe_to_archive_cnt, 0),
          keepActive: num(sumRow.keep_active_cnt, 0),
          manualReview: num(sumRow.manual_review_cnt, 0),
          uncertainResult: num(sumRow.uncertain_cnt, 0)
        },
        estimatedTotalPayloadBytes: num(sumRow.total_payload_bytes, 0),
        estimatedSafeArchivePayloadBytes: num(sumRow.safe_archive_payload_bytes, 0),
        tableTotalBytes: sizeQ.ok ? num(sizeQ.rows[0]?.table_total_bytes, 0) : null,
        tableHeapBytes: sizeQ.ok ? num(sizeQ.rows[0]?.table_heap_bytes, 0) : null,
        oldestCreatedAt: toIso(sumRow.oldest_created_at),
        newestCreatedAt: toIso(sumRow.newest_created_at),
        oldestSafeArchiveAt: toIso(sumRow.oldest_safe_archive_at),
        newestSafeArchiveAt: toIso(sumRow.newest_safe_archive_at),
        lastSuccessAt: toIso(sumRow.last_success_at),
        lastAttemptAt: toIso(sumRow.last_attempt_at)
      },
      breakdown: (breakdownQ.rows || []).map((b: any) => ({
        action: str(b.action, 'unknown'),
        entityType: str(b.entity_type, 'unknown'),
        totalCount: num(b.total_cnt, 0),
        completedCount: num(b.completed_cnt, 0),
        deadLetterCount: num(b.dead_letter_cnt, 0),
        retryCount: num(b.retry_cnt, 0),
        pendingCount: num(b.pending_cnt, 0),
        processingCount: num(b.processing_cnt, 0),
        safeToArchiveCount: num(b.safe_to_archive_cnt, 0),
        manualReviewCount: num(b.manual_review_cnt, 0),
        estimatedPayloadBytes: num(b.estimated_payload_bytes, 0)
      })),
      facets: {
        actions: Array.isArray(facetsQ.rows[0]?.actions) ? facetsQ.rows[0].actions.map((x: any) => str(x)).filter(Boolean) : [],
        entityTypes: Array.isArray(facetsQ.rows[0]?.entity_types) ? facetsQ.rows[0].entity_types.map((x: any) => str(x)).filter(Boolean) : []
      },
      pagination: {
        page,
        pageSize,
        totalFiltered,
        totalPages
      },
      items: classifiedRows,
      dataBaselineCounts: {
        reservations: num(coreCountsQ.rows[0]?.reservations_cnt, 0),
        customers: num(coreCountsQ.rows[0]?.customers_cnt, 0),
        extensions: num(coreCountsQ.rows[0]?.extensions_cnt, 0),
        followUps: num(coreCountsQ.rows[0]?.follow_ups_cnt, 0),
        problems: num(coreCountsQ.rows[0]?.problems_cnt, 0),
        customerNotes: num(coreCountsQ.rows[0]?.customer_notes_cnt, 0),
        notifications: num(coreCountsQ.rows[0]?.notifications_cnt, 0)
      },
      timestampAuditFindings: getStaticSchemaTimestampAuditFindings(),
      queryErrors
    };

    latestOutboxPreviewSnapshot = {
      runId,
      state: finalState,
      startedAt,
      durationMs,
      processedCount: totalOutboxRows,
      remainingCount: 0,
      currentStep: 'done',
      lastTable: runState.lastTable
    };
    return result;
  } catch (err: any) {
    const durationMs = Math.max(1, Date.now() - startedMs);
    const isCancelled = Boolean(err?.isPreviewCancelled) || /^PREVIEW_CANCELLED:/i.test(String(err?.message || ''));
    const stateLabel = isCancelled ? 'stopped' : 'failed';
    latestOutboxPreviewSnapshot = {
      runId,
      state: stateLabel,
      startedAt,
      durationMs,
      processedCount: runState.processedCount,
      remainingCount: runState.remainingCount,
      currentStep: runState.currentStep,
      lastTable: runState.lastTable
    };
    if (isCancelled) {
      return {
        previewOnly: true,
        isSandboxMode: false,
        databaseConnected: true,
        cancelled: true,
        runId,
        state: 'stopped',
        startedAt,
        durationMs,
        processedCount: runState.processedCount,
        remainingCount: runState.remainingCount,
        recordsRead,
        diagnostics: {
          runId,
          endpoint: 'getOutboxCleanupPreview',
          tableName: runState.lastTable,
          httpStatus: 200,
          durationMs,
          recordsRead,
          dbError: ''
        },
        mutationsDisabledReason:
          'المرحلة 1 و2 مخصصة للتدقيق والمعاينة غير التعديلية فقط — لا يتم حذف أو أرشفة أي سجل حتى موافقة المبرمج على المرحلة 3.',
        spaceEstimationNote: '',
        generatedAt: new Date().toISOString(),
        olderThanDays,
        message: 'تم إيقاف المعاينة يدوياً بواسطة المطور.',
        summary: {
          total: 0,
          statusCounts: {
            completed: 0,
            canonicalCompleted: 0,
            legacySent: 0,
            dead_letter: 0,
            canonicalDeadLetter: 0,
            legacyFailed: 0,
            retry: 0,
            pending: 0,
            processing: 0,
            unknown: 0
          },
          classificationCounts: {
            safeToArchive: 0,
            keepActive: 0,
            manualReview: 0,
            uncertainResult: 0
          },
          estimatedTotalPayloadBytes: 0,
          estimatedSafeArchivePayloadBytes: 0,
          tableTotalBytes: null,
          tableHeapBytes: null,
          oldestCreatedAt: '',
          newestCreatedAt: '',
          oldestSafeArchiveAt: '',
          newestSafeArchiveAt: '',
          lastSuccessAt: '',
          lastAttemptAt: ''
        },
        breakdown: [],
        facets: { actions: [], entityTypes: [] },
        pagination: {
          page: requestedPage,
          pageSize,
          totalFiltered: 0,
          totalPages: 1
        },
        items: [],
        dataBaselineCounts: {
          reservations: 0,
          customers: 0,
          extensions: 0,
          followUps: 0,
          problems: 0,
          customerNotes: 0,
          notifications: 0
        },
        timestampAuditFindings: [],
        queryErrors
      };
    }
    const cleanErrMsg = redactSensitiveText(err?.message || err);
    throw Object.assign(
      new Error(`SERVER_ERROR: [${runId}] فشل تحليل Outbox في (${runState.currentStep} / ${runState.lastTable}): ${cleanErrMsg}`),
      {
        diagnostics: {
          runId,
          endpoint: 'getOutboxCleanupPreview',
          tableName: runState.lastTable,
          step: runState.currentStep,
          httpStatus: 500,
          durationMs,
          recordsRead,
          dbError: cleanErrMsg
        }
      }
    );
  } finally {
    if (activeOutboxPreviewRun === runState) {
      activeOutboxPreviewRun = null;
    }
  }
}

export async function getSheetsSyncControlStatus(
  executor: DbExecutor,
  session: AuthSession
) {
  assertDeveloperPreviewAccess(session);

  const [serverCfg, rgDiag, secretDiag] = await runBoundedPromises([
    () => resolveServerConfig(executor),
    () => Promise.resolve(getRgTokenDiagnostics()),
    () => Promise.resolve(getSyncSecretDiagnostics())
  ], 2);

  const [settingsQ, workerQ, checkpointsQ, logsQ, outboxQ] = await runBoundedPromises([
    () => queryOptionalReadOnly(
      executor,
      `SELECT key, value, updated_at FROM settings WHERE key = ANY($1::text[])`,
      [[
        'auto_sync_enabled',
        'connection_mode',
        'auto_sync_interval_seconds',
        'auto_sync_interval_value',
        'auto_sync_interval_unit',
        'rg_pull_interval_value',
        'rg_pull_interval_unit',
        'last_sync_at',
        'sheets_mirror_paused',
        'sheets_mirror_paused_at',
        'sheets_mirror_paused_by',
        'sheets_mirror_pause_reason'
      ]]
    ),
    () => queryOptionalReadOnly(
      executor,
      `SELECT * FROM sync_worker_state ORDER BY (id = 'primary') DESC, updated_at DESC LIMIT 1`
    ),
    () => queryOptionalReadOnly(executor, `SELECT * FROM sync_checkpoints ORDER BY updated_at DESC`),
    () => queryOptionalReadOnly(
      executor,
      `SELECT id, triggered_by_name, status, imported_count, updated_count, extensions_count, pages_fetched, error_message, duration_ms, started_at, finished_at
       FROM sync_log
       ORDER BY started_at DESC
       LIMIT 5`
    ),
    () => queryOptionalReadOnly(
      executor,
      `SELECT
        COUNT(*)::int AS total_cnt,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'pending')::int AS pending_cnt,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'processing')::int AS processing_cnt,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'retry')::int AS retry_cnt,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) IN ('completed', 'sent'))::int AS completed_cnt,
        COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) IN ('dead_letter', 'failed'))::int AS failed_cnt,
        MAX(COALESCE(last_success_at, synced_at, processed_at, finished_at)) AS last_success_at,
        MAX(last_attempt_at) AS last_attempt_at,
        MAX(updated_at) FILTER (WHERE COALESCE(last_error, '') <> '') AS last_error_at,
        (SELECT last_error FROM sheets_mirror_outbox WHERE COALESCE(last_error, '') <> '' ORDER BY updated_at DESC LIMIT 1) AS latest_error_text
      FROM sheets_mirror_outbox`
    )
  ], 2);

  const settingsMap: Record<string, string> = {};
  for (const row of settingsQ.rows) {
    settingsMap[str(row.key)] = str(row.value);
  }

  const worker = workerQ.rows[0] || null;
  const ob = outboxQ.rows[0] || {};
  const sheetsMirrorPaused = settingsMap.sheets_mirror_paused === 'true';
  const sheetsMirrorPausedAt = str(settingsMap.sheets_mirror_paused_at);

  let accumulatedDuringPause = 0;
  if (sheetsMirrorPaused && sheetsMirrorPausedAt) {
    const accQ = await queryOptionalReadOnly(
      executor,
      `SELECT COUNT(*)::int AS cnt
       FROM sheets_mirror_outbox
       WHERE LOWER(COALESCE(status, '')) IN ('pending', 'processing', 'retry')
         AND created_at >= $1::timestamptz`,
      [sheetsMirrorPausedAt]
    );
    accumulatedDuringPause = num(accQ.rows[0]?.cnt, 0);
  }

  const checkpoints = (checkpointsQ.rows || []).map((c: any) => ({
    source: str(c.source),
    lastStatus: str(c.last_status),
    lastError: redactSensitiveText(c.last_error),
    lastSuccessfulAt: toIso(c.last_successful_at),
    lastAttemptAt: toIso(c.last_attempt_at),
    updatedAt: toIso(c.updated_at)
  }));
  const sheetsCp = checkpoints.find((c) => c.source === 'google_sheets_mirror' || c.source === 'google_apps_script_sheets');
  const rgCp = checkpoints.find((c) => /rental_gate/i.test(c.source));

  const autoSyncEnabled = worker
    ? worker.auto_sync_enabled !== false
    : settingsMap.auto_sync_enabled !== 'false';

  const latestRgLog = logsQ.rows[0] || null;
  const intervalVal = str(worker?.interval_value || settingsMap.auto_sync_interval_value || settingsMap.rg_pull_interval_value || '5');
  const intervalUnit = str(worker?.interval_unit || settingsMap.auto_sync_interval_unit || settingsMap.rg_pull_interval_unit || 'minutes');

  return {
    previewOnly: true,
    isSandboxMode: false,
    databaseConnected: workerQ.ok || settingsQ.ok,
    generatedAt: new Date().toISOString(),
    controlsLockedNote:
      'يمكنك إيقاف أو استئناف Google Sheets Mirror مؤقتاً بأمان دون التأثير على مزامنة Rental Gate API أو حذف أي سجلات في Outbox.',
    rentalGateSync: {
      independentFromSheetsMirror: true,
      autoSyncEnabled,
      rgTokenConfigured: rgDiag.configured,
      workerRunning: Boolean(worker?.is_syncing),
      currentRunId: str(worker?.current_run_id || ''),
      lastSuccessfulRunId: str(worker?.last_successful_run_id || ''),
      consecutiveErrors: num(worker?.consecutive_errors, 0),
      lastDurationMs: num(worker?.last_duration_ms || latestRgLog?.duration_ms, 0),
      avgDurationMs: num(worker?.avg_duration_ms, 0),
      lastSuccessAt: toIso(worker?.last_success_at) || rgCp?.lastSuccessfulAt || toIso(latestRgLog?.finished_at),
      lastAttemptAt: toIso(worker?.last_run_at || worker?.worker_heartbeat_at) || rgCp?.lastAttemptAt || toIso(latestRgLog?.started_at),
      lastError: redactSensitiveText(worker?.last_error || latestRgLog?.error_message || ''),
      pullInterval: `${intervalVal} ${intervalUnit}`,
      latestLog: latestRgLog
        ? {
            id: str(latestRgLog.id),
            syncType: str(latestRgLog.triggered_by_name),
            status: str(latestRgLog.status),
            pulledCount: num(latestRgLog.imported_count, 0) + num(latestRgLog.updated_count, 0),
            insertedCount: num(latestRgLog.imported_count, 0),
            updatedCount: num(latestRgLog.updated_count, 0),
            extensionsCount: num(latestRgLog.extensions_count, 0),
            durationMs: num(latestRgLog.duration_ms, 0),
            startedAt: toIso(latestRgLog.started_at),
            finishedAt: toIso(latestRgLog.finished_at)
          }
        : null
    },
    googleSheetsSync: {
      state: sheetsMirrorPaused
        ? 'paused'
        : (!serverCfg.gasWebAppUrl || !secretDiag.configured ? 'unconfigured' : 'active'),
      stateLabelAr: sheetsMirrorPaused
        ? 'متوقفة مؤقتاً (Paused)'
        : (!serverCfg.gasWebAppUrl || !secretDiag.configured
          ? 'غير مهيأة (ينقص GAS_WEBAPP_URL أو SYNC_API_SECRET)'
          : 'نشطة (Active Mirror)'),
      paused: sheetsMirrorPaused,
      pausedAt: sheetsMirrorPausedAt,
      pausedBy: str(settingsMap.sheets_mirror_paused_by),
      pauseReason: str(settingsMap.sheets_mirror_pause_reason),
      gasUrlConfigured: Boolean(serverCfg.gasWebAppUrl),
      syncSecretConfigured: secretDiag.configured,
      pendingCount: num(ob.pending_cnt, 0) + num(ob.processing_cnt, 0) + num(ob.retry_cnt, 0),
      pendingOnlyCount: num(ob.pending_cnt, 0),
      processingCount: num(ob.processing_cnt, 0),
      retryCount: num(ob.retry_cnt, 0),
      completedCount: num(ob.completed_cnt, 0),
      failedCount: num(ob.failed_cnt, 0),
      totalOutboxCount: num(ob.total_cnt, 0),
      accumulatedDuringPause,
      lastAttemptAt: toIso(ob.last_attempt_at) || sheetsCp?.lastAttemptAt || '',
      lastSuccessAt: toIso(ob.last_success_at) || sheetsCp?.lastSuccessfulAt || '',
      lastError: redactSensitiveText(ob.latest_error_text || sheetsCp?.lastError || ''),
      lastErrorAt: toIso(ob.last_error_at)
    },
    checkpoints,
    queryErrors: [
      !settingsQ.ok && settingsQ.error ? { step: 'settings', message: settingsQ.error } : null,
      !workerQ.ok && workerQ.error ? { step: 'sync_worker_state', message: workerQ.error } : null,
      !logsQ.ok && logsQ.error ? { step: 'sync_log', message: logsQ.error } : null,
      !outboxQ.ok && outboxQ.error ? { step: 'outbox_summary', message: outboxQ.error } : null
    ].filter(Boolean)
  };
}


export async function setSheetsMirrorPausedState(
  executor: DbExecutor,
  session: AuthSession,
  paused: boolean,
  reason = ''
) {
  assertDeveloperPreviewAccess(session);

  const actorName = str(
    session.user?.name ||
    session.user?.username ||
    session.user?.id ||
    'DEVELOPER'
  );

  const nowIso = new Date().toISOString();
  const cleanReason = str(reason).slice(0, 240);

  await executor.withTransaction(async (tx) => {
    const entries: Array<[string, string]> = [
      ['sheets_mirror_paused', paused ? 'true' : 'false'],
      ['sheets_mirror_paused_at', paused ? nowIso : ''],
      ['sheets_mirror_paused_by', paused ? actorName : ''],
      ['sheets_mirror_pause_reason', paused ? cleanReason : '']
    ];

    for (const [k, v] of entries) {
      await tx.query(
        `INSERT INTO settings (key, value, updated_by, updated_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (key) DO UPDATE SET
           value = EXCLUDED.value,
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()`,
        [k, v, actorName]
      );
    }

    await tx.query(
      `INSERT INTO activity_log (
         id, user_id, user_name, user_role, action_type, entity_type, entity_id,
         details, changes, operation_source, log_date, log_time, created_at
       ) VALUES (
         $1, $2, $3, $4, $5, 'Settings', 'sheets_mirror_paused',
         $6, '[]'::jsonb, 'ui', $7, $8, $9::timestamptz
       )`,
      [
        `ACT_${Date.now().toString(36).toUpperCase()}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
        str(session.user?.id),
        actorName,
        str(session.role || 'developer'),
        paused ? 'PAUSE_SHEETS_MIRROR' : 'RESUME_SHEETS_MIRROR',
        paused
          ? `تم إيقاف Google Sheets Mirror مؤقتاً بواسطة المبرمج${cleanReason ? ` (${cleanReason})` : ''} دون حذف سجلات Outbox.`
          : 'تم استئناف Google Sheets Mirror بواسطة المبرمج دون فقدان أي سجلات من Outbox.',
        nowIso.slice(0, 10),
        nowIso.slice(11, 19),
        nowIso
      ]
    );
  });

  const controlStatus = await getSheetsSyncControlStatus(executor, session);

  return {
    paused,
    controlStatus
  };
}
