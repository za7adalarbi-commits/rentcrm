import { crmCore, type AuthSession } from './auth.js';
import type { DbExecutor } from './db.js';

export type ReservationBucket =
  | 'all'
  | 'active'
  | 'completed'
  | 'cancelled'
  | 'rejected'
  | 'created'
  | 'expiring_today'
  | 'expiring_24h'
  | 'expiring_48h'
  | 'expiring_7d'
  | 'expired'
  | 'overdue_return'
  | 'overdue_pickup'
  | 'missing_data'
  | 'needs_intervention'
  | 'has_problem'
  | 'stale';

export interface UnifiedExtensionRecord {
  id: string;
  reservationId: string;
  endDate: string;
  endTime: string;
  statusCode: string;
  paymentStatus: string;
  isAcceptedAndPaid: boolean;
}

export interface UnifiedReservationRecord {
  id: string;
  reservationNumber: string;
  externalId: string;
  sourceReservationId: string;
  referenceNumber: string;
  customerName: string;
  customerPhone: string;
  companyName: string;
  branchName: string;
  carName: string;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  extendedUntilDate: string;
  extendedUntilTime: string;
  effectiveEndDate: string;
  effectiveEndTime: string;
  internalStatus: string;
  originalStatusAr: string;
  originalStatusCode: string;
  createdWorkflowState: string;
  status: string;
  totalAmount: number | null;
  hasProblem: boolean;
  isAcceptedAndPaid: boolean;
  lastSyncAt: string;
  updatedAt: string;
  classification: {
    lifecycle: 'active' | 'completed' | 'cancelled' | 'rejected' | 'created' | 'other';
    isActive: boolean;
    isCompleted: boolean;
    isCancelled: boolean;
    isRejected: boolean;
    isCreated: boolean;
    isClosed: boolean;
    isExpired: boolean;
    isExpiringToday: boolean;
    isExpiring24h: boolean;
    isExpiring48h: boolean;
    isExpiring7d: boolean;
    isOverdueReturn: boolean;
    isOverduePickup: boolean;
    isStale: boolean;
    hasMissingData: boolean;
    missingFields: string[];
    overdueLabel: string;
    overdueMinutes: number;
    needsIntervention: boolean;
    interventionReason: string;
  };
}

export interface UnifiedReservationSummaryCounts {
  total: number;
  active: number;
  completed: number;
  cancelled: number;
  rejected: number;
  created: number;
  expiringToday: number;
  expiring24h: number;
  expiring48h: number;
  expiring7d: number;
  expired: number;
  overdueReturn: number;
  overduePickup: number;
  missingData: number;
  hasProblem: number;
  stale: number;
  needsIntervention: number;
  invalidDatesCount: number;
}

export interface ReservationFilterOptions {
  bucket?: ReservationBucket;
  company?: string;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  limit?: number;
  offset?: number;
  nowMs?: number;
}

function str(v: unknown): string {
  return String(v ?? '').trim();
}

function isoVal(v: unknown): string {
  if (!v) return '';
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString();
  const s = str(v);
  return s;
}

export function normalizeArabicDigits(raw: string): string {
  return String(raw || '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

export function parseRiyadhDueMs(dateStr: string, timeStr?: string): number | null {
  const d = str(dateStr).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const rawTime = normalizeArabicDigits(str(timeStr || '23:59'));
  const m = rawTime.match(/^(\d{1,2}):(\d{2})/);
  const hh = m ? String(Math.min(23, Math.max(0, Number(m[1])))).padStart(2, '0') : '23';
  const mm = m ? String(Math.min(59, Math.max(0, Number(m[2])))).padStart(2, '0') : '59';
  const ts = Date.parse(`${d}T${hh}:${mm}:00+03:00`);
  return Number.isFinite(ts) ? ts : null;
}

function detectLifecycleStatus(row: {
  internalStatus: string;
  originalStatusAr: string;
  originalStatusCode: string;
  createdWorkflowState: string;
}): 'active' | 'completed' | 'cancelled' | 'rejected' | 'created' | 'other' {
  const code = str(row.originalStatusCode).toUpperCase();
  const internal = str(row.internalStatus).toLowerCase();
  const ar = str(row.originalStatusAr).toLowerCase();
  const combined = `${code} ${internal} ${ar}`;

  if (
    code === 'CANCELLED' ||
    code === 'CANCELED' ||
    /cancel|ملغ[يى]|ملغاه|الغاء|إلغاء/i.test(combined)
  ) {
    return 'cancelled';
  }
  if (
    code === 'REJECTED' ||
    code === 'DECLINED' ||
    /reject|declin|مرفوض|رفض/i.test(combined)
  ) {
    return 'rejected';
  }
  if (
    code === 'COMPLETED' ||
    code === 'RETURNED' ||
    code === 'CLOSED' ||
    /complet|returned|finished|مكتمل|منتهي|تم\s*الإرجاع|تم\s*الارجاع|مغلق|مغلقة/i.test(combined)
  ) {
    return 'completed';
  }
  if (
    code === 'CREATED' ||
    code === 'PENDING' ||
    code === 'NEW' ||
    str(row.createdWorkflowState).toLowerCase() === 'created' ||
    /تم\s*الإنشاء|تم\s*الانشاء|بانتظار\s*الموافقة|جديد/i.test(combined)
  ) {
    return 'created';
  }
  if (
    typeof crmCore.isReservationClosedStatus === 'function' &&
    crmCore.isReservationClosedStatus(row)
  ) {
    return 'completed';
  }
  if (
    typeof crmCore.isExcludedMovementStatus === 'function' &&
    crmCore.isExcludedMovementStatus(row)
  ) {
    return 'cancelled';
  }
  return 'active';
}

export function classifyReservationRow(
  rawRow: Record<string, any>,
  extensions: UnifiedExtensionRecord[] = [],
  nowMs: number = Date.now()
): { record: UnifiedReservationRecord; hasInvalidDate: boolean } {
  const riyadhOffset = 3 * 3600000;
  const today = new Date(nowMs + riyadhOffset).toISOString().slice(0, 10);
  const startOfTodayRiyadhMs = Date.parse(`${today}T00:00:00+03:00`);
  const endOfTodayRiyadhMs = Date.parse(`${today}T23:59:59+03:00`);
  const plus24hMs = nowMs + 24 * 3600000;
  const plus48hMs = nowMs + 48 * 3600000;
  const plus7dMs = nowMs + 7 * 24 * 3600000;
  const staleCutoffMs = nowMs - 48 * 3600000;

  const rawStart = str(rawRow.start_date ?? rawRow.startDate);
  const rawEnd = str(rawRow.end_date ?? rawRow.endDate);
  const rawExtEnd = str(rawRow.extended_until_date ?? rawRow.extendedUntilDate);
  const effEndRaw = rawExtEnd || rawEnd;

  const hasInvalidDate = Boolean(
    (rawStart && !/^\d{4}-\d{2}-\d{2}/.test(rawStart)) ||
    (effEndRaw && !/^\d{4}-\d{2}-\d{2}/.test(effEndRaw))
  );

  const id = str(rawRow.id);
  const sourceReservationId = str(rawRow.source_reservation_id ?? rawRow.sourceReservationId);
  const externalId = str(rawRow.external_id ?? rawRow.externalId) || sourceReservationId;
  const reservationNumber = str(rawRow.reservation_number ?? rawRow.reservationNumber);
  const internalStatus = str(rawRow.internal_status ?? rawRow.internalStatus);
  const originalStatusAr = str(rawRow.original_status_ar ?? rawRow.originalStatusAr);
  const originalStatusCode = str(rawRow.original_status_code ?? rawRow.originalStatusCode);
  const createdWorkflowState = str(rawRow.created_workflow_state ?? rawRow.createdWorkflowState);
  const customerName = str(rawRow.customer_name ?? rawRow.customerName);
  const customerPhone = str(rawRow.customer_phone ?? rawRow.customerPhone);
  const companyName = str(rawRow.company_name ?? rawRow.companyName);
  const branchName = str(rawRow.branch_name ?? rawRow.branchName);
  const carName = str(rawRow.car_name ?? rawRow.carName);
  const startDate = /^\d{4}-\d{2}-\d{2}/.test(rawStart) ? rawStart.slice(0, 10) : rawStart;
  const startTime = str(rawRow.start_time ?? rawRow.startTime);
  const endDate = /^\d{4}-\d{2}-\d{2}/.test(rawEnd) ? rawEnd.slice(0, 10) : rawEnd;
  const endTime = str(rawRow.end_time ?? rawRow.endTime);
  const extendedUntilDate = /^\d{4}-\d{2}-\d{2}/.test(rawExtEnd) ? rawExtEnd.slice(0, 10) : rawExtEnd;
  const extendedUntilTime = str(rawRow.extended_until_time ?? rawRow.extendedUntilTime);
  const effectiveEndDate = extendedUntilDate || endDate;
  const effectiveEndTime = extendedUntilTime || endTime;
  const hasProblem = Boolean(rawRow.has_problem ?? rawRow.hasProblem);
  const isAcceptedAndPaid = extensions.some((ex) => Boolean(ex.isAcceptedAndPaid));
  const updatedAt = isoVal(rawRow.updated_at ?? rawRow.updatedAt);
  const lastSyncAt = isoVal(rawRow.last_sync_at ?? rawRow.lastSyncAt);
  const rawTotal = rawRow.total_amount ?? rawRow.totalAmount;
  const totalAmount = rawTotal === null || rawTotal === undefined || rawTotal === ''
    ? null
    : (Number.isFinite(Number(rawTotal)) ? Number(rawTotal) : null);

  const lifecycle = detectLifecycleStatus({
    internalStatus,
    originalStatusAr,
    originalStatusCode,
    createdWorkflowState
  });

  const isCompleted = lifecycle === 'completed';
  const isCancelled = lifecycle === 'cancelled';
  const isRejected = lifecycle === 'rejected';
  const isCreated = lifecycle === 'created';
  const isClosed = isCompleted || isCancelled || isRejected;
  const isActive = !isClosed && !isCreated;

  const missingFields: string[] = [];
  if (!isClosed) {
    if (!customerName) missingFields.push('اسم العميل');
    if (!customerPhone) missingFields.push('رقم الجوال');
    if (!companyName) missingFields.push('الشركة');
    if (!effectiveEndDate) missingFields.push('تاريخ الانتهاء');
  }

  let isOverdueReturn = false;
  let overdueLabel = '';
  let overdueMinutes = 0;

  const endDueMs = parseRiyadhDueMs(effectiveEndDate, effectiveEndTime || '23:59');
  const startDueMs = parseRiyadhDueMs(startDate, startTime || '23:59');
  const isExpired = !isClosed && !isCreated && endDueMs !== null && endDueMs < nowMs;

  // Never classify completed, cancelled, rejected, or CREATED bookings as overdue returns
  if (!isClosed && !isCreated) {
    const coreInput = {
      id,
      reservationNumber,
      customerName,
      customerPhone,
      companyName,
      startDate,
      startTime,
      endDate: effectiveEndDate,
      endTime: effectiveEndTime,
      extendedUntilDate,
      extendedUntilTime,
      internalStatus,
      originalStatusAr,
      originalStatusCode,
      isAcceptedAndPaid
    };
    if (typeof crmCore.isReservationOverdueUnpaid === 'function') {
      const ov = crmCore.isReservationOverdueUnpaid(coreInput, extensions, nowMs);
      if (ov && ov.isOverdueUnpaid) {
        isOverdueReturn = true;
        overdueLabel = str(ov.labelAr || 'متأخر عن الإرجاع');
        overdueMinutes = Number(ov.overdueMinutes || 0);
      }
    } else if (endDueMs !== null && endDueMs < nowMs && !isAcceptedAndPaid) {
      isOverdueReturn = true;
      overdueMinutes = Math.max(1, Math.floor((nowMs - endDueMs) / 60000));
      overdueLabel = 'تجاوز موعد الإرجاع بدون تمديد مدفوع';
    }
  }

  const isOverduePickup = Boolean(
    !isClosed &&
    startDueMs !== null &&
    startDueMs < nowMs &&
    (
      isCreated ||
      (typeof crmCore.isPickupCompletedStatus === 'function' && !crmCore.isPickupCompletedStatus({
        internalStatus,
        originalStatusAr,
        originalStatusCode
      }))
    )
  );

  const isExpiringToday = Boolean(!isClosed && endDueMs !== null && endDueMs >= startOfTodayRiyadhMs && endDueMs <= endOfTodayRiyadhMs);
  const isExpiring24h = Boolean(!isClosed && endDueMs !== null && ((endDueMs >= nowMs && endDueMs <= plus24hMs) || (isOverdueReturn && endDueMs >= startOfTodayRiyadhMs)));
  const isExpiring48h = Boolean(!isClosed && endDueMs !== null && endDueMs >= nowMs && endDueMs <= plus48hMs);
  const isExpiring7d = Boolean(!isClosed && endDueMs !== null && endDueMs >= nowMs && endDueMs <= plus7dMs);

  const updMs = Date.parse(updatedAt);
  const isStale = Boolean(!isClosed && Number.isFinite(updMs) && updMs < staleCutoffMs);

  let interventionReason = '';
  if (isOverdueReturn) interventionReason = overdueLabel || 'متأخر عن الإرجاع';
  else if (missingFields.length > 0) interventionReason = `بيانات ناقصة: ${missingFields.join('، ')}`;
  else if (isOverduePickup) interventionReason = 'تجاوز موعد الاستلام';
  else if (hasProblem && !isClosed) interventionReason = 'مشكلة مفتوحة مرتبطة بالحجز';

  const needsIntervention = Boolean(interventionReason);

  return {
    hasInvalidDate,
    record: {
      id,
      reservationNumber,
      externalId,
      sourceReservationId,
      referenceNumber: str(rawRow.reference_number ?? rawRow.referenceNumber),
      customerName,
      customerPhone,
      companyName,
      branchName,
      carName,
      startDate,
      startTime,
      endDate,
      endTime,
      extendedUntilDate,
      extendedUntilTime,
      effectiveEndDate,
      effectiveEndTime,
      internalStatus,
      originalStatusAr,
      originalStatusCode,
      createdWorkflowState,
      status: internalStatus || originalStatusAr || originalStatusCode,
      totalAmount,
      hasProblem,
      isAcceptedAndPaid,
      lastSyncAt,
      updatedAt,
      classification: {
        lifecycle,
        isActive,
        isCompleted,
        isCancelled,
        isRejected,
        isCreated,
        isClosed,
        isExpired,
        isExpiringToday,
        isExpiring24h,
        isExpiring48h,
        isExpiring7d,
        isOverdueReturn,
        isOverduePickup,
        isStale,
        hasMissingData: missingFields.length > 0,
        missingFields,
        overdueLabel,
        overdueMinutes,
        needsIntervention,
        interventionReason
      }
    }
  };
}

export function matchesReservationBucket(rec: UnifiedReservationRecord, bucket: ReservationBucket): boolean {
  const c = rec.classification;
  switch (bucket) {
    case 'all': return true;
    case 'active': return c.isActive;
    case 'completed': return c.isCompleted;
    case 'cancelled': return c.isCancelled;
    case 'rejected': return c.isRejected;
    case 'created': return c.isCreated;
    case 'expiring_today': return c.isExpiringToday;
    case 'expiring_24h': return c.isExpiring24h;
    case 'expiring_48h': return c.isExpiring48h;
    case 'expiring_7d': return c.isExpiring7d;
    case 'expired': return c.isExpired;
    case 'overdue_return': return c.isOverdueReturn;
    case 'overdue_pickup': return c.isOverduePickup;
    case 'missing_data': return c.hasMissingData;
    case 'has_problem': return rec.hasProblem && !c.isClosed;
    case 'stale': return c.isStale;
    case 'needs_intervention': return c.needsIntervention;
    default: return true;
  }
}

export function computeSummaryCountsFromClassified(
  records: UnifiedReservationRecord[],
  invalidDatesCount: number = 0
): UnifiedReservationSummaryCounts {
  const counts: UnifiedReservationSummaryCounts = {
    total: records.length,
    active: 0,
    completed: 0,
    cancelled: 0,
    rejected: 0,
    created: 0,
    expiringToday: 0,
    expiring24h: 0,
    expiring48h: 0,
    expiring7d: 0,
    expired: 0,
    overdueReturn: 0,
    overduePickup: 0,
    missingData: 0,
    hasProblem: 0,
    stale: 0,
    needsIntervention: 0,
    invalidDatesCount
  };
  for (const r of records) {
    if (matchesReservationBucket(r, 'active')) counts.active += 1;
    if (matchesReservationBucket(r, 'completed')) counts.completed += 1;
    if (matchesReservationBucket(r, 'cancelled')) counts.cancelled += 1;
    if (matchesReservationBucket(r, 'rejected')) counts.rejected += 1;
    if (matchesReservationBucket(r, 'created')) counts.created += 1;
    if (matchesReservationBucket(r, 'expiring_today')) counts.expiringToday += 1;
    if (matchesReservationBucket(r, 'expiring_24h')) counts.expiring24h += 1;
    if (matchesReservationBucket(r, 'expiring_48h')) counts.expiring48h += 1;
    if (matchesReservationBucket(r, 'expiring_7d')) counts.expiring7d += 1;
    if (matchesReservationBucket(r, 'expired')) counts.expired += 1;
    if (matchesReservationBucket(r, 'overdue_return')) counts.overdueReturn += 1;
    if (matchesReservationBucket(r, 'overdue_pickup')) counts.overduePickup += 1;
    if (matchesReservationBucket(r, 'missing_data')) counts.missingData += 1;
    if (matchesReservationBucket(r, 'has_problem')) counts.hasProblem += 1;
    if (matchesReservationBucket(r, 'stale')) counts.stale += 1;
    if (matchesReservationBucket(r, 'needs_intervention')) counts.needsIntervention += 1;
  }
  return counts;
}

export function filterClassifiedReservations(
  records: UnifiedReservationRecord[],
  opts: ReservationFilterOptions = {}
): UnifiedReservationRecord[] {
  const bucket = opts.bucket || 'all';
  const company = str(opts.company).toLowerCase();
  const statusQ = str(opts.status).toLowerCase();
  const dateFrom = str(opts.dateFrom).slice(0, 10);
  const dateTo = str(opts.dateTo).slice(0, 10);
  const search = normalizeArabicDigits(str(opts.search)).toLowerCase();

  let filtered = records.filter((rec) => {
    if (!matchesReservationBucket(rec, bucket)) return false;
    if (company && !rec.companyName.toLowerCase().includes(company)) return false;
    if (statusQ) {
      const hay = `${rec.classification.lifecycle} ${rec.internalStatus} ${rec.originalStatusAr} ${rec.originalStatusCode}`.toLowerCase();
      if (!hay.includes(statusQ)) return false;
    }
    if (dateFrom && rec.effectiveEndDate && rec.effectiveEndDate < dateFrom) return false;
    if (dateTo && rec.effectiveEndDate && rec.effectiveEndDate > dateTo) return false;
    if (search) {
      const hay = `${rec.reservationNumber} ${rec.externalId} ${rec.sourceReservationId} ${rec.referenceNumber} ${rec.customerName} ${rec.customerPhone} ${rec.companyName} ${rec.carName}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  if (bucket === 'overdue_return') {
    filtered = [...filtered].sort((a, b) => b.classification.overdueMinutes - a.classification.overdueMinutes);
  }
  const offset = Math.max(0, Number(opts.offset || 0));
  const limit = opts.limit ? Math.max(1, Math.min(500, Number(opts.limit))) : filtered.length;
  return filtered.slice(offset, offset + limit);
}

function buildScopeSql(session: AuthSession): { whereSql: string; params: any[] } {
  const userRole = str(session.user?.role).toLowerCase();
  const userPerms = Array.isArray((session.user as any)?.permissions) ? (session.user as any).permissions : [];
  const canViewAll =
    ['developer', 'owner', 'general_manager', 'manager', 'supervisor', 'employee', 'staff'].includes(userRole) ||
    userPerms.includes('all') ||
    userPerms.includes('view_all_reservations');
  if (canViewAll) {
    return { whereSql: 'WHERE r.deleted_at IS NULL', params: [] };
  }
  return {
    whereSql: 'WHERE r.deleted_at IS NULL AND r.assigned_employee_ids @> $1::jsonb',
    params: [JSON.stringify([session.user.id])]
  };
}

export class ReservationService {
  static async loadClassifiedReservations(
    executor: DbExecutor,
    session: AuthSession,
    opts: { maxRows?: number; nowMs?: number } = {}
  ): Promise<{
    records: UnifiedReservationRecord[];
    counts: UnifiedReservationSummaryCounts;
    companies: string[];
    errors: string[];
    extByResId: Record<string, UnifiedExtensionRecord[]>;
  }> {
    const { whereSql, params } = buildScopeSql(session);
    const maxRows = Math.max(50, Math.min(5000, Number(opts.maxRows || 2500)));
    const nowMs = opts.nowMs ?? Date.now();
    const errors: string[] = [];

    // Safe query that works cleanly even if external_id column hasn't been backfilled yet
    const [resQ, extQ] = await Promise.all([
      executor.query<any>(
        `SELECT r.id, r.reservation_number, r.source_reservation_id,
                r.reference_number, r.customer_name, r.customer_phone, r.company_name,
                r.branch_name, r.car_name, r.start_date, r.start_time, r.end_date, r.end_time,
                r.extended_until_date, r.extended_until_time, r.internal_status,
                r.original_status_ar, r.original_status_code, r.created_workflow_state,
                r.total_amount, r.has_problem, r.last_sync_at, r.updated_at
           FROM reservations r
           ${whereSql}
          ORDER BY COALESCE(NULLIF(r.extended_until_date, ''), r.end_date) ASC NULLS LAST, r.updated_at DESC
          LIMIT ${maxRows}`,
        params
      ).catch((err) => {
        errors.push(`reservations: ${err instanceof Error ? err.message : String(err)}`);
        return { rows: [] };
      }),
      executor.query<any>(
        `SELECT id, reservation_id, end_date, end_time, status_code, payment_status, is_accepted_and_paid
           FROM extensions`
      ).catch((err) => {
        errors.push(`extensions: ${err instanceof Error ? err.message : String(err)}`);
        return { rows: [] };
      })
    ]);

    const extByResId: Record<string, UnifiedExtensionRecord[]> = {};
    for (const ex of extQ.rows || []) {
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

    const records: UnifiedReservationRecord[] = [];
    const companiesSet = new Set<string>();
    let invalidDatesCount = 0;

    for (const row of resQ.rows || []) {
      const rid = str(row.id);
      const { record, hasInvalidDate } = classifyReservationRow(row, extByResId[rid] || [], nowMs);
      if (hasInvalidDate) invalidDatesCount += 1;
      if (record.companyName) companiesSet.add(record.companyName);
      records.push(record);
    }

    return {
      records,
      counts: computeSummaryCountsFromClassified(records, invalidDatesCount),
      companies: Array.from(companiesSet).sort((a, b) => a.localeCompare(b, 'ar')),
      errors,
      extByResId
    };
  }

  static async getReservationSummaryCounts(
    executor: DbExecutor,
    session: AuthSession,
    opts: { nowMs?: number } = {}
  ): Promise<UnifiedReservationSummaryCounts> {
    const loaded = await this.loadClassifiedReservations(executor, session, { nowMs: opts.nowMs });
    return loaded.counts;
  }

  static async listReservationsByFilter(
    executor: DbExecutor,
    session: AuthSession,
    opts: ReservationFilterOptions = {}
  ): Promise<{ totalMatched: number; items: UnifiedReservationRecord[]; counts: UnifiedReservationSummaryCounts }> {
    const loaded = await this.loadClassifiedReservations(executor, session, { nowMs: opts.nowMs });
    const allMatched = filterClassifiedReservations(loaded.records, { ...opts, offset: 0, limit: loaded.records.length || 1 });
    const offset = Math.max(0, Number(opts.offset || 0));
    const limit = opts.limit ? Math.max(1, Math.min(500, Number(opts.limit))) : 100;
    return {
      totalMatched: allMatched.length,
      items: allMatched.slice(offset, offset + limit),
      counts: loaded.counts
    };
  }

  static async getReservationDetailsByRef(
    executor: DbExecutor,
    bookingRef: string
  ): Promise<Record<string, any> | null> {
    const clean = normalizeArabicDigits(str(bookingRef)).replace(/^#+/, '');
    if (!clean) return null;

    // Match safely using source_reservation_id / reservation_number / reference_number,
    // and retry with external_id if present in live DB schema.
    const baseSelect = `SELECT id, reservation_number, source_reservation_id, reference_number,
            customer_name, customer_phone, company_name, branch_name, car_name,
            start_date, start_time, end_date, end_time, extended_until_date, extended_until_time,
            internal_status, original_status_ar, original_status_code, created_workflow_state,
            total_amount, has_problem, last_sync_at, updated_at
       FROM reservations`;

    let res = await executor.query<any>(
      `${baseSelect}
        WHERE deleted_at IS NULL
          AND (reservation_number = $1
               OR source_reservation_id = $1
               OR external_id = $1
               OR reference_number = $1
               OR reservation_number ILIKE $2)
        ORDER BY CASE WHEN reservation_number = $1 THEN 0 ELSE 1 END, updated_at DESC
        LIMIT 1`,
      [clean, `%${clean}`]
    ).catch(async () => {
      return executor.query<any>(
        `${baseSelect}
          WHERE deleted_at IS NULL
            AND (reservation_number = $1
                 OR source_reservation_id = $1
                 OR reference_number = $1
                 OR reservation_number ILIKE $2)
          ORDER BY CASE WHEN reservation_number = $1 THEN 0 ELSE 1 END, updated_at DESC
          LIMIT 1`,
        [clean, `%${clean}`]
      ).catch(() => ({ rows: [] }));
    });

    const row = res.rows?.[0];
    if (!row) return null;

    const [extRes, fuRes, prbRes] = await Promise.all([
      executor.query<any>(
        `SELECT id, end_date, end_time, status_code, payment_status, is_accepted_and_paid
           FROM extensions WHERE reservation_id = $1 ORDER BY end_date DESC LIMIT 10`,
        [row.id]
      ).catch(() => ({ rows: [] })),
      executor.query<any>(
        `SELECT id, status, action, notes, follow_up_date, employee_name
           FROM follow_ups WHERE reservation_id = $1 OR reservation_number = $2 ORDER BY updated_at DESC LIMIT 10`,
        [row.id, str(row.reservation_number)]
      ).catch(() => ({ rows: [] })),
      executor.query<any>(
        `SELECT problem_number, priority, status, description, created_at
           FROM problems WHERE deleted_at IS NULL AND (reservation_id = $1 OR reservation_number = $2) ORDER BY created_at DESC LIMIT 10`,
        [row.id, str(row.reservation_number)]
      ).catch(() => ({ rows: [] }))
    ]);

    const exts: UnifiedExtensionRecord[] = (extRes.rows || []).map((e: any) => ({
      id: str(e.id),
      reservationId: str(row.id),
      endDate: str(e.end_date),
      endTime: str(e.end_time),
      statusCode: str(e.status_code),
      paymentStatus: str(e.payment_status),
      isAcceptedAndPaid: Boolean(e.is_accepted_and_paid)
    }));
    const { record } = classifyReservationRow(row, exts);

    return {
      ...record,
      extensions: exts,
      followUps: (fuRes.rows || []).map((f: any) => ({
        status: str(f.status),
        action: str(f.action),
        notes: str(f.notes).slice(0, 160),
        date: str(f.follow_up_date),
        employee: str(f.employee_name)
      })),
      problems: (prbRes.rows || []).map((p: any) => ({
        problemNumber: str(p.problem_number),
        priority: str(p.priority),
        status: str(p.status),
        description: str(p.description).slice(0, 160)
      }))
    };
  }
}
