import crypto from 'node:crypto';
import {
  hashPassword,
  mapEmployeeRow,
  normalizeLoginUsername,
  requireAuth,
  requirePermission,
  type AuthSession
} from '../backend/auth.js';
import {
  createPgExecutor,
  ensureSchemaInitialized,
  isDatabaseConfigured,
  resetPoolForReconfig,
  testDatabaseConnection
} from '../backend/db.js';
import { ensureSeededDatabase, logActivity } from '../backend/queries.js';
import { dispatchCrmRequest } from '../backend/router.js';
import { applyUnifiedConnectionSetup, getSetupCapabilities } from '../backend/setupService.js';
import { fetchGasServerSide } from '../backend/gasProxy.js';
import { FIXED_SERVER_CONFIG } from '../backend/fixedConfig.js';
import { recordApiRequestMetric } from '../backend/requestMonitor.js';
import { resolveServerConfig } from '../backend/serverConfig.js';
import { attachAppVersionHeaders } from '../backend/versionManifest.js';

async function resolveServerFallbackGasUrl(explicitUrl: unknown): Promise<string> {
  const direct = String(explicitUrl || '').trim();
  if (direct) return direct;
  if (isDatabaseConfigured()) {
    try {
      const cfg = await resolveServerConfig(createPgExecutor());
      if (cfg.gasWebAppUrl) return cfg.gasWebAppUrl;
    } catch {
      // Non-fatal fallback
    }
  }
  const envUrl = String(process.env.GAS_WEBAPP_URL || FIXED_SERVER_CONFIG.gasWebAppUrl || '').trim();
  return envUrl;
}

function verifySetupEnvSecret(candidate: string): { configured: boolean; valid: boolean } {
  const expected = String(process.env.SETUP_ADMIN_PASSWORD || process.env.SEED_ADMIN_PASSWORD || '').trim();
  if (!expected) return { configured: false, valid: false };
  const candBuf = crypto.createHash('sha256').update(String(candidate || ''), 'utf8').digest();
  const expBuf = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return { configured: true, valid: crypto.timingSafeEqual(candBuf, expBuf) };
}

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

async function verifyGeneralManagerCredentials(
  executor: ReturnType<typeof createPgExecutor>,
  usernameRaw: unknown,
  passwordRaw: unknown
): Promise<AuthSession> {
  const uname = normalizeLoginUsername(usernameRaw || 'admin') || 'admin';
  const pwd = String(passwordRaw || '');
  if (!pwd) {
    throw new Error('ADMIN_VERIFY_REQUIRED: يرجى إدخال كلمة مرور المدير العام لإتمام الربط والتحويل.');
  }

  await ensureSchemaInitialized(executor);
  await ensureSeededDatabase(executor);

  const empRes = await executor.query(
    `SELECT * FROM employees WHERE LOWER(username) = $1 LIMIT 1`,
    [uname]
  );
  let row = empRes.rows[0];
  if (!row) {
    const allRes = await executor.query(`SELECT * FROM employees`);
    row = allRes.rows.find((r) => normalizeLoginUsername(r.username) === uname);
  }
  if (!row || String(row.status || 'active') !== 'active') {
    throw new Error('FORBIDDEN: حساب المدير العام غير موجود أو غير نشط.');
  }
  const empRole = String(row.role || '');
  if (empRole !== 'general_manager' && empRole !== 'developer') {
    throw new Error('FORBIDDEN: تحويل الوضع وإعدادات الربط الشامل متاح للمدير العام أو المبرمج فقط.');
  }

  const expectedHash = String(row.password_hash || '');
  const computedHash = hashPassword(pwd, String(row.salt || ''));
  const matches =
    expectedHash.length === computedHash.length &&
    crypto.timingSafeEqual(Buffer.from(computedHash, 'utf8'), Buffer.from(expectedHash, 'utf8'));

  if (!matches) {
    throw new Error('FORBIDDEN: كلمة مرور المدير العام غير صحيحة.');
  }

  const user = mapEmployeeRow(row);
  return {
    tokenHash: 'DIRECT_GM_SETUP',
    employeeId: user.id,
    username: user.username,
    role: user.role,
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    user
  };
}

export default async function handler(req: any, res: any) {
  const reqStartedMs = Date.now();
  const requestId = String(req.headers?.['x-request-id'] || '').trim() || `rid_${crypto.randomBytes(6).toString('hex')}`;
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

  try {
    const body = parseBody(req.body);
    const query = req.query || {};
    const action = String(body.action || query.action || '').trim();
    const authHeader = String(req.headers?.authorization || '');
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const token = String(body.token || bearerToken || query.token || '').trim();
    const payload = body.payload && typeof body.payload === 'object' ? { ...body.payload } : {};
    if (!payload.siteOrigin) {
      const xfProto = String(req.headers?.['x-forwarded-proto'] || 'https').split(',')[0].trim();
      const xfHost = String(req.headers?.['x-forwarded-host'] || req.headers?.host || '').split(',')[0].trim();
      if (xfHost) {
        payload.siteOrigin = `${xfProto}://${xfHost}`;
      }
    }

    const envDbConfigured = isDatabaseConfigured();
    if (action === 'pingGasUrl') {
      if (envDbConfigured) {
        try {
          const exec = createPgExecutor();
          await ensureSchemaInitialized(exec);
          const session = await requireAuth(exec, token);
          if (String(payload.gasUrl || '').trim()) {
            requirePermission(session, 'manage_settings');
          }
        } catch (authErr: any) {
          const msg = String(authErr?.message || 'UNAUTHORIZED: يلزم تسجيل الدخول لاستخدام فحص Google Apps Script.');
          const status = /^FORBIDDEN/i.test(msg) ? 403 : 401;
          res.status(status).json({
            success: false,
            message: msg,
            data: null,
            error: /^FORBIDDEN/i.test(msg) ? 'FORBIDDEN' : 'UNAUTHORIZED'
          });
          return;
        }
      }
      const targetGasUrl = await resolveServerFallbackGasUrl(payload.gasUrl);
      const pingRes = await fetchGasServerSide(targetGasUrl, 'ping', '', {});
      res.status(200).json(pingRes);
      return;
    }

    if (action === 'gasProxy') {
      const targetAction = String(payload.action || '').trim();
      if (!targetAction) {
        res.status(200).json({ success: false, message: 'إجراء Google Apps Script مطلوب.', data: null, error: 'MISSING_ACTION' });
        return;
      }
      const requestedGasUrl = String(payload.gasUrl || '').trim();
      const effectiveToken = String(payload.token || token || '').trim();
      if (envDbConfigured) {
        try {
          const exec = createPgExecutor();
          await ensureSchemaInitialized(exec);
          const session = await requireAuth(exec, effectiveToken || token);
          if (requestedGasUrl) {
            requirePermission(session, 'manage_settings');
          }
        } catch (authErr: any) {
          const msg = String(authErr?.message || 'UNAUTHORIZED: يلزم تسجيل الدخول للوصول إلى وسيط Google Apps Script.');
          const status = /^FORBIDDEN/i.test(msg) ? 403 : 401;
          res.status(status).json({
            success: false,
            message: msg,
            data: null,
            error: /^FORBIDDEN/i.test(msg) ? 'FORBIDDEN' : 'UNAUTHORIZED'
          });
          return;
        }
      } else {
        const preAuthGasActions = new Set(['ping', 'login', 'getMe']);
        if (!effectiveToken && !preAuthGasActions.has(targetAction)) {
          res.status(401).json({
            success: false,
            message: 'UNAUTHORIZED: يلزم توكن جلسة صالح لتنفيذ هذا الإجراء عبر وسيط Apps Script.',
            data: null,
            error: 'UNAUTHORIZED'
          });
          return;
        }
        const serverGasUrl = await resolveServerFallbackGasUrl('');
        if (serverGasUrl && requestedGasUrl && requestedGasUrl !== serverGasUrl && !effectiveToken && targetAction !== 'ping') {
          res.status(403).json({
            success: false,
            message: 'FORBIDDEN: لا يمكن تجاوز رابط Apps Script المعتمد بدون جلسة مصادق عليها.',
            data: null,
            error: 'FORBIDDEN'
          });
          return;
        }
      }
      const targetGasUrl = await resolveServerFallbackGasUrl(requestedGasUrl);
      const proxyRes = await fetchGasServerSide(
        targetGasUrl,
        targetAction,
        effectiveToken,
        (payload.payload && typeof payload.payload === 'object') ? payload.payload : {}
      );
      res.status(200).json(proxyRes);
      return;
    }

    if (!envDbConfigured) {
      if (action === 'getSetupCapabilities') {
        const caps = await getSetupCapabilities();
        res.status(200).json({ success: true, message: 'OK', data: caps, error: null });
        return;
      }

      if (action === 'testDatabaseHealth') {
        res.status(200).json({
          success: true,
          message: 'متغير DATABASE_URL غير مضبوط في بيئة الخادم.',
          data: {
            connected: false,
            configured: false,
            latencyMs: 0,
            message: 'متغير DATABASE_URL غير مضبوط في بيئة الخادم (.env / Vercel Environment Variables).'
          },
          error: null
        });
        return;
      }

      if (action === 'applyUnifiedConnectionSetup') {
        try {
          const actorRole = String(payload.actorRole || '').trim();
          if (actorRole && actorRole !== 'general_manager' && actorRole !== 'developer') {
            res.status(403).json({
              success: false,
              message: 'FORBIDDEN: إعدادات الربط مخصصة للمدير العام فقط.',
              data: null,
              error: 'FORBIDDEN'
            });
            return;
          }

          let verifiedExecutor: ReturnType<typeof createPgExecutor> | undefined;
          let verifiedSession: AuthSession | undefined;
          const confirmPwd = String(payload.adminPassword || '').trim();
          const inputDbUrl = String(payload.databaseUrl || '').trim();
          const envSecretCheck = verifySetupEnvSecret(confirmPwd);
          if (!confirmPwd) {
            res.status(403).json({
              success: false,
              message: 'ADMIN_VERIFY_REQUIRED: يرجى إدخال كلمة مرور المدير العام لتأكيد الربط، أو ضبط DATABASE_URL في إعدادات البيئة.',
              data: null,
              error: 'ADMIN_VERIFY_REQUIRED'
            });
            return;
          }
          if (inputDbUrl && /^postgres(ql)?:\/\//i.test(inputDbUrl)) {
            await testDatabaseConnection(inputDbUrl);
            await resetPoolForReconfig(inputDbUrl);
            verifiedExecutor = createPgExecutor();
            verifiedSession = await verifyGeneralManagerCredentials(
              verifiedExecutor,
              payload.adminUsername || 'admin',
              confirmPwd
            );
          } else if (!envSecretCheck.configured || !envSecretCheck.valid) {
            res.status(403).json({
              success: false,
              message: !envSecretCheck.configured
                ? 'FORBIDDEN: يرجى إدخال رابط DATABASE_URL للتحقق من حساب المدير العام أو ضبط SETUP_ADMIN_PASSWORD في متغيرات بيئة الخادم.'
                : 'FORBIDDEN: كلمة مرور المدير العام غير صحيحة.',
              data: null,
              error: 'FORBIDDEN'
            });
            return;
          }

          const result = await applyUnifiedConnectionSetup({
            executor: verifiedExecutor,
            session: verifiedSession,
            payload,
            wasDatabaseConfiguredBeforeRequest: false,
            ensureSeededFn: ensureSeededDatabase,
            logActivityFn: async (exec, actor, act, target, targetId, details) => {
              await logActivity(exec, actor, act, target, targetId, details);
            }
          });
          res.status(200).json({
            success: true,
            message: result.message || 'تم حفظ الإعدادات وتثبيتها في الكود الأساسي بنجاح.',
            data: result,
            error: null
          });
          return;
        } catch (err: any) {
          const msg = String(err?.message || 'تعذر حفظ إعدادات الربط.');
          res.status(200).json({
            success: false,
            message: msg,
            data: null,
            error: msg
          });
          return;
        }
      }

      res.status(503).json({
        success: false,
        message: 'قاعدة البيانات السحابية (Neon PostgreSQL) غير مهيأة بعد على الخادم. أضف متغير DATABASE_URL في إعدادات البيئة (Vercel Environment Variables) أو أدخلها في إعدادات الربط مع كلمة مرور المدير.',
        data: null,
        error: 'DATABASE_UNCONFIGURED'
      });
      return;
    }

    const executor = createPgExecutor();
    const result = await dispatchCrmRequest(executor, { action, token, payload });

    // Allow Settings page in Sandbox/GAS mode to read non-secret capabilities (e.g. whether DATABASE_URL is already set in Vercel)
    if (
      action === 'getSetupCapabilities' &&
      !result.success &&
      /^UNAUTHORIZED/i.test(String(result.error || result.message || ''))
    ) {
      const caps = await getSetupCapabilities(executor);
      res.status(200).json({ success: true, message: 'OK', data: caps, error: null });
      return;
    }

    // Allow General Manager switching back from Sandbox/GAS mode into Neon mode via verified GM credentials
    if (
      action === 'applyUnifiedConnectionSetup' &&
      !result.success &&
      /^UNAUTHORIZED/i.test(String(result.error || result.message || ''))
    ) {
      const confirmPwd = String(payload.adminPassword || '').trim();
      if (!confirmPwd) {
        res.status(200).json({
          success: false,
          message: 'ADMIN_VERIFY_REQUIRED: أنت حاليًا في وضع المعاينة أو Apps Script — أدخل كلمة مرور المدير العام لتأكيد التحويل إلى Neon PostgreSQL.',
          data: null,
          error: 'ADMIN_VERIFY_REQUIRED'
        });
        return;
      }
      try {
        const gmSession = await verifyGeneralManagerCredentials(
          executor,
          payload.adminUsername || 'admin',
          confirmPwd
        );
        const setupData = await applyUnifiedConnectionSetup({
          executor,
          session: gmSession,
          payload,
          ensureSeededFn: ensureSeededDatabase,
          logActivityFn: async (exec, actor, act, target, targetId, details) => {
            await logActivity(exec, actor, act, target, targetId, details);
          }
        });
        res.status(200).json({
          success: true,
          message: setupData.message || 'تم التحويل والربط بقاعدة البيانات السحابية Neon PostgreSQL بنجاح.',
          data: setupData,
          error: null
        });
        return;
      } catch (verifyErr: any) {
        const vMsg = String(verifyErr?.message || 'تعذر التحقق من بيانات المدير العام.');
        res.status(200).json({
          success: false,
          message: vMsg,
          data: null,
          error: vMsg
        });
        return;
      }
    }

    const elapsedMs = Math.max(1, Date.now() - reqStartedMs);
    if (action && action !== 'getApiRequestMonitor' && action !== 'getDeveloperControlCenter' && action !== 'getDeltaSync') {
      void recordApiRequestMetric(executor, {
        requestId,
        correlationId,
        direction: 'inbound',
        endpoint: `/api/crm?action=${action}`,
        method: String(req.method || 'POST'),
        statusCode: result.success ? 200 : (/^UNAUTHORIZED/i.test(String(result.error || '')) ? 401 : (/^FORBIDDEN/i.test(String(result.error || '')) ? 403 : 400)),
        durationMs: elapsedMs,
        errorMessage: result.success ? '' : String(result.message || result.error || '')
      });
    }
    res.status(200).json(result);
  } catch (err: any) {
    console.error('Unhandled /api/crm error:', err);
    void recordApiRequestMetric(null, {
      requestId,
      correlationId,
      direction: 'inbound',
      endpoint: '/api/crm',
      method: String(req.method || 'POST'),
      statusCode: 500,
      durationMs: Math.max(1, Date.now() - reqStartedMs),
      errorMessage: String(err?.message || 'INTERNAL_SERVER_ERROR')
    });
    if (!res.headersSent) {
      res.status(500).json({
        success: false,
        message: `حدث خطأ في خادم قاعدة البيانات السحابية: ${String(err?.message || 'INTERNAL_SERVER_ERROR')}`,
        data: null,
        error: 'SERVER_ERROR'
      });
    }
  }
}
