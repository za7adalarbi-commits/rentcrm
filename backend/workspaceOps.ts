import crypto from 'node:crypto';
import type { AuthSession } from './auth.js';
import { crmCore } from './auth.js';
import { getDatabaseProviderInfo, getPoolMetrics, type DbExecutor } from './db.js';
import { isLegacyGasMirrorEnabled } from './gasGuard.js';
import { inspectJwtExpiryInfo, resolveServerConfig } from './serverConfig.js';
import { getSupabaseStatusDiagnostics } from './supabaseClient.js';
import { validateRgToken } from './rgApiClient.js';

function str(v: unknown): string {
  return String(v ?? '').trim();
}

function genId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function parseRiyadhDueMs(dateStr: string, timeStr: string): number | null {
  const cleanDate = str(dateStr).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) return null;
  const cleanTime = str(timeStr);
  const tmMatch = /^(\d{1,2}):(\d{2})/.exec(cleanTime);
  const hh = tmMatch ? String(Math.min(23, Math.max(0, Number(tmMatch[1])))).padStart(2, '0') : '23';
  const mm = tmMatch ? String(Math.min(59, Math.max(0, Number(tmMatch[2])))).padStart(2, '0') : '59';
  const ms = Date.parse(`${cleanDate}T${hh}:${mm}:00+03:00`);
  return Number.isFinite(ms) ? ms : null;
}

function isoVal(v: unknown): string {
  if (!v) return '';
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString();
  return str(v);
}

export async function getLiveMonitoringData(executor: DbExecutor, session: AuthSession) {
  const nowMs = Date.now();
  const riyadhOffset = 3 * 3600000;
  const ymd = (offsetHours: number) => new Date(nowMs + riyadhOffset + offsetHours * 3600000).toISOString().slice(0, 10);
  const today = ymd(0);
  const startOfTodayRiyadhMs = Date.parse(`${today}T00:00:00+03:00`);
  const endOfTodayRiyadhMs = Date.parse(`${today}T23:59:59+03:00`);
  const plus24hMs = nowMs + 24 * 3600000;
  const plus48hMs = nowMs + 48 * 3600000;
  const plus7dMs = nowMs + 7 * 24 * 3600000;
  const staleCutoffMs = nowMs - 48 * 3600000;

  // Under Unified Permissions Policy, all standard active workspace accounts share view_all_reservations
  const userRole = String(session.user?.role || '').trim().toLowerCase();
  const userPerms = Array.isArray((session.user as any)?.permissions) ? (session.user as any).permissions : [];
  const canViewAll =
    ['developer', 'owner', 'general_manager', 'manager', 'supervisor', 'employee', 'staff'].includes(userRole) ||
    userPerms.includes('all') ||
    userPerms.includes('view_all_reservations');
  const scopeSql = canViewAll ? 'WHERE r.deleted_at IS NULL' : 'WHERE r.deleted_at IS NULL AND r.assigned_employee_ids @> $1::jsonb';
  const scopeParams = canViewAll ? [] : [JSON.stringify([session.user.id])];

  const queryErrors: string[] = [];
  const recordErr = (label: string, err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err || 'unknown');
    if (msg) queryErrors.push(`${label}: ${msg.slice(0, 160)}`);
  };

  const pingStart = Date.now();
  let dbHealthy = false;
  let dbLatencyMs = 0;
  try {
    await executor.query('SELECT 1 AS ok');
    dbHealthy = true;
    dbLatencyMs = Math.max(1, Date.now() - pingStart);
  } catch (err) {
    dbHealthy = false;
    dbLatencyMs = Math.max(1, Date.now() - pingStart);
    recordErr('db_ping', err);
  }

  const [
    resRes,
    extRes,
    fuRes,
    prbRes,
    workerRes,
    syncLogRes,
    myDayRes,
    notifRes,
    serverCfg,
    tableCountsRes,
    syncJobsRes,
    syncCheckpointsRes,
    syncErrorsRes,
    apiLogsRes,
    dupCheckRes,
    orphanCheckRes,
    integrityIssuesRes,
    activityRes,
    errorLogsRes
  ] = await Promise.all([
    executor.query<any>(
      `SELECT r.id, r.reservation_number, r.source_reservation_id, r.customer_name, r.customer_phone, r.company_name, r.branch_name,
              r.car_name, r.start_date, r.start_time, r.end_date, r.end_time, r.extended_until_date,
              r.extended_until_time, r.internal_status, r.original_status_ar, r.original_status_code,
              r.updated_at, r.has_problem, r.created_workflow_state, r.last_sync_at
       FROM reservations r
       ${scopeSql}
       ORDER BY COALESCE(NULLIF(r.extended_until_date, ''), r.end_date) ASC NULLS LAST, r.updated_at DESC
       LIMIT 2500`,
      scopeParams
    ).catch((err) => { recordErr('reservations', err); return { rows: [] }; }),
    executor.query<any>(`SELECT * FROM extensions`).catch((err) => { recordErr('extensions', err); return { rows: [] }; }),
    executor.query<any>(
      `SELECT id, reservation_id, reservation_number, customer_name, status, follow_up_date, follow_up_time, notes, updated_at
       FROM follow_ups
       ORDER BY updated_at DESC
       LIMIT 500`
    ).catch((err) => { recordErr('follow_ups', err); return { rows: [] }; }),
    executor.query<any>(
      `SELECT id, problem_number, reservation_id, reservation_number, customer_name, priority, status, description, created_at
       FROM problems
       WHERE deleted_at IS NULL AND COALESCE(status, '') NOT IN ('مغلقة', 'تم الحل', 'closed', 'resolved')
       ORDER BY created_at DESC
       LIMIT 200`
    ).catch((err) => { recordErr('problems', err); return { rows: [] }; }),
    executor.query<any>(`SELECT * FROM sync_worker_state WHERE id = 'primary' LIMIT 1`).catch((err) => { recordErr('sync_worker_state', err); return { rows: [] }; }),
    executor.query<any>(
      `SELECT id, status, imported_count, updated_count, failed_count, pages_fetched, error_message, started_at, finished_at
       FROM sync_log
       ORDER BY started_at DESC
       LIMIT 20`
    ).catch((err) => { recordErr('sync_log', err); return { rows: [] }; }),
    executor.query<any>(
      `SELECT id, title, priority, status, linked_reservation_number
       FROM my_day_tasks
       WHERE user_id = $1 AND status <> 'done'
       ORDER BY sort_order ASC, created_at DESC
       LIMIT 10`,
      [session.user.id]
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT id, title, message, type, is_read, created_at
       FROM notifications
       WHERE deleted_at IS NULL AND is_read = FALSE
         AND (recipient_employee_id = $1 OR recipient_employee_id = '' OR recipient_role = $2)
       ORDER BY created_at DESC
       LIMIT 8`,
      [session.user.id, session.user.role]
    ).catch(() => ({ rows: [] })),
    resolveServerConfig(executor).catch(() => ({ rgToken: '', rgApiBaseUrl: '' } as any)),
    executor.query<any>(
      `SELECT
         (SELECT COUNT(*)::int FROM reservations WHERE deleted_at IS NULL) AS reservations_count,
         (SELECT COUNT(*)::int FROM follow_ups) AS follow_ups_count,
         (SELECT COUNT(*)::int FROM problems WHERE deleted_at IS NULL) AS problems_count,
         (SELECT COUNT(*)::int FROM workspace_drafts) AS drafts_count,
         (SELECT COUNT(*)::int FROM notifications WHERE deleted_at IS NULL) AS notifications_count,
         (SELECT COUNT(*)::int FROM kb_articles WHERE is_archived = FALSE) AS kb_articles_count,
         (SELECT COUNT(*)::int FROM sync_jobs) AS sync_jobs_count`
    ).catch((err) => { recordErr('table_counts', err); return { rows: [] }; }),
    executor.query<any>(
      `SELECT id, provider, job_type, status, triggered_by, started_at, completed_at, duration_ms,
              records_received, records_inserted, records_updated, records_unchanged, records_failed, error_summary
         FROM sync_jobs
        ORDER BY started_at DESC
        LIMIT 20`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT provider, resource, cursor_value, last_page, last_synced_at, updated_at
         FROM sync_checkpoints
        ORDER BY updated_at DESC
        LIMIT 10`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT id, job_id, provider, external_id, error_type, error_message, retry_count, status, created_at
         FROM sync_errors
        ORDER BY created_at DESC
        LIMIT 25`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT id, endpoint, status_code, duration_ms, error_message, created_at
         FROM api_request_logs
        ORDER BY created_at DESC
        LIMIT 30`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT reservation_number, COUNT(*)::int AS cnt
         FROM reservations
        WHERE deleted_at IS NULL AND COALESCE(reservation_number, '') <> ''
        GROUP BY reservation_number
       HAVING COUNT(*) > 1
        ORDER BY cnt DESC
        LIMIT 20`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT
         (SELECT COUNT(*)::int FROM follow_ups f WHERE f.reservation_id IS NOT NULL AND f.reservation_id <> '' AND NOT EXISTS (SELECT 1 FROM reservations r WHERE r.id = f.reservation_id)) AS orphan_follow_ups,
         (SELECT COUNT(*)::int FROM problems p WHERE p.deleted_at IS NULL AND p.reservation_id IS NOT NULL AND p.reservation_id <> '' AND NOT EXISTS (SELECT 1 FROM reservations r WHERE r.id = p.reservation_id)) AS orphan_problems`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT id, issue_type, severity, entity_type, entity_id, description, status, created_at
         FROM data_integrity_issues
        WHERE COALESCE(status, 'open') IN ('open', 'retrying')
        ORDER BY created_at DESC
        LIMIT 25`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT id, employee_name, action_type, entity_type, entity_id, details, created_at
         FROM activity_log
        ORDER BY created_at DESC
        LIMIT 30`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT id, context, action, message, created_at
         FROM error_logs
        ORDER BY created_at DESC
        LIMIT 20`
    ).catch(() => ({ rows: [] }))
  ]);

  const extByResId: Record<string, any[]> = {};
  for (const ex of extRes.rows || []) {
    const rid = str(ex.reservation_id);
    if (!rid) continue;
    if (!extByResId[rid]) extByResId[rid] = [];
    extByResId[rid].push({
      id: str(ex.id),
      reservationId: rid,
      endDate: str(ex.end_date),
      endTime: str(ex.end_time),
      statusCode: str(ex.status_code),
      paymentStatus: str(ex.payment_status),
      isAcceptedAndPaid: Boolean(ex.is_accepted_and_paid)
    });
  }

  let totalActive = 0;
  let invalidDatesCount = 0;
  const expiringToday: any[] = [];
  const expiring24h: any[] = [];
  const expiring48h: any[] = [];
  const expiring7d: any[] = [];
  const overdueReturn: any[] = [];
  const overduePickup: any[] = [];
  const staleBookings: any[] = [];
  const missingData: any[] = [];
  const needsInterventionMap = new Map<string, any>();

  for (const row of resRes.rows || []) {
    const rawStart = str(row.start_date);
    const rawEnd = str(row.extended_until_date || row.end_date);
    if ((rawStart && !/^\d{4}-\d{2}-\d{2}/.test(rawStart)) || (rawEnd && !/^\d{4}-\d{2}-\d{2}/.test(rawEnd))) {
      invalidDatesCount += 1;
    }

    const item: any = {
      id: str(row.id),
      reservationNumber: str(row.reservation_number),
      customerName: str(row.customer_name),
      customerPhone: str(row.customer_phone),
      companyName: str(row.company_name),
      branchName: str(row.branch_name),
      carName: str(row.car_name),
      startDate: rawStart.slice(0, 10),
      startTime: str(row.start_time),
      endDate: rawEnd.slice(0, 10),
      endTime: str(row.extended_until_time || row.end_time),
      internalStatus: str(row.internal_status),
      originalStatusAr: str(row.original_status_ar),
      originalStatusCode: str(row.original_status_code),
      extendedUntilDate: str(row.extended_until_date),
      extendedUntilTime: str(row.extended_until_time),
      isAcceptedAndPaid: (extByResId[str(row.id)] || []).some((ex) => Boolean(ex.isAcceptedAndPaid)),
      hasProblem: Boolean(row.has_problem),
      status: str(row.internal_status || row.original_status_ar || row.original_status_code),
      updatedAt: isoVal(row.updated_at)
    };
    const isClosed = typeof crmCore.isReservationClosedStatus === 'function' && crmCore.isReservationClosedStatus(item);
    const isExcluded = typeof crmCore.isExcludedMovementStatus === 'function' && crmCore.isExcludedMovementStatus(item);
    if (isClosed || isExcluded) continue;

    totalActive += 1;

    const missingFields: string[] = [];
    if (!item.customerName) missingFields.push('اسم العميل');
    if (!item.customerPhone) missingFields.push('رقم الجوال');
    if (!item.companyName) missingFields.push('الشركة');
    if (!item.endDate) missingFields.push('تاريخ الانتهاء');
    if (missingFields.length > 0) {
      missingData.push({ ...item, missingFields, status: `ناقص: ${missingFields.join('، ')}` });
      needsInterventionMap.set(item.id, { ...item, interventionReason: `بيانات ناقصة: ${missingFields.join('، ')}` });
    }

    let isOverdueRet = false;
    if (typeof crmCore.isReservationOverdueUnpaid === 'function') {
      const ov = crmCore.isReservationOverdueUnpaid(item, extByResId[item.id] || [], nowMs);
      if (ov && ov.isOverdueUnpaid) {
        isOverdueRet = true;
        const enriched = { ...item, overdueLabel: ov.labelAr, overdueMinutes: ov.overdueMinutes };
        overdueReturn.push(enriched);
        needsInterventionMap.set(item.id, { ...enriched, interventionReason: ov.labelAr || 'متأخر عن الإرجاع' });
      }
    }

    const startDueMs = parseRiyadhDueMs(item.startDate, item.startTime || '23:59');
    if (startDueMs !== null && startDueMs < nowMs && typeof crmCore.isPickupCompletedStatus === 'function' && !crmCore.isPickupCompletedStatus(item)) {
      overduePickup.push({ ...item, overdueLabel: 'تجاوز موعد الاستلام' });
      if (!needsInterventionMap.has(item.id)) {
        needsInterventionMap.set(item.id, { ...item, interventionReason: 'تجاوز موعد الاستلام' });
      }
    }

    if (item.hasProblem && !needsInterventionMap.has(item.id)) {
      needsInterventionMap.set(item.id, { ...item, interventionReason: 'مشكلة مفتوحة مرتبطة بالحجز' });
    }

    const endDueMs = parseRiyadhDueMs(item.endDate, item.endTime || '23:59');
    if (endDueMs !== null) {
      if (endDueMs >= startOfTodayRiyadhMs && endDueMs <= endOfTodayRiyadhMs) {
        expiringToday.push(item);
      }
      if (endDueMs >= nowMs && endDueMs <= plus24hMs) {
        expiring24h.push(item);
      } else if (isOverdueRet && endDueMs >= startOfTodayRiyadhMs) {
        expiring24h.push(item);
      }
      if (endDueMs >= nowMs && endDueMs <= plus48hMs) {
        expiring48h.push(item);
      }
      if (endDueMs >= nowMs && endDueMs <= plus7dMs) {
        expiring7d.push(item);
      }
    }

    const updMs = Date.parse(item.updatedAt);
    if (Number.isFinite(updMs) && updMs < staleCutoffMs) {
      staleBookings.push(item);
    }
  }

  const dueFollowUps: any[] = [];
  const overdueFollowUps: any[] = [];
  const urgentFollowUps: any[] = [];
  const waitingReplyFollowUps: any[] = [];

  for (const f of fuRes.rows || []) {
    const st = str(f.status);
    if (['مكتملة', 'مغلقة', 'completed', 'closed'].includes(st.toLowerCase())) continue;
    const fDate = str(f.follow_up_date).slice(0, 10);
    const fuObj = {
      id: str(f.id),
      reservationId: str(f.reservation_id),
      reservationNumber: str(f.reservation_number),
      customerName: str(f.customer_name),
      status: st,
      date: fDate,
      time: str(f.follow_up_time),
      notes: str(f.notes)
    };
    const fDueMs = parseRiyadhDueMs(fDate, fuObj.time || '23:59');
    if (fDueMs !== null && fDueMs >= startOfTodayRiyadhMs && fDueMs <= endOfTodayRiyadhMs) {
      dueFollowUps.push(fuObj);
    } else if (fDueMs !== null && fDueMs < startOfTodayRiyadhMs) {
      overdueFollowUps.push(fuObj);
    }
    if (/عاجل|urgent|مرتفع|high/i.test(st) || /عاجل|urgent/i.test(fuObj.notes)) urgentFollowUps.push(fuObj);
    if (/بانتظار|waiting|معلق/i.test(st)) waitingReplyFollowUps.push(fuObj);
  }

  const openProblems = (prbRes.rows || []).map((p: any) => ({
    id: str(p.id),
    problemNumber: str(p.problem_number),
    reservationId: str(p.reservation_id),
    reservationNumber: str(p.reservation_number),
    customerName: str(p.customer_name),
    priority: str(p.priority),
    status: str(p.status),
    description: str(p.description),
    createdAt: isoVal(p.created_at)
  }));

  const worker = workerRes.rows?.[0] || {};
  const recentLogs = (syncLogRes.rows || []).map((l: any) => ({
    id: str(l.id),
    status: str(l.status),
    importedCount: Number(l.imported_count || 0),
    updatedCount: Number(l.updated_count || 0),
    failedCount: Number(l.failed_count || 0),
    pagesFetched: Number(l.pages_fetched || 0),
    errorMessage: str(l.error_message),
    startedAt: isoVal(l.started_at),
    finishedAt: isoVal(l.finished_at)
  }));

  const needsIntervention = Array.from(needsInterventionMap.values());
  overdueReturn.sort((a, b) => (b.overdueMinutes || 0) - (a.overdueMinutes || 0));

  const rawRgToken = str(serverCfg?.rgToken);
  const rgTokenPresent = Boolean(rawRgToken);
  const tokenValidation = rawRgToken ? validateRgToken(rawRgToken) : null;
  const jwtInfo = rawRgToken ? inspectJwtExpiryInfo(rawRgToken) : { isJwt: false, expired: false, expiresAt: null };
  const lastSuccessAt = isoVal(worker.last_success_at || worker.last_sync_finished_at || worker.last_run_at);
  const nextRunAt = isoVal(worker.next_run_at);
  const workerErr = str(worker.last_error);
  const apiStatus = !rgTokenPresent
    ? 'missing_token'
    : jwtInfo.expired
      ? 'token_expired'
      : tokenValidation && !tokenValidation.valid
        ? 'invalid_token'
        : /401|unauth|expired/i.test(workerErr)
          ? 'auth_error'
          : Number(worker.consecutive_errors || 0) > 0
            ? 'degraded'
            : 'configured';

  const tableCountsRow = tableCountsRes.rows?.[0] || {};
  const orphanRow = orphanCheckRes.rows?.[0] || {};
  const apiLogs = (apiLogsRes.rows || []).map((a: any) => ({
    id: str(a.id),
    endpoint: str(a.endpoint),
    statusCode: Number(a.status_code || 0),
    durationMs: Number(a.duration_ms || 0),
    errorMessage: str(a.error_message),
    createdAt: isoVal(a.created_at)
  }));
  const apiErrors401 = apiLogs.filter((a) => a.statusCode === 401 || a.statusCode === 403).length;
  const apiErrors429 = apiLogs.filter((a) => a.statusCode === 429).length;
  const apiErrors5xx = apiLogs.filter((a) => a.statusCode >= 500).length;
  const apiAvgLatency = apiLogs.length
    ? Math.round(apiLogs.reduce((acc, a) => acc + a.durationMs, 0) / apiLogs.length)
    : Number(worker.api_response_ms || 0);

  const supabaseDiag = (() => {
    try {
      return getSupabaseStatusDiagnostics();
    } catch {
      return { configured: false, mode: 'unknown' };
    }
  })();

  const syncJobs = (syncJobsRes.rows || []).map((j: any) => ({
    id: str(j.id),
    provider: str(j.provider),
    jobType: str(j.job_type),
    status: str(j.status),
    triggeredBy: str(j.triggered_by),
    startedAt: isoVal(j.started_at),
    completedAt: isoVal(j.completed_at),
    durationMs: Number(j.duration_ms || 0),
    recordsReceived: Number(j.records_received || 0),
    recordsInserted: Number(j.records_inserted || 0),
    recordsUpdated: Number(j.records_updated || 0),
    recordsUnchanged: Number(j.records_unchanged || 0),
    recordsFailed: Number(j.records_failed || 0),
    errorSummary: str(j.error_summary)
  }));

  const syncErrors = (syncErrorsRes.rows || []).map((e: any) => ({
    id: str(e.id),
    jobId: str(e.job_id),
    externalId: str(e.external_id),
    errorType: str(e.error_type),
    errorMessage: str(e.error_message),
    retryCount: Number(e.retry_count || 0),
    status: str(e.status),
    createdAt: isoVal(e.created_at)
  }));

  const duplicateReservations = (dupCheckRes.rows || []).map((d: any) => ({
    reservationNumber: str(d.reservation_number),
    count: Number(d.cnt || 0)
  }));

  const integrityIssues = (integrityIssuesRes.rows || []).map((i: any) => ({
    id: str(i.id),
    issueType: str(i.issue_type),
    severity: str(i.severity),
    entityType: str(i.entity_type),
    entityId: str(i.entity_id),
    description: str(i.description),
    status: str(i.status),
    createdAt: isoVal(i.created_at)
  }));

  const recentActivity = (activityRes.rows || []).map((a: any) => ({
    id: str(a.id),
    employeeName: str(a.employee_name),
    actionType: str(a.action_type),
    entityType: str(a.entity_type),
    entityId: str(a.entity_id),
    details: str(a.details),
    createdAt: isoVal(a.created_at)
  }));

  const recentErrors = (errorLogsRes.rows || []).map((e: any) => ({
    id: str(e.id),
    context: str(e.context),
    action: str(e.action),
    message: str(e.message),
    createdAt: isoVal(e.created_at)
  }));

  return {
    serverTime: new Date(nowMs).toISOString(),
    todayDate: today,
    dataSource: 'postgresql',
    queryErrors,
    counts: {
      totalActive,
      expiringToday: expiringToday.length,
      expiring24h: expiring24h.length,
      expiring48h: expiring48h.length,
      expiring7d: expiring7d.length,
      overdueReturn: overdueReturn.length,
      overduePickup: overduePickup.length,
      needsIntervention: needsIntervention.length,
      staleBookings: staleBookings.length,
      missingData: missingData.length,
      dueFollowUps: dueFollowUps.length,
      overdueFollowUps: overdueFollowUps.length,
      urgentFollowUps: urgentFollowUps.length,
      waitingReplyFollowUps: waitingReplyFollowUps.length,
      openProblems: openProblems.length,
      unreadNotifications: (notifRes.rows || []).length,
      openTasks: (myDayRes.rows || []).length,
      openSyncErrors: syncErrors.filter((e) => e.status === 'open' || e.status === 'retrying').length,
      duplicateGroups: duplicateReservations.length,
      integrityIssues: integrityIssues.length + duplicateReservations.length + invalidDatesCount + Number(orphanRow.orphan_follow_ups || 0) + Number(orphanRow.orphan_problems || 0)
    },
    lists: {
      overdueReturn: overdueReturn.slice(0, 60),
      expiringToday: expiringToday.slice(0, 60),
      expiring24h: expiring24h.slice(0, 60),
      expiring48h: expiring48h.slice(0, 60),
      expiring7d: expiring7d.slice(0, 60),
      overduePickup: overduePickup.slice(0, 60),
      needsIntervention: needsIntervention.slice(0, 60),
      staleBookings: staleBookings.slice(0, 60),
      missingData: missingData.slice(0, 60),
      dueFollowUps: dueFollowUps.slice(0, 40),
      overdueFollowUps: overdueFollowUps.slice(0, 40),
      urgentFollowUps: urgentFollowUps.slice(0, 40),
      waitingReplyFollowUps: waitingReplyFollowUps.slice(0, 40),
      openProblems: openProblems.slice(0, 40),
      myDayTasks: (myDayRes.rows || []).map((t: any) => ({
        id: str(t.id),
        title: str(t.title),
        priority: str(t.priority || 'normal'),
        status: str(t.status || 'open'),
        linkedReservationNumber: str(t.linked_reservation_number)
      })),
      notifications: (notifRes.rows || []).map((n: any) => ({
        id: str(n.id),
        title: str(n.title),
        message: str(n.message),
        type: str(n.type || 'info'),
        createdAt: isoVal(n.created_at)
      }))
    },
    sync: {
      apiConfigured: rgTokenPresent,
      apiStatus,
      dbHealthy,
      dbLatencyMs,
      isSyncing: Boolean(worker.is_syncing),
      workerStatus: str(worker.canonical_status || worker.status || 'stopped'),
      lastSyncAt: lastSuccessAt,
      nextRunAt,
      lastError: workerErr,
      consecutiveErrors: Number(worker.consecutive_errors || 0),
      apiResponseMs: Number(worker.api_response_ms || apiAvgLatency || 0),
      dbProcessingMs: Number(worker.db_processing_ms || 0),
      lastImportedCount: Number(worker.last_imported_count ?? recentLogs[0]?.importedCount ?? 0),
      lastUpdatedCount: Number(worker.last_updated_count ?? recentLogs[0]?.updatedCount ?? 0),
      lastFailedCount: Number(recentLogs[0]?.failedCount || 0),
      recentLogs
    },
    sections: {
      database: {
        connected: dbHealthy,
        latencyMs: dbLatencyMs,
        checkedAt: new Date(nowMs).toISOString(),
        provider: getDatabaseProviderInfo().provider,
        providerLabel: getDatabaseProviderInfo().label,
        pool: {
          maxPoolSize: getPoolMetrics().maxPoolSize,
          totalCount: getPoolMetrics().totalCount,
          idleCount: getPoolMetrics().idleCount,
          waitingCount: getPoolMetrics().waitingCount,
          poolExhausted: getPoolMetrics().poolExhausted
        },
        supabase: supabaseDiag,
        rowCounts: {
          reservations: Number(tableCountsRow.reservations_count || 0),
          followUps: Number(tableCountsRow.follow_ups_count || 0),
          problems: Number(tableCountsRow.problems_count || 0),
          drafts: Number(tableCountsRow.drafts_count || 0),
          notifications: Number(tableCountsRow.notifications_count || 0),
          kbArticles: Number(tableCountsRow.kb_articles_count || 0),
          syncJobs: Number(tableCountsRow.sync_jobs_count || 0)
        },
        queryErrors
      },
      api: {
        baseUrl: str(serverCfg?.rgApiBaseUrl || 'https://api.rentalgate.net/api'),
        status: apiStatus,
        tokenConfigured: rgTokenPresent,
        tokenValidFormat: Boolean(tokenValidation?.valid),
        tokenIsJwt: Boolean(jwtInfo.isJwt),
        tokenExpired: Boolean(jwtInfo.expired),
        tokenExpiresAt: jwtInfo.expiresAt || null,
        avgLatencyMs: apiAvgLatency,
        lastHttpStatus: apiLogs[0]?.statusCode || 0,
        authErrorsCount: apiErrors401,
        rateLimitCount: apiErrors429,
        serverErrorsCount: apiErrors5xx,
        recentRequests: apiLogs
      },
      sync: {
        workerStatus: str(worker.canonical_status || worker.status || 'stopped'),
        isSyncing: Boolean(worker.is_syncing),
        lastSyncAt: lastSuccessAt,
        nextRunAt,
        consecutiveErrors: Number(worker.consecutive_errors || 0),
        lastError: workerErr,
        checkpoints: (syncCheckpointsRes.rows || []).map((c: any) => ({
          provider: str(c.provider),
          resource: str(c.resource),
          cursorValue: str(c.cursor_value),
          lastPage: Number(c.last_page || 0),
          lastSyncedAt: isoVal(c.last_synced_at),
          updatedAt: isoVal(c.updated_at)
        })),
        jobs: syncJobs,
        errors: syncErrors,
        legacyLogs: recentLogs
      },
      integrity: {
        missingRequiredCount: missingData.length,
        staleCount: staleBookings.length,
        invalidDatesCount,
        orphanFollowUpsCount: Number(orphanRow.orphan_follow_ups || 0),
        orphanProblemsCount: Number(orphanRow.orphan_problems || 0),
        duplicateReservations,
        openIssues: integrityIssues
      },
      activity: {
        recentActivity,
        recentErrors
      }
    }
  };
}

export async function getSavedFilters(executor: DbExecutor, session: AuthSession, payload: Record<string, any> = {}) {
  const scope = str(payload.scope || 'reservations');
  const res = await executor.query<any>(
    `SELECT id, scope, name, filters_json, is_favorite, created_at, updated_at
     FROM saved_filters
     WHERE user_id = $1 AND scope = $2
     ORDER BY is_favorite DESC, updated_at DESC`,
    [session.user.id, scope]
  ).catch(() => ({ rows: [] }));
  return {
    items: (res.rows || []).map((r: any) => ({
      id: str(r.id),
      scope: str(r.scope),
      name: str(r.name),
      filters: r.filters_json || {},
      isFavorite: Boolean(r.is_favorite),
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : str(r.created_at),
      updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : str(r.updated_at)
    }))
  };
}

export async function saveFilterPreset(executor: DbExecutor, session: AuthSession, payload: Record<string, any> = {}) {
  const name = str(payload.name);
  if (!name) throw new Error('VALIDATION_ERROR: اسم الفلتر المحفوظ مطلوب.');
  const scope = str(payload.scope || 'reservations');
  const filters = (payload.filters && typeof payload.filters === 'object') ? payload.filters : {};
  const isFavorite = Boolean(payload.isFavorite);
  const id = str(payload.id) || genId('FLT');

  await executor.query(
    `INSERT INTO saved_filters (id, user_id, scope, name, filters_json, is_favorite, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, NOW(), NOW())
     ON CONFLICT (id) DO UPDATE SET
       name = EXCLUDED.name,
       filters_json = EXCLUDED.filters_json,
       is_favorite = EXCLUDED.is_favorite,
       updated_at = NOW()
     WHERE saved_filters.user_id = $2`,
    [id, session.user.id, scope, name, JSON.stringify(filters), isFavorite]
  );
  return { id, scope, name, filters, isFavorite };
}

export async function deleteFilterPreset(executor: DbExecutor, session: AuthSession, payload: Record<string, any> = {}) {
  const id = str(payload.id);
  if (!id) throw new Error('VALIDATION_ERROR: معرف الفلتر مطلوب.');
  await executor.query(`DELETE FROM saved_filters WHERE id = $1 AND user_id = $2`, [id, session.user.id]);
  return { deleted: true, id };
}

export async function getUserWorkspacePrefs(executor: DbExecutor, session: AuthSession) {
  const res = await executor.query<any>(
    `SELECT dashboard_json, notifications_json, monitoring_json, updated_at
     FROM user_workspace_prefs WHERE user_id = $1 LIMIT 1`,
    [session.user.id]
  ).catch(() => ({ rows: [] }));
  const row = res.rows?.[0];
  return {
    dashboard: row?.dashboard_json || {},
    notifications: row?.notifications_json || { soundEnabled: false, dnd: false, dedupMinutes: 60 },
    monitoring: row?.monitoring_json || { refreshSeconds: 30 }
  };
}

export async function saveUserWorkspacePrefs(executor: DbExecutor, session: AuthSession, payload: Record<string, any> = {}) {
  const existingRes = await executor.query<any>(
    `SELECT dashboard_json, notifications_json, monitoring_json
     FROM user_workspace_prefs WHERE user_id = $1 LIMIT 1`,
    [session.user.id]
  ).catch(() => ({ rows: [] }));
  const ex = existingRes.rows?.[0] || {};
  const dashboard = (payload.dashboard && typeof payload.dashboard === 'object')
    ? { ...(ex.dashboard_json || {}), ...payload.dashboard }
    : (ex.dashboard_json || {});
  const notifications = (payload.notifications && typeof payload.notifications === 'object')
    ? { ...(ex.notifications_json || {}), ...payload.notifications }
    : (ex.notifications_json || { soundEnabled: false, dnd: false, dedupMinutes: 60 });
  const monitoring = (payload.monitoring && typeof payload.monitoring === 'object')
    ? { ...(ex.monitoring_json || {}), ...payload.monitoring }
    : (ex.monitoring_json || { refreshSeconds: 30 });

  await executor.query(
    `INSERT INTO user_workspace_prefs (user_id, dashboard_json, notifications_json, monitoring_json, updated_at)
     VALUES ($1, $2::jsonb, $3::jsonb, $4::jsonb, NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       dashboard_json = EXCLUDED.dashboard_json,
       notifications_json = EXCLUDED.notifications_json,
       monitoring_json = EXCLUDED.monitoring_json,
       updated_at = NOW()`,
    [session.user.id, JSON.stringify(dashboard), JSON.stringify(notifications), JSON.stringify(monitoring)]
  );
  return { saved: true, dashboard, notifications, monitoring };
}

export async function markAllNotificationsRead(executor: DbExecutor, session: AuthSession) {
  await executor.query(
    `UPDATE notifications
     SET is_read = TRUE, updated_at = NOW()
     WHERE deleted_at IS NULL
       AND (recipient_employee_id = $1 OR recipient_employee_id = '' OR recipient_role = $2)
       AND is_read = FALSE`,
    [session.user.id, session.user.role]
  );
  return { markedAll: true };
}

export async function createDedupedNotification(
  executor: DbExecutor,
  opts: {
    recipientEmployeeId?: string;
    recipientRole?: string;
    type: string;
    title: string;
    message: string;
    entityType?: string;
    entityId?: string;
    eventKey: string;
  }
): Promise<{ created: boolean; id?: string }> {
  const eventKey = str(opts.eventKey);
  if (eventKey) {
    const exists = await executor.query<any>(
      `SELECT id FROM notifications WHERE event_key = $1 AND recipient_employee_id = $2 AND deleted_at IS NULL LIMIT 1`,
      [eventKey, str(opts.recipientEmployeeId)]
    ).catch(() => ({ rows: [] }));
    if (exists.rows?.[0]) return { created: false, id: str(exists.rows[0].id) };
  }
  const id = genId('NTF');
  await executor.query(
    `INSERT INTO notifications (id, recipient_employee_id, recipient_role, type, title, message, entity_type, entity_id, event_key, is_read, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, FALSE, NOW(), NOW())`,
    [
      id,
      str(opts.recipientEmployeeId),
      str(opts.recipientRole),
      str(opts.type),
      str(opts.title),
      str(opts.message),
      str(opts.entityType),
      str(opts.entityId),
      eventKey
    ]
  );
  return { created: true, id };
}

export async function getMyDayData(executor: DbExecutor, session: AuthSession) {
  const nowMs = Date.now();
  const today = new Date(nowMs + 3 * 3600000).toISOString().slice(0, 10);
  const [tasksRes, monData] = await Promise.all([
    executor.query<any>(
      `SELECT id, title, notes, priority, status, due_date, due_time, sort_order,
              linked_reservation_id, linked_reservation_number, completed_at, created_at, updated_at
       FROM my_day_tasks
       WHERE user_id = $1 AND (status = 'open' OR due_date = $2 OR completed_at >= NOW() - INTERVAL '1 day')
       ORDER BY (status = 'done') ASC, sort_order ASC, created_at DESC
       LIMIT 100`,
      [session.user.id, today]
    ).catch(() => ({ rows: [] })),
    getLiveMonitoringData(executor, session)
  ]);

  const tasks = (tasksRes.rows || []).map((r: any) => ({
    id: str(r.id),
    title: str(r.title),
    notes: str(r.notes),
    priority: str(r.priority || 'normal'),
    status: str(r.status || 'open'),
    dueDate: str(r.due_date || today),
    dueTime: str(r.due_time),
    sortOrder: Number(r.sort_order || 0),
    linkedReservationId: str(r.linked_reservation_id),
    linkedReservationNumber: str(r.linked_reservation_number),
    completedAt: r.completed_at instanceof Date ? r.completed_at.toISOString() : str(r.completed_at)
  }));

  const doneCount = tasks.filter((t) => t.status === 'done').length;
  const openCount = tasks.length - doneCount;
  const completionPct = tasks.length > 0 ? Math.round((doneCount / tasks.length) * 100) : 0;

  return {
    todayDate: today,
    serverTime: new Date(nowMs).toISOString(),
    tasks,
    stats: {
      totalTasks: tasks.length,
      completedTasks: doneCount,
      openTasks: openCount,
      completionPct,
      dueFollowUps: monData.counts.dueFollowUps,
      overdueFollowUps: monData.counts.overdueFollowUps,
      expiringToday: monData.counts.expiringToday,
      overdueBookings: monData.counts.overdueReturn
    },
    dueFollowUps: (monData.lists.dueFollowUps || []).slice(0, 12),
    overdueFollowUps: (monData.lists.overdueFollowUps || []).slice(0, 12),
    bookingsNeedingAction: [
      ...(monData.lists.overdueReturn || []).slice(0, 8),
      ...(monData.lists.expiringToday || []).slice(0, 8)
    ].slice(0, 12)
  };
}

export async function saveMyDayTask(executor: DbExecutor, session: AuthSession, payload: Record<string, any> = {}) {
  const title = str(payload.title);
  if (!title) throw new Error('VALIDATION_ERROR: عنوان المهمة مطلوب.');
  const id = str(payload.id) || genId('MDT');
  const today = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
  const priority = ['high', 'normal', 'low'].includes(str(payload.priority).toLowerCase()) ? str(payload.priority).toLowerCase() : 'normal';
  const notes = str(payload.notes);
  const dueDate = str(payload.dueDate) || today;
  const dueTime = str(payload.dueTime);
  const linkedResNum = str(payload.linkedReservationNumber);
  const linkedResId = str(payload.linkedReservationId);
  const sortOrder = Number.isFinite(Number(payload.sortOrder)) ? Math.floor(Number(payload.sortOrder)) : 0;

  await executor.query(
    `INSERT INTO my_day_tasks (id, user_id, title, notes, priority, status, due_date, due_time, sort_order, linked_reservation_id, linked_reservation_number, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,'open',$6,$7,$8,$9,$10,NOW(),NOW())
     ON CONFLICT (id) DO UPDATE SET
       title = EXCLUDED.title,
       notes = EXCLUDED.notes,
       priority = EXCLUDED.priority,
       due_date = EXCLUDED.due_date,
       due_time = EXCLUDED.due_time,
       linked_reservation_id = EXCLUDED.linked_reservation_id,
       linked_reservation_number = EXCLUDED.linked_reservation_number,
       updated_at = NOW()
     WHERE my_day_tasks.user_id = $2`,
    [id, session.user.id, title, notes, priority, dueDate, dueTime, sortOrder, linkedResId, linkedResNum]
  );
  return { id, title, notes, priority, dueDate, dueTime, linkedReservationNumber: linkedResNum, status: 'open' };
}

export async function toggleMyDayTask(executor: DbExecutor, session: AuthSession, payload: Record<string, any> = {}) {
  const id = str(payload.id);
  if (!id) throw new Error('VALIDATION_ERROR: معرف المهمة مطلوب.');
  const res = await executor.query<any>(
    `UPDATE my_day_tasks
     SET status = CASE WHEN status = 'done' THEN 'open' ELSE 'done' END,
         completed_at = CASE WHEN status = 'done' THEN NULL ELSE NOW() END,
         updated_at = NOW()
     WHERE id = $1 AND user_id = $2
     RETURNING id, status, completed_at`,
    [id, session.user.id]
  );
  if (!res.rows?.[0]) throw new Error('NOT_FOUND: المهمة غير موجودة.');
  return { id: str(res.rows[0].id), status: str(res.rows[0].status), completedAt: res.rows[0].completed_at || null };
}

export async function reorderMyDayTasks(executor: DbExecutor, session: AuthSession, payload: Record<string, any> = {}) {
  const ids = Array.isArray(payload.orderedIds) ? payload.orderedIds.map((x: unknown) => str(x)).filter(Boolean) : [];
  for (let i = 0; i < ids.length; i += 1) {
    await executor.query(
      `UPDATE my_day_tasks SET sort_order = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2`,
      [ids[i], session.user.id, i]
    );
  }
  return { reordered: ids.length };
}

export async function deleteMyDayTask(executor: DbExecutor, session: AuthSession, payload: Record<string, any> = {}) {
  const id = str(payload.id);
  if (!id) throw new Error('VALIDATION_ERROR: معرف المهمة مطلوب.');
  await executor.query(`DELETE FROM my_day_tasks WHERE id = $1 AND user_id = $2`, [id, session.user.id]);
  return { deleted: true, id };
}

export async function getActionCenterData(executor: DbExecutor, session: AuthSession) {
  const mon = await getLiveMonitoringData(executor, session);
  const items: Array<{
    id: string;
    category: 'overdue_booking' | 'expiring_booking' | 'overdue_followup' | 'open_problem' | 'sync_error';
    severity: 'critical' | 'high' | 'medium';
    priorityScore: number;
    title: string;
    subtitle: string;
    dueAt: string;
    reservationId: string;
    reservationNumber: string;
    route: string;
  }> = [];

  for (const r of mon.lists.overdueReturn || []) {
    items.push({
      id: `ovb_${r.id}`,
      category: 'overdue_booking',
      severity: 'critical',
      priorityScore: 100 + Math.min(50, Math.round((r.overdueMinutes || 0) / 60)),
      title: `حجز متأخر عن الإرجاع #${r.reservationNumber || r.id}`,
      subtitle: `${r.customerName || '—'} · ${r.companyName || '—'} · ${r.overdueLabel || 'متأخر'}`,
      dueAt: [r.endDate, r.endTime].filter(Boolean).join(' '),
      reservationId: str(r.id),
      reservationNumber: str(r.reservationNumber),
      route: 'reservations'
    });
  }
  for (const f of mon.lists.overdueFollowUps || []) {
    items.push({
      id: `ovf_${f.id}`,
      category: 'overdue_followup',
      severity: 'high',
      priorityScore: 85,
      title: `متابعة متأخرة ${f.reservationNumber ? '#' + f.reservationNumber : ''}`,
      subtitle: `${f.customerName || '—'} · ${f.notes || f.status || ''}`.slice(0, 120),
      dueAt: [f.date, f.time].filter(Boolean).join(' '),
      reservationId: str(f.reservationId),
      reservationNumber: str(f.reservationNumber),
      route: 'my-followups'
    });
  }
  for (const p of mon.lists.openProblems || []) {
    const isUrgent = /عاجل|high|critical|مرتفع/i.test(str(p.priority));
    items.push({
      id: `prb_${p.id}`,
      category: 'open_problem',
      severity: isUrgent ? 'critical' : 'high',
      priorityScore: isUrgent ? 95 : 75,
      title: `مشكلة مفتوحة ${p.problemNumber || ''}${p.reservationNumber ? ' (#' + p.reservationNumber + ')' : ''}`,
      subtitle: `${p.customerName || '—'} · ${p.description || p.status || ''}`.slice(0, 120),
      dueAt: str(p.createdAt).slice(0, 10),
      reservationId: str(p.reservationId),
      reservationNumber: str(p.reservationNumber),
      route: 'problems'
    });
  }
  for (const r of mon.lists.expiringToday || []) {
    items.push({
      id: `exp_${r.id}`,
      category: 'expiring_booking',
      severity: 'medium',
      priorityScore: 60,
      title: `حجز ينتهي اليوم #${r.reservationNumber || r.id}`,
      subtitle: `${r.customerName || '—'} · ${r.companyName || '—'}`,
      dueAt: [r.endDate, r.endTime].filter(Boolean).join(' '),
      reservationId: str(r.id),
      reservationNumber: str(r.reservationNumber),
      route: 'reservations'
    });
  }
  if (mon.sync.lastError) {
    items.push({
      id: 'sync_last_error',
      category: 'sync_error',
      severity: 'critical',
      priorityScore: 98,
      title: 'خطأ في المزامنة المباشرة',
      subtitle: mon.sync.lastError.slice(0, 160),
      dueAt: str(mon.sync.lastSyncAt).slice(0, 10),
      reservationId: '',
      reservationNumber: '',
      route: 'monitoring'
    });
  }

  items.sort((a, b) => b.priorityScore - a.priorityScore);
  return {
    serverTime: mon.serverTime,
    summary: {
      total: items.length,
      critical: items.filter((i) => i.severity === 'critical').length,
      high: items.filter((i) => i.severity === 'high').length,
      medium: items.filter((i) => i.severity === 'medium').length
    },
    items: items.slice(0, 80)
  };
}

export async function getPersonalAnalyticsData(executor: DbExecutor, _session: AuthSession, payload: Record<string, any> = {}) {
  const range = str(payload.range || '30d');
  const days = range === '7d' ? 7 : (range === '90d' ? 90 : (range === 'all' ? 3650 : 30));
  const [resTrend, compBreakdown, fuStats, probStats, actStats] = await Promise.all([
    executor.query<any>(
      `SELECT (created_at AT TIME ZONE 'Asia/Riyadh')::date::text AS day, COUNT(*)::int AS cnt
       FROM reservations
       WHERE deleted_at IS NULL AND created_at >= NOW() - ($1::int * INTERVAL '1 day')
       GROUP BY 1 ORDER BY 1 ASC`,
      [days]
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT COALESCE(NULLIF(company_name, ''), 'غير محدد') AS company, COUNT(*)::int AS cnt
       FROM reservations
       WHERE deleted_at IS NULL AND created_at >= NOW() - ($1::int * INTERVAL '1 day')
       GROUP BY 1 ORDER BY cnt DESC LIMIT 10`,
      [days]
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT
         COUNT(*)::int AS total_cnt,
         COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) IN ('مكتملة', 'مغلقة', 'completed', 'closed'))::int AS completed_cnt
       FROM follow_ups
       WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')`,
      [days]
    ).catch(() => ({ rows: [{ total_cnt: 0, completed_cnt: 0 }] })),
    executor.query<any>(
      `SELECT
         COUNT(*)::int AS total_cnt,
         COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) IN ('مغلقة', 'تم الحل', 'closed', 'resolved'))::int AS resolved_cnt
       FROM problems
       WHERE deleted_at IS NULL AND created_at >= NOW() - ($1::int * INTERVAL '1 day')`,
      [days]
    ).catch(() => ({ rows: [{ total_cnt: 0, resolved_cnt: 0 }] })),
    executor.query<any>(
      `SELECT COUNT(*)::int AS cur_cnt,
              (SELECT COUNT(*)::int FROM reservations WHERE deleted_at IS NULL
                 AND created_at >= NOW() - ($1::int * 2 * INTERVAL '1 day')
                 AND created_at < NOW() - ($1::int * INTERVAL '1 day')) AS prev_cnt
       FROM reservations
       WHERE deleted_at IS NULL AND created_at >= NOW() - ($1::int * INTERVAL '1 day')`,
      [days]
    ).catch(() => ({ rows: [{ cur_cnt: 0, prev_cnt: 0 }] }))
  ]);

  const curRes = Number(actStats.rows?.[0]?.cur_cnt || 0);
  const prevRes = Number(actStats.rows?.[0]?.prev_cnt || 0);
  const deltaPct = prevRes > 0 ? Math.round(((curRes - prevRes) / prevRes) * 100) : (curRes > 0 ? 100 : 0);
  const fuTotal = Number(fuStats.rows?.[0]?.total_cnt || 0);
  const fuDone = Number(fuStats.rows?.[0]?.completed_cnt || 0);
  const prTotal = Number(probStats.rows?.[0]?.total_cnt || 0);
  const prDone = Number(probStats.rows?.[0]?.resolved_cnt || 0);

  return {
    range,
    generatedAt: new Date().toISOString(),
    kpis: {
      bookingsCurrent: curRes,
      bookingsPrevious: prevRes,
      bookingsDeltaPct: deltaPct,
      followUpsTotal: fuTotal,
      followUpsCompleted: fuDone,
      followUpCompletionPct: fuTotal > 0 ? Math.round((fuDone / fuTotal) * 100) : 0,
      problemsTotal: prTotal,
      problemsResolved: prDone,
      problemResolutionPct: prTotal > 0 ? Math.round((prDone / prTotal) * 100) : 0
    },
    dailyTrend: (resTrend.rows || []).map((r: any) => ({ day: str(r.day), count: Number(r.cnt || 0) })),
    companies: (compBreakdown.rows || []).map((r: any) => ({ company: str(r.company), count: Number(r.cnt || 0) }))
  };
}

export async function getSystemHealthSummary(executor: DbExecutor, _session: AuthSession) {
  const t0 = Date.now();
  let dbOk = false;
  let dbLatencyMs = 0;
  try {
    await executor.query('SELECT 1 AS ok');
    dbOk = true;
    dbLatencyMs = Math.max(1, Date.now() - t0);
  } catch {
    dbOk = false;
    dbLatencyMs = Math.max(1, Date.now() - t0);
  }

  const [workerRes, outboxRes, countsRes, errLogsRes, syncJobsRes, serverCfg] = await Promise.all([
    executor.query<any>(`SELECT * FROM sync_worker_state WHERE id = 'primary' LIMIT 1`).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT
         COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'pending')::int AS pending_cnt,
         COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'processing')::int AS processing_cnt,
         COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) = 'retry')::int AS retry_cnt,
         COUNT(*) FILTER (WHERE LOWER(COALESCE(status, '')) IN ('dead_letter', 'failed'))::int AS failed_cnt
       FROM sheets_mirror_outbox`
    ).catch(() => ({ rows: [{}] })),
    executor.query<any>(
      `SELECT
         (SELECT COUNT(*)::int FROM reservations WHERE deleted_at IS NULL) AS reservations_cnt,
         (SELECT COUNT(*)::int FROM follow_ups) AS follow_ups_cnt,
         (SELECT COUNT(*)::int FROM problems WHERE deleted_at IS NULL) AS problems_cnt,
         (SELECT COUNT(*)::int FROM workspace_drafts) AS drafts_cnt,
         (SELECT COUNT(*)::int FROM kb_articles WHERE is_archived = FALSE) AS kb_articles_cnt,
         (SELECT COUNT(*)::int FROM employees WHERE deleted_at IS NULL AND COALESCE(status, 'active') = 'active') AS active_users_cnt`
    ).catch(() => ({ rows: [{}] })),
    executor.query<any>(
      `SELECT id, status, error_message, started_at FROM sync_log WHERE COALESCE(error_message, '') <> '' ORDER BY started_at DESC LIMIT 6`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT
         COUNT(*)::int AS total_cnt,
         COUNT(*) FILTER (WHERE status = 'failed')::int AS failed_cnt,
         COUNT(*) FILTER (WHERE status = 'completed')::int AS completed_cnt
       FROM sync_jobs
       WHERE started_at >= NOW() - INTERVAL '24 hours'`
    ).catch(() => ({ rows: [{}] })),
    resolveServerConfig(executor).catch(() => ({ rgToken: '' } as any))
  ]);

  const w = workerRes.rows?.[0] || {};
  const ob = outboxRes.rows?.[0] || {};
  const c = countsRes.rows?.[0] || {};
  const sj = syncJobsRes.rows?.[0] || {};

  return {
    checkedAt: new Date().toISOString(),
    backend: { healthy: true, uptimeSec: Math.round(process.uptime()) },
    database: { healthy: dbOk, latencyMs: dbLatencyMs },
    supabase: getSupabaseStatusDiagnostics(),
    legacyGasMirrorEnabled: isLegacyGasMirrorEnabled(),
    syncJobs24h: {
      total: Number(sj.total_cnt || 0),
      completed: Number(sj.completed_cnt || 0),
      failed: Number(sj.failed_cnt || 0)
    },
    api: { configured: Boolean(str(serverCfg?.rgToken)), status: str(serverCfg?.rgToken) ? 'configured' : 'missing_token' },
    sync: {
      workerStatus: str(w.canonical_status || w.status || 'stopped'),
      lastSyncAt: isoVal(w.last_success_at || w.last_sync_finished_at || w.last_run_at),
      nextRunAt: isoVal(w.next_run_at),
      lastError: str(w.last_error),
      consecutiveErrors: Number(w.consecutive_errors || 0),
      apiResponseMs: Number(w.api_response_ms || 0),
      dbProcessingMs: Number(w.db_processing_ms || 0)
    },
    outbox: {
      pending: Number(ob.pending_cnt || 0),
      processing: Number(ob.processing_cnt || 0),
      retry: Number(ob.retry_cnt || 0),
      failed: Number(ob.failed_cnt || 0)
    },
    integrity: {
      reservations: Number(c.reservations_cnt || 0),
      followUps: Number(c.follow_ups_cnt || 0),
      problems: Number(c.problems_cnt || 0),
      drafts: Number(c.drafts_cnt || 0),
      kbArticles: Number(c.kb_articles_cnt || 0),
      activeUsers: Number(c.active_users_cnt || 0)
    },
    recentErrors: (errLogsRes.rows || []).map((e: any) => ({
      id: str(e.id),
      status: str(e.status),
      message: str(e.error_message),
      at: e.started_at instanceof Date ? e.started_at.toISOString() : str(e.started_at)
    }))
  };
}

