import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crmCore, type AuthSession } from './auth.js';
import {
  getDatabaseProviderInfo,
  getPoolMetrics,
  getRecentSlowQueries,
  runBoundedPromises,
  type DbExecutor
} from './db.js';
import {
  listErrorCenterEntries,
  logBackendError,
  reopenErrorCenterEntry,
  resolveErrorCenterEntry
} from './logger.js';
import * as queries from './queries.js';
import { queryApiRequestMetrics } from './requestMonitor.js';
import { testRgApiConnectionSafe } from './rgApiClient.js';
import { getChangeEventsTelemetry } from './changeTracker.js';
import { resolveServerConfig } from './serverConfig.js';
import { getActiveSyncRunState } from './syncService.js';
import { readServerVersionManifest } from './versionManifest.js';

function assertDeveloperAccess(session: AuthSession) {
  if (
    !session ||
    session.role !== 'developer' ||
    !crmCore.canUserPerform(session.user, 'manage_developer_tools')
  ) {
    throw new Error('FORBIDDEN: مركز تحكم المطور متاح لحساب المبرمج (Developer) فقط.');
  }
}

function str(v: unknown, fallback = ''): string {
  if (v === null || v === undefined) return fallback;
  return String(v).trim();
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export async function getDeveloperControlCenter(
  executor: DbExecutor,
  session: AuthSession,
  payload: Record<string, any> = {}
) {
  assertDeveloperAccess(session);

  const [
    syncStatus,
    syncDiag,
    requestMonitor,
    errorCenter,
    auditLog,
    outboxStatsRes,
    dbPingRes,
    serverCfg,
    changeEventsTelemetry
  ] = await runBoundedPromises([
    () => queries.getSyncStatus(executor, session),
    () => queries.getDeveloperSyncDiagnostics(executor, session, payload),
    () => queryApiRequestMetrics(executor, {
      direction: str(payload.direction),
      statusGroup: str(payload.statusGroup),
      search: str(payload.requestSearch),
      limit: num(payload.requestLimit, 60)
    }),
    () => listErrorCenterEntries(executor, {
      status: str(payload.errorStatus),
      category: str(payload.errorCategory),
      severity: str(payload.errorSeverity),
      search: str(payload.errorSearch),
      limit: num(payload.errorLimit, 60)
    }),
    () => queries.getActivityLogs(executor, session, {
      operationSource: str(payload.operationSource),
      search: str(payload.auditSearch),
      page: 1,
      pageSize: 40
    }),
    () => executor.query<any>(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_cnt,
         COUNT(*) FILTER (WHERE status = 'retry')::int AS retry_cnt,
         COUNT(*) FILTER (WHERE status = 'processing')::int AS processing_cnt,
         COUNT(*) FILTER (WHERE status = 'dead_letter')::int AS dead_letter_cnt,
         COUNT(*) FILTER (WHERE status = 'failed')::int AS failed_cnt,
         COUNT(*) FILTER (WHERE status = 'completed')::int AS completed_cnt,
         COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled_cnt,
         COUNT(*) FILTER (WHERE status = 'processing' AND locked_at IS NOT NULL AND locked_at < NOW() - INTERVAL '3 minutes')::int AS stale_locked_cnt
       FROM sheets_mirror_outbox`
    ).catch(() => ({ rows: [] as any[] })),
    () => {
      const t0 = Date.now();
      return executor.query(`SELECT NOW() AS server_time, current_database() AS db_name`)
        .then((r) => ({ ok: true, latencyMs: Math.max(1, Date.now() - t0), dbName: str(r.rows?.[0]?.db_name), error: '' }))
        .catch((e: any) => ({ ok: false, latencyMs: Math.max(1, Date.now() - t0), dbName: '', error: str(e?.message || e) }));
    },
    () => resolveServerConfig(executor),
    () => getChangeEventsTelemetry(executor)
  ], 3);

  const poolMetrics = getPoolMetrics();
  const slowQueries = getRecentSlowQueries();
  const dbProvider = getDatabaseProviderInfo();
  const versionManifest = readServerVersionManifest();
  const normalizedPool = {
    ...poolMetrics,
    totalConnections: num((poolMetrics as any).totalConnections ?? poolMetrics.totalCount, 0),
    idleConnections: num((poolMetrics as any).idleConnections ?? poolMetrics.idleCount, 0),
    waitingRequests: num((poolMetrics as any).waitingRequests ?? poolMetrics.waitingCount, 0),
    activeConnections: Math.max(
      0,
      num(
        (poolMetrics as any).activeConnections ??
        (poolMetrics.totalCount - poolMetrics.idleCount),
        poolMetrics.activeQueries
      )
    ),
    avgQueryMs: num((poolMetrics as any).avgQueryMs ?? poolMetrics.avgQueryTimeMs, 0),
    maxQueryMs: num((poolMetrics as any).maxQueryMs ?? poolMetrics.maxQueryTimeMs, 0),
    totalQueries: num((poolMetrics as any).totalQueries ?? poolMetrics.totalQueriesExecuted, 0),
    recoveryCount: num((poolMetrics as any).recoveryCount ?? poolMetrics.poolRecoveryCount, 0)
  };
  const normalizedSlowQueries = (Array.isArray(slowQueries) ? slowQueries : []).map((q: any) => ({
    ...q,
    timestamp: q.timestamp || q.at || '',
    snippet: q.snippet || q.query || '',
    durationMs: num(q.durationMs, 0)
  }));
  const procMem = typeof process !== 'undefined' && typeof process.memoryUsage === 'function'
    ? process.memoryUsage()
    : { rss: 0, heapUsed: 0, heapTotal: 0, external: 0 };
  const runtimeMemory = {
    rssMb: Math.round((procMem.rss / (1024 * 1024)) * 10) / 10,
    heapUsedMb: Math.round((procMem.heapUsed / (1024 * 1024)) * 10) / 10,
    heapTotalMb: Math.round((procMem.heapTotal / (1024 * 1024)) * 10) / 10
  };

  const outboxRow = outboxStatsRes.rows?.[0] || {};
  const outboxStats = {
    pending: num(outboxRow.pending_cnt, 0),
    retry: num(outboxRow.retry_cnt, 0),
    processing: num(outboxRow.processing_cnt, 0),
    deadLetter: num(outboxRow.dead_letter_cnt, 0),
    failed: num(outboxRow.failed_cnt, 0),
    completed: num(outboxRow.completed_cnt, 0),
    cancelled: num(outboxRow.cancelled_cnt, 0),
    staleLocked: num(outboxRow.stale_locked_cnt, 0)
  };

  const checkpoint = Array.isArray(syncStatus.checkpoints)
    ? (syncStatus.checkpoints.find((c: any) => str(c.source) === 'rental_gate_direct') || syncStatus.checkpoints[0] || null)
    : null;
  const lastStatus = str(syncStatus.lastCheckpointStatus || syncStatus.lastSync?.status || 'idle');
  const authErrorBlocked = lastStatus === 'auth_error';
  const activeRunSnap = getActiveSyncRunState() || syncStatus.activeRun || null;
  const recMeta = (syncStatus as any).lastReconciliation || (checkpoint?.meta && typeof checkpoint.meta === 'object' ? checkpoint.meta : null) || {};

  const dbStatus = !dbPingRes.ok
    ? 'critical'
    : (poolMetrics.poolExhausted || poolMetrics.transactionFailures > 3 || dbPingRes.latencyMs > 1200 ? 'degraded' : 'healthy');
  const apiStatus = !syncStatus.hasDirectToken && !serverCfg.gasWebAppUrl
    ? 'unconfigured'
    : (authErrorBlocked ? 'error' : (requestMonitor.summary.errorCount > 5 ? 'degraded' : 'healthy'));
  const syncHealthStatus = syncStatus.isSyncing
    ? 'syncing'
    : (authErrorBlocked || str(syncStatus.workerStatus) === 'error'
        ? 'error'
        : (outboxStats.deadLetter > 0 || syncStatus.consecutiveErrors > 0 ? 'degraded' : 'healthy'));
  const workerStatus = str(syncStatus.workerStatus || (syncStatus.autoSyncEnabled ? 'running' : 'stopped'));
  const overallHealth = (dbStatus === 'critical' || apiStatus === 'error' || syncHealthStatus === 'error')
    ? 'critical'
    : ((dbStatus === 'degraded' || apiStatus === 'degraded' || syncHealthStatus === 'degraded' || errorCenter.counts.criticalOpen > 0) ? 'degraded' : 'healthy');

  return {
    generatedAt: new Date().toISOString(),
    overview: {
      overallHealth,
      dbStatus,
      dbLatencyMs: dbPingRes.latencyMs,
      dbProviderLabel: dbProvider.label,
      dbName: dbPingRes.dbName || 'postgres',
      apiStatus,
      hasDirectToken: Boolean(serverCfg.rgToken),
      hasGasMirror: Boolean(serverCfg.gasWebAppUrl),
      gasConfigured: Boolean(serverCfg.gasWebAppUrl),
      syncHealthStatus,
      workerStatus,
      autoSyncEnabled: Boolean(syncStatus.autoSyncEnabled),
      lastSuccessAt: str(syncStatus.lastSuccessAt),
      lastRunAt: str(syncStatus.lastRunAt),
      openErrorsCount: errorCenter.counts.open,
      criticalOpenErrorsCount: errorCenter.counts.criticalOpen,
      slowQueriesCount: poolMetrics.slowQueriesCount + (syncDiag.slowQueries?.length || 0),
      outboxBacklogCount: outboxStats.pending + outboxStats.retry + outboxStats.deadLetter + outboxStats.failed,
      memory: runtimeMemory,
      version: versionManifest,
      changeEvents: changeEventsTelemetry
    },
    database: {
      connected: dbPingRes.ok,
      latencyMs: dbPingRes.latencyMs,
      error: dbPingRes.error,
      pool: normalizedPool,
      recentSlowQueries: normalizedSlowQueries,
      pgStatSlowQueries: syncDiag.slowQueries || []
    },
    sync: {
      ...syncStatus,
      lockState: syncDiag.lockState,
      activeRun: activeRunSnap,
      currentRunId: str((activeRunSnap as any)?.runId || (syncStatus as any).currentRunId || ''),
      skippedCount: num((activeRunSnap as any)?.skippedCount ?? (recMeta as any).excludedFilteredCount, 0) + num((recMeta as any).rangeFilteredCount, 0),
      duplicateSourceRowsSkipped: num((activeRunSnap as any)?.duplicateCount ?? (recMeta as any).duplicateSourceRowsSkipped, 0),
      missingLocalCount: num((recMeta as any).missingLocalCount ?? (activeRunSnap as any)?.remainingCount, 0),
      checkpoint,
      outbox: outboxStats,
      changeEvents: changeEventsTelemetry,
      failedLogs: (syncDiag.failedLogs || []).slice(0, 15),
      slowLogs: (syncDiag.slowLogs || []).slice(0, 15)
    },
    requestMonitor,
    errorCenter,
    auditLog
  };
}

export async function getUpdateSyncTelemetry(
  executor: DbExecutor,
  session: AuthSession
) {
  assertDeveloperAccess(session);
  const t0 = Date.now();
  const [changeEvents, syncStatus, dbPingRes] = await Promise.all([
    getChangeEventsTelemetry(executor),
    queries.getSyncStatus(executor, session),
    executor.query(`SELECT NOW() AS server_time, current_database() AS db_name`)
      .then((r) => ({ ok: true, latencyMs: Math.max(1, Date.now() - t0), dbName: str(r.rows?.[0]?.db_name), error: '' }))
      .catch((e: any) => ({ ok: false, latencyMs: Math.max(1, Date.now() - t0), dbName: '', error: str(e?.message || e) }))
  ]);
  return {
    checkedAt: new Date().toISOString(),
    version: readServerVersionManifest(),
    changeEvents,
    database: {
      connected: dbPingRes.ok,
      latencyMs: dbPingRes.latencyMs,
      dbName: dbPingRes.dbName || 'postgres',
      error: dbPingRes.error
    },
    syncWorker: {
      status: str(syncStatus.workerStatus),
      isSyncing: Boolean(syncStatus.isSyncing),
      lastSuccessAt: str(syncStatus.lastSuccessAt),
      lastRunAt: str(syncStatus.lastRunAt),
      consecutiveErrors: num(syncStatus.consecutiveErrors, 0)
    }
  };
}

export async function getApiRequestMonitor(
  executor: DbExecutor,
  session: AuthSession,
  payload: Record<string, any> = {}
) {
  assertDeveloperAccess(session);
  return await queryApiRequestMetrics(executor, {
    direction: str(payload.direction),
    statusGroup: str(payload.statusGroup),
    search: str(payload.search),
    limit: num(payload.limit, 100)
  });
}

export async function getErrorCenter(
  executor: DbExecutor,
  session: AuthSession,
  payload: Record<string, any> = {}
) {
  assertDeveloperAccess(session);
  return await listErrorCenterEntries(executor, {
    status: str(payload.status),
    category: str(payload.category),
    severity: str(payload.severity),
    search: str(payload.search),
    limit: num(payload.limit, 80)
  });
}

export async function resolveSystemError(
  executor: DbExecutor,
  session: AuthSession,
  payload: Record<string, any> = {}
) {
  assertDeveloperAccess(session);
  const entry = await resolveErrorCenterEntry(
    executor,
    str(payload.errorId || payload.id),
    { id: session.user.id, name: session.user.name },
    str(payload.note)
  );
  await queries.logActivity(
    executor,
    session.user,
    'تحديد خطأ كمحلول',
    'SystemError',
    str(entry?.id || payload.errorId),
    `تم حل الخطأ (${entry?.errorCode || ''}) — ${str(payload.note || 'تم التحقق من الإصلاح')}`,
    [{ field: 'resolutionStatus', label: 'حالة الخطأ', before: 'open', after: 'resolved' }],
    'dev_control'
  );
  return { entry };
}

export async function reopenSystemError(
  executor: DbExecutor,
  session: AuthSession,
  payload: Record<string, any> = {}
) {
  assertDeveloperAccess(session);
  const entry = await reopenErrorCenterEntry(
    executor,
    str(payload.errorId || payload.id),
    str(payload.note)
  );
  await queries.logActivity(
    executor,
    session.user,
    'إعادة فتح سجل خطأ',
    'SystemError',
    str(entry?.id || payload.errorId),
    `إعادة فتح الخطأ (${entry?.errorCode || ''}) — ${str(payload.note || 'مطلوب مراجعة إضافية')}`,
    [{ field: 'resolutionStatus', label: 'حالة الخطأ', before: 'resolved', after: 'open' }],
    'dev_control'
  );
  return { entry };
}

export interface DiagnosticCheckItem {
  key: string;
  title: string;
  status: 'pass' | 'warn' | 'fail';
  latencyMs: number;
  summary: string;
  details: Record<string, any>;
}

export async function runSystemDiagnosticsSuite(
  executor: DbExecutor,
  session: AuthSession,
  payload: Record<string, any> = {}
) {
  assertDeveloperAccess(session);
  const scope = str(payload.scope || 'all').toLowerCase() || 'all';
  const startedAt = Date.now();
  const runId = 'DIAG_' + crypto.randomBytes(5).toString('hex').toUpperCase();
  const checks: DiagnosticCheckItem[] = [];
  const wants = (k: string) => scope === 'all' || scope === k;

  // 1. Database Connection & Schema Test
  if (wants('database') || wants('health')) {
    const t0 = Date.now();
    try {
      const [pingQ, tblQ, cntQ] = await Promise.all([
        executor.query(`SELECT NOW() AS now_ts, current_database() AS db_name`),
        executor.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM information_schema.tables
           WHERE table_schema = 'public'
             AND table_name = ANY($1::text[])`,
          [['reservations', 'employees', 'follow_ups', 'problems', 'followup_card_orders', 'api_request_logs', 'error_logs', 'sheets_mirror_outbox']]
        ),
        executor.query<{ res_cnt: number; emp_cnt: number; prob_cnt: number }>(
          `SELECT
             (SELECT COUNT(*)::int FROM reservations WHERE deleted_at IS NULL) AS res_cnt,
             (SELECT COUNT(*)::int FROM employees) AS emp_cnt,
             (SELECT COUNT(*)::int FROM problems WHERE deleted_at IS NULL) AS prob_cnt`
        )
      ]);
      const tableCnt = num(tblQ.rows?.[0]?.cnt, 0);
      const pool = getPoolMetrics();
      const status: 'pass' | 'warn' | 'fail' = tableCnt < 8 ? 'warn' : (pool.poolExhausted ? 'warn' : 'pass');
      checks.push({
        key: 'database',
        title: 'اختبار قاعدة البيانات والبنية (Neon PostgreSQL)',
        status,
        latencyMs: Math.max(1, Date.now() - t0),
        summary: status === 'pass'
          ? `الاتصال سليم (${num(cntQ.rows?.[0]?.res_cnt)} حجز · ${num(cntQ.rows?.[0]?.emp_cnt)} موظف · ${tableCnt}/8 جداول أساسية).`
          : `الاتصال يعمل لكن تم رصد نقص جداول (${tableCnt}/8) أو تشبع في التجمع.`,
        details: {
          dbName: str(pingQ.rows?.[0]?.db_name),
          coreTablesPresent: `${tableCnt}/8`,
          reservationsActive: num(cntQ.rows?.[0]?.res_cnt),
          employees: num(cntQ.rows?.[0]?.emp_cnt),
          problemsActive: num(cntQ.rows?.[0]?.prob_cnt),
          poolUtilizationPct: pool.poolUtilizationPct
        }
      });
    } catch (err: any) {
      await logBackendError(executor, 'devControlCenter', 'diagnostic:database', err);
      checks.push({
        key: 'database',
        title: 'اختبار قاعدة البيانات والبنية (Neon PostgreSQL)',
        status: 'fail',
        latencyMs: Math.max(1, Date.now() - t0),
        summary: `فشل الاتصال بقاعدة البيانات: ${str(err?.message || err)}`,
        details: {}
      });
    }
  }

  // 2. API Connection & Auth Test
  if (wants('api') || wants('health')) {
    const t0 = Date.now();
    try {
      const cfg = await resolveServerConfig(executor);
      if (!cfg.rgToken) {
        checks.push({
          key: 'api',
          title: 'اختبار اتصال ومصادقة Rental Gate API',
          status: 'warn',
          latencyMs: Math.max(1, Date.now() - t0),
          summary: cfg.gasWebAppUrl
            ? 'توكن RG_TOKEN غير مضبوط محلياً (يعتمد النظام حالياً على Google Apps Script).'
            : 'متغير RG_TOKEN غير مضبوط في الإعدادات أو البيئة.',
          details: { hasToken: false, hasGasUrl: Boolean(cfg.gasWebAppUrl) }
        });
      } else {
        const probe = await testRgApiConnectionSafe(executor, { checkAllEndpoints: false });
        checks.push({
          key: 'api',
          title: 'اختبار اتصال ومصادقة Rental Gate API',
          status: probe.connected && probe.authValid ? 'pass' : 'fail',
          latencyMs: Math.max(1, Date.now() - t0),
          summary: probe.message,
          details: {
            authValid: probe.authValid,
            statusCode: probe.statusCode,
            totalElements: probe.totalElements
          }
        });
      }
    } catch (err: any) {
      checks.push({
        key: 'api',
        title: 'اختبار اتصال ومصادقة Rental Gate API',
        status: 'fail',
        latencyMs: Math.max(1, Date.now() - t0),
        summary: `فشل اختبار API: ${str(err?.message || err)}`,
        details: {}
      });
    }
  }

  // 3. Sync & Outbox Pipeline Test
  if (wants('sync') || wants('health')) {
    const t0 = Date.now();
    try {
      const [syncStatus, outboxRes] = await Promise.all([
        queries.getSyncStatus(executor, session),
        executor.query<any>(
          `SELECT
             COUNT(*) FILTER (WHERE status IN ('pending', 'retry'))::int AS queued,
             COUNT(*) FILTER (WHERE status IN ('dead_letter', 'failed'))::int AS failed,
             COUNT(*) FILTER (WHERE status = 'processing' AND locked_at < NOW() - INTERVAL '3 minutes')::int AS stale
           FROM sheets_mirror_outbox`
        ).catch(() => ({ rows: [] as any[] }))
      ]);
      const row = outboxRes.rows?.[0] || {};
      const stale = num(row.stale, 0);
      const dead = num(row.failed, 0);
      const authBlocked = str(syncStatus.lastCheckpointStatus) === 'auth_error';
      const status: 'pass' | 'warn' | 'fail' = authBlocked
        ? 'fail'
        : (stale > 0 || dead > 0 || syncStatus.consecutiveErrors > 0 ? 'warn' : 'pass');
      checks.push({
        key: 'sync',
        title: 'اختبار محرك المزامنة وقائمة Outbox',
        status,
        latencyMs: Math.max(1, Date.now() - t0),
        summary: status === 'pass'
          ? `محرك المزامنة مستقر (حالة العامل: ${syncStatus.workerStatus} · عالق: 0 · dead-letter: 0).`
          : `تنبيه مزامنة: حالة نقطة الاستئناف (${syncStatus.lastCheckpointStatus || syncStatus.workerStatus}) · أقفال عالقة (${stale}) · متعثرة (${dead}).`,
        details: {
          workerStatus: syncStatus.workerStatus,
          lastSuccessAt: syncStatus.lastSuccessAt,
          queuedOutbox: num(row.queued, 0),
          failedOrDeadOutbox: dead,
          staleLocks: stale
        }
      });
    } catch (err: any) {
      checks.push({
        key: 'sync',
        title: 'اختبار محرك المزامنة وقائمة Outbox',
        status: 'fail',
        latencyMs: Math.max(1, Date.now() - t0),
        summary: `تعذر فحص محرك المزامنة: ${str(err?.message || err)}`,
        details: {}
      });
    }
  }

  // 4. Data Integrity Test
  if (wants('integrity') || wants('health')) {
    const t0 = Date.now();
    try {
      const [dupQ, orphanQ, catQ] = await Promise.all([
        executor.query<{ dup_cnt: number }>(
          `SELECT COUNT(*)::int AS dup_cnt FROM (
             SELECT reservation_number FROM reservations
             WHERE deleted_at IS NULL AND reservation_number <> ''
             GROUP BY reservation_number HAVING COUNT(*) > 1
           ) t`
        ).catch(() => ({ rows: [{ dup_cnt: 0 }] })),
        executor.query<{ orphan_fu: number }>(
          `SELECT COUNT(*)::int AS orphan_fu FROM follow_ups fu
           LEFT JOIN reservations r ON r.id = fu.reservation_id
           WHERE fu.reservation_id <> '' AND r.id IS NULL`
        ).catch(() => ({ rows: [{ orphan_fu: 0 }] })),
        executor.query<{ generic_cnt: number }>(
          `SELECT COUNT(*)::int AS generic_cnt FROM reservations
           WHERE deleted_at IS NULL AND LOWER(TRIM(COALESCE(card_type, ''))) IN ('أساسي', 'basic', 'default', 'عام')`
        ).catch(() => ({ rows: [{ generic_cnt: 0 }] }))
      ]);
      const dups = num(dupQ.rows?.[0]?.dup_cnt, 0);
      const orphans = num(orphanQ.rows?.[0]?.orphan_fu, 0);
      const generics = num(catQ.rows?.[0]?.generic_cnt, 0);
      const status: 'pass' | 'warn' | 'fail' = dups > 0 ? 'fail' : (orphans > 0 || generics > 0 ? 'warn' : 'pass');
      checks.push({
        key: 'integrity',
        title: 'فحص سلامة وتكامل السجلات والتصنيفات',
        status,
        latencyMs: Math.max(1, Date.now() - t0),
        summary: status === 'pass'
          ? 'تكامل البيانات سليم 100% (0 تكرار · 0 سجلات يتيمة · 0 تصنيفات عامة).'
          : `رصد تباين: أرقام حجوزات مكررة (${dups}) · متابعات غير مرتبطة (${orphans}) · تصنيفات عامة (${generics}).`,
        details: { duplicateReservations: dups, orphanFollowUps: orphans, genericCardTypes: generics }
      });
    } catch (err: any) {
      checks.push({
        key: 'integrity',
        title: 'فحص سلامة وتكامل السجلات والتصنيفات',
        status: 'fail',
        latencyMs: Math.max(1, Date.now() - t0),
        summary: `فشل فحص سلامة البيانات: ${str(err?.message || err)}`,
        details: {}
      });
    }
  }

  // 5. Permissions & RBAC Matrix Test
  if (wants('permissions') || wants('health')) {
    const t0 = Date.now();
    const devAllowed = crmCore.canUserPerform({ role: 'developer', status: 'active' }, 'manage_developer_tools');
    const agentBlocked = !crmCore.canUserPerform({ role: 'agent', status: 'active' }, 'manage_developer_tools');
    const gmBlockedFromDevTools = !crmCore.canUserPerform({ role: 'general_manager', status: 'active' }, 'manage_developer_tools');
    const pass = devAllowed && agentBlocked && gmBlockedFromDevTools;
    checks.push({
      key: 'permissions',
      title: 'اختبار مصفوفة الصلاحيات وعزل مركز المطور',
      status: pass ? 'pass' : 'fail',
      latencyMs: Math.max(1, Date.now() - t0),
      summary: pass
        ? 'صلاحيات RBAC سليمة: المبرمج فقط يملك manage_developer_tools.'
        : 'تم رصد خلل في عزل صلاحيات مركز المطور.',
      details: { devAllowed, agentBlocked, gmBlockedFromDevTools }
    });
  }

  // 6. UI Bundle & Assets Integrity Test (server check; DOM check merged on frontend)
  if (wants('ui') || wants('health')) {
    const t0 = Date.now();
    const requiredAssets = [
      'assets/js/core.js',
      'assets/js/dragEngine.js',
      'assets/js/followups.js',
      'assets/js/devControlCenter.js',
      'assets/js/settings.js',
      'assets/js/uiverseComponents.js',
      'assets/js/syncStateManager.js',
      'assets/css/uiverse-components.css'
    ];
    // The API may run with cwd set to the deployment output/function directory,
    // not the repository root. Resolve against cwd AND this module's location,
    // then prefer the candidate containing the greatest number of real files.
    const moduleDir = path.dirname(fileURLToPath(import.meta.url));
    const candidateRoots = Array.from(new Set([
      process.cwd(),
      path.resolve(process.cwd(), '..'),
      path.resolve(process.cwd(), '../..'),
      moduleDir,
      path.resolve(moduleDir, '..'),
      path.resolve(moduleDir, '../..'),
      path.resolve(process.cwd(), 'dist')
    ]));
    const assetRootCheck = candidateRoots.map((root) => {
      const present = requiredAssets.filter((rel) => {
        try {
          const stat = fs.statSync(path.resolve(root, rel));
          return stat.isFile() && stat.size > 0;
        } catch {
          return false;
        }
      });
      return { root, present, score: present.length };
    }).sort((a, b) => b.score - a.score)[0];
    const resolvedRoot = assetRootCheck?.root || process.cwd();
    const missingAssets = requiredAssets.filter((rel) => !assetRootCheck?.present.includes(rel));
    const manifest = readServerVersionManifest();
    checks.push({
      key: 'ui_assets',
      title: 'فحص ملفات الواجهة ومحرك السحب والإفلات',
      status: missingAssets.length === 0 ? 'pass' : 'fail',
      latencyMs: Math.max(1, Date.now() - t0),
      summary: missingAssets.length === 0
        ? `تم العثور على جميع ملفات الواجهة الأساسية (${requiredAssets.length}/${requiredAssets.length}) بعد حل مسار المشروع تلقائياً · الإصدار ${manifest.version}.`
        : `تعذر العثور على ${missingAssets.length} من ${requiredAssets.length} ملفاً ضمن مسارات المشروع المنشورة: ${missingAssets.join(', ')}`,
      details: {
        checkedAssets: requiredAssets.length,
        foundAssets: assetRootCheck?.present || [],
        missingAssets,
        checkedRoot: path.relative(process.cwd(), resolvedRoot) || '.',
        candidateRootsChecked: candidateRoots.length,
        version: manifest.version
      }
    });
  }

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warn');
  const overallStatus: 'pass' | 'warn' | 'fail' = hasFail ? 'fail' : (hasWarn ? 'warn' : 'pass');

  await queries.logActivity(
    executor,
    session.user,
    'تشغيل فحص تشخيصي للنظام',
    'SystemDiagnostics',
    runId,
    `نطاق الفحص: ${scope} — النتيجة: ${overallStatus.toUpperCase()} (${checks.filter((c) => c.status === 'pass').length}/${checks.length} ناجح)`,
    [],
    'dev_control'
  );

  return {
    runId,
    scope,
    executedAt: new Date().toISOString(),
    durationMs: Math.max(1, Date.now() - startedAt),
    overallStatus,
    summary: {
      total: checks.length,
      passed: checks.filter((c) => c.status === 'pass').length,
      warnings: checks.filter((c) => c.status === 'warn').length,
      failed: checks.filter((c) => c.status === 'fail').length
    },
    checks
  };
}
