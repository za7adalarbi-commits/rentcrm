import { crmCore, generateId, parseJsonArray } from './auth.js';
import {
  AUTO_SYNC_MODES,
  extractSourceUpdatedTimestampMs,
  normalizeAutoSyncMode,
  type AutoSyncMode
} from './autoSyncLogic.js';
import { recordChangeEvent } from './changeTracker.js';
import { upsertCustomersFromReservationsTx } from './customerHelpers.js';
import {
  ensureDbExecutor,
  runWithSavepoint,
  withTransientTransactionRetry,
  type DbClient,
  type DbExecutor
} from './db.js';
import { logBackendError } from './logger.js';
import {
  buildRgAuthHeaders,
  buildRgHttpError,
  parseRgJsonResponseSafe,
  rgFetchWithRetry,
  validateRgToken
} from './rgApiClient.js';
import {
  buildRentalGateEndpointUrl,
  inspectJwtExpiryInfo,
  normalizeRgApiBaseUrl,
  resolveServerConfig
} from './serverConfig.js';

function str(v: unknown, fallback = ''): string {
  if (v === null || v === undefined) return fallback;
  return String(v).trim();
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export type CreatedWorkflowState = '' | 'created' | 'claimed' | 'transferred' | 'closed';

export type CreatedTransitionDecision =
  | { action: 'noop'; targetState: CreatedWorkflowState; reason: string; statusCode: string }
  | { action: 'transfer'; targetState: 'transferred'; reason: string; statusCode: string }
  | { action: 'close'; targetState: 'closed'; reason: string; statusCode: string };

const CREATED_STATUS_CODES = new Set(['created', 'status_created']);

const CONFIRMED_TRANSFER_STATUS_CODES = new Set([
  'confirmed',
  'booked',
  'reserved',
  'approved',
  'accepted',
  'admin_approved',
  'active',
  'started',
  'in_progress',
  'on_the_way',
  'ready',
  'ready_for_pickup',
  'ready_to_pickup',
  'delivered',
  'picked_up',
  'received',
  'on_rent',
  'rented',
  'car_received',
  'ongoing',
  'extended',
  'automatically_extended',
  'completed',
  'finished',
  'paid',
  'wallet_paid',
  'paid_by_wallet',
  'paid_wallet',
  'مؤكد',
  'تم الحجز',
  'مقبول',
  'نشط',
  'نشط الآن',
  'جاهز للاستلام',
  'تم التسليم',
  'في الطريق',
  'مدفوع',
  'مدفوع عن طريق المحفظة',
  'تم التمديد',
  'منتهي'
]);

const FAILED_OR_INELIGIBLE_STATUS_CODES = new Set([
  'failed',
  'error',
  'expired',
  'no_show',
  'noshow',
  'draft',
  'void',
  'voided',
  'invalid',
  'timeout',
  'timed_out',
  'abandoned',
  'rejected',
  'declined',
  'refused',
  'cancelled',
  'canceled',
  'ملغي',
  'ملغى',
  'مرفوض',
  'منتهي الصلاحية',
  'لم يحضر',
  'فشل'
]);

export function extractRawApiStatusCode(raw: any): string {
  if (!raw || typeof raw !== 'object') {
    return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  }
  const fromCore = str(crmCore.extractReservationStatusCode(raw, true)).toLowerCase();
  if (fromCore) return fromCore;
  const cand =
    raw.reservationStatus ??
    raw.statusCode ??
    raw.status_code ??
    raw.originalStatusCode ??
    raw.status ??
    raw.original_status_code ??
    '';
  if (cand && typeof cand === 'object') {
    return str(cand.code || cand.name || cand.value || cand.en || cand.ar).toLowerCase();
  }
  return str(cand).toLowerCase();
}

export function isCreatedApiStatus(raw: any): boolean {
  const code = extractRawApiStatusCode(raw).replace(/[\s-]+/g, '_');
  if (CREATED_STATUS_CODES.has(code)) return true;
  if (raw && typeof raw === 'object') {
    const ar = str(raw.originalStatusAr || raw.statusAr || raw.original_status_ar || raw.status_ar);
    const rawCodeField = str(raw.status || raw.reservationStatus || raw.statusCode).toLowerCase();
    if (!code && ar === 'تم الإنشاء') return true;
    if (CREATED_STATUS_CODES.has(rawCodeField)) return true;
  }
  return false;
}

export function isFailedBookingApiStatus(raw: any): boolean {
  const code = extractRawApiStatusCode(raw).replace(/[\s-]+/g, '_');
  if (!code) {
    if (raw && typeof raw === 'object') {
      if (raw.isSourceCancelled === true || raw.isSourceRejected === true) return true;
      if (typeof crmCore.isInactiveReservation === 'function' && crmCore.isInactiveReservation(raw)) return true;
    }
    return false;
  }
  if (FAILED_OR_INELIGIBLE_STATUS_CODES.has(code)) return true;
  if (typeof crmCore.isRejectedToken === 'function' && crmCore.isRejectedToken(code)) return true;
  if (typeof crmCore.isCancelledToken === 'function' && crmCore.isCancelledToken(code)) return true;
  if (
    raw &&
    typeof raw === 'object' &&
    typeof crmCore.classifyReservationLifecycle === 'function' &&
    crmCore.classifyReservationLifecycle(raw) !== 'active'
  ) {
    return true;
  }
  return false;
}

export function isConfirmedBookedApiStatus(raw: any): boolean {
  if (!raw) return false;
  if (isCreatedApiStatus(raw) || isFailedBookingApiStatus(raw)) return false;
  const code = extractRawApiStatusCode(raw).replace(/[\s-]+/g, '_');
  if (CONFIRMED_TRANSFER_STATUS_CODES.has(code)) return true;
  if (raw && typeof raw === 'object') {
    const ar = str(raw.originalStatusAr || raw.statusAr || raw.original_status_ar || raw.status_ar);
    if (CONFIRMED_TRANSFER_STATUS_CODES.has(ar)) return true;
    if (code && CONFIRMED_TRANSFER_STATUS_CODES.has(code.replace(/_/g, ' '))) return true;
  }
  return false;
}

export function classifyCreatedApiTransition(
  apiPayload: any,
  currentWorkflowState: CreatedWorkflowState,
  apiHttpOk: boolean
): CreatedTransitionDecision {
  if (!apiHttpOk || !apiPayload || typeof apiPayload !== 'object') {
    return {
      action: 'noop',
      targetState: currentWorkflowState,
      reason: 'API_RESPONSE_NOT_OK',
      statusCode: ''
    };
  }
  if (apiPayload.success === false && !apiPayload.id && !apiPayload.reservationNumber && !apiPayload.reservationId) {
    return {
      action: 'noop',
      targetState: currentWorkflowState,
      reason: 'API_PAYLOAD_ERROR',
      statusCode: ''
    };
  }
  if (currentWorkflowState !== 'created' && currentWorkflowState !== 'claimed') {
    return {
      action: 'noop',
      targetState: currentWorkflowState,
      reason: 'NOT_IN_CREATED_QUEUE',
      statusCode: extractRawApiStatusCode(apiPayload)
    };
  }

  const code = extractRawApiStatusCode(apiPayload);
  if (isCreatedApiStatus(apiPayload)) {
    return {
      action: 'noop',
      targetState: currentWorkflowState,
      reason: 'STILL_CREATED',
      statusCode: code || 'created'
    };
  }
  if (isFailedBookingApiStatus(apiPayload)) {
    return {
      action: 'close',
      targetState: 'closed',
      reason: 'BOOKING_CANCELLED_REJECTED_OR_FAILED',
      statusCode: code || 'inactive'
    };
  }
  if (isConfirmedBookedApiStatus(apiPayload)) {
    return {
      action: 'transfer',
      targetState: 'transferred',
      reason: 'CONFIRMED_IN_RENTAL_GATE_API',
      statusCode: code || 'confirmed'
    };
  }
  return {
    action: 'noop',
    targetState: currentWorkflowState,
    reason: 'UNCONFIRMED_INTERMEDIATE_STATUS',
    statusCode: code
  };
}

export async function recordCreatedHistoryEvent(
  tx: DbClient,
  params: {
    reservationId: string;
    sourceReservationId?: string;
    reservationNumber?: string;
    eventType: string;
    fromState?: string;
    toState?: string;
    apiStatusCode?: string;
    actorId?: string;
    actorName?: string;
    notes?: string;
    meta?: Record<string, any>;
    createdAt?: string;
  }
): Promise<void> {
  await runWithSavepoint(
    tx,
    'created_history_evt',
    () =>
      tx.query(
        `INSERT INTO created_reservation_history (
           id, reservation_id, source_reservation_id, reservation_number,
           event_type, from_state, to_state, api_status_code,
           actor_id, actor_name, notes, meta, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::timestamptz)`,
        [
          generateId('CRH'),
          params.reservationId,
          str(params.sourceReservationId),
          str(params.reservationNumber),
          str(params.eventType),
          str(params.fromState),
          str(params.toState),
          str(params.apiStatusCode),
          str(params.actorId),
          str(params.actorName),
          str(params.notes),
          JSON.stringify(params.meta || {}),
          params.createdAt || new Date().toISOString()
        ]
      ),
    undefined
  );
}

export async function applyCreatedTransitionTx(
  tx: DbClient,
  params: {
    reservationId: string;
    decision: CreatedTransitionDecision;
    apiRaw?: any;
    actor?: { id: string; name: string };
    nowIso?: string;
  }
): Promise<{ transitioned: boolean; targetState: CreatedWorkflowState; claimedById: string }> {
  const { decision, apiRaw } = params;
  if (decision.action === 'noop') {
    return { transitioned: false, targetState: decision.targetState, claimedById: '' };
  }

  const nowIso = params.nowIso || new Date().toISOString();
  const actorId = str(params.actor?.id || 'SYSTEM_AUTO_SYNC');
  const actorName = str(params.actor?.name || 'المزامنة التلقائية');

  const rowRes = await tx.query<any>(
    `SELECT * FROM reservations WHERE id = $1::text AND deleted_at IS NULL FOR UPDATE`,
    [params.reservationId]
  );
  const existing = rowRes.rows?.[0];
  if (!existing) {
    return { transitioned: false, targetState: decision.targetState, claimedById: '' };
  }

  const currentWf = str(existing.created_workflow_state) as CreatedWorkflowState;
  if (currentWf !== 'created' && currentWf !== 'claimed') {
    return { transitioned: false, targetState: currentWf, claimedById: str(existing.created_claimed_by_id) };
  }

  const claimedById = str(existing.created_claimed_by_id);
  const claimedByName = str(existing.created_claimed_by_name);
  const sourceResId = str(existing.source_reservation_id || existing.reservation_number);
  const resNum = str(existing.reservation_number);
  const nextCode = decision.statusCode || str(existing.original_status_code);
  const translatedAr =
    typeof crmCore.translateOriginalStatus === 'function' ? crmCore.translateOriginalStatus(nextCode) : '';
  const nextOrigAr =
    translatedAr && translatedAr !== 'غير محدد'
      ? translatedAr
      : str(apiRaw?.originalStatusAr || apiRaw?.statusAr || existing.original_status_ar || nextCode);

  const prevHistory = typeof crmCore.normalizeStatusHistory === 'function'
    ? crmCore.normalizeStatusHistory(existing.status_history || [])
    : [];

  if (decision.action === 'transfer') {
    const ids = parseJsonArray<string>(existing.assigned_employee_ids);
    const names = parseJsonArray<string>(existing.assigned_employee_names);
    if (claimedById && !ids.includes(claimedById)) {
      ids.push(claimedById);
    }
    if (claimedByName && !names.includes(claimedByName)) {
      names.push(claimedByName);
    }
    if (claimedById) {
      const asnCheck = await runWithSavepoint(
        tx,
        'created_transfer_asn',
        () =>
          tx.query(
            `SELECT id FROM assignments WHERE reservation_id = $1::text AND employee_id = $2::text AND status = 'active' LIMIT 1`,
            [existing.id, claimedById]
          ),
        { rows: [] as any[], rowCount: 0 }
      );
      if (!asnCheck?.rows?.length) {
        await runWithSavepoint(
          tx,
          'created_transfer_asn_ins',
          () =>
            tx.query(
              `INSERT INTO assignments (
                 id, reservation_id, reservation_number, employee_id, employee_name,
                 assigned_by_id, assigned_by_name, role_type, status, assigned_at, updated_at
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,'followup','active',$8::timestamptz,$8::timestamptz)`,
              [
                generateId('ASN'),
                existing.id,
                resNum,
                claimedById,
                claimedByName || claimedById,
                actorId,
                actorName,
                nowIso
              ]
            ),
          undefined
        );
      }
    }

    const updateNote = claimedById
      ? `تم تأكيد الحجز من Rental Gate (${nextOrigAr}) وترحيله تلقائياً إلى متابعات ${claimedByName || claimedById}`
      : `تم تأكيد الحجز من Rental Gate (${nextOrigAr}) وإخراجه من قائمة تم الإنشاء`;

    const nextStatusHistory =
      typeof crmCore.appendStatusStageEntry === 'function'
        ? crmCore.appendStatusStageEntry(prevHistory, {
            source: 'created_auto_transfer',
            previousStatus: str(existing.internal_status || existing.original_status_ar || 'تم الإنشاء'),
            newStatus: nextOrigAr,
            sourceStatusCode: nextCode,
            changedAt: nowIso,
            changedById: actorId,
            changedByName: actorName,
            note: updateNote
          })
        : prevHistory;

    const updRes = await tx.query<{ row_version: number }>(
      `UPDATE reservations
       SET created_workflow_state = 'transferred',
           created_transferred_at = $2::timestamptz,
           created_source_status = $3::text,
           created_last_checked_at = $2::timestamptz,
           original_status_code = COALESCE(NULLIF($3::text, ''), original_status_code),
           original_status_ar = COALESCE(NULLIF($4::text, ''), original_status_ar),
           internal_status = COALESCE(NULLIF($4::text, ''), internal_status),
           assigned_employee_ids = $5::jsonb,
           assigned_employee_names = $6::jsonb,
           last_update_text = $7::text,
           last_updated_by_id = $8::text,
           last_updated_by_name = $9::text,
           last_updated_at = $11::text,
           status_history = $10::jsonb,
           is_source_cancelled = FALSE,
           is_source_rejected = FALSE,
           updated_at = $2::timestamptz,
           row_version = COALESCE(row_version, 1) + 1
       WHERE id = $1::text
         AND COALESCE(created_workflow_state, '') IN ('created', 'claimed')
       RETURNING row_version`,
      [
        existing.id,
        nowIso,
        nextCode,
        nextOrigAr,
        JSON.stringify(ids),
        JSON.stringify(names),
        updateNote,
        actorId,
        actorName,
        JSON.stringify(nextStatusHistory),
        nowIso
      ]
    );
    if (!updRes.rows?.length) {
      return { transitioned: false, targetState: currentWf, claimedById };
    }

    await recordCreatedHistoryEvent(tx, {
      reservationId: existing.id,
      sourceReservationId: sourceResId,
      reservationNumber: resNum,
      eventType: 'transferred_to_followups',
      fromState: currentWf,
      toState: 'transferred',
      apiStatusCode: nextCode,
      actorId,
      actorName,
      notes: updateNote,
      meta: {
        claimedById,
        claimedByName,
        claimedAt: existing.created_claimed_at ? new Date(existing.created_claimed_at).toISOString() : null,
        transferredAt: nowIso
      },
      createdAt: nowIso
    });

    await recordChangeEvent(tx, {
      entityType: 'Reservation',
      entityId: existing.id,
      operationType: 'update',
      changedFields: [
        'createdWorkflowState',
        'createdTransferredAt',
        'originalStatusCode',
        'internalStatus',
        'assignedEmployeeIds'
      ],
      payloadJson: {
        reservationId: existing.id,
        reservationNumber: resNum,
        createdWorkflowState: 'transferred',
        claimedById
      },
      rowVersion: num(updRes.rows[0]?.row_version, 1),
      employeeId: claimedById || actorId
    });

    return { transitioned: true, targetState: 'transferred', claimedById };
  }

  // decision.action === 'close' (cancelled / rejected / failed / expired / no_show)
  const isRej =
    (typeof crmCore.isRejectedToken === 'function' && crmCore.isRejectedToken(nextCode)) ||
    apiRaw?.isSourceRejected === true;
  const isCan =
    !isRej &&
    ((typeof crmCore.isCancelledToken === 'function' && crmCore.isCancelledToken(nextCode)) ||
      apiRaw?.isSourceCancelled === true);
  const closeNote = `تم إغلاق سجل تم الإنشاء بعد تأكيد API حالة غير مؤهلة للترحيل (${nextOrigAr || nextCode})`;
  const nextStatusHistory =
    typeof crmCore.appendStatusStageEntry === 'function'
      ? crmCore.appendStatusStageEntry(prevHistory, {
          source: 'created_auto_close',
          previousStatus: str(existing.internal_status || 'تم الإنشاء'),
          newStatus: nextOrigAr || nextCode,
          sourceStatusCode: nextCode,
          changedAt: nowIso,
          changedById: actorId,
          changedByName: actorName,
          note: closeNote
        })
      : prevHistory;

  const closeUpd = await tx.query<{ row_version: number }>(
    `UPDATE reservations
     SET created_workflow_state = 'closed',
         created_source_status = $2::text,
         created_last_checked_at = $3::timestamptz,
         original_status_code = COALESCE(NULLIF($2::text, ''), original_status_code),
         original_status_ar = COALESCE(NULLIF($4::text, ''), original_status_ar),
         internal_status = COALESCE(NULLIF($4::text, ''), internal_status),
         assigned_employee_ids = '[]'::jsonb,
         assigned_employee_names = '[]'::jsonb,
         is_source_rejected = CASE WHEN $5::boolean THEN TRUE ELSE is_source_rejected END,
         is_source_cancelled = CASE WHEN $6::boolean THEN TRUE ELSE is_source_cancelled END,
         rejected_at = CASE WHEN $5::boolean AND COALESCE(rejected_at, '') = '' THEN $11::text ELSE rejected_at END,
         cancelled_at = CASE WHEN $6::boolean AND COALESCE(cancelled_at, '') = '' THEN $11::text ELSE cancelled_at END,
         last_update_text = $7::text,
         last_updated_by_id = $8::text,
         last_updated_by_name = $9::text,
         last_updated_at = $11::text,
         status_history = $10::jsonb,
         updated_at = $3::timestamptz,
         row_version = COALESCE(row_version, 1) + 1
     WHERE id = $1::text
       AND COALESCE(created_workflow_state, '') IN ('created', 'claimed')
     RETURNING row_version`,
    [
      existing.id,
      nextCode,
      nowIso,
      nextOrigAr,
      Boolean(isRej),
      Boolean(isCan),
      closeNote,
      actorId,
      actorName,
      JSON.stringify(nextStatusHistory),
      nowIso
    ]
  );
  if (!closeUpd.rows?.length) {
    return { transitioned: false, targetState: currentWf, claimedById };
  }

  await runWithSavepoint(
    tx,
    'sp_created_close_assign',
    () =>
      tx.query(
        `UPDATE assignments
         SET status = 'inactive', updated_at = $2::timestamptz
         WHERE reservation_id = $1::text AND status = 'active'`,
        [existing.id, nowIso]
      ),
    undefined
  );

  await recordCreatedHistoryEvent(tx, {
    reservationId: existing.id,
    sourceReservationId: sourceResId,
    reservationNumber: resNum,
    eventType: 'closed_ineligible',
    fromState: currentWf,
    toState: 'closed',
    apiStatusCode: nextCode,
    actorId,
    actorName,
    notes: closeNote,
    meta: { claimedById, claimedByName, closedAt: nowIso },
    createdAt: nowIso
  });

  await recordChangeEvent(tx, {
    entityType: 'Reservation',
    entityId: existing.id,
    operationType: 'update',
    changedFields: ['createdWorkflowState', 'originalStatusCode', 'internalStatus', 'assignedEmployeeIds'],
    payloadJson: {
      reservationId: existing.id,
      reservationNumber: resNum,
      createdWorkflowState: 'closed'
    },
    rowVersion: num(closeUpd.rows[0]?.row_version, 1),
    employeeId: actorId
  });

  return { transitioned: true, targetState: 'closed', claimedById };
}

function extractPagedRowsAndMeta(json: any, pageIndex = 0, pageSize = 100) {
  if (!json || typeof json !== 'object') {
    return { rows: [] as any[], nextPageUrl: '', nextCursor: '', nextPageNum: null as number | null, isLast: true, totalElements: 0 };
  }
  if (Array.isArray(json)) {
    return { rows: json, nextPageUrl: '', nextCursor: '', nextPageNum: null, isLast: json.length < pageSize, totalElements: json.length };
  }
  const pickRows = (obj: any): any[] | null => {
    if (!obj || typeof obj !== 'object') return null;
    if (Array.isArray(obj)) return obj;
    for (const k of ['content', 'items', 'results', 'reservations', 'records', 'rows', 'list', 'data']) {
      if (Array.isArray(obj[k])) return obj[k];
    }
    return null;
  };
  let metaHolder: any = json;
  let rows = pickRows(json);
  if (!rows) {
    for (const c of [json.data, json.result, json.payload, json.response, json.body]) {
      if (c && typeof c === 'object') {
        const nr = pickRows(c);
        if (nr) {
          rows = nr;
          metaHolder = c;
          break;
        }
        if (c.data && typeof c.data === 'object') {
          const dr = pickRows(c.data);
          if (dr) {
            rows = dr;
            metaHolder = c.data;
            break;
          }
        }
      }
    }
  }
  const safeRows = Array.isArray(rows) ? rows : [];
  const nextPageUrl = str(
    metaHolder?.next_page_url ?? metaHolder?.nextPageUrl ?? metaHolder?.links?.next ??
    metaHolder?.pagination?.next_page_url ?? json?.next_page_url ?? json?.nextPageUrl ?? json?.links?.next ?? ''
  );
  const nextCursor = str(
    metaHolder?.nextCursor ?? metaHolder?.next_cursor ?? metaHolder?.nextToken ?? metaHolder?.next_token ??
    metaHolder?.pagination?.nextCursor ?? json?.nextCursor ?? json?.next_cursor ?? json?.nextToken ?? ''
  );
  const rawNextPage = metaHolder?.nextPage ?? metaHolder?.next_page ?? metaHolder?.pagination?.nextPage ?? json?.nextPage ?? json?.next_page;
  const nextPageNum = rawNextPage !== undefined && rawNextPage !== null && rawNextPage !== '' && !isNaN(Number(rawNextPage))
    ? Number(rawNextPage)
    : null;
  const rawTotal =
    metaHolder?.totalElements ?? metaHolder?.totalItems ?? metaHolder?.total_items ?? metaHolder?.total ??
    metaHolder?.total_count ?? json?.totalElements ?? json?.totalItems ?? json?.total_items ?? json?.total ?? safeRows.length;
  const totalElements = !isNaN(Number(rawTotal)) ? Number(rawTotal) : safeRows.length;
  const rawTotalPages =
    metaHolder?.totalPages ?? metaHolder?.total_pages ?? metaHolder?.last_page ?? json?.totalPages ?? json?.total_pages ?? json?.last_page;
  const totalPages = rawTotalPages !== undefined && rawTotalPages !== null && !isNaN(Number(rawTotalPages)) && Number(rawTotalPages) > 0
    ? Number(rawTotalPages)
    : null;
  const currentPageRaw =
    metaHolder?.current_page ?? metaHolder?.currentPage ?? metaHolder?.pageNumber ?? metaHolder?.page ?? metaHolder?.number ??
    json?.current_page ?? json?.currentPage ?? json?.page;
  const currentPageKnown = currentPageRaw !== undefined && currentPageRaw !== null && currentPageRaw !== '' && !isNaN(Number(currentPageRaw));
  const currentPage = currentPageKnown ? Number(currentPageRaw) : pageIndex;
  const explicitLast = metaHolder?.last !== undefined ? metaHolder.last : json?.last;
  const explicitHasMore = metaHolder?.hasMore ?? metaHolder?.has_more ?? json?.hasMore ?? json?.has_more;

  let isLast: boolean;
  if (safeRows.length === 0) isLast = true;
  else if (explicitLast === true || explicitHasMore === false) isLast = true;
  else if (nextPageUrl || nextCursor || (nextPageNum !== null && nextPageNum > currentPage)) isLast = false;
  else if (totalPages !== null) {
    isLast = currentPage >= 1 && (
      metaHolder?.current_page !== undefined ||
      metaHolder?.currentPage !== undefined ||
      metaHolder?.last_page !== undefined ||
      json?.current_page !== undefined ||
      json?.currentPage !== undefined
    )
      ? currentPage >= totalPages
      : pageIndex + 1 >= totalPages;
  } else if (explicitLast === false || explicitHasMore === true) isLast = false;
  else isLast = safeRows.length < pageSize;

  return { rows: safeRows, nextPageUrl, nextCursor, nextPageNum, currentPage, currentPageKnown, isLast, totalElements };
}

function normalizeCreatedIncomingFields(raw: any, existing: any | null, actor: { id: string; name: string }, nowIso: string) {
  const srcId = str(crmCore.extractSourceReservationId(raw) || raw?.id);
  const rawNum = str(crmCore.extractReservationNumber(raw) || srcId).replace(/^#+/, '').trim() || srcId;
  const merged = typeof crmCore.mergeSyncedReservation === 'function'
    ? crmCore.mergeSyncedReservation(existing ? {
        ...existing,
        assignedEmployeeIds: parseJsonArray<string>(existing.assigned_employee_ids),
        assignedEmployeeNames: parseJsonArray<string>(existing.assigned_employee_names)
      } : null, raw, [], actor)
    : { ...raw };

  const resNumber = str(merged.reservationNumber || rawNum || srcId);
  const resId = existing?.id || `RES_${resNumber.replace(/[^A-Za-z0-9_-]/g, '') || generateId('CR')}`;
  const statusCode = extractRawApiStatusCode(raw) || 'created';
  const statusAr = 'تم الإنشاء';
  const srcCreatedAt = str(merged.sourceCreatedAt || raw?.createdAt || raw?.created_at || existing?.source_created_at);
  const srcUpdatedMs = extractSourceUpdatedTimestampMs(raw);
  const srcUpdatedIso = srcUpdatedMs !== null ? new Date(srcUpdatedMs).toISOString() : null;

  return {
    id: resId,
    sourceReservationId: srcId || resNumber,
    reservationNumber: resNumber,
    referenceNumber: str(merged.referenceNumber || raw?.referenceNumber || raw?.reference_number || existing?.reference_number),
    sourceCreatedAt: srcCreatedAt,
    sourceUpdatedAt: srcUpdatedIso,
    customerName: str(merged.customerName || raw?.clientName || raw?.customerName || raw?.client?.name || raw?.customer?.name || 'عميل'),
    customerPhone: str(merged.customerPhone || raw?.clientMobile || raw?.customerPhone || raw?.client?.mobile || raw?.customer?.phone),
    customerEmail: str(merged.customerEmail || raw?.clientEmail || raw?.customerEmail || raw?.client?.email),
    customerIdNumber: (typeof crmCore.extractCustomerNationalId === 'function'
      ? crmCore.extractCustomerNationalId(raw, existing)
      : '') || str(merged.customerIdNumber),
    companyName: str(merged.companyName || raw?.companyArName || raw?.companyName || raw?.company?.arabicName || raw?.company?.name),
    branchName: str(merged.branchName || raw?.branchName || raw?.branch?.arabicName || raw?.branch?.name),
    deliverBranchName: str(merged.deliverBranchName || merged.branchName),
    carName: str(merged.carName || raw?.carNameAr || raw?.carNameEn || raw?.carName || raw?.car?.name),
    plateNumber: str(merged.plateNumber || raw?.plateNumber),
    carCategory: str(merged.carCategory || raw?.carCategory),
    startDate: str(merged.startDate || (typeof crmCore.formatDisplayDate === 'function' ? crmCore.formatDisplayDate(raw?.startDate || raw?.pickupDate) : '')),
    startTime: str(merged.startTime || (typeof crmCore.extractTimeOnly === 'function' ? crmCore.extractTimeOnly(raw?.startDate || raw?.pickupDate) : '')),
    endDate: str(merged.endDate || (typeof crmCore.formatDisplayDate === 'function' ? crmCore.formatDisplayDate(raw?.endDate || raw?.returnDate) : '')),
    endTime: str(merged.endTime || (typeof crmCore.extractTimeOnly === 'function' ? crmCore.extractTimeOnly(raw?.endDate || raw?.returnDate) : '')),
    daysCount: num(merged.daysCount, 0),
    totalAmount: num(merged.totalAmount ?? raw?.total ?? raw?.totalAmount, 0),
    paidAmount: num(merged.paidAmount ?? raw?.paid ?? raw?.paidAmount, 0),
    paymentMethod: str(merged.paymentMethod || raw?.paymentMethod),
    paymentStatus: str(merged.paymentStatus || raw?.paymentStatus),
    originalStatusCode: statusCode,
    originalStatusAr: statusAr,
    internalStatus: existing?.internal_status ? str(existing.internal_status) : 'تم الإنشاء',
    lastUpdateText: existing?.last_update_text
      ? str(existing.last_update_text)
      : 'تم استلام حجز جديد بحالة تم الإنشاء (CREATED)',
    createdAt: existing?.created_at ? (existing.created_at instanceof Date ? existing.created_at.toISOString() : str(existing.created_at)) : (srcCreatedAt || nowIso),
    rawJson: JSON.stringify(raw).slice(0, 24000)
  };
}

export async function ingestCreatedChunkTx(
  executor: DbExecutor,
  rawRows: any[],
  actor: { id: string; name: string },
  seenSourceIds: Set<string>,
  nowIso: string,
  opts: { autoSyncMode?: AutoSyncMode } = {}
): Promise<{ inserted: number; updated: number; skippedNonCreated: number; skippedNew: number; syncedIds: string[] }> {
  const autoSyncMode = normalizeAutoSyncMode(opts.autoSyncMode);
  if (!Array.isArray(rawRows) || rawRows.length === 0) {
    return { inserted: 0, updated: 0, skippedNonCreated: 0, skippedNew: 0, syncedIds: [] };
  }

  let inserted = 0;
  let updated = 0;
  let skippedNonCreated = 0;
  let skippedNew = 0;
  const syncedIds: string[] = [];

  await withTransientTransactionRetry(executor, async (tx) => {
    const validRows: any[] = [];
    const lookupSrcs: string[] = [];
    const lookupNums: string[] = [];

    for (const raw of rawRows) {
      if (!isCreatedApiStatus(raw)) {
        skippedNonCreated++;
        continue;
      }
      const srcId = str(crmCore.extractSourceReservationId(raw) || raw?.id).replace(/^#+/, '').trim();
      const resNum = str(crmCore.extractReservationNumber(raw) || srcId).replace(/^#+/, '').trim();
      const dedupeKey = srcId || resNum;
      if (!dedupeKey) continue;
      if (seenSourceIds.has(dedupeKey)) {
        continue;
      }
      seenSourceIds.add(dedupeKey);
      validRows.push(raw);
      if (srcId) lookupSrcs.push(srcId);
      if (resNum) lookupNums.push(resNum);
    }

    if (validRows.length === 0) return;

    const existingRes = await tx.query<any>(
      `SELECT * FROM reservations
       WHERE source_reservation_id = ANY($1::text[])
          OR reservation_number = ANY($2::text[])`,
      [Array.from(new Set(lookupSrcs)), Array.from(new Set(lookupNums))]
    );

    const bySrc = new Map<string, any>();
    const byNum = new Map<string, any>();
    for (const row of existingRes.rows || []) {
      const s = str(row.source_reservation_id).replace(/^#+/, '').trim();
      const n = str(row.reservation_number).replace(/^#+/, '').trim();
      if (s) bySrc.set(s, row);
      if (n) byNum.set(n, row);
    }

    const customerCandidates: any[] = [];

    for (const raw of validRows) {
      const rawSrcId = str(crmCore.extractSourceReservationId(raw) || raw?.id).replace(/^#+/, '').trim();
      const rawResNum = str(crmCore.extractReservationNumber(raw) || rawSrcId).replace(/^#+/, '').trim();
      const existing = bySrc.get(rawSrcId) || byNum.get(rawResNum) || null;
      const norm = normalizeCreatedIncomingFields(raw, existing, actor, nowIso);
      const nextWfState: CreatedWorkflowState =
        existing && str(existing.created_workflow_state) === 'claimed' ? 'claimed' : 'created';

      if (existing) {
        // Never resurrect an already-transferred or closed booking back into 'created'
        // unless current created_workflow_state is empty or 'created'/'claimed'
        const existingWf = str(existing.created_workflow_state);
        const targetWf = existingWf === 'transferred' || existingWf === 'closed' ? existingWf : nextWfState;
        await tx.query(
          `UPDATE reservations
           SET source_reservation_id = COALESCE(NULLIF($2::text, ''), source_reservation_id),
               reference_number = COALESCE(NULLIF($20::text, ''), reference_number),
               customer_name = COALESCE(NULLIF($3::text, ''), customer_name),
               customer_phone = COALESCE(NULLIF($4::text, ''), customer_phone),
               customer_email = COALESCE(NULLIF($5::text, ''), customer_email),
               company_name = COALESCE(NULLIF($6::text, ''), company_name),
               branch_name = COALESCE(NULLIF($7::text, ''), branch_name),
               deliver_branch_name = COALESCE(NULLIF($21::text, ''), deliver_branch_name),
               car_name = COALESCE(NULLIF($8::text, ''), car_name),
               plate_number = COALESCE(NULLIF($9::text, ''), plate_number),
               car_category = COALESCE(NULLIF($22::text, ''), car_category),
               start_date = COALESCE(NULLIF($10::text, ''), start_date),
               start_time = COALESCE(NULLIF($11::text, ''), start_time),
               end_date = COALESCE(NULLIF($12::text, ''), end_date),
               end_time = COALESCE(NULLIF($13::text, ''), end_time),
               days_count = CASE WHEN $23::numeric > 0 THEN $23::numeric ELSE days_count END,
               total_days_count = CASE WHEN $23::numeric > 0 THEN $23::numeric ELSE total_days_count END,
               total_amount = CASE WHEN $14::numeric > 0 THEN $14::numeric ELSE total_amount END,
               paid_amount = CASE WHEN $24::numeric > 0 THEN $24::numeric ELSE paid_amount END,
               payment_method = COALESCE(NULLIF($25::text, ''), payment_method),
               payment_status = COALESCE(NULLIF($26::text, ''), payment_status),
               source_created_at = COALESCE(NULLIF($27::text, ''), source_created_at),
               source_updated_at = COALESCE($28::timestamptz, source_updated_at),
               original_status_code = $15::text,
               original_status_ar = $16::text,
               created_workflow_state = $17::text,
               created_source_status = $15::text,
               created_last_checked_at = $18::timestamptz,
               last_sync_at = $18::timestamptz,
               raw_json = $19::text,
               updated_at = $18::timestamptz,
               row_version = COALESCE(row_version, 1) + 1
           WHERE id = $1::text`,
          [
            existing.id,
            norm.sourceReservationId,
            norm.customerName,
            norm.customerPhone,
            norm.customerEmail,
            norm.companyName,
            norm.branchName,
            norm.carName,
            norm.plateNumber,
            norm.startDate,
            norm.startTime,
            norm.endDate,
            norm.endTime,
            norm.totalAmount,
            norm.originalStatusCode,
            norm.originalStatusAr,
            targetWf,
            nowIso,
            norm.rawJson,
            norm.referenceNumber,
            norm.deliverBranchName,
            norm.carCategory,
            norm.daysCount,
            norm.paidAmount,
            norm.paymentMethod,
            norm.paymentStatus,
            norm.sourceCreatedAt,
            norm.sourceUpdatedAt
          ]
        );
        updated++;
        syncedIds.push(existing.id);
        customerCandidates.push(norm);
        if (existingWf === '') {
          await recordCreatedHistoryEvent(tx, {
            reservationId: existing.id,
            sourceReservationId: norm.sourceReservationId,
            reservationNumber: norm.reservationNumber,
            eventType: 'pulled_created',
            fromState: '',
            toState: targetWf,
            apiStatusCode: norm.originalStatusCode,
            actorId: actor.id,
            actorName: actor.name,
            notes: 'تم رصد الحجز من مسار CREATED وربطه بقائمة تم الإنشاء',
            createdAt: nowIso
          });
        }
      } else if (autoSyncMode === AUTO_SYNC_MODES.UPDATE_EXISTING_ONLY) {
        skippedNew++;
      } else {
        await tx.query(
          `INSERT INTO reservations (
             id, source_reservation_id, reservation_number, reference_number, source_created_at,
             customer_name, customer_phone, customer_email, customer_id_number,
             company_name, branch_name, deliver_branch_name, car_name, plate_number, car_category,
             start_date, start_time, original_end_date, original_end_time, end_date, end_time,
             days_count, total_days_count, original_status_code, original_status_ar,
             payment_method, payment_status, total_amount, paid_amount,
             internal_status, priority, assigned_employee_ids, assigned_employee_names,
             last_update_text, last_updated_by_id, last_updated_by_name, last_updated_at,
             status_history, raw_json, source_updated_at,
             created_workflow_state, created_source_status, created_last_checked_at,
             created_at, updated_at, last_sync_at, row_version
           ) VALUES (
             $1,$2,$3,$4,$5,
             $6,$7,$8,$9,
             $10,$11,$12,$13,$14,$15,
             $16,$17,$18,$19,$18,$19,
             $20,$20,$21,$22,
             $23,$24,$25,$26,
             $27,'عادي','[]'::jsonb,'[]'::jsonb,
             $28,$29,$30,$36::text,
             $32::jsonb,$33,$34::timestamptz,
             'created',$21,$31::timestamptz,
             $35::timestamptz,$31::timestamptz,$31::timestamptz,1
           )
           ON CONFLICT (reservation_number) DO UPDATE SET
             source_reservation_id = COALESCE(NULLIF(EXCLUDED.source_reservation_id, ''), reservations.source_reservation_id),
             customer_name = COALESCE(NULLIF(EXCLUDED.customer_name, ''), reservations.customer_name),
             customer_phone = COALESCE(NULLIF(EXCLUDED.customer_phone, ''), reservations.customer_phone),
             company_name = COALESCE(NULLIF(EXCLUDED.company_name, ''), reservations.company_name),
             branch_name = COALESCE(NULLIF(EXCLUDED.branch_name, ''), reservations.branch_name),
             start_date = COALESCE(NULLIF(EXCLUDED.start_date, ''), reservations.start_date),
             end_date = COALESCE(NULLIF(EXCLUDED.end_date, ''), reservations.end_date),
             original_status_code = EXCLUDED.original_status_code,
             original_status_ar = EXCLUDED.original_status_ar,
             created_workflow_state = CASE
               WHEN COALESCE(reservations.created_workflow_state, '') IN ('claimed', 'transferred', 'closed')
               THEN reservations.created_workflow_state
               ELSE 'created'
             END,
             created_source_status = EXCLUDED.original_status_code,
             created_last_checked_at = EXCLUDED.created_last_checked_at,
             updated_at = EXCLUDED.updated_at,
             last_sync_at = EXCLUDED.last_sync_at,
             row_version = COALESCE(reservations.row_version, 1) + 1`,
          [
            norm.id,
            norm.sourceReservationId,
            norm.reservationNumber,
            norm.referenceNumber,
            norm.sourceCreatedAt,
            norm.customerName,
            norm.customerPhone,
            norm.customerEmail,
            norm.customerIdNumber,
            norm.companyName,
            norm.branchName,
            norm.deliverBranchName,
            norm.carName,
            norm.plateNumber,
            norm.carCategory,
            norm.startDate,
            norm.startTime,
            norm.endDate,
            norm.endTime,
            norm.daysCount,
            norm.originalStatusCode,
            norm.originalStatusAr,
            norm.paymentMethod,
            norm.paymentStatus,
            norm.totalAmount,
            norm.paidAmount,
            norm.internalStatus,
            norm.lastUpdateText,
            actor.id,
            actor.name,
            nowIso,
            JSON.stringify(
              typeof crmCore.appendStatusStageEntry === 'function'
                ? crmCore.appendStatusStageEntry([], {
                    source: 'created_api_pull',
                    previousStatus: '',
                    newStatus: 'تم الإنشاء',
                    sourceStatusCode: norm.originalStatusCode,
                    changedAt: nowIso,
                    changedById: actor.id,
                    changedByName: actor.name,
                    note: norm.lastUpdateText
                  })
                : []
            ),
            norm.rawJson,
            norm.sourceUpdatedAt,
            norm.createdAt,
            nowIso
          ]
        );
        inserted++;
        syncedIds.push(norm.id);
        customerCandidates.push(norm);

        await recordCreatedHistoryEvent(tx, {
          reservationId: norm.id,
          sourceReservationId: norm.sourceReservationId,
          reservationNumber: norm.reservationNumber,
          eventType: 'pulled_created',
          fromState: '',
          toState: 'created',
          apiStatusCode: norm.originalStatusCode,
          actorId: actor.id,
          actorName: actor.name,
          notes: 'تم سحب الحجز من API بحالة CREATED وإضافته لقسم تم الإنشاء',
          createdAt: nowIso
        });
      }
    }

    if (customerCandidates.length > 0) {
      await runWithSavepoint(
        tx,
        'created_cust_backfill',
        () =>
          upsertCustomersFromReservationsTx(tx, customerCandidates, {
            source: 'rental_gate_created',
            overwriteProfileFields: false
          }),
        undefined
      );
    }

    if (syncedIds.length > 0) {
      await recordChangeEvent(tx, {
        entityType: 'Reservation',
        entityId: syncedIds[0],
        operationType: 'sync',
        changedFields: ['createdWorkflowState', 'originalStatusCode'],
        payloadJson: { count: syncedIds.length, createdSync: true },
        rowVersion: 1,
        employeeId: actor.id
      });
    }
  });

  return { inserted, updated, skippedNonCreated, skippedNew, syncedIds };
}

export async function reconcilePendingCreatedWithApi(
  executor: DbExecutor,
  opts: {
    baseApi: string;
    authHeaders: Record<string, string>;
    fetchFn: typeof fetch;
    seenCreatedSourceIds: Set<string>;
    actor: { id: string; name: string };
    retryBaseDelayMs?: number;
    maxRetries?: number;
    signal?: AbortSignal;
  }
): Promise<{
  checkedCount: number;
  transferredCount: number;
  closedCount: number;
  failedChecks: number;
}> {
  const safeExec = ensureDbExecutor(executor);
  const pendingRes = await safeExec.query<any>(
    `SELECT * FROM reservations
     WHERE deleted_at IS NULL
       AND COALESCE(created_workflow_state, '') IN ('created', 'claimed')
     ORDER BY created_at ASC`
  ).catch(() => ({ rows: [] as any[] }));

  const pendingRows = (pendingRes.rows || []).filter((r: any) => {
    const wf = str(r.created_workflow_state);
    if (wf !== 'created' && wf !== 'claimed') return false;
    const srcId = str(r.source_reservation_id || r.reservation_number).replace(/^#+/, '').trim();
    const resNum = str(r.reservation_number).replace(/^#+/, '').trim();
    if (srcId && opts.seenCreatedSourceIds.has(srcId)) return false;
    if (resNum && opts.seenCreatedSourceIds.has(resNum)) return false;
    return true;
  });

  if (pendingRows.length === 0) {
    return { checkedCount: 0, transferredCount: 0, closedCount: 0, failedChecks: 0 };
  }

  let checkedCount = 0;
  let transferredCount = 0;
  let closedCount = 0;
  let failedChecks = 0;

  for (const row of pendingRows) {
    const lookupId = str(row.source_reservation_id || row.reservation_number).replace(/^#+/, '').trim();
    if (!lookupId) continue;

    checkedCount++;
    const detailUrl = buildRentalGateEndpointUrl(opts.baseApi, `reservations/${encodeURIComponent(lookupId)}`);
    let resp: Response;
    try {
      resp = await rgFetchWithRetry(detailUrl, {
        fetchFn: opts.fetchFn,
        headers: opts.authHeaders,
        maxRetries: Math.max(1, Math.min(3, num(opts.maxRetries, 2))),
        retryBaseDelayMs: Math.max(0, num(opts.retryBaseDelayMs, 50)),
        timeoutMs: 15000,
        signal: opts.signal
      });
    } catch (err: any) {
      if (err?.httpStatus === 401 || err?.httpStatus === 403 || err?.isAuthError) {
        throw err;
      }
      failedChecks++;
      continue;
    }

    if (resp.status === 401 || resp.status === 403) {
      const errBody = await resp.text().catch(() => '');
      throw buildRgHttpError(resp.status, errBody.slice(0, 160), `reservations/${lookupId}`);
    }

    if (!resp.ok) {
      failedChecks++;
      continue;
    }

    let detailJson: any = null;
    try {
      detailJson = await parseRgJsonResponseSafe(resp, `reservations/${lookupId}`);
    } catch {
      failedChecks++;
      continue;
    }

    const inner =
      (detailJson?.data?.reservation && typeof detailJson.data.reservation === 'object' ? detailJson.data.reservation : null) ||
      (detailJson?.reservation && typeof detailJson.reservation === 'object' ? detailJson.reservation : null) ||
      (detailJson?.data && typeof detailJson.data === 'object' && !Array.isArray(detailJson.data) ? detailJson.data : null) ||
      (detailJson?.result && typeof detailJson.result === 'object' && !Array.isArray(detailJson.result) ? detailJson.result : null) ||
      detailJson;

    const currentWf = str(row.created_workflow_state) as CreatedWorkflowState;
    const decision = classifyCreatedApiTransition(inner, currentWf, true);
    const nowIso = new Date().toISOString();

    if (decision.action === 'noop') {
      await safeExec.query(
        `UPDATE reservations SET created_last_checked_at = $2::timestamptz WHERE id = $1::text`,
        [row.id, nowIso]
      ).catch(() => undefined);
      continue;
    }

    await withTransientTransactionRetry(safeExec, async (tx) => {
      const out = await applyCreatedTransitionTx(tx, {
        reservationId: row.id,
        decision,
        apiRaw: inner,
        actor: opts.actor,
        nowIso
      });
      if (out.transitioned) {
        if (out.targetState === 'transferred') transferredCount++;
        else if (out.targetState === 'closed') closedCount++;
      }
    });
  }

  return { checkedCount, transferredCount, closedCount, failedChecks };
}

export interface PullCreatedReservationsResult {
  fetchedCount: number;
  insertedCount: number;
  updatedCount: number;
  skippedNonCreated: number;
  skippedNewCount?: number;
  autoSyncMode?: AutoSyncMode;
  pagesFetched: number;
  reconcileCheckedCount: number;
  transferredCount: number;
  closedCount: number;
  failedChecks: number;
  endpointSupported: boolean;
  complete: boolean;
}

export async function pullCreatedReservationsAndReconcile(
  executor: DbExecutor,
  actor: { id: string; name: string },
  opts: {
    fetchFn?: typeof fetch;
    pageSize?: number;
    maxPages?: number;
    retryBaseDelayMs?: number;
    maxRetries?: number;
    strictCreatedSync?: boolean;
    autoSyncMode?: AutoSyncMode | string;
    signal?: AbortSignal;
    baseApi?: string;
    authHeaders?: Record<string, string>;
  } = {}
): Promise<PullCreatedReservationsResult> {
  const autoSyncMode = normalizeAutoSyncMode(opts.autoSyncMode);
  const safeExec = ensureDbExecutor(executor);
  const fetchFn = opts.fetchFn || fetch;
  let baseApi = str(opts.baseApi);
  let authHeaders = opts.authHeaders;

  if (!baseApi || !authHeaders) {
    const serverCfg = await resolveServerConfig(safeExec);
    const tokenCheck = validateRgToken(serverCfg.rgToken);
    if (!tokenCheck.valid) {
      throw new Error(tokenCheck.message || 'NO_RG_TOKEN');
    }
    const expInfo = inspectJwtExpiryInfo(tokenCheck.token);
    if (expInfo.expired) {
      const expErr: any = new Error(
        `RG_API_UNAUTHORIZED_401: توكن Rental Gate منتهي الصلاحية (${expInfo.expiresAt || 'JWT expired'}) — يرجى تحديث RG_TOKEN من الإعدادات.`
      );
      expErr.httpStatus = 401;
      expErr.isAuthError = true;
      expErr.permanent = true;
      throw expErr;
    }
    authHeaders = buildRgAuthHeaders(tokenCheck.token);
    baseApi = normalizeRgApiBaseUrl(serverCfg.rgApiBaseUrl);
  }

  const pageSize = Math.min(200, Math.max(10, Math.floor(num(opts.pageSize, 100))));
  const maxPages = Math.min(5000, Math.max(1, Math.floor(num(opts.maxPages, 1000))));
  const seenCreatedSourceIds = new Set<string>();
  const visitedUrls = new Set<string>();

  let explicitNextUrl = '';
  let nextCursorUrl = '';
  let explicitNextPage: number | null = null;
  let pagesFetched = 0;
  let fetchedCount = 0;
  let insertedCount = 0;
  let updatedCount = 0;
  let skippedNonCreated = 0;
  let skippedNewCount = 0;
  let complete = true;
  let endpointSupported = true;
  const nowIso = new Date().toISOString();

  for (let step = 0; step < maxPages; step++) {
    const requestedPage: number = explicitNextPage !== null ? explicitNextPage : step;
    const targetUrl =
      explicitNextUrl ||
      nextCursorUrl ||
      buildRentalGateEndpointUrl(baseApi, 'reservations', {
        status: 'CREATED',
        page: requestedPage,
        size: pageSize
      });

    if (visitedUrls.has(targetUrl)) {
      break;
    }
    visitedUrls.add(targetUrl);
    explicitNextUrl = '';
    nextCursorUrl = '';
    explicitNextPage = null;

    const resp = await rgFetchWithRetry(targetUrl, {
      fetchFn,
      headers: authHeaders,
      maxRetries: Math.max(1, Math.min(4, num(opts.maxRetries, 3))),
      retryBaseDelayMs: Math.max(0, num(opts.retryBaseDelayMs, 100)),
      timeoutMs: 25000,
      signal: opts.signal
    });

    if (resp.status === 401 || resp.status === 403) {
      const errBody = await resp.text().catch(() => '');
      throw buildRgHttpError(resp.status, errBody.slice(0, 160), 'reservations?status=CREATED');
    }

    if (resp.status === 404 && !opts.strictCreatedSync) {
      endpointSupported = false;
      complete = false;
      break;
    }

    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      if (opts.strictCreatedSync) {
        throw buildRgHttpError(resp.status, errBody.slice(0, 200), 'reservations?status=CREATED');
      }
      complete = false;
      await logBackendError(
        safeExec,
        'createdWorkflow',
        'pullCreatedReservations',
        new Error(`HTTP_${resp.status} while fetching reservations?status=CREATED`)
      ).catch(() => undefined);
      break;
    }

    const json = await parseRgJsonResponseSafe(resp, 'reservations?status=CREATED');
    pagesFetched++;

    const parsed = extractPagedRowsAndMeta(json, step, pageSize);
    fetchedCount += parsed.rows.length;

    // Stream-commit each page directly to PostgreSQL without accumulating all pages in memory
    if (parsed.rows.length > 0) {
      const chunkRes = await ingestCreatedChunkTx(safeExec, parsed.rows, actor, seenCreatedSourceIds, nowIso, { autoSyncMode });
      insertedCount += chunkRes.inserted;
      updatedCount += chunkRes.updated;
      skippedNonCreated += chunkRes.skippedNonCreated;
      skippedNewCount += chunkRes.skippedNew;
    }

    // Release page payload reference promptly
    parsed.rows.length = 0;

    if (parsed.nextPageUrl) {
      try {
        const safeNext = new URL(parsed.nextPageUrl, baseApi + '/').toString();
        if (!visitedUrls.has(safeNext)) explicitNextUrl = safeNext;
      } catch {
        // ignore invalid next URL
      }
    } else if (parsed.nextCursor) {
      const curUrl = buildRentalGateEndpointUrl(baseApi, 'reservations', {
        status: 'CREATED',
        cursor: parsed.nextCursor,
        size: pageSize
      });
      if (!visitedUrls.has(curUrl)) nextCursorUrl = curUrl;
    } else if (parsed.nextPageNum !== null) {
      const npUrl = buildRentalGateEndpointUrl(baseApi, 'reservations', {
        status: 'CREATED',
        page: parsed.nextPageNum,
        size: pageSize
      });
      if (!visitedUrls.has(npUrl)) explicitNextUrl = npUrl;
    } else if (!parsed.isLast) {
      explicitNextPage =
        step === 0 && parsed.currentPageKnown && parsed.currentPage >= 1
          ? parsed.currentPage + 1
          : requestedPage + 1;
    }

    if (parsed.isLast && !explicitNextUrl && !nextCursorUrl && explicitNextPage === null) {
      break;
    }
  }

  let reconcileCheckedCount = 0;
  let transferredCount = 0;
  let closedCount = 0;
  let failedChecks = 0;

  if (endpointSupported && complete) {
    const recRes = await reconcilePendingCreatedWithApi(safeExec, {
      baseApi,
      authHeaders,
      fetchFn,
      seenCreatedSourceIds,
      actor,
      retryBaseDelayMs: opts.retryBaseDelayMs,
      maxRetries: opts.maxRetries,
      signal: opts.signal
    });
    reconcileCheckedCount = recRes.checkedCount;
    transferredCount = recRes.transferredCount;
    closedCount = recRes.closedCount;
    failedChecks = recRes.failedChecks;
  }

  return {
    fetchedCount,
    insertedCount,
    updatedCount,
    skippedNonCreated,
    skippedNewCount,
    autoSyncMode,
    pagesFetched,
    reconcileCheckedCount,
    transferredCount,
    closedCount,
    failedChecks,
    endpointSupported,
    complete
  };
}
