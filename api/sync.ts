import crypto from 'node:crypto';
import { verifySharedSecret } from '../backend/auth.js';
import { runAutoSyncCycle } from '../backend/autoSyncWorker.js';
import { createPgExecutor, ensureSchemaInitialized, isDatabaseConfigured } from '../backend/db.js';
import { logBackendError } from '../backend/logger.js';
import { ensureSeededDatabase } from '../backend/queries.js';
import { recordApiRequestMetric } from '../backend/requestMonitor.js';
import { ensureSyncApiSecret, sanitizeSecretToken } from '../backend/serverConfig.js';
import { flushSheetsMirrorOutbox, ingestIncrementalSyncBatch, readWorkerStateRow } from '../backend/syncService.js';
import { isLegacyGasMirrorEnabled } from '../backend/gasGuard.js';
import { attachAppVersionHeaders } from '../backend/versionManifest.js';

function parseBody(rawBody: any): Record<string, any> {
  if (!rawBody) return {};
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(rawBody)) {
    rawBody = rawBody.toString('utf8');
  }
  if (typeof rawBody === 'string') {
    try {
      const parsed = JSON.parse(rawBody);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof rawBody === 'object' ? rawBody : {};
}

function extractProvidedSecret(req: any, body: Record<string, any>): string {
  const headerSecret = sanitizeSecretToken(req.headers?.['x-sync-secret']);
  if (headerSecret) return headerSecret;
  const authHeader = sanitizeSecretToken(req.headers?.authorization);
  if (/^(?:Bearer\s+)+/i.test(authHeader)) {
    return sanitizeSecretToken(authHeader.replace(/^(?:Bearer\s+)+/i, ''));
  }
  return sanitizeSecretToken(body.syncSecret || req.query?.syncSecret);
}

export default async function handler(req: any, res: any) {
  const reqStartedMs = Date.now();
  const requestId = String(req.headers?.['x-request-id'] || '').trim() || `sync_${crypto.randomBytes(5).toString('hex')}`;
  const correlationId = String(req.headers?.['x-correlation-id'] || '').trim() || requestId;
  attachAppVersionHeaders(res);
  if (typeof res.setHeader === 'function') {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('X-Request-Id', requestId);
    res.setHeader('X-Correlation-Id', correlationId);
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  if (!isDatabaseConfigured()) {
    res.status(503).json({
      success: false,
      message: 'قاعدة البيانات السحابية غير مهيأة بعد.',
      data: null,
      error: 'DATABASE_UNCONFIGURED'
    });
    return;
  }

  let executor: ReturnType<typeof createPgExecutor> | null = null;
  try {
    executor = createPgExecutor();
    await ensureSchemaInitialized(executor);
    await ensureSeededDatabase(executor);

    const expectedSecret = await ensureSyncApiSecret(executor);
    const body = parseBody(req.body);
    const providedSecret = extractProvidedSecret(req, body);

    const cronSecret = sanitizeSecretToken(process.env.CRON_SECRET);
    const authValidForSync = Boolean(expectedSecret && verifySharedSecret(providedSecret, expectedSecret));
    const authValidForCron = Boolean(cronSecret && verifySharedSecret(providedSecret, cronSecret));

    if (!authValidForSync && !authValidForCron) {
      res.status(401).json({
        success: false,
        message: 'UNAUTHORIZED: مفتاح المزامنة SYNC_API_SECRET غير صالح.',
        data: null,
        error: 'UNAUTHORIZED'
      });
      return;
    }

    if (req.method === 'GET') {
      const getAction = String(req.query?.action || '').trim();
      if (getAction === 'runAutoSyncTick') {
        const cycleResult = await runAutoSyncCycle(executor, { forceDue: String(req.query?.forceDue || '') === 'true' });
        const mirrorResult = isLegacyGasMirrorEnabled()
          ? await flushSheetsMirrorOutbox(executor).catch(() => ({ sent: 0, failed: 0, skipped: true }))
          : { sent: 0, failed: 0, skipped: true, reason: 'legacy_gas_mirror_disabled' };
        res.status(200).json({
          success: true,
          message: 'تم تنفيذ دورة المزامنة التلقائية الخلفية مع Supabase PostgreSQL.',
          data: { cycle: cycleResult, mirrorOutbox: mirrorResult },
          error: null
        });
        return;
      }
      if (!authValidForSync) {
        res.status(401).json({
          success: false,
          message: 'UNAUTHORIZED: مفتاح المزامنة SYNC_API_SECRET غير صالح.',
          data: null,
          error: 'UNAUTHORIZED'
        });
        return;
      }
      const source = String(req.query?.source || 'google_apps_script').trim();
      const ck = await executor.query(
        `SELECT * FROM sync_checkpoints WHERE source = $1 LIMIT 1`,
        [source]
      );
      res.status(200).json({
        success: true,
        message: 'تم جلب حالة نقطة المزامنة.',
        data: ck.rows[0] || null,
        error: null
      });
      return;
    }

    if (!authValidForSync) {
      res.status(401).json({
        success: false,
        message: 'UNAUTHORIZED: مفتاح المزامنة SYNC_API_SECRET غير صالح.',
        data: null,
        error: 'UNAUTHORIZED'
      });
      return;
    }

    if (req.method !== 'POST') {
      res.status(405).json({
        success: false,
        message: 'METHOD_NOT_ALLOWED',
        data: null,
        error: 'METHOD_NOT_ALLOWED'
      });
      return;
    }

    if (body.action === 'flushOutbox') {
      if (!isLegacyGasMirrorEnabled()) {
        res.status(200).json({
          success: true,
          message: 'تم تعطيل المزامنة العكسية مع Google Apps Script افتراضياً (الاعتماد الكلي على Supabase PostgreSQL).',
          data: { sent: 0, failed: 0, skipped: true, reason: 'legacy_gas_mirror_disabled' },
          error: null
        });
        return;
      }
      const mirrorResult = await flushSheetsMirrorOutbox(executor);
      res.status(200).json({
        success: true,
        message: 'تمت معالجة قائمة المزامنة العكسية.',
        data: mirrorResult,
        error: null
      });
      return;
    }

    if (body.action === 'getWorkerStatus') {
      const workerRow = await readWorkerStateRow(executor);
      res.status(200).json({
        success: true,
        message: 'تم جلب حالة عامل المزامنة الخلفي.',
        data: workerRow,
        error: null
      });
      return;
    }

    if (body.action === 'runAutoSyncTick') {
      const cycleResult = await runAutoSyncCycle(executor, { forceDue: Boolean(body.forceDue) });
      res.status(200).json({
        success: true,
        message: 'تم تنفيذ دورة المزامنة التلقائية الخلفية.',
        data: cycleResult,
        error: null
      });
      return;
    }

    const syncResult = await ingestIncrementalSyncBatch(executor, body);
    const mirrorResult = isLegacyGasMirrorEnabled()
      ? await flushSheetsMirrorOutbox(executor).catch(() => ({ sent: 0, failed: 0, skipped: true }))
      : { sent: 0, failed: 0, skipped: true, reason: 'legacy_gas_mirror_disabled' };

    void recordApiRequestMetric(executor, {
      requestId,
      correlationId,
      direction: 'inbound',
      endpoint: '/api/sync',
      method: 'POST',
      statusCode: 200,
      durationMs: Math.max(1, Date.now() - reqStartedMs),
      errorMessage: ''
    });

    res.status(200).json({
      success: true,
      message: 'تمت المزامنة التزايدية مع قاعدة بيانات PostgreSQL بنجاح.',
      data: {
        ...syncResult,
        mirrorOutbox: mirrorResult
      },
      error: null
    });
  } catch (err: any) {
    await logBackendError(executor, 'api/sync', String(req.method || 'POST'), err);
    void recordApiRequestMetric(executor, {
      requestId,
      correlationId,
      direction: 'inbound',
      endpoint: '/api/sync',
      method: String(req.method || 'POST'),
      statusCode: 500,
      durationMs: Math.max(1, Date.now() - reqStartedMs),
      errorMessage: String(err?.message || 'SYNC_ERROR')
    });
    if (!res.headersSent) {
      res.status(500).json({
        success: false,
        message: String(err?.message || 'فشل تنفيذ المزامنة السحابية.'),
        data: null,
        error: 'SYNC_ERROR'
      });
    }
  }
}
