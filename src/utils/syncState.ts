export type SyncLang = 'ar' | 'en';

export type SyncLifecycleState =
  | 'IDLE'
  | 'CONNECTING'
  | 'FETCHING'
  | 'PROCESSING'
  | 'SAVING'
  | 'VERIFYING'
  | 'PAUSED'
  | 'COMPLETED'
  | 'FAILED'
  | 'STOPPING'
  | 'STOPPED';

export type SyncStageKey =
  | 'connecting'
  | 'verifying_connection'
  | 'fetching_bookings'
  | 'processing_pages'
  | 'updating_db'
  | 'verifying_integrity'
  | 'finishing';

export type SyncStageStatus = 'pending' | 'active' | 'done' | 'error';

export interface SyncStageDefinition {
  key: SyncStageKey;
  order: number;
  labelAr: string;
  labelEn: string;
}

export const SYNC_STAGES: ReadonlyArray<SyncStageDefinition> = [
  { key: 'connecting', order: 0, labelAr: 'الاتصال بالخادم', labelEn: 'Connecting to Server' },
  { key: 'verifying_connection', order: 1, labelAr: 'التحقق من اتصال Rental Gate API', labelEn: 'Verifying Rental Gate API' },
  { key: 'fetching_bookings', order: 2, labelAr: 'سحب الحجوزات', labelEn: 'Fetching Bookings' },
  { key: 'processing_pages', order: 3, labelAr: 'معالجة الصفحات والسجلات', labelEn: 'Processing Pages & Records' },
  { key: 'updating_db', order: 4, labelAr: 'تحديث قاعدة البيانات', labelEn: 'Updating Database' },
  { key: 'verifying_integrity', order: 5, labelAr: 'التحقق من سلامة البيانات', labelEn: 'Verifying Data Integrity' },
  { key: 'finishing', order: 6, labelAr: 'إنهاء المزامنة', labelEn: 'Finishing Sync' }
];

export interface SyncStageItem extends SyncStageDefinition {
  status: SyncStageStatus;
}

export interface SyncRuntimeSnapshot {
  runId: string;
  requestId: string;
  action: string;
  lifecycleState: SyncLifecycleState;
  backendPhase: string;
  stageOrder: number;
  isSyncing: boolean;
  isCollapsed: boolean;
  startedAtMs: number;
  finishedAtMs: number | null;
  fetchedCount: number;
  processedCount: number;
  savedCount: number;
  importedCount: number;
  updatedCount: number;
  extensionsCount: number;
  skippedCount: number;
  duplicateCount: number;
  failedCount: number;
  missingCount: number;
  totalExpected: number;
  currentPage: number;
  totalPages: number;
  errorMessage: string;
  summaryTextAr: string;
  summaryTextEn: string;
}

export function createInitialSyncSnapshot(): SyncRuntimeSnapshot {
  return {
    runId: '',
    requestId: '',
    action: 'pullReservations',
    lifecycleState: 'IDLE',
    backendPhase: 'idle',
    stageOrder: -1,
    isSyncing: false,
    isCollapsed: false,
    startedAtMs: 0,
    finishedAtMs: null,
    fetchedCount: 0,
    processedCount: 0,
    savedCount: 0,
    importedCount: 0,
    updatedCount: 0,
    extensionsCount: 0,
    skippedCount: 0,
    duplicateCount: 0,
    failedCount: 0,
    missingCount: 0,
    totalExpected: 0,
    currentPage: 0,
    totalPages: 0,
    errorMessage: '',
    summaryTextAr: '',
    summaryTextEn: ''
  };
}

export function isSyncActiveLifecycle(state: SyncLifecycleState): boolean {
  return (
    state === 'CONNECTING' ||
    state === 'FETCHING' ||
    state === 'PROCESSING' ||
    state === 'SAVING' ||
    state === 'VERIFYING' ||
    state === 'STOPPING'
  );
}

export function mapBackendPhaseToSyncState(
  phaseRaw: unknown,
  isSyncing = false,
  lastStatusRaw = ''
): { lifecycleState: SyncLifecycleState; stageOrder: number } {
  const phase = String(phaseRaw || '').trim().toLowerCase();
  const lastStatus = String(lastStatusRaw || '').trim().toLowerCase();

  if (phase === 'stopping' || phase === 'cancel_requested') {
    return { lifecycleState: 'STOPPING', stageOrder: 3 };
  }
  if (phase === 'paused' || phase === 'pausing' || phase === 'pause_requested') {
    return { lifecycleState: 'PAUSED', stageOrder: 2 };
  }
  if (phase === 'cancelled' || phase === 'stopped') {
    return { lifecycleState: 'STOPPED', stageOrder: -1 };
  }
  if (phase === 'failed' || phase === 'error' || phase === 'auth_error') {
    return { lifecycleState: 'FAILED', stageOrder: -1 };
  }
  if (phase === 'completed' || phase === 'success' || phase === 'partial') {
    return { lifecycleState: 'COMPLETED', stageOrder: 6 };
  }

  switch (phase) {
    case 'initializing':
    case 'starting':
    case 'connecting':
      return { lifecycleState: 'CONNECTING', stageOrder: 0 };
    case 'verifying_connection':
    case 'auth_verified':
      return { lifecycleState: 'CONNECTING', stageOrder: 1 };
    case 'fetching_api':
    case 'fetching_bookings':
      return { lifecycleState: 'FETCHING', stageOrder: 2 };
    case 'processing_pages':
    case 'backfilling':
    case 'retrying_failed':
      return { lifecycleState: 'PROCESSING', stageOrder: 3 };
    case 'processing_db':
    case 'updating_db':
    case 'mirroring':
      return { lifecycleState: 'SAVING', stageOrder: 4 };
    case 'verifying_integrity':
    case 'reconciling':
      return { lifecycleState: 'VERIFYING', stageOrder: 5 };
    case 'finishing':
      return { lifecycleState: 'VERIFYING', stageOrder: 6 };
    default:
      if (isSyncing) {
        return { lifecycleState: 'FETCHING', stageOrder: 2 };
      }
      if (lastStatus === 'paused') {
        return { lifecycleState: 'PAUSED', stageOrder: 2 };
      }
      if (lastStatus === 'error' || lastStatus === 'auth_error') {
        return { lifecycleState: 'FAILED', stageOrder: -1 };
      }
      if (lastStatus === 'cancelled') {
        return { lifecycleState: 'STOPPED', stageOrder: -1 };
      }
      return { lifecycleState: 'IDLE', stageOrder: -1 };
  }
}

export function computeSyncStagesProgress(
  snapshot: Pick<
    SyncRuntimeSnapshot,
    | 'lifecycleState'
    | 'stageOrder'
    | 'fetchedCount'
    | 'processedCount'
    | 'totalExpected'
    | 'currentPage'
    | 'totalPages'
  >
): { percent: number; isIndeterminate: boolean; currentStageIndex: number; stages: SyncStageItem[] } {
  const lifecycle = snapshot.lifecycleState;
  const rawOrder = Math.max(-1, Math.min(6, Number(snapshot.stageOrder ?? -1)));

  if (lifecycle === 'COMPLETED') {
    return {
      percent: 100,
      isIndeterminate: false,
      currentStageIndex: 6,
      stages: SYNC_STAGES.map((s) => ({ ...s, status: 'done' as const }))
    };
  }

  if (lifecycle === 'FAILED' || lifecycle === 'STOPPED') {
    const errIdx = rawOrder >= 0 ? rawOrder : 2;
    const total = Number(snapshot.totalExpected || 0);
    const cur = Math.max(Number(snapshot.fetchedCount || 0), Number(snapshot.processedCount || 0));
    const knownPct = total > 0
      ? Math.max(1, Math.min(99, Math.round((cur / total) * 100)))
      : (Number(snapshot.totalPages || 0) > 0 && Number(snapshot.currentPage || 0) > 0)
        ? Math.max(1, Math.min(99, Math.round((Number(snapshot.currentPage) / Number(snapshot.totalPages)) * 100)))
        : Math.max(1, Math.min(92, Math.round(((errIdx + 0.5) / SYNC_STAGES.length) * 100)));
    return {
      percent: knownPct,
      isIndeterminate: total <= 0 && Number(snapshot.totalPages || 0) <= 0,
      currentStageIndex: errIdx,
      stages: SYNC_STAGES.map((s) => ({
        ...s,
        status: s.order < errIdx ? 'done' : s.order === errIdx ? 'error' : 'pending'
      }))
    };
  }

  if (lifecycle === 'IDLE' || (rawOrder < 0 && lifecycle !== 'PAUSED')) {
    return {
      percent: 0,
      isIndeterminate: false,
      currentStageIndex: -1,
      stages: SYNC_STAGES.map((s) => ({ ...s, status: 'pending' as const }))
    };
  }

  const effectiveOrder = rawOrder >= 0 ? rawOrder : 2;
  // The finishing phase is backend finalization, not record transfer. Keep the
  // bar animated and below 100% until the server confirms COMPLETED.
  if (effectiveOrder === 6 && lifecycle === 'VERIFYING') {
    return {
      percent: 99,
      isIndeterminate: true,
      currentStageIndex: 6,
      stages: SYNC_STAGES.map((s) => ({
        ...s,
        status: s.order < 6 ? 'done' as const : s.order === 6 ? 'active' as const : 'pending' as const
      }))
    };
  }
  const total = Number(snapshot.totalExpected || 0);
  const cur = Math.max(Number(snapshot.fetchedCount || 0), Number(snapshot.processedCount || 0));
  const totalPages = Number(snapshot.totalPages || 0);
  const currentPage = Number(snapshot.currentPage || 0);

  let pct = 0;
  let isIndeterminate = false;

  if (total > 0) {
    pct = Math.max(1, Math.min(99, Math.round((cur / total) * 100)));
    isIndeterminate = false;
  } else if (totalPages > 0 && currentPage > 0) {
    pct = Math.max(1, Math.min(99, Math.round((currentPage / totalPages) * 100)));
    isIndeterminate = false;
  } else {
    isIndeterminate = true;
    // Honest proportional stage index fraction (never fake milestone lookup percentages)
    pct = Math.max(1, Math.min(95, Math.round(((effectiveOrder + 0.5) / SYNC_STAGES.length) * 100)));
  }

  return {
    percent: pct,
    isIndeterminate,
    currentStageIndex: effectiveOrder,
    stages: SYNC_STAGES.map((s) => ({
      ...s,
      status: s.order < effectiveOrder ? 'done' : s.order === effectiveOrder ? 'active' : 'pending'
    }))
  };
}

export function getSyncStageSubtitle(
  snapshot: SyncRuntimeSnapshot,
  lang: SyncLang = 'ar'
): string {
  const isEn = lang === 'en';
  if (snapshot.lifecycleState === 'FAILED') {
    return snapshot.errorMessage || (isEn ? 'Sync failed. You can retry safely.' : 'تعذر إكمال المزامنة. يمكنك إعادة المحاولة بأمان.');
  }
  if (snapshot.lifecycleState === 'STOPPED') {
    return isEn ? 'Sync was stopped safely without corrupting stored bookings.' : 'تم إيقاف عملية المزامنة بأمان دون التأثير على البيانات المحفوظة.';
  }
  if (snapshot.lifecycleState === 'STOPPING') {
    return isEn ? 'Stopping sync safely and releasing locks...' : 'جاري إيقاف المزامنة بأمان وتحرير الأقفال...';
  }
  if (snapshot.lifecycleState === 'PAUSED') {
    const countLabel = snapshot.fetchedCount > 0
      ? (isEn ? ` (${snapshot.fetchedCount} fetched so far)` : ` (${snapshot.fetchedCount} سجل مسحوب حتى الآن)`)
      : '';
    return isEn
      ? `Sync paused safely with resume checkpoint saved.${countLabel}`
      : `تم إيقاف المزامنة مؤقتاً بأمان مع حفظ نقطة الاستئناف.${countLabel}`;
  }
  if (snapshot.lifecycleState === 'COMPLETED') {
    return isEn ? snapshot.summaryTextEn || 'Sync verified and completed successfully.' : snapshot.summaryTextAr || 'اكتملت المزامنة وتم التحقق من سلامة البيانات.';
  }
  const active = SYNC_STAGES.find((s) => s.order === snapshot.stageOrder);
  if (active) {
    if (active.key === 'fetching_bookings' && snapshot.fetchedCount > 0) {
      return isEn
        ? `Fetching bookings (${snapshot.fetchedCount}${snapshot.totalExpected > 0 ? ` / ${snapshot.totalExpected}` : ''} records)...`
        : `جاري سحب الحجوزات (${snapshot.fetchedCount}${snapshot.totalExpected > 0 ? ` / ${snapshot.totalExpected}` : ''} سجل)...`;
    }
    if (active.key === 'processing_pages' && snapshot.currentPage > 0) {
      return isEn
        ? `Processing page ${snapshot.currentPage}${snapshot.totalPages > 0 ? ` of ${snapshot.totalPages}` : ''}...`
        : `جاري معالجة الصفحة ${snapshot.currentPage}${snapshot.totalPages > 0 ? ` من ${snapshot.totalPages}` : ''}...`;
    }
    return isEn ? `${active.labelEn}...` : `${active.labelAr}...`;
  }
  return isEn ? 'Preparing Rental Gate sync...' : 'جاري تهيئة مزامنة Rental Gate...';
}

export type PullButtonMode = 'idle' | 'mini-car' | 'running-modal' | 'error';

export function computePullButtonMode(snapshot: Pick<SyncRuntimeSnapshot, 'lifecycleState' | 'isSyncing' | 'isCollapsed'>): PullButtonMode {
  const active = snapshot.isSyncing || isSyncActiveLifecycle(snapshot.lifecycleState) || snapshot.lifecycleState === 'PAUSED';
  if (active) {
    return snapshot.isCollapsed ? 'mini-car' : 'running-modal';
  }
  if (snapshot.lifecycleState === 'FAILED') {
    return 'error';
  }
  return 'idle';
}

export function formatElapsedSeconds(
  startedAtMs: number,
  nowOrFinishedMs: number,
  lang: SyncLang = 'ar'
): string {
  if (!startedAtMs || startedAtMs <= 0) return '';
  const diff = Math.max(0, (nowOrFinishedMs - startedAtMs) / 1000);
  const rounded = diff < 10 ? diff.toFixed(1) : String(Math.floor(diff));
  return lang === 'en' ? `${rounded}s` : `${rounded} ث`;
}

export type SendButtonPhase = 'idle' | 'loading' | 'sent' | 'error';

export interface SendButtonState {
  phase: SendButtonPhase;
  errorMessage: string;
}

export type SendButtonEvent =
  | { type: 'SUBMIT' }
  | { type: 'BACKEND_SUCCESS' }
  | { type: 'BACKEND_ERROR'; message?: string }
  | { type: 'RESET' };

export function reduceSendButtonState(
  state: SendButtonState,
  event: SendButtonEvent
): SendButtonState {
  if (event.type === 'RESET') {
    return { phase: 'idle', errorMessage: '' };
  }
  if (event.type === 'SUBMIT') {
    if (state.phase === 'loading') {
      // Prevent duplicate submission while request is in flight
      return state;
    }
    return { phase: 'loading', errorMessage: '' };
  }
  if (event.type === 'BACKEND_SUCCESS') {
    if (state.phase !== 'loading') return state;
    return { phase: 'sent', errorMessage: '' };
  }
  if (event.type === 'BACKEND_ERROR') {
    return {
      phase: 'error',
      errorMessage: String(event.message || 'تعذر تنفيذ الطلب، يرجى المحاولة مرة أخرى.')
    };
  }
  return state;
}

export interface EmployeeSwitchSubject {
  id: string;
  role: string;
  status: string;
  permissions?: string[];
}

export interface EmployeeSwitchPolicyResult {
  allowed: boolean;
  disabled: boolean;
  reasonCode: string;
  reasonMessageAr: string;
  reasonMessageEn: string;
}

export function evaluateEmployeeSwitchPolicy(
  actor: EmployeeSwitchSubject | null | undefined,
  target: EmployeeSwitchSubject | null | undefined,
  nextStatus: 'active' | 'disabled',
  allEmployees: ReadonlyArray<EmployeeSwitchSubject> = []
): EmployeeSwitchPolicyResult {
  if (!actor) {
    return {
      allowed: false,
      disabled: true,
      reasonCode: 'UNAUTHORIZED',
      reasonMessageAr: 'غير مصرح بتغيير حالة الموظف.',
      reasonMessageEn: 'Unauthorized to change employee status.'
    };
  }
  const perms = Array.isArray(actor.permissions) ? actor.permissions : [];
  const hasPerm = actor.role === 'developer' || actor.role === 'general_manager' || perms.includes('all') || perms.includes('manage_employees');
  if (!hasPerm) {
    return {
      allowed: false,
      disabled: true,
      reasonCode: 'FORBIDDEN',
      reasonMessageAr: 'صلاحية إدارة الموظفين مطلوبة لتعديل حالة الحساب.',
      reasonMessageEn: 'Employee management permission required.'
    };
  }
  if (!target || !target.id) {
    return {
      allowed: false,
      disabled: true,
      reasonCode: 'NOT_FOUND',
      reasonMessageAr: 'حساب الموظف غير متاح.',
      reasonMessageEn: 'Employee account unavailable.'
    };
  }
  if (actor.id === target.id && nextStatus === 'disabled') {
    return {
      allowed: false,
      disabled: true,
      reasonCode: 'SELF_DISABLE_BLOCKED',
      reasonMessageAr: 'لا يمكنك تعطيل حسابك الشخصي أثناء تسجيل الدخول.',
      reasonMessageEn: 'You cannot disable your own active account.'
    };
  }
  if (target.role === 'developer' && actor.role !== 'developer') {
    return {
      allowed: false,
      disabled: true,
      reasonCode: 'DEVELOPER_PROTECTED',
      reasonMessageAr: 'تعديل حالة حساب المبرمج متاح للمبرمج فقط.',
      reasonMessageEn: 'Only a developer can toggle a developer account.'
    };
  }
  if (target.status === 'active' && nextStatus === 'disabled') {
    if (target.role === 'developer') {
      const otherActiveDevs = allEmployees.filter((e) => e && e.id !== target.id && e.role === 'developer' && e.status === 'active').length;
      if (otherActiveDevs < 1) {
        return {
          allowed: false,
          disabled: true,
          reasonCode: 'LAST_DEVELOPER_PROTECTED',
          reasonMessageAr: 'لا يمكن تعطيل آخر حساب مبرمج نشط في النظام.',
          reasonMessageEn: 'Cannot disable the last active developer account.'
        };
      }
    }
    if (target.role === 'general_manager') {
      const otherActiveGms = allEmployees.filter((e) => e && e.id !== target.id && e.role === 'general_manager' && e.status === 'active').length;
      if (otherActiveGms < 1) {
        return {
          allowed: false,
          disabled: true,
          reasonCode: 'LAST_GM_PROTECTED',
          reasonMessageAr: 'لا يمكن تعطيل آخر مدير عام نشط في النظام.',
          reasonMessageEn: 'Cannot disable the last active general manager.'
        };
      }
    }
  }
  return {
    allowed: true,
    disabled: false,
    reasonCode: 'OK',
    reasonMessageAr: '',
    reasonMessageEn: ''
  };
}

export interface NormalizedDevPoolMetrics {
  activeConnections: number;
  idleConnections: number;
  totalConnections: number;
  waitingRequests: number;
  avgQueryMs: number;
  maxQueryMs: number;
  totalQueries: number;
  recoveryCount: number;
  sqlErrorsCount: number;
  transactionFailures: number;
  slowQueriesCount: number;
  poolUtilizationPct: number;
  poolExhausted: boolean;
  recentSlowQueries: Array<{ timestamp: string; durationMs: number; snippet: string }>;
}

export function normalizeDevControlPoolMetrics(
  poolRaw: Record<string, any> = {},
  slowQueriesRaw: Array<Record<string, any>> = []
): NormalizedDevPoolMetrics {
  const totalConnections = Number(poolRaw.totalConnections ?? poolRaw.totalCount ?? 0) || 0;
  const idleConnections = Number(poolRaw.idleConnections ?? poolRaw.idleCount ?? 0) || 0;
  const computedActive = Math.max(
    0,
    Number(poolRaw.activeConnections ?? (poolRaw.activeQueries || Math.max(0, totalConnections - idleConnections))) || 0
  );
  const waitingRequests = Number(poolRaw.waitingRequests ?? poolRaw.waitingCount ?? 0) || 0;
  const avgQueryMs = Number(poolRaw.avgQueryMs ?? poolRaw.avgQueryTimeMs ?? 0) || 0;
  const maxQueryMs = Number(poolRaw.maxQueryMs ?? poolRaw.maxQueryTimeMs ?? 0) || 0;
  const totalQueries = Number(poolRaw.totalQueries ?? poolRaw.totalQueriesExecuted ?? 0) || 0;
  const recoveryCount = Number(poolRaw.recoveryCount ?? poolRaw.poolRecoveryCount ?? 0) || 0;

  return {
    activeConnections: computedActive,
    idleConnections,
    totalConnections,
    waitingRequests,
    avgQueryMs,
    maxQueryMs,
    totalQueries,
    recoveryCount,
    sqlErrorsCount: Number(poolRaw.sqlErrorsCount || 0) || 0,
    transactionFailures: Number(poolRaw.transactionFailures || 0) || 0,
    slowQueriesCount: Number(poolRaw.slowQueriesCount || 0) || 0,
    poolUtilizationPct: Number(poolRaw.poolUtilizationPct || 0) || 0,
    poolExhausted: Boolean(poolRaw.poolExhausted),
    recentSlowQueries: (Array.isArray(slowQueriesRaw) ? slowQueriesRaw : []).map((q) => ({
      timestamp: String(q.timestamp || q.at || ''),
      durationMs: Number(q.durationMs || 0) || 0,
      snippet: String(q.snippet || q.query || '')
    }))
  };
}
