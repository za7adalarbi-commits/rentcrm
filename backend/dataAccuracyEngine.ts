export interface NormalizedReservationPayload {
  external_id: string;
  reservation_number: string;
  customer_name: string;
  customer_phone: string;
  company_name: string;
  branch_name: string;
  car_name: string;
  start_date: string | null;
  start_time: string | null;
  end_date: string | null;
  end_time: string | null;
  original_status_code: string;
  original_status_ar: string;
  mapped_internal_status: string;
  total_amount: number | null;
  raw_data: Record<string, any>;
}

export interface ValidationIssue {
  field: string;
  code: string;
  severity: 'error' | 'warning';
  message: string;
}

export interface ReservationValidationResult {
  valid: boolean;
  normalized: NormalizedReservationPayload;
  issues: ValidationIssue[];
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
}

export interface SafeMergeResult {
  valid: boolean;
  hasDiscrepancy: boolean;
  changedFields: string[];
  protectedFields: string[];
  discrepancies: Array<{
    field: string;
    existingValue: any;
    incomingValue: any;
    resolution: 'updated' | 'preserved_existing' | 'unchanged';
    reason: string;
  }>;
  mergePatch: Record<string, any>;
  issues: ValidationIssue[];
}

const ARABIC_STATUS_MAP: Record<string, string> = {
  CREATED: 'تم الإنشاء',
  NEW: 'تم الإنشاء',
  PENDING: 'بانتظار التأكيد',
  CONFIRMED: 'مؤكد',
  ACCEPTED: 'مقبول',
  ACTIVE: 'نشط',
  PICKED_UP: 'تم الاستلام',
  IN_PROGRESS: 'قيد التنفيذ',
  EXTENDED: 'ممدد',
  COMPLETED: 'مكتمل',
  RETURNED: 'تم الإرجاع',
  CLOSED: 'مغلق',
  CANCELLED: 'ملغي',
  CANCELED: 'ملغي',
  REJECTED: 'مرفوض',
  NO_SHOW: 'لم يحضر'
};

const INTERNAL_STATUS_MAP: Record<string, string> = {
  CREATED: 'تم الإنشاء',
  NEW: 'تم الإنشاء',
  PENDING: 'جديد',
  CONFIRMED: 'مؤكد',
  ACCEPTED: 'مؤكد',
  ACTIVE: 'نشط',
  PICKED_UP: 'نشط',
  IN_PROGRESS: 'نشط',
  EXTENDED: 'ممدد',
  COMPLETED: 'منتهي',
  RETURNED: 'منتهي',
  CLOSED: 'منتهي',
  CANCELLED: 'ملغي',
  CANCELED: 'ملغي',
  REJECTED: 'ملغي',
  NO_SHOW: 'ملغي'
};

function cleanStr(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
}

export function normalizeDateYmd(raw: unknown): string | null {
  const s = cleanStr(raw);
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const candidate = s.slice(0, 10);
    const [y, m, d] = candidate.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) {
      return candidate;
    }
    return null;
  }
  const dmy = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/.exec(s);
  if (dmy) {
    const d = Number(dmy[1]);
    const m = Number(dmy[2]);
    const y = Number(dmy[3]);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    return null;
  }
  const parsed = Date.parse(s);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString().slice(0, 10);
}

export function normalizeTimeHm(raw: unknown): string | null {
  const s = cleanStr(raw);
  if (!s) return null;
  const isoTime = /T(\d{1,2}):(\d{2})/.exec(s);
  const direct = /^(\d{1,2}):(\d{2})/.exec(s);
  const m = isoTime || direct;
  if (!m) return null;
  let hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || mm < 0 || mm > 59) return null;
  if (/pm|م/i.test(s) && hh < 12) hh += 12;
  if (/am|ص/i.test(s) && hh === 12) hh = 0;
  if (hh < 0 || hh > 23) return null;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function parseNullableAmount(raw: unknown): { value: number | null; invalid: boolean } {
  if (raw === null || raw === undefined || cleanStr(raw) === '') {
    return { value: null, invalid: false };
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return { value: null, invalid: true };
    return { value: Number(raw.toFixed(2)), invalid: false };
  }
  const cleaned = cleanStr(raw).replace(/,/g, '').replace(/[^\d.\-]/g, '');
  if (!cleaned) return { value: null, invalid: true };
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0) return { value: null, invalid: true };
  return { value: Number(n.toFixed(2)), invalid: false };
}

export function mapOriginalStatusToOperational(rawCode: unknown, rawAr?: unknown): {
  originalCode: string;
  originalAr: string;
  internalStatus: string;
} {
  const code = cleanStr(rawCode).toUpperCase().replace(/\s+/g, '_');
  const explicitAr = cleanStr(rawAr);
  const originalAr = explicitAr || ARABIC_STATUS_MAP[code] || cleanStr(rawCode);
  const internalStatus = INTERNAL_STATUS_MAP[code] || (code ? 'نشط' : '');
  return {
    originalCode: code || cleanStr(rawCode),
    originalAr,
    internalStatus
  };
}

export function validateReservationRecord(
  sourceRow: Record<string, any>,
  fallbackExternalId = ''
): ReservationValidationResult {
  const issues: ValidationIssue[] = [];
  const src = (sourceRow && typeof sourceRow === 'object') ? sourceRow : {};

  const externalId = cleanStr(
    src.external_id ?? src.externalId ?? src.source_reservation_id ?? src.id ?? fallbackExternalId
  );
  if (!externalId) {
    issues.push({
      field: 'external_id',
      code: 'MISSING_EXTERNAL_ID',
      severity: 'error',
      message: 'معرّف الحجز الخارجي (external_id) مفقود.'
    });
  }

  const reservationNumber = cleanStr(
    src.reservation_number ?? src.reservationNumber ?? src.reference_number ?? src.bookingNumber ?? src.code ?? externalId
  );
  if (!reservationNumber) {
    issues.push({
      field: 'reservation_number',
      code: 'MISSING_RESERVATION_NUMBER',
      severity: 'error',
      message: 'رقم الحجز (reservation_number) مفقود.'
    });
  }

  const customerName = cleanStr(src.customer_name ?? src.customerName ?? src.user?.name ?? src.customer?.name);
  if (!customerName) {
    issues.push({
      field: 'customer_name',
      code: 'MISSING_CUSTOMER_NAME',
      severity: 'warning',
      message: 'اسم العميل مفقود في سجل المصدر.'
    });
  }

  const customerPhone = cleanStr(src.customer_phone ?? src.customerPhone ?? src.user?.phone ?? src.customer?.phone);
  if (!customerPhone) {
    issues.push({
      field: 'customer_phone',
      code: 'MISSING_CUSTOMER_PHONE',
      severity: 'warning',
      message: 'رقم جوال العميل مفقود في سجل المصدر.'
    });
  }

  const companyName = cleanStr(src.company_name ?? src.companyName ?? src.company?.name);
  const branchName = cleanStr(src.branch_name ?? src.branchName ?? src.branch?.name);
  const carName = cleanStr(src.car_name ?? src.carName ?? src.vehicle?.name ?? src.car?.name);

  const rawStartDate = src.start_date ?? src.startDate ?? src.pickupDate ?? src.from_date;
  const rawEndDate = src.end_date ?? src.endDate ?? src.returnDate ?? src.to_date;
  const startDate = normalizeDateYmd(rawStartDate);
  const endDate = normalizeDateYmd(rawEndDate);

  if (cleanStr(rawStartDate) && !startDate) {
    issues.push({
      field: 'start_date',
      code: 'INVALID_START_DATE',
      severity: 'warning',
      message: `صيغة تاريخ الاستلام غير صالحة: ${cleanStr(rawStartDate)}`
    });
  }
  if (cleanStr(rawEndDate) && !endDate) {
    issues.push({
      field: 'end_date',
      code: 'INVALID_END_DATE',
      severity: 'warning',
      message: `صيغة تاريخ الإرجاع غير صالحة: ${cleanStr(rawEndDate)}`
    });
  }
  if (startDate && endDate && endDate < startDate) {
    issues.push({
      field: 'end_date',
      code: 'END_BEFORE_START',
      severity: 'error',
      message: `تاريخ الإرجاع (${endDate}) أسبق من تاريخ الاستلام (${startDate}).`
    });
  }

  const startTime = normalizeTimeHm(src.start_time ?? src.startTime ?? src.pickupTime ?? rawStartDate);
  const endTime = normalizeTimeHm(src.end_time ?? src.endTime ?? src.returnTime ?? rawEndDate);

  const rawAmount = src.total_amount ?? src.totalAmount ?? src.totalPrice ?? src.price ?? src.amount;
  const amtParsed = parseNullableAmount(rawAmount);
  if (amtParsed.invalid) {
    issues.push({
      field: 'total_amount',
      code: 'INVALID_AMOUNT',
      severity: 'warning',
      message: `قيمة المبلغ الإجمالي غير صالحة: ${cleanStr(rawAmount)}`
    });
  }

  const statusInfo = mapOriginalStatusToOperational(
    src.original_status_code ?? src.statusCode ?? src.status,
    src.original_status_ar ?? src.statusAr ?? src.status_ar
  );
  if (!statusInfo.originalCode) {
    issues.push({
      field: 'original_status_code',
      code: 'MISSING_STATUS',
      severity: 'warning',
      message: 'حالة الحجز الأصلية غير موجودة في استجابة المصدر.'
    });
  }

  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');

  return {
    valid: errors.length === 0,
    normalized: {
      external_id: externalId,
      reservation_number: reservationNumber,
      customer_name: customerName,
      customer_phone: customerPhone,
      company_name: companyName,
      branch_name: branchName,
      car_name: carName,
      start_date: startDate,
      start_time: startTime,
      end_date: endDate,
      end_time: endTime,
      original_status_code: statusInfo.originalCode,
      original_status_ar: statusInfo.originalAr,
      mapped_internal_status: statusInfo.internalStatus,
      total_amount: amtParsed.value,
      raw_data: src
    },
    issues,
    errors,
    warnings
  };
}

const SAFE_MERGE_FIELDS: Array<keyof NormalizedReservationPayload> = [
  'reservation_number',
  'customer_name',
  'customer_phone',
  'company_name',
  'branch_name',
  'car_name',
  'start_date',
  'start_time',
  'end_date',
  'end_time',
  'original_status_code',
  'original_status_ar',
  'total_amount'
];

export function mergeSafeSourceUpdate(
  existing: Record<string, any> | null,
  sourceRow: Record<string, any>,
  opts: { fallbackExternalId?: string; allowExplicitClearFields?: string[] } = {}
): SafeMergeResult {
  const validation = validateReservationRecord(sourceRow, opts.fallbackExternalId || '');
  const incoming = validation.normalized;
  const allowClear = new Set(opts.allowExplicitClearFields || []);
  const changedFields: string[] = [];
  const protectedFields: string[] = [];
  const discrepancies: SafeMergeResult['discrepancies'] = [];
  const mergePatch: Record<string, any> = {
    external_id: incoming.external_id,
    raw_data: incoming.raw_data
  };

  for (const field of SAFE_MERGE_FIELDS) {
    const prevRaw = existing ? existing[field] : undefined;
    const nextRaw = incoming[field];
    const prevEmpty = prevRaw === null || prevRaw === undefined || cleanStr(prevRaw) === '';
    const nextEmpty = nextRaw === null || nextRaw === undefined || cleanStr(nextRaw) === '';

    if (field === 'total_amount') {
      const prevNum = prevEmpty ? null : Number(prevRaw);
      const nextNum = nextEmpty ? null : Number(nextRaw);
      if (nextNum === null && prevNum !== null && prevNum > 0 && !allowClear.has(field)) {
        protectedFields.push(field);
        mergePatch[field] = prevNum;
        discrepancies.push({
          field,
          existingValue: prevNum,
          incomingValue: null,
          resolution: 'preserved_existing',
          reason: 'منع مسح مبلغ مالي صالح بقيمة فارغة أو null من المصدر.'
        });
      } else if (nextNum !== null && nextNum !== prevNum) {
        changedFields.push(field);
        mergePatch[field] = nextNum;
        discrepancies.push({
          field,
          existingValue: prevNum,
          incomingValue: nextNum,
          resolution: 'updated',
          reason: prevNum === null ? 'إضافة قيمة جديدة.' : 'تحديث المبلغ من المصدر.'
        });
      } else {
        mergePatch[field] = prevNum ?? nextNum;
      }
      continue;
    }

    const prevNorm = prevEmpty ? '' : cleanStr(prevRaw).slice(0, field.endsWith('_date') ? 10 : 500);
    const nextNorm = nextEmpty ? '' : cleanStr(nextRaw);
    const sameValue = field === 'original_status_code'
      ? prevNorm.toUpperCase() === nextNorm.toUpperCase()
      : prevNorm === nextNorm;

    if (!nextNorm && prevNorm && !allowClear.has(field)) {
      protectedFields.push(field);
      mergePatch[field] = prevNorm;
      discrepancies.push({
        field,
        existingValue: prevNorm,
        incomingValue: nextRaw ?? '',
        resolution: 'preserved_existing',
        reason: 'منع استبدال قيمة موجودة وصالحة بقيمة فارغة من المصدر.'
      });
    } else if (nextNorm && !sameValue) {
      changedFields.push(field);
      mergePatch[field] = nextNorm;
      discrepancies.push({
        field,
        existingValue: prevNorm || null,
        incomingValue: nextNorm,
        resolution: 'updated',
        reason: !prevNorm ? 'ملء حقل كان فارغاً.' : 'اختلاف بين القيمة المحلية والمصدر.'
      });
    } else {
      mergePatch[field] = prevNorm || null;
    }
  }

  return {
    valid: validation.valid,
    hasDiscrepancy: changedFields.length > 0 || protectedFields.length > 0 || validation.errors.length > 0,
    changedFields,
    protectedFields,
    discrepancies,
    mergePatch,
    issues: validation.issues
  };
}
