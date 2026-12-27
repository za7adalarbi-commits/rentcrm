import crypto from 'node:crypto';
import type { AuthSession } from './auth.js';
import { crmCore } from './auth.js';
import type { DbExecutor } from './db.js';
import { resolveServerConfig } from './serverConfig.js';

function str(v: unknown): string {
  return String(v ?? '').trim();
}

function genId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

export async function getLiveMonitoringData(executor: DbExecutor, session: AuthSession) {
  const nowMs = Date.now();
  const riyadhOffset = 3 * 3600000;
  const ymd = (offsetHours: number) => new Date(nowMs + riyadhOffset + offsetHours * 3600000).toISOString().slice(0, 10);
  const today = ymd(0);
  const tomorrow = ymd(24);
  const in48h = ymd(48);
  const in7d = ymd(7 * 24);
  const staleCutoffMs = nowMs - 48 * 3600000;

  const canViewAll = ['developer', 'general_manager', 'manager', 'supervisor'].includes(session.user.role);
  const scopeSql = canViewAll ? 'WHERE r.deleted_at IS NULL' : 'WHERE r.deleted_at IS NULL AND r.assigned_employee_ids @> $1::jsonb';
  const scopeParams = canViewAll ? [] : [JSON.stringify([session.user.id])];

  const [resRes, extRes, fuRes, prbRes, workerRes, syncLogRes, serverCfg] = await Promise.all([
    executor.query<any>(
      `SELECT r.id, r.reservation_number, r.customer_name, r.customer_phone, r.company_name, r.branch_name,
              r.car_name, r.start_date, r.start_time, r.end_date, r.end_time, r.extended_until_date,
              r.extended_until_time, r.internal_status, r.original_status_ar, r.original_status_code,
              r.is_accepted_and_paid, r.updated_at, r.has_problem, r.created_workflow_state
       FROM reservations r
       ${scopeSql}
       ORDER BY r.updated_at DESC
       LIMIT 1500`,
      scopeParams
    ).catch(() => ({ rows: [] })),
    executor.query<any>(`SELECT * FROM extensions`).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT id, reservation_id, reservation_number, customer_name, status, follow_up_date, follow_up_time, notes, updated_at
       FROM follow_ups
       ORDER BY updated_at DESC
       LIMIT 400`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT id, problem_number, reservation_id, reservation_number, customer_name, priority, status, description, created_at
       FROM problems
       WHERE deleted_at IS NULL AND COALESCE(status, '') NOT IN ('مغلقة', 'تم الحل', 'closed', 'resolved')
       ORDER BY created_at DESC
       LIMIT 150`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(`SELECT * FROM sync_worker_state WHERE id = 'primary' LIMIT 1`).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT id, status, imported_count, updated_count, failed_count, error_message, started_at, finished_at
       FROM sync_log
       ORDER BY started_at DESC
       LIMIT 8`
    ).catch(() => ({ rows: [] })),
    resolveServerConfig(executor).catch(() => ({ rgToken: '' } as any))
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

  const expiringToday: any[] = [];
  const expiring24h: any[] = [];
  const expiring48h: any[] = [];
  const expiring7d: any[] = [];
  const overdueReturn: any[] = [];
  const overduePickup: any[] = [];
  const staleBookings: any[] = [];

  for (const row of resRes.rows || []) {
    const item = {
      id: str(row.id),
      reservationNumber: str(row.reservation_number),
      customerName: str(row.customer_name),
      customerPhone: str(row.customer_phone),
      companyName: str(row.company_name),
      branchName: str(row.branch_name),
      carName: str(row.car_name),
      startDate: str(row.start_date).slice(0, 10),
      startTime: str(row.start_time),
      endDate: str(row.extended_until_date || row.end_date).slice(0, 10),
      endTime: str(row.extended_until_time || row.end_time),
      internalStatus: str(row.internal_status),
      originalStatusAr: str(row.original_status_ar),
      originalStatusCode: str(row.original_status_code),
      extendedUntilDate: str(row.extended_until_date),
      extendedUntilTime: str(row.extended_until_time),
      isAcceptedAndPaid: Boolean(row.is_accepted_and_paid),
      hasProblem: Boolean(row.has_problem),
      updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : str(row.updated_at)
    };
    const isClosed = typeof crmCore.isReservationClosedStatus === 'function' && crmCore.isReservationClosedStatus(item);
    const isExcluded = typeof crmCore.isExcludedMovementStatus === 'function' && crmCore.isExcludedMovementStatus(item);
    if (isClosed || isExcluded) continue;

    if (typeof crmCore.isReservationOverdueUnpaid === 'function') {
      const ov = crmCore.isReservationOverdueUnpaid(item, extByResId[item.id] || [], nowMs);
      if (ov && ov.isOverdueUnpaid) {
        overdueReturn.push({ ...item, overdueLabel: ov.labelAr, overdueMinutes: ov.overdueMinutes });
      }
    }

    if (item.startDate && item.startDate < today && typeof crmCore.isPickupCompletedStatus === 'function' && !crmCore.isPickupCompletedStatus(item)) {
      overduePickup.push(item);
    }

    if (item.endDate === today) {
      expiringToday.push(item);
      expiring24h.push(item);
      expiring48h.push(item);
      expiring7d.push(item);
    } else if (item.endDate === tomorrow) {
      expiring24h.push(item);
      expiring48h.push(item);
      expiring7d.push(item);
    } else if (item.endDate > tomorrow && item.endDate <= in48h) {
      expiring48h.push(item);
      expiring7d.push(item);
    } else if (item.endDate > in48h && item.endDate <= in7d) {
      expiring7d.push(item);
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
    if (fDate === today) dueFollowUps.push(fuObj);
    else if (fDate && fDate < today) overdueFollowUps.push(fuObj);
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
    createdAt: p.created_at instanceof Date ? p.created_at.toISOString() : str(p.created_at)
  }));

  const worker = workerRes.rows?.[0] || {};
  const recentLogs = (syncLogRes.rows || []).map((l: any) => ({
    id: str(l.id),
    status: str(l.status),
    importedCount: Number(l.imported_count || 0),
    updatedCount: Number(l.updated_count || 0),
    failedCount: Number(l.failed_count || 0),
    errorMessage: str(l.error_message),
    startedAt: l.started_at instanceof Date ? l.started_at.toISOString() : str(l.started_at),
    finishedAt: l.finished_at instanceof Date ? l.finished_at.toISOString() : str(l.finished_at)
  }));

  overdueReturn.sort((a, b) => (b.overdueMinutes || 0) - (a.overdueMinutes || 0));

  return {
    serverTime: new Date(nowMs).toISOString(),
    todayDate: today,
    counts: {
      expiringToday: expiringToday.length,
      expiring24h: expiring24h.length,
      expiring48h: expiring48h.length,
      expiring7d: expiring7d.length,
      overdueReturn: overdueReturn.length,
      overduePickup: overduePickup.length,
      staleBookings: staleBookings.length,
      dueFollowUps: dueFollowUps.length,
      overdueFollowUps: overdueFollowUps.length,
      urgentFollowUps: urgentFollowUps.length,
      waitingReplyFollowUps: waitingReplyFollowUps.length,
      openProblems: openProblems.length
    },
    lists: {
      overdueReturn: overdueReturn.slice(0, 40),
      expiringToday: expiringToday.slice(0, 40),
      expiring24h: expiring24h.slice(0, 40),
      expiring48h: expiring48h.slice(0, 40),
      expiring7d: expiring7d.slice(0, 40),
      overduePickup: overduePickup.slice(0, 40),
      staleBookings: staleBookings.slice(0, 40),
      dueFollowUps: dueFollowUps.slice(0, 30),
      overdueFollowUps: overdueFollowUps.slice(0, 30),
      urgentFollowUps: urgentFollowUps.slice(0, 30),
      waitingReplyFollowUps: waitingReplyFollowUps.slice(0, 30),
      openProblems: openProblems.slice(0, 30)
    },
    sync: {
      apiConfigured: Boolean(str(serverCfg?.rgToken)),
      dbHealthy: true,
      workerStatus: str(worker.canonical_status || worker.status || 'Idle'),
      lastSyncAt: worker.last_sync_finished_at instanceof Date ? worker.last_sync_finished_at.toISOString() : str(worker.last_sync_finished_at),
      lastError: str(worker.last_error),
      lastImportedCount: Number(recentLogs[0]?.importedCount || 0),
      lastUpdatedCount: Number(recentLogs[0]?.updatedCount || 0),
      lastFailedCount: Number(recentLogs[0]?.failedCount || 0),
      recentLogs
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
  const dashboard = (payload.dashboard && typeof payload.dashboard === 'object') ? payload.dashboard : {};
  const notifications = (payload.notifications && typeof payload.notifications === 'object') ? payload.notifications : {};
  const monitoring = (payload.monitoring && typeof payload.monitoring === 'object') ? payload.monitoring : {};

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
