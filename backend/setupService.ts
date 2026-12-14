import type { AuthSession } from './auth.js';
import { crmCore, requirePermission } from './auth.js';
import {
  applyInMemoryServerConfig,
  generateSyncSecretIfEmpty,
  isCoreFilesystemWritable,
  maskDatabaseUrl,
  normalizeMode,
  normalizeRgApiBaseUrl,
  persistCoreFilesOnDisk,
  type PersistCoreFilesResult
} from './coreBinding.js';
import {
  createPgExecutor,
  ensureSchemaInitialized,
  getDatabaseProviderInfo,
  getDatabaseTransportMode,
  getDatabaseUrl,
  getDirectDatabaseUrl,
  isDatabaseConfigured,
  isSupabaseApproved,
  isSupabaseHostUrl,
  resetPoolForReconfig,
  testDatabaseConnection,
  type DatabaseTransportMode,
  type DbExecutor
} from './db.js';
import { isGatewayConfigured } from './gatewayDb.js';
import { FIXED_SERVER_CONFIG, type FixedConnectionMode } from './fixedConfig.js';
import {
  encryptServerSecret,
  ensureSyncApiSecret,
  resolveServerConfig,
  upsertServerSetting
} from './serverConfig.js';
import {
  buildVercelEnvChecklist,
  syncEnvVarsToVercel,
  type VercelEnvChecklistItem,
  type VercelEnvSyncResult
} from './vercelEnv.js';
import { postGasMirrorJson } from './syncService.js';

export interface SetupCapabilitiesResponse {
  writableCoreFiles: boolean;
  isServerless: boolean;
  databaseConfigured: boolean;
  databaseTransport: DatabaseTransportMode;
  dbProvider: string;
  dbProviderLabel: string;
  hasDatabaseUrl: boolean;
  hasDirectDatabaseUrl: boolean;
  hasGatewayUrl: boolean;
  maskedDatabaseUrl: string;
  mode: FixedConnectionMode;
  gasWebAppUrl: string;
  rgApiBaseUrl: string;
  hasRgToken: boolean;
  hasSyncSecret: boolean;
  hasEnvGasUrl: boolean;
  hasEnvDatabaseUrl: boolean;
  hasVercelToken: boolean;
  hasVercelProjectId: boolean;
  hasVercelDeployHook: boolean;
  vercelProjectUrl: string;
  updatedAt: string;
  updatedBy: string;
}

export async function getSetupCapabilities(
  executor?: DbExecutor,
  rootDir: string = process.cwd()
): Promise<SetupCapabilitiesResponse> {
  const writableCoreFiles = isCoreFilesystemWritable(rootDir);
  const dbUrl = getDatabaseUrl();
  const gwConfigured = isGatewayConfigured();
  const resolved = executor
    ? await resolveServerConfig(executor).catch(() => null)
    : null;

  const mode =
    (resolved?.mode) ||
    normalizeMode(FIXED_SERVER_CONFIG.mode || process.env.CONNECTION_MODE) ||
    (isDatabaseConfigured() ? (isSupabaseHostUrl(dbUrl) ? 'supabase' : 'neon') : ((process.env.GAS_WEBAPP_URL || FIXED_SERVER_CONFIG.gasWebAppUrl) ? 'gas' : 'sandbox'));

  const gasWebAppUrl =
    (resolved?.gasWebAppUrl) ||
    String(process.env.GAS_WEBAPP_URL || FIXED_SERVER_CONFIG.gasWebAppUrl || '').trim();

  const rgApiBaseUrl = normalizeRgApiBaseUrl(
    resolved?.rgApiBaseUrl || process.env.RG_API_BASE_URL || FIXED_SERVER_CONFIG.rgApiBaseUrl
  );

  const hasRgToken = Boolean(resolved?.rgToken || process.env.RG_TOKEN || FIXED_SERVER_CONFIG.rgToken);
  const hasSyncSecret = Boolean(resolved?.syncApiSecret || process.env.SYNC_API_SECRET || FIXED_SERVER_CONFIG.syncApiSecret);
  const vercelHost = String(process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || '')
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '')
    .trim();

  const providerInfo = getDatabaseProviderInfo(dbUrl);
  const directDbUrl = getDirectDatabaseUrl();
  return {
    writableCoreFiles,
    isServerless: process.env.VERCEL === '1' || Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME),
    databaseConfigured: isDatabaseConfigured(),
    databaseTransport: getDatabaseTransportMode(),
    dbProvider: providerInfo.provider,
    dbProviderLabel: providerInfo.label,
    hasDatabaseUrl: Boolean(dbUrl),
    hasDirectDatabaseUrl: Boolean(directDbUrl && directDbUrl !== dbUrl),
    hasGatewayUrl: gwConfigured,
    maskedDatabaseUrl: dbUrl
      ? maskDatabaseUrl(dbUrl)
      : (gwConfigured ? 'HTTPS Gateway -> Local PostgreSQL (Windows)' : ''),
    mode,
    gasWebAppUrl,
    rgApiBaseUrl,
    hasRgToken,
    hasSyncSecret,
    hasEnvGasUrl: Boolean(String(process.env.GAS_WEBAPP_URL || '').trim()),
    hasEnvDatabaseUrl: Boolean(String(process.env.DATABASE_URL || process.env.NEON_DATABASE_URL || process.env.POSTGRES_URL || '').trim()),
    hasVercelToken: Boolean(String(process.env.VERCEL_TOKEN || '').trim()),
    hasVercelProjectId: Boolean(String(process.env.VERCEL_PROJECT_ID || '').trim()),
    hasVercelDeployHook: Boolean(String(process.env.VERCEL_DEPLOY_HOOK_URL || '').trim()),
    vercelProjectUrl: vercelHost ? `https://${vercelHost}` : '',
    updatedAt: FIXED_SERVER_CONFIG.updatedAt || '',
    updatedBy: FIXED_SERVER_CONFIG.updatedBy || ''
  };
}

export interface UnifiedSetupOptions {
  executor?: DbExecutor;
  session?: AuthSession;
  payload?: Record<string, any>;
  rootDir?: string;
  skipLiveDbTest?: boolean;
  wasDatabaseConfiguredBeforeRequest?: boolean;
  fetchFn?: typeof fetch;
  ensureSeededFn?: (exec: DbExecutor) => Promise<void>;
  logActivityFn?: (exec: DbExecutor, actor: any, action: string, target: string, targetId: string, details: string) => Promise<void>;
}

function str(v: unknown, fallback = ''): string {
  if (v === null || v === undefined) return fallback;
  return String(v).trim();
}

export async function applyUnifiedConnectionSetup(opts: UnifiedSetupOptions) {
  const payload = opts.payload && typeof opts.payload === 'object' ? opts.payload : {};
  const rootDir = opts.rootDir || process.cwd();
  const fetchFn = opts.fetchFn || fetch;
  const hadEnvGasUrlBefore = str(process.env.GAS_WEBAPP_URL);
  const hadEnvModeBefore = normalizeMode(process.env.CONNECTION_MODE);

  if (opts.session) {
    requirePermission(opts.session, 'manage_settings');
  }

  let mode = normalizeMode(payload.mode);
  if (!mode) {
    if (str(payload.databaseUrl) || isDatabaseConfigured()) {
      mode = isSupabaseHostUrl(str(payload.databaseUrl) || getDatabaseUrl()) ? 'supabase' : 'neon';
    } else if (str(payload.gasWebAppUrl || payload.gasUrl)) mode = 'gas';
    else mode = 'sandbox';
  }

  let gasUrl = str(payload.gasWebAppUrl ?? payload.gasUrl ?? '');
  if (gasUrl) {
    if (crmCore && typeof crmCore.validateGasUrl === 'function') {
      const check = crmCore.validateGasUrl(gasUrl);
      if (!check.valid) {
        throw new Error(`VALIDATION_ERROR: ${check.message}`);
      }
      gasUrl = check.normalized;
    }
  } else if (payload.keepExistingGasUrl !== false && mode !== 'sandbox') {
    const existingCfg = opts.executor ? await resolveServerConfig(opts.executor).catch(() => null) : null;
    gasUrl = existingCfg?.gasWebAppUrl || String(process.env.GAS_WEBAPP_URL || FIXED_SERVER_CONFIG.gasWebAppUrl || '').trim();
  }

  if (mode === 'gas' && !gasUrl) {
    throw new Error('VALIDATION_ERROR: يرجى إدخال رابط Google Apps Script Web App (/exec) لتفعيل وضع Google Apps Script.');
  }

  const inputDbUrl = str(payload.databaseUrl);
  if (inputDbUrl && !/^postgres(ql)?:\/\//i.test(inputDbUrl)) {
    throw new Error('VALIDATION_ERROR: رابط قاعدة بيانات PostgreSQL غير صالح — يجب أن يبدأ بـ postgresql:// أو postgres://.');
  }
  if (inputDbUrl && /(\[|%5B)(?:YOUR-DATABASE-PASSWORD|YOUR_PASSWORD|PASSWORD)(\]|%5D)/i.test(inputDbUrl)) {
    throw new Error('VALIDATION_ERROR: يرجى استبدال [YOUR-DATABASE-PASSWORD] بكلمة مرور قاعدة البيانات الفعلية (مع ترميز الرموز الخاصة عبر percent-encoding إن وُجدت).');
  }
  const existingDbUrl = getDatabaseUrl();
  const nextDbUrl = payload.clearDatabaseUrl === true
    ? ''
    : (inputDbUrl || existingDbUrl);

  if (isSupabaseHostUrl(nextDbUrl) && mode === 'neon') {
    mode = 'supabase';
  }

  if ((mode === 'neon' || mode === 'supabase') && !nextDbUrl && !isGatewayConfigured()) {
    throw new Error('VALIDATION_ERROR: يرجى إدخال رابط قاعدة بيانات PostgreSQL (DATABASE_URL) أو ضبط بوابة PostgreSQL (DB_GATEWAY_URL).');
  }

  const existingServerCfg = opts.executor ? await resolveServerConfig(opts.executor).catch(() => null) : null;

  const inputRgToken = str(payload.rgToken ?? payload.token ?? '').replace(/^Bearer\s+/i, '');
  const nextRgToken = payload.clearRgToken === true
    ? ''
    : (inputRgToken || existingServerCfg?.rgToken || String(process.env.RG_TOKEN || FIXED_SERVER_CONFIG.rgToken || '').replace(/^Bearer\s+/i, '').trim());

  const rawInputBaseUrl = str(payload.rgApiBaseUrl);
  const nextBaseUrl = normalizeRgApiBaseUrl(
    rawInputBaseUrl || existingServerCfg?.rgApiBaseUrl || process.env.RG_API_BASE_URL || FIXED_SERVER_CONFIG.rgApiBaseUrl
  );

  const inputSyncSecret = str(payload.syncApiSecret);
  let nextSyncSecret = inputSyncSecret || existingServerCfg?.syncApiSecret || String(process.env.SYNC_API_SECRET || FIXED_SERVER_CONFIG.syncApiSecret || '').trim();

  const actorName = opts.session?.user?.name || str(payload.actorName, 'المدير العام');
  const actorObj = opts.session?.user || { id: 'EMP_ADMIN', name: actorName, role: 'general_manager' };
  const nowIso = new Date().toISOString();

  let activeExecutor: DbExecutor | undefined = opts.executor;
  let databaseConnected = false;

  // Test & bind PostgreSQL (direct or HTTPS Gateway) when mode is PostgreSQL ('supabase' or 'neon') or a new databaseUrl was explicitly provided
  if ((mode === 'neon' || mode === 'supabase' || inputDbUrl) && (nextDbUrl || isGatewayConfigured())) {
    const dbUrlChanged = Boolean(inputDbUrl && inputDbUrl !== existingDbUrl);
    if (!opts.skipLiveDbTest) {
      if (nextDbUrl) {
        if (inputDbUrl || !activeExecutor) {
          await testDatabaseConnection(nextDbUrl);
        }
        if (!activeExecutor || dbUrlChanged) {
          await resetPoolForReconfig(nextDbUrl);
          activeExecutor = createPgExecutor();
          await ensureSchemaInitialized(activeExecutor);
          if (opts.ensureSeededFn) {
            await opts.ensureSeededFn(activeExecutor);
          }
        }
      } else if (isGatewayConfigured()) {
        if (!activeExecutor) {
          activeExecutor = createPgExecutor();
        }
        await ensureSchemaInitialized(activeExecutor);
        if (opts.ensureSeededFn) {
          await opts.ensureSeededFn(activeExecutor);
        }
      }
    }
    databaseConnected = true;
  }

  if (!nextSyncSecret && activeExecutor) {
    nextSyncSecret = await ensureSyncApiSecret(activeExecutor, actorName);
  } else if (!nextSyncSecret && mode !== 'sandbox') {
    nextSyncSecret = generateSyncSecretIfEmpty('');
  }

  // Save settings inside Neon PostgreSQL (if connected) so all Vercel serverless instances see them immediately
  if (activeExecutor) {
    await upsertServerSetting(activeExecutor, 'connection_mode', mode, actorName);
    await upsertServerSetting(activeExecutor, 'gas_webapp_url', mode === 'sandbox' ? '' : gasUrl, actorName);
    await upsertServerSetting(activeExecutor, 'rg_api_base_url', nextBaseUrl, actorName);
    if (nextRgToken) {
      await upsertServerSetting(activeExecutor, 'rg_token_enc', encryptServerSecret(nextRgToken), actorName);
    }
    if (nextSyncSecret) {
      await upsertServerSetting(activeExecutor, 'sync_api_secret_enc', encryptServerSecret(nextSyncSecret), actorName);
    }
  }

  const explicitOrigin = str(payload.siteOrigin).replace(/\/+$/, '');
  const vercelHost = str(process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL).replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const rawOrigin = (explicitOrigin && /^https?:\/\//i.test(explicitOrigin)) ? explicitOrigin : (vercelHost ? `https://${vercelHost}` : '');
  const isPgPrimaryMode = mode === 'neon' || mode === 'supabase';
  const neonSyncUrl = isPgPrimaryMode && rawOrigin
    ? `${rawOrigin}/api/sync`
    : '';

  let autoBoundGas = false;
  let autoBindNote = '';
  if (gasUrl && mode !== 'sandbox') {
    try {
      const callRes = await postGasMirrorJson(
        gasUrl,
        {
          action: 'autoBindFromServer',
          payload: {
            syncSecret: nextSyncSecret,
            neonSyncUrl,
            rgToken: nextRgToken,
            autoEveryMinute: isPgPrimaryMode
          }
        },
        fetchFn,
        8000
      );
      const parsed = callRes.parsed;
      if (callRes.httpOk && parsed && parsed.success) {
        autoBoundGas = true;
      } else {
        autoBindNote = str(callRes.errorMessage || parsed?.message || `HTTP ${callRes.statusCode}`);
      }
    } catch (err: any) {
      autoBindNote = str(err?.message || 'NETWORK');
    }
  }

  const fixedCfgToWrite = {
    mode,
    databaseUrl: nextDbUrl,
    gasWebAppUrl: mode === 'sandbox' ? '' : gasUrl,
    rgToken: nextRgToken,
    rgApiBaseUrl: nextBaseUrl,
    syncApiSecret: nextSyncSecret,
    updatedAt: nowIso,
    updatedBy: actorName
  };

  let persistResult: PersistCoreFilesResult;
  if (payload.persistCoreFiles !== false) {
    persistResult = persistCoreFilesOnDisk(rootDir, fixedCfgToWrite, { updateInMemory: true });
  } else {
    applyInMemoryServerConfig(fixedCfgToWrite);
    persistResult = {
      writable: isCoreFilesystemWritable(rootDir),
      readOnlyFilesystem: false,
      updatedFiles: [],
      generatedConfigJs: ''
    };
  }

  let vercelSync: VercelEnvSyncResult = {
    attempted: false,
    configured: Boolean(str(payload.vercelToken || process.env.VERCEL_TOKEN) && str(payload.vercelProjectId || process.env.VERCEL_PROJECT_ID)),
    synced: false,
    syncedKeys: [],
    redeployTriggered: false,
    projectId: str(payload.vercelProjectId || process.env.VERCEL_PROJECT_ID),
    error: null
  };

  const inputDirectDbUrl = str(payload.directDatabaseUrl);
  const inputPgProvider = str(
    payload.pgProvider ||
    (/supabase\.(?:co|com)/i.test(nextDbUrl)
      ? 'supabase'
      : (/layerbase\.dev|layerbase\.com/i.test(nextDbUrl) ? 'layerbase' : (mode === 'supabase' ? 'supabase' : process.env.PG_PROVIDER)))
  );
  const nextDirectDbUrl = inputDirectDbUrl || str(process.env.DIRECT_DATABASE_URL);

  if (payload.syncToVercel !== false) {
    vercelSync = await syncEnvVarsToVercel(
      {
        mode,
        gasWebAppUrl: mode === 'sandbox' ? '' : gasUrl,
        databaseUrl: nextDbUrl,
        directDatabaseUrl: nextDirectDbUrl,
        pgProvider: inputPgProvider,
        rgToken: nextRgToken,
        rgApiBaseUrl: nextBaseUrl,
        syncApiSecret: nextSyncSecret,
        vercelToken: str(payload.vercelToken),
        vercelProjectId: str(payload.vercelProjectId),
        vercelTeamId: str(payload.vercelTeamId),
        vercelDeployHookUrl: str(payload.vercelDeployHookUrl),
        triggerDeploy: payload.vercelTriggerDeploy !== false,
        includeDatabaseUrl: isPgPrimaryMode
      },
      fetchFn
    );
  }

  if (activeExecutor && opts.logActivityFn) {
    await opts.logActivityFn(
      activeExecutor,
      actorObj,
      'تحديث الوضع والربط الشامل',
      'Settings',
      'unified_setup',
      `الوضع: ${mode} | قاعدة البيانات: ${databaseConnected ? 'متصلة' : 'غير مستخدمة'} | الكود الأساسي: ${persistResult.updatedFiles.length ? persistResult.updatedFiles.join(', ') : 'قاعدة البيانات فقط'}${vercelSync.synced ? ` | Vercel: ${vercelSync.syncedKeys.join(', ')}` : ''}`
    ).catch(() => undefined);
  }

  const isServerlessEnv = process.env.VERCEL === '1' || Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  const hadDbBeforeCall = opts.wasDatabaseConfiguredBeforeRequest ?? isDatabaseConfigured();
  const vercelSyncedGas = vercelSync.synced && vercelSync.syncedKeys.includes('GAS_WEBAPP_URL');
  const vercelSyncedDb = vercelSync.synced && vercelSync.syncedKeys.includes('DATABASE_URL');
  const needsNeonEnv = Boolean(isPgPrimaryMode && isServerlessEnv && !hadDbBeforeCall && !vercelSyncedDb);
  const needsGasEnv = Boolean(
    mode === 'gas' &&
    isServerlessEnv &&
    !vercelSyncedGas &&
    (hadEnvGasUrlBefore !== gasUrl || hadEnvModeBefore !== 'gas')
  );
  const needsVercelEnvVar = Boolean(needsNeonEnv || needsGasEnv);

  const vercelEnvChecklist: VercelEnvChecklistItem[] = isServerlessEnv || vercelSync.configured || mode === 'gas'
    ? buildVercelEnvChecklist({
        mode,
        gasWebAppUrl: mode === 'sandbox' ? '' : gasUrl,
        databaseUrl: isPgPrimaryMode ? nextDbUrl : '',
        directDatabaseUrl: isPgPrimaryMode ? nextDirectDbUrl : '',
        pgProvider: inputPgProvider,
        rgToken: nextRgToken,
        syncApiSecret: nextSyncSecret
      })
    : [];

  const targetDbInfo = getDatabaseProviderInfo(nextDbUrl);
  const summaryParts: string[] = [];
  if (isPgPrimaryMode) {
    summaryParts.push(`تم الربط بقاعدة البيانات السحابية ${targetDbInfo.label}`);
  } else if (mode === 'gas') {
    summaryParts.push('تم التبديل إلى وضع Google Apps Script & Google Sheets عبر Vercel');
  } else {
    summaryParts.push('تم التبديل إلى وضع المعاينة المحلية (Sandbox)');
  }
  if (vercelSync.synced) {
    summaryParts.push(`وتم تحديث متغيرات بيئة Vercel تلقائيًا (${vercelSync.syncedKeys.join('، ')})${vercelSync.redeployTriggered ? ' وتشغيل إعادة النشر' : ''}`);
  } else if (persistResult.updatedFiles.length > 0) {
    summaryParts.push(`وتثبيت الإعدادات في الكود الأساسي (${persistResult.updatedFiles.join('، ')})`);
  } else if (persistResult.readOnlyFilesystem) {
    if (needsNeonEnv) {
      summaryParts.push('(تم الاتصال مؤقتًا على Vercel — لتثبيت الرابط دائمًا أضف DATABASE_URL في Vercel Environment Variables ثم أعد النشر)');
    } else if (needsGasEnv) {
      summaryParts.push('(لتثبيت رابط Apps Script لجميع المستخدمين على Vercel أضف GAS_WEBAPP_URL وCONNECTION_MODE=gas في Vercel Environment Variables)');
    } else if (activeExecutor) {
      summaryParts.push(`(الاستضافة السحابية للقراءة فقط — تم الحفظ عالميًا في ${targetDbInfo.label} لجميع المستخدمين)`);
    }
  }
  if (vercelSync.attempted && vercelSync.error) {
    summaryParts.push(`(ملاحظة Vercel: ${vercelSync.error})`);
  }
  if (autoBoundGas) {
    summaryParts.push('وربط Google Apps Script تلقائيًا');
  } else if (gasUrl && mode !== 'sandbox' && autoBindNote) {
    summaryParts.push(`(ملاحظة Apps Script: ${autoBindNote})`);
  }

  return {
    saved: true,
    mode,
    databaseConnected,
    databaseTransport: getDatabaseTransportMode(),
    hasDatabaseUrl: Boolean(nextDbUrl),
    hasGatewayUrl: isGatewayConfigured(),
    maskedDatabaseUrl: nextDbUrl
      ? maskDatabaseUrl(nextDbUrl)
      : (isGatewayConfigured() ? 'HTTPS Gateway -> Local PostgreSQL (Windows)' : ''),
    gasWebAppUrl: mode === 'sandbox' ? '' : gasUrl,
    rgApiBaseUrl: nextBaseUrl,
    neonSyncUrl,
    hasRgToken: Boolean(nextRgToken),
    hasDirectToken: Boolean(nextRgToken),
    hasSyncSecret: Boolean(nextSyncSecret),
    autoBoundGas,
    coreFilesUpdated: persistResult.updatedFiles.length > 0,
    updatedFiles: persistResult.updatedFiles,
    readOnlyFilesystem: persistResult.readOnlyFilesystem,
    needsVercelEnvVar,
    vercelSync,
    vercelEnvChecklist,
    generatedConfigJs: persistResult.generatedConfigJs,
    message: summaryParts.join(' ')
  };
}
