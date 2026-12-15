import crypto from 'node:crypto';
import { crmCore, generateId, parseJsonArray } from './auth.js';
import {
  AUTO_SYNC_MODES,
  DEFAULT_SYNC_BATCH_SIZE,
  DEFAULT_SYNC_OVERLAP_MINUTES,
  DEFAULT_SYNC_RECONCILE_INTERVAL_MINUTES,
  computeNextScheduledRunAt,
  computeReconciliationDiff,
  deriveWorkerStatus,
  extractSourceUpdatedTimestampMs,
  filterIncrementalRows,
  normalizeAutoSyncConfig,
  normalizeAutoSyncMode,
  resolveSyncExecutionPlan,
  toCanonicalSyncLifecycleState,
  type AutoSyncMode,
  type ReconciliationSummaryResult,
  type SyncCanonicalLifecycleState,
  type SyncExecutionMode
} from './autoSyncLogic.js';
import { invalidateAndBumpVersion } from './cache.js';
import {
  ensureDbExecutor,
  recalculateReservationExtensionCounts,
  runBoundedPromises,
  runWithSavepoint,
  withTransientTransactionRetry,
  type DbClient,
  type DbExecutor
} from './db.js';
import { logBackendError, redactSensitiveText } from './logger.js';
import { broadcastCrmEvent, publishPgNotify } from './realtime.js';
import {
  buildRgAuthHeaders,
  buildRgHttpError,
  normalizeRgToken,
  parseRgJsonResponseSafe,
  resolveSafeRgEndpointUrl,
  rgFetchWithRetry,
  validateRgToken
} from './rgApiClient.js';
import { isAllowedGasRedirectHost, normalizeAndValidateGasTarget } from './gasProxy.js';
import {
  buildRentalGateEndpointUrl,
  getGasAuthFlowDiagnostics,
  inspectJwtExpiryInfo,
  normalizeRgApiBaseUrl,
  resolveServerConfig,
  type GasAuthFlowDiagnostics
} from './serverConfig.js';
import { upsertCustomersFromReservationsTx } from './customerHelpers.js';
import {
  applyCreatedTransitionTx,
  classifyCreatedApiTransition,
  pullCreatedReservationsAndReconcile,
  type CreatedWorkflowState,
  type PullCreatedReservationsResult
} from './createdWorkflow.js';

export { buildRgHttpError };

export function extractSyncReservationNumber(raw: any): string {
  const srcId = raw && typeof raw === 'object' ? String(crmCore.extractSourceReservationId(raw) || '').trim() : '';
  const extracted = raw && typeof raw === 'object' ? String(crmCore.extractReservationNumber(raw) || '').trim() : '';
  if (!raw || typeof raw !== 'object') return extracted || srcId;
  const hasExplicitBookingCode = Boolean(
    raw.reservationNumber || raw.reservation_number || raw.reservationNo || raw.reservation_no ||
    raw.reservationCode || raw.reservation_code || raw.bookingNumber || raw.booking_number ||
    raw.bookingCode || raw.booking_code || raw.contractNumber || raw.contract_number ||
    raw.orderNumber || raw.order_number || raw.code || raw.serialNumber || raw.serial_number || raw.number
  );
  const explicitRefNum = String(raw.referenceNumber || raw.reference_number || raw.refNumber || raw.ref_number || '').trim();
  // Active Rental Gate bookings enriched via RCC endpoint carry referenceNumber='RG-...' while reservationNumber is absent;
  // keep numeric sourceReservationId (e.g. '474') as reservationNumber and 'RG-...' in referenceNumber.
  if (!hasExplicitBookingCode && srcId && explicitRefNum && extracted === explicitRefNum && /^RG-/i.test(explicitRefNum)) {
    return srcId;
  }
  return extracted || srcId;
}

export interface SyncActor {
  id: string;
  name: string;
  role?: string;
}

export interface SyncFailedRecord {
  identifier: string;
  sourceReservationId?: string;
  reservationNumber?: string;
  entityType: 'reservation' | 'extension' | 'backfill';
  stage: 'normalize' | 'upsert' | 'backfill' | 'verify';
  reason: string;
}

export interface SyncSourceBreakdown {
  uniqueSourceTotal: number;
  activeOrOtherCount: number;
  cancelledListCount: number;
  rejectedListCount: number;
  effectiveCancelledCount?: number;
  effectiveRejectedCount?: number;
  sourceEligibleCount?: number;
  grossAcrossThreeLists: number;
  dualCancelledRejectedCount: number;
  reassignedActiveCount: number;
  overlapCount: number;
  excludedFilteredCount: number;
  rangeFilteredCount: number;
  extensionsTotalCount: number;
}

export interface SyncReconciliationReport {
  totalInSource: number;
  fetchedCount: number;
  uniqueSourceCount: number;
  savedOrUpdatedCount: number;
  importedCount: number;
  updatedCount: number;
  dbTotalReservations: number;
  sourceEligibleCount: number;
  dbEligibleCount: number;
  eligibleCountGap: number;
  missingEligibleIds: string[];
  extraEligibleDbIds: string[];
  duplicateHandledCount: number;
  excludedFilteredCount: number;
  excludedSourceIds: string[];
  rangeFilteredCount: number;
  failedCount: number;
  failedRecords: SyncFailedRecord[];
  missingLocalCount: number;
  missingSourceIds: string[];
  incompleteEndpoints: string[];
  backfillFailedIds: string[];
  unfetchedSourceGap: number;
  syncComplete: boolean;
  verifiedAt: string;
  unchangedCount?: number;
  skippedNewCount?: number;
}

export interface SyncBatchPayload {
  source?: string;
  actor?: Partial<SyncActor>;
  triggeredById?: string;
  triggeredByName?: string;
  cursor?: string;
  pagesFetched?: number;
  reservations?: any[];
  extensions?: any[];
  deletedReservationNumbers?: string[];
  appliedRange?: Record<string, any>;
  isFullSnapshot?: boolean;
  isRetryPass?: boolean;
  cancelledAuthoritativeSynced?: boolean;
  rejectedAuthoritativeSynced?: boolean;
  cancelledSourceIds?: string[];
  rejectedSourceIds?: string[];
  expectedSourceIds?: string[];
  expectedEligibleSourceIds?: string[];
  sourceEligibleCount?: number;
  excludedSourceIds?: string[];
  totalInSource?: number;
  incompleteEndpoints?: string[];
  backfillFailedIds?: string[];
  sourceBreakdown?: SyncSourceBreakdown;
  excludedFilteredCount?: number;
  rangeFilteredCount?: number;
  dedupeCollapsedCount?: number;
  resNonProbeDuplicatesSkipped?: number;
  duplicateSourceRowsSkipped?: number;
  isIncrementalChunk?: boolean;
  syncMode?: SyncExecutionMode | string;
  autoSyncMode?: AutoSyncMode | string;
  skipUnchangedExisting?: boolean;
  preSkippedNewIds?: string[];
  batchSize?: number;
  batchNumber?: number;
  skippedCount?: number;
  sinceIso?: string;
  streamCommittedCount?: number;
  streamEligibleCount?: number;
  runId?: string;
  apiResponseMs?: number;
  retryCount?: number;
  remainingCount?: number;
  entityType?: string;
  lastPage?: number;
  lastUpdatedAtCursor?: string;
  staleSkippedCount?: number;
  onProgress?: (processedCount: number, totalCount: number) => void;
}

export interface SyncIngestResult {
  syncId: string;
  status: 'success' | 'partial' | 'error';
  ok?: boolean;
  partial?: boolean;
  syncComplete: boolean;
  importedCount: number;
  updatedCount: number;
  unchangedCount?: number;
  skippedNewCount?: number;
  skippedNewIds?: string[];
  extensionsCount: number;
  pagesFetched: number;
  durationMs: number;
  startedAt: string;
  finishedAt: string;
  checkpointAt: string;
  appliedRange?: Record<string, any>;
  changedReservations: any[];
  mutatedReservations?: any[];
  fetchedCount?: number;
  totalInSource: number;
  savedOrUpdatedCount: number;
  dbTotalReservations: number;
  sourceEligibleCount: number;
  dbEligibleCount: number;
  eligibleCountGap: number;
  missingEligibleIds: string[];
  extraEligibleDbIds: string[];
  duplicateHandledCount: number;
  failedCount: number;
  failedRecords: SyncFailedRecord[];
  missingLocalCount: number;
  missingSourceIds: string[];
  incompleteEndpoints: string[];
  backfillFailedIds: string[];
  unfetchedSourceGap: number;
  excludedSourceIds?: string[];
  reconciliation: SyncReconciliationReport;
  sourceBreakdown?: SyncSourceBreakdown;
  excludedFilteredCount?: number;
  rangeFilteredCount?: number;
  missingNationalIdCount?: number;
  missingNationalIdReservations?: string[];
  runId?: string;
  apiResponseMs?: number;
  dbProcessingMs?: number;
  retryCount?: number;
  remainingCount?: number;
  cancelled?: boolean;
  paused?: boolean;
  lastCursor?: string;
  syncMode?: SyncExecutionMode;
  autoSyncMode?: AutoSyncMode;
  canonicalStatus?: SyncCanonicalLifecycleState;
  batchSize?: number;
  batchNumber?: number;
  skippedCount?: number;
  resumedFromPage?: number;
  createdSyncSummary?: PullCreatedReservationsResult | null;
}

function str(v: unknown, fallback = ''): string {
  if (v === null || v === undefined) return fallback;
  return String(v).trim();
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return isNaN(n) ? fallback : n;
}

function boolVal(v: unknown): boolean {
  if (typeof v === 'boolean') return v;
  const s = str(v).toLowerCase();
  return s === 'true' || s === '1' || s === 'yes';
}

export function mapReservationRowToClient(row: any, includeRaw = false): Record<string, any> {
  if (!row) return {};
  const obj: Record<string, any> = {
    id: str(row.id),
    sourceReservationId: str(row.source_reservation_id ?? row.sourceReservationId),
    reservationNumber: str(row.reservation_number ?? row.reservationNumber),
    referenceNumber: str(row.reference_number ?? row.referenceNumber),
    sourceCreatedAt: str(row.source_created_at ?? row.sourceCreatedAt),
    sourceUpdatedAt: row.source_updated_at instanceof Date
      ? row.source_updated_at.toISOString()
      : str(row.source_updated_at ?? row.sourceUpdatedAt),
    customerName: str(row.customer_name ?? row.customerName),
    customerPhone: str(row.customer_phone ?? row.customerPhone),
    customerEmail: str(row.customer_email ?? row.customerEmail),
    customerIdNumber: str(row.customer_id_number ?? row.customerIdNumber),
    companyName: str(row.company_name ?? row.companyName),
    companyNumber: str(row.company_number ?? row.companyNumber),
    newCompanyName: str(row.new_company_name ?? row.newCompanyName),
    branchName: str(row.branch_name ?? row.branchName),
    deliverBranchName: str(row.deliver_branch_name ?? row.deliverBranchName),
    carName: str(row.car_name ?? row.carName),
    plateNumber: str(row.plate_number ?? row.plateNumber),
    carCategory: str(row.car_category ?? row.carCategory),
    startDate: str(row.start_date ?? row.startDate),
    startTime: str(row.start_time ?? row.startTime),
    originalEndDate: str(row.original_end_date ?? row.originalEndDate),
    originalEndTime: str(row.original_end_time ?? row.originalEndTime),
    endDate: str(row.end_date ?? row.endDate),
    endTime: str(row.end_time ?? row.endTime),
    extendedUntilDate: str(row.extended_until_date ?? row.extendedUntilDate),
    extendedUntilTime: str(row.extended_until_time ?? row.extendedUntilTime),
    daysCount: num(row.days_count ?? row.daysCount),
    extendedDaysCount: num(row.extended_days_count ?? row.extendedDaysCount),
    totalDaysCount: num(row.total_days_count ?? row.totalDaysCount),
    originalStatusCode: str(row.original_status_code ?? row.originalStatusCode),
    originalStatusAr: str(row.original_status_ar ?? row.originalStatusAr),
    pickupTypeAr: str(row.pickup_type_ar ?? row.pickupTypeAr),
    returnTypeAr: str(row.return_type_ar ?? row.returnTypeAr),
    paymentMethod: str(row.payment_method ?? row.paymentMethod),
    paymentStatus: str(row.payment_status ?? row.paymentStatus),
    dailyPrice: num(row.daily_price ?? row.dailyPrice),
    discountAmount: num(row.discount_amount ?? row.discountAmount),
    vatAmount: num(row.vat_amount ?? row.vatAmount),
    baseAmount: num(row.base_amount ?? row.baseAmount),
    extensionsCount: num(row.extensions_count ?? row.extensionsCount),
    extensionsAmount: num(row.extensions_amount ?? row.extensionsAmount),
    totalAmount: num(row.total_amount ?? row.totalAmount),
    paidAmount: num(row.paid_amount ?? row.paidAmount, 0),
    hasExtensions: boolVal(row.has_extensions ?? row.hasExtensions),
    internalStatus: str(row.internal_status ?? row.internalStatus),
    cardType: crmCore.normalizeFollowUpCategoryKey ? crmCore.normalizeFollowUpCategoryKey(row.card_type ?? row.cardType) : str(row.card_type ?? row.cardType),
    kanbanPosition: Math.max(0, Math.floor(num(row.kanban_position ?? row.kanbanPosition, 0))),
    priority: str(row.priority || 'عادي'),
    assignedEmployeeIds: parseJsonArray<string>(row.assigned_employee_ids ?? row.assignedEmployeeIds),
    assignedEmployeeNames: parseJsonArray<string>(row.assigned_employee_names ?? row.assignedEmployeeNames),
    lastUpdateText: str(row.last_update_text ?? row.lastUpdateText),
    lastUpdatedById: str(row.last_updated_by_id ?? row.lastUpdatedById),
    lastUpdatedByName: str(row.last_updated_by_name ?? row.lastUpdatedByName),
    lastUpdatedAt: str(row.last_updated_at ?? row.lastUpdatedAt),
    hasProblem: boolVal(row.has_problem ?? row.hasProblem),
    rejectionReason: (() => {
      const clean = crmCore.sanitizeReasonText(row.rejection_reason ?? row.rejectionReason);
      if (clean) return clean;
      const rawText = str(row.raw_json ?? row.rawJson);
      if (rawText.startsWith('{')) {
        try {
          return crmCore.extractRejectionReason(JSON.parse(rawText), null);
        } catch {
          return '';
        }
      }
      return '';
    })(),
    carStatusAtRequest: crmCore.sanitizeReasonText(row.car_status_at_request ?? row.carStatusAtRequest),
    refundAmount: num(row.refund_amount ?? row.refundAmount, 0),
    rejectedById: str(row.rejected_by_id ?? row.rejectedById),
    rejectedByName: str(row.rejected_by_name ?? row.rejectedByName),
    rejectedAt: str(row.rejected_at ?? row.rejectedAt),
    cancellationReason: (() => {
      const clean = crmCore.sanitizeReasonText(row.cancellation_reason ?? row.cancellationReason);
      if (clean) return clean;
      const rawText = str(row.raw_json ?? row.rawJson);
      if (rawText.startsWith('{')) {
        try {
          return crmCore.extractCancellationReason(JSON.parse(rawText), null);
        } catch {
          return '';
        }
      }
      return '';
    })(),
    cancelledById: str(row.cancelled_by_id ?? row.cancelledById),
    cancelledByName: str(row.cancelled_by_name ?? row.cancelledByName),
    cancelledAt: str(row.cancelled_at ?? row.cancelledAt),
    deliveryFailureReason: crmCore.sanitizeReasonText(row.delivery_failure_reason ?? row.deliveryFailureReason),
    driverNotes: crmCore.sanitizeReasonText(row.driver_notes ?? row.driverNotes),
    isSourceCancelled: (row.is_source_cancelled === null || row.is_source_cancelled === undefined)
      ? (typeof row.isSourceCancelled === 'boolean' ? row.isSourceCancelled : null)
      : Boolean(row.is_source_cancelled),
    isSourceRejected: (row.is_source_rejected === null || row.is_source_rejected === undefined)
      ? (typeof row.isSourceRejected === 'boolean' ? row.isSourceRejected : null)
      : Boolean(row.is_source_rejected),
    rccStatus: str(row.rcc_status ?? row.rccStatus),
    rccReason: str(row.rcc_reason ?? row.rccReason),
    cancelledFromDecline: boolVal(row.cancelled_from_decline ?? row.cancelledFromDecline),
    cancelledFromHold: boolVal(row.cancelled_from_hold ?? row.cancelledFromHold),
    penaltyAmount: num(row.penalty_amount ?? row.penaltyAmount, 0),
    pinnedNote: str(row.pinned_note ?? row.pinnedNote),
    pinnedNoteById: str(row.pinned_note_by_id ?? row.pinnedNoteById),
    pinnedNoteByName: str(row.pinned_note_by_name ?? row.pinnedNoteByName),
    pinnedNoteUpdatedAt: str(row.pinned_note_updated_at ?? row.pinnedNoteUpdatedAt),
    noAnswerCount: Math.max(0, Math.floor(num(row.no_answer_count ?? row.noAnswerCount, 0))),
    isFollowed: row.is_followed !== undefined ? Boolean(row.is_followed) : Boolean(row.isFollowed),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : str(row.created_at ?? row.createdAt),
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : str(row.updated_at ?? row.updatedAt),
    rowVersion: Math.max(1, Math.floor(num(row.row_version ?? row.rowVersion, 1))),
    sourceOrder: (row.source_order !== null && row.source_order !== undefined && Number(row.source_order) > 0)
      ? Math.floor(Number(row.source_order))
      : ((row.sourceOrder !== null && row.sourceOrder !== undefined && Number(row.sourceOrder) > 0)
          ? Math.floor(Number(row.sourceOrder))
          : null),
    statusHistory: crmCore.normalizeStatusHistory(row.status_history ?? row.statusHistory ?? []),
    createdWorkflowState: str(row.created_workflow_state ?? row.createdWorkflowState),
    createdClaimedById: str(row.created_claimed_by_id ?? row.createdClaimedById),
    createdClaimedByName: str(row.created_claimed_by_name ?? row.createdClaimedByName),
    createdClaimedAt: row.created_claimed_at instanceof Date ? row.created_claimed_at.toISOString() : str(row.created_claimed_at ?? row.createdClaimedAt),
    createdTransferredAt: row.created_transferred_at instanceof Date ? row.created_transferred_at.toISOString() : str(row.created_transferred_at ?? row.createdTransferredAt),
    createdSourceStatus: str(row.created_source_status ?? row.createdSourceStatus),
    createdLastCheckedAt: row.created_last_checked_at instanceof Date ? row.created_last_checked_at.toISOString() : str(row.created_last_checked_at ?? row.createdLastCheckedAt)
  };
  if (includeRaw) {
    obj.rawJson = str(row.raw_json ?? row.rawJson);
  }
  return obj;
}

export function mapExtensionRowToClient(row: any): Record<string, any> {
  return {
    id: str(row.id),
    extensionNumber: str(row.extension_number ?? row.extensionNumber),
    sequenceNumber: num(row.sequence_number ?? row.sequenceNumber),
    reservationId: str(row.reservation_id ?? row.reservationId),
    reservationNumber: str(row.reservation_number ?? row.reservationNumber),
    sourceReservationId: str(row.source_reservation_id ?? row.sourceReservationId),
    extensionType: str(row.extension_type ?? row.extensionType),
    extensionTypeAr: str(row.extension_type_ar ?? row.extensionTypeAr),
    statusCode: str(row.status_code ?? row.statusCode),
    statusAr: str(row.status_ar ?? row.statusAr),
    paymentStatus: str(row.payment_status ?? row.paymentStatus),
    paymentDate: str(row.payment_date ?? row.paymentDate),
    paymentMethod: str(row.payment_method ?? row.paymentMethod),
    extendDays: num(row.extend_days ?? row.extendDays),
    startDate: str(row.start_date ?? row.startDate),
    startTime: str(row.start_time ?? row.startTime),
    endDate: str(row.end_date ?? row.endDate),
    endTime: str(row.end_time ?? row.endTime),
    subTotal: num(row.sub_total ?? row.subTotal),
    vatAmount: num(row.vat_amount ?? row.vatAmount),
    amount: num(row.amount),
    isAcceptedAndPaid: boolVal(row.is_accepted_and_paid ?? row.isAcceptedAndPaid),
    syncedAt: row.synced_at instanceof Date ? row.synced_at.toISOString() : str(row.synced_at ?? row.syncedAt)
  };
}

function normalizeIncomingExtension(raw: any, resIdLookup: Map<string, string>, nowIso: string): Record<string, any> {
  const extNum = str(raw.extensionNumber || raw.extendId || raw.id);
  const resNum = str(raw.reservationNumber || raw.reservation_number || raw.reservationId || '');
  const srcResId = str(raw.sourceReservationId || raw.reservationId || resNum);
  const rawResId = str(raw.reservationId);
  const matchedResId = str(
    resIdLookup.get(resNum) ||
    resIdLookup.get(srcResId) ||
    resIdLookup.get(rawResId) ||
    ''
  );

  const extType = str(raw.extensionType || raw.extension_type || '').toUpperCase();
  const statusCode = str(raw.statusCode || raw.reservationStatus || raw.status || '').toLowerCase();
  const startRaw = raw.startDate || raw.extendDate || raw.createdAt || '';
  const endRaw = raw.endDate || raw.extendEndDate || raw.newEndDate || raw.actualEndDate || '';

  return {
    id: str(raw.id) || (extNum ? `EXT_${extNum.replace(/[^A-Za-z0-9_-]/g, '')}` : generateId('EXT')),
    extensionNumber: extNum,
    sequenceNumber: num(raw.sequenceNumber ?? raw.seqNo, 0),
    reservationId: matchedResId,
    reservationNumber: resNum,
    sourceReservationId: srcResId,
    extensionType: extType,
    extensionTypeAr: str(raw.extensionTypeAr) || crmCore.translateExtensionType(extType),
    statusCode,
    statusAr: str(raw.statusAr) || crmCore.translateOriginalStatus(statusCode),
    paymentStatus: str(raw.paymentStatus || raw.payment_status),
    paymentDate: str(raw.paymentDate),
    paymentMethod: str(raw.paymentMethod || raw.paymentType),
    extendDays: num(raw.extendDays ?? raw.days ?? raw.extendDuration, 0),
    startDate: crmCore.formatDisplayDate(startRaw),
    startTime: str(raw.startTime) || crmCore.extractTimeOnly(startRaw),
    endDate: crmCore.formatDisplayDate(endRaw),
    endTime: str(raw.endTime) || crmCore.extractTimeOnly(endRaw),
    subTotal: num(raw.subTotal ?? raw.sub_total, 0),
    vatAmount: num(raw.vatAmount ?? raw.vat ?? raw.tax, 0),
    amount: num(raw.amount ?? raw.total ?? raw.total_amount, 0),
    isAcceptedAndPaid: raw.isAcceptedAndPaid !== undefined
      ? boolVal(raw.isAcceptedAndPaid)
      : crmCore.isExtensionAcceptedAndPaid(raw),
    syncedAt: str(raw.syncedAt) || nowIso
  };
}

function normalizeIncomingReservation(
  raw: any,
  existingClient: Record<string, any> | null,
  relatedExts: any[],
  actor: SyncActor,
  nowIso: string,
  seqFallback = 0
): { record: Record<string, any>; followUpHistoryEntry: Record<string, any> | null } {
  const isNormalizedCrmShape = Boolean(raw.reservationNumber && raw.customerName !== undefined && raw.originalStatusCode !== undefined);
  const srcResId = str(crmCore.extractSourceReservationId(raw));
  const resNumber = str(extractSyncReservationNumber(raw) || srcResId);
  const resId = existingClient?.id || (str(raw.id).startsWith('RES_') ? str(raw.id) : `RES_${resNumber.replace(/[^A-Za-z0-9_-]/g, '')}`);

  const rawCode = str(crmCore.extractReservationStatusCode(raw, true));
  const translatedOrigAr = crmCore.translateOriginalStatus(rawCode);
  const sourceStatusAr = (translatedOrigAr && translatedOrigAr !== 'غير محدد')
    ? translatedOrigAr
    : (str(raw.originalStatusAr || raw.statusAr) || rawCode || 'قيد الانتظار');

  // If payload comes from normalized CRM/GAS record, preserve precomputed fields cleanly;
  // if payload comes directly from Rental Gate API, compute via shared crmCore.mergeSyncedReservation.
  let merged: Record<string, any>;
  if (isNormalizedCrmShape) {
    merged = {
      ...raw,
      id: resId,
      sourceReservationId: srcResId || resNumber,
      reservationNumber: resNumber,
      originalStatusCode: rawCode,
      originalStatusAr: sourceStatusAr
    };
  } else {
    merged = crmCore.mergeSyncedReservation(existingClient, raw, relatedExts, actor);
    merged.id = resId;
    merged.sourceReservationId = srcResId || resNumber;
    merged.reservationNumber = resNumber;
    merged.originalStatusAr = sourceStatusAr;
  }

  let nextInternalStatus = str(merged.internalStatus || sourceStatusAr);
  let nextLastUpdateText = str(merged.lastUpdateText || `تم السحب من Rental Gate بالحالة: ${sourceStatusAr}`);
  let nextLastUpdatedById = str(merged.lastUpdatedById || actor.id);
  let nextLastUpdatedByName = str(merged.lastUpdatedByName || actor.name);
  let nextLastUpdatedAt = str(merged.lastUpdatedAt || nowIso);
  let nextStatusHistory = crmCore.normalizeStatusHistory(merged.statusHistory || []);
  let followUpHistoryEntry: Record<string, any> | null = null;

  if (!existingClient) {
    if (nextStatusHistory.length === 0) {
      nextStatusHistory = crmCore.appendStatusStageEntry([], {
        source: 'api_pull',
        previousStatus: '',
        newStatus: nextInternalStatus,
        sourceStatusCode: rawCode,
        changedAt: nowIso,
        changedById: actor.id,
        changedByName: actor.name,
        note: nextLastUpdateText
      });
    }
  } else {
    // Source-of-truth vs Staff follow-up conflict resolution
    const prevCode = str(existingClient.originalStatusCode).toLowerCase();
    const prevOrigAr = str(existingClient.originalStatusAr);
    const prevInternal = str(existingClient.internalStatus);
    const prevHist = crmCore.normalizeStatusHistory(existingClient.statusHistory || []);

    const existingLifecycle = crmCore.getReservationLifecycleKind(existingClient);
    const incomingLifecycle = crmCore.getReservationLifecycleKind({
      internalStatus: sourceStatusAr,
      originalStatusCode: rawCode,
      originalStatusAr: sourceStatusAr
    });

    const sourceChanged = Boolean(
      (rawCode && (
        (prevCode && rawCode !== prevCode) ||
        (!prevCode && prevOrigAr && sourceStatusAr !== prevOrigAr)
      )) ||
      (incomingLifecycle !== existingLifecycle) ||
      (!rawCode && prevOrigAr && sourceStatusAr && sourceStatusAr !== prevOrigAr)
    );

    if (sourceChanged) {
      nextInternalStatus = sourceStatusAr;
      nextLastUpdateText = `تحديث الحالة من Rental Gate: ${prevInternal || prevOrigAr || '-'} ← ${sourceStatusAr}`;
      nextLastUpdatedById = actor.id;
      nextLastUpdatedByName = actor.name;
      nextLastUpdatedAt = nowIso;
      nextStatusHistory = crmCore.appendStatusStageEntry(prevHist, {
        source: 'api_pull',
        previousStatus: prevInternal || prevOrigAr,
        newStatus: sourceStatusAr,
        sourceStatusCode: rawCode,
        changedAt: nowIso,
        changedById: actor.id,
        changedByName: actor.name,
        note: nextLastUpdateText
      });
      followUpHistoryEntry = {
        id: generateId('FUH'),
        followUpId: '',
        reservationId: resId,
        reservationNumber: resNumber,
        employeeId: actor.id,
        employeeName: actor.name,
        changeType: 'api_status_sync',
        previousStatus: prevInternal || prevOrigAr,
        newStatus: sourceStatusAr,
        previousAction: existingClient.lastUpdateText || '',
        newAction: nextLastUpdateText,
        previousNotes: '',
        newNotes: 'تحديث تلقائي للحالة عند إعادة السحب من Rental Gate',
        changedAt: nowIso
      };
    } else if (crmCore.shouldAutoReconcileSyncedStatus(existingClient, sourceStatusAr)) {
      // Reconcile stale auto-synced statuses (without overriding genuine manual employee follow-ups)
      nextInternalStatus = sourceStatusAr;
      nextLastUpdateText = `تم السحب من Rental Gate بالحالة: ${sourceStatusAr}`;
      nextLastUpdatedById = actor.id;
      nextLastUpdatedByName = actor.name;
      nextLastUpdatedAt = nowIso;
      nextStatusHistory = crmCore.appendStatusStageEntry(prevHist, {
        source: 'api_pull',
        previousStatus: prevInternal || prevOrigAr,
        newStatus: sourceStatusAr,
        sourceStatusCode: rawCode,
        changedAt: nowIso,
        changedById: actor.id,
        changedByName: actor.name,
        note: `تصحيح تلقائي للحالة وفق موقع Rental Gate: ${sourceStatusAr}`
      });
    } else {
      // Source status did NOT change -> strictly preserve employee workflow fields
      nextInternalStatus = prevInternal || sourceStatusAr;
      nextLastUpdateText = existingClient.lastUpdateText || nextLastUpdateText;
      nextLastUpdatedById = existingClient.lastUpdatedById || actor.id;
      nextLastUpdatedByName = existingClient.lastUpdatedByName || actor.name;
      nextLastUpdatedAt = existingClient.lastUpdatedAt || nowIso;
      nextStatusHistory = prevHist.length > 0 ? prevHist : nextStatusHistory;
    }
  }

  const extSummary = relatedExts.length > 0
    ? crmCore.summarizeReservationExtensions(relatedExts, raw, str(merged.originalEndDate || merged.endDate), str(merged.originalEndTime || merged.endTime))
    : null;

  const baseDays = num(merged.daysCount, 0);
  const extDays = extSummary ? num(extSummary.extendedDaysCount, 0) : num(merged.extendedDaysCount, 0);
  const totalDays = num(merged.totalDaysCount, baseDays + extDays) || (baseDays + extDays);
  const baseAmt = num(merged.baseAmount, 0);
  const extAmt = extSummary ? num(extSummary.extensionsAmount, 0) : num(merged.extensionsAmount, 0);
  const extCount = extSummary ? num(extSummary.extensionsCount, 0) : num(merged.extensionsCount, 0);
  const totalAmt = num(merged.totalAmount, Number((baseAmt + extAmt).toFixed(2))) || Number((baseAmt + extAmt).toFixed(2));

  const explicitOrder = num(raw.sourceOrder ?? raw.__sourceOrder ?? raw.source_order, 0);
  const prevOrder = existingClient ? num(existingClient.sourceOrder, 0) : 0;
  const resolvedSourceOrder: number | null =
    explicitOrder > 0
      ? Math.floor(explicitOrder)
      : (prevOrder > 0 ? Math.floor(prevOrder) : (seqFallback > 0 ? Math.floor(seqFallback) : null));

  const rawRejFlag: boolean | null = typeof raw.isSourceRejected === 'boolean'
    ? raw.isSourceRejected
    : (typeof merged.isSourceRejected === 'boolean'
      ? merged.isSourceRejected
      : (typeof existingClient?.isSourceRejected === 'boolean' ? existingClient.isSourceRejected : null));
  const rawCanFlag: boolean | null = typeof raw.isSourceCancelled === 'boolean'
    ? raw.isSourceCancelled
    : (typeof merged.isSourceCancelled === 'boolean'
      ? merged.isSourceCancelled
      : (typeof existingClient?.isSourceCancelled === 'boolean' ? existingClient.isSourceCancelled : null));

  const extIsRejected = crmCore.isRejectedToken(rawCode) || crmCore.isRejectedToken(sourceStatusAr);
  const extIsCancelled = !extIsRejected && (crmCore.isCancelledToken(rawCode) || crmCore.isCancelledToken(sourceStatusAr));
  const extIsExplicitActive = !extIsRejected && !extIsCancelled && (
    crmCore.isExplicitActiveStatusToken(rawCode) || crmCore.isExplicitActiveStatusToken(sourceStatusAr)
  );

  let resolvedIsSourceRejected: boolean | null = rawRejFlag;
  let resolvedIsSourceCancelled: boolean | null = rawCanFlag;
  if (extIsExplicitActive) {
    resolvedIsSourceCancelled = false;
    resolvedIsSourceRejected = false;
  } else if (extIsRejected) {
    resolvedIsSourceRejected = true;
    resolvedIsSourceCancelled = false;
  } else if (extIsCancelled) {
    if (rawCanFlag !== true && rawRejFlag === true) {
      resolvedIsSourceCancelled = false;
      resolvedIsSourceRejected = true;
    } else {
      resolvedIsSourceCancelled = true;
      resolvedIsSourceRejected = false;
    }
  } else if (resolvedIsSourceCancelled === true && resolvedIsSourceRejected === true) {
    resolvedIsSourceRejected = false;
  }

  const finalLifecycle = crmCore.classifyReservationLifecycle({
    originalStatusCode: rawCode,
    originalStatusAr: sourceStatusAr,
    internalStatus: nextInternalStatus,
    isSourceCancelled: resolvedIsSourceCancelled,
    isSourceRejected: resolvedIsSourceRejected
  });
  const isRejectedRes = finalLifecycle === 'rejected';
  const isCancelledRes = finalLifecycle === 'cancelled';

  const rawPaidCand = merged.paidAmount !== undefined
    ? merged.paidAmount
    : (raw.paidAmount !== undefined
      ? raw.paidAmount
      : (raw.paid_amount !== undefined ? raw.paid_amount : (raw.amountPaid !== undefined ? raw.amountPaid : raw.amount_paid)));
  const resolvedPayStatus = str(merged.paymentStatus || raw.paymentStatus || raw.paymentResult || existingClient?.paymentStatus);
  const payStatusLower = resolvedPayStatus.toLowerCase();
  const resolvedPaidAmt = (rawPaidCand !== undefined && rawPaidCand !== null && rawPaidCand !== '')
    ? Math.max(0, Math.round(num(rawPaidCand, 0) * 100) / 100)
    : (existingClient && num(existingClient.paidAmount, 0) > 0
      ? Math.round(num(existingClient.paidAmount, 0) * 100) / 100
      : (['paid', 'wallet_paid', 'paid_by_wallet', 'paid_wallet', 'refunded', 'مدفوع', 'مدفوع عن طريق المحفظة', 'مسترد'].includes(payStatusLower)
        ? totalAmt
        : 0));

  const preservedRccStatus = str(raw.rccStatus ?? merged.rccStatus ?? existingClient?.rccStatus);
  const record: Record<string, any> = {
    id: resId,
    sourceReservationId: srcResId,
    reservationNumber: resNumber,
    referenceNumber: str(
      merged.referenceNumber || raw.referenceNumber || raw.reference_number ||
      raw.refNumber || raw.ref_number || raw.sourceReference || raw.externalReference ||
      raw.orderRef || existingClient?.referenceNumber || srcResId || ''
    ),
    sourceCreatedAt: str(merged.sourceCreatedAt),
    customerName: str(merged.customerName || 'عميل'),
    customerPhone: str(merged.customerPhone),
    customerEmail: str(merged.customerEmail || existingClient?.customerEmail),
    customerIdNumber: (typeof crmCore.extractCustomerNationalId === 'function' ? crmCore.extractCustomerNationalId(raw, existingClient) : '') || str(merged.customerIdNumber),
    companyName: str(merged.companyName),
    companyNumber: str(existingClient?.companyNumber || merged.companyNumber || raw.companyNumber || raw.company_number || raw.companyCode || ''),
    newCompanyName: (isRejectedRes || Boolean(preservedRccStatus))
      ? str(merged.newCompanyName || raw.newCompanyName || raw.new_company_name || raw.transferCompanyName || raw.alternativeCompanyName || existingClient?.newCompanyName || '')
      : '',
    branchName: str(merged.branchName),
    deliverBranchName: str(merged.deliverBranchName || merged.branchName),
    carName: str(merged.carName),
    plateNumber: str(merged.plateNumber),
    carCategory: str(merged.carCategory),
    startDate: str(merged.startDate),
    startTime: str(merged.startTime),
    originalEndDate: str(merged.originalEndDate || merged.endDate),
    originalEndTime: str(merged.originalEndTime || merged.endTime),
    endDate: str(extSummary?.extendedUntilDate || merged.endDate),
    endTime: str(extSummary?.extendedUntilTime || merged.endTime),
    extendedUntilDate: str(extSummary?.extendedUntilDate || merged.extendedUntilDate),
    extendedUntilTime: str(extSummary?.extendedUntilTime || merged.extendedUntilTime),
    daysCount: baseDays,
    extendedDaysCount: extDays,
    totalDaysCount: totalDays,
    originalStatusCode: rawCode,
    originalStatusAr: str(merged.originalStatusAr || sourceStatusAr),
    pickupTypeAr: str(merged.pickupTypeAr),
    returnTypeAr: str(merged.returnTypeAr),
    paymentMethod: str(merged.paymentMethod),
    paymentStatus: resolvedPayStatus,
    dailyPrice: num(merged.dailyPrice, 0),
    discountAmount: num(merged.discountAmount, 0),
    vatAmount: num(merged.vatAmount, 0),
    baseAmount: baseAmt,
    extensionsCount: extCount,
    extensionsAmount: extAmt,
    totalAmount: totalAmt,
    paidAmount: resolvedPaidAmt,
    hasExtensions: Boolean(extCount > 0 || boolVal(merged.hasExtensions)),
    internalStatus: nextInternalStatus,
    priority: existingClient ? str(existingClient.priority || 'عادي') : str(merged.priority || 'عادي'),
    assignedEmployeeIds: existingClient
      ? parseJsonArray<string>(existingClient.assignedEmployeeIds)
      : parseJsonArray<string>(merged.assignedEmployeeIds),
    assignedEmployeeNames: existingClient
      ? parseJsonArray<string>(existingClient.assignedEmployeeNames)
      : parseJsonArray<string>(merged.assignedEmployeeNames),
    lastUpdateText: nextLastUpdateText,
    lastUpdatedById: nextLastUpdatedById,
    lastUpdatedByName: nextLastUpdatedByName,
    lastUpdatedAt: nextLastUpdatedAt,
    hasProblem: existingClient ? boolVal(existingClient.hasProblem) : boolVal(merged.hasProblem),
    rejectionReason: isRejectedRes ? (crmCore.sanitizeReasonText(merged.rejectionReason) || crmCore.extractRejectionReason(raw, existingClient)) : '',
    carStatusAtRequest: isRejectedRes ? (crmCore.sanitizeReasonText(merged.carStatusAtRequest || raw.carStatusAtRequest || raw.car_status_at_request) || crmCore.sanitizeReasonText(existingClient?.carStatusAtRequest) || '') : '',
    refundAmount: (isRejectedRes || isCancelledRes)
      ? ((merged.refundAmount !== undefined && num(merged.refundAmount, 0) > 0)
        ? num(merged.refundAmount, 0)
        : (raw.refundAmount !== undefined && num(raw.refundAmount, 0) > 0
          ? num(raw.refundAmount, 0)
          : (raw.refund_amount !== undefined && num(raw.refund_amount, 0) > 0
            ? num(raw.refund_amount, 0)
            : num(existingClient?.refundAmount ?? merged.refundAmount ?? raw.refundAmount ?? raw.refund_amount, 0))))
      : 0,
    rejectedById: isRejectedRes ? str(raw.rejectedById || merged.rejectedById || raw.rejected_by_id || raw.confirmedById || raw.confirmed_by_id || raw.actionById || raw.action_by_id || existingClient?.rejectedById || actor.id) : '',
    rejectedByName: isRejectedRes ? str(raw.rejectedByName || merged.rejectedByName || raw.rejected_by_name || raw.rejectedBy || raw.confirmedByName || raw.confirmed_by_name || raw.confirmedBy || raw.actionByName || raw.action_by_name || raw.actionBy || raw.adminName || existingClient?.rejectedByName || actor.name) : '',
    rejectedAt: isRejectedRes ? str(raw.rejectedAt || merged.rejectedAt || raw.rejected_at || raw.actionAt || existingClient?.rejectedAt || nowIso) : '',
    cancellationReason: isCancelledRes ? (crmCore.sanitizeReasonText(raw.cancellationReason || merged.cancellationReason) || crmCore.extractCancellationReason(raw, existingClient)) : '',
    cancelledById: isCancelledRes ? str(existingClient?.cancelledById || merged.cancelledById || raw.cancelledById || raw.cancelled_by_id || raw.canceled_by_id || raw.actionById || raw.action_by_id || actor.id) : '',
    cancelledByName: isCancelledRes ? str(existingClient?.cancelledByName || merged.cancelledByName || raw.cancelledByName || raw.cancelled_by_name || raw.canceledByName || raw.canceled_by_name || raw.cancelledBy || raw.actionByName || raw.action_by_name || raw.actionBy || actor.name) : '',
    cancelledAt: isCancelledRes ? str(merged.cancelledAt || raw.cancelledAt || raw.cancelled_at || raw.canceledAt || raw.canceled_at || raw.actionAt || existingClient?.cancelledAt || nowIso) : '',
    deliveryFailureReason: crmCore.sanitizeReasonText(merged.deliveryFailureReason || raw.deliveryFailureReason || raw.delivery_failure_reason || raw.failedDeliveryReason || raw.failed_delivery_reason || raw.deliverFailReason || raw.failReason) || crmCore.sanitizeReasonText(existingClient?.deliveryFailureReason) || '',
    driverNotes: crmCore.sanitizeReasonText(merged.driverNotes || raw.driverNotes || raw.driver_notes || raw.driverNote || raw.driver_note || raw.deliveryNotes || raw.delivery_notes || raw.driverComment) || crmCore.sanitizeReasonText(existingClient?.driverNotes) || '',
    isSourceCancelled: resolvedIsSourceCancelled,
    isSourceRejected: resolvedIsSourceRejected,
    rccStatus: str(raw.rccStatus ?? merged.rccStatus ?? existingClient?.rccStatus),
    rccReason: str(raw.rccReason ?? merged.rccReason ?? existingClient?.rccReason),
    cancelledFromDecline: raw.cancelledFromDecline !== undefined ? boolVal(raw.cancelledFromDecline) : boolVal(existingClient?.cancelledFromDecline),
    cancelledFromHold: raw.cancelledFromHold !== undefined ? boolVal(raw.cancelledFromHold) : boolVal(existingClient?.cancelledFromHold),
    penaltyAmount: raw.penaltyAmount !== undefined ? num(raw.penaltyAmount, 0) : num(existingClient?.penaltyAmount, 0),
    createdAt: existingClient?.createdAt || str(merged.createdAt) || nowIso,
    updatedAt: nowIso,
    sourceUpdatedAt: (() => {
      const ms = extractSourceUpdatedTimestampMs(raw);
      return ms !== null ? new Date(ms).toISOString() : (str(merged.sourceUpdatedAt || existingClient?.sourceUpdatedAt) || null);
    })(),
    rowVersion: existingClient ? Math.max(1, Math.floor(num(existingClient.rowVersion, 1))) + 1 : 1,
    sourceOrder: resolvedSourceOrder,
    statusHistory: nextStatusHistory,
    rawJson: str(merged.rawJson) || JSON.stringify(raw).slice(0, 24000)
  };

  return { record, followUpHistoryEntry };
}

let lastSyncBatchMutatedAt = 0;

export function getLastSyncBatchMutatedAt(): number {
  return lastSyncBatchMutatedAt;
}

function chunkList<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

async function trySavepoint(tx: DbClient, name: string): Promise<void> {
  try {
    await tx.query(`SAVEPOINT ${name}`);
  } catch (err: any) {
    if (String(err?.code || '') === '25P02') {
      throw err;
    }
    // Ignore 25P01 or mock executors that do not implement savepoints
  }
}

async function tryReleaseSavepoint(tx: DbClient, name: string): Promise<void> {
  try {
    await tx.query(`RELEASE SAVEPOINT ${name}`);
  } catch {
    // Ignore when executor does not support savepoints
  }
}

async function tryRollbackToSavepoint(tx: DbClient, name: string): Promise<void> {
  try {
    await tx.query(`ROLLBACK TO SAVEPOINT ${name}`);
  } catch {
    // Ignore when executor does not support savepoints
  }
}

function execReservationUpsertBatch(tx: DbClient, chunk: Record<string, any>[]) {
  return tx.query<{ inserted: boolean }>(
    `INSERT INTO reservations (
       id, source_reservation_id, reservation_number, source_created_at,
       customer_name, customer_phone, customer_email, customer_id_number,
       company_name, branch_name, deliver_branch_name, car_name, plate_number, car_category,
       start_date, start_time, original_end_date, original_end_time, end_date, end_time,
       extended_until_date, extended_until_time, days_count, extended_days_count, total_days_count,
       original_status_code, original_status_ar, pickup_type_ar, return_type_ar,
       payment_method, payment_status, daily_price, discount_amount, vat_amount,
       base_amount, extensions_count, extensions_amount, total_amount, has_extensions,
       internal_status, priority, assigned_employee_ids, assigned_employee_names,
       last_update_text, last_updated_by_id, last_updated_by_name, last_updated_at,
       has_problem, created_at, updated_at, status_history, raw_json, source_order,
       company_number, new_company_name, rejection_reason, car_status_at_request, refund_amount,
       rejected_by_id, rejected_by_name, rejected_at,
       cancellation_reason, cancelled_by_id, cancelled_by_name, cancelled_at,
       reference_number, paid_amount, delivery_failure_reason, driver_notes,
       is_source_cancelled, is_source_rejected, rcc_status, rcc_reason,
       cancelled_from_decline, cancelled_from_hold, penalty_amount,
       source_updated_at, row_version
     )
     SELECT * FROM unnest(
       $1::text[], $2::text[], $3::text[], $4::text[],
       $5::text[], $6::text[], $7::text[], $8::text[],
       $9::text[], $10::text[], $11::text[], $12::text[], $13::text[], $14::text[],
       $15::text[], $16::text[], $17::text[], $18::text[], $19::text[], $20::text[],
       $21::text[], $22::text[], $23::int4[], $24::int4[], $25::int4[],
       $26::text[], $27::text[], $28::text[], $29::text[],
       $30::text[], $31::text[], $32::numeric[], $33::numeric[], $34::numeric[],
       $35::numeric[], $36::int4[], $37::numeric[], $38::numeric[], $39::boolean[],
       $40::text[], $41::text[], $42::jsonb[], $43::jsonb[],
       $44::text[], $45::text[], $46::text[], $47::text[],
       $48::boolean[], $49::timestamptz[], $50::timestamptz[], $51::jsonb[], $52::text[], $53::int4[],
       $54::text[], $55::text[], $56::text[], $57::text[], $58::numeric[],
       $59::text[], $60::text[], $61::text[],
       $62::text[], $63::text[], $64::text[], $65::text[],
       $66::text[], $67::numeric[], $68::text[], $69::text[],
       $70::boolean[], $71::boolean[], $72::text[], $73::text[],
       $74::boolean[], $75::boolean[], $76::numeric[],
       $77::timestamptz[], $78::int4[]
     )
     ON CONFLICT (reservation_number) DO UPDATE SET
       source_reservation_id = EXCLUDED.source_reservation_id,
       source_created_at = EXCLUDED.source_created_at,
       customer_name = EXCLUDED.customer_name,
       customer_phone = EXCLUDED.customer_phone,
       customer_email = COALESCE(NULLIF(EXCLUDED.customer_email, ''), reservations.customer_email),
       customer_id_number = COALESCE(NULLIF(EXCLUDED.customer_id_number, ''), CASE WHEN NULLIF(EXCLUDED.customer_phone, '') IS NOT NULL AND NULLIF(reservations.customer_phone, '') IS NOT NULL AND EXCLUDED.customer_phone <> reservations.customer_phone THEN '' ELSE reservations.customer_id_number END),
       company_name = EXCLUDED.company_name,
       branch_name = EXCLUDED.branch_name,
       deliver_branch_name = EXCLUDED.deliver_branch_name,
       car_name = EXCLUDED.car_name,
       plate_number = EXCLUDED.plate_number,
       car_category = EXCLUDED.car_category,
       start_date = EXCLUDED.start_date,
       start_time = EXCLUDED.start_time,
       original_end_date = EXCLUDED.original_end_date,
       original_end_time = EXCLUDED.original_end_time,
       end_date = CASE WHEN reservations.source_updated_at IS NOT NULL AND EXCLUDED.source_updated_at IS NOT NULL AND EXCLUDED.source_updated_at < reservations.source_updated_at THEN reservations.end_date ELSE EXCLUDED.end_date END,
       end_time = CASE WHEN reservations.source_updated_at IS NOT NULL AND EXCLUDED.source_updated_at IS NOT NULL AND EXCLUDED.source_updated_at < reservations.source_updated_at THEN reservations.end_time ELSE EXCLUDED.end_time END,
       extended_until_date = EXCLUDED.extended_until_date,
       extended_until_time = EXCLUDED.extended_until_time,
       days_count = EXCLUDED.days_count,
       extended_days_count = EXCLUDED.extended_days_count,
       total_days_count = EXCLUDED.total_days_count,
       original_status_code = CASE WHEN reservations.source_updated_at IS NOT NULL AND EXCLUDED.source_updated_at IS NOT NULL AND EXCLUDED.source_updated_at < reservations.source_updated_at THEN reservations.original_status_code ELSE EXCLUDED.original_status_code END,
       original_status_ar = CASE WHEN reservations.source_updated_at IS NOT NULL AND EXCLUDED.source_updated_at IS NOT NULL AND EXCLUDED.source_updated_at < reservations.source_updated_at THEN reservations.original_status_ar ELSE EXCLUDED.original_status_ar END,
       pickup_type_ar = EXCLUDED.pickup_type_ar,
       return_type_ar = EXCLUDED.return_type_ar,
       payment_method = EXCLUDED.payment_method,
       payment_status = CASE WHEN reservations.source_updated_at IS NOT NULL AND EXCLUDED.source_updated_at IS NOT NULL AND EXCLUDED.source_updated_at < reservations.source_updated_at THEN reservations.payment_status ELSE EXCLUDED.payment_status END,
       daily_price = EXCLUDED.daily_price,
       discount_amount = EXCLUDED.discount_amount,
       vat_amount = EXCLUDED.vat_amount,
       base_amount = EXCLUDED.base_amount,
       extensions_count = EXCLUDED.extensions_count,
       extensions_amount = EXCLUDED.extensions_amount,
       total_amount = CASE WHEN reservations.source_updated_at IS NOT NULL AND EXCLUDED.source_updated_at IS NOT NULL AND EXCLUDED.source_updated_at < reservations.source_updated_at THEN reservations.total_amount ELSE EXCLUDED.total_amount END,
       has_extensions = EXCLUDED.has_extensions,
       internal_status = CASE WHEN reservations.source_updated_at IS NOT NULL AND EXCLUDED.source_updated_at IS NOT NULL AND EXCLUDED.source_updated_at < reservations.source_updated_at THEN reservations.internal_status ELSE EXCLUDED.internal_status END,
       priority = EXCLUDED.priority,
       assigned_employee_ids = EXCLUDED.assigned_employee_ids,
       assigned_employee_names = EXCLUDED.assigned_employee_names,
       last_update_text = EXCLUDED.last_update_text,
       last_updated_by_id = EXCLUDED.last_updated_by_id,
       last_updated_by_name = EXCLUDED.last_updated_by_name,
       last_updated_at = EXCLUDED.last_updated_at,
       has_problem = EXCLUDED.has_problem,
       updated_at = EXCLUDED.updated_at,
       last_sync_at = EXCLUDED.updated_at,
       source_updated_at = CASE WHEN EXCLUDED.source_updated_at IS NOT NULL AND (reservations.source_updated_at IS NULL OR EXCLUDED.source_updated_at >= reservations.source_updated_at) THEN EXCLUDED.source_updated_at ELSE reservations.source_updated_at END,
       row_version = COALESCE(reservations.row_version, 1) + 1,
       status_history = EXCLUDED.status_history,
       raw_json = CASE WHEN reservations.source_updated_at IS NOT NULL AND EXCLUDED.source_updated_at IS NOT NULL AND EXCLUDED.source_updated_at < reservations.source_updated_at THEN reservations.raw_json ELSE EXCLUDED.raw_json END,
       source_order = COALESCE(EXCLUDED.source_order, reservations.source_order),
       company_number = COALESCE(NULLIF(EXCLUDED.company_number, ''), reservations.company_number),
       new_company_name = EXCLUDED.new_company_name,
       rejection_reason = EXCLUDED.rejection_reason,
       car_status_at_request = EXCLUDED.car_status_at_request,
       refund_amount = EXCLUDED.refund_amount,
       rejected_by_id = EXCLUDED.rejected_by_id,
       rejected_by_name = EXCLUDED.rejected_by_name,
       rejected_at = EXCLUDED.rejected_at,
       cancellation_reason = EXCLUDED.cancellation_reason,
       cancelled_by_id = EXCLUDED.cancelled_by_id,
       cancelled_by_name = EXCLUDED.cancelled_by_name,
       cancelled_at = EXCLUDED.cancelled_at,
       reference_number = COALESCE(NULLIF(EXCLUDED.reference_number, ''), reservations.reference_number),
       paid_amount = CASE WHEN EXCLUDED.paid_amount > 0 THEN EXCLUDED.paid_amount ELSE reservations.paid_amount END,
       delivery_failure_reason = COALESCE(NULLIF(EXCLUDED.delivery_failure_reason, ''), reservations.delivery_failure_reason),
       driver_notes = COALESCE(NULLIF(EXCLUDED.driver_notes, ''), reservations.driver_notes),
       is_source_cancelled = COALESCE(EXCLUDED.is_source_cancelled, reservations.is_source_cancelled),
       is_source_rejected = COALESCE(EXCLUDED.is_source_rejected, reservations.is_source_rejected),
       rcc_status = COALESCE(NULLIF(EXCLUDED.rcc_status, ''), reservations.rcc_status),
       rcc_reason = COALESCE(NULLIF(EXCLUDED.rcc_reason, ''), reservations.rcc_reason),
       cancelled_from_decline = EXCLUDED.cancelled_from_decline,
       cancelled_from_hold = EXCLUDED.cancelled_from_hold,
       penalty_amount = CASE WHEN EXCLUDED.penalty_amount > 0 THEN EXCLUDED.penalty_amount ELSE reservations.penalty_amount END
     RETURNING (xmax = 0) AS inserted`,
    [
      chunk.map((r) => r.id),
      chunk.map((r) => r.sourceReservationId),
      chunk.map((r) => r.reservationNumber),
      chunk.map((r) => r.sourceCreatedAt),
      chunk.map((r) => r.customerName),
      chunk.map((r) => r.customerPhone),
      chunk.map((r) => r.customerEmail),
      chunk.map((r) => r.customerIdNumber),
      chunk.map((r) => r.companyName),
      chunk.map((r) => r.branchName),
      chunk.map((r) => r.deliverBranchName),
      chunk.map((r) => r.carName),
      chunk.map((r) => r.plateNumber),
      chunk.map((r) => r.carCategory),
      chunk.map((r) => r.startDate),
      chunk.map((r) => r.startTime),
      chunk.map((r) => r.originalEndDate),
      chunk.map((r) => r.originalEndTime),
      chunk.map((r) => r.endDate),
      chunk.map((r) => r.endTime),
      chunk.map((r) => r.extendedUntilDate),
      chunk.map((r) => r.extendedUntilTime),
      chunk.map((r) => r.daysCount),
      chunk.map((r) => r.extendedDaysCount),
      chunk.map((r) => r.totalDaysCount),
      chunk.map((r) => r.originalStatusCode),
      chunk.map((r) => r.originalStatusAr),
      chunk.map((r) => r.pickupTypeAr),
      chunk.map((r) => r.returnTypeAr),
      chunk.map((r) => r.paymentMethod),
      chunk.map((r) => r.paymentStatus),
      chunk.map((r) => r.dailyPrice),
      chunk.map((r) => r.discountAmount),
      chunk.map((r) => r.vatAmount),
      chunk.map((r) => r.baseAmount),
      chunk.map((r) => r.extensionsCount),
      chunk.map((r) => r.extensionsAmount),
      chunk.map((r) => r.totalAmount),
      chunk.map((r) => r.hasExtensions),
      chunk.map((r) => r.internalStatus),
      chunk.map((r) => r.priority),
      chunk.map((r) => JSON.stringify(r.assignedEmployeeIds)),
      chunk.map((r) => JSON.stringify(r.assignedEmployeeNames)),
      chunk.map((r) => r.lastUpdateText),
      chunk.map((r) => r.lastUpdatedById),
      chunk.map((r) => r.lastUpdatedByName),
      chunk.map((r) => r.lastUpdatedAt),
      chunk.map((r) => r.hasProblem),
      chunk.map((r) => r.createdAt),
      chunk.map((r) => r.updatedAt),
      chunk.map((r) => JSON.stringify(r.statusHistory)),
      chunk.map((r) => r.rawJson),
      chunk.map((r) => (r.sourceOrder && Number(r.sourceOrder) > 0 ? Math.floor(Number(r.sourceOrder)) : null)),
      chunk.map((r) => r.companyNumber || ''),
      chunk.map((r) => r.newCompanyName || ''),
      chunk.map((r) => r.rejectionReason || ''),
      chunk.map((r) => r.carStatusAtRequest || ''),
      chunk.map((r) => num(r.refundAmount, 0)),
      chunk.map((r) => r.rejectedById || ''),
      chunk.map((r) => r.rejectedByName || ''),
      chunk.map((r) => r.rejectedAt || ''),
      chunk.map((r) => r.cancellationReason || ''),
      chunk.map((r) => r.cancelledById || ''),
      chunk.map((r) => r.cancelledByName || ''),
      chunk.map((r) => r.cancelledAt || ''),
      chunk.map((r) => r.referenceNumber || ''),
      chunk.map((r) => num(r.paidAmount, 0)),
      chunk.map((r) => r.deliveryFailureReason || ''),
      chunk.map((r) => r.driverNotes || ''),
      chunk.map((r) => (typeof r.isSourceCancelled === 'boolean' ? r.isSourceCancelled : null)),
      chunk.map((r) => (typeof r.isSourceRejected === 'boolean' ? r.isSourceRejected : null)),
      chunk.map((r) => r.rccStatus || ''),
      chunk.map((r) => r.rccReason || ''),
      chunk.map((r) => Boolean(r.cancelledFromDecline)),
      chunk.map((r) => Boolean(r.cancelledFromHold)),
      chunk.map((r) => num(r.penaltyAmount, 0)),
      chunk.map((r) => r.sourceUpdatedAt || null),
      chunk.map(() => 1)
    ]
  );
}

function execExtensionUpsertBatch(
  tx: DbClient,
  extChunk: Record<string, any>[],
  resIdByRef: Map<string, string>,
  knownDbResIds: Set<string>
) {
  return tx.query(
    `INSERT INTO extensions (
       id, extension_number, sequence_number, reservation_id, reservation_number,
       source_reservation_id, extension_type, extension_type_ar, status_code, status_ar,
       payment_status, payment_date, payment_method, extend_days, start_date, start_time,
       end_date, end_time, sub_total, vat_amount, amount, is_accepted_and_paid, synced_at,
       updated_at, row_version
     )
     SELECT * FROM unnest(
       $1::text[], $2::text[], $3::int4[], $4::text[], $5::text[],
       $6::text[], $7::text[], $8::text[], $9::text[], $10::text[],
       $11::text[], $12::text[], $13::text[], $14::int4[], $15::text[], $16::text[],
       $17::text[], $18::text[], $19::numeric[], $20::numeric[], $21::numeric[], $22::boolean[], $23::timestamptz[],
       $24::timestamptz[], $25::int4[]
     )
     ON CONFLICT (extension_number) DO UPDATE SET
       sequence_number = EXCLUDED.sequence_number,
       reservation_id = COALESCE(EXCLUDED.reservation_id, extensions.reservation_id),
       reservation_number = EXCLUDED.reservation_number,
       source_reservation_id = EXCLUDED.source_reservation_id,
       extension_type = EXCLUDED.extension_type,
       extension_type_ar = EXCLUDED.extension_type_ar,
       status_code = EXCLUDED.status_code,
       status_ar = EXCLUDED.status_ar,
       payment_status = EXCLUDED.payment_status,
       payment_date = EXCLUDED.payment_date,
       payment_method = EXCLUDED.payment_method,
       extend_days = EXCLUDED.extend_days,
       start_date = EXCLUDED.start_date,
       start_time = EXCLUDED.start_time,
       end_date = EXCLUDED.end_date,
       end_time = EXCLUDED.end_time,
       sub_total = EXCLUDED.sub_total,
       vat_amount = EXCLUDED.vat_amount,
       amount = EXCLUDED.amount,
       is_accepted_and_paid = EXCLUDED.is_accepted_and_paid,
       synced_at = EXCLUDED.synced_at,
       updated_at = EXCLUDED.updated_at,
       row_version = COALESCE(extensions.row_version, 1) + 1`,
    [
      extChunk.map((ext) => ext.id),
      extChunk.map((ext) => ext.extensionNumber),
      extChunk.map((ext) => ext.sequenceNumber),
      extChunk.map((ext) => {
        const cand = str(
          resIdByRef.get(ext.reservationNumber) ||
          resIdByRef.get(ext.sourceReservationId) ||
          ext.reservationId
        );
        return (cand && knownDbResIds.has(cand)) ? cand : null;
      }),
      extChunk.map((ext) => ext.reservationNumber),
      extChunk.map((ext) => ext.sourceReservationId),
      extChunk.map((ext) => ext.extensionType),
      extChunk.map((ext) => ext.extensionTypeAr),
      extChunk.map((ext) => ext.statusCode),
      extChunk.map((ext) => ext.statusAr),
      extChunk.map((ext) => ext.paymentStatus),
      extChunk.map((ext) => ext.paymentDate),
      extChunk.map((ext) => ext.paymentMethod),
      extChunk.map((ext) => ext.extendDays),
      extChunk.map((ext) => ext.startDate),
      extChunk.map((ext) => ext.startTime),
      extChunk.map((ext) => ext.endDate),
      extChunk.map((ext) => ext.endTime),
      extChunk.map((ext) => ext.subTotal),
      extChunk.map((ext) => ext.vatAmount),
      extChunk.map((ext) => ext.amount),
      extChunk.map((ext) => ext.isAcceptedAndPaid),
      extChunk.map((ext) => ext.syncedAt),
      extChunk.map((ext) => ext.syncedAt),
      extChunk.map(() => 1)
    ]
  );
}

export function hasTrackedReservationChanges(
  incoming: Record<string, any>,
  existing: Record<string, any> | null | undefined
): boolean {
  if (!existing) return true;
  const textFields = [
    'referenceNumber',
    'originalStatusCode',
    'originalStatusAr',
    'internalStatus',
    'customerName',
    'customerPhone',
    'customerEmail',
    'customerIdNumber',
    'companyName',
    'companyNumber',
    'newCompanyName',
    'branchName',
    'deliverBranchName',
    'carName',
    'plateNumber',
    'carCategory',
    'startDate',
    'startTime',
    'endDate',
    'endTime',
    'extendedUntilDate',
    'extendedUntilTime',
    'paymentMethod',
    'paymentStatus',
    'rccStatus',
    'rccReason',
    'rejectionReason',
    'cancellationReason',
    'deliveryFailureReason',
    'driverNotes'
  ];
  for (const k of textFields) {
    if (str(incoming[k]) !== str(existing[k])) return true;
  }
  const numFields = [
    'daysCount',
    'extendedDaysCount',
    'totalDaysCount',
    'baseAmount',
    'extensionsCount',
    'extensionsAmount',
    'totalAmount',
    'paidAmount',
    'refundAmount',
    'penaltyAmount'
  ];
  for (const k of numFields) {
    if (Math.abs(num(incoming[k], 0) - num(existing[k], 0)) > 0.001) return true;
  }
  if (Boolean(incoming.isSourceCancelled) !== Boolean(existing.isSourceCancelled)) return true;
  if (Boolean(incoming.isSourceRejected) !== Boolean(existing.isSourceRejected)) return true;
  return false;
}

export async function ingestIncrementalSyncBatch(
  executor: DbExecutor,
  payload: SyncBatchPayload
): Promise<SyncIngestResult> {
  const startMs = Date.now();
  const startedAt = new Date().toISOString();
  const syncId = generateId('SYNC');
  const actor: SyncActor = {
    id: str(payload?.actor?.id || payload?.triggeredById || 'GAS_SYNC'),
    name: str(payload?.actor?.name || payload?.triggeredByName || 'مزامنة Apps Script / Rental Gate'),
    role: str(payload?.actor?.role || 'system')
  };
  const sourceName = str(payload?.source || 'google_apps_script');
  const incomingRes = Array.isArray(payload?.reservations) ? payload.reservations : [];
  const incomingExt = Array.isArray(payload?.extensions) ? payload.extensions : [];
  const pagesFetched = num(payload?.pagesFetched, 0);
  const incompleteEndpoints = Array.isArray(payload?.incompleteEndpoints)
    ? payload.incompleteEndpoints.map((s) => str(s)).filter(Boolean)
    : [];
  const backfillFailedIds = Array.isArray(payload?.backfillFailedIds)
    ? Array.from(new Set(payload.backfillFailedIds.map((s) => str(s)).filter(Boolean)))
    : [];

  let autoSyncMode: AutoSyncMode = normalizeAutoSyncMode(payload?.autoSyncMode);
  let importedCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;
  let skippedNewCount = 0;
  let extensionsCount = 0;
  let duplicateHandledCount = num(payload?.duplicateSourceRowsSkipped, 0);
  let dbTotalReservations = 0;
  let sourceEligibleCountOut = 0;
  let dbEligibleCountOut = 0;
  let eligibleCountGapOut = 0;
  let missingEligibleIdsOut: string[] = [];
  let extraEligibleDbIdsOut: string[] = [];
  let unfetchedSourceGap = 0;
  let syncCompleteOut = false;
  let reconciliationOut: SyncReconciliationReport | null = null;
  const changedReservations: any[] = [];
  const mutatedReservations: any[] = [];
  const failedRecords: SyncFailedRecord[] = backfillFailedIds.map((sid) => ({
    identifier: sid,
    sourceReservationId: sid,
    entityType: 'backfill',
    stage: 'backfill',
    reason: 'BACKFILL_DETAIL_FETCH_FAILED'
  }));
  let missingSourceIds: string[] = [];
  const excludedSourceIds = Array.isArray(payload?.excludedSourceIds)
    ? Array.from(new Set(payload.excludedSourceIds.map((s) => str(s)).filter(Boolean)))
    : [];
  const expectedSourceIds = Array.isArray(payload?.expectedSourceIds)
    ? Array.from(new Set(payload.expectedSourceIds.map((s) => str(s)).filter(Boolean)))
    : [];
  const expectedEligibleSourceIds = Array.isArray(payload?.expectedEligibleSourceIds)
    ? Array.from(new Set(payload.expectedEligibleSourceIds.map((s) => str(s)).filter(Boolean)))
    : [];

  const safeExec = ensureDbExecutor(executor);
  if (payload?.autoSyncMode === undefined) {
    try {
      const modeRes = await safeExec.query<{ value: string }>(
        `SELECT value FROM settings WHERE key = 'auto_sync_mode' LIMIT 1`
      );
      if (modeRes?.rows?.[0]?.value) {
        autoSyncMode = normalizeAutoSyncMode(modeRes.rows[0].value);
      }
    } catch {
      // Fallback to default fetch_new_and_update_existing
    }
  }
  const normLookupKey = (val: unknown) => str(val).replace(/^#+/, '').trim();
  const existingByNumber = new Map<string, Record<string, any>>();
  const existingBySourceId = new Map<string, Record<string, any>>();
  const existingById = new Map<string, Record<string, any>>();
  const resIdByRef = new Map<string, string>();
  const knownDbResIds = new Set<string>();
  const skippedNewKeys = new Set<string>();
  if (Array.isArray(payload?.preSkippedNewIds)) {
    for (const skRaw of payload.preSkippedNewIds) {
      const s = str(skRaw);
      const clean = normLookupKey(s);
      if (s) skippedNewKeys.add(s);
      if (clean) skippedNewKeys.add(clean);
    }
  }
  let normalizedExts: Record<string, any>[] = [];
  let reservationBatch: Record<string, any>[] = [];
  let upsertBatch: Record<string, any>[] = [];
  let historyBatch: Record<string, any>[] = [];
  const successfullyPersistedRes = new Set<string>();
  let persistedResList: Record<string, any>[] = [];
  let staleSkippedCount = num(payload?.staleSkippedCount, 0);

  try {
    // PHASE 1 TRANSACTION: Reservations + Customers Backfill + Full-Snapshot Flags (decoupled from Extensions)
    await withTransientTransactionRetry(safeExec, async (tx) => {
      const lookupNums = Array.from(new Set([
        ...incomingRes.map((r) => str(extractSyncReservationNumber(r))),
        ...incomingRes.map((r) => normLookupKey(extractSyncReservationNumber(r))),
        ...incomingRes.map((r) => {
          const clean = normLookupKey(extractSyncReservationNumber(r));
          return clean ? `#${clean}` : '';
        }),
        ...incomingRes.map((r) => str(crmCore.extractReservationNumber(r))),
        ...incomingRes.map((r) => str(crmCore.extractSourceReservationId(r))),
        ...incomingRes.map((r) => normLookupKey(crmCore.extractSourceReservationId(r))),
        ...incomingExt.map((e) => str(e.reservationNumber || e.reservation_number || e.reservationId)),
        ...incomingExt.map((e) => str(e.sourceReservationId || e.reservationId))
      ].filter(Boolean)));
      const lookupIds = Array.from(new Set([
        ...incomingRes.map((r) => str(r.id)),
        ...incomingExt.map((e) => str(e.reservationId))
      ].filter((id) => id && id.startsWith('RES_'))));

      const existingResRes = (lookupNums.length > 0 || lookupIds.length > 0)
        ? await tx.query(
            `SELECT * FROM reservations
             WHERE reservation_number = ANY($1::text[])
                OR source_reservation_id = ANY($1::text[])
                OR id = ANY($2::text[])`,
            [lookupNums, lookupIds]
          )
        : { rows: [] };

      for (const row of existingResRes.rows) {
        const clientObj = mapReservationRowToClient(row);
        if (clientObj.id) {
          knownDbResIds.add(clientObj.id);
          existingById.set(clientObj.id, clientObj);
          resIdByRef.set(clientObj.id, clientObj.id);
        }
        if (clientObj.reservationNumber) {
          existingByNumber.set(clientObj.reservationNumber, clientObj);
          const cleanResNum = normLookupKey(clientObj.reservationNumber);
          if (cleanResNum && !existingByNumber.has(cleanResNum)) existingByNumber.set(cleanResNum, clientObj);
          resIdByRef.set(clientObj.reservationNumber, clientObj.id);
          if (cleanResNum) resIdByRef.set(cleanResNum, clientObj.id);
        }
        if (clientObj.sourceReservationId) {
          existingBySourceId.set(clientObj.sourceReservationId, clientObj);
          const cleanSrcId = normLookupKey(clientObj.sourceReservationId);
          if (cleanSrcId && !existingBySourceId.has(cleanSrcId)) existingBySourceId.set(cleanSrcId, clientObj);
          resIdByRef.set(clientObj.sourceReservationId, clientObj.id);
          if (cleanSrcId) resIdByRef.set(cleanSrcId, clientObj.id);
        }
      }

      const resolveExistingAndTargetNum = (raw: any) => {
        const extractedNum = str(extractSyncReservationNumber(raw));
        const rawSrcId = str(crmCore.extractSourceReservationId(raw));
        const srcId = rawSrcId || extractedNum;
        const cleanSrc = normLookupKey(srcId);
        const cleanNum = normLookupKey(extractedNum);
        const idCand = str(raw?.id);

        // 1) Primary match MUST be by unique sourceReservationId to prevent silent cross-booking overwrites
        let existing: Record<string, any> | null =
          (srcId && existingBySourceId.get(srcId)) ||
          (cleanSrc && existingBySourceId.get(cleanSrc)) ||
          null;
        let targetResNum = extractedNum;

        if (existing) {
          const numConflict = existingByNumber.get(targetResNum) || (cleanNum ? existingByNumber.get(cleanNum) : null) || null;
          if (numConflict && numConflict.id !== existing.id) {
            const exNum = str(existing.reservationNumber);
            const disambig = `${cleanNum || targetResNum}-${cleanSrc || srcId}`;
            targetResNum = (exNum && (!existingByNumber.has(exNum) || existingByNumber.get(exNum)?.id === existing.id))
              ? exNum
              : disambig;
          }
        } else {
          const numMatch =
            existingByNumber.get(extractedNum) ||
            (cleanNum ? existingByNumber.get(cleanNum) : null) ||
            (idCand ? existingById.get(idCand) : null) ||
            null;
          if (numMatch) {
            const existingSrc = normLookupKey(numMatch.sourceReservationId);
            if (existingSrc && cleanSrc && existingSrc !== cleanSrc) {
              existing = null;
              const baseNum = cleanNum || extractedNum;
              targetResNum = baseNum.endsWith(`-${cleanSrc}`) ? baseNum : `${baseNum}-${cleanSrc}`;
            } else {
              existing = numMatch;
            }
          }
        }

        return { existing, targetResNum, srcId, rawSrcId };
      };

      const ensureUniqueResId = (candidateId: string, existingId?: string | null, salt?: string): string => {
        if (existingId) return existingId;
        if (candidateId && !knownDbResIds.has(candidateId)) return candidateId;
        const base = candidateId || 'RES_ROW';
        const suffix = str(salt).replace(/[^A-Za-z0-9_-]/g, '');
        if (suffix && !knownDbResIds.has(`${base}_${suffix}`)) {
          return `${base}_${suffix}`;
        }
        let unique = generateId('RES');
        while (knownDbResIds.has(unique)) {
          unique = generateId('RES');
        }
        return unique;
      };

      // Pre-resolve reservation IDs for incoming reservations before linking extensions
      for (const raw of incomingRes) {
        try {
          const resNum = str(extractSyncReservationNumber(raw));
          if (!resNum) continue;
          const { existing, targetResNum, srcId } = resolveExistingAndTargetNum(raw);
          const candidateId = existing?.id || (str(raw.id).startsWith('RES_') ? str(raw.id) : `RES_${targetResNum.replace(/[^A-Za-z0-9_-]/g, '')}`);
          const resId = existing?.id || candidateId;
          knownDbResIds.add(resId);
          resIdByRef.set(resNum, resId);
          resIdByRef.set(targetResNum, resId);
          if (srcId) resIdByRef.set(srcId, resId);
          if (str(raw.id)) resIdByRef.set(str(raw.id), resId);
        } catch {
          // Recorded in normalization loop below
        }
      }

      // Group extensions by reservation number / source ID and deduplicate by extensionNumber for safe batch upsert
      const extsByResKey = new Map<string, any[]>();
      const extDedupMap = new Map<string, Record<string, any>>();
      for (let extIdx = 0; extIdx < incomingExt.length; extIdx++) {
        const rawExt = incomingExt[extIdx];
        try {
          const ext = normalizeIncomingExtension(rawExt, resIdByRef, startedAt);
          if (!ext.extensionNumber) {
            failedRecords.push({
              identifier: str(rawExt?.id || rawExt?.extendId || `ext#${extIdx + 1}`),
              entityType: 'extension',
              stage: 'normalize',
              reason: 'MISSING_EXTENSION_NUMBER'
            });
            continue;
          }
          if (extDedupMap.has(ext.extensionNumber)) {
            duplicateHandledCount++;
          }
          extDedupMap.set(ext.extensionNumber, ext);
          if (ext.isAcceptedAndPaid) {
            const keys = Array.from(new Set([ext.reservationNumber, ext.sourceReservationId].filter(Boolean)));
            for (const k of keys) {
              const list = extsByResKey.get(k) || [];
              list.push(ext);
              extsByResKey.set(k, list);
            }
          }
        } catch (extErr: any) {
          failedRecords.push({
            identifier: str(rawExt?.extensionNumber || rawExt?.extendId || rawExt?.id || `ext#${extIdx + 1}`),
            entityType: 'extension',
            stage: 'normalize',
            reason: String(extErr?.message || 'EXTENSION_NORMALIZE_ERROR').slice(0, 240)
          });
        }
      }
      normalizedExts = Array.from(extDedupMap.values());

      // Normalize and safely deduplicate reservations with per-record error isolation
      const resDedupMap = new Map<string, Record<string, any>>();
      historyBatch = [];

      let seqIdx = 0;
      for (const raw of incomingRes) {
        seqIdx++;
        const rawSrcId = str(crmCore.extractSourceReservationId(raw) || raw?.id);
        let rawResNum = '';
        try {
          rawResNum = str(extractSyncReservationNumber(raw));
          if (!rawResNum) {
            failedRecords.push({
              identifier: rawSrcId || `row#${seqIdx}`,
              sourceReservationId: rawSrcId || undefined,
              entityType: 'reservation',
              stage: 'normalize',
              reason: 'MISSING_RESERVATION_NUMBER'
            });
            continue;
          }
          const resolved = resolveExistingAndTargetNum(raw);
          const srcId = resolved.srcId;
          const existing = resolved.existing;
          const targetResNum = resolved.targetResNum;

          // Mode 1: update_existing_only -> never insert reservations that do not already exist in CRM DB
          if (!existing && autoSyncMode === AUTO_SYNC_MODES.UPDATE_EXISTING_ONLY) {
            skippedNewCount++;
            for (const sk of [srcId, normLookupKey(srcId), rawResNum, normLookupKey(rawResNum), targetResNum, normLookupKey(targetResNum)]) {
              if (sk) skippedNewKeys.add(sk);
            }
            continue;
          }

          if (existing && existing.reservationNumber && existing.reservationNumber !== targetResNum && !existingByNumber.has(targetResNum) && !existingByNumber.has(normLookupKey(targetResNum))) {
            const renamed = await runWithSavepoint(
              tx,
              `pre_rename_${seqIdx}`,
              async () => {
                await tx.query(
                  `UPDATE reservations SET reservation_number = $2 WHERE id = $1`,
                  [existing.id, targetResNum]
                );
                return true;
              },
              false
            );
            if (renamed) {
              existingByNumber.delete(existing.reservationNumber);
              existingByNumber.delete(normLookupKey(existing.reservationNumber));
              existing.reservationNumber = targetResNum;
              existingByNumber.set(targetResNum, existing);
              existingByNumber.set(normLookupKey(targetResNum), existing);
            }
          }

          // Phase 6: Prevent stale older source snapshot from overwriting newer DB reservation
          const incomingSrcTs = extractSourceUpdatedTimestampMs(raw);
          const existingSrcTs = existing?.sourceUpdatedAt ? Date.parse(String(existing.sourceUpdatedAt)) : NaN;
          if (incomingSrcTs !== null && Number.isFinite(existingSrcTs) && existingSrcTs > 0 && incomingSrcTs < existingSrcTs) {
            staleSkippedCount++;
            if (existing?.reservationNumber) successfullyPersistedRes.add(str(existing.reservationNumber));
            if (targetResNum) successfullyPersistedRes.add(str(targetResNum));
            continue;
          }
          const seenExtNums = new Set<string>();
          const relExts: any[] = [];
          for (const candidate of [
            ...(extsByResKey.get(rawResNum) || []),
            ...(targetResNum !== rawResNum ? (extsByResKey.get(targetResNum) || []) : []),
            ...(srcId && srcId !== rawResNum ? (extsByResKey.get(srcId) || []) : [])
          ]) {
            if (candidate?.extensionNumber && !seenExtNums.has(candidate.extensionNumber)) {
              seenExtNums.add(candidate.extensionNumber);
              relExts.push(candidate);
            }
          }

          const { record, followUpHistoryEntry } = normalizeIncomingReservation(raw, existing, relExts, actor, startedAt, seqIdx);
          if (targetResNum && targetResNum !== record.reservationNumber) {
            record.reservationNumber = targetResNum;
            if (!existing) {
              record.id = ensureUniqueResId(`RES_${targetResNum.replace(/[^A-Za-z0-9_-]/g, '')}`, null, srcId);
            }
          } else if (!existing) {
            const ownerOfId = existingById.get(record.id);
            if ((ownerOfId && normLookupKey(ownerOfId.sourceReservationId) !== normLookupKey(srcId)) || knownDbResIds.has(record.id)) {
              const dupOwnerInBatch = Array.from(resDedupMap.values()).find((x) => x.id === record.id && normLookupKey(x.sourceReservationId) !== normLookupKey(srcId));
              if (ownerOfId || dupOwnerInBatch) {
                record.id = ensureUniqueResId(record.id, null, srcId);
              }
            }
          }

          if (!record.reservationNumber) {
            failedRecords.push({
              identifier: srcId || `row#${seqIdx}`,
              sourceReservationId: srcId || undefined,
              entityType: 'reservation',
              stage: 'normalize',
              reason: 'NORMALIZED_EMPTY_RESERVATION_NUMBER'
            });
            continue;
          }

          const dupExisting = resDedupMap.get(record.reservationNumber);
          if (dupExisting) {
            const dupSrc = normLookupKey(dupExisting.sourceReservationId);
            const curSrc = normLookupKey(record.sourceReservationId);
            if (dupSrc && curSrc && dupSrc !== curSrc) {
              let disambigNum = `${record.reservationNumber}-${curSrc}`;
              let attemptIdx = 1;
              while (resDedupMap.has(disambigNum) && normLookupKey(resDedupMap.get(disambigNum)?.sourceReservationId) !== curSrc) {
                attemptIdx++;
                disambigNum = `${record.reservationNumber}-${curSrc}-${attemptIdx}`;
              }
              record.reservationNumber = disambigNum;
              record.id = ensureUniqueResId(`RES_${disambigNum.replace(/[^A-Za-z0-9_-]/g, '')}`, existing?.id, curSrc);
              knownDbResIds.add(record.id);
              resIdByRef.set(curSrc, record.id);
              resIdByRef.set(disambigNum, record.id);
              resDedupMap.set(disambigNum, record);
            } else {
              duplicateHandledCount++;
              const recExtCode = crmCore.extractReservationStatusCode(record, false);
              if (!crmCore.isExplicitActiveStatusToken(recExtCode)) {
                if (dupExisting.isSourceCancelled === true) {
                  record.isSourceCancelled = true;
                  record.isSourceRejected = false;
                } else if (dupExisting.isSourceRejected === true && record.isSourceCancelled !== true) {
                  record.isSourceRejected = true;
                }
              }
              resDedupMap.set(record.reservationNumber, record);
            }
          } else {
            knownDbResIds.add(record.id);
            resDedupMap.set(record.reservationNumber, record);
          }

          if (followUpHistoryEntry) {
            followUpHistoryEntry.reservationId = record.id;
            followUpHistoryEntry.reservationNumber = record.reservationNumber;
            historyBatch.push(followUpHistoryEntry);
          }
        } catch (recErr: any) {
          failedRecords.push({
            identifier: rawSrcId || rawResNum || `row#${seqIdx}`,
            sourceReservationId: rawSrcId || undefined,
            reservationNumber: rawResNum || undefined,
            entityType: 'reservation',
            stage: 'normalize',
            reason: String(recErr?.message || 'NORMALIZE_ERROR').slice(0, 240)
          });
        }
      }

      reservationBatch = Array.from(resDedupMap.values());
      const unchangedSet = new Set<string>();
      const skipIdenticalUpdates =
        autoSyncMode === AUTO_SYNC_MODES.UPDATE_EXISTING_ONLY || payload?.skipUnchangedExisting === true;
      upsertBatch = [];
      for (const r of reservationBatch) {
        const existingMatch =
          existingById.get(r.id) ||
          existingByNumber.get(r.reservationNumber) ||
          (r.sourceReservationId ? existingBySourceId.get(r.sourceReservationId) : undefined);
        if (existingMatch && !hasTrackedReservationChanges(r, existingMatch)) {
          unchangedCount++;
          unchangedSet.add(r.id);
          if (skipIdenticalUpdates) {
            successfullyPersistedRes.add(str(r.reservationNumber));
            continue;
          }
        }
        upsertBatch.push(r);
      }

      const recordCommittedReservationChunk = (savedRows: Record<string, any>[], upsertRows: Array<{ inserted?: boolean }>) => {
        for (const row of upsertRows) {
          if (row?.inserted) importedCount++;
          else updatedCount++;
        }
        for (const r of savedRows) {
          successfullyPersistedRes.add(str(r.reservationNumber));
          const { rawJson: _omitRaw, ...clientRes } = r;
          changedReservations.push(clientRes);
          const prev = existingByNumber.get(r.reservationNumber) || (r.sourceReservationId ? existingBySourceId.get(r.sourceReservationId) : undefined);
          if (hasTrackedReservationChanges(r, prev)) {
            mutatedReservations.push(clientRes);
          }
        }
        if (typeof payload?.onProgress === 'function') {
          try {
            payload.onProgress(successfullyPersistedRes.size, Math.max(upsertBatch.length, 1));
          } catch {
            // Non-fatal UI telemetry callback
          }
        }
      };

      // Chunked UNNEST upserts for Reservations with SAVEPOINT + single-row fallback isolation + safe PK collision retry
      let resChunkIndex = 0;
      for (const chunk of chunkList(upsertBatch, 200)) {
        resChunkIndex++;
        const spChunk = `rg_res_chunk_${resChunkIndex}`;
        await trySavepoint(tx, spChunk);
        try {
          const upsertRes = await execReservationUpsertBatch(tx, chunk);
          await tryReleaseSavepoint(tx, spChunk);
          recordCommittedReservationChunk(chunk, upsertRes.rows);
        } catch {
          await tryRollbackToSavepoint(tx, spChunk);
          for (let rowOffset = 0; rowOffset < chunk.length; rowOffset++) {
            const singleRec = chunk[rowOffset];
            const spRow = `rg_res_row_${resChunkIndex}_${rowOffset}`;
            await trySavepoint(tx, spRow);
            try {
              const singleUpsertRes = await execReservationUpsertBatch(tx, [singleRec]);
              await tryReleaseSavepoint(tx, spRow);
              recordCommittedReservationChunk([singleRec], singleUpsertRes.rows);
            } catch (rowErr: any) {
              await tryRollbackToSavepoint(tx, spRow);
              const errMsg = String(rowErr?.message || 'DB_UPSERT_ERROR');
              let recovered = false;
              if (/reservations_pkey|duplicate key value.*id/i.test(errMsg)) {
                const spRetry = `rg_res_row_retry_${resChunkIndex}_${rowOffset}`;
                await trySavepoint(tx, spRetry);
                try {
                  singleRec.id = generateId('RES');
                  const retryUpsertRes = await execReservationUpsertBatch(tx, [singleRec]);
                  await tryReleaseSavepoint(tx, spRetry);
                  recordCommittedReservationChunk([singleRec], retryUpsertRes.rows);
                  recovered = true;
                } catch {
                  await tryRollbackToSavepoint(tx, spRetry);
                }
              }
              if (!recovered) {
                failedRecords.push({
                  identifier: str(singleRec.sourceReservationId || singleRec.reservationNumber || singleRec.id),
                  sourceReservationId: str(singleRec.sourceReservationId) || undefined,
                  reservationNumber: str(singleRec.reservationNumber) || undefined,
                  entityType: 'reservation',
                  stage: 'upsert',
                  reason: errMsg.slice(0, 240)
                });
              }
            }
          }
        }
      }

      persistedResList = upsertBatch.filter((r) => successfullyPersistedRes.has(str(r.reservationNumber)));
      if (persistedResList.length > 0) {
        await upsertCustomersFromReservationsTx(tx, persistedResList, {
          source: sourceName,
          overwriteProfileFields: false
        });
        for (const r of persistedResList) {
          const prev = existingById.get(r.id) || existingByNumber.get(r.reservationNumber) || (r.sourceReservationId ? existingBySourceId.get(r.sourceReservationId) : undefined);
          const prevWf = str(prev?.createdWorkflowState) as CreatedWorkflowState;
          if (prevWf === 'created' || prevWf === 'claimed') {
            const decision = classifyCreatedApiTransition(r, prevWf, true);
            if (decision.action !== 'noop') {
              await runWithSavepoint(
                tx,
                `created_inc_trans_${successfullyPersistedRes.size}`,
                () => applyCreatedTransitionTx(tx, {
                  reservationId: r.id,
                  decision,
                  apiRaw: r,
                  actor,
                  nowIso: startedAt
                }),
                undefined
              );
            }
          }
        }
      }

      if (payload?.isFullSnapshot === true && reservationBatch.length > 0 && failedRecords.length === 0 && incompleteEndpoints.length === 0) {
        const liveResNums = reservationBatch.map((r) => str(r.reservationNumber)).filter(Boolean);
        if (liveResNums.length > 0) {
          await tx.query(
            `UPDATE reservations SET source_order = NULL, row_version = COALESCE(row_version, 1) + 1
             WHERE source_order IS NOT NULL AND reservation_number <> ALL($1::text[])`,
            [liveResNums]
          );
        }
      }
      if (payload?.isFullSnapshot === true && payload?.cancelledAuthoritativeSynced === true) {
        const canSrcIds = Array.isArray(payload.cancelledSourceIds)
          ? payload.cancelledSourceIds.map((x) => str(x)).filter(Boolean)
          : [];
        if (canSrcIds.length > 0) {
          await tx.query(
            `UPDATE reservations SET is_source_cancelled = FALSE, row_version = COALESCE(row_version, 1) + 1
             WHERE COALESCE(is_source_cancelled, TRUE) <> FALSE
               AND source_reservation_id <> ALL($1::text[])`,
            [canSrcIds]
          );
        }
      }
      if (payload?.isFullSnapshot === true && payload?.rejectedAuthoritativeSynced === true) {
        const rejSrcIds = Array.isArray(payload.rejectedSourceIds)
          ? payload.rejectedSourceIds.map((x) => str(x)).filter(Boolean)
          : [];
        if (rejSrcIds.length > 0) {
          await tx.query(
            `UPDATE reservations SET is_source_rejected = FALSE, row_version = COALESCE(row_version, 1) + 1
             WHERE COALESCE(is_source_rejected, TRUE) <> FALSE
               AND source_reservation_id <> ALL($1::text[])`,
            [rejSrcIds]
          );
        }
      }
    });

    // PHASE 2 TRANSACTION: Extensions Persistence & Parent Linking (isolated so extension errors never roll back committed reservations)
    if (normalizedExts.length > 0 || reservationBatch.length > 0) {
      try {
        await withTransientTransactionRetry(safeExec, async (tx) => {
          // Verify exact existing reservation IDs in PostgreSQL before inserting extensions to eliminate FK violations
          if (normalizedExts.length > 0) {
            const extCandidateIds = Array.from(new Set(
              normalizedExts.map((e) => str(e.reservationId)).filter(Boolean)
            ));
            const extCandidateRefs = Array.from(new Set([
              ...normalizedExts.map((e) => str(e.reservationNumber)),
              ...normalizedExts.map((e) => str(e.sourceReservationId))
            ].filter(Boolean)));
            if (extCandidateIds.length > 0 || extCandidateRefs.length > 0) {
              const verifiedResRows = await tx.query<{ id: string; reservation_number: string; source_reservation_id: string }>(
                `SELECT id, reservation_number, source_reservation_id FROM reservations
                 WHERE id = ANY($1::text[])
                    OR reservation_number = ANY($2::text[])
                    OR source_reservation_id = ANY($2::text[])`,
                [extCandidateIds, extCandidateRefs]
              );
              knownDbResIds.clear();
              for (const vr of verifiedResRows.rows) {
                const vid = str(vr.id);
                if (!vid) continue;
                knownDbResIds.add(vid);
                resIdByRef.set(vid, vid);
                if (str(vr.reservation_number)) resIdByRef.set(str(vr.reservation_number), vid);
                if (str(vr.source_reservation_id)) resIdByRef.set(str(vr.source_reservation_id), vid);
              }
            }
          }

          // Backfill any previously orphaned extensions whose parent reservations arrived in this batch
          if (persistedResList.length > 0) {
            const batchResIds = persistedResList.map((r) => r.id).filter(Boolean);
            if (batchResIds.length > 0) {
              await runWithSavepoint(
                tx,
                'ext_orphan_backfill',
                async () => {
                  await tx.query(
                    `UPDATE extensions e
                     SET reservation_id = r.id
                     FROM reservations r
                     WHERE e.reservation_id IS NULL
                       AND r.id = ANY($1::text[])
                       AND (
                         (e.reservation_number <> '' AND e.reservation_number = r.reservation_number)
                         OR (e.source_reservation_id <> '' AND e.source_reservation_id = r.source_reservation_id)
                       )`,
                    [batchResIds]
                  );
                },
                undefined
              );
            }
          }

          // Filter out extensions whose parent reservation was intentionally skipped in update_existing_only mode
          const extToPersist = autoSyncMode === AUTO_SYNC_MODES.UPDATE_EXISTING_ONLY
            ? normalizedExts.filter((ext) => {
                const resolvedParentId = str(
                  resIdByRef.get(ext.reservationNumber) ||
                  resIdByRef.get(ext.sourceReservationId) ||
                  ext.reservationId
                );
                return Boolean(resolvedParentId && knownDbResIds.has(resolvedParentId));
              })
            : normalizedExts;

          // Chunked UNNEST upserts for Extensions with SAVEPOINT + single-row fallback
          let extChunkIndex = 0;
          for (const extChunk of chunkList(extToPersist, 250)) {
            extChunkIndex++;
            const spExt = `rg_ext_chunk_${extChunkIndex}`;
            await trySavepoint(tx, spExt);
            try {
              await execExtensionUpsertBatch(tx, extChunk, resIdByRef, knownDbResIds);
              await tryReleaseSavepoint(tx, spExt);
              extensionsCount += extChunk.length;
            } catch {
              await tryRollbackToSavepoint(tx, spExt);
              for (let extOffset = 0; extOffset < extChunk.length; extOffset++) {
                const singleExt = extChunk[extOffset];
                const spExtRow = `rg_ext_row_${extChunkIndex}_${extOffset}`;
                await trySavepoint(tx, spExtRow);
                try {
                  await execExtensionUpsertBatch(tx, [singleExt], resIdByRef, knownDbResIds);
                  await tryReleaseSavepoint(tx, spExtRow);
                  extensionsCount++;
                } catch (extRowErr: any) {
                  await tryRollbackToSavepoint(tx, spExtRow);
                  failedRecords.push({
                    identifier: str(singleExt.extensionNumber || singleExt.id),
                    sourceReservationId: str(singleExt.sourceReservationId) || undefined,
                    reservationNumber: str(singleExt.reservationNumber) || undefined,
                    entityType: 'extension',
                    stage: 'upsert',
                    reason: String(extRowErr?.message || 'EXT_UPSERT_ERROR').slice(0, 240)
                  });
                }
              }
            }
          }

          // Recalculate exact extensions_count & has_extensions from extensions rows for all affected reservations
          const touchedResIds = Array.from(
            new Set(
              [
                ...persistedResList.map((r) => str(r.id)),
                ...normalizedExts.map((ext) =>
                  str(resIdByRef.get(ext.reservationNumber) || resIdByRef.get(ext.sourceReservationId) || ext.reservationId)
                )
              ].filter((id) => Boolean(id) && knownDbResIds.has(id))
            )
          );
          if (touchedResIds.length > 0) {
            await recalculateReservationExtensionCounts(tx, touchedResIds);
          } else if (normalizedExts.length > 0) {
            await recalculateReservationExtensionCounts(tx);
          }
        });
      } catch (extTxErr: any) {
        const extErrMsg = String(extTxErr?.message || 'EXTENSION_TX_ERROR').slice(0, 240);
        for (const ext of normalizedExts) {
          failedRecords.push({
            identifier: str(ext.extensionNumber || ext.id),
            sourceReservationId: str(ext.sourceReservationId) || undefined,
            reservationNumber: str(ext.reservationNumber) || undefined,
            entityType: 'extension',
            stage: 'upsert',
            reason: extErrMsg
          });
        }
      }
    }

    // PHASE 3 TRANSACTION: FollowUpHistory + DB Reconciliation + Sync Log & Checkpoints
    await withTransientTransactionRetry(safeExec, async (tx) => {
      const safeHistoryBatch = historyBatch.filter((h) => !h.reservationNumber || successfullyPersistedRes.has(str(h.reservationNumber)));
      for (const hChunk of chunkList(safeHistoryBatch, 250)) {
        await tx.query(
          `INSERT INTO follow_up_history (
             id, follow_up_id, reservation_id, reservation_number, employee_id, employee_name,
             change_type, previous_status, new_status, previous_action, new_action,
             previous_notes, new_notes, changed_at
           )
           SELECT * FROM unnest(
             $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[],
             $7::text[], $8::text[], $9::text[], $10::text[], $11::text[],
             $12::text[], $13::text[], $14::timestamptz[]
           )`,
          [
            hChunk.map((h) => h.id),
            hChunk.map((h) => h.followUpId),
            hChunk.map((h) => h.reservationId),
            hChunk.map((h) => h.reservationNumber),
            hChunk.map((h) => h.employeeId),
            hChunk.map((h) => h.employeeName),
            hChunk.map((h) => h.changeType),
            hChunk.map((h) => h.previousStatus),
            hChunk.map((h) => h.newStatus),
            hChunk.map((h) => h.previousAction),
            hChunk.map((h) => h.newAction),
            hChunk.map((h) => h.previousNotes),
            hChunk.map((h) => h.newNotes),
            hChunk.map((h) => h.changedAt)
          ]
        );
      }

      if (payload?.isIncrementalChunk === true) {
        const chunkFinishedAt = new Date().toISOString();
        const chunkClean = failedRecords.length === 0;
        const maxChunkUpdatedMs = reservationBatch.reduce((maxMs, r) => {
          const ms = r.sourceUpdatedAt ? Date.parse(String(r.sourceUpdatedAt)) : NaN;
          return Number.isFinite(ms) && ms > maxMs ? ms : maxMs;
        }, 0);
        const chunkCursorUpdatedIso = chunkClean && maxChunkUpdatedMs > 0
          ? new Date(maxChunkUpdatedMs).toISOString()
          : str(payload?.lastUpdatedAtCursor);
        await upsertSyncCheckpointSafe(
          tx,
          sourceName,
          chunkClean ? 'running' : 'partial',
          successfullyPersistedRes.size + extensionsCount,
          chunkClean ? '' : `CHUNK_FAILED_${failedRecords.length}`,
          {
            syncMode: str(payload?.syncMode || 'initial'),
            batchSize: num(payload?.batchSize, DEFAULT_SYNC_BATCH_SIZE),
            batchNumber: num(payload?.batchNumber, 1),
            chunkImportedCount: importedCount,
            chunkUpdatedCount: updatedCount,
            chunkSkippedCount: num(payload?.skippedCount, 0) + staleSkippedCount,
            chunkFailedCount: failedRecords.length,
            chunkCommittedAt: chunkFinishedAt
          },
          chunkClean ? str(payload?.cursor || '') : '',
          {
            entityType: str(payload?.entityType || 'reservations'),
            lastUpdatedAtCursor: chunkClean ? chunkCursorUpdatedIso : '',
            runId: str(payload?.runId),
            lastPage: chunkClean ? num(payload?.lastPage, pagesFetched) : undefined,
            processedCount: reservationBatch.length + staleSkippedCount,
            insertedCount: importedCount,
            updatedCount,
            skippedCount: num(payload?.skippedCount, 0) + staleSkippedCount,
            errorCount: failedRecords.length
          }
        );
        return { missingNationalIdCount: 0, missingNationalIdReservations: [], isChunkCommit: true };
      }

      // Post-upsert DB reconciliation check across all expected source bookings
      const verifyNums = Array.from(new Set(reservationBatch.map((r) => str(r.reservationNumber)).filter(Boolean)));
      const verifySrcIds = Array.from(new Set([
        ...reservationBatch.map((r) => str(r.sourceReservationId || r.reservationNumber)),
        ...backfillFailedIds,
        ...expectedSourceIds
      ].filter(Boolean)));

      const verifiedNums = new Set<string>();
      const verifiedSrcIds = new Set<string>();
      if (verifyNums.length > 0 || verifySrcIds.length > 0) {
        const dbCheck = await tx.query<{ reservation_number: string; source_reservation_id: string }>(
          `SELECT reservation_number, source_reservation_id
           FROM reservations
           WHERE reservation_number = ANY($1::text[])
              OR source_reservation_id = ANY($2::text[])
              OR reservation_number = ANY($2::text[])`,
          [verifyNums, verifySrcIds]
        );
        for (const row of dbCheck.rows) {
          const rn = str(row.reservation_number);
          const sid = str(row.source_reservation_id);
          if (rn) {
            verifiedNums.add(rn);
            verifiedNums.add(normLookupKey(rn));
          }
          if (sid) {
            verifiedSrcIds.add(sid);
            verifiedSrcIds.add(normLookupKey(sid));
          }
        }
      }

      const dbCountRes = await runWithSavepoint(
        tx,
        'res_total_count',
        () => tx.query<{ cnt: number }>(`SELECT COUNT(*)::int AS cnt FROM reservations`),
        { rows: [{ cnt: verifiedNums.size }], rowCount: 1 }
      );
      dbTotalReservations = num(dbCountRes.rows?.[0]?.cnt, verifiedNums.size);

      const missingSet = new Set<string>();
      const excludedSrcSet = new Set(excludedSourceIds.map((id) => normLookupKey(id)));
      for (const r of reservationBatch) {
        const rn = str(r.reservationNumber);
        const sid = str(r.sourceReservationId || rn);
        if (
          skippedNewKeys.has(sid) ||
          skippedNewKeys.has(normLookupKey(sid)) ||
          skippedNewKeys.has(rn) ||
          skippedNewKeys.has(normLookupKey(rn))
        ) {
          continue;
        }
        if (!verifiedNums.has(rn) && !verifiedSrcIds.has(sid) && !verifiedSrcIds.has(normLookupKey(sid))) {
          missingSet.add(sid || rn);
        }
      }
      for (const esid of expectedSourceIds) {
        const cleanEsid = normLookupKey(esid);
        if (excludedSrcSet.has(cleanEsid)) continue;
        if (skippedNewKeys.has(esid) || skippedNewKeys.has(cleanEsid)) continue;
        if (!verifiedSrcIds.has(esid) && !verifiedSrcIds.has(cleanEsid) && !verifiedNums.has(esid) && !verifiedNums.has(cleanEsid)) {
          missingSet.add(esid);
        }
      }
      for (const fr of failedRecords) {
        if (fr.entityType === 'reservation' || fr.entityType === 'backfill') {
          const sid = str(fr.sourceReservationId || fr.reservationNumber || fr.identifier);
          const rn = str(fr.reservationNumber);
          if (sid && !verifiedSrcIds.has(sid) && !verifiedSrcIds.has(normLookupKey(sid)) && (!rn || !verifiedNums.has(rn))) {
            missingSet.add(sid);
          }
        }
      }
      missingSourceIds = Array.from(missingSet);

      const rowIsEligible = (row: any) =>
        crmCore.classifyReservationLifecycle({
          originalStatusCode: row.original_status_code ?? row.originalStatusCode,
          originalStatusAr: row.original_status_ar ?? row.originalStatusAr,
          internalStatus: row.internal_status ?? row.internalStatus,
          isSourceCancelled: row.is_source_cancelled ?? row.isSourceCancelled,
          isSourceRejected: row.is_source_rejected ?? row.isSourceRejected,
          rejectedAt: row.rejected_at ?? row.rejectedAt,
          cancelledAt: row.cancelled_at ?? row.cancelledAt
        }) === 'active';

      const batchActiveCount = reservationBatch.filter((r) => {
        const rn = str(r.reservationNumber);
        const sid = str(r.sourceReservationId || rn);
        if (
          skippedNewKeys.has(sid) ||
          skippedNewKeys.has(normLookupKey(sid)) ||
          skippedNewKeys.has(rn) ||
          skippedNewKeys.has(normLookupKey(rn))
        ) {
          return false;
        }
        return rowIsEligible(r);
      }).length;
      const effectiveExpectedEligSourceList = (expectedEligibleSourceIds.length > 0
        ? expectedEligibleSourceIds
        : reservationBatch
            .filter(rowIsEligible)
            .map((r) => str(r.sourceReservationId || r.reservationNumber))
            .filter(Boolean)
      ).filter((esid) => {
        const clean = normLookupKey(esid);
        return !excludedSrcSet.has(clean) && !skippedNewKeys.has(esid) && !skippedNewKeys.has(clean);
      });

      const sourceEligibleCount =
        autoSyncMode === AUTO_SYNC_MODES.UPDATE_EXISTING_ONLY
          ? (expectedEligibleSourceIds.length > 0 || skippedNewKeys.size > 0
              ? effectiveExpectedEligSourceList.length
              : batchActiveCount)
          : (payload?.sourceEligibleCount !== undefined
              ? num(payload.sourceEligibleCount, 0)
              : (expectedEligibleSourceIds.length > 0 ? expectedEligibleSourceIds.length : batchActiveCount));

      let dbEligibleCount = 0;
      let missingEligibleIds: string[] = [];
      let extraEligibleDbIds: string[] = [];
      let eligibleCountGap = 0;

      if (payload?.isFullSnapshot === true) {
        const spElig = 'rg_elig_verify';
        await trySavepoint(tx, spElig);
        let dbLifecycleRows: any[] = [];
        try {
          if (dbTotalReservations > 5000) {
            let lastId = '';
            for (let pageIdx = 0; pageIdx < 200; pageIdx++) {
              const pageRes = await tx.query(
                `SELECT id, reservation_number, source_reservation_id, original_status_code, original_status_ar, internal_status, is_source_cancelled, is_source_rejected, rejected_at, cancelled_at
                 FROM reservations
                 WHERE id > $1
                 ORDER BY id ASC
                 LIMIT 5000`,
                [lastId]
              );
              const pageRows = Array.isArray(pageRes?.rows) ? pageRes.rows : [];
              if (pageRows.length === 0) break;
              dbLifecycleRows.push(...pageRows);
              lastId = str(pageRows[pageRows.length - 1]?.id);
              if (pageRows.length < 5000 || !lastId) break;
            }
            await tryReleaseSavepoint(tx, spElig);
          } else {
            const elRes = await tx.query(
              `SELECT id, reservation_number, source_reservation_id, original_status_code, original_status_ar, internal_status, is_source_cancelled, is_source_rejected, rejected_at, cancelled_at FROM reservations`
            );
            await tryReleaseSavepoint(tx, spElig);
            dbLifecycleRows = Array.isArray(elRes?.rows) ? elRes.rows : [];
          }
        } catch {
          await tryRollbackToSavepoint(tx, spElig);
        }
        if (dbLifecycleRows.length === 0 && (dbTotalReservations > 0 || reservationBatch.length > 0)) {
          const spEligStar = 'rg_elig_verify_star';
          await trySavepoint(tx, spEligStar);
          try {
            const starRes = await tx.query(`SELECT * FROM reservations`);
            await tryReleaseSavepoint(tx, spEligStar);
            if (Array.isArray(starRes?.rows) && starRes.rows.length > 0) {
              dbLifecycleRows = starRes.rows;
            }
          } catch {
            await tryRollbackToSavepoint(tx, spEligStar);
          }
        }
        const effectiveDbRows = dbLifecycleRows.length > 0
          ? dbLifecycleRows
          : reservationBatch.filter((r) => {
              const rn = str(r.reservationNumber);
              const sid = str(r.sourceReservationId || rn);
              return verifiedNums.has(rn) || verifiedSrcIds.has(sid) || verifiedSrcIds.has(normLookupKey(sid));
            });
        const dbEligibleRows = effectiveDbRows.filter(rowIsEligible);
        dbEligibleCount = dbEligibleRows.length;
        const dbEligibleKeySet = new Set<string>();
        for (const r of dbEligibleRows) {
          const sid = str(r.source_reservation_id ?? r.sourceReservationId);
          const rn = str(r.reservation_number ?? r.reservationNumber);
          if (sid) {
            dbEligibleKeySet.add(sid);
            dbEligibleKeySet.add(normLookupKey(sid));
          }
          if (rn) {
            dbEligibleKeySet.add(rn);
            dbEligibleKeySet.add(normLookupKey(rn));
          }
        }
        const expectedEligSourceList = effectiveExpectedEligSourceList;
        missingEligibleIds = expectedEligSourceList.filter((esid) => {
          const clean = normLookupKey(esid);
          if (excludedSrcSet.has(clean)) return false;
          return !dbEligibleKeySet.has(esid) && !dbEligibleKeySet.has(clean);
        });
        if (!payload?.appliedRange?.hasCustomRange && autoSyncMode !== AUTO_SYNC_MODES.UPDATE_EXISTING_ONLY) {
          const expectedEligKeySet = new Set<string>();
          for (const esid of expectedEligSourceList) {
            expectedEligKeySet.add(esid);
            expectedEligKeySet.add(normLookupKey(esid));
          }
          extraEligibleDbIds = dbEligibleRows
            .map((r) => str(r.source_reservation_id ?? r.sourceReservationId ?? r.reservation_number ?? r.reservationNumber))
            .filter((k) => k && !expectedEligKeySet.has(k) && !expectedEligKeySet.has(normLookupKey(k)));
          eligibleCountGap = Math.max(Math.abs(sourceEligibleCount - dbEligibleCount), missingEligibleIds.length);
        } else {
          eligibleCountGap = missingEligibleIds.length;
        }
      } else {
        const verifiedBatchActive = reservationBatch.filter((r) => {
          if (!rowIsEligible(r)) return false;
          const rn = str(r.reservationNumber);
          const sid = str(r.sourceReservationId || rn);
          return verifiedNums.has(rn) || verifiedSrcIds.has(sid) || verifiedSrcIds.has(normLookupKey(sid));
        });
        dbEligibleCount = verifiedBatchActive.length;
        eligibleCountGap = Math.max(0, batchActiveCount - dbEligibleCount);
      }

      sourceEligibleCountOut = autoSyncMode === AUTO_SYNC_MODES.UPDATE_EXISTING_ONLY ? effectiveExpectedEligSourceList.length : sourceEligibleCount;
      dbEligibleCountOut = dbEligibleCount;
      eligibleCountGapOut = eligibleCountGap;
      missingEligibleIdsOut = missingEligibleIds;
      extraEligibleDbIdsOut = extraEligibleDbIds;

      const savedOrUpdatedCount = importedCount + updatedCount;
      const excludedCnt = num(payload?.excludedFilteredCount, excludedSourceIds.length);
      const rangeCnt = num(payload?.rangeFilteredCount, 0);
      const dedupeCollapsedCnt = Math.max(0, num((payload as any)?.dedupeCollapsedCount, 0));
      const resDupPageCnt = Math.max(0, num((payload as any)?.resNonProbeDuplicatesSkipped, 0));
      const totalInSource = num(
        payload?.totalInSource,
        reservationBatch.length + skippedNewCount + failedRecords.filter((f) => f.entityType !== 'extension').length
      );
      const streamCommittedCnt = Math.max(0, num((payload as any)?.streamCommittedCount, 0));
      unfetchedSourceGap = (!payload?.isRetryPass && payload?.totalInSource !== undefined)
        ? Math.max(0, totalInSource - (reservationBatch.length + skippedNewCount + streamCommittedCnt + backfillFailedIds.length + excludedCnt + rangeCnt + dedupeCollapsedCnt + resDupPageCnt))
        : 0;

      const syncComplete =
        failedRecords.length === 0 &&
        missingSourceIds.length === 0 &&
        incompleteEndpoints.length === 0 &&
        backfillFailedIds.length === 0 &&
        unfetchedSourceGap === 0 &&
        missingEligibleIds.length === 0 &&
        eligibleCountGap === 0;
      syncCompleteOut = syncComplete;
      const finalStatus: 'success' | 'partial' = syncComplete ? 'success' : 'partial';

      const summaryParts: string[] = [];
      if (failedRecords.length > 0) summaryParts.push(`فشل حفظ/معالجة ${failedRecords.length} سجل`);
      if (missingSourceIds.length > 0) summaryParts.push(`سجلات مفقودة بعد التحقق: ${missingSourceIds.length} (${missingSourceIds.slice(0, 8).join(', ')})`);
      if (eligibleCountGap > 0 || missingEligibleIds.length > 0) summaryParts.push(`فرق المستحقة (المصدر ${sourceEligibleCount} / CRM ${dbEligibleCount}): ${eligibleCountGap}${missingEligibleIds.length ? ` [${missingEligibleIds.slice(0, 8).join(', ')}]` : ''}`);
      if (unfetchedSourceGap > 0) summaryParts.push(`نقص غير مجلوب من المصدر: ${unfetchedSourceGap}`);
      if (incompleteEndpoints.length > 0) summaryParts.push(`واجهات غير مكتملة: ${incompleteEndpoints.join(' | ')}`);
      const statusMessage = syncComplete ? '' : summaryParts.join(' · ').slice(0, 500);

      lastSyncBatchMutatedAt = Date.now();

      const finishedAt = new Date().toISOString();
      const durationMs = Date.now() - startMs;

      await tx.query(
        `INSERT INTO sync_log (
           id, triggered_by_id, triggered_by_name, status, imported_count, updated_count,
           extensions_count, pages_fetched, error_message, duration_ms, started_at, finished_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz,$12::timestamptz)`,
        [
          syncId, actor.id, actor.name, finalStatus, importedCount, updatedCount,
          extensionsCount, pagesFetched, statusMessage, durationMs, startedAt, finishedAt
        ]
      );
      await runWithSavepoint(
        tx,
        'sync_log_telemetry_ext',
        async () => {
          await tx.query(
            `UPDATE sync_log
             SET run_id = $2,
                 api_response_ms = $3,
                 db_processing_ms = $4,
                 failed_count = $5,
                 retry_count = $6,
                 remaining_count = $7,
                 cancelled = FALSE
             WHERE id = $1`,
            [
              syncId,
              str((payload as any)?.runId),
              Math.max(0, Math.round(num((payload as any)?.apiResponseMs, 0))),
              durationMs,
              failedRecords.length,
              Math.max(0, Math.round(num((payload as any)?.retryCount, 0))),
              Math.max(0, Math.round(num((payload as any)?.remainingCount, 0)))
            ]
          );
          await tx.query(
            `UPDATE sync_log
             SET sync_mode = $2,
                 unchanged_count = $3,
                 canonical_status = $4
             WHERE id = $1`,
            [syncId, autoSyncMode, unchangedCount, syncComplete ? 'Completed' : 'Partial']
          ).catch(() => undefined);
        },
        undefined
      );

      const missingIdResNums = reservationBatch
        .filter((r) => !str(r.customerIdNumber))
        .map((r) => str(r.reservationNumber))
        .filter(Boolean);
      const missingNationalIdCount = missingIdResNums.length;
      const missingNationalIdReservations = missingIdResNums.slice(0, 20);

      reconciliationOut = {
        totalInSource,
        fetchedCount: incomingRes.length,
        uniqueSourceCount: reservationBatch.length,
        savedOrUpdatedCount,
        importedCount,
        updatedCount,
        unchangedCount,
        skippedNewCount,
        dbTotalReservations,
        sourceEligibleCount: sourceEligibleCountOut,
        dbEligibleCount,
        eligibleCountGap,
        missingEligibleIds: missingEligibleIds.slice(0, 100),
        extraEligibleDbIds: extraEligibleDbIds.slice(0, 100),
        duplicateHandledCount,
        excludedFilteredCount: excludedCnt,
        excludedSourceIds: excludedSourceIds.slice(0, 100),
        rangeFilteredCount: rangeCnt,
        failedCount: failedRecords.length,
        failedRecords: failedRecords.slice(0, 100),
        missingLocalCount: missingSourceIds.length,
        missingSourceIds: missingSourceIds.slice(0, 100),
        incompleteEndpoints,
        backfillFailedIds: backfillFailedIds.slice(0, 100),
        unfetchedSourceGap,
        syncComplete,
        verifiedAt: finishedAt
      };

      await tx.query(
        `INSERT INTO sync_checkpoints (
           source, last_sync_at, last_successful_at, last_cursor, last_batch_count,
           last_status, last_error, meta, updated_at
         ) VALUES ($1,$2::timestamptz,$3::timestamptz,$4,$5,$6,$7,$8::jsonb,$2::timestamptz)
         ON CONFLICT (source) DO UPDATE SET
           last_sync_at = GREATEST(COALESCE(sync_checkpoints.last_sync_at, EXCLUDED.last_sync_at), EXCLUDED.last_sync_at),
           last_successful_at = COALESCE(GREATEST(sync_checkpoints.last_successful_at, EXCLUDED.last_successful_at), EXCLUDED.last_successful_at, sync_checkpoints.last_successful_at),
           last_cursor = CASE WHEN EXCLUDED.last_status IN ('ok', 'success') THEN COALESCE(NULLIF(EXCLUDED.last_cursor, ''), sync_checkpoints.last_cursor) ELSE sync_checkpoints.last_cursor END,
           last_batch_count = EXCLUDED.last_batch_count,
           last_status = EXCLUDED.last_status,
           last_error = EXCLUDED.last_error,
           meta = COALESCE(sync_checkpoints.meta, '{}'::jsonb) || EXCLUDED.meta,
           updated_at = EXCLUDED.updated_at`,
        [
          sourceName,
          finishedAt,
          syncComplete ? finishedAt : null,
          syncComplete ? str(payload?.cursor || '') : '',
          savedOrUpdatedCount + extensionsCount,
          finalStatus,
          statusMessage,
          JSON.stringify({
            appliedRange: payload?.appliedRange || null,
            importedCount,
            updatedCount,
            extensionsCount,
            totalInSource,
            fetchedCount: incomingRes.length,
            savedOrUpdatedCount,
            dbTotalReservations,
            sourceEligibleCount: sourceEligibleCountOut,
            dbEligibleCount,
            eligibleCountGap,
            missingEligibleIds: missingEligibleIds.slice(0, 100),
            extraEligibleDbIds: extraEligibleDbIds.slice(0, 100),
            duplicateHandledCount,
            excludedFilteredCount: excludedCnt,
            excludedSourceIds: excludedSourceIds.slice(0, 100),
            rangeFilteredCount: rangeCnt,
            skippedCount: num(payload?.skippedCount, 0) + staleSkippedCount,
            pageSize: num((payload as any)?.pageSize, 0) || undefined,
            failedCount: failedRecords.length,
            failedRecords: failedRecords.slice(0, 100),
            missingLocalCount: missingSourceIds.length,
            missingSourceIds: missingSourceIds.slice(0, 100),
            incompleteEndpoints,
            backfillFailedIds: backfillFailedIds.slice(0, 100),
            unfetchedSourceGap,
            syncComplete,
            sourceBreakdown: payload?.sourceBreakdown || null,
            missingNationalIdCount,
            missingNationalIdReservations
          })
        ]
      );

      const finalMaxUpdatedMs = reservationBatch.reduce((maxMs, r) => {
        const ms = r.sourceUpdatedAt ? Date.parse(String(r.sourceUpdatedAt)) : NaN;
        return Number.isFinite(ms) && ms > maxMs ? ms : maxMs;
      }, 0);
      const nextUpdatedAtCursorIso = syncComplete && finalMaxUpdatedMs > 0
        ? new Date(finalMaxUpdatedMs).toISOString()
        : (syncComplete ? (str(payload?.lastUpdatedAtCursor) || finishedAt) : null);
      await runWithSavepoint(
        tx,
        'sync_checkpoints_phase4_ext',
        async () => {
          await tx.query(
            `UPDATE sync_checkpoints
             SET entity_type = COALESCE(NULLIF($2::text, ''), entity_type, 'reservations'),
                 last_updated_at_cursor = CASE
                   WHEN $3::timestamptz IS NOT NULL AND (last_updated_at_cursor IS NULL OR $3::timestamptz >= last_updated_at_cursor)
                     THEN $3::timestamptz
                   ELSE last_updated_at_cursor
                 END,
                 last_run_id = COALESCE(NULLIF($4::text, ''), last_run_id),
                 last_page = CASE WHEN $5::boolean AND $6::int >= 0 THEN $6::int ELSE last_page END,
                 processed_count = GREATEST(0, $7::int),
                 inserted_count = GREATEST(0, $8::int),
                 updated_count = GREATEST(0, $9::int),
                 skipped_count = GREATEST(0, $10::int),
                 error_count = GREATEST(0, $11::int)
             WHERE source = $1::text`,
            [
              sourceName,
              str(payload?.entityType || 'reservations'),
              nextUpdatedAtCursorIso,
              str(payload?.runId),
              syncComplete,
              num(payload?.lastPage, pagesFetched),
              reservationBatch.length + staleSkippedCount + num(payload?.streamCommittedCount, 0),
              importedCount,
              updatedCount,
              num(payload?.skippedCount, 0) + staleSkippedCount,
              failedRecords.length
            ]
          );
        },
        undefined
      );

      if (actor.id !== 'SYSTEM' || (savedOrUpdatedCount + extensionsCount) > 0 || !syncComplete) {
        await tx.query(
          `INSERT INTO activity_log (
             id, user_id, user_name, user_role, action_type, entity_type, entity_id,
             details, log_date, log_time, created_at
           ) VALUES ($1,$2,$3,$4,'مزامنة سحابية','Sync',$5,$6,$7,$8,$9::timestamptz)`,
          [
            generateId('ACT'),
            actor.id,
            actor.name,
            actor.role || 'system',
            syncId,
            syncComplete
              ? `استيراد ${importedCount}، تحديث ${updatedCount}، تمديدات ${extensionsCount}`
              : `مزامنة غير مكتملة: استيراد ${importedCount}، تحديث ${updatedCount}، مفقود ${missingSourceIds.length}، فرق المستحقة ${eligibleCountGap}، فاشل ${failedRecords.length}${unfetchedSourceGap ? `، فجوة مصدر ${unfetchedSourceGap}` : ''}`,
            finishedAt.slice(0, 10),
            finishedAt.slice(11, 19),
            finishedAt
          ]
        );
      }

      return { missingNationalIdCount, missingNationalIdReservations, isChunkCommit: false };
    });

    if (payload?.isIncrementalChunk === true) {
      const chunkFinishedAt = new Date().toISOString();
      if (importedCount > 0 || updatedCount > 0 || extensionsCount > 0) {
        const chunkVersion = await invalidateAndBumpVersion(
          executor,
          ['reservations', 'todayRadar', 'customers', 'dashboard', 'reports', 'sync'],
          true
        ).catch(() => 0);
        const chunkDeltaEvent = {
          type: 'delta' as const,
          action: 'ingestSyncChunk',
          scopes: ['reservations', 'todayRadar', 'customers', 'dashboard', 'reports', 'sync'],
          entityIds: changedReservations.map((r: any) => str(r?.id)).filter(Boolean).slice(0, 50),
          actorId: actor.id,
          version: chunkVersion || undefined,
          at: chunkFinishedAt
        };
        broadcastCrmEvent(chunkDeltaEvent);
        await publishPgNotify(executor, chunkDeltaEvent).catch(() => undefined);
      }
      const emptyReconciliation: SyncReconciliationReport = {
        totalInSource: incomingRes.length,
        fetchedCount: incomingRes.length,
        uniqueSourceCount: reservationBatch.length,
        savedOrUpdatedCount: importedCount + updatedCount,
        importedCount,
        updatedCount,
        dbTotalReservations: 0,
        sourceEligibleCount: 0,
        dbEligibleCount: 0,
        eligibleCountGap: 0,
        missingEligibleIds: [],
        extraEligibleDbIds: [],
        duplicateHandledCount,
        excludedFilteredCount: 0,
        excludedSourceIds: [],
        rangeFilteredCount: 0,
        failedCount: failedRecords.length,
        failedRecords,
        missingLocalCount: 0,
        missingSourceIds: [],
        incompleteEndpoints,
        backfillFailedIds: [],
        unfetchedSourceGap: 0,
        syncComplete: failedRecords.length === 0,
        verifiedAt: chunkFinishedAt
      };
      return {
        syncId,
        status: failedRecords.length === 0 ? 'success' : 'partial',
        ok: failedRecords.length === 0,
        partial: failedRecords.length > 0,
        syncComplete: failedRecords.length === 0,
        importedCount,
        updatedCount,
        unchangedCount,
        skippedNewCount,
        skippedNewIds: Array.from(skippedNewKeys),
        extensionsCount,
        pagesFetched,
        durationMs: Date.now() - startMs,
        startedAt,
        finishedAt: chunkFinishedAt,
        checkpointAt: chunkFinishedAt,
        changedReservations,
        mutatedReservations,
        fetchedCount: incomingRes.length,
        totalInSource: incomingRes.length,
        savedOrUpdatedCount: importedCount + updatedCount,
        dbTotalReservations: 0,
        sourceEligibleCount: 0,
        dbEligibleCount: 0,
        eligibleCountGap: 0,
        missingEligibleIds: [],
        extraEligibleDbIds: [],
        duplicateHandledCount,
        failedCount: failedRecords.length,
        failedRecords,
        missingLocalCount: 0,
        missingSourceIds: [],
        incompleteEndpoints,
        backfillFailedIds: [],
        unfetchedSourceGap: 0,
        excludedSourceIds: [],
        reconciliation: emptyReconciliation,
        autoSyncMode,
        batchNumber: num(payload?.batchNumber, 1),
        batchSize: num(payload?.batchSize, DEFAULT_SYNC_BATCH_SIZE)
      };
    }

    const finishedAt = new Date().toISOString();
    if (importedCount > 0 || updatedCount > 0 || extensionsCount > 0) {
      const version = await invalidateAndBumpVersion(
        executor,
        ['reservations', 'todayRadar', 'customers', 'dashboard', 'reports', 'employees', 'activity', 'sync'],
        true
      ).catch(() => 0);
      const syncRtEvent = {
        type: 'delta' as const,
        action: 'ingestSyncBatch',
        scopes: ['reservations', 'todayRadar', 'customers', 'dashboard', 'reports', 'employees', 'sync'],
        entityIds: changedReservations.map((r: any) => str(r?.id)).filter(Boolean).slice(0, 50),
        actorId: actor.id,
        version: version || undefined,
        at: finishedAt
      };
      broadcastCrmEvent(syncRtEvent);
      await publishPgNotify(executor, syncRtEvent).catch(() => undefined);
    }
    const missingIdResNumsOut = changedReservations
      .filter((r) => !str(r.customerIdNumber))
      .map((r) => str(r.reservationNumber))
      .filter(Boolean);
    if (missingIdResNumsOut.length > 0 && typeof console !== 'undefined' && typeof console.warn === 'function') {
      console.warn(
        `[RG Sync] Missing customer National ID for ${missingIdResNumsOut.length} reservation(s): ${missingIdResNumsOut.slice(0, 10).join(', ')}`
      );
    }

    const syncComplete = syncCompleteOut;
    const savedOrUpdatedCount = importedCount + updatedCount;
    const totalInSource = num(
      payload?.totalInSource,
      savedOrUpdatedCount + missingSourceIds.length
    );

    const finalReconciliation: SyncReconciliationReport = reconciliationOut || {
      totalInSource,
      fetchedCount: incomingRes.length,
      uniqueSourceCount: savedOrUpdatedCount,
      savedOrUpdatedCount,
      importedCount,
      updatedCount,
      dbTotalReservations,
      sourceEligibleCount: sourceEligibleCountOut,
      dbEligibleCount: dbEligibleCountOut,
      eligibleCountGap: eligibleCountGapOut,
      missingEligibleIds: missingEligibleIdsOut,
      extraEligibleDbIds: extraEligibleDbIdsOut,
      duplicateHandledCount,
      excludedFilteredCount: num(payload?.excludedFilteredCount, excludedSourceIds.length),
      excludedSourceIds,
      rangeFilteredCount: num(payload?.rangeFilteredCount, 0),
      failedCount: failedRecords.length,
      failedRecords,
      missingLocalCount: missingSourceIds.length,
      missingSourceIds,
      incompleteEndpoints,
      backfillFailedIds,
      unfetchedSourceGap,
      syncComplete,
      verifiedAt: finishedAt
    };

    return {
      syncId,
      status: syncComplete ? 'success' : 'partial',
      ok: syncComplete,
      partial: !syncComplete,
      syncComplete,
      importedCount,
      updatedCount,
      unchangedCount,
      skippedNewCount,
      skippedNewIds: Array.from(skippedNewKeys),
      extensionsCount,
      pagesFetched,
      durationMs: Date.now() - startMs,
      startedAt,
      finishedAt,
      checkpointAt: finishedAt,
      appliedRange: payload?.appliedRange,
      changedReservations,
      mutatedReservations,
      fetchedCount: incomingRes.length,
      totalInSource,
      savedOrUpdatedCount,
      dbTotalReservations,
      sourceEligibleCount: sourceEligibleCountOut,
      dbEligibleCount: dbEligibleCountOut,
      eligibleCountGap: eligibleCountGapOut,
      missingEligibleIds: missingEligibleIdsOut,
      extraEligibleDbIds: extraEligibleDbIdsOut,
      duplicateHandledCount,
      failedCount: failedRecords.length,
      failedRecords,
      missingLocalCount: missingSourceIds.length,
      missingSourceIds,
      incompleteEndpoints,
      backfillFailedIds,
      unfetchedSourceGap,
      excludedSourceIds,
      reconciliation: finalReconciliation,
      sourceBreakdown: payload?.sourceBreakdown,
      excludedFilteredCount: num(payload?.excludedFilteredCount, excludedSourceIds.length),
      rangeFilteredCount: num(payload?.rangeFilteredCount, 0),
      autoSyncMode,
      canonicalStatus: syncComplete ? 'Completed' : 'Partial',
      missingNationalIdCount: missingIdResNumsOut.length,
      missingNationalIdReservations: missingIdResNumsOut.slice(0, 20)
    };
  } catch (err: any) {
    const finishedAt = new Date().toISOString();
    await logBackendError(safeExec, 'syncService', 'ingestIncrementalSyncBatch', err, {
      sourceName,
      reservationsCount: incomingRes.length,
      extensionsCount: incomingExt.length
    });
    try {
      await safeExec.query(
        `INSERT INTO sync_log (
           id, triggered_by_id, triggered_by_name, status, imported_count, updated_count,
           extensions_count, pages_fetched, error_message, duration_ms, started_at, finished_at
         ) VALUES ($1,$2,$3,'error',$4,$5,$6,$7,$8,$9,$10::timestamptz,$11::timestamptz)`,
        [
          syncId, actor.id, actor.name, importedCount, updatedCount,
          extensionsCount, pagesFetched, String(err?.message || 'SYNC_ERROR').slice(0, 500),
          Date.now() - startMs, startedAt, finishedAt
        ]
      );
      await safeExec.query(
        `INSERT INTO sync_checkpoints (source, last_sync_at, last_status, last_error, updated_at)
         VALUES ($1,$2::timestamptz,'error',$3,$2::timestamptz)
         ON CONFLICT (source) DO UPDATE SET
           last_sync_at = EXCLUDED.last_sync_at,
           last_status = 'error',
           last_error = EXCLUDED.last_error,
           updated_at = EXCLUDED.updated_at`,
        [sourceName, finishedAt, String(err?.message || 'SYNC_ERROR').slice(0, 500)]
      );
    } catch {
      // ignore secondary log failure
    }
    throw err;
  }
}

// buildRgHttpError is centralized in ./rgApiClient.js and re-exported at top of file.

function buildOutboxIdempotencyKey(
  entityType: string,
  entityId: string,
  action: string,
  payload: Record<string, any>
): string {
  const explicit = str(payload?.idempotencyKey);
  if (explicit) return explicit;
  const serialized = JSON.stringify(payload || {});
  const digest = crypto.createHash('sha256').update(`${entityType}|${entityId}|${action}|${serialized}`).digest('hex').slice(0, 20);
  return `${entityType}:${entityId}:${action}:${digest}`;
}

export const OUTBOX_CANONICAL_STATUSES = ['pending', 'processing', 'retry', 'completed', 'dead_letter'] as const;
export const OUTBOX_DEFAULT_BATCH_SIZE = 8;
export const OUTBOX_MAX_BATCH_SIZE = 10;
export const OUTBOX_DEFAULT_EXECUTION_BUDGET_MS = 26000;
export const OUTBOX_RECEIPT_RESERVE_MS = 4000;
const OUTBOX_HEAVY_PAYLOAD_BYTES_THRESHOLD = 48 * 1024;
const OUTBOX_MAX_RETRY_SUBCHUNK_SIZE = 4;

export function slimOutboxMirrorItemPayload(
  action: string,
  payload: Record<string, any>
): Record<string, any> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return payload;
  }
  const cleanAction = str(action);
  const stripRawKeys = (obj: Record<string, any>): Record<string, any> => {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k === 'rawJson' || k === 'raw_json' || k === '_raw') continue;
      out[k] = v;
    }
    return out;
  };
  if (cleanAction === 'upsertReservation' || cleanAction === 'upsertExtension' || 'rawJson' in payload || 'raw_json' in payload || '_raw' in payload) {
    const slimmed = stripRawKeys(payload);
    if (Array.isArray(slimmed.extensions)) {
      slimmed.extensions = slimmed.extensions.map((ex: any) =>
        ex && typeof ex === 'object' && !Array.isArray(ex) ? stripRawKeys(ex) : ex
      );
    }
    return slimmed;
  }
  return payload;
}

export function computeOutboxBackoffSeconds(retryCount: number, randomVal: number = Math.random()): number {
  const safeCount = Math.max(1, Math.floor(Number(retryCount) || 1));
  const base = Math.min(1800, Math.pow(2, safeCount) * 15);
  const clampedRand = Math.max(0, Math.min(0.9999, Number.isFinite(randomVal) ? randomVal : 0.5));
  const maxJitter = Math.max(5, Math.floor(base * 0.25));
  const jitter = Math.floor(clampedRand * maxJitter);
  return base + jitter;
}

const COALESCEABLE_MIRROR_ACTIONS = new Set([
  'upsertReservation',
  'upsertEmployee',
  'upsertProblem',
  'upsertSetting'
]);

export async function enqueueSheetsMirror(
  client: DbClient,
  entityType: string,
  entityId: string,
  action: string,
  payload: Record<string, any>
): Promise<{ enqueued: boolean; blocked?: boolean; reason?: string; outboxId?: string }> {
  const cleanAction = str(action);
  // Mandatory protection: NEVER auto-enqueue deleteAllReservations or bulk-wipe operations into Google Sheets Outbox
  if (cleanAction === 'deleteAllReservations' || /^bulk.*delete/i.test(cleanAction)) {
    return {
      enqueued: false,
      blocked: true,
      reason: 'BLOCKED_BULK_DELETE: عملية الحذف الشامل محظورة على مرآة Google Sheets لحماية البيانات الاحتياطية.'
    };
  }
  const idempotencyKey = buildOutboxIdempotencyKey(entityType, entityId, cleanAction, payload);
  const outboxId = generateId('MIR');
  const correlationId = str(payload?.correlationId);
  const primaryInserted = await runWithSavepoint(
    client,
    'enqueue_sheets_mirror_full',
    async () => {
      await client.query(
        `INSERT INTO sheets_mirror_outbox (
           id, entity_type, entity_id, action, payload, status, retry_count, next_retry_at, idempotency_key, correlation_id, created_at
         ) VALUES ($1, $2, $3, $4, $5::jsonb, 'pending', 0, NOW(), $6, $7, NOW())
         ON CONFLICT (idempotency_key) WHERE COALESCE(idempotency_key, '') <> ''
         DO UPDATE SET
           payload = EXCLUDED.payload,
           correlation_id = COALESCE(NULLIF(EXCLUDED.correlation_id, ''), sheets_mirror_outbox.correlation_id),
           updated_at = NOW()`,
        [outboxId, entityType, entityId, cleanAction, JSON.stringify(payload || {}), idempotencyKey, correlationId]
      );
      return true;
    },
    false
  );
  if (!primaryInserted) {
    await runWithSavepoint(
      client,
      'enqueue_sheets_mirror_legacy',
      async () => {
        await client.query(
          `INSERT INTO sheets_mirror_outbox (
             id, entity_type, entity_id, action, payload, status, retry_count, next_retry_at, idempotency_key, created_at
           ) VALUES ($1, $2, $3, $4, $5::jsonb, 'pending', 0, NOW(), $6, NOW())
           ON CONFLICT (idempotency_key) WHERE COALESCE(idempotency_key, '') <> ''
           DO UPDATE SET
             payload = EXCLUDED.payload,
             updated_at = NOW()`,
          [outboxId, entityType, entityId, cleanAction, JSON.stringify(payload || {}), idempotencyKey]
        );
      },
      undefined
    );
  }
  if (COALESCEABLE_MIRROR_ACTIONS.has(cleanAction) && str(entityType) && str(entityId)) {
    await runWithSavepoint(
      client,
      'enqueue_sheets_mirror_coalesce',
      async () => {
        await client.query(
          `WITH ranked AS (
             SELECT id,
                    ROW_NUMBER() OVER (
                      ORDER BY COALESCE(updated_at, created_at) DESC, created_at DESC, id DESC
                    ) AS rn
             FROM sheets_mirror_outbox
             WHERE status = 'pending'
               AND COALESCE(retry_count, 0) = 0
               AND locked_at IS NULL
               AND entity_type = $1::text
               AND entity_id = $2::text
               AND action = $3::text
           )
           DELETE FROM sheets_mirror_outbox
           WHERE id IN (SELECT id FROM ranked WHERE rn > 1)`,
          [str(entityType), str(entityId), cleanAction]
        );
      },
      undefined
    );
  }
  return { enqueued: true, outboxId };
}

export async function enqueueSheetsMirrorBatch(
  client: DbClient,
  items: Array<{ entityType: string; entityId: string; action: string; payload: Record<string, any> }>
): Promise<{ enqueuedCount: number; blockedCount: number }> {
  const preFiltered: Array<{
    entityType: string;
    entityId: string;
    action: string;
    payload: Record<string, any>;
    idempotencyKey: string;
    correlationId: string;
  }> = [];
  const coalesceLatestIdx = new Map<string, number>();
  let blockedCount = 0;

  for (const item of items) {
    const cleanAction = str(item.action);
    if (cleanAction === 'deleteAllReservations' || /^bulk.*delete/i.test(cleanAction)) {
      blockedCount++;
      continue;
    }
    const entityType = str(item.entityType);
    const entityId = str(item.entityId);
    const idempotencyKey = buildOutboxIdempotencyKey(entityType, entityId, cleanAction, item.payload);
    const entry = {
      entityType,
      entityId,
      action: cleanAction,
      payload: item.payload || {},
      idempotencyKey,
      correlationId: str(item.payload?.correlationId)
    };
    if (COALESCEABLE_MIRROR_ACTIONS.has(cleanAction) && entityType && entityId) {
      const coalesceKey = `${entityType}|${entityId}|${cleanAction}`;
      if (coalesceLatestIdx.has(coalesceKey)) {
        preFiltered[coalesceLatestIdx.get(coalesceKey)!] = entry;
        continue;
      }
      coalesceLatestIdx.set(coalesceKey, preFiltered.length);
    }
    preFiltered.push(entry);
  }

  const safeRows: Array<{
    id: string;
    entityType: string;
    entityId: string;
    action: string;
    payloadJson: string;
    idempotencyKey: string;
    correlationId: string;
  }> = [];
  const seenKeys = new Set<string>();
  for (const entry of preFiltered) {
    if (seenKeys.has(entry.idempotencyKey)) continue;
    seenKeys.add(entry.idempotencyKey);
    safeRows.push({
      id: generateId('MIR'),
      entityType: entry.entityType,
      entityId: entry.entityId,
      action: entry.action,
      payloadJson: JSON.stringify(entry.payload || {}),
      idempotencyKey: entry.idempotencyKey,
      correlationId: entry.correlationId
    });
  }

  if (safeRows.length === 0) {
    return { enqueuedCount: 0, blockedCount };
  }

  for (const chunk of chunkList(safeRows, 100)) {
    await runWithSavepoint(
      client,
      'enqueue_sheets_mirror_batch',
      async () => {
        await client.query(
          `INSERT INTO sheets_mirror_outbox (
             id, entity_type, entity_id, action, payload, status, retry_count, next_retry_at, idempotency_key, correlation_id, created_at
           )
           SELECT
             r.id, r.entity_type, r.entity_id, r.action, r.payload, 'pending', 0, NOW(), r.idempotency_key, r.correlation_id, NOW()
           FROM unnest(
             $1::text[], $2::text[], $3::text[], $4::text[], $5::jsonb[], $6::text[], $7::text[]
           ) AS r(id, entity_type, entity_id, action, payload, idempotency_key, correlation_id)
           ON CONFLICT (idempotency_key) WHERE COALESCE(idempotency_key, '') <> ''
           DO UPDATE SET
             payload = EXCLUDED.payload,
             correlation_id = COALESCE(NULLIF(EXCLUDED.correlation_id, ''), sheets_mirror_outbox.correlation_id),
             updated_at = NOW()`,
          [
            chunk.map((r) => r.id),
            chunk.map((r) => r.entityType),
            chunk.map((r) => r.entityId),
            chunk.map((r) => r.action),
            chunk.map((r) => r.payloadJson),
            chunk.map((r) => r.idempotencyKey),
            chunk.map((r) => r.correlationId)
          ]
        );
      },
      undefined
    );
    const coalesceChunk = chunk.filter((r) => COALESCEABLE_MIRROR_ACTIONS.has(r.action) && r.entityId);
    if (coalesceChunk.length > 0) {
      await runWithSavepoint(
        client,
        'enqueue_sheets_mirror_batch_coalesce',
        async () => {
          await client.query(
            `WITH ranked AS (
               SELECT id,
                      ROW_NUMBER() OVER (
                        PARTITION BY entity_type, entity_id, action
                        ORDER BY COALESCE(updated_at, created_at) DESC, created_at DESC, id DESC
                      ) AS rn
               FROM sheets_mirror_outbox
               WHERE status = 'pending'
                 AND COALESCE(retry_count, 0) = 0
                 AND locked_at IS NULL
                 AND action = ANY($1::text[])
                 AND entity_id = ANY($2::text[])
             )
             DELETE FROM sheets_mirror_outbox
             WHERE id IN (SELECT id FROM ranked WHERE rn > 1)`,
            [
              Array.from(new Set(coalesceChunk.map((r) => r.action))),
              Array.from(new Set(coalesceChunk.map((r) => r.entityId)))
            ]
          );
        },
        undefined
      );
    }
  }
  return { enqueuedCount: safeRows.length, blockedCount };
}

export interface OutboxErrorClassification {
  permanent: boolean;
  category: 'auth' | 'sheet_frozen' | 'validation' | 'timeout' | 'rate_limit' | 'upstream_5xx' | 'network' | 'unknown';
}

export function classifyOutboxMirrorError(errMessage: unknown, httpStatus = 0): OutboxErrorClassification {
  const msg = String(errMessage || '');
  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    /UNAUTHORIZED|SYNC_API_SECRET|FORBIDDEN|GAS_AUTH_REQUIRED|GAS_FORBIDDEN|HTTP_401|HTTP_403|INVALID_SECRET|غير صالح|غير متطابق|مفتاح المزامنة|accounts\.google\.com|ServiceLogin/i.test(msg)
  ) {
    return { permanent: true, category: 'auth' };
  }
  if (/non-frozen|delete all non-frozen|الصفوف المجمدة|cannot delete all/i.test(msg)) {
    return { permanent: true, category: 'sheet_frozen' };
  }
  if (
    httpStatus === 408 ||
    httpStatus === 504 ||
    /AbortError|TimeoutError|LOCK_TIMEOUT_RECOVERED|operation was aborted|This operation was aborted|timeout|ETIMEDOUT|aborted/i.test(msg)
  ) {
    return { permanent: false, category: 'timeout' };
  }
  if (
    httpStatus === 400 ||
    httpStatus === 404 ||
    httpStatus === 422 ||
    /VALIDATION_ERROR|INVALID_GAS_URL|BLOCKED_BULK_DELETE|QUARANTINED_BULK_DELETE|GAS_NOT_FOUND|HTTP_400|HTTP_404|HTTP_422/i.test(msg)
  ) {
    return { permanent: true, category: 'validation' };
  }
  if (httpStatus === 429 || /RATE_LIMIT|TOO MANY REQUESTS/i.test(msg)) {
    return { permanent: false, category: 'rate_limit' };
  }
  if (httpStatus >= 500 || /GAS HTTP 5\d{2}/i.test(msg)) {
    return { permanent: false, category: 'upstream_5xx' };
  }
  if (/ECONN|ENOTFOUND|FETCH|NETWORK/i.test(msg)) {
    return { permanent: false, category: 'network' };
  }
  return { permanent: false, category: 'unknown' };
}

export interface DetailedOutboxError {
  errorName: string;
  errorMessage: string;
  formattedMessage: string;
  errorStack: string;
  httpStatus: number;
  responseBody: string;
  correlationId: string;
  action: string;
  entityType: string;
  entityId: string;
  timestamp: string;
}

export function extractDetailedOutboxError(
  err: unknown,
  ctx: {
    httpStatus?: number;
    responseBody?: string;
    correlationId?: string;
    action?: string;
    entityType?: string;
    entityId?: string;
    timestamp?: string;
  } = {}
): DetailedOutboxError {
  const timestamp = ctx.timestamp || new Date().toISOString();
  const action = str(ctx.action);
  const entityType = str(ctx.entityType);
  const entityId = str(ctx.entityId);
  const correlationId = str(ctx.correlationId);

  let errorName = 'Error';
  let rawMessage = '';
  let rawStack = '';
  let derivedStatus = Number(ctx.httpStatus || 0);
  let derivedBody = str(ctx.responseBody);

  if (err instanceof Error) {
    errorName = str(err.name) || 'Error';
    rawMessage = str(err.message);
    rawStack = str(err.stack);
    const anyErr = err as any;
    if (!derivedStatus && Number.isFinite(Number(anyErr.httpStatus || anyErr.statusCode || anyErr.status))) {
      derivedStatus = Number(anyErr.httpStatus || anyErr.statusCode || anyErr.status);
    }
    if (!derivedBody && (anyErr.responseBody || anyErr.rawText)) {
      derivedBody = str(anyErr.responseBody || anyErr.rawText);
    }
  } else if (typeof err === 'string') {
    errorName = 'StringError';
    rawMessage = err.trim();
  } else if (err && typeof err === 'object') {
    const anyObj = err as Record<string, any>;
    const explicitName = str(anyObj.name || anyObj.errorName);
    const codeName = typeof anyObj.code === 'string' && !/^\d+$/.test(anyObj.code.trim()) ? str(anyObj.code) : '';
    errorName = explicitName || codeName || 'ObjectError';
    rawMessage = str(anyObj.message || anyObj.error || anyObj.reason);
    rawStack = str(anyObj.stack);
    if (!derivedStatus && Number.isFinite(Number(anyObj.httpStatus || anyObj.statusCode || anyObj.status || anyObj.code))) {
      derivedStatus = Number(anyObj.httpStatus || anyObj.statusCode || anyObj.status || anyObj.code);
    }
    if (!derivedBody && (anyObj.responseBody || anyObj.rawText || anyObj.body)) {
      derivedBody = str(anyObj.responseBody || anyObj.rawText || anyObj.body);
    }
    if (!rawMessage) {
      try {
        rawMessage = JSON.stringify(anyObj);
      } catch {
        rawMessage = Object.prototype.toString.call(anyObj);
      }
    }
  } else if (err === null) {
    errorName = 'NullException';
    rawMessage = `UNSPECIFIED_OUTBOX_ERROR (NON_ERROR_THROWN: null${action ? ` on ${action}` : ''})`;
  } else if (err === undefined) {
    errorName = 'UndefinedException';
    rawMessage = `UNSPECIFIED_OUTBOX_ERROR (NON_ERROR_THROWN: undefined${action ? ` on ${action}` : ''})`;
  } else {
    errorName = typeof err;
    rawMessage = String(err);
  }

  const cleanMsg = redactSensitiveText(rawMessage || `${errorName}: empty failure detail`).slice(0, 320);
  const cleanStack = redactSensitiveText(rawStack).slice(0, 600);
  const cleanBody = redactSensitiveText(derivedBody).slice(0, 500);
  const ctxTags = [
    derivedStatus > 0 ? `HTTP ${derivedStatus}` : '',
    correlationId ? `cid=${correlationId}` : '',
    action ? `action=${action}` : ''
  ].filter(Boolean).join(' · ');

  const prefix = errorName && !cleanMsg.toLowerCase().includes(errorName.toLowerCase()) && errorName !== 'Error' && errorName !== 'StringError'
    ? `${errorName}: `
    : '';
  const formattedMessage = redactSensitiveText(
    `${prefix}${cleanMsg}${ctxTags ? ` [${ctxTags}]` : ''}`
  ).slice(0, 400);

  return {
    errorName,
    errorMessage: cleanMsg,
    formattedMessage: formattedMessage || `${errorName}: mirror dispatch failed`,
    errorStack: cleanStack,
    httpStatus: Number.isFinite(derivedStatus) ? derivedStatus : 0,
    responseBody: cleanBody,
    correlationId,
    action,
    entityType,
    entityId,
    timestamp
  };
}

export interface GasAuthVerificationResult {
  ok: boolean;
  authValid: boolean | null;
  statusCode: number;
  configured: boolean;
  legacyGasScript: boolean;
  networkError?: boolean;
  message: string;
  correlationId?: string;
  diagnostics?: {
    flow?: GasAuthFlowDiagnostics | null;
    gasDiagnostics?: Record<string, any> | null;
    httpStatus?: number;
    responseFormat?: 'json' | 'html' | 'empty' | 'text';
    correlationId?: string;
    authSource?: string;
    deploymentVersion?: string;
    deploymentIdHint?: string;
    requestMethod?: string;
    receivedVia?: string;
    secretMatch?: boolean | null;
  };
}

interface GasJsonCallResult {
  httpOk: boolean;
  statusCode: number;
  rawText: string;
  parsed: any;
  responseFormat: 'json' | 'html' | 'empty' | 'text';
  errorCode: string;
  errorMessage: string;
  message?: string;
  redirectedToLogin?: boolean;
  correlationId: string;
  requestMethod: string;
}

function sanitizeGasSafeDiagnostics(raw: any): Record<string, any> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const allowedKeys = [
    'hasScriptSecret',
    'scriptSecretLength',
    'rawScriptSecretLength',
    'scriptSecretHadWhitespace',
    'scriptSecretHadQuotes',
    'scriptSecretHadInvisibleChars',
    'providedPresent',
    'providedLength',
    'providedHadWhitespace',
    'providedHadQuotes',
    'providedHadInvisibleChars',
    'secretMatch',
    'receivedVia',
    'parsedPostBody',
    'requestMethod',
    'gasScriptVersion',
    'correlationId',
    'authSource'
  ];
  const safe: Record<string, any> = {};
  for (const k of allowedKeys) {
    if (Object.prototype.hasOwnProperty.call(raw, k)) {
      const v = raw[k];
      if (typeof v === 'boolean' || typeof v === 'number') {
        safe[k] = v;
      } else if (typeof v === 'string') {
        safe[k] = redactSensitiveText(v).slice(0, 120);
      }
    }
  }
  return Object.keys(safe).length > 0 ? safe : null;
}

function resolveGasMirrorTimeoutMs(explicitMs?: number, defaultMs = 25000): number {
  const envRaw = Number(process.env.GAS_MIRROR_TIMEOUT_MS || '');
  const chosen = explicitMs !== undefined && Number.isFinite(explicitMs) && explicitMs > 0
    ? explicitMs
    : (Number.isFinite(envRaw) && envRaw > 0 ? envRaw : defaultMs);
  return Math.min(60000, Math.max(2000, Math.floor(chosen)));
}

export async function postGasMirrorJson(
  normalizedGasUrl: string,
  bodyObj: Record<string, any>,
  fetchFn: typeof fetch,
  timeoutMs = 12000
): Promise<GasJsonCallResult> {
  const correlationId = str(bodyObj?.payload?.correlationId || bodyObj?.correlationId) || generateId('COR');
  const enrichedBody: Record<string, any> = (bodyObj && typeof bodyObj === 'object')
    ? {
        ...bodyObj,
        payload: {
          ...(bodyObj.payload && typeof bodyObj.payload === 'object' ? bodyObj.payload : {}),
          correlationId
        }
      }
    : bodyObj;
  const headerSyncSecret = str(enrichedBody?.payload?.syncSecret || enrichedBody?.syncSecret);
  const payloadStr = JSON.stringify(enrichedBody);
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timedOut = false;
  const timer = ctrl ? setTimeout(() => { timedOut = true; try { ctrl.abort(); } catch {} }, timeoutMs) : null;
  let currentUrl = normalizedGasUrl;
  let currentMethod: 'POST' | 'GET' = 'POST';
  let currentBody: string | undefined = payloadStr;
  let redirectFollowed = false;

  try {
    for (let hop = 0; hop < 6; hop++) {
      let resp: Response;
      try {
        resp = await fetchFn(currentUrl, {
          method: currentMethod,
          redirect: 'manual',
          signal: ctrl?.signal,
          headers: currentMethod === 'POST'
            ? {
                'Content-Type': 'text/plain;charset=utf-8',
                Accept: 'application/json, text/plain, */*',
                ...(headerSyncSecret ? { 'X-RG-Sync-Secret': headerSyncSecret } : {})
              }
            : { Accept: 'application/json, text/plain, */*' },
          ...(currentMethod === 'POST' ? { body: currentBody } : {})
        });
      } catch (fetchErr: any) {
        if (timedOut || fetchErr?.name === 'AbortError' || /aborted/i.test(String(fetchErr?.message || ''))) {
          const timeoutErr: any = new Error(
            str(fetchErr?.message) || `This operation was aborted (GAS request timed out after ${timeoutMs}ms)`
          );
          timeoutErr.name = fetchErr?.name || 'AbortError';
          timeoutErr.correlationId = correlationId;
          timeoutErr.httpStatus = 0;
          throw timeoutErr;
        }
        if (fetchErr && typeof fetchErr === 'object') {
          fetchErr.correlationId = correlationId;
          throw fetchErr;
        }
        const wrapped: any = new Error(String(fetchErr ?? 'FETCH_ERROR'));
        wrapped.correlationId = correlationId;
        throw wrapped;
      }

      if (resp.status >= 300 && resp.status < 400) {
        const loc = typeof resp.headers?.get === 'function' ? (resp.headers.get('location') || '') : '';
        if (!loc) break;
        const nextUrl = new URL(loc, currentUrl);
        if (nextUrl.hostname.toLowerCase().includes('accounts.google.com')) {
          return {
            httpOk: false,
            statusCode: 401,
            rawText: '',
            parsed: null,
            responseFormat: 'html',
            errorCode: 'GAS_AUTH_REQUIRED',
            errorMessage: 'GAS_AUTH_REQUIRED: رابط Google Apps Script يعيد التوجيه إلى صفحة تسجيل دخول Google (Who has access يجب أن يكون Anyone).',
            redirectedToLogin: true,
            correlationId,
            requestMethod: redirectFollowed ? `POST->${currentMethod}` : currentMethod
          };
        }
        if (!isAllowedGasRedirectHost(nextUrl.hostname)) {
          return {
            httpOk: false,
            statusCode: resp.status,
            rawText: '',
            parsed: null,
            responseFormat: 'text',
            errorCode: 'GAS_UNEXPECTED_REDIRECT',
            errorMessage: `GAS_UNEXPECTED_REDIRECT: إعادة توجيه غير متوقعة إلى ${nextUrl.hostname}`,
            correlationId,
            requestMethod: redirectFollowed ? `POST->${currentMethod}` : currentMethod
          };
        }
        currentUrl = nextUrl.toString();
        redirectFollowed = true;
        if (resp.status === 301 || resp.status === 302 || resp.status === 303) {
          currentMethod = 'GET';
          currentBody = undefined;
        }
        continue;
      }

      const rawText = await resp.text().catch(() => '');
      const cleanText = String(rawText || '').replace(/^\uFEFF/, '').trim();
      const methodLabel = redirectFollowed ? `POST->${currentMethod}` : currentMethod;
      if (!cleanText) {
        return {
          httpOk: Boolean(resp.ok),
          statusCode: resp.status,
          rawText,
          parsed: null,
          responseFormat: 'empty',
          errorCode: resp.status >= 400 ? `GAS_HTTP_${resp.status}` : 'EMPTY_RESPONSE',
          errorMessage: `استجابة فارغة من Google Apps Script (HTTP ${resp.status}).`,
          correlationId,
          requestMethod: methodLabel
        };
      }
      if (cleanText.startsWith('<') || /^<!doctype/i.test(cleanText)) {
        const missingFn = cleanText.match(/Script function not found:\s*([A-Za-z0-9_]+)/i);
        if (missingFn) {
          return {
            httpOk: false,
            statusCode: resp.status,
            rawText: cleanText,
            parsed: null,
            responseFormat: 'html',
            errorCode: 'GAS_MISSING_HANDLER',
            errorMessage: `GAS_MISSING_HANDLER: الدالة ${missingFn[1]} غير موجودة في النشر الحالي على /exec.`,
            correlationId,
            requestMethod: methodLabel
          };
        }
        if (/accounts\.google\.com|ServiceLogin/i.test(cleanText)) {
          return {
            httpOk: false,
            statusCode: 401,
            rawText: cleanText,
            parsed: null,
            responseFormat: 'html',
            errorCode: 'GAS_AUTH_REQUIRED',
            errorMessage: 'GAS_AUTH_REQUIRED: رابط Apps Script محمي بتسجيل دخول Google (اضبط Who has access إلى Anyone).',
            redirectedToLogin: true,
            correlationId,
            requestMethod: methodLabel
          };
        }
        return {
          httpOk: false,
          statusCode: resp.status,
          rawText: cleanText,
          parsed: null,
          responseFormat: 'html',
          errorCode: 'HTML_RESPONSE',
          errorMessage: `HTML_RESPONSE: أعاد Google Apps Script صفحة HTML بدلاً من JSON (HTTP ${resp.status}).`,
          correlationId,
          requestMethod: methodLabel
        };
      }

      let parsed: any = null;
      try {
        parsed = JSON.parse(cleanText);
      } catch {
        parsed = null;
      }

      const isJsonObj = Boolean(parsed && typeof parsed === 'object');
      const isAppSuccess = Boolean(resp.ok && isJsonObj && parsed.success === true);
      const parsedMessage = isJsonObj ? str(parsed.message || parsed.error) : '';

      return {
        httpOk: Boolean(resp.ok),
        statusCode: resp.status,
        rawText: cleanText,
        parsed,
        responseFormat: isJsonObj ? 'json' : 'text',
        errorCode: isAppSuccess ? '' : (isJsonObj ? str(parsed.error || (parsed.success === false ? 'GAS_APP_ERROR' : '')) : `INVALID_JSON_HTTP_${resp.status}`),
        errorMessage: isAppSuccess ? '' : (parsedMessage || (!resp.ok ? `GAS HTTP ${resp.status}` : '')),
        message: parsedMessage,
        correlationId,
        requestMethod: methodLabel
      };
    }

    return {
      httpOk: false,
      statusCode: 0,
      rawText: '',
      parsed: null,
      responseFormat: 'text',
      errorCode: 'TOO_MANY_REDIRECTS',
      errorMessage: 'TOO_MANY_REDIRECTS: تجاوز رابط Apps Script الحد الأقصى لإعادة التوجيه.',
      correlationId,
      requestMethod: redirectFollowed ? `POST->${currentMethod}` : currentMethod
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function callGasMirrorAction(
  executor: DbExecutor,
  action: string,
  actionPayload: Record<string, any> = {},
  fetchFn: typeof fetch = fetch,
  timeoutMs = 25000,
  cachedConfig?: {
    serverCfg?: Awaited<ReturnType<typeof resolveServerConfig>>;
    flowDiag?: GasAuthFlowDiagnostics | null;
  }
): Promise<{
  callRes: GasJsonCallResult | null;
  flowDiag: GasAuthFlowDiagnostics | null;
  serverCfg: Awaited<ReturnType<typeof resolveServerConfig>>;
  urlError?: string;
  missingConfigError?: string;
}> {
  const safeExec = ensureDbExecutor(executor);
  const [serverCfg, flowDiag] = cachedConfig?.serverCfg
    ? [cachedConfig.serverCfg, cachedConfig.flowDiag !== undefined ? cachedConfig.flowDiag : await getGasAuthFlowDiagnostics(safeExec).catch(() => null)]
    : await runBoundedPromises([
        () => resolveServerConfig(safeExec),
        () => getGasAuthFlowDiagnostics(safeExec).catch(() => null)
      ], 2);
  const gasUrl = str(serverCfg.gasWebAppUrl);
  const syncSecret = str(serverCfg.syncApiSecret);

  if (!gasUrl || !syncSecret) {
    const missingConfigError = !gasUrl
      ? 'GAS_NOT_CONFIGURED: رابط Google Apps Script غير مضبوط.'
      : (flowDiag?.secret?.dbDecryptFailed
        ? 'SYNC_API_SECRET_DECRYPT_FAILED: فشل فك تشفير sync_api_secret_enc في القاعدة (تأكد من RG_ENCRYPTION_KEY / DATABASE_URL) ولم يُضبط SYNC_API_SECRET في البيئة.'
        : 'SYNC_API_SECRET_MISSING: مفتاح SYNC_API_SECRET غير مضبوط في الخادم.');
    return { callRes: null, flowDiag, serverCfg, missingConfigError };
  }

  const urlCheck = normalizeAndValidateGasTarget(gasUrl);
  if (!urlCheck.valid) {
    return {
      callRes: null,
      flowDiag,
      serverCfg,
      urlError: `INVALID_GAS_URL: ${urlCheck.message || 'رابط Google Apps Script غير صالح.'}`
    };
  }

  const correlationId = str(actionPayload?.correlationId) || generateId('COR');
  const callRes = await postGasMirrorJson(
    urlCheck.normalized,
    {
      action,
      payload: {
        ...actionPayload,
        syncSecret,
        correlationId
      }
    },
    fetchFn,
    resolveGasMirrorTimeoutMs(timeoutMs, timeoutMs)
  );
  if (action !== 'verifyMirrorAuth') {
    const bodyMsg = redactSensitiveText(callRes.errorMessage || callRes.parsed?.message || callRes.parsed?.error || '');
    const isAuthRejected = Boolean(
      callRes.statusCode === 401 ||
      callRes.statusCode === 403 ||
      callRes.redirectedToLogin ||
      callRes.errorCode === 'GAS_AUTH_REQUIRED' ||
      callRes.errorCode === 'UNAUTHORIZED' ||
      callRes.parsed?.data?.authValid === false ||
      callRes.parsed?.authValid === false ||
      /UNAUTHORIZED|SYNC_API_SECRET|FORBIDDEN|INVALID_SECRET|GAS_AUTH_REQUIRED|غير صالح|غير متطابق/i.test(bodyMsg)
    );
    if (isAuthRejected || (callRes.httpOk && callRes.parsed?.success === true)) {
      await upsertSyncCheckpointSafe(
        safeExec,
        'google_apps_script_outbox_auth',
        isAuthRejected ? 'error' : 'ok',
        isAuthRejected ? 0 : (Array.isArray(actionPayload?.items) ? actionPayload.items.length : 1),
        isAuthRejected ? (bodyMsg || `UNAUTHORIZED_GAS_ACTION:${action}`) : '',
        {
          action,
          httpStatus: callRes.statusCode,
          correlationId,
          authSource: str(flowDiag?.secret?.source || 'unknown'),
          gasUrlSource: str(flowDiag?.gasUrl?.source || 'unknown'),
          deploymentIdHint: str(flowDiag?.gasUrl?.deploymentIdHint || ''),
          receivedVia: str(callRes.parsed?.data?.receivedVia || 'payload.syncSecret'),
          gasScriptVersion: str(callRes.parsed?.data?.gasScriptVersion || callRes.parsed?.gasScriptVersion),
          requestMethod: callRes.requestMethod,
          authValid: !isAuthRejected
        }
      );
    }
  }
  return { callRes, flowDiag, serverCfg };
}

export async function triggerGasIncrementalSyncAction(
  executor: DbExecutor,
  actor: { id: string; name: string; role?: string },
  rangePayload: Record<string, any> = {},
  fetchFn: typeof fetch = fetch,
  timeoutMs = 50000
): Promise<any> {
  const safeExec = ensureDbExecutor(executor);
  const res = await callGasMirrorAction(
    safeExec,
    'triggerNeonIncrementalSync',
    {
      ...rangePayload,
      actor: {
        id: str(actor?.id || 'SYSTEM'),
        name: str(actor?.name || 'System Sync'),
        role: str(actor?.role || 'system')
      }
    },
    fetchFn,
    timeoutMs
  );
  if (res.missingConfigError) throw new Error(res.missingConfigError);
  if (res.urlError) throw new Error(res.urlError);
  const callRes = res.callRes;
  if (!callRes || !callRes.httpOk || !callRes.parsed?.success) {
    throw new Error(callRes?.errorMessage || callRes?.parsed?.message || 'فشلت المزامنة عبر Google Apps Script.');
  }
  return callRes.parsed.data;
}

async function upsertSyncCheckpointSafe(
  executor: Pick<DbExecutor, 'query'>,
  source: string,
  status: string,
  batchCount: number,
  errorMsg: string,
  meta: Record<string, any> = {},
  cursor = '',
  phase4?: {
    entityType?: string;
    lastUpdatedAtCursor?: string;
    runId?: string;
    lastPage?: number;
    processedCount?: number;
    insertedCount?: number;
    updatedCount?: number;
    skippedCount?: number;
    errorCount?: number;
  }
): Promise<void> {
  try {
    const cleanErr = redactSensitiveText(errorMsg || '').slice(0, 400);
    const hasFailure = Boolean(cleanErr) || status === 'error' || status === 'partial' || (phase4?.errorCount ?? 0) > 0;
    const cleanCursor = hasFailure ? '' : str(cursor);
    await executor.query(
      `INSERT INTO sync_checkpoints (
         source, last_sync_at, last_successful_at, last_cursor, last_batch_count, last_status, last_error, meta, updated_at
       ) VALUES (
         $1::text, NOW(), CASE WHEN $2::text IN ('ok', 'success') THEN NOW() ELSE NULL END, $6::text, $3::int, $2::text, $4::text, $5::jsonb, NOW()
       )
       ON CONFLICT (source) DO UPDATE SET
         last_sync_at = NOW(),
         last_successful_at = CASE WHEN EXCLUDED.last_status IN ('ok', 'success') THEN NOW() ELSE sync_checkpoints.last_successful_at END,
         last_cursor = CASE WHEN EXCLUDED.last_status NOT IN ('error', 'partial') AND COALESCE(EXCLUDED.last_cursor, '') <> '' THEN EXCLUDED.last_cursor ELSE sync_checkpoints.last_cursor END,
         last_batch_count = EXCLUDED.last_batch_count,
         last_status = EXCLUDED.last_status,
         last_error = EXCLUDED.last_error,
         meta = COALESCE(sync_checkpoints.meta, '{}'::jsonb) || EXCLUDED.meta,
         updated_at = NOW()`,
      [source, status, Math.max(0, Math.floor(batchCount)), cleanErr, JSON.stringify(meta), cleanCursor]
    );
    if (phase4) {
      await runWithSavepoint(
        executor as DbClient,
        'sync_checkpoint_phase4_cols',
        async () => {
          await executor.query(
            `UPDATE sync_checkpoints
             SET entity_type = COALESCE(NULLIF($2::text, ''), entity_type, 'reservations'),
                 last_updated_at_cursor = CASE
                   WHEN $3::boolean AND $4::timestamptz IS NOT NULL AND (last_updated_at_cursor IS NULL OR $4::timestamptz >= last_updated_at_cursor)
                     THEN $4::timestamptz
                   ELSE last_updated_at_cursor
                 END,
                 last_run_id = COALESCE(NULLIF($5::text, ''), last_run_id),
                 last_page = CASE WHEN $3::boolean AND $6::int >= 0 THEN $6::int ELSE last_page END,
                 processed_count = GREATEST(0, $7::int),
                 inserted_count = GREATEST(0, $8::int),
                 updated_count = GREATEST(0, $9::int),
                 skipped_count = GREATEST(0, $10::int),
                 error_count = GREATEST(0, $11::int)
             WHERE source = $1::text`,
            [
              source,
              str(phase4.entityType || 'reservations'),
              !hasFailure,
              (!hasFailure && phase4.lastUpdatedAtCursor) ? phase4.lastUpdatedAtCursor : null,
              str(phase4.runId),
              typeof phase4.lastPage === 'number' && !hasFailure ? phase4.lastPage : -1,
              Math.max(0, Math.floor(phase4.processedCount ?? batchCount)),
              Math.max(0, Math.floor(phase4.insertedCount ?? 0)),
              Math.max(0, Math.floor(phase4.updatedCount ?? 0)),
              Math.max(0, Math.floor(phase4.skippedCount ?? 0)),
              Math.max(0, Math.floor(phase4.errorCount ?? 0))
            ]
          );
        },
        undefined
      );
    }
  } catch {
    // Non-fatal on minimal mock executors
  }
}

export async function verifyGasMirrorAuth(
  executor: DbExecutor,
  fetchFn: typeof fetch = fetch
): Promise<GasAuthVerificationResult> {
  const safeExec = ensureDbExecutor(executor);
  const correlationId = generateId('COR');

  try {
    const dispatch = await callGasMirrorAction(
      safeExec,
      'verifyMirrorAuth',
      { correlationId },
      fetchFn,
      12000
    );
    const { flowDiag } = dispatch;
    const authSource = str(flowDiag?.secret?.source || 'none');
    const deploymentIdHint = str(flowDiag?.gasUrl?.deploymentIdHint);

    if (dispatch.missingConfigError) {
      return {
        ok: false,
        authValid: false,
        statusCode: 0,
        configured: false,
        legacyGasScript: false,
        message: dispatch.missingConfigError,
        correlationId,
        diagnostics: {
          flow: flowDiag,
          gasDiagnostics: null,
          httpStatus: 0,
          correlationId,
          authSource,
          deploymentIdHint
        }
      };
    }

    if (dispatch.urlError || !dispatch.callRes) {
      return {
        ok: false,
        authValid: false,
        statusCode: 400,
        configured: true,
        legacyGasScript: false,
        message: dispatch.urlError || 'INVALID_GAS_URL',
        correlationId,
        diagnostics: {
          flow: flowDiag,
          gasDiagnostics: null,
          httpStatus: 400,
          correlationId,
          authSource,
          deploymentIdHint
        }
      };
    }

    const callRes = dispatch.callRes;
    const parsed = callRes.parsed;
    const gasSafeDiag = sanitizeGasSafeDiagnostics(parsed?.data?.diagnostics || parsed?.data);
    const deploymentVersion = str(gasSafeDiag?.gasScriptVersion);
    const receivedVia = str(gasSafeDiag?.receivedVia || 'payload.syncSecret');
    const secretMatch = typeof gasSafeDiag?.secretMatch === 'boolean' ? gasSafeDiag.secretMatch : null;
    const requestMethod = str(gasSafeDiag?.requestMethod || callRes.requestMethod || 'POST');
    const msgText = str(callRes.errorMessage || (parsed && parsed.success !== true ? (parsed.message || parsed.error) : '') || parsed?.error || '');

    const buildDiag = () => ({
      flow: flowDiag,
      gasDiagnostics: gasSafeDiag,
      httpStatus: callRes.statusCode,
      responseFormat: callRes.responseFormat,
      correlationId: str(gasSafeDiag?.correlationId || callRes.correlationId || correlationId),
      authSource,
      deploymentVersion,
      deploymentIdHint,
      requestMethod,
      receivedVia,
      secretMatch
    });

    // 1. Transport / Google Login / HTTP 401/403 failures
    if (
      callRes.redirectedToLogin ||
      callRes.errorCode === 'GAS_AUTH_REQUIRED' ||
      callRes.statusCode === 401 ||
      callRes.statusCode === 403
    ) {
      const authAlert = callRes.redirectedToLogin || callRes.errorCode === 'GAS_AUTH_REQUIRED'
        ? (callRes.errorMessage || 'GAS_AUTH_REQUIRED: رابط Apps Script يعيد التوجيه لتسجيل الدخول.')
        : `UNAUTHORIZED: رفض Google Apps Script الطلب (HTTP ${callRes.statusCode}).`;
      await upsertSyncCheckpointSafe(safeExec, 'google_apps_script_auth', 'error', 0, authAlert, {
        httpStatus: callRes.statusCode,
        correlationId,
        authSource,
        deploymentVersion,
        deploymentIdHint,
        gasDiagnostics: gasSafeDiag || undefined
      });
      return {
        ok: false,
        authValid: false,
        statusCode: callRes.statusCode,
        configured: true,
        legacyGasScript: false,
        message: authAlert,
        correlationId,
        diagnostics: buildDiag()
      };
    }

    // 2. Strict positive verification BEFORE checking error regexes (fixes Arabic success messages mentioning SYNC_API_SECRET!)
    const bodyExplicitlyVerified = Boolean(
      callRes.httpOk &&
      parsed &&
      parsed.success === true &&
      (parsed.data?.verified === true || parsed.data?.authValid === true) &&
      secretMatch !== false
    );
    if (bodyExplicitlyVerified) {
      await upsertSyncCheckpointSafe(safeExec, 'google_apps_script_auth', 'ok', 0, '', {
        httpStatus: callRes.statusCode,
        verifiedAt: new Date().toISOString(),
        correlationId,
        authSource,
        deploymentVersion,
        deploymentIdHint,
        receivedVia,
        requestMethod,
        secretMatch: true
      });
      return {
        ok: true,
        authValid: true,
        statusCode: callRes.statusCode,
        configured: true,
        legacyGasScript: false,
        message: 'تم التحقق من تطابق SYNC_API_SECRET مع Google Apps Script بنجاح.',
        correlationId,
        diagnostics: buildDiag()
      };
    }

    // 3. Legacy script missing verifyMirrorAuth handler
    if (/UNKNOWN_ACTION/i.test(str(parsed?.error || parsed?.message || msgText)) || callRes.errorCode === 'GAS_MISSING_HANDLER') {
      const legacyWarn = 'تحذير: نسخة Google Apps Script المنشورة حالياً قديمة ولا تحتوي verifyMirrorAuth — يرجى إعادة نشر Code.gs وNeonSync.gs.';
      await upsertSyncCheckpointSafe(safeExec, 'google_apps_script_auth', 'warning', 0, legacyWarn, {
        legacyGasScript: true,
        httpStatus: callRes.statusCode,
        correlationId,
        authSource
      });
      return {
        ok: true,
        authValid: null,
        statusCode: callRes.statusCode,
        configured: true,
        legacyGasScript: true,
        message: legacyWarn,
        correlationId,
        diagnostics: buildDiag()
      };
    }

    // 4. Explicit auth mismatch / failure reported in response body or diagnostics
    const explicitAuthFailure = Boolean(
      secretMatch === false ||
      (parsed && parsed.success === false && /UNAUTHORIZED|SYNC_API_SECRET|FORBIDDEN|INVALID_SECRET|غير صالح|غير متطابق|مفتاح المزامنة/i.test(str(parsed.message || parsed.error))) ||
      (!parsed?.success && /UNAUTHORIZED|SYNC_API_SECRET|FORBIDDEN|INVALID_SECRET|غير صالح|غير متطابق|مفتاح المزامنة/i.test(msgText))
    );
    if (explicitAuthFailure) {
      const hintParts: string[] = [];
      if (flowDiag?.secret?.envVsDbConflict) {
        hintParts.push('تعارض بين SYNC_API_SECRET في البيئة والقاعدة (DB)');
      }
      if (flowDiag?.gasUrl?.envVsDbConflict) {
        hintParts.push(`تعارض في رابط GAS_WEBAPP_URL بين البيئة والقاعدة (الرابط النشط من ${flowDiag.gasUrl.source})`);
      }
      if (flowDiag?.secret?.dbDecryptFailed) {
        hintParts.push('فشل فك تشفير secret المخزن في DB');
      }
      if (gasSafeDiag && gasSafeDiag.hasScriptSecret === false) {
        hintParts.push('خاصية SYNC_API_SECRET غير مضبوطة داخل GAS Script Properties');
      } else if (
        gasSafeDiag &&
        typeof gasSafeDiag.scriptSecretLength === 'number' &&
        typeof gasSafeDiag.providedLength === 'number' &&
        gasSafeDiag.scriptSecretLength !== gasSafeDiag.providedLength
      ) {
        hintParts.push(`اختلاف طول السر (Backend=${gasSafeDiag.providedLength} vs GAS=${gasSafeDiag.scriptSecretLength})`);
      }
      if (gasSafeDiag?.scriptSecretHadWhitespace || gasSafeDiag?.scriptSecretHadQuotes || gasSafeDiag?.scriptSecretHadInvisibleChars) {
        hintParts.push('القيمة داخل GAS تحتوي على مسافات أو علامات اقتباس أو محارف غير مرئية');
      }
      const extraHint = hintParts.length ? ` [${hintParts.join(' · ')}]` : '';
      const authAlert = `UNAUTHORIZED: SYNC_API_SECRET غير متطابق بين Backend (${authSource}) وGoogle Apps Script — أوقفت المزامنة لحماية Outbox.${extraHint} حدّث Script Properties أو متغير SYNC_API_SECRET وأعد النشر.`;

      await upsertSyncCheckpointSafe(safeExec, 'google_apps_script_auth', 'error', 0, authAlert, {
        httpStatus: callRes.statusCode,
        correlationId,
        authSource,
        deploymentVersion,
        deploymentIdHint,
        receivedVia,
        secretMatch,
        envVsDbConflict: Boolean(flowDiag?.secret?.envVsDbConflict),
        envVsDbUrlConflict: Boolean(flowDiag?.gasUrl?.envVsDbConflict),
        gasDiagnostics: gasSafeDiag || undefined
      });
      return {
        ok: false,
        authValid: false,
        statusCode: callRes.statusCode,
        configured: true,
        legacyGasScript: false,
        message: authAlert,
        correlationId,
        diagnostics: buildDiag()
      };
    }

    const failMsg = msgText || (callRes.httpOk && parsed?.success ? 'GAS_AUTH_UNVERIFIED_RESPONSE: استجابة HTTP 200 لم تؤكد verified=true.' : `GAS_AUTH_PROBE_HTTP_${callRes.statusCode}`);
    await upsertSyncCheckpointSafe(safeExec, 'google_apps_script_auth', 'warning', 0, failMsg, {
      httpStatus: callRes.statusCode,
      responseFormat: callRes.responseFormat,
      correlationId,
      authSource,
      deploymentVersion
    });
    return {
      ok: false,
      authValid: callRes.httpOk ? false : (parsed?.success === false ? false : null),
      statusCode: callRes.statusCode,
      configured: true,
      legacyGasScript: Boolean(callRes.httpOk && parsed?.success === true),
      networkError: callRes.statusCode >= 500 || callRes.statusCode === 429,
      message: redactSensitiveText(failMsg).slice(0, 260),
      correlationId,
      diagnostics: buildDiag()
    };
  } catch (err: any) {
    const errMsg = redactSensitiveText(err?.message || 'GAS_AUTH_NETWORK_ERROR').slice(0, 260);
    return {
      ok: false,
      authValid: null,
      statusCode: 0,
      configured: true,
      legacyGasScript: false,
      networkError: true,
      message: errMsg,
      correlationId,
      diagnostics: { flow: null, gasDiagnostics: null, httpStatus: 0, correlationId }
    };
  }
}

export interface FlushOutboxOptions {
  verifyAuthBeforeSend?: boolean;
  verifyReceiptOnAbort?: boolean;
  batchSize?: number;
  maxBatches?: number;
  budgetMs?: number;
  allowBulkDelete?: boolean;
  timeoutMs?: number;
  targetOutboxId?: string;
  targetOutboxIds?: string[];
  correlationId?: string;
  bypassPause?: boolean;
}

const activeOutboxFlushByExecutor = new WeakMap<object, Promise<any>>();

async function acquireOutboxDistributedLease(
  safeExec: DbExecutor,
  workerId: string
): Promise<boolean> {
  try {
    const existingQ = await safeExec.query<{ id: string; is_syncing: boolean; stale: boolean }>(
      `SELECT id,
              COALESCE(is_syncing, FALSE) AS is_syncing,
              (worker_heartbeat_at IS NULL OR worker_heartbeat_at < NOW() - INTERVAL '3 minutes') AS stale
       FROM sync_worker_state
       WHERE id = 'outbox_mirror'
       LIMIT 1`
    );
    const existing = existingQ.rows?.[0];
    if (existing && existing.is_syncing === true && existing.stale === false) {
      return false;
    }

    const leaseQ = await safeExec.query<{ id: string }>(
      `INSERT INTO sync_worker_state (
         id, status, is_syncing, last_trigger_type, worker_heartbeat_at, last_error, updated_at
       ) VALUES (
         'outbox_mirror', 'running', TRUE, $1, NOW(), '', NOW()
       )
       ON CONFLICT (id) DO UPDATE SET
         status = 'running',
         is_syncing = TRUE,
         last_trigger_type = EXCLUDED.last_trigger_type,
         worker_heartbeat_at = NOW(),
         updated_at = NOW()
       WHERE sync_worker_state.is_syncing = FALSE
          OR sync_worker_state.worker_heartbeat_at IS NULL
          OR sync_worker_state.worker_heartbeat_at < NOW() - INTERVAL '3 minutes'
       RETURNING id`,
      [workerId]
    );
    // Real Postgres enforces RETURNING id when lease row existed; minimal test mocks return [] with existing === undefined
    if (existing && (!leaseQ.rows || leaseQ.rows.length === 0)) {
      return false;
    }
    return true;
  } catch {
    // Non-fatal when sync_worker_state doesn't exist in partial mock executors; advisory lock + SKIP LOCKED remain active
    return true;
  }
}

async function releaseOutboxDistributedLease(safeExec: DbExecutor, workerId: string): Promise<void> {
  try {
    await safeExec.query(
      `UPDATE sync_worker_state
       SET status = 'idle',
           is_syncing = FALSE,
           updated_at = NOW()
       WHERE id = 'outbox_mirror'
         AND last_trigger_type = $1`,
      [workerId]
    );
  } catch {
    // Non-fatal
  }
}

async function verifyOutboxReceiptInGas(
  safeExec: DbExecutor,
  fetchFn: typeof fetch,
  candidateRows: any[],
  correlationId: string,
  batchId: string,
  timeoutMs: number,
  cachedConfig?: {
    serverCfg?: Awaited<ReturnType<typeof resolveServerConfig>>;
    flowDiag?: GasAuthFlowDiagnostics | null;
  }
): Promise<Set<string>> {
  const verifiedIds = new Set<string>();
  if (!candidateRows.length) return verifiedIds;
  try {
    const items = candidateRows.map((r: any) => {
      const payload = typeof r.payload === 'string' ? JSON.parse(r.payload) : (r.payload || {});
      const reservationNumber = str(payload?.reservationNumber || payload?.reservation_number);
      return {
        id: str(r.id),
        idempotencyKey: str(r.idempotency_key) || buildOutboxIdempotencyKey(str(r.entity_type), str(r.entity_id), str(r.action), payload),
        entityType: str(r.entity_type),
        entityId: str(r.entity_id),
        action: str(r.action),
        ...(reservationNumber ? { reservationNumber } : {})
      };
    });
    const idempotencyKeys = items.map((x) => x.idempotencyKey).filter(Boolean);
    const res = await callGasMirrorAction(
      safeExec,
      'verifyOutboxReceipt',
      { correlationId, batchId, items, idempotencyKeys },
      fetchFn,
      Math.min(10000, Math.max(3000, timeoutMs)),
      cachedConfig
    );
    const parsed = res.callRes?.parsed;
    if (!res.callRes?.httpOk || !parsed?.success) return verifiedIds;
    const data = parsed.data || parsed;
    const appliedIds: string[] = Array.isArray(data.appliedIds) ? data.appliedIds.map((x: any) => str(x)) : [];
    const appliedKeys = new Set<string>(
      [
        ...(Array.isArray(data.appliedKeys) ? data.appliedKeys.map((x: any) => str(x)) : []),
        ...(Array.isArray(data.found) ? data.found.map((x: any) => str(x)) : []),
        ...(data.receipts && typeof data.receipts === 'object' ? Object.keys(data.receipts).map((x) => str(x)) : [])
      ].filter(Boolean)
    );
    for (const id of appliedIds) {
      if (id) verifiedIds.add(id);
    }
    if (Array.isArray(data.results)) {
      for (const r of data.results) {
        if (r && (r.applied === true || r.found === true || r.status === 'completed' || r.status === 'applied')) {
          const rid = str(r.id);
          if (rid) verifiedIds.add(rid);
        }
      }
    }
    for (const item of items) {
      if (appliedKeys.has(item.idempotencyKey)) {
        verifiedIds.add(item.id);
      }
    }
  } catch {
    // Receipt verification failed silently — caller will handle normally
  }
  return verifiedIds;
}

export async function flushSheetsMirrorOutbox(
  executor: DbExecutor,
  fetchFnOrOpts: typeof fetch | FlushOutboxOptions = fetch,
  maybeOpts?: FlushOutboxOptions
): Promise<{
  sent: number;
  failed: number;
  skipped: boolean;
  skippedByLock?: boolean;
  skippedReason?: string;
  permanentFailed?: number;
  haltedByAuth?: boolean;
  haltedBySheetError?: boolean;
  stoppedByBudget?: boolean;
  batchesCompleted?: number;
  lastCursor?: string;
  batchId?: string;
  errorCategory?: OutboxErrorClassification['category'];
  authError?: string;
  correlationId?: string;
  durationMs?: number;
  receipt?: {
    at: string;
    batchId: string;
    correlationId: string;
    gasScriptVersion: string;
    protectedMode: boolean;
    count: number;
  } | null;
}> {
  const fetchFn: typeof fetch = typeof fetchFnOrOpts === 'function' ? fetchFnOrOpts : fetch;
  const opts: FlushOutboxOptions = (typeof fetchFnOrOpts === 'function' ? maybeOpts : fetchFnOrOpts) || {};
  const safeExec = ensureDbExecutor(executor);
  const lockKeyObj: object = (executor && typeof executor === 'object') ? (executor as unknown as object) : safeExec;

  const priorFlight = activeOutboxFlushByExecutor.get(lockKeyObj);
  const hasExplicitTargets = Boolean(opts.targetOutboxId || (Array.isArray(opts.targetOutboxIds) && opts.targetOutboxIds.length > 0));
  if (priorFlight && !hasExplicitTargets) {
    // Coalesce parallel same-process calls so overlapping triggers never double-send or race on the same batch
    return await priorFlight;
  }

  const runPromise = flushSheetsMirrorOutboxInternal(safeExec, fetchFn, opts);
  if (!hasExplicitTargets) {
    activeOutboxFlushByExecutor.set(lockKeyObj, runPromise);
  }
  try {
    return await runPromise;
  } finally {
    if (!hasExplicitTargets && activeOutboxFlushByExecutor.get(lockKeyObj) === runPromise) {
      activeOutboxFlushByExecutor.delete(lockKeyObj);
    }
  }
}

async function flushSheetsMirrorOutboxInternal(
  safeExec: DbExecutor,
  fetchFn: typeof fetch,
  opts: FlushOutboxOptions
): Promise<{
  sent: number;
  failed: number;
  skipped: boolean;
  skippedByLock?: boolean;
  skippedReason?: string;
  permanentFailed?: number;
  haltedByAuth?: boolean;
  haltedBySheetError?: boolean;
  stoppedByBudget?: boolean;
  batchesCompleted?: number;
  lastCursor?: string;
  batchId?: string;
  errorCategory?: OutboxErrorClassification['category'];
  authError?: string;
  correlationId?: string;
  durationMs?: number;
  receipt?: {
    at: string;
    batchId: string;
    correlationId: string;
    gasScriptVersion: string;
    protectedMode: boolean;
    count: number;
  } | null;
}> {
  const flushStartedMs = Date.now();
  const [serverCfg, initialFlowDiag] = await runBoundedPromises([
    () => resolveServerConfig(safeExec),
    () => getGasAuthFlowDiagnostics(safeExec).catch(() => null)
  ], 2);
  const cachedGasConfig = { serverCfg, flowDiag: initialFlowDiag };
  const gasUrl = str(serverCfg.gasWebAppUrl);
  const syncSecret = str(serverCfg.syncApiSecret);
  if (!gasUrl || !syncSecret) {
    return { sent: 0, failed: 0, skipped: true, skippedReason: 'GAS_NOT_CONFIGURED' };
  }

  const targetIdsList = Array.isArray(opts.targetOutboxIds)
    ? opts.targetOutboxIds.map((x) => str(x)).filter(Boolean)
    : [];
  const hasExplicitTargets = Boolean(opts.targetOutboxId || targetIdsList.length > 0);
  const correlationId = str(opts.correlationId) || generateId('COR');

  if (!hasExplicitTargets && opts.bypassPause !== true) {
    const pausedRes = await safeExec
      .query<{ value: string }>(`SELECT value FROM settings WHERE key = 'sheets_mirror_paused' LIMIT 1`)
      .catch(() => ({ rows: [] as Array<{ value: string }> }));
    const isMirrorPaused = String(pausedRes?.rows?.[0]?.value || '').trim().toLowerCase() === 'true';
    if (isMirrorPaused) {
      return {
        sent: 0,
        failed: 0,
        skipped: true,
        skippedReason: 'MIRROR_PAUSED',
        correlationId,
        durationMs: Math.max(1, Date.now() - flushStartedMs)
      };
    }
  }
  const shouldVerifyAuth = opts.verifyAuthBeforeSend === true || (opts.verifyAuthBeforeSend !== false && fetchFn === fetch);
  if (shouldVerifyAuth) {
    const authCheck = await verifyGasMirrorAuth(safeExec, fetchFn);
    if (authCheck.authValid === false) {
      return {
        sent: 0,
        failed: 0,
        skipped: true,
        skippedReason: 'GAS_AUTH_INVALID',
        haltedByAuth: true,
        errorCategory: 'auth',
        authError: authCheck.message,
        correlationId: authCheck.correlationId || correlationId,
        durationMs: Math.max(1, Date.now() - flushStartedMs)
      };
    }
  }

  const workerId = generateId('OBX_W');
  const hasLease = hasExplicitTargets ? true : await acquireOutboxDistributedLease(safeExec, workerId);
  if (!hasLease) {
    return {
      sent: 0,
      failed: 0,
      skipped: true,
      skippedByLock: true,
      skippedReason: 'WORKER_LEASE_ACTIVE',
      correlationId,
      durationMs: Math.max(1, Date.now() - flushStartedMs)
    };
  }

  // Enforce strict safe batch sizing (default 8, max 10) to avoid serverless / GAS execution timeouts
  const batchLimit = Math.min(OUTBOX_MAX_BATCH_SIZE, Math.max(1, num(opts.batchSize, OUTBOX_DEFAULT_BATCH_SIZE)));
  let adaptiveSubChunkSize = batchLimit;
  const executionBudgetMs = Math.min(55000, Math.max(2000, num(opts.budgetMs, OUTBOX_DEFAULT_EXECUTION_BUDGET_MS)));
  const maxBatches = hasExplicitTargets
    ? 1
    : Math.min(25, Math.max(1, num(opts.maxBatches, fetchFn === fetch ? 5 : 1)));
  const shouldVerifyReceiptOnAbort = opts.verifyReceiptOnAbort === true || (opts.verifyReceiptOnAbort !== false && fetchFn === fetch);
  const bulkFilterSql = opts.allowBulkDelete === true ? '' : `AND COALESCE(o.action, '') <> 'deleteAllReservations'`;
  const targetFilterSql = opts.targetOutboxId
    ? `AND o.id = $3::text`
    : (targetIdsList.length > 0 ? `AND o.id = ANY($3::text[])` : '');

  let cumulativeSent = 0;
  let cumulativeFailed = 0;
  let cumulativePermanentFailed = 0;
  let batchesCompleted = 0;
  let lastCursor = '';
  let lastBatchId = '';
  let haltedByAuth = false;
  let haltedBySheetError = false;
  let stoppedByBudget = false;
  let lastErrorCategory: OutboxErrorClassification['category'] | undefined;
  let lastAuthError = '';
  let latestReceiptMeta: {
    at: string;
    batchId: string;
    correlationId: string;
    gasScriptVersion: string;
    protectedMode: boolean;
    count: number;
  } | null = null;

  const markIdsCompleted = async (targetIds: string[], batchId: string) => {
    if (!targetIds.length) return;
    await safeExec.query(
      `UPDATE sheets_mirror_outbox
       SET status = 'completed',
           processed_at = NOW(),
           synced_at = NOW(),
           finished_at = NOW(),
           last_success_at = NOW(),
           last_attempt_at = NOW(),
           updated_at = NOW(),
           locked_at = NULL,
           worker_id = '',
           last_error = '',
           error_category = '',
           correlation_id = COALESCE(NULLIF($2::text, ''), correlation_id),
           batch_id = COALESCE(NULLIF($3::text, ''), batch_id)
       WHERE id = ANY($1::text[])`,
      [targetIds, correlationId, batchId]
    ).catch(async () => {
      await safeExec.query(
        `UPDATE sheets_mirror_outbox
         SET status = 'completed',
             processed_at = NOW(),
             synced_at = NOW(),
             last_attempt_at = NOW(),
             updated_at = NOW(),
             locked_at = NULL,
             worker_id = '',
             last_error = '',
             error_category = ''
         WHERE id = ANY($1::text[])`,
        [targetIds]
      ).catch(async () => {
        await safeExec.query(
          `UPDATE sheets_mirror_outbox
           SET status = 'completed',
               processed_at = NOW(),
               synced_at = NOW(),
               updated_at = NOW(),
               locked_at = NULL,
               worker_id = '',
               last_error = ''
           WHERE id = ANY($1::text[])`,
          [targetIds]
        );
      });
    });
  };

  const recordRowFailure = async (
    row: any,
    errOrMsg: unknown,
    httpStatus: number,
    batchId: string,
    responseBody = ''
  ): Promise<OutboxErrorClassification> => {
    const detail = extractDetailedOutboxError(errOrMsg, {
      httpStatus,
      responseBody,
      correlationId,
      action: str(row.action),
      entityType: str(row.entity_type),
      entityId: str(row.entity_id)
    });
    const cls = classifyOutboxMirrorError(detail.formattedMessage, detail.httpStatus);
    const nextRetryCount = num(row.retry_count, 0) + 1;
    const maxRetries = Math.max(1, num(row.max_retries, 8));
    const isPermanent = cls.permanent;
    const dead = isPermanent || nextRetryCount >= maxRetries;
    const nextStatus = dead ? 'dead_letter' : 'retry';
    const delaySeconds = isPermanent ? 0 : computeOutboxBackoffSeconds(nextRetryCount);
    const detailsPayload = JSON.stringify({
      ...detail,
      category: cls.category,
      permanent: isPermanent,
      attempt: nextRetryCount,
      batchId
    });
    const historyEntry = JSON.stringify([
      {
        at: detail.timestamp,
        attempt: nextRetryCount,
        error: detail.formattedMessage,
        errorName: detail.errorName,
        category: cls.category,
        permanent: isPermanent,
        httpStatus: detail.httpStatus,
        correlationId,
        batchId,
        action: detail.action,
        entityType: detail.entityType,
        entityId: detail.entityId
      }
    ]);
    const delayInt = Math.max(0, Math.round(delaySeconds));
    // Parameter order matches production diagnostics contract:
    // $1=id, $2=status, $3=retryCount, $4=delaySeconds, $5=last_error, $6=error_category, $7=history, $8=details, $9=correlationId, $10=batchId
    await safeExec.query(
      `UPDATE sheets_mirror_outbox
       SET status = $2::text,
           retry_count = $3::int,
           last_error = $5::text,
           error_category = $6::text,
           last_attempt_at = NOW(),
           finished_at = NOW(),
           last_error_details_json = $8::jsonb,
           locked_at = NULL,
           worker_id = '',
           updated_at = NOW(),
           correlation_id = COALESCE(NULLIF($9::text, ''), correlation_id),
           batch_id = COALESCE(NULLIF($10::text, ''), batch_id),
           error_history_json = COALESCE(error_history_json, '[]'::jsonb) || $7::jsonb,
           next_retry_at = CASE WHEN $2::text IN ('failed', 'dead_letter') THEN NOW() ELSE NOW() + ($4::int * INTERVAL '1 second') END
       WHERE id = $1::text`,
      [row.id, nextStatus, nextRetryCount, delayInt, detail.formattedMessage, cls.category, historyEntry, detailsPayload, correlationId, batchId]
    ).catch(async () => {
      await safeExec.query(
        `UPDATE sheets_mirror_outbox
         SET status = $2::text,
             retry_count = $3::int,
             last_error = $5::text,
             error_category = $6::text,
             last_attempt_at = NOW(),
             finished_at = NOW(),
             last_error_details_json = $8::jsonb,
             locked_at = NULL,
             worker_id = '',
             updated_at = NOW(),
             error_history_json = COALESCE(error_history_json, '[]'::jsonb) || $7::jsonb,
             next_retry_at = CASE WHEN $2::text IN ('failed', 'dead_letter') THEN NOW() ELSE NOW() + ($4::int * INTERVAL '1 second') END
         WHERE id = $1::text`,
        [row.id, nextStatus, nextRetryCount, delayInt, detail.formattedMessage, cls.category, historyEntry, detailsPayload]
      ).catch(async () => {
        await safeExec.query(
          `UPDATE sheets_mirror_outbox
           SET status = $2::text,
               retry_count = $3::int,
               last_error = $5::text,
               locked_at = NULL,
               worker_id = '',
               updated_at = NOW(),
               error_history_json = COALESCE(error_history_json, '[]'::jsonb) || $6::jsonb,
               next_retry_at = CASE WHEN $2::text IN ('failed', 'dead_letter') THEN NOW() ELSE NOW() + ($4::int * INTERVAL '1 second') END
           WHERE id = $1::text`,
          [row.id, nextStatus, nextRetryCount, delayInt, detail.formattedMessage, historyEntry]
        ).catch(() => undefined);
      });
    });
    return cls;
  };

  const releaseUnattemptedToPending = async (targetIds: string[]) => {
    if (!targetIds.length) return;
    await safeExec.query(
      `UPDATE sheets_mirror_outbox
       SET status = 'pending',
           locked_at = NULL,
           worker_id = '',
           next_retry_at = NOW(),
           updated_at = NOW()
       WHERE id = ANY($1::text[])
         AND status = 'processing'`,
      [targetIds]
    ).catch(async () => {
      await safeExec.query(
        `UPDATE sheets_mirror_outbox
         SET status = 'pending',
             locked_at = NULL,
             worker_id = '',
             next_retry_at = NOW(),
             updated_at = NOW()
         WHERE id = ANY($1::text[])`,
        [targetIds]
      ).catch(() => undefined);
    });
  };

  const effectiveReceiptReserveMs = executionBudgetMs >= 10000 ? OUTBOX_RECEIPT_RESERVE_MS : 0;

  try {
    for (let batchIdx = 0; batchIdx < maxBatches; batchIdx++) {
      const elapsedMs = Date.now() - flushStartedMs;
      const availableBudgetMs = executionBudgetMs - elapsedMs - effectiveReceiptReserveMs;
      if (batchIdx > 0 && availableBudgetMs < 3000) {
        stoppedByBudget = true;
        await upsertSyncCheckpointSafe(
          safeExec,
          'google_sheets_mirror',
          cumulativeFailed > 0 ? 'warning' : 'ok',
          cumulativeSent,
          `TIME_BUDGET_PAUSE: توقف آمن بعد ${batchesCompleted} دفعة قبل انتهاء مهلة الخادم مع حجز وقت التحقق من الاستلام (${elapsedMs}ms).`,
          { batchId: lastBatchId, correlationId, batchesCompleted, cumulativeSent, pausedByBudget: true, receiptReserveMs: effectiveReceiptReserveMs },
          lastCursor
        );
        break;
      }

      const batchId = generateId('OBX_B');
      lastBatchId = batchId;
      const remainingBudgetMs = Math.max(3000, availableBudgetMs);
      const mirrorTimeoutMs = Math.min(resolveGasMirrorTimeoutMs(opts.timeoutMs, 24000), remainingBudgetMs);

      const claimedRows = await safeExec.withTransaction(async (tx) => {
        // PostgreSQL transaction-level advisory lock serializes overlapping Vercel/Cron/manual flush claims cleanly
        await runWithSavepoint(
          tx,
          'obx_advisory_lock',
          () => tx.query(`SELECT pg_advisory_xact_lock(92847109)`),
          undefined
        );

        if (batchIdx === 0) {
          const releasedStale = await runWithSavepoint(
            tx,
            'obx_release_stale_locks_full',
            async () => {
              await tx.query(
                `UPDATE sheets_mirror_outbox
                 SET retry_count = COALESCE(retry_count, 0) + 1,
                     status = CASE
                       WHEN COALESCE(retry_count, 0) + 1 >= GREATEST(1, COALESCE(max_retries, 8)) THEN 'dead_letter'
                       ELSE 'retry'
                     END,
                     last_error=CASE
                       WHEN COALESCE(NULLIF(TRIM(last_error), ''), '') <> '' THEN last_error
                       ELSE 'LOCK_TIMEOUT_RECOVERED: انتهت مهلة قفل المعالجة (>5 دقائق) قبل اكتمال الاستجابة من Apps Script.'
                     END,
                     error_category = CASE
                       WHEN COALESCE(NULLIF(TRIM(last_error), ''), '') <> '' THEN (
                         CASE
                           WHEN COALESCE(NULLIF(TRIM(error_category), ''), '') <> '' THEN error_category
                           WHEN last_error ~* 'UNAUTHORIZED|SYNC_API_SECRET|FORBIDDEN|HTTP_401|HTTP_403|غير صالح|غير متطابق' THEN 'auth'
                           WHEN last_error ~* 'non-frozen|الصفوف المجمدة|delete all' THEN 'sheet_frozen'
                           WHEN last_error ~* 'VALIDATION_ERROR|BLOCKED_BULK_DELETE|QUARANTINED_BULK_DELETE|HTTP_400|HTTP_404|HTTP_422' THEN 'validation'
                           WHEN last_error ~* 'RATE_LIMIT|429' THEN 'rate_limit'
                           WHEN last_error ~* 'HTTP 5\d{2}|500|502|503' THEN 'upstream_5xx'
                           WHEN last_error ~* 'ECONN|ENOTFOUND|FETCH|NETWORK' THEN 'network'
                           ELSE 'timeout'
                         END
                       )
                       ELSE 'timeout'
                     END,
                     last_attempt_at = COALESCE(last_attempt_at, locked_at, NOW()),
                     finished_at = NOW(),
                     next_retry_at = NOW() + INTERVAL '30 seconds',
                     locked_at = NULL,
                     worker_id = '',
                     updated_at = NOW(),
                     last_error_details_json = CASE
                       WHEN COALESCE(NULLIF(TRIM(last_error), ''), '') <> '' AND last_error_details_json IS NOT NULL
                         THEN last_error_details_json
                       ELSE jsonb_build_object(
                         'errorName', 'LockTimeoutError',
                         'errorMessage', 'LOCK_TIMEOUT_RECOVERED: stale processing lock exceeded 5 minutes',
                         'category', 'timeout',
                         'correlationId', $1::text,
                         'timestamp', NOW()::text
                       )
                     END,
                     error_history_json = COALESCE(error_history_json, '[]'::jsonb) || jsonb_build_array(
                       jsonb_build_object(
                         'at', NOW()::text,
                         'attempt', COALESCE(retry_count, 0) + 1,
                         'error', 'LOCK_TIMEOUT_RECOVERED: stale processing lock exceeded 5 minutes',
                         'category', CASE
                           WHEN COALESCE(NULLIF(TRIM(last_error), ''), '') <> '' AND COALESCE(NULLIF(TRIM(error_category), ''), '') <> ''
                             THEN error_category
                           ELSE 'timeout'
                         END,
                         'permanent', false,
                         'correlationId', $1::text
                       )
                     )
                 WHERE status = 'processing'
                   AND locked_at IS NOT NULL
                   AND locked_at < NOW() - INTERVAL '5 minutes'`,
                [correlationId]
              );
              return true;
            },
            false
          );
          if (!releasedStale) {
            await runWithSavepoint(
              tx,
              'obx_release_stale_locks_legacy',
              async () => {
                await tx.query(
                  `UPDATE sheets_mirror_outbox
                   SET retry_count = COALESCE(retry_count, 0) + 1,
                       status = CASE
                         WHEN COALESCE(retry_count, 0) + 1 >= GREATEST(1, COALESCE(max_retries, 8)) THEN 'dead_letter'
                         ELSE 'retry'
                       END,
                       last_error=CASE
                         WHEN COALESCE(NULLIF(TRIM(last_error), ''), '') <> '' THEN last_error
                         ELSE 'LOCK_TIMEOUT_RECOVERED: stale processing lock exceeded 5 minutes'
                       END,
                       next_retry_at = NOW() + INTERVAL '30 seconds',
                       locked_at = NULL,
                       worker_id = '',
                       updated_at = NOW()
                   WHERE status = 'processing'
                     AND locked_at IS NOT NULL
                     AND locked_at < NOW() - INTERVAL '5 minutes'`
                );
              },
              undefined
            );
          }
        }

        const claimParams = opts.targetOutboxId
          ? [workerId, batchLimit, opts.targetOutboxId]
          : (targetIdsList.length > 0 ? [workerId, batchLimit, targetIdsList] : [workerId, batchLimit]);
        const claimQ = await runWithSavepoint(
          tx,
          'obx_claim_rows_full',
          () =>
            tx.query(
              `WITH candidate AS (
                 SELECT o.id
                 FROM sheets_mirror_outbox o
                 WHERE o.status IN ('pending', 'retry')
                   AND o.next_retry_at <= NOW()
                   ${bulkFilterSql}
                   ${targetFilterSql}
                   AND NOT EXISTS (
                     SELECT 1
                     FROM sheets_mirror_outbox prev
                     WHERE prev.entity_type = o.entity_type
                       AND prev.entity_id = o.entity_id
                       AND prev.status IN ('pending', 'retry', 'processing')
                       ${opts.allowBulkDelete === true ? '' : `AND COALESCE(prev.action, '') <> 'deleteAllReservations'`}
                       AND (prev.created_at < o.created_at OR (prev.created_at = o.created_at AND prev.id < o.id))
                   )
                 ORDER BY o.created_at ASC, o.id ASC
                 LIMIT $2::int
                 FOR UPDATE SKIP LOCKED
               )
               UPDATE sheets_mirror_outbox o
               SET status = 'processing',
                   started_at = NOW(),
                   locked_at = NOW(),
                   worker_id = $1::text,
                   updated_at = NOW()
               FROM candidate
               WHERE o.id = candidate.id
               RETURNING o.*`,
              claimParams
            ),
          null as any
        );
        if (claimQ && Array.isArray(claimQ.rows)) {
          return claimQ.rows;
        }

        const legacyClaimQ = await tx.query(
          `WITH candidate AS (
             SELECT o.id
             FROM sheets_mirror_outbox o
             WHERE o.status IN ('pending', 'retry')
               AND o.next_retry_at <= NOW()
               ${bulkFilterSql}
               ${targetFilterSql}
               AND NOT EXISTS (
                 SELECT 1
                 FROM sheets_mirror_outbox prev
                 WHERE prev.entity_type = o.entity_type
                   AND prev.entity_id = o.entity_id
                   AND prev.status IN ('pending', 'retry', 'processing')
                   ${opts.allowBulkDelete === true ? '' : `AND COALESCE(prev.action, '') <> 'deleteAllReservations'`}
                   AND (prev.created_at < o.created_at OR (prev.created_at = o.created_at AND prev.id < o.id))
               )
             ORDER BY o.created_at ASC, o.id ASC
             LIMIT $2::int
             FOR UPDATE SKIP LOCKED
           )
           UPDATE sheets_mirror_outbox o
           SET status = 'processing',
               locked_at = NOW(),
               worker_id = $1::text,
               updated_at = NOW()
           FROM candidate
           WHERE o.id = candidate.id
           RETURNING o.*`,
          claimParams
        );
        return legacyClaimQ.rows || [];
      });

      if (claimedRows.length === 0) {
        break;
      }

      const allOrdered = [...claimedRows].sort((a: any, b: any) => {
        const ta = a.created_at instanceof Date ? a.created_at.getTime() : Date.parse(String(a.created_at || '')) || 0;
        const tb = b.created_at instanceof Date ? b.created_at.getTime() : Date.parse(String(b.created_at || '')) || 0;
        return ta !== tb ? ta - tb : str(a.id).localeCompare(str(b.id));
      });

      const orderedRows: any[] = [];
      let batchPreQuarantined = 0;
      for (const row of allOrdered) {
        if (opts.allowBulkDelete !== true && str(row.action) === 'deleteAllReservations') {
          await recordRowFailure(row, 'QUARANTINED_BULK_DELETE: deleteAllReservations محجور ولا يُنفذ تلقائياً لحماية البيانات.', 400, batchId);
          batchPreQuarantined++;
          cumulativePermanentFailed++;
          lastErrorCategory = 'validation';
        } else {
          orderedRows.push(row);
        }
      }
      cumulativeFailed += batchPreQuarantined;

      if (orderedRows.length === 0) {
        if (claimedRows.length < batchLimit) break;
        continue;
      }

      // Check prior uncertain/timed-out rows against GAS receipt ledger BEFORE re-sending to prevent duplicates
      let rowsToDispatch = orderedRows;
      let preVerifiedHasUpsert = false;
      if (shouldVerifyReceiptOnAbort) {
        const uncertainRows = orderedRows.filter(
          (r: any) => num(r.retry_count, 0) > 0 || str(r.error_category) === 'timeout' || /abort|timeout/i.test(str(r.last_error))
        );
        if (uncertainRows.length > 0) {
          const alreadyApplied = await verifyOutboxReceiptInGas(safeExec, fetchFn, uncertainRows, correlationId, batchId, mirrorTimeoutMs, cachedGasConfig);
          if (alreadyApplied.size > 0) {
            const verifiedList = Array.from(alreadyApplied);
            preVerifiedHasUpsert = uncertainRows.some((r: any) => alreadyApplied.has(str(r.id)) && str(r.action) === 'upsertReservation');
            await markIdsCompleted(verifiedList, batchId);
            cumulativeSent += verifiedList.length;
            lastCursor = verifiedList[verifiedList.length - 1] || lastCursor;
            rowsToDispatch = orderedRows.filter((r: any) => !alreadyApplied.has(str(r.id)));
          }
        }
      }

      if (rowsToDispatch.length === 0) {
        batchesCompleted++;
        const receiptAt = new Date().toISOString();
        latestReceiptMeta = {
          at: receiptAt,
          batchId,
          correlationId,
          gasScriptVersion: '',
          protectedMode: false,
          count: cumulativeSent
        };
        await upsertSyncCheckpointSafe(
          safeExec,
          'google_apps_script_sheets',
          'ok',
          cumulativeSent,
          '',
          {
            lastBatchSucceeded: cumulativeSent,
            cumulativeSent,
            batchesCompleted,
            durationMs: Math.max(1, Date.now() - flushStartedMs),
            correlationId,
            batchId,
            verifiedByReceipt: true,
            ...(preVerifiedHasUpsert ? { lastSuccessfulUpsertAt: receiptAt } : {})
          },
          lastCursor
        );
        await upsertSyncCheckpointSafe(
          safeExec,
          'google_sheets_mirror',
          'ok',
          cumulativeSent,
          '',
          {
            lastBatchSucceeded: cumulativeSent,
            cumulativeSent,
            correlationId,
            batchId,
            batchesCompleted,
            verifiedByReceipt: true,
            ...(preVerifiedHasUpsert ? { lastSuccessfulUpsertAt: receiptAt } : {})
          },
          lastCursor
        );
        await upsertSyncCheckpointSafe(
          safeExec,
          'google_apps_script_outbox_receipt',
          'ok',
          cumulativeSent,
          '',
          {
            receiptAt,
            batchId,
            correlationId,
            receiptCount: cumulativeSent,
            verifiedByReceipt: true
          },
          lastCursor
        );
        if (claimedRows.length < batchLimit) break;
        continue;
      }

      const items = rowsToDispatch.map((r: any) => {
        const parsedPayload = typeof r.payload === 'string' ? JSON.parse(r.payload) : (r.payload || {});
        const cleanAction = str(r.action);
        return {
          id: str(r.id),
          idempotencyKey: str(r.idempotency_key) || buildOutboxIdempotencyKey(str(r.entity_type), str(r.entity_id), cleanAction, parsedPayload),
          entityType: str(r.entity_type),
          entityId: str(r.entity_id),
          action: cleanAction,
          payload: slimOutboxMirrorItemPayload(cleanAction, parsedPayload)
        };
      });

      const hasRetryTimeouts = rowsToDispatch.some(
        (r: any) => num(r.retry_count, 0) > 0 && (str(r.error_category) === 'timeout' || /abort|timeout/i.test(str(r.last_error)))
      );
      const serializedBytes = Buffer.byteLength(JSON.stringify(items), 'utf8');
      let effectiveSubChunkSize = Math.min(adaptiveSubChunkSize, items.length);
      if (hasRetryTimeouts || serializedBytes > OUTBOX_HEAVY_PAYLOAD_BYTES_THRESHOLD) {
        effectiveSubChunkSize = Math.min(effectiveSubChunkSize, OUTBOX_MAX_RETRY_SUBCHUNK_SIZE);
      }
      effectiveSubChunkSize = Math.max(1, effectiveSubChunkSize);

      const subChunks: Array<{ rows: any[]; items: typeof items }> = [];
      for (let i = 0; i < items.length; i += effectiveSubChunkSize) {
        subChunks.push({
          rows: rowsToDispatch.slice(i, i + effectiveSubChunkSize),
          items: items.slice(i, i + effectiveSubChunkSize)
        });
      }

      let chunkAborted = false;
      for (let chunkIdx = 0; chunkIdx < subChunks.length; chunkIdx++) {
        const chunk = subChunks[chunkIdx];
        const chunkBatchId = subChunks.length > 1 ? `${batchId}_C${chunkIdx + 1}` : batchId;
        const chunkAvailableMs = executionBudgetMs - (Date.now() - flushStartedMs) - effectiveReceiptReserveMs;
        if (chunkIdx > 0 && chunkAvailableMs < 3000) {
          const deferredIds = subChunks.slice(chunkIdx).flatMap((c) => c.rows.map((r: any) => str(r.id)).filter(Boolean));
          await releaseUnattemptedToPending(deferredIds);
          stoppedByBudget = true;
          chunkAborted = true;
          break;
        }
        const chunkRemainingBudgetMs = Math.max(3000, chunkAvailableMs);
        const chunkTimeoutMs = Math.min(mirrorTimeoutMs, chunkRemainingBudgetMs);
        let lastHttpStatus = 0;
        let lastRawBody = '';

        try {
          const dispatch = await callGasMirrorAction(
            safeExec,
            'syncFromNeonMirror',
            { correlationId, batchId: chunkBatchId, items: chunk.items },
            fetchFn,
            chunkTimeoutMs,
            cachedGasConfig
          );

          if (dispatch.missingConfigError || dispatch.urlError || !dispatch.callRes) {
            const cfgErrMsg = dispatch.urlError || dispatch.missingConfigError || 'INVALID_GAS_URL';
            for (const row of chunk.rows) {
              const cls = await recordRowFailure(row, cfgErrMsg, 400, chunkBatchId);
              cumulativeFailed++;
              if (cls.permanent) cumulativePermanentFailed++;
            }
            for (let restIdx = chunkIdx + 1; restIdx < subChunks.length; restIdx++) {
              for (const row of subChunks[restIdx].rows) {
                const cls = await recordRowFailure(row, cfgErrMsg, 400, chunkBatchId);
                cumulativeFailed++;
                if (cls.permanent) cumulativePermanentFailed++;
              }
            }
            lastErrorCategory = 'validation';
            chunkAborted = true;
            break;
          }

          const callRes = dispatch.callRes;
          lastHttpStatus = callRes.statusCode;
          lastRawBody = callRes.rawText;
          const parsed = callRes.parsed;
          if (!callRes.httpOk || !parsed?.success) {
            const errMsg = callRes.errorMessage || parsed?.message || parsed?.error || `GAS HTTP ${callRes.statusCode}`;
            const callErr: any = new Error(errMsg);
            callErr.httpStatus = callRes.statusCode;
            callErr.responseBody = callRes.rawText;
            throw callErr;
          }

          const rawResults = Array.isArray(parsed.results)
            ? parsed.results
            : (Array.isArray(parsed.data?.results) ? parsed.data.results : null);
          const rawFailedItems = Array.isArray(parsed.failedItems)
            ? parsed.failedItems
            : (Array.isArray(parsed.data?.failedItems) ? parsed.data.failedItems : null);

          if (rawResults || rawFailedItems) {
            const failedById = new Map<string, string>();
            if (rawFailedItems) {
              for (const fi of rawFailedItems) {
                if (!fi || typeof fi !== 'object') continue;
                const targetId = str(fi.id) || (typeof fi.index === 'number' && chunk.rows[fi.index] ? str(chunk.rows[fi.index].id) : '');
                if (targetId) {
                  failedById.set(targetId, str(fi.error || fi.message || 'GAS_ITEM_FAILED'));
                }
              }
            }
            if (rawResults) {
              for (let idx = 0; idx < rawResults.length; idx++) {
                const r = rawResults[idx];
                if (!r || typeof r !== 'object') continue;
                const targetId = str(r.id) || (typeof r.index === 'number' && chunk.rows[r.index] ? str(chunk.rows[r.index].id) : (chunk.rows[idx] ? str(chunk.rows[idx].id) : ''));
                if (!targetId) continue;
                const itemOk = r.ok === true || r.success === true || r.status === 'sent' || r.status === 'completed' || r.status === 'applied' || r.status === 'ok' || r.status === 'deduplicated';
                if (!itemOk && (r.ok === false || r.success === false || r.status === 'failed' || r.status === 'dead_letter' || r.status === 'error' || r.error)) {
                  failedById.set(targetId, str(r.error || r.message || 'GAS_ITEM_FAILED'));
                }
              }
            }

            const succeededIds = chunk.rows.map((r: any) => str(r.id)).filter((id) => id && !failedById.has(id));
            const failedRows = chunk.rows.filter((r: any) => failedById.has(str(r.id)));

            if (succeededIds.length > 0) {
              await markIdsCompleted(succeededIds, chunkBatchId);
              cumulativeSent += succeededIds.length;
              if (chunkIdx === subChunks.length - 1 || failedRows.length > 0) batchesCompleted++;
              lastCursor = succeededIds[succeededIds.length - 1] || lastCursor;
              const gasVer = str(parsed?.data?.gasScriptVersion);
              const hasUpsertRes = chunk.rows.some((r: any) => str(r.action) === 'upsertReservation' && succeededIds.includes(str(r.id)));
              const receiptAt = str(parsed?.data?.lastReceiptAt) || new Date().toISOString();
              const protectedModeFlag = Boolean(parsed?.data?.protectedMode ?? parsed?.data?.frozenRowsProtected);
              latestReceiptMeta = {
                at: receiptAt,
                batchId: chunkBatchId,
                correlationId,
                gasScriptVersion: gasVer,
                protectedMode: protectedModeFlag,
                count: succeededIds.length
              };
              await upsertSyncCheckpointSafe(
                safeExec,
                'google_apps_script_sheets',
                'ok',
                succeededIds.length,
                '',
                {
                  lastBatchSucceeded: succeededIds.length,
                  cumulativeSent,
                  batchesCompleted,
                  durationMs: Math.max(1, Date.now() - flushStartedMs),
                  correlationId,
                  batchId: chunkBatchId,
                  gasScriptVersion: gasVer,
                  authSource: str(dispatch.flowDiag?.secret?.source || ''),
                  gasUrlSource: str(dispatch.flowDiag?.gasUrl?.source || ''),
                  ...(hasUpsertRes ? { lastSuccessfulUpsertAt: receiptAt } : {})
                },
                lastCursor
              );
              await upsertSyncCheckpointSafe(
                safeExec,
                'google_sheets_mirror',
                'ok',
                cumulativeSent,
                '',
                {
                  lastBatchSucceeded: succeededIds.length,
                  cumulativeSent,
                  batchesCompleted,
                  correlationId,
                  batchId: chunkBatchId,
                  gasScriptVersion: gasVer,
                  ...(hasUpsertRes ? { lastSuccessfulUpsertAt: receiptAt } : {})
                },
                lastCursor
              );
              await upsertSyncCheckpointSafe(
                safeExec,
                'google_apps_script_outbox_receipt',
                'ok',
                succeededIds.length,
                '',
                {
                  receiptAt,
                  batchId: chunkBatchId,
                  correlationId,
                  gasScriptVersion: gasVer,
                  protectedMode: protectedModeFlag,
                  receiptCount: num(parsed?.data?.receiptCount, succeededIds.length),
                  authSource: str(dispatch.flowDiag?.secret?.source || ''),
                  gasUrlSource: str(dispatch.flowDiag?.gasUrl?.source || ''),
                  receivedVia: str(parsed?.data?.receivedVia || 'payload.syncSecret')
                },
                lastCursor
              );
            }

            for (const row of failedRows) {
              const msg = failedById.get(str(row.id)) || 'GAS_ITEM_FAILED';
              const cls = await recordRowFailure(row, msg, lastHttpStatus, chunkBatchId, lastRawBody);
              cumulativeFailed++;
              lastErrorCategory = cls.category;
              if (cls.permanent) cumulativePermanentFailed++;
              if (cls.category === 'auth') {
                haltedByAuth = true;
                lastAuthError = msg;
              }
              if (cls.category === 'sheet_frozen') haltedBySheetError = true;
            }

            if (haltedByAuth || haltedBySheetError || failedRows.length > 0) {
              chunkAborted = true;
              break;
            }
            continue;
          }

          const ids = chunk.items.map((x) => x.id);
          await markIdsCompleted(ids, chunkBatchId);
          cumulativeSent += ids.length;
          if (chunkIdx === subChunks.length - 1) batchesCompleted++;
          lastCursor = ids[ids.length - 1] || lastCursor;
          const gasVer = str(parsed?.data?.gasScriptVersion);
          const hasUpsertRes = chunk.items.some((x) => x.action === 'upsertReservation');
          const receiptAt = str(parsed?.data?.lastReceiptAt) || new Date().toISOString();
          const protectedModeFlag = Boolean(parsed?.data?.protectedMode ?? parsed?.data?.frozenRowsProtected);
          latestReceiptMeta = {
            at: receiptAt,
            batchId: chunkBatchId,
            correlationId,
            gasScriptVersion: gasVer,
            protectedMode: protectedModeFlag,
            count: ids.length
          };
          await upsertSyncCheckpointSafe(
            safeExec,
            'google_apps_script_sheets',
            'ok',
            ids.length,
            '',
            {
              lastBatchSucceeded: ids.length,
              cumulativeSent,
              batchesCompleted,
              durationMs: Math.max(1, Date.now() - flushStartedMs),
              correlationId,
              batchId: chunkBatchId,
              gasScriptVersion: gasVer,
              authSource: str(dispatch.flowDiag?.secret?.source || ''),
              gasUrlSource: str(dispatch.flowDiag?.gasUrl?.source || ''),
              ...(hasUpsertRes ? { lastSuccessfulUpsertAt: receiptAt } : {})
            },
            lastCursor
          );
          await upsertSyncCheckpointSafe(
            safeExec,
            'google_sheets_mirror',
            'ok',
            cumulativeSent,
            '',
            {
              lastBatchSucceeded: ids.length,
              cumulativeSent,
              batchesCompleted,
              correlationId,
              batchId: chunkBatchId,
              gasScriptVersion: gasVer,
              ...(hasUpsertRes ? { lastSuccessfulUpsertAt: receiptAt } : {})
            },
            lastCursor
          );
          await upsertSyncCheckpointSafe(
            safeExec,
            'google_apps_script_outbox_receipt',
            'ok',
            ids.length,
            '',
            {
              receiptAt,
              batchId: chunkBatchId,
              correlationId,
              gasScriptVersion: gasVer,
              protectedMode: protectedModeFlag,
              receiptCount: num(parsed?.data?.receiptCount, ids.length),
              authSource: str(dispatch.flowDiag?.secret?.source || ''),
              gasUrlSource: str(dispatch.flowDiag?.gasUrl?.source || ''),
              receivedVia: str(parsed?.data?.receivedVia || 'payload.syncSecret')
            },
            lastCursor
          );
        } catch (err: any) {
          const firstRow = chunk.rows[0] || {};
          const detail = extractDetailedOutboxError(err, {
            httpStatus: lastHttpStatus || Number(err?.httpStatus || err?.statusCode || 0),
            responseBody: lastRawBody || str(err?.responseBody || err?.rawText),
            correlationId,
            action: str(firstRow.action || 'syncFromNeonMirror'),
            entityType: str(firstRow.entity_type || 'Batch'),
            entityId: str(firstRow.entity_id || `${chunk.rows.length}_items`)
          });
          const cls = classifyOutboxMirrorError(detail.formattedMessage, detail.httpStatus);
          lastErrorCategory = cls.category;

          if (cls.category === 'timeout') {
            adaptiveSubChunkSize = Math.max(2, Math.floor(adaptiveSubChunkSize / 2));
          }

          // Before marking a timeout/abort/network batch failed, verify with GAS whether records were actually written
          let remainingFailedRows = chunk.rows;
          if (shouldVerifyReceiptOnAbort && (cls.category === 'timeout' || cls.category === 'network')) {
            const verifiedApplied = await verifyOutboxReceiptInGas(safeExec, fetchFn, chunk.rows, correlationId, chunkBatchId, chunkTimeoutMs, cachedGasConfig);
            if (verifiedApplied.size > 0) {
              const confirmedIds = Array.from(verifiedApplied);
              const recoveredHasUpsert = chunk.rows.some((r: any) => verifiedApplied.has(str(r.id)) && str(r.action) === 'upsertReservation');
              await markIdsCompleted(confirmedIds, chunkBatchId);
              cumulativeSent += confirmedIds.length;
              batchesCompleted++;
              lastCursor = confirmedIds[confirmedIds.length - 1] || lastCursor;
              remainingFailedRows = chunk.rows.filter((r: any) => !verifiedApplied.has(str(r.id)));
              const recoveredAt = new Date().toISOString();
              latestReceiptMeta = {
                at: recoveredAt,
                batchId: chunkBatchId,
                correlationId,
                gasScriptVersion: '',
                protectedMode: false,
                count: confirmedIds.length
              };
              await upsertSyncCheckpointSafe(safeExec, 'google_apps_script_sheets', remainingFailedRows.length === 0 ? 'ok' : 'warning', confirmedIds.length, '', {
                lastBatchSucceeded: confirmedIds.length,
                cumulativeSent,
                batchesCompleted,
                correlationId,
                batchId: chunkBatchId,
                verifiedByReceipt: true,
                ...(recoveredHasUpsert ? { lastSuccessfulUpsertAt: recoveredAt } : {})
              }, lastCursor);
              await upsertSyncCheckpointSafe(safeExec, 'google_sheets_mirror', remainingFailedRows.length === 0 ? 'ok' : 'warning', cumulativeSent, '', {
                lastBatchSucceeded: confirmedIds.length,
                cumulativeSent,
                batchesCompleted,
                correlationId,
                batchId: chunkBatchId,
                verifiedByReceipt: true,
                ...(recoveredHasUpsert ? { lastSuccessfulUpsertAt: recoveredAt } : {})
              }, lastCursor);
              await upsertSyncCheckpointSafe(safeExec, 'google_apps_script_outbox_receipt', 'ok', confirmedIds.length, '', {
                receiptAt: recoveredAt,
                batchId: chunkBatchId,
                correlationId,
                receiptCount: confirmedIds.length,
                verifiedByReceipt: true
              }, lastCursor);
            }
          }

          const unattemptedRows = subChunks.slice(chunkIdx + 1).flatMap((c) => c.rows);
          if (unattemptedRows.length > 0) {
            const unattemptedIds = unattemptedRows.map((r: any) => str(r.id)).filter(Boolean);
            await releaseUnattemptedToPending(unattemptedIds);
          }

          for (const row of remainingFailedRows) {
            const rowCls = await recordRowFailure(row, err, detail.httpStatus, chunkBatchId, detail.responseBody);
            cumulativeFailed++;
            if (rowCls.permanent) cumulativePermanentFailed++;
          }

          if (remainingFailedRows.length > 0) {
            await upsertSyncCheckpointSafe(safeExec, 'google_apps_script_sheets', 'error', remainingFailedRows.length, detail.formattedMessage, {
              category: cls.category,
              permanent: cls.permanent,
              httpStatus: detail.httpStatus,
              durationMs: Math.max(1, Date.now() - flushStartedMs),
              correlationId,
              batchId: chunkBatchId,
              adaptiveSubChunkSize
            }, lastCursor);
            await upsertSyncCheckpointSafe(safeExec, 'google_sheets_mirror', 'error', remainingFailedRows.length, detail.formattedMessage, {
              category: cls.category,
              correlationId,
              batchId: chunkBatchId,
              adaptiveSubChunkSize
            }, lastCursor);
            await logBackendError(safeExec, 'syncService', 'flushSheetsMirrorOutbox', err instanceof Error ? err : new Error(detail.formattedMessage), {
              batchSize: remainingFailedRows.length,
              unattemptedReleasedCount: unattemptedRows.length,
              permanent: cls.permanent,
              category: cls.category,
              httpStatus: detail.httpStatus,
              errorName: detail.errorName,
              responseBody: detail.responseBody.slice(0, 240),
              correlationId,
              batchId: chunkBatchId
            }).catch(() => undefined);
          }

          if (cls.category === 'auth') {
            haltedByAuth = true;
            lastAuthError = detail.formattedMessage;
          }
          if (cls.category === 'sheet_frozen') {
            haltedBySheetError = true;
          }
          chunkAborted = true;
          break;
        }
      }

      if (chunkAborted || claimedRows.length < batchLimit) {
        break;
      }
    }
  } finally {
    if (!hasExplicitTargets) {
      await releaseOutboxDistributedLease(safeExec, workerId);
    }
  }

  return {
    sent: cumulativeSent,
    failed: cumulativeFailed,
    skipped: false,
    batchesCompleted,
    ...(lastCursor ? { lastCursor } : {}),
    ...(lastBatchId ? { batchId: lastBatchId } : {}),
    ...(latestReceiptMeta ? { receipt: latestReceiptMeta } : {}),
    ...(stoppedByBudget ? { stoppedByBudget } : {}),
    ...(cumulativeFailed > 0 ? { permanentFailed: cumulativePermanentFailed, errorCategory: lastErrorCategory } : {}),
    ...(haltedByAuth ? { haltedByAuth: true, authError: lastAuthError } : {}),
    ...(haltedBySheetError ? { haltedBySheetError: true } : {}),
    correlationId,
    durationMs: Math.max(1, Date.now() - flushStartedMs)
  };
}

export async function testOutboxSingleUpsert(
  executor: DbExecutor,
  opts: {
    reservationNumber?: string;
    reservationId?: string;
    reservationPayload?: Record<string, any>;
    isolatedTest?: boolean;
    verifyReceiptWithGas?: boolean;
  } = {},
  fetchFn: typeof fetch = fetch
): Promise<{
  ok: boolean;
  correlationId: string;
  outboxId: string;
  reservationNumber: string;
  entityId: string;
  outboxStatus: string;
  sent: number;
  failed: number;
  haltedByAuth: boolean;
  receiptVerified: boolean;
  isolatedTest: boolean;
  errorMessage: string;
  durationMs: number;
}> {
  const startedMs = Date.now();
  const safeExec = ensureDbExecutor(executor);
  const correlationId = generateId('COR');
  const isIsolated = opts.isolatedTest === true;

  const authCheck = await verifyGasMirrorAuth(safeExec, fetchFn);
  if (!authCheck.configured || authCheck.authValid === false) {
    return {
      ok: false,
      correlationId: authCheck.correlationId || correlationId,
      outboxId: '',
      reservationNumber: str(opts.reservationNumber || (isIsolated ? 'RG-HEALTH-TEST-1' : '')),
      entityId: str(opts.reservationId || (isIsolated ? 'RES_HEALTH_TEST_1' : '')),
      outboxStatus: authCheck.configured ? 'halted_auth' : 'not_configured',
      sent: 0,
      failed: 0,
      haltedByAuth: authCheck.authValid === false,
      receiptVerified: false,
      isolatedTest: isIsolated,
      errorMessage: authCheck.message,
      durationMs: Math.max(1, Date.now() - startedMs)
    };
  }

  let sampleRes: any = opts.reservationPayload || null;
  if (!sampleRes) {
    const resNumFilter = str(opts.reservationNumber);
    const resIdFilter = str(opts.reservationId);
    if (isIsolated && !resNumFilter && !resIdFilter) {
      const nowIso = new Date().toISOString();
      sampleRes = {
        id: 'RES_HEALTH_TEST_1',
        reservationNumber: 'RG-HEALTH-TEST-1',
        sourceReservationId: 'RG-HEALTH-TEST-1',
        referenceNumber: 'REF-HEALTH-TEST-1',
        customerName: 'عميل اختبار صحة المزامنة',
        customerPhone: '0500000000',
        customerIdNumber: '',
        carType: 'Test Sedan',
        pickupBranch: 'Health Check Branch',
        returnBranch: 'Health Check Branch',
        pickupDate: nowIso.slice(0, 10),
        returnDate: nowIso.slice(0, 10),
        originalStatusAr: 'مكتمل',
        internalStatus: 'completed',
        totalAmount: 0,
        extensionsCount: 0,
        isIsolatedHealthTest: true,
        updatedAt: nowIso
      };
    } else {
      const resQ = await safeExec.query(
        resNumFilter
          ? `SELECT * FROM reservations WHERE deleted_at IS NULL AND reservation_number = $1::text LIMIT 1`
          : (resIdFilter
            ? `SELECT * FROM reservations WHERE deleted_at IS NULL AND id = $1::text LIMIT 1`
            : `SELECT * FROM reservations WHERE deleted_at IS NULL ORDER BY updated_at DESC NULLS LAST, created_at DESC LIMIT 1`),
        resNumFilter ? [resNumFilter] : (resIdFilter ? [resIdFilter] : [])
      ).catch(() => ({ rows: [] as any[] }));
      const row = resQ.rows?.[0];
      if (!row) {
        return {
          ok: false,
          correlationId,
          outboxId: '',
          reservationNumber: resNumFilter,
          entityId: resIdFilter,
          outboxStatus: 'no_sample_reservation',
          sent: 0,
          failed: 0,
          haltedByAuth: false,
          receiptVerified: false,
          isolatedTest: isIsolated,
          errorMessage: 'NO_RESERVATION_FOUND: لا يوجد حجز نشط في Neon PostgreSQL لاختبار upsertReservation عبر Outbox.',
          durationMs: Math.max(1, Date.now() - startedMs)
        };
      }
      sampleRes = {
        id: str(row.id),
        reservationNumber: str(row.reservation_number),
        sourceReservationId: str(row.source_reservation_id || row.reservation_number),
        referenceNumber: str(row.reference_number),
        customerName: str(row.customer_name),
        customerPhone: str(row.customer_phone),
        customerIdNumber: str(row.customer_id_number),
        carType: str(row.car_type),
        pickupBranch: str(row.pickup_branch),
        returnBranch: str(row.return_branch),
        pickupDate: row.pickup_date instanceof Date ? row.pickup_date.toISOString() : str(row.pickup_date),
        returnDate: row.return_date instanceof Date ? row.return_date.toISOString() : str(row.return_date),
        originalStatusAr: str(row.original_status_ar),
        internalStatus: str(row.internal_status),
        totalAmount: num(row.total_amount, 0),
        extensionsCount: num(row.extensions_count, 0),
        updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : (str(row.updated_at) || new Date().toISOString())
      };
    }
  }

  const reservationNumber = str(sampleRes.reservationNumber || sampleRes.sourceReservationId || sampleRes.id);
  const entityId = str(sampleRes.id || reservationNumber);
  const idempotencyKey = `outbox-real-upsert-test:${reservationNumber}:${correlationId}`;

  const enq = await enqueueSheetsMirror(
    safeExec as unknown as DbClient,
    'Reservation',
    entityId,
    'upsertReservation',
    {
      ...sampleRes,
      reservationNumber,
      idempotencyKey,
      correlationId
    }
  );
  const outboxId = str(enq.outboxId);

  const flushRes = await flushSheetsMirrorOutbox(safeExec, fetchFn, {
    targetOutboxId: outboxId,
    batchSize: 1,
    maxBatches: 1,
    verifyAuthBeforeSend: false,
    correlationId
  });

  let receiptVerified = Boolean(flushRes.sent > 0 && flushRes.receipt?.at);
  if (flushRes.sent > 0 && opts.verifyReceiptWithGas !== false) {
    try {
      const rec = await verifyOutboxReceiptInGas(
        safeExec,
        fetchFn,
        [{ id: outboxId, idempotency_key: idempotencyKey, entity_type: 'Reservation', entity_id: entityId, action: 'upsertReservation', payload: sampleRes }],
        correlationId,
        str(flushRes.batchId || correlationId),
        10000
      );
      if (rec.has(outboxId)) receiptVerified = true;
    } catch {
      // Non-fatal if GAS endpoint doesn't implement verifyOutboxReceipt
    }
  }

  const rowQ = await safeExec.query<{ status: string; last_error: string }>(
    `SELECT status, last_error FROM sheets_mirror_outbox WHERE id = $1::text LIMIT 1`,
    [outboxId]
  ).catch(() => ({ rows: [] as Array<{ status: string; last_error: string }> }));

  const outboxStatus = str(rowQ.rows?.[0]?.status) || (flushRes.sent > 0 ? 'completed' : (flushRes.haltedByAuth ? 'dead_letter' : 'retry'));
  const ok = Boolean(flushRes.sent > 0 && !flushRes.haltedByAuth);
  if (ok) {
    const upsertAt = str(flushRes.receipt?.at) || new Date().toISOString();
    await upsertSyncCheckpointSafe(
      safeExec,
      'google_sheets_mirror',
      'ok',
      flushRes.sent,
      '',
      {
        lastSuccessfulUpsertAt: upsertAt,
        lastUpsertOutboxId: outboxId,
        lastUpsertEntityId: entityId,
        lastUpsertReservationNumber: reservationNumber,
        lastUpsertCorrelationId: flushRes.correlationId || correlationId,
        receiptVerified
      },
      outboxId
    );
  }
  const errorMessage = ok
    ? ''
    : redactSensitiveText(flushRes.authError || rowQ.rows?.[0]?.last_error || `OUTBOX_UPSERT_TEST_FAILED:${flushRes.errorCategory || 'unknown'}`);

  return {
    ok,
    correlationId: flushRes.correlationId || correlationId,
    outboxId,
    reservationNumber,
    entityId,
    outboxStatus,
    sent: flushRes.sent,
    failed: flushRes.failed,
    haltedByAuth: Boolean(flushRes.haltedByAuth),
    receiptVerified,
    isolatedTest: Boolean(sampleRes.isIsolatedHealthTest || isIsolated),
    errorMessage,
    durationMs: Math.max(1, Date.now() - startedMs)
  };
}

export async function testOutboxThreeWaySuite(
  executor: DbExecutor,
  opts: {
    verifyReceiptWithGas?: boolean;
  } = {},
  fetchFn: typeof fetch = fetch
): Promise<{
  ok: boolean;
  correlationId: string;
  httpStatus: number;
  gasScriptVersion: string;
  authSource: string;
  gasUrlSource: string;
  sent: number;
  failed: number;
  receiptVerifiedCount: number;
  haltedByAuth: boolean;
  errorMessage: string;
  items: Array<{
    action: string;
    entityType: string;
    entityId: string;
    outboxId: string;
    idempotencyKey: string;
    outboxStatus: string;
    receiptConfirmed: boolean;
  }>;
  durationMs: number;
}> {
  const startedMs = Date.now();
  const safeExec = ensureDbExecutor(executor);
  const correlationId = generateId('COR');

  const authCheck = await verifyGasMirrorAuth(safeExec, fetchFn);
  const authSource = str(authCheck.diagnostics?.authSource || authCheck.diagnostics?.flow?.secret?.source || 'unknown');
  const gasUrlSource = str(authCheck.diagnostics?.flow?.gasUrl?.source || 'unknown');
  const gasScriptVersion = str(authCheck.diagnostics?.deploymentVersion || authCheck.diagnostics?.gasDiagnostics?.gasScriptVersion);

  if (authCheck.authValid === false) {
    return {
      ok: false,
      correlationId: authCheck.correlationId || correlationId,
      httpStatus: num(authCheck.statusCode, 0),
      gasScriptVersion,
      authSource,
      gasUrlSource,
      sent: 0,
      failed: 0,
      receiptVerifiedCount: 0,
      haltedByAuth: true,
      errorMessage: authCheck.message,
      items: [],
      durationMs: Math.max(1, Date.now() - startedMs)
    };
  }

  const nowIsoStr = new Date().toISOString();
  const resKey = `outbox-3way-test:res:RG-HEALTH-TEST-1:${correlationId}`;
  const fuKey = `outbox-3way-test:fu:FU_HEALTH_TEST_1:${correlationId}`;
  const setKey = `outbox-3way-test:set:__mirror_outbox_test_setting:${correlationId}`;

  const testSpecs = [
    {
      entityType: 'Reservation',
      entityId: 'RG-HEALTH-TEST-1',
      action: 'upsertReservation',
      idempotencyKey: resKey,
      payload: {
        id: 'RG-HEALTH-TEST-1',
        reservationNumber: 'RG-HEALTH-TEST-1',
        sourceReservationId: 'RG-HEALTH-TEST-1',
        referenceNumber: 'RG-HEALTH-TEST-1',
        customerName: '__OUTBOX_TEST_RECORD__',
        customerPhone: '0000000000',
        carType: 'TEST_ONLY',
        originalStatusCode: 'TEST',
        originalStatusAr: 'اختبار آمن',
        internalStatus: 'test',
        totalAmount: 0,
        extensionsCount: 0,
        updatedAt: nowIsoStr,
        idempotencyKey: resKey,
        correlationId
      }
    },
    {
      entityType: 'FollowUp',
      entityId: 'FU_HEALTH_TEST_1',
      action: 'appendFollowUp',
      idempotencyKey: fuKey,
      payload: {
        id: 'FU_HEALTH_TEST_1',
        reservationId: 'RG-HEALTH-TEST-1',
        reservationNumber: 'RG-HEALTH-TEST-1',
        employeeId: 'SYSTEM_TEST',
        employeeName: 'HealthCenterTest',
        followUpType: 'outbox_test',
        status: 'test',
        note: `__OUTBOX_TEST_FOLLOWUP__:${correlationId}`,
        createdAt: nowIsoStr,
        updatedAt: nowIsoStr,
        idempotencyKey: fuKey,
        correlationId
      }
    },
    {
      entityType: 'Setting',
      entityId: '__mirror_outbox_test_setting',
      action: 'upsertSetting',
      idempotencyKey: setKey,
      payload: {
        key: '__mirror_outbox_test_setting',
        value: `${correlationId}@${nowIsoStr}`,
        updatedBy: 'HealthCenterThreeWayTest',
        idempotencyKey: setKey,
        correlationId
      }
    }
  ];

  const enqueuedRows: Array<{
    outboxId: string;
    entityType: string;
    entityId: string;
    action: string;
    idempotencyKey: string;
    payload: Record<string, any>;
  }> = [];

  for (const spec of testSpecs) {
    const enq = await enqueueSheetsMirror(
      safeExec as unknown as DbClient,
      spec.entityType,
      spec.entityId,
      spec.action,
      spec.payload
    );
    enqueuedRows.push({
      outboxId: str(enq.outboxId),
      entityType: spec.entityType,
      entityId: spec.entityId,
      action: spec.action,
      idempotencyKey: spec.idempotencyKey,
      payload: spec.payload
    });
  }

  const targetIds = enqueuedRows.map((x) => x.outboxId).filter(Boolean);
  const flushRes = await flushSheetsMirrorOutbox(safeExec, fetchFn, {
    targetOutboxIds: targetIds,
    batchSize: targetIds.length || 3,
    maxBatches: 1,
    verifyAuthBeforeSend: false,
    verifyReceiptOnAbort: true,
    correlationId
  });

  const receiptCandidateRows = enqueuedRows.map((x) => ({
    id: x.outboxId,
    entity_type: x.entityType,
    entity_id: x.entityId,
    action: x.action,
    idempotency_key: x.idempotencyKey,
    payload: x.payload
  }));

  const verifiedIds = (opts.verifyReceiptWithGas !== false && flushRes.sent > 0)
    ? await verifyOutboxReceiptInGas(
        safeExec,
        fetchFn,
        receiptCandidateRows,
        correlationId,
        str(flushRes.batchId || 'OBX_3WAY'),
        10000
      )
    : new Set<string>();

  const statusQ = await safeExec.query<{ id: string; status: string; last_error: string }>(
    `SELECT id, status, last_error FROM sheets_mirror_outbox WHERE id = ANY($1::text[])`,
    [targetIds]
  ).catch(() => ({ rows: [] as Array<{ id: string; status: string; last_error: string }> }));
  const statusMap = new Map<string, { status: string; lastError: string }>();
  for (const r of statusQ.rows || []) {
    statusMap.set(str(r.id), { status: str(r.status), lastError: str(r.last_error) });
  }

  const resultItems = enqueuedRows.map((x) => {
    const dbState = statusMap.get(x.outboxId);
    const outboxStatus = dbState?.status || (flushRes.sent > 0 ? 'completed' : (flushRes.haltedByAuth ? 'dead_letter' : 'retry'));
    const receiptConfirmed = Boolean(
      verifiedIds.has(x.outboxId) ||
      (flushRes.receipt && flushRes.receipt.count >= enqueuedRows.length && outboxStatus === 'completed')
    );
    return {
      action: x.action,
      entityType: x.entityType,
      entityId: x.entityId,
      outboxId: x.outboxId,
      idempotencyKey: x.idempotencyKey,
      outboxStatus,
      receiptConfirmed
    };
  });

  const allCompleted = resultItems.every((i) => i.outboxStatus === 'completed' || i.outboxStatus === 'sent');
  const receiptVerifiedCount = resultItems.filter((i) => i.receiptConfirmed).length;
  const ok = Boolean(flushRes.sent === 3 && flushRes.failed === 0 && !flushRes.haltedByAuth && allCompleted);
  const firstDbErr = Array.from(statusMap.values()).map((v) => v.lastError).find(Boolean) || '';
  const errorMessage = ok
    ? ''
    : redactSensitiveText(flushRes.authError || firstDbErr || `OUTBOX_3WAY_TEST_FAILED:${flushRes.errorCategory || 'unknown'}`);

  return {
    ok,
    correlationId: flushRes.correlationId || correlationId,
    httpStatus: ok ? 200 : num(authCheck.statusCode, 0),
    gasScriptVersion: str(flushRes.receipt?.gasScriptVersion || gasScriptVersion),
    authSource,
    gasUrlSource,
    sent: flushRes.sent,
    failed: flushRes.failed,
    receiptVerifiedCount,
    haltedByAuth: Boolean(flushRes.haltedByAuth),
    errorMessage,
    items: resultItems,
    durationMs: Math.max(1, Date.now() - startedMs)
  };
}

export async function verifyGasFrozenRowsProtection(
  executor: DbExecutor,
  fetchFn: typeof fetch = fetch
): Promise<{
  ok: boolean;
  protectedMode: boolean;
  actualFrozenRowsTestPassed: boolean;
  deleteRowCallsBlocked: boolean;
  clearContentOnly: boolean;
  sheets: any[];
  gasScriptVersion: string;
  correlationId: string;
  message: string;
  checkedAt: string;
}> {
  const safeExec = ensureDbExecutor(executor);
  const correlationId = generateId('COR');
  const checkedAt = new Date().toISOString();

  const dispatch = await callGasMirrorAction(
    safeExec,
    'verifyFrozenRowsProtection',
    { correlationId },
    fetchFn,
    15000
  );

  if (dispatch.missingConfigError || dispatch.urlError || !dispatch.callRes) {
    const errMsg = dispatch.missingConfigError || dispatch.urlError || 'GAS_NOT_CONFIGURED';
    await upsertSyncCheckpointSafe(safeExec, 'google_apps_script_frozen_protection', 'error', 0, errMsg, {
      protectedMode: false,
      actualFrozenRowsTestPassed: false,
      correlationId,
      checkedAt
    });
    return {
      ok: false,
      protectedMode: false,
      actualFrozenRowsTestPassed: false,
      deleteRowCallsBlocked: false,
      clearContentOnly: false,
      sheets: [],
      gasScriptVersion: '',
      correlationId,
      message: errMsg,
      checkedAt
    };
  }

  const callRes = dispatch.callRes;
  const parsed = callRes.parsed;
  const data = (parsed && typeof parsed === 'object' ? (parsed.data || parsed) : {}) as Record<string, any>;
  const actualPassed = Boolean(
    callRes.httpOk &&
    parsed?.success === true &&
    (data.actualFrozenRowsTestPassed === true || data.ok === true) &&
    data.protectedMode === true
  );
  const gasVersion = str(data.gasScriptVersion);
  const sheets = Array.isArray(data.sheets) ? data.sheets : [];
  const message = actualPassed
    ? 'نجح الاختبار الفعلي لحماية الصفوف المجمدة (clearContent بدون deleteRow) على جميع الأوراق.'
    : redactSensitiveText(callRes.errorMessage || parsed?.message || 'FROZEN_ROWS_PROTECTION_TEST_FAILED');

  await upsertSyncCheckpointSafe(
    safeExec,
    'google_apps_script_frozen_protection',
    actualPassed ? 'ok' : 'error',
    sheets.length,
    actualPassed ? '' : message,
    {
      protectedMode: actualPassed,
      actualFrozenRowsTestPassed: actualPassed,
      deleteRowCallsBlocked: Boolean(data.deleteRowCallsBlocked ?? actualPassed),
      clearContentOnly: Boolean(data.clearContentOnly ?? actualPassed),
      gasScriptVersion: gasVersion,
      sheetsSummary: sheets.slice(0, 8),
      correlationId,
      checkedAt
    }
  );

  return {
    ok: actualPassed,
    protectedMode: actualPassed,
    actualFrozenRowsTestPassed: actualPassed,
    deleteRowCallsBlocked: Boolean(data.deleteRowCallsBlocked ?? actualPassed),
    clearContentOnly: Boolean(data.clearContentOnly ?? actualPassed),
    sheets,
    gasScriptVersion: gasVersion,
    correlationId,
    message,
    checkedAt
  };
}

export async function backfillMissingOutboxIdempotencyKeys(
  executor: DbExecutor
): Promise<{
  updatedCount: number;
  remainingMissingTotal: number;
  remainingMissingActive: number;
}> {
  const safeExec = ensureDbExecutor(executor);
  const updQ = await safeExec.query<{ id: string }>(
    `UPDATE sheets_mirror_outbox
     SET idempotency_key = LEFT(
           COALESCE(NULLIF(TRIM(entity_type), ''), 'Record') || ':' ||
           COALESCE(NULLIF(TRIM(entity_id), ''), id) || ':' ||
           COALESCE(NULLIF(TRIM(action), ''), 'unknown') || ':legacy:' || id,
           180
         ),
         updated_at = NOW()
     WHERE COALESCE(TRIM(idempotency_key), '') = ''
     RETURNING id`
  ).catch(() => ({ rows: [] as Array<{ id: string }> }));

  const checkQ = await safeExec.query<{ total_missing: number; active_missing: number }>(
    `SELECT
       COUNT(*) FILTER (WHERE COALESCE(TRIM(idempotency_key), '') = '')::int AS total_missing,
       COUNT(*) FILTER (WHERE status IN ('pending', 'processing', 'retry') AND COALESCE(TRIM(idempotency_key), '') = '')::int AS active_missing
     FROM sheets_mirror_outbox`
  ).catch(() => ({ rows: [{ total_missing: 0, active_missing: 0 }] }));

  const row = checkQ.rows?.[0] || { total_missing: 0, active_missing: 0 };
  return {
    updatedCount: (updQ.rows || []).length,
    remainingMissingTotal: num(row.total_missing, 0),
    remainingMissingActive: num(row.active_missing, 0)
  };
}

export async function probeGasMirrorSafe(
  executor: DbExecutor,
  opts: { writeProbe?: boolean } = {},
  fetchFn: typeof fetch = fetch
): Promise<{
  ok: boolean;
  authValid: boolean | null;
  readOk: boolean;
  writeProbeOk: boolean | null;
  message: string;
  authCheck: GasAuthVerificationResult;
}> {
  const safeExec = ensureDbExecutor(executor);
  const authCheck = await verifyGasMirrorAuth(safeExec, fetchFn);
  if (authCheck.authValid !== true) {
    return {
      ok: false,
      authValid: authCheck.authValid,
      readOk: false,
      writeProbeOk: null,
      message: authCheck.message,
      authCheck
    };
  }
  if (!opts.writeProbe) {
    return {
      ok: true,
      authValid: true,
      readOk: true,
      writeProbeOk: null,
      message: authCheck.message,
      authCheck
    };
  }

  const probeTimestamp = new Date().toISOString();
  const dispatch = await callGasMirrorAction(
    safeExec,
    'syncFromNeonMirror',
    {
      items: [
        {
          id: 'HEALTH_PROBE_SETTING',
          action: 'upsertSetting',
          payload: {
            key: '__mirror_health_probe',
            value: probeTimestamp,
            updatedBy: 'HealthCenterSafeProbe'
          }
        }
      ]
    },
    fetchFn,
    12000
  );
  if (dispatch.missingConfigError || dispatch.urlError || !dispatch.callRes) {
    return {
      ok: false,
      authValid: false,
      readOk: false,
      writeProbeOk: false,
      message: dispatch.missingConfigError || dispatch.urlError || 'SYNC_API_SECRET_MISSING',
      authCheck
    };
  }

  const callRes = dispatch.callRes;
  const writeOk = Boolean(
    callRes.httpOk &&
    callRes.parsed?.success === true &&
    !(callRes.parsed?.data?.failedItems?.length || callRes.parsed?.failedItems?.length)
  );
  return {
    ok: writeOk,
    authValid: true,
    readOk: true,
    writeProbeOk: writeOk,
    message: writeOk
      ? 'نجح فحص القراءة والكتابة الآمنة (Upsert Setting) على Google Sheets دون تعديل أي حجوزات.'
      : redactSensitiveText(callRes.errorMessage || callRes.parsed?.message || 'SAFE_PROBE_FAILED'),
    authCheck
  };
}

export async function reprocessFailedOutboxBatch(
  executor: DbExecutor,
  opts: {
    mode?: 'transient' | 'auth' | 'sheet_frozen' | 'timeout' | 'validation' | 'all';
    batchSize?: number;
    maxBatches?: number;
    timeoutMs?: number;
  } = {},
  fetchFn: typeof fetch = fetch
): Promise<{
  authCheck: GasAuthVerificationResult;
  requeuedCount: number;
  sent: number;
  failed: number;
  haltedByAuth: boolean;
  haltedBySheetError?: boolean;
  haltedByValidation?: boolean;
  effectiveBatchSize?: number;
}> {
  const safeExec = ensureDbExecutor(executor);
  // Step 1: Always verify GAS authentication BEFORE touching/requeuing any failed outbox records
  const authCheck = await verifyGasMirrorAuth(safeExec, fetchFn);
  if (!authCheck.ok && authCheck.authValid === false) {
    return {
      authCheck,
      requeuedCount: 0,
      sent: 0,
      failed: 0,
      haltedByAuth: true
    };
  }

  const mode = opts.mode || 'transient';
  // Enforce safe 8-10 record ceiling per gradual recovery batch (default 8, max 10)
  const initialBatchSize = Math.min(OUTBOX_MAX_BATCH_SIZE, Math.max(1, num(opts.batchSize, OUTBOX_DEFAULT_BATCH_SIZE)));
  const maxBatches = Math.min(5, Math.max(1, num(opts.maxBatches, 1)));
  // Mandatory protection: deleteAllReservations MUST NEVER be auto-requeued or auto-executed in any mode
  const excludeBulkDelete = `COALESCE(action, '') <> 'deleteAllReservations'`;
  const authRegex = `'UNAUTHORIZED|SYNC_API_SECRET|FORBIDDEN|GAS_AUTH_REQUIRED|GAS_FORBIDDEN|HTTP_401|HTTP_403|INVALID_SECRET|غير صالح|غير متطابق|مفتاح المزامنة'`;
  const frozenRegex = `'non-frozen|delete all non-frozen|الصفوف المجمدة|cannot delete all'`;
  const timeoutRegex = `'AbortError|TimeoutError|LOCK_TIMEOUT_RECOVERED|operation was aborted|This operation was aborted|timeout|ETIMEDOUT|aborted'`;
  const validationRegex = `'VALIDATION_ERROR|INVALID_GAS_URL|GAS_NOT_FOUND|HTTP_400|HTTP_404|HTTP_422'`;

  let whereClause = `status IN ('failed', 'dead_letter', 'retry') AND ${excludeBulkDelete} AND COALESCE(last_error, '') !~* 'UNAUTHORIZED|SYNC_API_SECRET|FORBIDDEN|GAS_AUTH_REQUIRED|GAS_FORBIDDEN|non-frozen|الصفوف المجمدة|INVALID_GAS_URL|VALIDATION_ERROR|BLOCKED_BULK_DELETE|QUARANTINED_BULK_DELETE|HTTP_400|HTTP_401|HTTP_403|HTTP_404|HTTP_422|غير صالح|غير متطابق|مفتاح المزامنة'`;
  if (mode === 'auth') {
    whereClause = `status IN ('failed', 'dead_letter', 'retry') AND ${excludeBulkDelete} AND COALESCE(last_error, '') ~* ${authRegex}`;
  } else if (mode === 'sheet_frozen') {
    whereClause = `status IN ('failed', 'dead_letter', 'retry') AND ${excludeBulkDelete} AND COALESCE(last_error, '') ~* ${frozenRegex}`;
  } else if (mode === 'timeout') {
    whereClause = `status IN ('failed', 'dead_letter', 'retry') AND ${excludeBulkDelete} AND (COALESCE(last_error, '') ~* ${timeoutRegex} OR COALESCE(error_category, '') = 'timeout')`;
  } else if (mode === 'validation') {
    whereClause = `status IN ('failed', 'dead_letter', 'retry') AND ${excludeBulkDelete} AND COALESCE(last_error, '') !~* ${timeoutRegex} AND (COALESCE(error_category, '') = 'validation' OR COALESCE(last_error, '') ~* ${validationRegex})`;
  } else if (mode === 'all') {
    whereClause = `status IN ('failed', 'dead_letter', 'retry') AND ${excludeBulkDelete}`;
  }

  let currentBatchSize = mode === 'timeout' ? Math.min(initialBatchSize, OUTBOX_DEFAULT_BATCH_SIZE) : initialBatchSize;
  let totalRequeued = 0;
  let totalSent = 0;
  let totalFailed = 0;
  let haltedByAuth = false;
  let haltedBySheetError = false;
  let haltedByValidation = false;

  for (let b = 0; b < maxBatches; b++) {
    const pickedQ = await safeExec.query<{ id: string }>(
      `WITH picked AS (
         SELECT id FROM sheets_mirror_outbox
         WHERE ${whereClause}
         ORDER BY created_at ASC, id ASC
         LIMIT $1
       )
       UPDATE sheets_mirror_outbox o
       SET status = 'pending',
           max_retries = GREATEST(COALESCE(o.max_retries, 8), COALESCE(o.retry_count, 0) + 3),
           next_retry_at = NOW(),
           locked_at = NULL,
           worker_id = '',
           updated_at = NOW()
       FROM picked
       WHERE o.id = picked.id
       RETURNING o.id`,
      [currentBatchSize]
    );
    const count = (pickedQ.rows || []).length;
    if (count === 0) break;
    totalRequeued += count;

    const flushRes = await flushSheetsMirrorOutbox(safeExec, fetchFn, {
      verifyAuthBeforeSend: false, // verified right above
      batchSize: currentBatchSize,
      maxBatches: 1,
      timeoutMs: opts.timeoutMs
    });
    totalSent += num(flushRes.sent, 0);
    totalFailed += num(flushRes.failed, 0);
    if (flushRes.haltedByAuth) {
      haltedByAuth = true;
      break;
    }
    if (flushRes.haltedBySheetError) {
      haltedBySheetError = true;
      break;
    }
    if (flushRes.errorCategory === 'validation') {
      haltedByValidation = true;
      break;
    }
    if (flushRes.errorCategory === 'timeout') {
      if (currentBatchSize <= 2) break;
      currentBatchSize = Math.max(2, Math.floor(currentBatchSize / 2));
      continue;
    }
    if (count < currentBatchSize) break;
  }

  return {
    authCheck,
    requeuedCount: totalRequeued,
    sent: totalSent,
    failed: totalFailed,
    haltedByAuth,
    effectiveBatchSize: currentBatchSize,
    ...(haltedBySheetError ? { haltedBySheetError } : {}),
    ...(haltedByValidation ? { haltedByValidation } : {})
  };
}

export function extractRentalGatePagePayload(
  json: any,
  pageIndex = 0,
  pageSize = 100
): {
  rows: any[];
  totalPages: number | null;
  totalElements: number;
  isLast: boolean;
  currentPageNum: number | null;
  nextPageUrl: string;
  nextCursor: string;
  nextPageNum: number | null;
  offset: number | null;
  effectivePageSize: number;
  hasExplicitTotalElements: boolean;
} {
  if (!json || typeof json !== 'object') {
    return {
      rows: [],
      totalPages: null,
      totalElements: 0,
      isLast: true,
      currentPageNum: null,
      nextPageUrl: '',
      nextCursor: '',
      nextPageNum: null,
      offset: null,
      effectivePageSize: pageSize,
      hasExplicitTotalElements: false
    };
  }

  if (Array.isArray(json)) {
    return {
      rows: json,
      totalPages: null,
      totalElements: json.length,
      isLast: json.length < pageSize,
      currentPageNum: null,
      nextPageUrl: '',
      nextCursor: '',
      nextPageNum: null,
      offset: null,
      effectivePageSize: pageSize,
      hasExplicitTotalElements: false
    };
  }

  const pickRowsFromObj = (obj: any): any[] | null => {
    if (!obj || typeof obj !== 'object') return null;
    if (Array.isArray(obj)) return obj;
    const candidateKeys = ['content', 'items', 'results', 'reservations', 'extensions', 'records', 'rows', 'list', 'data'];
    for (const k of candidateKeys) {
      if (Array.isArray(obj[k])) return obj[k];
    }
    return null;
  };

  let metaHolder: any = json;
  let rows = pickRowsFromObj(json);

  if (!rows) {
    const nestedContainers = [json.data, json.result, json.payload, json.response, json.body];
    for (const container of nestedContainers) {
      if (container && typeof container === 'object') {
        const nestedRows = pickRowsFromObj(container);
        if (nestedRows) {
          rows = nestedRows;
          metaHolder = container;
          break;
        }
        if (container.data && typeof container.data === 'object') {
          const deepRows = pickRowsFromObj(container.data);
          if (deepRows) {
            rows = deepRows;
            metaHolder = container.data;
            break;
          }
        }
      }
    }
  }

  const safeRows = Array.isArray(rows) ? rows : [];
  const rawTotalPages =
    metaHolder?.totalPages ??
    metaHolder?.total_pages ??
    metaHolder?.last_page ??
    metaHolder?.lastPage ??
    metaHolder?.meta?.totalPages ??
    metaHolder?.meta?.total_pages ??
    metaHolder?.meta?.last_page ??
    metaHolder?.pagination?.totalPages ??
    metaHolder?.pagination?.total_pages ??
    metaHolder?.pagination?.last_page ??
    json?.totalPages ??
    json?.total_pages ??
    json?.last_page ??
    json?.lastPage ??
    json?.meta?.totalPages ??
    json?.meta?.total_pages ??
    json?.meta?.last_page ??
    json?.pagination?.totalPages ??
    json?.pagination?.total_pages ??
    json?.pagination?.last_page;

  const hasTotalPages = rawTotalPages !== undefined && rawTotalPages !== null && rawTotalPages !== '' && !isNaN(Number(rawTotalPages)) && Number(rawTotalPages) > 0;
  let totalPages: number | null = hasTotalPages ? Math.max(1, Number(rawTotalPages)) : null;

  const rawTotalElements =
    metaHolder?.totalElements ??
    metaHolder?.totalItems ??
    metaHolder?.total_items ??
    metaHolder?.totalRecords ??
    metaHolder?.total_records ??
    metaHolder?.total ??
    metaHolder?.total_count ??
    metaHolder?.count ??
    metaHolder?.meta?.totalElements ??
    metaHolder?.meta?.totalItems ??
    metaHolder?.meta?.total_items ??
    metaHolder?.meta?.totalRecords ??
    metaHolder?.meta?.total ??
    metaHolder?.meta?.total_count ??
    metaHolder?.pagination?.totalElements ??
    metaHolder?.pagination?.totalItems ??
    metaHolder?.pagination?.total_items ??
    metaHolder?.pagination?.total ??
    json?.totalElements ??
    json?.totalItems ??
    json?.total_items ??
    json?.totalRecords ??
    json?.total_records ??
    json?.total ??
    json?.total_count ??
    json?.count ??
    json?.meta?.totalElements ??
    json?.meta?.totalItems ??
    json?.meta?.total_items ??
    json?.meta?.total ??
    json?.meta?.total_count ??
    json?.pagination?.total ??
    json?.pagination?.totalItems;
  const hasExplicitTotalElements =
    rawTotalElements !== undefined && rawTotalElements !== null && rawTotalElements !== '' && !isNaN(Number(rawTotalElements));
  const totalElements = hasExplicitTotalElements ? Number(rawTotalElements) : safeRows.length;

  const explicitLast =
    metaHolder?.last !== undefined
      ? metaHolder.last
      : (metaHolder?.pagination?.last !== undefined ? metaHolder.pagination.last : (json?.last !== undefined ? json.last : undefined));
  const explicitHasMore =
    metaHolder?.hasMore !== undefined
      ? metaHolder.hasMore
      : (metaHolder?.has_more !== undefined
          ? metaHolder.has_more
          : (metaHolder?.pagination?.hasMore ?? metaHolder?.pagination?.has_more ?? metaHolder?.meta?.hasMore ?? metaHolder?.meta?.has_more ?? json?.hasMore ?? json?.has_more));
  const nextPageUrl = str(
    metaHolder?.next_page_url ?? metaHolder?.nextPageUrl ?? metaHolder?.meta?.next_page_url ?? metaHolder?.links?.next ?? metaHolder?.pagination?.next_page_url ??
    json?.next_page_url ?? json?.nextPageUrl ?? json?.meta?.next_page_url ?? json?.links?.next ?? json?.pagination?.next_page_url ?? ''
  );
  const nextCursor = str(
    metaHolder?.nextCursor ?? metaHolder?.next_cursor ?? metaHolder?.nextToken ?? metaHolder?.next_token ?? metaHolder?.after ??
    metaHolder?.meta?.nextCursor ?? metaHolder?.meta?.next_cursor ?? metaHolder?.pagination?.nextCursor ?? metaHolder?.pagination?.next_cursor ??
    json?.nextCursor ?? json?.next_cursor ?? json?.nextToken ?? json?.next_token ?? json?.after ??
    json?.meta?.nextCursor ?? json?.meta?.next_cursor ?? json?.pagination?.nextCursor ?? json?.pagination?.next_cursor ?? ''
  );
  const rawNextPageNum =
    metaHolder?.nextPage ?? metaHolder?.next_page ?? metaHolder?.pagination?.nextPage ?? metaHolder?.pagination?.next_page ??
    json?.nextPage ?? json?.next_page ?? json?.pagination?.nextPage ?? json?.pagination?.next_page;
  const nextPageNum =
    rawNextPageNum !== undefined && rawNextPageNum !== null && rawNextPageNum !== '' && !isNaN(Number(rawNextPageNum))
      ? Number(rawNextPageNum)
      : null;

  const rawOffset = metaHolder?.offset ?? metaHolder?.pagination?.offset ?? json?.offset ?? json?.pagination?.offset;
  const offset =
    rawOffset !== undefined && rawOffset !== null && rawOffset !== '' && !isNaN(Number(rawOffset))
      ? Number(rawOffset)
      : null;

  const rawCurrentPage =
    metaHolder?.current_page ?? metaHolder?.currentPage ?? metaHolder?.meta?.current_page ?? metaHolder?.meta?.currentPage ??
    metaHolder?.pagination?.current_page ?? metaHolder?.pagination?.currentPage ?? metaHolder?.pageNumber ?? metaHolder?.page ?? metaHolder?.number ??
    json?.current_page ?? json?.currentPage ?? json?.meta?.current_page ?? json?.meta?.currentPage ??
    json?.pagination?.current_page ?? json?.pagination?.currentPage ?? json?.pageNumber ?? json?.page ?? json?.number;
  const hasCurrentPage = rawCurrentPage !== undefined && rawCurrentPage !== null && rawCurrentPage !== '' && !isNaN(Number(rawCurrentPage));
  const currentPageNum = hasCurrentPage ? Number(rawCurrentPage) : null;
  const serverPageSize = Number(
    metaHolder?.size ?? metaHolder?.per_page ?? metaHolder?.pageSize ?? metaHolder?.page_size ?? metaHolder?.limit ??
    metaHolder?.meta?.per_page ?? metaHolder?.meta?.size ?? metaHolder?.pagination?.per_page ?? metaHolder?.pagination?.limit ??
    json?.size ?? json?.per_page ?? json?.pageSize ?? json?.page_size ?? json?.limit ?? pageSize
  );
  const effectivePageSize = isFinite(serverPageSize) && serverPageSize > 0 ? serverPageSize : pageSize;
  if (totalPages === null && hasExplicitTotalElements && effectivePageSize > 0 && Number(rawTotalElements) > 0) {
    totalPages = Math.max(1, Math.ceil(Number(rawTotalElements) / effectivePageSize));
  }

  let isLast: boolean;
  if (safeRows.length === 0) {
    isLast = true;
  } else if (explicitLast === true || explicitHasMore === false) {
    isLast = true;
  } else if (nextPageUrl || nextCursor || (nextPageNum !== null && (currentPageNum === null || nextPageNum > currentPageNum))) {
    isLast = false;
  } else if (totalPages !== null) {
    const hasOneBasedField = Boolean(
      metaHolder?.current_page !== undefined || metaHolder?.currentPage !== undefined || metaHolder?.last_page !== undefined ||
      metaHolder?.meta?.current_page !== undefined || metaHolder?.pagination?.current_page !== undefined ||
      json?.current_page !== undefined || json?.currentPage !== undefined || json?.last_page !== undefined ||
      json?.meta?.current_page !== undefined || json?.pagination?.current_page !== undefined ||
      (pageIndex === 0 && currentPageNum === 1)
    );
    const isOneBasedCurrent = currentPageNum !== null && currentPageNum >= 1 && (pageIndex === 0 ? currentPageNum === 1 : true) && hasOneBasedField;
    if (isOneBasedCurrent) {
      isLast = currentPageNum >= totalPages;
    } else if (currentPageNum !== null && currentPageNum >= 0 && pageIndex > 0 && currentPageNum < totalPages && currentPageNum <= pageIndex) {
      isLast = currentPageNum >= totalPages;
    } else {
      isLast = pageIndex + 1 >= totalPages;
    }
  } else if (explicitLast === false || explicitHasMore === true) {
    isLast = false;
  } else if (hasExplicitTotalElements && offset !== null) {
    isLast = offset + safeRows.length >= Number(rawTotalElements);
  } else if (hasExplicitTotalElements && Number(rawTotalElements) > effectivePageSize) {
    isLast = (pageIndex + 1) * effectivePageSize >= Number(rawTotalElements);
  } else if (hasExplicitTotalElements && Number(rawTotalElements) > safeRows.length && pageIndex === 0) {
    isLast = false;
  } else {
    isLast = safeRows.length < effectivePageSize;
  }

  return {
    rows: safeRows,
    totalPages,
    totalElements,
    isLast,
    currentPageNum,
    nextPageUrl,
    nextCursor,
    nextPageNum,
    offset,
    effectivePageSize,
    hasExplicitTotalElements
  };
}

const NEVER_EXCLUDE_LIFECYCLE_STATUSES = new Set([
  'cancelled',
  'canceled',
  'cancelled_by_customer',
  'canceled_by_customer',
  'customer_cancelled',
  'customer_canceled',
  'user_cancelled',
  'user_canceled',
  'client_cancelled',
  'client_canceled',
  'cancelled_by_client',
  'canceled_by_client',
  'cancelled_by_user',
  'canceled_by_user',
  'cancelled_by_admin',
  'canceled_by_admin',
  'cancelled_by_provider',
  'canceled_by_provider',
  'cancelled_by_company',
  'canceled_by_company',
  'admin_cancelled',
  'admin_canceled',
  'provider_cancelled',
  'provider_canceled',
  'company_cancelled',
  'company_canceled',
  'system_cancelled',
  'system_canceled',
  'auto_cancelled',
  'auto_canceled',
  'declined',
  'rejected',
  'rejected_by_admin',
  'rejected_by_company',
  'rejected_by_provider',
  'rejected_by_customer',
  'rejected_by_client',
  'rejected_by_user',
  'provider_rejected',
  'company_rejected',
  'admin_rejected',
  'customer_rejected',
  'client_rejected',
  'user_rejected',
  'auto_rejected',
  'system_rejected',
  'declined_by_admin',
  'declined_by_company',
  'declined_by_provider',
  'refused_by_admin',
  'refused_by_company',
  'refused_by_provider',
  'refused',
  'ملغي',
  'ملغى',
  'ملغاة',
  'تم الإلغاء',
  'تم الالغاء',
  'ملغي من العميل',
  'ملغى من العميل',
  'ملغاة من العميل',
  'ملغي من الشركة',
  'ملغى من الشركة',
  'ملغي من الادارة',
  'ملغي من الإدارة',
  'ملغي تلقائيا',
  'ملغي تلقائياً',
  'الغاء العميل',
  'إلغاء العميل',
  'مرفوض',
  'مرفوضة',
  'تم الرفض',
  'تم الرفض من الشركة',
  'تم الرفض من المزود',
  'مرفوض من الموقع',
  'مرفوضة من الموقع',
  'مرفوض من الشركة',
  'مرفوضة من الشركة',
  'مرفوض من المزود',
  'مرفوض من الإدارة',
  'مرفوض تلقائيا',
  'مرفوض تلقائياً'
]);

export function sanitizeExcludedStatusesList(rawList: unknown): string[] {
  const arr = Array.isArray(rawList) ? rawList : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const val of arr) {
    const cleaned = str(val).toLowerCase();
    if (!cleaned || seen.has(cleaned)) continue;
    if (
      NEVER_EXCLUDE_LIFECYCLE_STATUSES.has(cleaned) ||
      (typeof crmCore?.isInactiveReservation === 'function' &&
        crmCore.isInactiveReservation({ originalStatusCode: cleaned, originalStatusAr: cleaned, internalStatus: cleaned }))
    ) {
      continue;
    }
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

let activePullInFlight = false;

export function computeRgTokenHash(token: unknown): string {
  const clean = normalizeRgToken(token);
  if (!clean) return '';
  return crypto.createHash('sha256').update(clean).digest('hex');
}

export function isRgAuthFailure(err: unknown): boolean {
  const anyErr = err as any;
  if (anyErr && (anyErr.httpStatus === 401 || anyErr.httpStatus === 403 || anyErr.isAuthError === true)) {
    return true;
  }
  const msg = String(anyErr?.message || err || '');
  return /RG_API_(?:UNAUTHORIZED_401|FORBIDDEN_403)|RG_API_HTTP_40[13]|HTTP_40[13]|Token has expired|UNAUTHORIZED/i.test(msg);
}

interface ActiveSyncRunState {
  runId: string;
  triggerType: 'auto' | 'manual';
  syncMode: SyncExecutionMode;
  canonicalStatus: SyncCanonicalLifecycleState;
  actorId: string;
  lockOwner: string;
  startedAt: string;
  startedMs: number;
  phase:
    | 'initializing'
    | 'starting'
    | 'connecting'
    | 'verifying_connection'
    | 'fetching_api'
    | 'fetching_bookings'
    | 'processing_pages'
    | 'backfilling'
    | 'processing_db'
    | 'updating_db'
    | 'verifying_integrity'
    | 'mirroring'
    | 'retrying_failed'
    | 'finishing'
    | 'pausing'
    | 'paused'
    | 'stopping'
    | 'completed'
    | 'partial'
    | 'cancelled'
    | 'error';
  cancelRequested: boolean;
  pauseRequested: boolean;
  stopRequestedAt: string;
  pausedAt: string;
  lastCursor: string;
  batchSize: number;
  batchNumber: number;
  sinceIso: string;
  resumedFromPage: number;
  processedCount: number;
  remainingCount: number;
  failedCount: number;
  retryCount: number;
  fetchedCount: number;
  savedCount: number;
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  duplicateCount: number;
  totalExpected: number;
  currentPage: number;
  totalPages: number;
  apiResponseMs: number;
  dbProcessingMs: number;
  authError?: Error | null;
  abortController: AbortController | null;
}

let activeSyncRunState: ActiveSyncRunState | null = null;

export function getActiveSyncRunState(): Omit<ActiveSyncRunState, 'abortController' | 'authError'> | null {
  if (!activeSyncRunState) return null;
  const { abortController: _ac, authError: _ae, ...safeState } = activeSyncRunState;
  const canonicalStatus = toCanonicalSyncLifecycleState({
    phase: safeState.phase,
    isSyncing: true,
    pauseRequested: safeState.pauseRequested,
    cancelRequested: safeState.cancelRequested
  });
  return { ...safeState, canonicalStatus };
}

export async function requestPauseCurrentSync(
  executor: DbExecutor,
  actor?: SyncActor | null
): Promise<{
  paused: boolean;
  wasRunning: boolean;
  runId: string;
  phase: string;
  canonicalStatus: SyncCanonicalLifecycleState;
  lastCursor: string;
  message: string;
}> {
  const safeExec = ensureDbExecutor(executor);
  const nowIso = new Date().toISOString();
  const stateSnap = activeSyncRunState;
  let dbWasRunning = false;
  let dbRunId = stateSnap?.runId || '';
  try {
    const rowRes = await safeExec.query<{ is_syncing: boolean; current_run_id: string }>(
      `SELECT is_syncing, COALESCE(current_run_id, '') AS current_run_id FROM sync_worker_state WHERE id = 'primary' LIMIT 1`
    );
    dbWasRunning = Boolean(rowRes.rows?.[0]?.is_syncing);
    if (!dbRunId && rowRes.rows?.[0]?.current_run_id) {
      dbRunId = str(rowRes.rows[0].current_run_id);
    }
  } catch {
    // Non-fatal
  }

  if (!stateSnap && !dbWasRunning) {
    return {
      paused: false,
      wasRunning: false,
      runId: '',
      phase: 'idle',
      canonicalStatus: 'Idle',
      lastCursor: '',
      message: 'لا توجد عملية مزامنة جارية حالياً لإيقافها مؤقتاً.'
    };
  }

  const savedCursor = stateSnap?.lastCursor || JSON.stringify({
    endpoint: 'reservations/filter',
    page: stateSnap?.currentPage || 0,
    nextPage: stateSnap?.currentPage || 0,
    batchNumber: stateSnap?.batchNumber || 0,
    mode: stateSnap?.syncMode || 'initial',
    sinceIso: stateSnap?.sinceIso || '',
    fetchedCount: stateSnap?.fetchedCount || 0,
    pausedAt: nowIso
  });

  if (stateSnap) {
    stateSnap.pauseRequested = true;
    stateSnap.pausedAt = nowIso;
    stateSnap.phase = 'pausing';
    stateSnap.canonicalStatus = 'Pausing';
    const pauseErr: any = new Error('SYNC_PAUSED: تم الإيقاف المؤقت للمزامنة بأمان مع حفظ نقطة الاستئناف.');
    pauseErr.isSyncPaused = true;
    try {
      stateSnap.abortController?.abort(pauseErr);
    } catch {
      // ignore
    }
    stateSnap.phase = 'paused';
    stateSnap.canonicalStatus = 'Paused';
  }

  await safeExec.query(
    `UPDATE sync_worker_state
     SET status = 'paused',
         paused_by = $1::text,
         paused_at = $2::timestamptz,
         is_syncing = FALSE,
         locked_by = '',
         lock_expires_at = NULL,
         updated_at = NOW()
     WHERE id = 'primary'`,
    [str(actor?.id || 'OPERATOR'), nowIso]
  ).catch(() => undefined);

  await upsertSyncCheckpointSafe(
    safeExec,
    'rental_gate_direct',
    'paused',
    stateSnap?.fetchedCount || 0,
    '',
    {
      pausedAt: nowIso,
      pausedBy: str(actor?.id || 'OPERATOR'),
      runId: dbRunId,
      pausedPage: stateSnap?.currentPage || 0,
      syncMode: stateSnap?.syncMode || 'initial',
      batchNumber: stateSnap?.batchNumber || 0
    },
    savedCursor
  );

  await emitSyncWorkerStatusRealtime(safeExec, 'syncWorkerPaused', actor?.id || 'OPERATOR').catch(() => undefined);
  return {
    paused: true,
    wasRunning: true,
    runId: dbRunId || 'ACTIVE',
    phase: 'paused',
    canonicalStatus: 'Paused',
    lastCursor: savedCursor,
    message: 'تم الإيقاف المؤقت للمزامنة بأمان مع حفظ نقطة الاستئناف.'
  };
}

export async function resumeCurrentSync(
  executor: DbExecutor,
  actor: SyncActor,
  payload: Record<string, any> = {},
  fetchFn: typeof fetch = fetch
): Promise<SyncIngestResult> {
  const safeExec = ensureDbExecutor(executor);
  let resumeCursor: Record<string, any> = {};
  try {
    const ck = await safeExec.query<{ last_cursor: string; last_status: string; meta: any }>(
      `SELECT last_cursor, last_status, meta FROM sync_checkpoints WHERE source = 'rental_gate_direct' LIMIT 1`
    );
    const rawCursor = str(ck.rows?.[0]?.last_cursor);
    if (rawCursor && rawCursor.startsWith('{')) {
      resumeCursor = JSON.parse(rawCursor);
    }
  } catch {
    // Non-fatal
  }
  const resumePage = Number(
    resumeCursor?.nextPage !== undefined && resumeCursor?.nextPage !== null
      ? resumeCursor.nextPage
      : (resumeCursor?.page || 0)
  );
  await safeExec.query(
    `UPDATE sync_worker_state
     SET paused_by = '',
         paused_at = NULL,
         status = 'running',
         updated_at = NOW()
     WHERE id = 'primary'`
  ).catch(() => undefined);
  await emitSyncWorkerStatusRealtime(safeExec, 'syncWorkerResumed', actor?.id || 'OPERATOR').catch(() => undefined);
  return pullFromRentalGateDirect(
    safeExec,
    actor,
    {
      ...payload,
      resumeRun: true,
      resumedFromPage: Math.max(0, Number.isFinite(resumePage) ? resumePage : 0),
      resumeNextPageUrl: str(resumeCursor?.nextPageUrl),
      resumeNextCursor: str(resumeCursor?.nextCursor),
      resumeBatchNumber: num(resumeCursor?.batchNumber, 0),
      syncMode: payload?.syncMode || str(resumeCursor?.mode) || undefined,
      sinceIsoOverride: str(resumeCursor?.sinceIso)
    },
    fetchFn
  );
}

export async function requestStopCurrentSync(
  executor: DbExecutor,
  actor?: SyncActor | null
): Promise<{
  stopped: boolean;
  wasRunning: boolean;
  runId: string;
  phase: string;
  canonicalStatus: SyncCanonicalLifecycleState;
  message: string;
}> {
  const safeExec = ensureDbExecutor(executor);
  const nowIso = new Date().toISOString();
  const stateSnap = activeSyncRunState;
  let dbWasRunning = false;
  let dbRunId = stateSnap?.runId || '';
  try {
    const rowRes = await safeExec.query<{ is_syncing: boolean; current_run_id: string }>(
      `SELECT is_syncing, COALESCE(current_run_id, '') AS current_run_id FROM sync_worker_state WHERE id = 'primary' LIMIT 1`
    );
    dbWasRunning = Boolean(rowRes.rows?.[0]?.is_syncing);
    if (!dbRunId && rowRes.rows?.[0]?.current_run_id) {
      dbRunId = str(rowRes.rows[0].current_run_id);
    }
  } catch {
    // Non-fatal in mock executors
  }

  if (!stateSnap && !dbWasRunning) {
    return {
      stopped: false,
      wasRunning: false,
      runId: '',
      phase: 'idle',
      canonicalStatus: 'Idle',
      message: 'لا توجد عملية مزامنة جارية حالياً لإيقافها.'
    };
  }

  if (stateSnap) {
    stateSnap.cancelRequested = true;
    stateSnap.stopRequestedAt = nowIso;
    stateSnap.phase = 'stopping';
    stateSnap.canonicalStatus = 'Stopping';
    try {
      stateSnap.abortController?.abort(new Error('SYNC_CANCELLED: تم طلب إيقاف المزامنة يدوياً.'));
    } catch {
      // ignore
    }
  }

  await safeExec.query(
    `UPDATE sync_worker_state
     SET stop_requested_at = $1::timestamptz,
         updated_at = NOW()
     WHERE id = 'primary'`,
    [nowIso]
  ).catch(() => undefined);

  // If DB lock is orphaned without active in-process run (e.g. cold serverless restart), clear lock cleanly
  if (!stateSnap && dbWasRunning) {
    await safeExec.query(
      `UPDATE sync_worker_state
       SET is_syncing = FALSE,
           locked_by = '',
           lock_expires_at = NULL,
           status = 'stopped',
           last_error = 'تم تحرير قفل المزامنة يدوياً بواسطة المطور',
           updated_at = NOW()
       WHERE id = 'primary'`,
      []
    ).catch(() => undefined);
  }

  await emitSyncWorkerStatusRealtime(safeExec, 'syncWorkerStopRequested', actor?.id || 'DEV_CONTROL').catch(() => undefined);
  return {
    stopped: true,
    wasRunning: true,
    runId: dbRunId || 'ACTIVE',
    phase: stateSnap?.phase || 'stopping',
    canonicalStatus: stateSnap ? 'Stopping' : 'Stopped',
    message: stateSnap
      ? 'تم إرسال إشارة الإيقاف التعاوني للمزامنة الجارية، سيتم إنهاء المعالجة بأمان وتحرير الأقفال.'
      : 'تم تحرير قفل المزامنة العالق بنجاح.'
  };
}

export async function ensureWorkerStateRow(executor: DbClient): Promise<void> {
  try {
    await executor.query(
      `INSERT INTO sync_worker_state (id) VALUES ('primary') ON CONFLICT (id) DO NOTHING`
    );
  } catch {
    // Ignore when running against legacy test mock executors without sync_worker_state
  }
}

export async function readWorkerStateRow(executor: DbExecutor): Promise<Record<string, any> | null> {
  try {
    await ensureWorkerStateRow(executor);
    const res = await executor.query(`SELECT * FROM sync_worker_state WHERE id = 'primary' LIMIT 1`);
    return res.rows[0] || null;
  } catch {
    return null;
  }
}

async function readNormalizedSyncSettings(executor: DbExecutor) {
  try {
    const res = await executor.query<{ key: string; value: string }>(
      `SELECT key, value FROM settings WHERE key IN (
        'auto_sync_enabled',
        'auto_sync_interval_seconds',
        'auto_sync_interval_value',
        'auto_sync_interval_unit',
        'auto_sync_interval_hours',
        'auto_sync_interval_minutes',
        'auto_sync_mode'
      )`
    );
    const map: Record<string, any> = {};
    for (const r of res.rows || []) {
      let v: any = r.value;
      if (v === 'true') v = true;
      else if (v === 'false') v = false;
      map[r.key] = v;
    }
    return normalizeAutoSyncConfig(map);
  } catch {
    return normalizeAutoSyncConfig({});
  }
}

export async function emitSyncWorkerStatusRealtime(
  executor: DbExecutor,
  action = 'syncWorkerStatus',
  actorId = 'SYSTEM_AUTO_SYNC'
): Promise<void> {
  const evt = {
    type: 'delta' as const,
    action,
    scopes: ['sync'],
    actorId,
    at: new Date().toISOString()
  };
  broadcastCrmEvent(evt);
  await publishPgNotify(executor, evt).catch(() => undefined);
}

export async function acquireSyncDistributedLock(
  executor: DbExecutor,
  lockOwner: string,
  leaseSeconds = 300,
  runId = ''
): Promise<boolean> {
  if (activePullInFlight) {
    await executor.query(
      `UPDATE sync_worker_state SET concurrent_detected_count = COALESCE(concurrent_detected_count, 0) + 1 WHERE id = 'primary'`
    ).catch(() => undefined);
    return false;
  }
  await ensureWorkerStateRow(executor);
  try {
    const res = await executor.query(
      `UPDATE sync_worker_state
       SET is_syncing = TRUE,
           locked_by = $1::text,
           lock_expires_at = NOW() + ($2::int * INTERVAL '1 second'),
           updated_at = NOW()
       WHERE id = 'primary' AND (is_syncing = FALSE OR lock_expires_at IS NULL OR lock_expires_at < NOW())
       RETURNING id`,
      [lockOwner, Math.max(30, Math.round(leaseSeconds))]
    );
    if (Array.isArray(res.rows) && res.rows.length === 0) {
      const verifyRow = await executor.query(
        `SELECT is_syncing, lock_expires_at FROM sync_worker_state WHERE id = 'primary' LIMIT 1`
      ).catch(() => ({ rows: [] as any[] }));
      if (!Array.isArray(verifyRow.rows) || verifyRow.rows.length === 0) {
        return !activePullInFlight;
      }
      await executor.query(
        `UPDATE sync_worker_state SET concurrent_detected_count = COALESCE(concurrent_detected_count, 0) + 1 WHERE id = 'primary'`
      ).catch(() => undefined);
      return false;
    }
    if (runId) {
      await executor.query(
        `UPDATE sync_worker_state
         SET current_run_id = $1,
             stop_requested_at = NULL
         WHERE id = 'primary' AND locked_by = $2`,
        [runId, lockOwner]
      ).catch(() => undefined);
    }
    return true;
  } catch {
    // Mock executor fallback: rely on activePullInFlight
    return !activePullInFlight;
  }
}

export async function releaseSyncDistributedLock(
  executor: DbExecutor,
  lockOwner: string
): Promise<void> {
  try {
    await executor.query(
      `UPDATE sync_worker_state
       SET is_syncing = FALSE,
           locked_by = '',
           lock_expires_at = NULL,
           updated_at = NOW()
       WHERE id = 'primary' AND (locked_by = $1 OR locked_by = '')`,
      [lockOwner]
    );
  } catch {
    // Ignore on legacy mock executors
  }
}

export async function renewSyncDistributedLockLease(
  executor: DbExecutor,
  lockOwner: string,
  leaseSeconds = 300,
  runId = ''
): Promise<boolean> {
  try {
    const res = await executor.query(
      `UPDATE sync_worker_state
       SET lock_expires_at = NOW() + ($2::int * INTERVAL '1 second'),
           worker_heartbeat_at = NOW(),
           current_run_id = COALESCE(NULLIF($3::text, ''), current_run_id),
           updated_at = NOW()
       WHERE id = 'primary' AND is_syncing = TRUE AND locked_by = $1::text
       RETURNING id`,
      [lockOwner, Math.max(60, Math.round(leaseSeconds)), runId]
    );
    return !Array.isArray(res?.rows) || res.rows.length > 0;
  } catch {
    return true;
  }
}

export async function recordWorkerSyncOutcome(
  executor: DbExecutor,
  params: {
    triggerType: 'auto' | 'manual';
    startedAt: string;
    finishedAt: string;
    durationMs: number;
    ok: boolean;
    partial?: boolean;
    cancelled?: boolean;
    canonicalStatus?: SyncCanonicalLifecycleState;
    autoSyncMode?: AutoSyncMode;
    runId?: string;
    apiResponseMs?: number;
    dbProcessingMs?: number;
    failedCount?: number;
    retryCount?: number;
    remainingCount?: number;
    importedCount?: number;
    updatedCount?: number;
    unchangedCount?: number;
    extensionsCount?: number;
    errorMessage?: string;
  }
): Promise<void> {
  try {
    const [cfg, prevRow] = await runBoundedPromises([
      () => readNormalizedSyncSettings(executor),
      () => readWorkerStateRow(executor)
    ], 2);
    const isCancelled = Boolean(params.cancelled);
    const isPartial = Boolean(params.partial && !params.ok && !isCancelled);
    const prevConsec = num(prevRow?.consecutive_errors, 0);
    const nextConsec = (params.ok || isPartial) ? 0 : (isCancelled ? prevConsec : prevConsec + 1);
    const nextErrMsg = params.ok ? '' : str(params.errorMessage).slice(0, 500);
    const nextStatus = deriveWorkerStatus({
      enabled: cfg.enabled,
      isSyncing: false,
      consecutiveErrors: nextConsec,
      lastError: (isCancelled || isPartial) ? '' : nextErrMsg
    });
    const nextCanonical: SyncCanonicalLifecycleState = params.canonicalStatus
      ? params.canonicalStatus
      : isCancelled
        ? 'Stopped'
        : isPartial
          ? 'Partial'
          : params.ok
            ? 'Completed'
            : 'Failed';
    const nextRunAt = computeNextScheduledRunAt({
      enabled: cfg.enabled,
      intervalSeconds: cfg.intervalSeconds,
      nowMs: Date.parse(params.finishedAt) || Date.now(),
      currentNextRunAt: prevRow?.next_run_at || null,
      lastRunAt: params.startedAt,
      consecutiveErrors: nextConsec,
      reason:
        params.triggerType === 'manual'
          ? 'manual_completed'
          : params.ok || isCancelled || isPartial
            ? 'auto_completed'
            : 'auto_error'
    });

    const durMs = Math.max(0, Math.round(params.durationMs));
    const prevAvg = num(prevRow?.avg_duration_ms, 0);
    const nextAvgDurationMs = params.ok && durMs > 0
      ? (prevAvg > 0 ? Math.round(prevAvg * 0.7 + durMs * 0.3) : durMs)
      : prevAvg;

    await executor.query(
      `UPDATE sync_worker_state
       SET status = $1::text,
           is_syncing = FALSE,
           locked_by = '',
           lock_expires_at = NULL,
           auto_sync_enabled = $2::boolean,
           interval_seconds = $3::int,
           interval_value = $4::int,
           interval_unit = $5::text,
           last_run_at = $6::timestamptz,
           last_success_at = COALESCE($7::timestamptz, last_success_at),
           next_run_at = $8::timestamptz,
           last_duration_ms = $9::int,
           last_imported_count = CASE WHEN $10::boolean THEN $11::int ELSE last_imported_count END,
           last_updated_count = CASE WHEN $10::boolean THEN $12::int ELSE last_updated_count END,
           last_extensions_count = CASE WHEN $10::boolean THEN $13::int ELSE last_extensions_count END,
           error_count = error_count + $14::int,
           consecutive_errors = $15::int,
           last_error = $16::text,
           last_trigger_type = $17::text,
           updated_at = NOW()
       WHERE id = 'primary'`,
      [
        nextStatus,
        cfg.enabled,
        cfg.intervalSeconds,
        cfg.value,
        cfg.unit,
        params.startedAt,
        params.ok ? params.finishedAt : null,
        nextRunAt,
        durMs,
        Boolean(params.ok || isPartial),
        num(params.importedCount, 0),
        num(params.updatedCount, 0),
        num(params.extensionsCount, 0),
        (params.ok || isCancelled || isPartial) ? 0 : 1,
        nextConsec,
        nextErrMsg,
        params.triggerType
      ]
    );

    await executor.query(
      `UPDATE sync_worker_state
       SET current_run_id = '',
           last_successful_run_id = COALESCE(NULLIF($1::text, ''), last_successful_run_id),
           api_response_ms = $2::int,
           db_processing_ms = $3::int,
           avg_duration_ms = $4::int,
           failed_count = $5::int,
           retry_count = $6::int,
           remaining_count = $7::int,
           stop_requested_at = NULL
       WHERE id = 'primary'`,
      [
        params.ok ? str(params.runId) : '',
        Math.max(0, Math.round(num(params.apiResponseMs, 0))),
        Math.max(0, Math.round(num(params.dbProcessingMs, 0))),
        Math.max(0, Math.round(nextAvgDurationMs)),
        Math.max(0, Math.round(num(params.failedCount, 0))),
        Math.max(0, Math.round(num(params.retryCount, 0))),
        Math.max(0, Math.round(num(params.remainingCount, 0)))
      ]
    ).catch(() => undefined);

    await executor.query(
      `UPDATE sync_worker_state
       SET auto_sync_mode = $1::text,
           last_unchanged_count = $2::int,
           canonical_status = $3::text
       WHERE id = 'primary'`,
      [
        normalizeAutoSyncMode(params.autoSyncMode ?? cfg.autoSyncMode),
        Math.max(0, Math.round(num(params.unchangedCount, 0))),
        nextCanonical
      ]
    ).catch(() => undefined);
  } catch {
    // Non-fatal on mock executors
  }
}

export async function pullFromRentalGateDirect(
  executor: DbExecutor,
  actor: SyncActor,
  payload: Record<string, any> = {},
  fetchFn: typeof fetch = fetch
): Promise<SyncIngestResult> {
  const triggerType: 'auto' | 'manual' = payload?.triggerType === 'auto' ? 'auto' : 'manual';
  const runId = str(payload?.runId) || generateId('RUN');
  const lockOwner = `${triggerType}_${actor?.id || 'system'}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const acquired = await acquireSyncDistributedLock(executor, lockOwner, 300, runId);
  if (!acquired) {
    throw new Error('SYNC_IN_PROGRESS: عملية المزامنة قيد التنفيذ بالفعل، يرجى الانتظار حتى اكتمال السحب الحالي.');
  }
  activePullInFlight = true;
  const pullStartedMs = Date.now();
  const pullStartedIso = new Date(pullStartedMs).toISOString();
  const runAbortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
  activeSyncRunState = {
    runId,
    triggerType,
    syncMode: 'initial',
    canonicalStatus: 'Initializing',
    actorId: str(actor?.id || 'SYSTEM_AUTO_SYNC'),
    lockOwner,
    startedAt: pullStartedIso,
    startedMs: pullStartedMs,
    phase: 'initializing',
    cancelRequested: false,
    pauseRequested: false,
    stopRequestedAt: '',
    pausedAt: '',
    lastCursor: '',
    batchSize: DEFAULT_SYNC_BATCH_SIZE,
    batchNumber: 0,
    sinceIso: '',
    resumedFromPage: Math.max(0, num(payload?.resumedFromPage, 0)),
    processedCount: 0,
    remainingCount: 0,
    failedCount: 0,
    retryCount: 0,
    fetchedCount: 0,
    savedCount: 0,
    importedCount: 0,
    updatedCount: 0,
    skippedCount: 0,
    duplicateCount: 0,
    totalExpected: 0,
    currentPage: 0,
    totalPages: 0,
    apiResponseMs: 0,
    dbProcessingMs: 0,
    authError: null,
    abortController: runAbortController
  };
  let resolvedRgTokenHash = '';
  const throwIfSyncCancelled = () => {
    if (activeSyncRunState?.runId === runId && activeSyncRunState.cancelRequested) {
      const cancelErr: any = new Error('SYNC_CANCELLED: تم إيقاف عملية المزامنة يدوياً بأمان.');
      cancelErr.isSyncCancelled = true;
      throw cancelErr;
    }
    if (activeSyncRunState?.runId === runId && activeSyncRunState.pauseRequested) {
      const pauseErr: any = new Error('SYNC_PAUSED: تم إيقاف المزامنة مؤقتاً بأمان مع حفظ نقطة الاستئناف.');
      pauseErr.isSyncPaused = true;
      throw pauseErr;
    }
  };
  void emitSyncWorkerStatusRealtime(executor, 'syncWorkerStarted', actor?.id || 'SYSTEM_AUTO_SYNC').catch(() => undefined);
  try {
    if (activeSyncRunState?.runId === runId) {
      activeSyncRunState.phase = 'verifying_connection';
      activeSyncRunState.canonicalStatus = 'Initializing';
    }
    const serverCfg = await resolveServerConfig(executor);
    const tokenCheck = validateRgToken(serverCfg.rgToken);
    if (!tokenCheck.valid) {
      throw new Error(
        tokenCheck.reasonCode === 'EMPTY'
          ? 'NO_RG_TOKEN: يرجى إدخال توكن Rental Gate في الإعدادات (أو ضبط متغير RG_TOKEN على الخادم).'
          : tokenCheck.message
      );
    }
    resolvedRgTokenHash = computeRgTokenHash(tokenCheck.token);
    const expInfo = inspectJwtExpiryInfo(tokenCheck.token);
    if (expInfo.expired) {
      const expErr: any = new Error(
        `RG_API_UNAUTHORIZED_401: توكن Rental Gate منتهي الصلاحية (${expInfo.expiresAt || 'JWT expired'}) — يرجى تحديث RG_TOKEN من الإعدادات.`
      );
      expErr.httpStatus = 401;
      expErr.isAuthError = true;
      expErr.permanent = true;
      expErr.noRetry = true;
      throw expErr;
    }
    const authHeaders = buildRgAuthHeaders(tokenCheck.token);

    const baseApi = normalizeRgApiBaseUrl(serverCfg.rgApiBaseUrl);
    let baseOrigin = '';
    try {
      baseOrigin = new URL(baseApi).origin;
    } catch {
      baseOrigin = '';
    }
    const appliedRange = crmCore.resolvePullDateRange(payload || {});
    const maxPages = Math.min(20000, Math.max(1, num(payload?.maxPages, 5000)));
    const retryBaseDelayMs = Math.max(0, Math.min(2000, num(payload?.retryDelayMs, 150)));
    const maxRetries = Math.max(1, Math.min(4, num(payload?.maxRetries, 3)));

    let syncConfigBatchSize = DEFAULT_SYNC_BATCH_SIZE;
    let syncConfigPageSize = 100;
    let syncConfigOverlapMin = DEFAULT_SYNC_OVERLAP_MINUTES;
    let syncConfigDelayMs = 0;
    let excludedStatusesRaw = '';
    let settingsAutoSyncMode = '';
    let existingPrimaryCk: any = null;
    try {
      const [cfgRes, ckRes] = await Promise.all([
        executor.query<{ key: string; value: string }>(
          `SELECT key, value FROM settings WHERE key IN ('sync_batch_size', 'sync_page_size', 'sync_overlap_minutes', 'sync_request_delay_ms', 'excluded_statuses', 'auto_sync_mode')`
        ).catch(() => ({ rows: [] as Array<{ key: string; value: string }> })),
        executor.query<any>(
          `SELECT source, last_sync_at, last_successful_at, last_cursor, last_status, meta FROM sync_checkpoints WHERE source = 'rental_gate_direct' LIMIT 1`
        ).catch(() => ({ rows: [] as any[] }))
      ]);
      for (const r of cfgRes.rows || []) {
        if (r.key === 'sync_batch_size' && Number(r.value) > 0) syncConfigBatchSize = Number(r.value);
        if (r.key === 'sync_page_size' && Number(r.value) >= 10) syncConfigPageSize = Number(r.value);
        if (r.key === 'sync_overlap_minutes' && Number(r.value) >= 0) syncConfigOverlapMin = Number(r.value);
        if (r.key === 'sync_request_delay_ms' && Number(r.value) >= 0) syncConfigDelayMs = Number(r.value);
        if (r.key === 'excluded_statuses' && r.value) excludedStatusesRaw = String(r.value);
        if (r.key === 'auto_sync_mode' && r.value) settingsAutoSyncMode = String(r.value);
      }
      existingPrimaryCk = (ckRes.rows || []).find((c: any) => str(c.source) === 'rental_gate_direct') || ckRes.rows?.[0] || null;
    } catch {
      // Non-fatal on partial mocks
    }
    const autoSyncMode: AutoSyncMode = normalizeAutoSyncMode(payload?.autoSyncMode ?? settingsAutoSyncMode);
    const pageSize = Math.min(200, Math.max(10, Math.floor(num(payload?.pageSize ?? syncConfigPageSize, 100))));
    let excludedStatuses: string[] = [];
    if (excludedStatusesRaw) {
      try {
        excludedStatuses = JSON.parse(excludedStatusesRaw);
      } catch {
        excludedStatuses = [];
      }
    }
    const excludedSet = new Set(sanitizeExcludedStatusesList(excludedStatuses));

    const plan = resolveSyncExecutionPlan({
      requestedMode: payload?.syncMode || payload?.mode || 'hybrid',
      lastSuccessfulAt: payload?.sinceIsoOverride ? null : (existingPrimaryCk?.last_successful_at || null),
      resumeRun: Boolean(payload?.resumeRun),
      hasCustomRange: Boolean(appliedRange?.hasCustomRange),
      overlapMinutes: payload?.overlapMinutes ?? syncConfigOverlapMin,
      batchSize: payload?.batchSize ?? syncConfigBatchSize,
      requestDelayMs: payload?.requestDelayMs ?? syncConfigDelayMs
    });
    if (payload?.sinceIsoOverride && !plan.sinceIso) {
      const parsedSince = Date.parse(String(payload.sinceIsoOverride));
      if (Number.isFinite(parsedSince) && parsedSince > 0) {
        plan.mode = 'incremental';
        plan.sinceIso = new Date(parsedSince).toISOString();
        plan.sinceMs = parsedSince;
      }
    }
    if (activeSyncRunState?.runId === runId) {
      activeSyncRunState.syncMode = plan.mode;
      activeSyncRunState.batchSize = plan.batchSize;
      activeSyncRunState.batchNumber = Math.max(0, num(payload?.resumeBatchNumber, 0));
      activeSyncRunState.sinceIso = plan.sinceIso;
      activeSyncRunState.canonicalStatus = 'Running';
    }
    let streamChunkCommittedCount = 0;
    let streamChunkImportedTotal = 0;
    let streamChunkUpdatedTotal = 0;
    let streamChunkUnchangedTotal = 0;
    let streamChunkSkippedNewTotal = 0;
    let streamOrderCursor = 0;
    let streamEnrichedCount = 0;
    let streamUniqueCount = 0;
    let streamActiveCount = 0;
    let streamEffectiveCancelledCount = 0;
    let streamEffectiveRejectedCount = 0;
    let streamDualCancelledRejectedCount = 0;
    let streamReassignedActiveCount = 0;
    let streamExcludedFilteredCount = 0;
    let streamRangeFilteredCount = 0;
    let streamIncrementalSkippedCount = 0;
    let streamHeuristicCancelled = false;
    let streamHeuristicRejected = false;
    let streamLastSafeCursor = str(existingPrimaryCk?.last_cursor);
    let streamLastSafePage = Math.max(0, num(existingPrimaryCk?.last_page, 0));
    const streamCommittedKeys = new Set<string>();
    const streamAllKeys = new Set<string>();
    const streamEligibleKeys = new Set<string>();
    const streamSkippedNewIds = new Set<string>();
    const streamExpectedIds: string[] = [];
    const streamExcludedSourceIds: string[] = [];
    const streamChunkFailedRecords: SyncFailedRecord[] = [];
    const streamKeyToRawSample = new Map<string, any>();

    const fetchWithRetry = (targetUrl: string): Promise<Response> => {
      throwIfSyncCancelled();
      return rgFetchWithRetry(targetUrl, {
        fetchFn,
        headers: authHeaders,
        maxRetries,
        retryBaseDelayMs,
        timeoutMs: 25000,
        signal: runAbortController?.signal,
        onRetry: () => {
          if (activeSyncRunState?.runId === runId) {
            activeSyncRunState.retryCount++;
          }
        }
      });
    };

    const resolveSafeNextUrl = (rawNext: string): string => {
      const cleaned = str(rawNext);
      if (!cleaned) return '';
      try {
        const resolved = new URL(cleaned, baseApi + '/');
        if (baseOrigin && resolved.origin !== baseOrigin) return '';
        if (!/^https?:$/i.test(resolved.protocol)) return '';
        if (!resolved.searchParams.has('size')) {
          resolved.searchParams.set('size', String(pageSize));
        }
        return resolved.toString();
      } catch {
        return '';
      }
    };

    const extractUrlPageIndex = (urlStr: string, fallbackPage: number): number => {
      try {
        const u = new URL(urlStr, baseApi + '/');
        const p = u.searchParams.get('page');
        if (p !== null && p !== '' && !isNaN(Number(p))) return Number(p);
      } catch {
        // ignore URL parse error
      }
      return fallbackPage;
    };

    const isPrimaryActiveStatus = (item: any) => {
      const code = crmCore.extractReservationStatusCode(item, false);
      const ar = str(item?.originalStatusAr || item?.statusAr || item?.status_ar);
      if (crmCore.isRejectedToken(code) || crmCore.isRejectedToken(ar)) return false;
      if (crmCore.isCancelledToken(code) || crmCore.isCancelledToken(ar)) return false;
      return crmCore.isExplicitActiveStatusToken(code) || crmCore.isExplicitActiveStatusToken(ar);
    };
    const isPrimaryExplicitRejected = (item: any) => {
      const code = crmCore.extractReservationStatusCode(item, false);
      const ar = str(item?.originalStatusAr || item?.statusAr || item?.status_ar);
      return crmCore.isRejectedToken(code) || crmCore.isRejectedToken(ar);
    };

    // Auxiliary authoritative lookup maps populated BEFORE reservations/filter streams chunks
    const cancelledBySrcId = new Map<string, any>();
    const rccBySrcId = new Map<string, any>();
    let canAuthoritativeGlobal = false;
    let rccAuthoritativeGlobal = false;

    const enrichResItem = (rawItem: any): Record<string, any> => {
      const sid = str(crmCore.extractSourceReservationId(rawItem) || crmCore.extractReservationNumber(rawItem));
      const cleanSid = sid.replace(/^#+/, '').trim();
      const canRec = (sid ? cancelledBySrcId.get(sid) : null) || (cleanSid ? cancelledBySrcId.get(cleanSid) : null);
      const rccRec = (sid ? rccBySrcId.get(sid) : null) || (cleanSid ? rccBySrcId.get(cleanSid) : null);
      const copy: Record<string, any> = { ...rawItem };
      const primaryActive = isPrimaryActiveStatus(rawItem);
      const primaryRejected = isPrimaryExplicitRejected(rawItem);

      if (primaryActive) {
        copy.isSourceCancelled = false;
        copy.isSourceRejected = false;
      } else if (primaryRejected) {
        copy.isSourceRejected = true;
        copy.isSourceCancelled = false;
      } else {
        const canFlag = canAuthoritativeGlobal ? Boolean(canRec) : (canRec ? true : undefined);
        const rejFlag = rccAuthoritativeGlobal ? Boolean(rccRec) : (rccRec ? true : undefined);
        if (canFlag === true) {
          copy.isSourceCancelled = true;
          copy.isSourceRejected = false;
        } else {
          if (typeof canFlag === 'boolean') copy.isSourceCancelled = canFlag;
          if (typeof rejFlag === 'boolean') copy.isSourceRejected = rejFlag;
        }
      }

      if (canRec) {
        if (canRec.reservationNumber) copy.referenceNumber = str(canRec.reservationNumber);
        if (canRec.paid !== undefined && canRec.paid !== null) copy.paidAmount = num(canRec.paid, 0);
        if (canRec.cancelledFromDecline !== undefined) copy.cancelledFromDecline = Boolean(canRec.cancelledFromDecline);
        if (canRec.cancelledFromHold !== undefined) copy.cancelledFromHold = Boolean(canRec.cancelledFromHold);
        if (canRec.penaltyAmount !== undefined && canRec.penaltyAmount !== null) copy.penaltyAmount = num(canRec.penaltyAmount, 0);
        const reasonTitle = crmCore.sanitizeReasonText(canRec.cancellationReasonArabic || canRec.cancellationReasonEnglish);
        const reasonNotes = crmCore.sanitizeReasonText(canRec.cancellationNotes);
        if (reasonTitle && reasonNotes && reasonTitle !== reasonNotes) {
          copy.cancellationReason = `${reasonTitle} — ${reasonNotes}`;
        } else if (reasonTitle || reasonNotes) {
          copy.cancellationReason = reasonTitle || reasonNotes;
        }
        const delFail = crmCore.sanitizeReasonText(canRec.deliveryFailureReasonArabic || canRec.deliveryFailureReasonEnglish);
        if (delFail) copy.deliveryFailureReason = delFail;
        const drvNotes = crmCore.sanitizeReasonText(canRec.driverNotes);
        if (drvNotes) copy.driverNotes = drvNotes;
        if (copy.refundAmount === undefined && canRec.paid !== undefined && canRec.paid !== null) {
          copy.refundAmount = Math.max(0, Math.round((num(canRec.paid, 0) - num(canRec.penaltyAmount, 0)) * 100) / 100);
        }
      }
      if (rccRec) {
        if (rccRec.reservationNumber && !copy.referenceNumber) copy.referenceNumber = str(rccRec.reservationNumber);
        copy.rccStatus = str(rccRec.status);
        copy.rccReason = str(rccRec.reason);
        if (rccRec.companyId !== undefined && rccRec.companyId !== null && !copy.companyNumber) {
          copy.companyNumber = str(rccRec.companyId);
        }
        if (rccRec.targetCompanyName) {
          copy.newCompanyName = str(rccRec.targetCompanyName);
        }
        if (rccRec.reservationStatusAtRequest) {
          const translatedReq = crmCore.translateOriginalStatus(str(rccRec.reservationStatusAtRequest).toLowerCase());
          copy.carStatusAtRequest = (translatedReq && translatedReq !== 'غير محدد') ? translatedReq : str(rccRec.reservationStatusAtRequest);
        }
        const rccDetails = crmCore.sanitizeReasonText(rccRec.details);
        const fallbackReasonAr = str(rccRec.reason).toUpperCase() === 'TIME_OUT'
          ? 'انتهاء مهلة التأكيد (TIME_OUT)'
          : (str(rccRec.reason).toUpperCase() === 'REJECTED_BY_COMPANY' ? 'رفض من الشركة' : '');
        if (rccDetails || fallbackReasonAr) {
          copy.rejectionReason = rccDetails || fallbackReasonAr;
        }
        if (rccRec.clientRefundAmount !== undefined && rccRec.clientRefundAmount !== null) {
          copy.refundAmount = num(rccRec.clientRefundAmount, 0);
        }
        if (rccRec.paidAmount !== undefined && rccRec.paidAmount !== null && num(rccRec.paidAmount, 0) > 0 && !copy.paidAmount) {
          copy.paidAmount = num(rccRec.paidAmount, 0);
        }
        const rejActorId = str(rccRec.confirmedByUserId ?? rccRec.rejectedByUserId ?? '');
        const rejActorName = str(rccRec.confirmedByUserName ?? rccRec.rejectedByUserName ?? '');
        const rejActorAt = str(rccRec.confirmedAt ?? rccRec.createdAt ?? '');
        if (rejActorId) copy.rejectedById = rejActorId;
        if (rejActorName) copy.rejectedByName = rejActorName;
        if (rejActorAt) copy.rejectedAt = rejActorAt;
      }
      return copy;
    };

    const prepareReservationChunkForIngest = async (rawSlice: any[], orderStart: number) => {
      const enriched = rawSlice.map(enrichResItem);
      const deduped = crmCore.dedupeReservationsByNumber(enriched).map((item: any, idx: number) => ({
        ...item,
        __sourceOrder: orderStart + idx + 1
      }));
      const existingCheckNums = deduped
        .filter((item: any) => !item.isSourceCancelled && !item.isSourceRejected && excludedSet.has(crmCore.extractReservationStatusCode(item, false)))
        .map((item: any) => str(extractSyncReservationNumber(item)))
        .filter(Boolean);
      let existingNumsSet = new Set<string>();
      if (existingCheckNums.length > 0) {
        const existRows = await executor.query<{ reservation_number: string }>(
          `SELECT reservation_number FROM reservations WHERE reservation_number = ANY($1::text[])`,
          [existingCheckNums]
        ).catch(() => ({ rows: [] }));
        existingNumsSet = new Set((existRows.rows || []).map((r: any) => str(r.reservation_number)).filter(Boolean));
      }
      const chunkExcludedIds: string[] = [];
      const afterExcluded = deduped.filter((item: any) => {
        if (item.isSourceCancelled || item.isSourceRejected) return true;
        const code = crmCore.extractReservationStatusCode(item, false);
        if (!excludedSet.has(code)) return true;
        const numKey = str(extractSyncReservationNumber(item));
        if (existingNumsSet.has(numKey)) return true;
        const exId = str(crmCore.extractSourceReservationId(item) || numKey);
        if (exId) chunkExcludedIds.push(exId);
        return false;
      });
      const excludedCount = deduped.length - afterExcluded.length;

      const filtered = appliedRange?.hasCustomRange
        ? crmCore.filterSourceReservationsByPullRange(afterExcluded, appliedRange)
        : afterExcluded;
      const rangeCount = afterExcluded.length - filtered.length;

      let readyToCommit = filtered;
      let skippedUnchangedCount = 0;
      const chunkIncrementalActive =
        !appliedRange?.hasCustomRange &&
        !payload?.resumeRun &&
        (payload?.syncMode === 'incremental' ||
          (plan.mode === 'incremental' && filtered.some((it: any) => extractSourceUpdatedTimestampMs(it) !== null)));

      if (chunkIncrementalActive && plan.sinceMs && filtered.length > 0) {
        const incCheckNums = filtered.map((it: any) => str(extractSyncReservationNumber(it))).filter(Boolean);
        const incCheckSrcs = filtered.map((it: any) => str(crmCore.extractSourceReservationId(it))).filter(Boolean);
        const existingByKey = new Map<string, { statusCode?: string; internalStatus?: string }>();
        if (incCheckNums.length > 0 || incCheckSrcs.length > 0) {
          const dbExistingRows = await executor.query<{
            reservation_number: string;
            source_reservation_id: string;
            original_status_code: string;
            internal_status: string;
          }>(
            `SELECT reservation_number, source_reservation_id, original_status_code, internal_status
             FROM reservations
             WHERE reservation_number = ANY($1::text[])
                OR source_reservation_id = ANY($2::text[])`,
            [incCheckNums, incCheckSrcs]
          ).catch(() => ({ rows: [] as any[] }));
          for (const r of dbExistingRows.rows || []) {
            const info = { statusCode: str(r.original_status_code), internalStatus: str(r.internal_status) };
            if (r.reservation_number) {
              existingByKey.set(str(r.reservation_number), info);
              existingByKey.set(str(r.reservation_number).replace(/^#+/, '').trim(), info);
            }
            if (r.source_reservation_id) {
              existingByKey.set(str(r.source_reservation_id), info);
              existingByKey.set(str(r.source_reservation_id).replace(/^#+/, '').trim(), info);
            }
          }
        }
        const incFiltered = filterIncrementalRows(filtered, {
          mode: 'incremental',
          sinceMs: plan.sinceMs,
          existingByKey,
          extractKey: (row) => str(crmCore.extractSourceReservationId(row) || extractSyncReservationNumber(row)).replace(/^#+/, '').trim(),
          extractStatusCode: (row) => str(crmCore.extractReservationStatusCode(row, false))
        });
        readyToCommit = incFiltered.changedRows;
        skippedUnchangedCount = incFiltered.skippedUnchangedCount;
      }

      return {
        enrichedCount: enriched.length,
        deduped,
        filtered,
        readyToCommit,
        excludedCount,
        chunkExcludedIds,
        rangeCount,
        skippedUnchangedCount,
        chunkIncrementalActive
      };
    };

    const fetchPaged = async (endpoint: string, optional = false) => {
      const items: any[] = [];
      const seenKeys = new Set<string>();
      const visitedUrls = new Set<string>();
      const visitedCursors = new Set<string>();
      let pages = 0;
      let explicitNextUrl =
        endpoint === 'reservations/filter' && payload?.resumeRun && payload?.resumeNextPageUrl
          ? resolveSafeNextUrl(str(payload.resumeNextPageUrl))
          : '';
      let nextCursorUrl =
        endpoint === 'reservations/filter' && payload?.resumeRun && !explicitNextUrl && payload?.resumeNextCursor
          ? buildRentalGateEndpointUrl(baseApi, endpoint, { cursor: str(payload.resumeNextCursor), size: pageSize })
          : '';
      let nextOffsetUrl = '';
      let oneBasedClamped = false;
      let consecutiveZeroAdded = 0;
      let succeeded = false;
      let complete = true;
      let errorMsg = '';
      let latestReportedTotalElements: number | null = null;
      let latestReportedTotalPages: number | null = null;
      let duplicateRowsSkipped = 0;
      let nonProbeDuplicatesSkipped = 0;
      const isCompanyChangesEp = /company-changes/i.test(endpoint);
      const isMainBookingsEp = endpoint === 'reservations/filter';
      const startPageStep = isMainBookingsEp && payload?.resumeRun && !explicitNextUrl && !nextCursorUrl
        ? Math.max(0, num(payload?.resumedFromPage, 0))
        : 0;
      let pendingStreamChunk: any[] = [];
      let totalFetchedStreamCount = 0;

      for (let step = 0; step < maxPages; step++) {
        throwIfSyncCancelled();
        if (step > 0 && step % 10 === 0) {
          await renewSyncDistributedLockLease(executor, lockOwner, 300, runId).catch(() => undefined);
        }
        if (step > 0 && plan.requestDelayMs > 0) {
          await new Promise((r) => setTimeout(r, plan.requestDelayMs));
          throwIfSyncCancelled();
        }
        const effectiveStepPage = startPageStep + step;
        const baseQueryParams: Record<string, string | number> = {
          page: effectiveStepPage,
          size: pageSize
        };
        if (isMainBookingsEp && plan.mode === 'incremental' && plan.sinceIso && !appliedRange?.hasCustomRange) {
          baseQueryParams.updatedFrom = plan.sinceIso;
        }
        const targetUrl =
          explicitNextUrl ||
          nextCursorUrl ||
          nextOffsetUrl ||
          buildRentalGateEndpointUrl(baseApi, endpoint, baseQueryParams);
        if (visitedUrls.has(targetUrl)) {
          if (latestReportedTotalElements !== null && latestReportedTotalElements > 0 && totalFetchedStreamCount < latestReportedTotalElements) {
            complete = false;
            errorMsg = `PAGINATION_URL_LOOP (${totalFetchedStreamCount}/${latestReportedTotalElements})`;
          }
          break;
        }
        visitedUrls.add(targetUrl);
        const pageParam = extractUrlPageIndex(targetUrl, effectiveStepPage);
        const usedExplicitNext = Boolean(explicitNextUrl);
        const usedCursor = Boolean(nextCursorUrl);
        const usedOffset = Boolean(nextOffsetUrl);
        explicitNextUrl = '';
        nextCursorUrl = '';
        nextOffsetUrl = '';

        let resp: Response;
        try {
          resp = await fetchWithRetry(targetUrl);
        } catch (netErr: any) {
          if (activeSyncRunState?.runId === runId && activeSyncRunState.authError && !activeSyncRunState.cancelRequested) {
            throw activeSyncRunState.authError;
          }
          if (netErr?.isSyncCancelled || netErr?.isSyncPaused) throw netErr;
          errorMsg = String(netErr?.message || 'NETWORK_ERROR').slice(0, 200);
          if (optional) {
            complete = false;
            return {
              items,
              totalFetchedCount: totalFetchedStreamCount,
              pages,
              ok: false,
              complete: false,
              error: errorMsg,
              reportedTotalElements: latestReportedTotalElements,
              duplicateRowsSkipped,
              nonProbeDuplicatesSkipped
            };
          }
          throw new Error(`RG_API_NETWORK_ERROR (${endpoint}): ${errorMsg}`);
        }

        if (!resp.ok) {
          const errBody = await resp.text().catch(() => '');
          errorMsg = `HTTP_${resp.status}: ${errBody.slice(0, 160)}`;
          if (resp.status === 401 || resp.status === 403) {
            const authErr = buildRgHttpError(resp.status, errBody.slice(0, 160), endpoint);
            if (activeSyncRunState?.runId === runId && !activeSyncRunState.authError) {
              activeSyncRunState.authError = authErr;
            }
            try { runAbortController?.abort(authErr); } catch {}
            throw authErr;
          }
          if (optional) {
            complete = false;
            return {
              items,
              totalFetchedCount: totalFetchedStreamCount,
              pages,
              ok: false,
              complete: false,
              error: errorMsg,
              reportedTotalElements: latestReportedTotalElements,
              duplicateRowsSkipped,
              nonProbeDuplicatesSkipped
            };
          }
          throw buildRgHttpError(resp.status, errBody.slice(0, 200), endpoint);
        }
        let json: any;
        try {
          json = await parseRgJsonResponseSafe(resp, endpoint);
        } catch (parseErr: any) {
          errorMsg = String(parseErr?.message || 'RG_API_INVALID_JSON').slice(0, 200);
          if (optional) {
            complete = false;
            return {
              items,
              totalFetchedCount: totalFetchedStreamCount,
              pages,
              ok: false,
              complete: false,
              error: errorMsg,
              reportedTotalElements: latestReportedTotalElements,
              duplicateRowsSkipped,
              nonProbeDuplicatesSkipped
            };
          }
          throw parseErr;
        }
        if (json && typeof json === 'object' && !Array.isArray(json) && json.success === false && !json.data && !json.content && !json.items) {
          errorMsg = str(json.message || json.error || 'RG_API_ERROR');
          if (optional) {
            complete = false;
            return {
              items,
              totalFetchedCount: totalFetchedStreamCount,
              pages,
              ok: false,
              complete: false,
              error: errorMsg,
              reportedTotalElements: latestReportedTotalElements,
              duplicateRowsSkipped,
              nonProbeDuplicatesSkipped
            };
          }
          throw new Error(errorMsg || 'RG_API_ERROR: رفضت واجهة Rental Gate الطلب.');
        }
        succeeded = true;
        pages++;
        const parsedPage = extractRentalGatePagePayload(json, pageParam, pageSize);
        if (parsedPage.hasExplicitTotalElements && (parsedPage.totalElements > 0 || (parsedPage.totalElements === 0 && parsedPage.rows.length === 0))) {
          latestReportedTotalElements = Math.max(latestReportedTotalElements ?? 0, parsedPage.totalElements);
        }
        if (parsedPage.totalPages !== null) {
          latestReportedTotalPages = Math.max(latestReportedTotalPages ?? 0, parsedPage.totalPages);
        }

        let added = 0;
        let pageDupSkipped = 0;
        for (const row of parsedPage.rows) {
          const rccKey =
            isCompanyChangesEp && row?.id !== undefined && row?.id !== null && String(row.id).trim()
              ? `rcc:${String(row.id).trim()}`
              : '';
          const extKey = str(row?.extendId || row?.extensionNumber || row?.extension_number);
          const resNum = str(crmCore.extractReservationNumber(row)).replace(/^#+/, '').trim();
          const srcId = str(crmCore.extractSourceReservationId(row)).replace(/^#+/, '').trim();
          const rowKey = rccKey || extKey || (srcId && resNum && resNum !== srcId ? `${srcId}::${resNum}` : (srcId || resNum));
          if (rowKey) {
            if (seenKeys.has(rowKey)) {
              duplicateRowsSkipped++;
              pageDupSkipped++;
              continue;
            }
            seenKeys.add(rowKey);
          }
          if (isMainBookingsEp) {
            for (const cand of [srcId, resNum, str(row?.id), str(row?.reservation?.id)]) {
              if (cand) {
                streamAllKeys.add(cand);
                streamAllKeys.add(cand.replace(/^#+/, '').trim());
              }
            }
          }
          items.push(row);
          if (isMainBookingsEp) pendingStreamChunk.push(row);
          totalFetchedStreamCount++;
          added++;
        }

        // Detect 1-based clamping (?page=0 returned page 1, so ?page=1 returned page 1 again with added=0)
        const isFirstProbeDuplicate = step === 1 && startPageStep === 0 && !usedExplicitNext && !usedCursor && !usedOffset && parsedPage.rows.length > 0 && added === 0;
        if (isFirstProbeDuplicate) {
          oneBasedClamped = true;
          consecutiveZeroAdded = 0;
        } else {
          nonProbeDuplicatesSkipped += pageDupSkipped;
          if (parsedPage.rows.length > 0 && added === 0) {
            consecutiveZeroAdded++;
          } else {
            consecutiveZeroAdded = 0;
          }
        }

        if (parsedPage.nextPageUrl) {
          const safeNext = resolveSafeNextUrl(parsedPage.nextPageUrl);
          if (safeNext && !visitedUrls.has(safeNext)) {
            explicitNextUrl = safeNext;
          }
        }
        if (!explicitNextUrl && parsedPage.nextCursor && !visitedCursors.has(parsedPage.nextCursor)) {
          visitedCursors.add(parsedPage.nextCursor);
          const cursorUrl = buildRentalGateEndpointUrl(baseApi, endpoint, {
            cursor: parsedPage.nextCursor,
            size: pageSize
          });
          if (!visitedUrls.has(cursorUrl)) {
            nextCursorUrl = cursorUrl;
          }
        }
        if (!explicitNextUrl && !nextCursorUrl && parsedPage.nextPageNum !== null && (parsedPage.currentPageNum === null || parsedPage.nextPageNum > parsedPage.currentPageNum)) {
          const npUrl = buildRentalGateEndpointUrl(baseApi, endpoint, {
            page: parsedPage.nextPageNum,
            size: pageSize
          });
          if (!visitedUrls.has(npUrl)) {
            explicitNextUrl = npUrl;
          }
        }
        if (!explicitNextUrl && !nextCursorUrl && parsedPage.offset !== null && parsedPage.rows.length > 0) {
          const nextOffset = parsedPage.offset + parsedPage.rows.length;
          const totalTarget = latestReportedTotalElements ?? parsedPage.totalElements;
          if ((parsedPage.hasExplicitTotalElements && nextOffset < totalTarget) || (!parsedPage.isLast && parsedPage.rows.length >= parsedPage.effectivePageSize)) {
            const offUrl = buildRentalGateEndpointUrl(baseApi, endpoint, {
              offset: nextOffset,
              limit: parsedPage.effectivePageSize
            });
            if (!visitedUrls.has(offUrl)) {
              nextOffsetUrl = offUrl;
            }
          }
        }

        if (activeSyncRunState?.runId === runId && isMainBookingsEp) {
          activeSyncRunState.currentPage = startPageStep + pages;
          if (latestReportedTotalPages !== null) activeSyncRunState.totalPages = latestReportedTotalPages;
          if (latestReportedTotalElements !== null) activeSyncRunState.totalExpected = latestReportedTotalElements;
          activeSyncRunState.fetchedCount = totalFetchedStreamCount;
          activeSyncRunState.duplicateCount = duplicateRowsSkipped;
          const nextPageCalculated = parsedPage.nextPageNum !== null ? parsedPage.nextPageNum : (pageParam + 1);
          activeSyncRunState.lastCursor = JSON.stringify({
            endpoint,
            page: pageParam,
            nextPage: nextPageCalculated,
            nextPageUrl: explicitNextUrl,
            nextCursor: parsedPage.nextCursor || '',
            batchNumber: activeSyncRunState.batchNumber,
            mode: plan.mode,
            sinceIso: plan.sinceIso,
            fetchedCount: totalFetchedStreamCount,
            totalExpected: latestReportedTotalElements ?? 0
          });
          if (pages > 1) {
            activeSyncRunState.phase = 'processing_pages';
          }
        }

        // Streamed batch persistence for initial/large datasets (>= plan.batchSize, e.g. 500 records)
        const canStreamFlush =
          isMainBookingsEp &&
          !appliedRange?.hasCustomRange &&
          pendingStreamChunk.length >= plan.batchSize;
        if (canStreamFlush) {
          const toCommit = pendingStreamChunk.splice(0, pendingStreamChunk.length);
          const preparedChunk = await prepareReservationChunkForIngest(toCommit, streamOrderCursor);
          streamOrderCursor += preparedChunk.deduped.length;
          streamEnrichedCount += preparedChunk.enrichedCount;
          streamUniqueCount += preparedChunk.deduped.length;
          streamExcludedFilteredCount += preparedChunk.excludedCount;
          streamRangeFilteredCount += preparedChunk.rangeCount;
          streamIncrementalSkippedCount += preparedChunk.skippedUnchangedCount;
          for (const exId of preparedChunk.chunkExcludedIds) {
            if (streamExcludedSourceIds.length < 200) streamExcludedSourceIds.push(exId);
          }
          for (const it of preparedChunk.deduped) {
            const lc = crmCore.classifyReservationLifecycle(it);
            if (lc === 'active') streamActiveCount++;
            else if (lc === 'cancelled') streamEffectiveCancelledCount++;
            else if (lc === 'rejected') streamEffectiveRejectedCount++;
            if (crmCore.isCancelledStatus(it) || String(crmCore.extractReservationStatusCode(it, true) || '').includes('cancel')) {
              streamHeuristicCancelled = true;
            }
            if (crmCore.isRejectedStatus(it) || String(crmCore.extractReservationStatusCode(it, true) || '').includes('declin') || String(crmCore.extractReservationStatusCode(it, true) || '').includes('reject')) {
              streamHeuristicRejected = true;
            }
            const sid = str(crmCore.extractSourceReservationId(it) || crmCore.extractReservationNumber(it)).replace(/^#+/, '').trim();
            if (((sid && cancelledBySrcId.has(sid)) || it.isSourceCancelled === true) && ((sid && rccBySrcId.has(sid)) || (it.rccStatus && str(it.rccStatus).toUpperCase() === 'CLIENT_CANCELLED'))) {
              streamDualCancelledRejectedCount++;
            }
            if (isPrimaryActiveStatus(it) && Boolean((sid && rccBySrcId.has(sid)) || it.rccStatus)) {
              streamReassignedActiveCount++;
            }
          }
          for (const it of preparedChunk.readyToCommit) {
            const ek = str(crmCore.extractSourceReservationId(it) || crmCore.extractReservationNumber(it));
            if (ek) {
              if (streamExpectedIds.length < 100000) streamExpectedIds.push(ek);
              if (crmCore.classifyReservationLifecycle(it) === 'active') {
                streamEligibleKeys.add(ek);
              }
              if (streamKeyToRawSample.size < 2000) {
                streamKeyToRawSample.set(ek.replace(/^#+/, '').trim(), it);
              }
            }
          }

          const nextBatchNo = (activeSyncRunState?.runId === runId ? activeSyncRunState.batchNumber : streamChunkCommittedCount) + 1;
          const chunkCursor = JSON.stringify({
            endpoint,
            page: pageParam,
            nextPage: parsedPage.nextPageNum !== null ? parsedPage.nextPageNum : (pageParam + 1),
            nextPageUrl: explicitNextUrl,
            nextCursor: parsedPage.nextCursor || '',
            batchNumber: nextBatchNo,
            mode: plan.mode,
            sinceIso: plan.sinceIso,
            fetchedCount: totalFetchedStreamCount,
            totalExpected: latestReportedTotalElements ?? 0
          });
          const chunkOut = await ingestIncrementalSyncBatch(executor, {
            source: 'rental_gate_direct',
            actor,
            isIncrementalChunk: true,
            syncMode: preparedChunk.chunkIncrementalActive ? 'incremental' : plan.mode,
            autoSyncMode,
            batchSize: plan.batchSize,
            batchNumber: nextBatchNo,
            cursor: chunkCursor,
            pagesFetched: pages,
            entityType: 'reservations',
            lastPage: pageParam,
            runId,
            skippedCount: preparedChunk.skippedUnchangedCount,
            reservations: preparedChunk.readyToCommit,
            extensions: []
          });
          streamChunkCommittedCount++;
          streamChunkImportedTotal += num(chunkOut.importedCount, 0);
          streamChunkUpdatedTotal += num(chunkOut.updatedCount, 0);
          streamChunkUnchangedTotal += num(chunkOut.unchangedCount, 0);
          streamChunkSkippedNewTotal += num(chunkOut.skippedNewCount, 0);
          for (const sk of chunkOut.skippedNewIds || []) {
            const s = str(sk);
            const clean = s.replace(/^#+/, '').trim();
            if (s) streamSkippedNewIds.add(s);
            if (clean) streamSkippedNewIds.add(clean);
          }
          if (Array.isArray(chunkOut.failedRecords) && chunkOut.failedRecords.length > 0) {
            for (const fr of chunkOut.failedRecords) {
              if (streamChunkFailedRecords.length < 200) streamChunkFailedRecords.push(fr);
            }
          } else {
            streamLastSafeCursor = chunkCursor;
            streamLastSafePage = pageParam;
          }
          for (const rec of chunkOut.changedReservations || []) {
            const rk = str(rec?.sourceReservationId || rec?.reservationNumber);
            if (rk) streamCommittedKeys.add(rk.replace(/^#+/, '').trim());
          }
          await renewSyncDistributedLockLease(executor, lockOwner, 300, runId).catch(() => undefined);
          // Release already-committed items from the in-memory `items` array so large imports (100k+) stay memory-bounded
          items.length = 0;
          if (pendingStreamChunk.length > 0) {
            items.push(...pendingStreamChunk);
          }
          if (activeSyncRunState?.runId === runId) {
            activeSyncRunState.batchNumber = nextBatchNo;
            activeSyncRunState.importedCount = streamChunkImportedTotal;
            activeSyncRunState.updatedCount = streamChunkUpdatedTotal;
            activeSyncRunState.savedCount = streamChunkImportedTotal + streamChunkUpdatedTotal;
            activeSyncRunState.processedCount = streamChunkImportedTotal + streamChunkUpdatedTotal;
            activeSyncRunState.skippedCount = streamIncrementalSkippedCount + streamExcludedFilteredCount;
            if (chunkOut.failedRecords.length === 0) {
              activeSyncRunState.lastCursor = chunkCursor;
            }
          }
        }

        const effectiveTotalElements = latestReportedTotalElements ?? (parsedPage.hasExplicitTotalElements ? parsedPage.totalElements : 0);
        const hasMoreByTotal = effectiveTotalElements > 0 && totalFetchedStreamCount < effectiveTotalElements && parsedPage.rows.length > 0;
        const hasMoreByTotalPages = Boolean(
          oneBasedClamped &&
          latestReportedTotalPages !== null &&
          pageParam < latestReportedTotalPages &&
          parsedPage.rows.length > 0
        );
        const hasNextNav = Boolean(explicitNextUrl || nextCursorUrl || nextOffsetUrl);
        const stopOnZeroAdded = parsedPage.rows.length > 0 && added === 0 && !isFirstProbeDuplicate && !hasNextNav && (!hasMoreByTotal || consecutiveZeroAdded >= 2);
        if ((parsedPage.isLast && !hasMoreByTotal && !hasMoreByTotalPages && !hasNextNav) || stopOnZeroAdded) {
          if (hasMoreByTotal && stopOnZeroAdded) {
            complete = false;
            errorMsg = `STOPPED_ON_DUPLICATE_PAGES (${totalFetchedStreamCount}/${effectiveTotalElements})`;
          }
          break;
        }
        if (step + 1 >= maxPages) {
          if (hasMoreByTotal || hasMoreByTotalPages || (latestReportedTotalPages !== null && pages < latestReportedTotalPages) || !parsedPage.isLast) {
            complete = false;
            errorMsg = `MAX_PAGES_REACHED (${pages}/${latestReportedTotalPages ?? maxPages})`;
          }
        }
      }

      if (
        complete &&
        !payload?.resumeRun &&
        latestReportedTotalElements !== null &&
        latestReportedTotalElements > 0 &&
        totalFetchedStreamCount + nonProbeDuplicatesSkipped < latestReportedTotalElements
      ) {
        complete = false;
        errorMsg = errorMsg || `INCOMPLETE_COUNT (${totalFetchedStreamCount}/${latestReportedTotalElements})`;
      }

      return {
        items,
        totalFetchedCount: totalFetchedStreamCount,
        pages,
        ok: succeeded && complete,
        complete,
        error: errorMsg,
        reportedTotalElements: latestReportedTotalElements,
        duplicateRowsSkipped,
        nonProbeDuplicatesSkipped
      };
    };

    if (activeSyncRunState?.runId === runId) {
      activeSyncRunState.phase = 'fetching_bookings';
    }
    const apiFetchStartedMs = Date.now();
    // Phase 6 ordering: fetch authoritative auxiliary lists FIRST so streamed chunks are accurately enriched!
    const [extPaged, canPaged, rccPaged] = await Promise.all([
      fetchPaged('reservation-extends/filter', true),
      fetchPaged('admin/cancelled-reservations', true),
      fetchPaged('reservation-company-changes/admin/filter', true)
    ]);

    const extractLinkSrcId = (row: any) =>
      str(
        row?.reservationId ??
        row?.reservation_id ??
        row?.sourceReservationId ??
        row?.source_reservation_id ??
        row?.reservation?.reservationId ??
        row?.reservation?.id ??
        row?.id
      );

    if (canPaged.items.length > 0) {
      for (const cRow of canPaged.items) {
        const sid = extractLinkSrcId(cRow);
        if (sid && !cancelledBySrcId.has(sid)) {
          cancelledBySrcId.set(sid, cRow);
        }
      }
    }

    if (rccPaged.items.length > 0) {
      for (const rRow of rccPaged.items) {
        const sid = extractLinkSrcId(rRow);
        if (!sid) continue;
        const prev = rccBySrcId.get(sid);
        if (!prev || num(rRow?.id, 0) >= num(prev?.id, 0)) {
          rccBySrcId.set(sid, rRow);
        }
      }
    }
    canAuthoritativeGlobal = canPaged.ok && cancelledBySrcId.size > 0;
    rccAuthoritativeGlobal = rccPaged.ok && rccBySrcId.size > 0;

    const resPaged = await fetchPaged('reservations/filter', false);

    const incompleteEndpoints: string[] = [];
    for (const [epName, epRes] of [
      ['reservations/filter', resPaged],
      ['reservation-extends/filter', extPaged],
      ['admin/cancelled-reservations', canPaged],
      ['reservation-company-changes/admin/filter', rccPaged]
    ] as Array<[string, Awaited<ReturnType<typeof fetchPaged>>]>) {
      if (!epRes.complete) {
        incompleteEndpoints.push(`${epName}${epRes.error ? ` (${epRes.error})` : ''}`);
      }
    }

    const presentSrcIds = new Set<string>([...streamCommittedKeys, ...streamAllKeys]);
    for (const it of resPaged.items) {
      const s1 = str(crmCore.extractSourceReservationId(it));
      const s2 = str(crmCore.extractReservationNumber(it)).replace(/^#+/, '').trim();
      const s3 = str(it?.id);
      const s4 = str(it?.reservation?.id);
      for (const cand of [s1, s2, s3, s4]) {
        if (cand) {
          presentSrcIds.add(cand);
          presentSrcIds.add(cand.replace(/^#+/, '').trim());
        }
      }
    }
    const missingAuthoritativeIds = Array.from(new Set([
      ...cancelledBySrcId.keys(),
      ...rccBySrcId.keys()
    ])).filter((sid) => sid && !presentSrcIds.has(sid) && !presentSrcIds.has(sid.replace(/^#+/, '').trim()));

    const fetchReservationDetailById = async (sid: string): Promise<Record<string, any> | null> => {
      try {
        const resp = await fetchWithRetry(buildRentalGateEndpointUrl(baseApi, `reservations/${encodeURIComponent(sid)}`));
        if (resp.status === 401 || resp.status === 403) {
          const authErr = buildRgHttpError(resp.status, '', `reservations/${sid}`);
          if (activeSyncRunState?.runId === runId && !activeSyncRunState.authError) {
            activeSyncRunState.authError = authErr;
          }
          try { runAbortController?.abort(authErr); } catch {}
          throw authErr;
        }
        if (!resp.ok) return null;
        const rawJson: any = await parseRgJsonResponseSafe(resp, `reservations/${sid}`).catch(() => null);
        if (!rawJson || typeof rawJson !== 'object') return null;
        const inner =
          (rawJson.data?.reservation && typeof rawJson.data.reservation === 'object' && !Array.isArray(rawJson.data.reservation) ? rawJson.data.reservation : null) ||
          (rawJson.reservation && typeof rawJson.reservation === 'object' && !Array.isArray(rawJson.reservation) ? rawJson.reservation : null) ||
          (rawJson.data && typeof rawJson.data === 'object' && !Array.isArray(rawJson.data) ? rawJson.data : null) ||
          (rawJson.result && typeof rawJson.result === 'object' && !Array.isArray(rawJson.result) ? rawJson.result : null) ||
          rawJson;
        if (!inner || typeof inner !== 'object' || Array.isArray(inner)) return null;
        return {
          ...inner,
          reservationId: inner.reservationId ?? inner.reservation_id ?? inner.id ?? sid,
          clientName: inner.client?.name ?? inner.customer?.name ?? inner.clientName ?? inner.customer_name,
          clientMobile: inner.client?.mobile ?? inner.client?.phone ?? inner.customer?.mobile ?? inner.customer?.phone ?? inner.clientMobile ?? inner.customer_phone,
          companyArName: inner.companyCar?.company?.arabicName ?? inner.companyCar?.company?.name ?? inner.company?.arabicName ?? inner.company?.name ?? inner.companyArName,
          companyEnName: inner.companyCar?.company?.englishName ?? inner.company?.englishName ?? inner.companyEnName,
          carNameEn: inner.companyCar?.car?.carNameEn ?? inner.car?.carNameEn ?? inner.carNameEn,
          carNameAr: inner.companyCar?.car?.carNameAr ?? inner.car?.carNameAr ?? inner.carNameAr
        };
      } catch (err: any) {
        if (err?.permanent || err?.httpStatus === 401 || err?.httpStatus === 403) {
          throw err;
        }
        return null;
      }
    };

    const backfillFailedIds: string[] = [];
    if (missingAuthoritativeIds.length > 0) {
      throwIfSyncCancelled();
      if (activeSyncRunState?.runId === runId) {
        activeSyncRunState.phase = 'backfilling';
      }
      let pendingRetryIds: string[] = [];
      for (const idChunk of chunkList(missingAuthoritativeIds, 10)) {
        throwIfSyncCancelled();
        const missingFetched = await Promise.all(
          idChunk.map(async (sid) => {
            const detail = await fetchReservationDetailById(sid);
            if (!detail) {
              pendingRetryIds.push(sid);
              return null;
            }
            return detail;
          })
        );
        for (const mf of missingFetched) {
          if (mf) resPaged.items.push(mf);
        }
      }
      // Safe targeted retry pass for any backfill IDs that failed during concurrent batching
      if (pendingRetryIds.length > 0) {
        if (retryBaseDelayMs > 0) {
          await new Promise((r) => setTimeout(r, retryBaseDelayMs));
        }
        for (const retryChunk of chunkList(pendingRetryIds, 3)) {
          const retried = await Promise.all(
            retryChunk.map(async (sid) => {
              const detail = await fetchReservationDetailById(sid);
              if (!detail) {
                backfillFailedIds.push(sid);
                return null;
              }
              return detail;
            })
          );
          for (const rf of retried) {
            if (rf) resPaged.items.push(rf);
          }
        }
      }
    }

    const resHasHeuristicCancelled = streamHeuristicCancelled || resPaged.items.some((it: any) =>
      crmCore.isCancelledStatus(it) || String(crmCore.extractReservationStatusCode(it, true) || '').includes('cancel')
    );
    const resHasHeuristicRejected = streamHeuristicRejected || resPaged.items.some((it: any) =>
      crmCore.isRejectedStatus(it) || String(crmCore.extractReservationStatusCode(it, true) || '').includes('declin') || String(crmCore.extractReservationStatusCode(it, true) || '').includes('reject')
    );
    const canAuthoritative = canPaged.ok && (cancelledBySrcId.size > 0 || !resHasHeuristicCancelled);
    const rccAuthoritative = rccPaged.ok && (rccBySrcId.size > 0 || !resHasHeuristicRejected);
    canAuthoritativeGlobal = canAuthoritative;
    rccAuthoritativeGlobal = rccAuthoritative;

    const remainingPrepared = await prepareReservationChunkForIngest(resPaged.items, streamOrderCursor);
    const finalCommitRes = remainingPrepared.readyToCommit;
    const incrementalSkippedCount = streamIncrementalSkippedCount + remainingPrepared.skippedUnchangedCount;
    const effectiveIncrementalActive = remainingPrepared.chunkIncrementalActive || (streamChunkCommittedCount > 0 && plan.mode === 'incremental');
    const excludedFilteredCount = streamExcludedFilteredCount + remainingPrepared.excludedCount;
    const excludedSourceIds = Array.from(new Set([...streamExcludedSourceIds, ...remainingPrepared.chunkExcludedIds])).slice(0, 200);
    const rangeFilteredCount = streamRangeFilteredCount + remainingPrepared.rangeCount;

    const dedupedExt = crmCore.dedupeExtensionsByNumber(extPaged.items);

    const activeOrOtherCount = streamActiveCount + remainingPrepared.deduped.filter((item: any) => crmCore.classifyReservationLifecycle(item) === 'active').length;
    const effectiveCancelledCount = streamEffectiveCancelledCount + remainingPrepared.deduped.filter((item: any) => crmCore.classifyReservationLifecycle(item) === 'cancelled').length;
    const effectiveRejectedCount = streamEffectiveRejectedCount + remainingPrepared.deduped.filter((item: any) => crmCore.classifyReservationLifecycle(item) === 'rejected').length;
    const cancelledListCount = canAuthoritative
      ? cancelledBySrcId.size
      : effectiveCancelledCount;
    const rejectedListCount = rccAuthoritative
      ? rccBySrcId.size
      : effectiveRejectedCount;
    const dualCancelledRejectedCount = streamDualCancelledRejectedCount + remainingPrepared.deduped.filter((item: any) => {
      const sid = str(crmCore.extractSourceReservationId(item) || crmCore.extractReservationNumber(item)).replace(/^#+/, '').trim();
      return Boolean(
        ((sid && cancelledBySrcId.has(sid)) || item.isSourceCancelled === true) &&
        ((sid && rccBySrcId.has(sid)) || (item.rccStatus && str(item.rccStatus).toUpperCase() === 'CLIENT_CANCELLED'))
      );
    }).length;
    const reassignedActiveCount = streamReassignedActiveCount + remainingPrepared.deduped.filter((item: any) => {
      const sid = str(crmCore.extractSourceReservationId(item) || crmCore.extractReservationNumber(item)).replace(/^#+/, '').trim();
      return isPrimaryActiveStatus(item) && Boolean((sid && rccBySrcId.has(sid)) || item.rccStatus);
    }).length;
    const uniqueSourceTotal = streamUniqueCount + remainingPrepared.deduped.length;
    const grossAcrossThreeLists = activeOrOtherCount + cancelledListCount + rejectedListCount;
    const remainingEligibleSourceIds = finalCommitRes
      .filter((item: any) => crmCore.classifyReservationLifecycle(item) === 'active')
      .map((item: any) => str(crmCore.extractSourceReservationId(item) || crmCore.extractReservationNumber(item)))
      .filter(Boolean);
    const filteredEligibleSourceIds = streamChunkCommittedCount > 0
      ? Array.from(new Set([...streamEligibleKeys, ...remainingEligibleSourceIds]))
      : remainingEligibleSourceIds;
    const sourceBreakdown: SyncSourceBreakdown = {
      uniqueSourceTotal,
      activeOrOtherCount,
      cancelledListCount,
      rejectedListCount,
      effectiveCancelledCount,
      effectiveRejectedCount,
      sourceEligibleCount: filteredEligibleSourceIds.length,
      grossAcrossThreeLists,
      dualCancelledRejectedCount,
      reassignedActiveCount,
      overlapCount: Math.max(0, grossAcrossThreeLists - uniqueSourceTotal),
      excludedFilteredCount,
      rangeFilteredCount,
      extensionsTotalCount: dedupedExt.length
    };

    const dedupeCollapsedCount = Math.max(0, (streamEnrichedCount + remainingPrepared.enrichedCount) - uniqueSourceTotal);
    const totalFetchedAll = Math.max(uniqueSourceTotal, num((resPaged as any).totalFetchedCount, resPaged.items.length));
    const totalInSource = effectiveIncrementalActive
      ? (streamExpectedIds.length + finalCommitRes.length + backfillFailedIds.length)
      : Math.max(totalFetchedAll + backfillFailedIds.length, num(resPaged.reportedTotalElements, 0));
    const expectedSourceIds = streamChunkCommittedCount > 0
      ? Array.from(new Set([...streamExpectedIds, ...finalCommitRes.map((item: any) => str(crmCore.extractSourceReservationId(item) || crmCore.extractReservationNumber(item))).filter(Boolean)]))
      : finalCommitRes.map((item: any) => str(crmCore.extractSourceReservationId(item) || crmCore.extractReservationNumber(item))).filter(Boolean);

    throwIfSyncCancelled();
    const apiResponseMs = Math.max(1, Date.now() - apiFetchStartedMs);
    const totalDuplicateSkipped =
      resPaged.duplicateRowsSkipped + extPaged.duplicateRowsSkipped + canPaged.duplicateRowsSkipped + rccPaged.duplicateRowsSkipped;
    if (activeSyncRunState?.runId === runId) {
      activeSyncRunState.apiResponseMs = apiResponseMs;
      activeSyncRunState.fetchedCount = totalFetchedAll;
      activeSyncRunState.duplicateCount = totalDuplicateSkipped;
      activeSyncRunState.skippedCount = excludedFilteredCount + rangeFilteredCount + dedupeCollapsedCount + incrementalSkippedCount;
      activeSyncRunState.totalExpected = Math.max(activeSyncRunState.totalExpected, totalInSource, finalCommitRes.length);
      activeSyncRunState.phase = 'updating_db';
    }
    const dbProcessStartedMs = Date.now();
    const isFullSnapshotCommit = !appliedRange?.hasCustomRange && !effectiveIncrementalActive && !payload?.resumeRun && streamChunkCommittedCount === 0;
    const finalCursorPayload = streamChunkFailedRecords.length === 0
      ? (activeSyncRunState?.lastCursor || streamLastSafeCursor)
      : streamLastSafeCursor;
    let syncResult = await ingestIncrementalSyncBatch(executor, {
      source: 'rental_gate_direct',
      actor,
      pagesFetched: resPaged.pages + extPaged.pages + canPaged.pages + rccPaged.pages,
      appliedRange,
      isFullSnapshot: isFullSnapshotCommit,
      cancelledAuthoritativeSynced: canAuthoritative && isFullSnapshotCommit,
      rejectedAuthoritativeSynced: rccAuthoritative && isFullSnapshotCommit,
      cancelledSourceIds: canAuthoritative ? Array.from(cancelledBySrcId.keys()) : undefined,
      rejectedSourceIds: rccAuthoritative ? Array.from(rccBySrcId.keys()) : undefined,
      expectedSourceIds,
      expectedEligibleSourceIds: filteredEligibleSourceIds,
      sourceEligibleCount: filteredEligibleSourceIds.length,
      excludedSourceIds,
      totalInSource,
      incompleteEndpoints,
      backfillFailedIds,
      sourceBreakdown,
      excludedFilteredCount,
      rangeFilteredCount: rangeFilteredCount + incrementalSkippedCount,
      dedupeCollapsedCount,
      resNonProbeDuplicatesSkipped: resPaged.nonProbeDuplicatesSkipped,
      duplicateSourceRowsSkipped: totalDuplicateSkipped,
      reservations: finalCommitRes,
      extensions: dedupedExt,
      syncMode: effectiveIncrementalActive ? 'incremental' : plan.mode,
      autoSyncMode,
      preSkippedNewIds: Array.from(streamSkippedNewIds),
      batchSize: plan.batchSize,
      pageSize,
      batchNumber: streamChunkCommittedCount + 1,
      skippedCount: incrementalSkippedCount,
      sinceIso: plan.sinceIso,
      streamCommittedCount: streamCommittedKeys.size,
      streamEligibleCount: streamEligibleKeys.size,
      cursor: finalCursorPayload,
      entityType: 'reservations',
      lastPage: streamChunkFailedRecords.length === 0 ? resPaged.pages : streamLastSafePage,
      runId,
      apiResponseMs,
      retryCount: activeSyncRunState?.runId === runId ? activeSyncRunState.retryCount : 0,
      remainingCount: 0,
      onProgress: (processedNow: number, totalBatchCount: number) => {
        if (activeSyncRunState?.runId === runId) {
          activeSyncRunState.processedCount = streamChunkImportedTotal + streamChunkUpdatedTotal + processedNow;
          activeSyncRunState.savedCount = streamChunkImportedTotal + streamChunkUpdatedTotal + processedNow;
          if (totalBatchCount > activeSyncRunState.totalExpected) {
            activeSyncRunState.totalExpected = totalBatchCount;
          }
        }
      }
    } as any);

    if (streamChunkCommittedCount > 0) {
      syncResult.importedCount = streamChunkImportedTotal + num(syncResult.importedCount, 0);
      syncResult.updatedCount = streamChunkUpdatedTotal + num(syncResult.updatedCount, 0);
      syncResult.unchangedCount = streamChunkUnchangedTotal + num(syncResult.unchangedCount, 0);
      syncResult.skippedNewCount = streamChunkSkippedNewTotal + num(syncResult.skippedNewCount, 0);
      syncResult.savedOrUpdatedCount = syncResult.importedCount + syncResult.updatedCount;
      if (streamChunkFailedRecords.length > 0) {
        const combinedFailed = [...streamChunkFailedRecords, ...(syncResult.failedRecords || [])];
        syncResult.failedRecords = combinedFailed.slice(0, 100);
        syncResult.failedCount = combinedFailed.length;
        syncResult.syncComplete = false;
        syncResult.status = 'partial';
        syncResult.reconciliation = {
          ...syncResult.reconciliation,
          failedCount: combinedFailed.length,
          failedRecords: combinedFailed.slice(0, 100),
          syncComplete: false
        };
      }
    }

    if (activeSyncRunState?.runId === runId) {
      activeSyncRunState.importedCount = num(syncResult.importedCount, 0);
      activeSyncRunState.updatedCount = num(syncResult.updatedCount, 0);
      activeSyncRunState.savedCount = num(syncResult.savedOrUpdatedCount, 0);
      activeSyncRunState.processedCount = num(syncResult.savedOrUpdatedCount, 0);
      activeSyncRunState.failedCount = num(syncResult.failedCount, 0);
      activeSyncRunState.remainingCount = num(syncResult.missingLocalCount, 0);
      activeSyncRunState.phase = 'verifying_integrity';
    }

    const allSkippedNewIds = new Set<string>(streamSkippedNewIds);
    for (const sk of syncResult.skippedNewIds || []) {
      const s = str(sk);
      const clean = s.replace(/^#+/, '').trim();
      if (s) allSkippedNewIds.add(s);
      if (clean) allSkippedNewIds.add(clean);
    }
    const isSkippedNewKey = (idVal: string) => {
      const s = str(idVal);
      const clean = s.replace(/^#+/, '').trim();
      return Boolean(s && (allSkippedNewIds.has(s) || allSkippedNewIds.has(clean)));
    };

    // Automatic targeted recovery pass if any source or eligible booking IDs are missing/mismatched
    const recoveryTargetIds = (!appliedRange?.hasCustomRange)
      ? Array.from(new Set([
          ...(syncResult.missingSourceIds || []),
          ...(syncResult.missingEligibleIds || []),
          ...(syncResult.backfillFailedIds || [])
        ].map((s) => str(s)).filter((s) => Boolean(s) && !isSkippedNewKey(s))))
      : [];
    if (recoveryTargetIds.length > 0 && recoveryTargetIds.length <= 100) {
      const filteredByKey = new Map<string, any>(streamKeyToRawSample);
      for (const item of remainingPrepared.filtered) {
        const sid = str(crmCore.extractSourceReservationId(item) || crmCore.extractReservationNumber(item));
        const cleanSid = sid.replace(/^#+/, '').trim();
        if (sid) filteredByKey.set(sid, item);
        if (cleanSid) filteredByKey.set(cleanSid, item);
      }
      const recoveredBatch: any[] = [];
      for (const rChunk of chunkList(recoveryTargetIds, 5)) {
        const fetchedDetails = await Promise.all(
          rChunk.map(async (sid) => {
            const freshDetail = await fetchReservationDetailById(sid);
            if (freshDetail) return enrichResItem(freshDetail);
            return filteredByKey.get(sid) || filteredByKey.get(sid.replace(/^#+/, '').trim()) || null;
          })
        );
        for (const item of fetchedDetails) {
          if (item) recoveredBatch.push(item);
        }
      }
      if (recoveredBatch.length > 0) {
        const recoveryRes = await ingestIncrementalSyncBatch(executor, {
          source: 'rental_gate_direct',
          actor,
          autoSyncMode,
          preSkippedNewIds: Array.from(allSkippedNewIds),
          isFullSnapshot: false,
          isRetryPass: true,
          pagesFetched: recoveredBatch.length,
          expectedSourceIds: recoveryTargetIds,
          totalInSource,
          sourceBreakdown,
          reservations: recoveredBatch,
          extensions: []
        });
        for (const sk of recoveryRes.skippedNewIds || []) {
          const s = str(sk);
          const clean = s.replace(/^#+/, '').trim();
          if (s) allSkippedNewIds.add(s);
          if (clean) allSkippedNewIds.add(clean);
        }
        const recSet = new Set(recoveredBatch.map((r) => str(crmCore.extractSourceReservationId(r) || crmCore.extractReservationNumber(r)).replace(/^#+/, '').trim()).filter(Boolean));
        const recFailSet = new Set((recoveryRes.failedRecords || []).map((f) => str(f.sourceReservationId || f.reservationNumber || f.identifier).replace(/^#+/, '').trim()).filter(Boolean));
        const checkDbRes = await executor.query(
          `SELECT id, reservation_number, source_reservation_id, original_status_code, original_status_ar, internal_status, is_source_cancelled, is_source_rejected, rejected_at, cancelled_at FROM reservations`
        ).catch(() => ({ rows: [] as any[] }));
        let verifyRows: any[] = Array.isArray(checkDbRes?.rows) ? checkDbRes.rows : [];
        if (verifyRows.length === 0) {
          const starVerify = await executor.query(`SELECT * FROM reservations`).catch(() => ({ rows: [] as any[] }));
          if (Array.isArray(starVerify?.rows)) verifyRows = starVerify.rows;
        }
        if (verifyRows.length > 0) {
          const dbEligSet = new Set<string>();
          let nextDbElig = 0;
          for (const vr of verifyRows) {
            const isElig = crmCore.classifyReservationLifecycle({
              originalStatusCode: vr.original_status_code,
              originalStatusAr: vr.original_status_ar,
              internalStatus: vr.internal_status,
              isSourceCancelled: vr.is_source_cancelled,
              isSourceRejected: vr.is_source_rejected,
              rejectedAt: vr.rejected_at,
              cancelledAt: vr.cancelled_at
            }) === 'active';
            if (isElig) {
              nextDbElig++;
              const k1 = str(vr.source_reservation_id);
              const k2 = str(vr.reservation_number);
              if (k1) { dbEligSet.add(k1); dbEligSet.add(k1.replace(/^#+/, '').trim()); }
              if (k2) { dbEligSet.add(k2); dbEligSet.add(k2.replace(/^#+/, '').trim()); }
            }
          }
          const recoveryEligibleExpected = filteredEligibleSourceIds.filter((esid: string) => !isSkippedNewKey(esid));
          const recoveryExpectedAll = expectedSourceIds.filter((esid: string) => !isSkippedNewKey(esid));
          const nextMissingElig = recoveryEligibleExpected.filter((esid: string) => {
            const clean = esid.replace(/^#+/, '').trim();
            return !dbEligSet.has(esid) && !dbEligSet.has(clean);
          });
          const nextDbAllSet = new Set<string>();
          for (const vr of verifyRows) {
            const k1 = str(vr.source_reservation_id);
            const k2 = str(vr.reservation_number);
            if (k1) { nextDbAllSet.add(k1); nextDbAllSet.add(k1.replace(/^#+/, '').trim()); }
            if (k2) { nextDbAllSet.add(k2); nextDbAllSet.add(k2.replace(/^#+/, '').trim()); }
          }
          const nextMissingSrc = recoveryExpectedAll.filter((esid: string) => {
            const clean = esid.replace(/^#+/, '').trim();
            return !nextDbAllSet.has(esid) && !nextDbAllSet.has(clean);
          });
          const nextSourceEligCount = autoSyncMode === AUTO_SYNC_MODES.UPDATE_EXISTING_ONLY
            ? recoveryEligibleExpected.length
            : filteredEligibleSourceIds.length;
          const nextEligGap = autoSyncMode === AUTO_SYNC_MODES.UPDATE_EXISTING_ONLY
            ? nextMissingElig.length
            : Math.max(Math.abs(nextSourceEligCount - nextDbElig), nextMissingElig.length);
          const nextBackfillFailed = (syncResult.backfillFailedIds || []).filter((id) => !recSet.has(str(id).replace(/^#+/, '').trim()) || recFailSet.has(str(id).replace(/^#+/, '').trim()));
          const nextComplete =
            recoveryRes.failedRecords.length === 0 &&
            nextMissingSrc.length === 0 &&
            incompleteEndpoints.length === 0 &&
            nextBackfillFailed.length === 0 &&
            syncResult.unfetchedSourceGap === 0 &&
            nextMissingElig.length === 0 &&
            nextEligGap === 0;
          syncResult = {
            ...syncResult,
            importedCount: syncResult.importedCount + recoveryRes.importedCount,
            updatedCount: syncResult.updatedCount + recoveryRes.updatedCount,
            unchangedCount: num(syncResult.unchangedCount, 0) + num(recoveryRes.unchangedCount, 0),
            skippedNewCount: num(syncResult.skippedNewCount, 0) + num(recoveryRes.skippedNewCount, 0),
            savedOrUpdatedCount: syncResult.savedOrUpdatedCount + recoveryRes.savedOrUpdatedCount,
            dbTotalReservations: verifyRows.length,
            sourceEligibleCount: nextSourceEligCount,
            dbEligibleCount: nextDbElig,
            eligibleCountGap: nextEligGap,
            missingEligibleIds: nextMissingElig,
            missingLocalCount: nextMissingSrc.length,
            missingSourceIds: nextMissingSrc,
            backfillFailedIds: nextBackfillFailed,
            failedRecords: recoveryRes.failedRecords,
            failedCount: recoveryRes.failedRecords.length,
            syncComplete: nextComplete,
            status: nextComplete ? 'success' : 'partial',
            reconciliation: {
              ...syncResult.reconciliation,
              importedCount: syncResult.importedCount + recoveryRes.importedCount,
              updatedCount: syncResult.updatedCount + recoveryRes.updatedCount,
              unchangedCount: num(syncResult.unchangedCount, 0) + num(recoveryRes.unchangedCount, 0),
              skippedNewCount: num(syncResult.skippedNewCount, 0) + num(recoveryRes.skippedNewCount, 0),
              savedOrUpdatedCount: syncResult.savedOrUpdatedCount + recoveryRes.savedOrUpdatedCount,
              dbTotalReservations: verifyRows.length,
              sourceEligibleCount: nextSourceEligCount,
              dbEligibleCount: nextDbElig,
              eligibleCountGap: nextEligGap,
              missingEligibleIds: nextMissingElig.slice(0, 100),
              missingLocalCount: nextMissingSrc.length,
              missingSourceIds: nextMissingSrc.slice(0, 100),
              backfillFailedIds: nextBackfillFailed.slice(0, 100),
              failedRecords: recoveryRes.failedRecords.slice(0, 100),
              failedCount: recoveryRes.failedRecords.length,
              syncComplete: nextComplete,
              verifiedAt: recoveryRes.finishedAt
            }
          };
          await executor.query(
            `UPDATE sync_checkpoints
             SET last_status = $2::text,
                 last_successful_at = CASE WHEN $2::text = 'success' THEN $3::timestamptz ELSE last_successful_at END,
                 last_error = $4::text,
                 meta = $5::jsonb,
                 updated_at = $3::timestamptz
             WHERE source = $1::text`,
            [
              'rental_gate_direct',
              syncResult.status,
              recoveryRes.finishedAt,
              nextComplete ? '' : `فرق المستحقة (${nextSourceEligCount}/${nextDbElig}) · مفقود ${nextMissingSrc.length}`,
              JSON.stringify(syncResult.reconciliation)
            ]
          ).catch(() => undefined);
        }
      }
    }

    if (syncResult.status === 'success') {
      await executor.query(
        `UPDATE sync_checkpoints
         SET last_status = 'success',
             last_error = '',
             meta = COALESCE(meta, '{}'::jsonb) - 'authBlocked' - 'authBlockedTokenHash' - 'authBlockedStatus' - 'authBlockedAt' - 'authBlockedMessage' - 'lastBlockedAttemptAt',
             updated_at = NOW()
         WHERE source = 'rental_gate_direct'`
      ).catch(() => undefined);
    }

    // Alert supervisors/admins and log whenever any discrepancy remains after auto-recovery
    const hasCountOrMissingGap =
      syncResult.missingLocalCount > 0 ||
      syncResult.eligibleCountGap > 0 ||
      (syncResult.missingEligibleIds && syncResult.missingEligibleIds.length > 0);
    const hasPersistentDiscrepancy =
      !syncResult.syncComplete || hasCountOrMissingGap;
    if (hasPersistentDiscrepancy && !appliedRange?.hasCustomRange) {
      const gapDesc = hasCountOrMissingGap
        ? `عدم تطابق أعداد الحجوزات بعد المزامنة: المستحقة في Rental Gate (${syncResult.sourceEligibleCount}) مقابل CRM (${syncResult.dbEligibleCount}) · الفرق: ${syncResult.eligibleCountGap} · سجلات مفقودة: ${syncResult.missingLocalCount}`
        : `عدم اكتمال أحد مسارات جلب المزامنة من Rental Gate رغم تطابق الحجوزات (${syncResult.sourceEligibleCount}/${syncResult.dbEligibleCount}): ${(syncResult.incompleteEndpoints || []).join(' | ')}`;
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn(`[RG Sync Discrepancy] ${gapDesc}`, {
          missingSourceIds: syncResult.missingSourceIds.slice(0, 20),
          missingEligibleIds: syncResult.missingEligibleIds.slice(0, 20),
          incompleteEndpoints: syncResult.incompleteEndpoints
        });
      }
      await logBackendError(
        executor,
        'syncService',
        'reconciliationDiscrepancy',
        new Error(gapDesc),
        {
          sourceEligibleCount: syncResult.sourceEligibleCount,
          dbEligibleCount: syncResult.dbEligibleCount,
          eligibleCountGap: syncResult.eligibleCountGap,
          missingLocalCount: syncResult.missingLocalCount,
          missingEligibleIds: syncResult.missingEligibleIds.slice(0, 50),
          missingSourceIds: syncResult.missingSourceIds.slice(0, 50),
          incompleteEndpoints: syncResult.incompleteEndpoints
        }
      ).catch(() => undefined);

      const dayBucket = new Date().toISOString().slice(0, 10);
      const sigIds = syncResult.missingEligibleIds.slice(0, 6).join('_') || syncResult.missingSourceIds.slice(0, 6).join('_') || 'gap';
      const eventKey = `sync_gap:${dayBucket}:${syncResult.sourceEligibleCount}_${syncResult.dbEligibleCount}_${sigIds.replace(/[^A-Za-z0-9_.:|-]/g, '_').slice(0, 60)}`;
      for (const alertRole of ['general_manager', 'developer', 'supervisor']) {
        await executor.query(
          `INSERT INTO notifications (id, recipient_employee_id, recipient_role, type, title, message, entity_type, entity_id, is_read, created_at, updated_at, event_key)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,FALSE,NOW(),NOW(),$9)
           ON CONFLICT (event_key, recipient_employee_id, recipient_role) WHERE event_key <> '' DO NOTHING`,
          [
            generateId('NTF'),
            '',
            alertRole,
            'warning',
            'تنبيه: فرق في مطابقة أعداد الحجوزات مع Rental Gate',
            gapDesc,
            'Sync',
            syncResult.syncId,
            eventKey
          ]
        ).catch(() => undefined);
      }
    }

    if (serverCfg.gasWebAppUrl && Array.isArray(syncResult.mutatedReservations) && syncResult.mutatedReservations.length > 0) {
      try {
        if (activeSyncRunState?.runId === runId) {
          activeSyncRunState.phase = 'mirroring';
        }
        const toMirror = syncResult.mutatedReservations.slice(0, 100);
        await enqueueSheetsMirrorBatch(
          executor,
          toMirror.map((r) => ({
            entityType: 'Reservation',
            entityId: r.id,
            action: 'upsertReservation',
            payload: r
          }))
        );
        const mirrorPausedRes = await executor.query<{ value: string }>(
          `SELECT value FROM settings WHERE key = 'sheets_mirror_paused' LIMIT 1`
        ).catch(() => ({ rows: [] as Array<{ value: string }> }));
        const isMirrorPaused = String(mirrorPausedRes?.rows?.[0]?.value || '').toLowerCase() === 'true';
        if (!isMirrorPaused && payload?.deferMirrorFlush !== false) {
          const bgFlushTimer = setTimeout(() => {
            void flushSheetsMirrorOutbox(executor, fetchFn).catch(() => undefined);
          }, 150);
          if (typeof bgFlushTimer.unref === 'function') bgFlushTimer.unref();
        }
      } catch (mirrorErr: any) {
        // Google Sheets mirroring is strictly non-blocking and must never fail or delay Neon sync
        console.warn('[Sheets Mirror Non-Blocking Warning]', String(mirrorErr?.message || mirrorErr).slice(0, 200));
      }
    }

    let createdSyncSummary: PullCreatedReservationsResult | null = null;
    let createdSyncWarning = '';
    if (!appliedRange?.hasCustomRange && payload?.skipCreatedSync !== true) {
      try {
        createdSyncSummary = await pullCreatedReservationsAndReconcile(executor, actor, {
          fetchFn,
          pageSize,
          maxPages,
          retryBaseDelayMs,
          maxRetries,
          strictCreatedSync: payload?.strictCreatedSync === true,
          autoSyncMode,
          signal: runAbortController?.signal,
          baseApi,
          authHeaders
        });
        if (
          createdSyncSummary &&
          (createdSyncSummary.insertedCount > 0 ||
            createdSyncSummary.updatedCount > 0 ||
            createdSyncSummary.transferredCount > 0 ||
            createdSyncSummary.closedCount > 0)
        ) {
          await invalidateAndBumpVersion(
            executor,
            ['reservations', 'followUps', 'todayRadar', 'dashboard', 'employees', 'customers', 'activity'],
            true
          ).catch(() => undefined);
        }
      } catch (createdErr: any) {
        if (createdErr?.httpStatus === 401 || createdErr?.httpStatus === 403 || createdErr?.isAuthError) {
          throw createdErr;
        }
        if (payload?.strictCreatedSync === true) {
          throw createdErr;
        }
        createdSyncWarning = str(createdErr?.message || 'CREATED_SYNC_PARTIAL_ERROR').slice(0, 240);
        await logBackendError(executor, 'syncService', 'createdReservationsPullWarning', createdErr).catch(() => undefined);
      }
    }

    const dbProcessingMs = Math.max(1, Date.now() - dbProcessStartedMs);
    const totalDurationMs = Math.max(1, Date.now() - pullStartedMs);
    const retryCountOut = activeSyncRunState?.runId === runId ? activeSyncRunState.retryCount : 0;
    const isMainComplete = syncResult.syncComplete !== false && syncResult.status !== 'partial';
    const isCreatedPartial = Boolean(
      createdSyncWarning ||
      (createdSyncSummary &&
        createdSyncSummary.endpointSupported !== false &&
        (createdSyncSummary.complete === false || num(createdSyncSummary.failedChecks, 0) > 0))
    );
    const overallComplete = isMainComplete && !isCreatedPartial;
    const overallStatus: 'success' | 'partial' = overallComplete ? 'success' : 'partial';
    const canonicalOutcomeStatus: SyncCanonicalLifecycleState = overallComplete ? 'Completed' : 'Partial';
    const partialErrorMsg = overallComplete
      ? ''
      : (createdSyncWarning ||
          (isCreatedPartial ? `مزامنة تم الإنشاء غير مكتملة (فشل فحص ${num(createdSyncSummary?.failedChecks, 0)})` : '') ||
          `مزامنة جزئية: مفقود ${num(syncResult.missingLocalCount, 0)} · فاشل ${num(syncResult.failedCount, 0)}`);

    if (activeSyncRunState?.runId === runId) {
      activeSyncRunState.dbProcessingMs = dbProcessingMs;
      activeSyncRunState.importedCount = num(syncResult.importedCount, 0);
      activeSyncRunState.updatedCount = num(syncResult.updatedCount, 0);
      activeSyncRunState.savedCount = num(syncResult.savedOrUpdatedCount, 0);
      activeSyncRunState.processedCount = num(syncResult.savedOrUpdatedCount, 0);
      activeSyncRunState.failedCount = num(syncResult.failedCount, 0);
      activeSyncRunState.remainingCount = num(syncResult.missingLocalCount, 0);
      activeSyncRunState.phase = 'finishing';
    }
    const finishedIso = new Date().toISOString();
    await recordWorkerSyncOutcome(executor, {
      triggerType,
      startedAt: pullStartedIso,
      finishedAt: finishedIso,
      durationMs: totalDurationMs,
      ok: overallComplete,
      partial: !overallComplete,
      canonicalStatus: canonicalOutcomeStatus,
      autoSyncMode,
      runId,
      apiResponseMs,
      dbProcessingMs,
      failedCount: num(syncResult.failedCount, 0),
      retryCount: retryCountOut,
      remainingCount: num(syncResult.missingLocalCount, 0),
      importedCount: syncResult.importedCount,
      updatedCount: syncResult.updatedCount,
      unchangedCount: num(syncResult.unchangedCount, 0),
      extensionsCount: syncResult.extensionsCount,
      errorMessage: partialErrorMsg
    });
    if (activeSyncRunState?.runId === runId) {
      activeSyncRunState.phase = overallComplete ? 'completed' : 'partial';
      activeSyncRunState.canonicalStatus = canonicalOutcomeStatus;
    }
    await emitSyncWorkerStatusRealtime(executor, 'syncWorkerCompleted', actor?.id || 'SYSTEM_AUTO_SYNC').catch(() => undefined);

    return {
      ...syncResult,
      status: overallStatus,
      ok: overallComplete,
      partial: !overallComplete,
      syncComplete: overallComplete,
      runId,
      apiResponseMs,
      dbProcessingMs,
      retryCount: retryCountOut,
      remainingCount: num(syncResult.missingLocalCount, 0),
      cancelled: false,
      fetchedCount: totalFetchedAll,
      excludedFilteredCount,
      rangeFilteredCount,
      syncMode: effectiveIncrementalActive ? 'incremental' : plan.mode,
      autoSyncMode,
      unchangedCount: num(syncResult.unchangedCount, 0),
      skippedNewCount: num(syncResult.skippedNewCount, 0),
      canonicalStatus: canonicalOutcomeStatus,
      batchSize: plan.batchSize,
      batchNumber: streamChunkCommittedCount + 1,
      skippedCount: incrementalSkippedCount,
      resumedFromPage: Math.max(0, num(payload?.resumedFromPage, 0)),
      createdSyncSummary
    };
  } catch (err: any) {
    const errIso = new Date().toISOString();
    const rootAuthErr =
      activeSyncRunState?.runId === runId && activeSyncRunState.authError && !activeSyncRunState.cancelRequested
        ? activeSyncRunState.authError
        : null;
    const effectiveErr = rootAuthErr || err;
    const isCancelled = Boolean(
      !rootAuthErr &&
      ((activeSyncRunState?.runId === runId && activeSyncRunState.cancelRequested) || err?.isSyncCancelled)
    );
    const isPaused = Boolean(
      !rootAuthErr &&
      !isCancelled &&
      ((activeSyncRunState?.runId === runId && activeSyncRunState.pauseRequested) || err?.isSyncPaused)
    );
    const isAuthErr = !isCancelled && !isPaused && isRgAuthFailure(effectiveErr);
    const errMsg = isPaused
      ? 'SYNC_PAUSED: تم إيقاف المزامنة مؤقتاً بأمان مع حفظ نقطة الاستئناف.'
      : isCancelled
        ? 'SYNC_CANCELLED: تم إيقاف عملية المزامنة يدوياً بأمان دون التأثير على البيانات المحفوظة.'
        : String(effectiveErr?.message || 'فشلت عملية السحب من Rental Gate API.');
    const durationMs = Math.max(1, Date.now() - pullStartedMs);

    if (isPaused) {
      const savedCursor = activeSyncRunState?.lastCursor || JSON.stringify({ page: activeSyncRunState?.currentPage || 0, fetchedCount: activeSyncRunState?.fetchedCount || 0 });
      await upsertSyncCheckpointSafe(
        executor,
        'rental_gate_direct',
        'paused',
        activeSyncRunState?.fetchedCount || 0,
        '',
        { runId, pausedAt: errIso, pausedBy: actor?.id || 'OPERATOR', pausedPage: activeSyncRunState?.currentPage || 0 },
        savedCursor
      );
      await executor.query(
        `UPDATE sync_worker_state
         SET status = 'paused',
             is_syncing = FALSE,
             locked_by = '',
             lock_expires_at = NULL,
             paused_by = $1::text,
             paused_at = $2::timestamptz,
             updated_at = NOW()
         WHERE id = 'primary'`,
        [str(actor?.id || 'OPERATOR'), errIso]
      ).catch(() => undefined);
      await emitSyncWorkerStatusRealtime(executor, 'syncWorkerPaused', actor?.id || 'OPERATOR').catch(() => undefined);
      return {
        syncId: runId,
        runId,
        status: 'partial',
        syncComplete: false,
        paused: true,
        cancelled: false,
        canonicalStatus: 'Paused',
        syncMode: activeSyncRunState?.syncMode || 'hybrid',
        batchSize: activeSyncRunState?.batchSize || DEFAULT_SYNC_BATCH_SIZE,
        batchNumber: activeSyncRunState?.batchNumber || 0,
        lastCursor: savedCursor,
        importedCount: activeSyncRunState?.importedCount || 0,
        updatedCount: activeSyncRunState?.updatedCount || 0,
        extensionsCount: 0,
        pagesFetched: activeSyncRunState?.currentPage || 0,
        durationMs,
        startedAt: pullStartedIso,
        finishedAt: errIso,
        checkpointAt: errIso,
        changedReservations: [],
        fetchedCount: activeSyncRunState?.fetchedCount || 0,
        totalInSource: activeSyncRunState?.totalExpected || 0,
        savedOrUpdatedCount: activeSyncRunState?.savedCount || 0,
        dbTotalReservations: 0,
        sourceEligibleCount: 0,
        dbEligibleCount: 0,
        eligibleCountGap: 0,
        missingEligibleIds: [],
        extraEligibleDbIds: [],
        duplicateHandledCount: activeSyncRunState?.duplicateCount || 0,
        failedCount: 0,
        failedRecords: [],
        missingLocalCount: 0,
        missingSourceIds: [],
        incompleteEndpoints: [],
        backfillFailedIds: [],
        unfetchedSourceGap: 0,
        reconciliation: {
          totalInSource: activeSyncRunState?.totalExpected || 0,
          fetchedCount: activeSyncRunState?.fetchedCount || 0,
          uniqueSourceCount: activeSyncRunState?.fetchedCount || 0,
          savedOrUpdatedCount: activeSyncRunState?.savedCount || 0,
          importedCount: activeSyncRunState?.importedCount || 0,
          updatedCount: activeSyncRunState?.updatedCount || 0,
          dbTotalReservations: 0,
          sourceEligibleCount: 0,
          dbEligibleCount: 0,
          eligibleCountGap: 0,
          missingEligibleIds: [],
          extraEligibleDbIds: [],
          duplicateHandledCount: activeSyncRunState?.duplicateCount || 0,
          excludedFilteredCount: 0,
          excludedSourceIds: [],
          rangeFilteredCount: 0,
          failedCount: 0,
          failedRecords: [],
          missingLocalCount: 0,
          missingSourceIds: [],
          incompleteEndpoints: [],
          backfillFailedIds: [],
          unfetchedSourceGap: 0,
          syncComplete: false,
          verifiedAt: errIso
        }
      } as SyncIngestResult;
    }

    let alreadyBlockedSameToken = false;
    if (isAuthErr && resolvedRgTokenHash) {
      try {
        const existingCkRes = await executor.query<any>(
          `SELECT * FROM sync_checkpoints WHERE source = 'rental_gate_direct' LIMIT 1`
        );
        const prevCk = existingCkRes.rows?.[0];
        let prevMeta: Record<string, any> = {};
        if (prevCk?.meta) {
          try {
            prevMeta = typeof prevCk.meta === 'string' ? JSON.parse(prevCk.meta) : { ...(prevCk.meta || {}) };
          } catch {
            prevMeta = {};
          }
        }
        alreadyBlockedSameToken = Boolean(
          prevCk?.last_status === 'auth_error' &&
          prevMeta.authBlocked === true &&
          str(prevMeta.authBlockedTokenHash) === resolvedRgTokenHash
        );
        await executor.query(
          `INSERT INTO sync_checkpoints (
             source, last_sync_at, last_successful_at, last_cursor, last_batch_count,
             last_status, last_error, meta, updated_at
           ) VALUES ($1,$2::timestamptz,NULL,'',0,'auth_error',$3,$4::jsonb,$2::timestamptz)
           ON CONFLICT (source) DO UPDATE SET
             last_sync_at = EXCLUDED.last_sync_at,
             last_status = 'auth_error',
             last_error = EXCLUDED.last_error,
             meta = EXCLUDED.meta,
             updated_at = EXCLUDED.updated_at`,
          [
            'rental_gate_direct',
            errIso,
            errMsg.slice(0, 500),
            JSON.stringify({
              ...prevMeta,
              authBlocked: true,
              authBlockedStatus: Number((effectiveErr as any)?.httpStatus || 401),
              authBlockedTokenHash: resolvedRgTokenHash,
              authBlockedAt: prevMeta.authBlockedAt && alreadyBlockedSameToken ? prevMeta.authBlockedAt : errIso,
              lastBlockedAttemptAt: errIso,
              authBlockedMessage: errMsg.slice(0, 300)
            })
          ]
        ).catch(() => undefined);
      } catch {
        // Non-fatal on partial mocks
      }
    }

    const shouldWriteSyncLog = !isAuthErr || !alreadyBlockedSameToken || triggerType === 'manual';
    if (shouldWriteSyncLog) {
      const errLogId = generateId('SYNC');
      await executor.query(
        `INSERT INTO sync_log (
          id, triggered_by_id, triggered_by_name, status, imported_count, updated_count,
          extensions_count, pages_fetched, error_message, duration_ms, started_at, finished_at
        ) VALUES ($1,$2,$3,$4,0,0,0,0,$5,$6,$7::timestamptz,$8::timestamptz)`,
        [
          errLogId,
          str(actor?.id || 'SYSTEM_AUTO_SYNC'),
          str(actor?.name || 'المزامنة التلقائية'),
          isCancelled ? 'cancelled' : 'error',
          errMsg.slice(0, 500),
          durationMs,
          pullStartedIso,
          errIso
        ]
      ).catch(() => undefined);
      await executor.query(
        `UPDATE sync_log
         SET run_id = $2,
             api_response_ms = $3,
             db_processing_ms = $4,
             failed_count = $5,
             retry_count = $6,
             cancelled = $7
         WHERE id = $1`,
        [
          errLogId,
          runId,
          activeSyncRunState?.runId === runId ? activeSyncRunState.apiResponseMs : 0,
          activeSyncRunState?.runId === runId ? activeSyncRunState.dbProcessingMs : 0,
          isCancelled ? 0 : 1,
          activeSyncRunState?.runId === runId ? activeSyncRunState.retryCount : 0,
          isCancelled
        ]
      ).catch(() => undefined);
    }

    if (!isCancelled && !(isAuthErr && alreadyBlockedSameToken)) {
      await logBackendError(executor, 'syncService', `pullFromRentalGateDirect:${triggerType}`, effectiveErr).catch(() => undefined);
    }
    await recordWorkerSyncOutcome(executor, {
      triggerType,
      startedAt: pullStartedIso,
      finishedAt: errIso,
      durationMs,
      ok: false,
      cancelled: isCancelled,
      runId,
      apiResponseMs: activeSyncRunState?.runId === runId ? activeSyncRunState.apiResponseMs : 0,
      dbProcessingMs: activeSyncRunState?.runId === runId ? activeSyncRunState.dbProcessingMs : 0,
      failedCount: isCancelled ? 0 : 1,
      retryCount: activeSyncRunState?.runId === runId ? activeSyncRunState.retryCount : 0,
      remainingCount: activeSyncRunState?.runId === runId ? activeSyncRunState.remainingCount : 0,
      errorMessage: errMsg
    });
    if (isAuthErr) {
      await executor.query(
        `UPDATE sync_worker_state
         SET status = 'error',
             next_run_at = NULL,
             last_error = $1,
             updated_at = NOW()
         WHERE id = 'primary'`,
        [errMsg.slice(0, 500)]
      ).catch(() => undefined);
    }
    if (activeSyncRunState?.runId === runId) {
      activeSyncRunState.phase = isCancelled ? 'cancelled' : 'error';
      activeSyncRunState.canonicalStatus = isCancelled ? 'Stopped' : 'Failed';
    }
    await emitSyncWorkerStatusRealtime(
      executor,
      isCancelled ? 'syncWorkerCancelled' : 'syncWorkerError',
      actor?.id || 'SYSTEM_AUTO_SYNC'
    ).catch(() => undefined);
    throw effectiveErr;
  } finally {
    activePullInFlight = false;
    if (activeSyncRunState?.runId === runId) {
      activeSyncRunState = null;
    }
    await releaseSyncDistributedLock(executor, lockOwner).catch(() => undefined);
  }
}

export async function retryFailedSyncRecords(
  executor: DbExecutor,
  actor: SyncActor,
  payload: Record<string, any> = {},
  fetchFn: typeof fetch = fetch
): Promise<SyncIngestResult> {
  if (activePullInFlight) {
    throw new Error('SYNC_IN_PROGRESS: عملية المزامنة قيد التنفيذ بالفعل، يرجى الانتظار حتى اكتمال السحب الحالي.');
  }

  const ckRes = await executor.query(
    `SELECT * FROM sync_checkpoints ORDER BY updated_at DESC LIMIT 5`
  ).catch(() => ({ rows: [] as any[] }));
  const primaryCk = ckRes.rows.find((c: any) => str(c.source) === 'rental_gate_direct') || ckRes.rows[0] || null;
  let ckMeta: any = null;
  if (primaryCk?.meta) {
    try {
      ckMeta = typeof primaryCk.meta === 'string' ? JSON.parse(primaryCk.meta) : primaryCk.meta;
    } catch {
      ckMeta = null;
    }
  }

  const requestedIds = Array.isArray(payload?.recordIds)
    ? payload.recordIds.map((x: any) => str(x)).filter(Boolean)
    : [];
  const metaFailedIds = Array.isArray(ckMeta?.failedRecords)
    ? ckMeta.failedRecords.map((f: any) => str(f?.sourceReservationId || f?.reservationNumber || f?.identifier)).filter(Boolean)
    : [];
  const metaMissingIds = Array.isArray(ckMeta?.missingSourceIds)
    ? ckMeta.missingSourceIds.map((x: any) => str(x)).filter(Boolean)
    : [];
  const metaBackfillIds = Array.isArray(ckMeta?.backfillFailedIds)
    ? ckMeta.backfillFailedIds.map((x: any) => str(x)).filter(Boolean)
    : [];

  const targetIds = Array.from(new Set([...requestedIds, ...metaMissingIds, ...metaBackfillIds, ...metaFailedIds].filter(Boolean)));
  const hasEndpointGap = Array.isArray(ckMeta?.incompleteEndpoints) && ckMeta.incompleteEndpoints.length > 0;
  const hasUnfetchedGap = num(ckMeta?.unfetchedSourceGap, 0) > 0;

  // If endpoints were truncated or IDs aren't enumerable individually, re-run full authoritative pull cleanly
  if (hasEndpointGap || hasUnfetchedGap || targetIds.length === 0) {
    return pullFromRentalGateDirect(executor, actor, payload, fetchFn);
  }

  const serverCfg = await resolveServerConfig(executor);
  const rgToken = str(serverCfg.rgToken).replace(/^Bearer\s+/i, '');
  if (!rgToken) {
    throw new Error('NO_RG_TOKEN: يرجى إدخال توكن Rental Gate في الإعدادات (أو ضبط متغير RG_TOKEN على الخادم).');
  }

  const runId = str(payload?.runId) || generateId('RUN');
  const lockOwner = `retry_${actor?.id || 'system'}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const acquired = await acquireSyncDistributedLock(executor, lockOwner, 300, runId);
  if (!acquired) {
    throw new Error('SYNC_IN_PROGRESS: عملية المزامنة قيد التنفيذ بالفعل، يرجى الانتظار حتى اكتمال السحب الحالي.');
  }

  activePullInFlight = true;
  const retryStartedMs = Date.now();
  const retryStartedIso = new Date(retryStartedMs).toISOString();
  const runAbortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
  activeSyncRunState = {
    runId,
    triggerType: 'manual',
    syncMode: 'reconcile',
    canonicalStatus: 'Running',
    actorId: str(actor?.id || 'SYSTEM'),
    lockOwner,
    startedAt: retryStartedIso,
    startedMs: retryStartedMs,
    phase: 'retrying_failed',
    cancelRequested: false,
    stopRequestedAt: '',
    pauseRequested: false,
    pausedAt: '',
    lastCursor: '',
    batchSize: DEFAULT_SYNC_BATCH_SIZE,
    batchNumber: 1,
    sinceIso: '',
    resumedFromPage: 0,
    processedCount: 0,
    remainingCount: targetIds.length,
    failedCount: 0,
    retryCount: 0,
    fetchedCount: 0,
    savedCount: 0,
    importedCount: 0,
    updatedCount: 0,
    skippedCount: 0,
    duplicateCount: 0,
    totalExpected: targetIds.length,
    currentPage: 0,
    totalPages: 0,
    apiResponseMs: 0,
    dbProcessingMs: 0,
    abortController: runAbortController
  };
  const throwIfRetryCancelled = () => {
    if (activeSyncRunState?.runId === runId && activeSyncRunState.cancelRequested) {
      const cancelErr: any = new Error('SYNC_CANCELLED: تم إيقاف إعادة المحاولة يدوياً بأمان.');
      cancelErr.isSyncCancelled = true;
      throw cancelErr;
    }
  };

  try {
    const baseApi = normalizeRgApiBaseUrl(serverCfg.rgApiBaseUrl);
    const recoveredItems: any[] = [];
    const stillFailedIds: string[] = [];

    for (const idChunk of chunkList(targetIds, 5)) {
      throwIfRetryCancelled();
      const batch = await Promise.all(
        idChunk.map(async (sid) => {
          try {
            const resp = await rgFetchWithRetry(
              buildRentalGateEndpointUrl(baseApi, `reservations/${encodeURIComponent(sid)}`),
              {
                fetchFn,
                headers: { Authorization: `Bearer ${rgToken}`, Accept: 'application/json', lang: 'ar' },
                maxRetries: 2,
                retryBaseDelayMs: 120,
                timeoutMs: 15000,
                signal: runAbortController?.signal,
                endpointLabel: `reservations/${sid}`
              }
            );
            if (resp.status === 401 || resp.status === 403) {
              throw buildRgHttpError(resp.status);
            }
            if (!resp.ok) return { sid, detail: null };
            const rawJson: any = await resp.json().catch(() => null);
            const inner =
              (rawJson?.data?.reservation && typeof rawJson.data.reservation === 'object' ? rawJson.data.reservation : null) ||
              (rawJson?.reservation && typeof rawJson.reservation === 'object' ? rawJson.reservation : null) ||
              (rawJson?.data && typeof rawJson.data === 'object' && !Array.isArray(rawJson.data) ? rawJson.data : null) ||
              (rawJson?.result && typeof rawJson.result === 'object' && !Array.isArray(rawJson.result) ? rawJson.result : null) ||
              rawJson;
            if (!inner || typeof inner !== 'object' || Array.isArray(inner)) {
              return { sid, detail: null };
            }
            return {
              sid,
              detail: {
                ...inner,
                reservationId: inner.reservationId ?? inner.reservation_id ?? inner.id ?? sid,
                clientName: inner.client?.name ?? inner.customer?.name ?? inner.clientName ?? inner.customer_name,
                clientMobile: inner.client?.mobile ?? inner.client?.phone ?? inner.customer?.mobile ?? inner.customer?.phone ?? inner.clientMobile ?? inner.customer_phone,
                companyArName: inner.companyCar?.company?.arabicName ?? inner.companyCar?.company?.name ?? inner.company?.arabicName ?? inner.company?.name ?? inner.companyArName,
                carNameAr: inner.companyCar?.car?.carNameAr ?? inner.car?.carNameAr ?? inner.carNameAr
              }
            };
          } catch (err: any) {
            if (err?.isSyncCancelled || err?.permanent || err?.httpStatus === 401 || err?.httpStatus === 403) {
              throw err;
            }
            return { sid, detail: null };
          }
        })
      );
      for (const entry of batch) {
        if (entry.detail) recoveredItems.push(entry.detail);
        else stillFailedIds.push(entry.sid);
      }
      if (activeSyncRunState?.runId === runId) {
        activeSyncRunState.processedCount += idChunk.length;
        activeSyncRunState.remainingCount = Math.max(0, targetIds.length - activeSyncRunState.processedCount);
      }
    }

    throwIfRetryCancelled();
    const res = await ingestIncrementalSyncBatch(executor, {
      source: 'rental_gate_direct',
      actor,
      isFullSnapshot: false,
      isRetryPass: true,
      pagesFetched: targetIds.length,
      expectedSourceIds: targetIds,
      backfillFailedIds: stillFailedIds,
      totalInSource: num(ckMeta?.totalInSource, targetIds.length),
      reservations: recoveredItems,
      extensions: [],
      runId
    } as any);
    return {
      ...res,
      runId
    };
  } finally {
    activePullInFlight = false;
    if (activeSyncRunState?.runId === runId) {
      activeSyncRunState = null;
    }
    await releaseSyncDistributedLock(executor, lockOwner).catch(() => undefined);
  }
}

export interface IntegrityRgSnapshotResult {
  reservations: Record<string, any>[];
  extensions: Record<string, any>[];
  cancelledIdsCount: number;
  companyChangesCount: number;
  incompleteEndpoints: string[];
  pagesFetched: number;
  reportedTotalElements?: number | null;
  endpointStats?: Record<string, { ok: boolean; complete: boolean; count: number; reportedTotal: number | null; pages: number; error: string }>;
}

export async function fetchRentalGateSnapshotReadOnly(
  executor: DbExecutor,
  opts: { scopes?: string[]; dateFrom?: string; dateTo?: string; maxPages?: number; singleSourceId?: string } = {},
  fetchFn: typeof fetch = fetch
): Promise<IntegrityRgSnapshotResult> {
  const serverCfg = await resolveServerConfig(executor);
  const tokenCheck = validateRgToken(serverCfg.rgToken);
  if (!tokenCheck.valid) {
    throw new Error(
      tokenCheck.reasonCode === 'EMPTY'
        ? 'NO_RG_TOKEN: يرجى إدخال توكن Rental Gate في الإعدادات (أو ضبط متغير RG_TOKEN على الخادم) لتشغيل فحص سلامة البيانات.'
        : tokenCheck.message
    );
  }
  const authHeaders = buildRgAuthHeaders(tokenCheck.token);

  const baseApi = normalizeRgApiBaseUrl(serverCfg.rgApiBaseUrl);
  const fetchJsonWithRetry = async (targetUrl: string): Promise<any> => {
    const resp = await rgFetchWithRetry(targetUrl, {
      fetchFn,
      headers: authHeaders,
      maxRetries: 3,
      retryBaseDelayMs: 150,
      timeoutMs: 20000
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw buildRgHttpError(resp.status, text);
    }
    const json: any = await parseRgJsonResponseSafe(resp, targetUrl);
    if (json && typeof json === 'object' && !Array.isArray(json) && json.success === false && !json.data && !json.content && !json.items) {
      const apiErr = new Error(str(json.message || json.error || 'RG_API_ERROR'));
      (apiErr as any).noRetry = true;
      throw apiErr;
    }
    return json;
  };

  if (opts.singleSourceId) {
    const sid = str(opts.singleSourceId).replace(/^#+/, '').trim();
    const rawJson = await fetchJsonWithRetry(resolveSafeRgEndpointUrl(baseApi, `reservations/${encodeURIComponent(sid)}`));
    const inner =
      (rawJson?.data?.reservation && typeof rawJson.data.reservation === 'object' ? rawJson.data.reservation : null) ||
      (rawJson?.reservation && typeof rawJson.reservation === 'object' ? rawJson.reservation : null) ||
      (rawJson?.data && typeof rawJson.data === 'object' && !Array.isArray(rawJson.data) ? rawJson.data : null) ||
      (rawJson?.result && typeof rawJson.result === 'object' && !Array.isArray(rawJson.result) ? rawJson.result : null) ||
      rawJson;
    if (!inner || typeof inner !== 'object' || Array.isArray(inner)) {
      return {
        reservations: [],
        extensions: [],
        cancelledIdsCount: 0,
        companyChangesCount: 0,
        incompleteEndpoints: [],
        pagesFetched: 1,
        reportedTotalElements: 0
      };
    }
    const item = {
      ...inner,
      reservationId: inner.reservationId ?? inner.reservation_id ?? inner.id ?? sid,
      clientName: inner.client?.name ?? inner.customer?.name ?? inner.clientName ?? inner.customer_name,
      clientMobile: inner.client?.mobile ?? inner.client?.phone ?? inner.customer?.mobile ?? inner.customer?.phone ?? inner.clientMobile ?? inner.customer_phone,
      companyArName: inner.companyCar?.company?.arabicName ?? inner.companyCar?.company?.name ?? inner.company?.arabicName ?? inner.company?.name ?? inner.companyArName,
      companyEnName: inner.companyCar?.company?.englishName ?? inner.company?.englishName ?? inner.companyEnName,
      carNameEn: inner.companyCar?.car?.carNameEn ?? inner.car?.carNameEn ?? inner.carNameEn,
      carNameAr: inner.companyCar?.car?.carNameAr ?? inner.car?.carNameAr ?? inner.carNameAr
    };
    return {
      reservations: [item],
      extensions: [],
      cancelledIdsCount: 0,
      companyChangesCount: 0,
      incompleteEndpoints: [],
      pagesFetched: 1,
      reportedTotalElements: 1
    };
  }

  const pageSize = 100;
  const maxPages = Math.min(200, Math.max(1, num(opts.maxPages, 80)));
  const scopes = new Set(Array.isArray(opts.scopes) && opts.scopes.length ? opts.scopes : ['reservations', 'extensions', 'cancelled', 'company_changes']);
  const incompleteEndpoints: string[] = [];
  let totalPagesFetched = 0;

  let baseOrigin = '';
  try {
    baseOrigin = new URL(baseApi).origin;
  } catch {
    baseOrigin = '';
  }
  const resolveSafeNextUrl = (rawNext: string): string => {
    const clean = str(rawNext);
    if (!clean) return '';
    try {
      const resolved = new URL(clean, `${baseApi}/`);
      if (baseOrigin && resolved.origin !== baseOrigin) return '';
      return resolved.toString();
    } catch {
      return '';
    }
  };

  const fetchPagedRo = async (endpoint: string, optional: boolean) => {
    const rows: any[] = [];
    const seen = new Set<string>();
    const visitedUrls = new Set<string>();
    const visitedCursors = new Set<string>();
    let complete = true;
    let succeeded = false;
    let errorMsg = '';
    let pages = 0;
    let latestReportedTotal: number | null = null;
    let latestReportedTotalPages: number | null = null;
    let oneBasedClamped = false;
    let consecutiveZeroAdded = 0;
    let explicitNextUrl = '';
    let nextCursorUrl = '';
    let nextOffsetUrl = '';
    let nonProbeDupRo = 0;
    const isCompanyChangesEp = /company-changes/i.test(endpoint);

    for (let step = 0; step < maxPages; step++) {
      let url = '';
      let pageParam = oneBasedClamped ? step + 1 : step;
      let usedExplicitNext = false;
      let usedCursor = false;
      let usedOffset = false;

      if (explicitNextUrl) {
        url = explicitNextUrl;
        explicitNextUrl = '';
        usedExplicitNext = true;
      } else if (nextCursorUrl) {
        url = nextCursorUrl;
        nextCursorUrl = '';
        usedCursor = true;
      } else if (nextOffsetUrl) {
        url = nextOffsetUrl;
        nextOffsetUrl = '';
        usedOffset = true;
      } else {
        if (step === 1 && oneBasedClamped) pageParam = 2;
        url = buildRentalGateEndpointUrl(baseApi, endpoint, { page: pageParam, size: pageSize });
      }

      if (visitedUrls.has(url)) break;
      visitedUrls.add(url);

      let json: any;
      try {
        json = await fetchJsonWithRetry(url);
      } catch (err: any) {
        errorMsg = str(err?.message || 'FETCH_ERROR').slice(0, 160);
        if (err?.permanent || err?.httpStatus === 401 || err?.httpStatus === 403) throw err;
        if (!optional && rows.length === 0) throw err;
        complete = false;
        incompleteEndpoints.push(`${endpoint}${errorMsg ? ` (${errorMsg})` : ''}`);
        break;
      }

      succeeded = true;
      pages++;
      totalPagesFetched++;
      const parsed = extractRentalGatePagePayload(json, pageParam, pageSize);
      if (parsed.hasExplicitTotalElements && (parsed.totalElements > 0 || (parsed.totalElements === 0 && parsed.rows.length === 0))) {
        latestReportedTotal = Math.max(latestReportedTotal ?? 0, parsed.totalElements);
      }
      if (parsed.totalPages !== null) {
        latestReportedTotalPages = Math.max(latestReportedTotalPages ?? 0, parsed.totalPages);
      }

      let added = 0;
      let pageDupRo = 0;
      for (const r of parsed.rows) {
        const rccKey =
          isCompanyChangesEp && r?.id !== undefined && r?.id !== null && String(r.id).trim()
            ? `rcc:${String(r.id).trim()}`
            : '';
        const ek = str(r?.extendId || r?.extensionNumber || r?.extension_number);
        const rn = str(crmCore.extractReservationNumber(r)).replace(/^#+/, '').trim();
        const si = str(crmCore.extractSourceReservationId(r)).replace(/^#+/, '').trim();
        const key = rccKey || ek || (si && rn && rn !== si ? `${si}::${rn}` : (si || rn));
        if (key) {
          if (seen.has(key)) {
            pageDupRo++;
            continue;
          }
          seen.add(key);
        }
        rows.push(r);
        added++;
      }

      const isFirstProbeDuplicate = step === 1 && !usedExplicitNext && !usedCursor && !usedOffset && parsed.rows.length > 0 && added === 0;
      if (isFirstProbeDuplicate) {
        oneBasedClamped = true;
        consecutiveZeroAdded = 0;
      } else {
        nonProbeDupRo += pageDupRo;
        if (parsed.rows.length > 0 && added === 0) {
          consecutiveZeroAdded++;
        } else {
          consecutiveZeroAdded = 0;
        }
      }

      if (parsed.nextPageUrl) {
        const safeNext = resolveSafeNextUrl(parsed.nextPageUrl);
        if (safeNext && !visitedUrls.has(safeNext)) explicitNextUrl = safeNext;
      }
      if (!explicitNextUrl && parsed.nextCursor && !visitedCursors.has(parsed.nextCursor)) {
        visitedCursors.add(parsed.nextCursor);
        const cursorUrl = buildRentalGateEndpointUrl(baseApi, endpoint, {
          cursor: parsed.nextCursor,
          size: pageSize
        });
        if (!visitedUrls.has(cursorUrl)) nextCursorUrl = cursorUrl;
      }
      if (!explicitNextUrl && !nextCursorUrl && parsed.nextPageNum !== null && (parsed.currentPageNum === null || parsed.nextPageNum > parsed.currentPageNum)) {
        const npUrl = buildRentalGateEndpointUrl(baseApi, endpoint, {
          page: parsed.nextPageNum,
          size: pageSize
        });
        if (!visitedUrls.has(npUrl)) explicitNextUrl = npUrl;
      }
      if (!explicitNextUrl && !nextCursorUrl && parsed.offset !== null && parsed.rows.length > 0) {
        const nextOffset = parsed.offset + parsed.rows.length;
        const totalTarget = latestReportedTotal ?? parsed.totalElements;
        if ((parsed.hasExplicitTotalElements && nextOffset < totalTarget) || (!parsed.isLast && parsed.rows.length >= parsed.effectivePageSize)) {
          const offUrl = buildRentalGateEndpointUrl(baseApi, endpoint, {
            offset: nextOffset,
            limit: parsed.effectivePageSize
          });
          if (!visitedUrls.has(offUrl)) nextOffsetUrl = offUrl;
        }
      }

      const effectiveTotalElements = latestReportedTotal ?? (parsed.hasExplicitTotalElements ? parsed.totalElements : 0);
      const hasMoreByTotal = effectiveTotalElements > 0 && rows.length < effectiveTotalElements && parsed.rows.length > 0;
      const hasMoreByTotalPages = Boolean(
        oneBasedClamped &&
        latestReportedTotalPages !== null &&
        pageParam < latestReportedTotalPages &&
        parsed.rows.length > 0
      );
      const hasNextNav = Boolean(explicitNextUrl || nextCursorUrl || nextOffsetUrl);
      const stopOnZeroAdded = parsed.rows.length > 0 && added === 0 && !isFirstProbeDuplicate && !hasNextNav && (!hasMoreByTotal || consecutiveZeroAdded >= 2);
      if ((parsed.isLast && !hasMoreByTotal && !hasMoreByTotalPages && !hasNextNav) || stopOnZeroAdded || parsed.rows.length === 0) {
        if (hasMoreByTotal && stopOnZeroAdded) {
          complete = false;
          errorMsg = `STOPPED_ON_DUPLICATE_PAGES (${rows.length}/${effectiveTotalElements})`;
          incompleteEndpoints.push(`${endpoint} (${errorMsg})`);
        }
        break;
      }
      if (step + 1 >= maxPages) {
        if (hasMoreByTotal || hasMoreByTotalPages || (latestReportedTotalPages !== null && pages < latestReportedTotalPages) || !parsed.isLast) {
          complete = false;
          errorMsg = `MAX_PAGES_REACHED (${pages}/${latestReportedTotalPages ?? maxPages})`;
          incompleteEndpoints.push(`${endpoint} (${errorMsg})`);
        }
      }
    }

    if (
      complete &&
      latestReportedTotal !== null &&
      latestReportedTotal > 0 &&
      rows.length + nonProbeDupRo < latestReportedTotal
    ) {
      complete = false;
      errorMsg = errorMsg || `INCOMPLETE_COUNT (${rows.length}/${latestReportedTotal})`;
      incompleteEndpoints.push(`${endpoint} (${errorMsg})`);
    }

    return {
      rows,
      pages,
      ok: succeeded && complete,
      complete,
      reportedTotal: latestReportedTotal,
      error: errorMsg
    };
  };

  const [resPaged, extPaged, canPaged, rccPaged] = await Promise.all([
    scopes.has('reservations') ? fetchPagedRo('reservations/filter', false) : Promise.resolve({ rows: [] as any[], pages: 0, ok: true, complete: true, reportedTotal: null, error: '' }),
    scopes.has('extensions') ? fetchPagedRo('reservation-extends/filter', true) : Promise.resolve({ rows: [] as any[], pages: 0, ok: true, complete: true, reportedTotal: null, error: '' }),
    scopes.has('cancelled') ? fetchPagedRo('admin/cancelled-reservations', true) : Promise.resolve({ rows: [] as any[], pages: 0, ok: true, complete: true, reportedTotal: null, error: '' }),
    scopes.has('company_changes') ? fetchPagedRo('reservation-company-changes/admin/filter', true) : Promise.resolve({ rows: [] as any[], pages: 0, ok: true, complete: true, reportedTotal: null, error: '' })
  ]);

  const extractSid = (row: any) => str(row?.reservationId ?? row?.reservation_id ?? row?.sourceReservationId ?? row?.source_reservation_id ?? row?.reservation?.id ?? row?.id).replace(/^#+/, '').trim();
  const canMap = new Map<string, any>();
  for (const c of canPaged.rows) {
    const sid = extractSid(c);
    if (sid && !canMap.has(sid)) canMap.set(sid, c);
  }
  const rccMap = new Map<string, any>();
  for (const rc of rccPaged.rows) {
    const sid = extractSid(rc);
    if (sid && !rccMap.has(sid)) rccMap.set(sid, rc);
  }
  const extCountBySid = new Map<string, number>();
  const dedupedExt = crmCore.dedupeExtensionsByNumber(extPaged.rows);
  if (scopes.has('extensions')) {
    for (const ex of dedupedExt) {
      const esid = str(ex?.reservationId ?? ex?.reservation_id ?? ex?.sourceReservationId ?? ex?.source_reservation_id ?? ex?.reservation?.id).replace(/^#+/, '').trim();
      const ern = str(ex?.reservationNumber ?? ex?.reservation_number).replace(/^#+/, '').trim();
      if (esid) extCountBySid.set(esid, (extCountBySid.get(esid) || 0) + 1);
      if (ern && ern !== esid) extCountBySid.set(ern, (extCountBySid.get(ern) || 0) + 1);
    }
  }

  const enriched = resPaged.rows.map((rawItem: any) => {
    const sid = str(crmCore.extractSourceReservationId(rawItem) || crmCore.extractReservationNumber(rawItem));
    const cleanSid = sid.replace(/^#+/, '').trim();
    const canRec = (sid ? canMap.get(sid) : null) || (cleanSid ? canMap.get(cleanSid) : null);
    const rccRec = (sid ? rccMap.get(sid) : null) || (cleanSid ? rccMap.get(cleanSid) : null);
    const copy: Record<string, any> = { ...rawItem };
    if (canRec) copy.isSourceCancelled = true;
    if (rccRec) {
      copy.rccStatus = str(rccRec.status);
      copy.rccReason = str(rccRec.reason);
      if (rccRec.targetCompanyName) copy.newCompanyName = str(rccRec.targetCompanyName);
      if (!canRec) copy.isSourceRejected = true;
    }
    if (scopes.has('extensions') && extPaged.complete && copy.extensionsCount === undefined && copy.extensions_count === undefined) {
      const rnClean = str(crmCore.extractReservationNumber(rawItem)).replace(/^#+/, '').trim();
      const cnt = extCountBySid.get(cleanSid) ?? extCountBySid.get(rnClean);
      if (cnt !== undefined) copy.extensionsCount = cnt;
    }
    return copy;
  });

  const dedupedRes = crmCore.dedupeReservationsByNumber(enriched);
  const filteredRes = (opts.dateFrom || opts.dateTo)
    ? crmCore.filterSourceReservationsByPullRange(dedupedRes, {
        hasCustomRange: true,
        dateFrom: str(opts.dateFrom),
        dateTo: str(opts.dateTo)
      })
    : dedupedRes;

  return {
    reservations: filteredRes,
    extensions: dedupedExt,
    cancelledIdsCount: canMap.size,
    companyChangesCount: rccMap.size,
    incompleteEndpoints,
    pagesFetched: totalPagesFetched,
    reportedTotalElements: resPaged.reportedTotal,
    endpointStats: {
      reservations: { ok: resPaged.ok, complete: resPaged.complete, count: resPaged.rows.length, reportedTotal: resPaged.reportedTotal, pages: resPaged.pages, error: resPaged.error },
      extensions: { ok: extPaged.ok, complete: extPaged.complete, count: dedupedExt.length, reportedTotal: extPaged.reportedTotal, pages: extPaged.pages, error: extPaged.error },
      cancelled: { ok: canPaged.ok, complete: canPaged.complete, count: canMap.size, reportedTotal: canPaged.reportedTotal, pages: canPaged.pages, error: canPaged.error },
      company_changes: { ok: rccPaged.ok, complete: rccPaged.complete, count: rccMap.size, reportedTotal: rccPaged.reportedTotal, pages: rccPaged.pages, error: rccPaged.error }
    }
  };
}

export interface ReconcileExecutionResult {
  checkedAt: string;
  repairedCount: number;
  summary: ReconciliationSummaryResult;
  repairedIds: string[];
  incompleteEndpoints: string[];
  message: string;
}

/**
 * Periodic & on-demand Reconciliation Engine:
 * Compares lightweight API snapshot against PostgreSQL reservations without wiping data or triggering full re-imports,
 * then selectively repairs only unsynced, status-drifted, or modified older bookings.
 */
export async function reconcileSyncWithSource(
  executor: DbExecutor,
  actor: SyncActor,
  payload: Record<string, any> = {},
  fetchFn: typeof fetch = fetch
): Promise<ReconcileExecutionResult> {
  const safeExec = ensureDbExecutor(executor);
  const snapshot = await fetchRentalGateSnapshotReadOnly(
    safeExec,
    {
      scopes: ['reservations', 'cancelled', 'company_changes'],
      dateFrom: str(payload?.dateFrom),
      dateTo: str(payload?.dateTo),
      maxPages: num(payload?.maxPages, 80)
    },
    fetchFn
  );

  const pgRows: Array<{
    id: string;
    reservation_number: string;
    source_reservation_id: string;
    original_status_code: string;
    last_sync_at: any;
    updated_at: any;
  }> = [];
  let pgLastId = '';
  for (let pgPage = 0; pgPage < 200; pgPage++) {
    const pageSql = pgPage === 0
      ? `SELECT id, reservation_number, source_reservation_id, original_status_code, last_sync_at, updated_at
         FROM reservations
         WHERE deleted_at IS NULL
         ORDER BY id ASC
         LIMIT 5000`
      : `SELECT id, reservation_number, source_reservation_id, original_status_code, last_sync_at, updated_at
         FROM reservations
         WHERE deleted_at IS NULL AND id > $1
         ORDER BY id ASC
         LIMIT 5000`;
    const pgRes = await safeExec.query<{
      id: string;
      reservation_number: string;
      source_reservation_id: string;
      original_status_code: string;
      last_sync_at: any;
      updated_at: any;
    }>(pageSql, pgPage === 0 ? [] : [pgLastId]).catch(() => ({ rows: [] as any[] }));
    const batch = Array.isArray(pgRes?.rows) ? pgRes.rows : [];
    if (batch.length === 0) break;
    pgRows.push(...batch);
    if (batch.length < 5000) break;
    pgLastId = str(batch[batch.length - 1]?.id);
    if (!pgLastId) break;
  }

  const toMs = (v: unknown): number | null => {
    if (!v) return null;
    const ms = v instanceof Date ? v.getTime() : Date.parse(String(v));
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  };

  const apiByKey = new Map<string, any>();
  const apiComparable = snapshot.reservations.map((raw: any) => {
    const srcId = str(crmCore.extractSourceReservationId(raw) || extractSyncReservationNumber(raw));
    const key = srcId.replace(/^#+/, '').trim();
    const resNum = str(extractSyncReservationNumber(raw));
    const statusCode = str(crmCore.extractReservationStatusCode(raw, false));
    if (key) apiByKey.set(key, raw);
    if (resNum) apiByKey.set(resNum.replace(/^#+/, '').trim(), raw);
    return {
      key,
      reservationNumber: resNum,
      statusCode,
      updatedAtMs: extractSourceUpdatedTimestampMs(raw)
    };
  });

  const pgComparable = pgRows.map((row: any) => {
    const sid = str(row.source_reservation_id || row.reservation_number).replace(/^#+/, '').trim();
    return {
      key: sid,
      reservationNumber: str(row.reservation_number),
      statusCode: str(row.original_status_code),
      lastSyncAtMs: toMs(row.last_sync_at),
      updatedAtMs: toMs(row.updated_at)
    };
  });

  const summary = computeReconciliationDiff(apiComparable, pgComparable);
  const repairKeys = Array.from(new Set([
    ...summary.unsyncedIds,
    ...summary.statusDrift.map((d) => d.identifier),
    ...summary.oldModifiedIds
  ].filter(Boolean)));

  let repairedCount = 0;
  const repairedIds: string[] = [];
  const shouldRepair = payload?.repair !== false;
  if (shouldRepair && repairKeys.length > 0) {
    const repairRows: any[] = [];
    for (const k of repairKeys) {
      const match = apiByKey.get(k);
      if (match) repairRows.push(match);
    }
    if (repairRows.length > 0) {
      for (const batch of chunkList(repairRows, DEFAULT_SYNC_BATCH_SIZE)) {
        const res = await ingestIncrementalSyncBatch(safeExec, {
          source: 'rental_gate_direct',
          actor,
          isFullSnapshot: false,
          isIncrementalChunk: false,
          isRetryPass: true,
          syncMode: 'reconcile',
          reservations: batch,
          extensions: [],
          totalInSource: batch.length,
          pagesFetched: snapshot.pagesFetched
        });
        repairedCount += num(res.savedOrUpdatedCount, 0);
      }
      repairedIds.push(...repairKeys.slice(0, 100));
    }
  }

  const checkedAt = new Date().toISOString();
  const ckMetaPatch = {
    lastReconciliationAt: checkedAt,
    lastReconciliation: {
      checkedAt,
      repairedCount,
      ...summary
    }
  };
  await safeExec.query(
    `UPDATE sync_checkpoints
     SET meta = COALESCE(meta, '{}'::jsonb) || $1::jsonb,
         updated_at = NOW()
     WHERE source = 'rental_gate_direct'`,
    [JSON.stringify(ckMetaPatch)]
  ).catch(() => undefined);

  return {
    checkedAt,
    repairedCount,
    summary,
    repairedIds,
    incompleteEndpoints: snapshot.incompleteEndpoints || [],
    message: repairKeys.length === 0
      ? `تمت المطابقة بنجاح: جميع السجلات متطابقة (${summary.apiCount} API / ${summary.pgCount} PostgreSQL).`
      : `تمت المطابقة وإصلاح ${repairedCount} سجل من أصل ${repairKeys.length} اختلاف مكتشف دون إعادة استيراد كاملة.`
  };
}



