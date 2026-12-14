import crypto from 'node:crypto';
import type { DbClient, DbExecutor } from './db.js';
import { getDatabaseUrl, isDatabaseConfigured, isSupabaseHostUrl } from './db.js';
import { FIXED_SERVER_CONFIG, type FixedConnectionMode } from './fixedConfig.js';
import {
  buildRentalGateEndpointUrl,
  DEFAULT_RG_API_BASE_URL,
  normalizeMode,
  normalizeRgApiBaseUrl
} from './coreBinding.js';

function resolveEffectivePostgresOrAppMode(
  dbMode: FixedConnectionMode,
  fixedMode: FixedConnectionMode,
  envMode: FixedConnectionMode,
  fallbackIfUnconfigured: FixedConnectionMode
): FixedConnectionMode {
  if (dbMode === 'sandbox' || dbMode === 'gas') return dbMode;
  if (isDatabaseConfigured()) {
    const isSupa = isSupabaseHostUrl(getDatabaseUrl());
    if (isSupa && envMode !== 'gas' && envMode !== 'sandbox') {
      return 'supabase';
    }
    return dbMode || envMode || fixedMode || (isSupa ? 'supabase' : 'neon');
  }
  return dbMode || envMode || fixedMode || fallbackIfUnconfigured;
}

export { buildRentalGateEndpointUrl, DEFAULT_RG_API_BASE_URL, normalizeRgApiBaseUrl };

export interface ResolvedServerConfig {
  mode: FixedConnectionMode;
  gasWebAppUrl: string;
  rgToken: string;
  rgApiBaseUrl: string;
  syncApiSecret: string;
  hasEnvGasUrl: boolean;
  hasEnvRgToken: boolean;
  hasEnvSyncSecret: boolean;
  hasFixedConfig: boolean;
}

const ENC_PREFIX = 'enc:v1:';

function deriveEncryptionKeyFromSeed(seed: string): Buffer {
  return crypto.createHash('sha256').update(`RG_AES_KEY::${String(seed || '').trim()}`, 'utf8').digest();
}

function getPrimaryEncryptionSeed(): string {
  return String(
    process.env.RG_ENCRYPTION_KEY ||
    process.env.DB_GATEWAY_HMAC_SECRET ||
    process.env.DATABASE_URL ||
    process.env.NEON_DATABASE_URL ||
    process.env.POSTGRES_URL ||
    FIXED_SERVER_CONFIG.databaseUrl ||
    'RENTAL_GATE_CRM_LOCAL_KEY'
  ).trim();
}

function deriveEncryptionKey(): Buffer {
  return deriveEncryptionKeyFromSeed(getPrimaryEncryptionSeed());
}

function getDecryptionCandidateSeeds(extraLegacySeeds: string[] = []): string[] {
  const rawList = [
    getPrimaryEncryptionSeed(),
    process.env.DB_GATEWAY_HMAC_SECRET,
    process.env.DATABASE_URL,
    process.env.NEON_DATABASE_URL,
    process.env.POSTGRES_URL,
    FIXED_SERVER_CONFIG.databaseUrl,
    'RENTAL_GATE_CRM_LOCAL_KEY',
    ...(Array.isArray(extraLegacySeeds) ? extraLegacySeeds : [])
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawList) {
    const clean = String(item || '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

import { normalizeAndValidateGasTarget } from './gasProxy.js';

export function hasInvisibleChars(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  return /[\u200B-\u200D\uFEFF\u00A0]/.test(raw);
}

export function hasWrappingQuotes(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.replace(/[\r\n\u200B-\u200D\uFEFF]+/g, '').trim();
  if (trimmed.length < 2) return false;
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  return (first === '"' && last === '"') || (first === "'" && last === "'");
}

export function hasInternalOrOuterWhitespace(raw: unknown, allowBearerSpace = false): boolean {
  if (typeof raw !== 'string') return false;
  if (raw !== raw.trim()) return true;
  if (/[\r\n\t\u00A0]/.test(raw)) return true;
  const checkTarget = allowBearerSpace ? raw.trim().replace(/^(?:Bearer\s+)+/i, '').trim() : raw.trim();
  return /\s/.test(checkTarget);
}

export function sanitizeSecretToken(raw: unknown): string {
  let clean = String(raw ?? '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/[\r\n]+/g, '')
    .trim();
  while (clean.length >= 2) {
    const first = clean[0];
    const last = clean[clean.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      clean = clean.slice(1, -1).trim();
    } else {
      break;
    }
  }
  return clean;
}

export function normalizeBearerToken(raw: unknown): string {
  let clean = sanitizeSecretToken(raw);
  clean = clean.replace(/^(?:Bearer\s+)+/i, '').trim();
  return sanitizeSecretToken(clean);
}

export function encryptServerSecret(plainText: string): string {
  const clean = sanitizeSecretToken(plainText);
  if (!clean) return '';
  const key = deriveEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptServerSecretWithMeta(
  storedValue: string,
  extraLegacySeeds: string[] = []
): { value: string; isEncrypted: boolean; usedPrimaryKey: boolean; usedFallbackSeed: boolean } {
  const raw = sanitizeSecretToken(storedValue);
  if (!raw) {
    return { value: '', isEncrypted: false, usedPrimaryKey: false, usedFallbackSeed: false };
  }
  if (!raw.startsWith(ENC_PREFIX)) {
    return { value: raw, isEncrypted: false, usedPrimaryKey: true, usedFallbackSeed: false };
  }
  const rest = raw.slice(ENC_PREFIX.length);
  const parts = rest.split(':');
  if (parts.length !== 3) {
    return { value: '', isEncrypted: true, usedPrimaryKey: false, usedFallbackSeed: false };
  }
  let iv: Buffer;
  let tag: Buffer;
  let encrypted: Buffer;
  try {
    iv = Buffer.from(parts[0], 'hex');
    tag = Buffer.from(parts[1], 'hex');
    encrypted = Buffer.from(parts[2], 'hex');
  } catch {
    return { value: '', isEncrypted: true, usedPrimaryKey: false, usedFallbackSeed: false };
  }

  const candidateSeeds = getDecryptionCandidateSeeds(extraLegacySeeds);
  for (let i = 0; i < candidateSeeds.length; i++) {
    try {
      const key = deriveEncryptionKeyFromSeed(candidateSeeds[i]);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
      const cleanVal = sanitizeSecretToken(decrypted.toString('utf8'));
      return {
        value: cleanVal,
        isEncrypted: true,
        usedPrimaryKey: i === 0,
        usedFallbackSeed: i > 0
      };
    } catch {
      // Try next fallback seed
    }
  }
  return { value: '', isEncrypted: true, usedPrimaryKey: false, usedFallbackSeed: false };
}

export function decryptServerSecret(storedValue: string, extraLegacySeeds: string[] = []): string {
  return decryptServerSecretWithMeta(storedValue, extraLegacySeeds).value;
}

export async function reencryptStoredSecrets(
  executor: DbExecutor,
  options: { legacySeeds?: string[]; updatedBy?: string } = {}
): Promise<{
  checkedKeys: string[];
  rotatedKeys: string[];
  alreadyPrimaryKeys: string[];
  failedKeys: string[];
}> {
  const targetKeys = ['rg_token_enc', 'sync_api_secret_enc'];
  const map = await readSettingsRows(executor, targetKeys);
  const checkedKeys: string[] = [];
  const rotatedKeys: string[] = [];
  const alreadyPrimaryKeys: string[] = [];
  const failedKeys: string[] = [];
  const updatedBy = String(options.updatedBy || 'System');

  for (const key of targetKeys) {
    const raw = sanitizeSecretToken(map[key] || '');
    if (!raw) continue;
    checkedKeys.push(key);
    const meta = decryptServerSecretWithMeta(raw, options.legacySeeds || []);
    if (!meta.value) {
      failedKeys.push(key);
      continue;
    }
    if (meta.usedPrimaryKey && meta.isEncrypted) {
      alreadyPrimaryKeys.push(key);
      continue;
    }
    const nextEnc = encryptServerSecret(meta.value);
    if (!nextEnc) {
      failedKeys.push(key);
      continue;
    }
    await upsertServerSetting(executor, key, nextEnc, updatedBy);
    rotatedKeys.push(key);
  }

  return { checkedKeys, rotatedKeys, alreadyPrimaryKeys, failedKeys };
}

async function readSettingsRows(client: DbClient, keys: string[]): Promise<Record<string, string>> {
  const res = await client.query<{ key: string; value: string }>(
    `SELECT key, value FROM settings WHERE key = ANY($1::text[])`,
    [keys]
  );
  const map: Record<string, string> = {};
  for (const row of res.rows) {
    map[String(row.key)] = String(row.value ?? '');
  }
  return map;
}

export async function upsertServerSetting(
  client: DbClient,
  key: string,
  value: string,
  updatedBy = 'System'
): Promise<void> {
  await client.query(
    `INSERT INTO settings (key, value, updated_by, updated_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [key, value, updatedBy]
  );
}

export async function ensureSyncApiSecret(executor: DbExecutor, updatedBy = 'System'): Promise<string> {
  const envSecret = sanitizeSecretToken(process.env.SYNC_API_SECRET);
  if (envSecret) return envSecret;

  const map = await readSettingsRows(executor, ['sync_api_secret_enc', 'sync_api_secret']);
  const decrypted = decryptServerSecret(map.sync_api_secret_enc || '');
  if (decrypted) return decrypted;

  const plainFallback = sanitizeSecretToken(map.sync_api_secret);
  if (plainFallback) return plainFallback;

  const fixedSecret = sanitizeSecretToken(FIXED_SERVER_CONFIG.syncApiSecret);
  if (fixedSecret) {
    await upsertServerSetting(executor, 'sync_api_secret_enc', encryptServerSecret(fixedSecret), updatedBy);
    return fixedSecret;
  }

  const generated = `rg_sync_${crypto.randomBytes(24).toString('hex')}`;
  await upsertServerSetting(executor, 'sync_api_secret_enc', encryptServerSecret(generated), updatedBy);
  return generated;
}

export interface SyncSecretDiagnostics {
  configured: boolean;
  source: 'env' | 'db_encrypted' | 'db_plain' | 'fixed_config' | 'none';
  length: number;
  hasEnvWhitespace: boolean;
  hasLeadingOrTrailingWhitespace?: boolean;
  hasNewlines?: boolean;
  hasInvisibleChars?: boolean;
  hasQuotes: boolean;
  hasWhitespace: boolean;
  envPresent?: boolean;
  envLength?: number;
  dbEncryptedPresent?: boolean;
  dbDecryptFailed?: boolean;
  dbPlainPresent?: boolean;
  fixedPresent?: boolean;
  envVsDbConflict?: boolean;
}

export interface GasAuthFlowDiagnostics {
  secret: SyncSecretDiagnostics;
  gasUrl: {
    configured: boolean;
    source: 'db' | 'env' | 'fixed_config' | 'none';
    valid: boolean;
    wasNormalized: boolean;
    validationError: string;
    host: string;
    deploymentIdHint: string;
    envPresent: boolean;
    dbPresent: boolean;
    fixedPresent: boolean;
    envVsDbConflict: boolean;
  };
  environment: {
    isVercel: boolean;
    isCloudRun: boolean;
    vercelEnv: string;
    runtimePlatform: 'vercel' | 'cloud_run' | 'node_production' | 'local';
    nodeEnv: string;
    region: string;
    hasRgEncryptionKey: boolean;
    resolvedMode: FixedConnectionMode | '';
  };
  requestContract: {
    sendMethod: string;
    sendContentType: string;
    sendLocation: string;
    gasAcceptedLocations: string[];
  };
}

export interface JwtExpiryInfo {
  isJwt: boolean;
  expired: boolean;
  expiresAt: string | null;
}

export function inspectJwtExpiryInfo(rawToken: unknown, nowMs: number = Date.now()): JwtExpiryInfo {
  const clean = normalizeBearerToken(rawToken);
  const parts = clean.split('.');
  if (parts.length !== 3 || !parts[1]) {
    return { isJwt: false, expired: false, expiresAt: null };
  }
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const jsonText = Buffer.from(padded, 'base64').toString('utf8');
    const parsed = JSON.parse(jsonText);
    const expSec = Number(parsed?.exp);
    if (!Number.isFinite(expSec) || expSec <= 0) {
      return { isJwt: true, expired: false, expiresAt: null };
    }
    const expMs = expSec * 1000;
    return {
      isJwt: true,
      expired: nowMs >= expMs,
      expiresAt: new Date(expMs).toISOString()
    };
  } catch {
    return { isJwt: false, expired: false, expiresAt: null };
  }
}

export interface RgTokenDiagnostics {
  configured: boolean;
  source: 'env' | 'db_encrypted' | 'db_plain' | 'fixed_config' | 'none';
  length: number;
  hasQuotes: boolean;
  hasWhitespace: boolean;
  hasBearerPrefix: boolean;
  expired?: boolean;
  expiresAt?: string | null;
}

function sha256DigestForCompare(val: string): string {
  return val ? crypto.createHash('sha256').update(val, 'utf8').digest('hex') : '';
}

function extractDeploymentIdHint(urlStr: string): string {
  const m = String(urlStr || '').match(/\/macros\/(?:u\/\d+\/)?s\/([^/?#]+)/i);
  if (!m || !m[1]) return '';
  const id = m[1];
  if (id.length <= 10) return `len=${id.length}`;
  return `${id.slice(0, 4)}...${id.slice(-4)} (len=${id.length})`;
}

export async function getSyncSecretDiagnostics(executor?: DbClient): Promise<SyncSecretDiagnostics> {
  const rawEnv = process.env.SYNC_API_SECRET;
  const trimmedEnv = sanitizeSecretToken(rawEnv);
  const hasEnvWhitespace = hasInternalOrOuterWhitespace(rawEnv, false);
  const envHasLeadTrail = typeof rawEnv === 'string' && rawEnv !== rawEnv.trim();
  const envHasNewlines = typeof rawEnv === 'string' && /[\r\n]/.test(rawEnv);
  const envHasInvis = hasInvisibleChars(rawEnv);

  let dbEncryptedRaw = '';
  let dbDecrypted = '';
  let dbPlainRaw = '';
  let dbPlainClean = '';
  let dbDecryptFailed = false;

  if (executor) {
    const map = await readSettingsRows(executor, ['sync_api_secret_enc', 'sync_api_secret']).catch(
      () => ({} as Record<string, string>)
    );
    dbEncryptedRaw = String(map.sync_api_secret_enc || '').trim();
    if (dbEncryptedRaw) {
      dbDecrypted = decryptServerSecret(dbEncryptedRaw);
      if (!dbDecrypted) dbDecryptFailed = true;
    }
    dbPlainRaw = String(map.sync_api_secret || '');
    dbPlainClean = sanitizeSecretToken(dbPlainRaw);
  }

  const rawFixed = FIXED_SERVER_CONFIG.syncApiSecret;
  const fixedClean = sanitizeSecretToken(rawFixed);
  const effectiveDbSecret = dbDecrypted || dbPlainClean;
  const envVsDbConflict = Boolean(
    trimmedEnv &&
    effectiveDbSecret &&
    sha256DigestForCompare(trimmedEnv) !== sha256DigestForCompare(effectiveDbSecret)
  );

  const sharedMeta = {
    envPresent: Boolean(trimmedEnv),
    envLength: trimmedEnv.length,
    dbEncryptedPresent: Boolean(dbEncryptedRaw),
    dbDecryptFailed,
    dbPlainPresent: Boolean(dbPlainClean),
    fixedPresent: Boolean(fixedClean),
    envVsDbConflict
  };

  if (trimmedEnv) {
    return {
      configured: true,
      source: 'env',
      length: trimmedEnv.length,
      hasEnvWhitespace,
      hasLeadingOrTrailingWhitespace: envHasLeadTrail,
      hasNewlines: envHasNewlines,
      hasInvisibleChars: envHasInvis,
      hasQuotes: hasWrappingQuotes(rawEnv),
      hasWhitespace: hasEnvWhitespace,
      ...sharedMeta
    };
  }

  if (dbDecrypted) {
    return {
      configured: true,
      source: 'db_encrypted',
      length: dbDecrypted.length,
      hasEnvWhitespace,
      hasLeadingOrTrailingWhitespace: false,
      hasNewlines: false,
      hasInvisibleChars: false,
      hasQuotes: false,
      hasWhitespace: /\s/.test(dbDecrypted),
      ...sharedMeta
    };
  }

  if (dbPlainClean) {
    return {
      configured: true,
      source: 'db_plain',
      length: dbPlainClean.length,
      hasEnvWhitespace,
      hasLeadingOrTrailingWhitespace: dbPlainRaw !== dbPlainRaw.trim(),
      hasNewlines: /[\r\n]/.test(dbPlainRaw),
      hasInvisibleChars: hasInvisibleChars(dbPlainRaw),
      hasQuotes: hasWrappingQuotes(dbPlainRaw),
      hasWhitespace: hasInternalOrOuterWhitespace(dbPlainRaw, false),
      ...sharedMeta
    };
  }

  if (fixedClean) {
    return {
      configured: true,
      source: 'fixed_config',
      length: fixedClean.length,
      hasEnvWhitespace,
      hasLeadingOrTrailingWhitespace: typeof rawFixed === 'string' && rawFixed !== rawFixed.trim(),
      hasNewlines: typeof rawFixed === 'string' && /[\r\n]/.test(rawFixed),
      hasInvisibleChars: hasInvisibleChars(rawFixed),
      hasQuotes: hasWrappingQuotes(rawFixed),
      hasWhitespace: hasInternalOrOuterWhitespace(rawFixed, false),
      ...sharedMeta
    };
  }

  return {
    configured: false,
    source: 'none',
    length: 0,
    hasEnvWhitespace,
    hasLeadingOrTrailingWhitespace: envHasLeadTrail,
    hasNewlines: envHasNewlines,
    hasInvisibleChars: envHasInvis,
    hasQuotes: false,
    hasWhitespace: false,
    ...sharedMeta
  };
}

export async function getGasAuthFlowDiagnostics(executor?: DbClient): Promise<GasAuthFlowDiagnostics> {
  const secret = await getSyncSecretDiagnostics(executor);
  const envGasUrl = sanitizeSecretToken(process.env.GAS_WEBAPP_URL);
  const fixedGasUrl = sanitizeSecretToken(FIXED_SERVER_CONFIG.gasWebAppUrl);
  let dbGasUrl = '';
  let dbMode: FixedConnectionMode = '';

  if (executor) {
    const map = await readSettingsRows(executor, ['connection_mode', 'gas_webapp_url']).catch(
      () => ({} as Record<string, string>)
    );
    dbMode = normalizeMode(map.connection_mode);
    dbGasUrl = sanitizeSecretToken(map.gas_webapp_url);
  }

  const gasUrlSource: 'db' | 'env' | 'fixed_config' | 'none' =
    dbMode === 'sandbox'
      ? 'none'
      : (dbGasUrl ? 'db' : (envGasUrl ? 'env' : (fixedGasUrl ? 'fixed_config' : 'none')));
  const activeUrlRaw =
    dbMode === 'sandbox' ? '' : (dbGasUrl || envGasUrl || fixedGasUrl);

  const activeCheck = activeUrlRaw ? normalizeAndValidateGasTarget(activeUrlRaw) : null;
  const normEnvUrl = envGasUrl ? normalizeAndValidateGasTarget(envGasUrl).normalized : '';
  const normDbUrl = dbGasUrl ? normalizeAndValidateGasTarget(dbGasUrl).normalized : '';
  const envVsDbUrlConflict = Boolean(normEnvUrl && normDbUrl && normEnvUrl !== normDbUrl);

  let host = '';
  if (activeCheck?.normalized) {
    try {
      host = new URL(activeCheck.normalized).hostname;
    } catch {
      host = '';
    }
  }

  return {
    secret,
    gasUrl: {
      configured: Boolean(activeUrlRaw),
      source: gasUrlSource,
      valid: Boolean(activeCheck?.valid),
      wasNormalized: Boolean(activeCheck?.valid && activeCheck.normalized !== activeUrlRaw),
      validationError: activeCheck && !activeCheck.valid ? String(activeCheck.message || 'INVALID_GAS_URL') : '',
      host,
      deploymentIdHint: extractDeploymentIdHint(activeCheck?.normalized || activeUrlRaw),
      envPresent: Boolean(envGasUrl),
      dbPresent: Boolean(dbGasUrl),
      fixedPresent: Boolean(fixedGasUrl),
      envVsDbConflict: envVsDbUrlConflict
    },
    environment: (() => {
      const vercelFlag = String(process.env.VERCEL || '').trim().toLowerCase();
      const vercelEnvRaw = String(process.env.VERCEL_ENV || '').trim();
      const kService = String(process.env.K_SERVICE || '').trim();
      const kRev = String(process.env.K_REVISION || '').trim();
      const cloudRunJob = String(process.env.CLOUD_RUN_JOB || '').trim();
      const nodeEnv = String(process.env.NODE_ENV || '').trim() || 'development';
      const isVercel = vercelFlag === '1' || vercelFlag === 'true' || Boolean(vercelEnvRaw) || Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME) || Boolean(process.env.VERCEL_URL);
      const isCloudRun = Boolean(kService || kRev || cloudRunJob);
      const runtimePlatform: 'vercel' | 'cloud_run' | 'node_production' | 'local' = isVercel
        ? 'vercel'
        : (isCloudRun ? 'cloud_run' : (nodeEnv === 'production' ? 'node_production' : 'local'));
      const resolvedEnvLabel = vercelEnvRaw || (isVercel ? 'vercel' : (isCloudRun ? 'cloud-run' : (nodeEnv === 'production' ? 'production' : 'local')));
      return {
        isVercel,
        isCloudRun,
        runtimePlatform,
        nodeEnv,
        vercelEnv: resolvedEnvLabel,
        region: String(process.env.VERCEL_REGION || process.env.CLOUD_RUN_REGION || process.env.FUNCTION_REGION || '').trim(),
        hasRgEncryptionKey: Boolean(String(process.env.RG_ENCRYPTION_KEY || '').trim()),
        resolvedMode: resolveEffectivePostgresOrAppMode(
          dbMode,
          normalizeMode(FIXED_SERVER_CONFIG.mode),
          normalizeMode(process.env.CONNECTION_MODE),
          ''
        )
      };
    })(),
    requestContract: {
      sendMethod: 'POST (manual 302 redirect follow for script.googleusercontent.com)',
      sendContentType: 'text/plain;charset=utf-8',
      sendLocation: 'JSON body.payload.syncSecret (+ correlationId)',
      gasAcceptedLocations: ['payload.syncSecret', 'body.syncSecret', 'params.syncSecret']
    }
  };
}

export async function getRgTokenDiagnostics(executor?: DbClient): Promise<RgTokenDiagnostics> {
  const rawEnv = process.env.RG_TOKEN;
  const envClean = normalizeBearerToken(rawEnv);
  const envExp = envClean ? inspectJwtExpiryInfo(envClean) : null;

  let dbEncDiag: RgTokenDiagnostics | null = null;
  let dbPlainDiag: RgTokenDiagnostics | null = null;
  if (executor) {
    const map = await readSettingsRows(executor, ['rg_token_enc', 'rg_direct_token', 'rg_token']).catch(
      () => ({} as Record<string, string>)
    );
    const decryptedRaw = decryptServerSecret(map.rg_token_enc || '');
    const decryptedClean = normalizeBearerToken(decryptedRaw);
    if (decryptedClean) {
      const exp = inspectJwtExpiryInfo(decryptedClean);
      dbEncDiag = {
        configured: true,
        source: 'db_encrypted',
        length: decryptedClean.length,
        hasQuotes: false,
        hasWhitespace: hasInternalOrOuterWhitespace(decryptedClean, false),
        hasBearerPrefix: /^(?:Bearer\s+)+/i.test(decryptedRaw),
        expired: exp.expired,
        expiresAt: exp.expiresAt
      };
    }
    const rawDbPlain = map.rg_direct_token || map.rg_token || '';
    const dbPlainClean = normalizeBearerToken(rawDbPlain);
    if (dbPlainClean) {
      const exp = inspectJwtExpiryInfo(dbPlainClean);
      dbPlainDiag = {
        configured: true,
        source: 'db_plain',
        length: dbPlainClean.length,
        hasQuotes: hasWrappingQuotes(rawDbPlain),
        hasWhitespace: hasInternalOrOuterWhitespace(rawDbPlain, true),
        hasBearerPrefix: /^(?:Bearer\s+)+/i.test(sanitizeSecretToken(rawDbPlain)),
        expired: exp.expired,
        expiresAt: exp.expiresAt
      };
    }
  }

  if (envClean) {
    // If env RG_TOKEN is expired while DB holds a valid non-expired token, report the active DB token
    if (envExp?.expired) {
      if (dbEncDiag && !dbEncDiag.expired) return dbEncDiag;
      if (dbPlainDiag && !dbPlainDiag.expired) return dbPlainDiag;
    }
    return {
      configured: true,
      source: 'env',
      length: envClean.length,
      hasQuotes: hasWrappingQuotes(rawEnv),
      hasWhitespace: hasInternalOrOuterWhitespace(rawEnv, true),
      hasBearerPrefix: /^(?:Bearer\s+)+/i.test(sanitizeSecretToken(rawEnv)),
      expired: Boolean(envExp?.expired),
      expiresAt: envExp?.expiresAt || null
    };
  }

  if (dbEncDiag) return dbEncDiag;
  if (dbPlainDiag) return dbPlainDiag;

  const rawFixed = FIXED_SERVER_CONFIG.rgToken;
  const fixedClean = normalizeBearerToken(rawFixed);
  if (fixedClean) {
    const fixedExp = inspectJwtExpiryInfo(fixedClean);
    return {
      configured: true,
      source: 'fixed_config',
      length: fixedClean.length,
      hasQuotes: hasWrappingQuotes(rawFixed),
      hasWhitespace: hasInternalOrOuterWhitespace(rawFixed, true),
      hasBearerPrefix: /^(?:Bearer\s+)+/i.test(sanitizeSecretToken(rawFixed)),
      expired: fixedExp.expired,
      expiresAt: fixedExp.expiresAt
    };
  }

  return {
    configured: false,
    source: 'none',
    length: 0,
    hasQuotes: false,
    hasWhitespace: false,
    hasBearerPrefix: false,
    expired: false,
    expiresAt: null
  };
}

export async function resolveServerConfig(executor: DbClient): Promise<ResolvedServerConfig> {
  const envGasUrl = sanitizeSecretToken(process.env.GAS_WEBAPP_URL);
  const envRgToken = normalizeBearerToken(process.env.RG_TOKEN);
  const envSyncSecret = sanitizeSecretToken(process.env.SYNC_API_SECRET);
  const rawEnvBase = sanitizeSecretToken(process.env.RG_API_BASE_URL);
  const envBaseUrl = rawEnvBase ? normalizeRgApiBaseUrl(rawEnvBase) : '';
  const envMode = normalizeMode(process.env.CONNECTION_MODE);

  const map = await readSettingsRows(executor, [
    'connection_mode',
    'gas_webapp_url',
    'rg_token_enc',
    'rg_direct_token',
    'rg_token',
    'sync_api_secret_enc',
    'sync_api_secret',
    'rg_api_base_url'
  ]).catch(() => ({} as Record<string, string>));

  const fixedGasUrl = sanitizeSecretToken(FIXED_SERVER_CONFIG.gasWebAppUrl);
  const fixedRgToken = normalizeBearerToken(FIXED_SERVER_CONFIG.rgToken);
  const fixedSyncSecret = sanitizeSecretToken(FIXED_SERVER_CONFIG.syncApiSecret);
  const rawFixedBase = sanitizeSecretToken(FIXED_SERVER_CONFIG.rgApiBaseUrl);
  const fixedBaseUrl = rawFixedBase ? normalizeRgApiBaseUrl(rawFixedBase) : '';
  const fixedMode = normalizeMode(FIXED_SERVER_CONFIG.mode);

  const dbMode = normalizeMode(map.connection_mode);
  const dbGasUrl = sanitizeSecretToken(map.gas_webapp_url);
  const dbRgToken =
    normalizeBearerToken(decryptServerSecret(map.rg_token_enc || '')) ||
    normalizeBearerToken(map.rg_direct_token) ||
    normalizeBearerToken(map.rg_token);
  const dbSyncSecret =
    decryptServerSecret(map.sync_api_secret_enc || '') || sanitizeSecretToken(map.sync_api_secret);
  const rawDbBase = sanitizeSecretToken(map.rg_api_base_url);
  const dbBaseUrl = rawDbBase ? normalizeRgApiBaseUrl(rawDbBase) : '';

  const gasWebAppUrl = dbMode === 'sandbox' ? '' : (dbGasUrl || envGasUrl || fixedGasUrl);
  const mode = resolveEffectivePostgresOrAppMode(
    dbMode,
    fixedMode,
    envMode,
    gasWebAppUrl ? 'gas' : 'sandbox'
  );

  let resolvedRgToken = envRgToken || dbRgToken || fixedRgToken;
  if (envRgToken && inspectJwtExpiryInfo(envRgToken).expired) {
    if (dbRgToken && !inspectJwtExpiryInfo(dbRgToken).expired) {
      resolvedRgToken = dbRgToken;
    } else if (fixedRgToken && !inspectJwtExpiryInfo(fixedRgToken).expired) {
      resolvedRgToken = fixedRgToken;
    }
  } else if (!envRgToken && dbRgToken && inspectJwtExpiryInfo(dbRgToken).expired && fixedRgToken && !inspectJwtExpiryInfo(fixedRgToken).expired) {
    resolvedRgToken = fixedRgToken;
  }

  return {
    mode,
    gasWebAppUrl,
    rgToken: resolvedRgToken,
    rgApiBaseUrl: normalizeRgApiBaseUrl(dbBaseUrl || envBaseUrl || fixedBaseUrl || DEFAULT_RG_API_BASE_URL),
    syncApiSecret: envSyncSecret || dbSyncSecret || fixedSyncSecret,
    hasEnvGasUrl: Boolean(envGasUrl),
    hasEnvRgToken: Boolean(envRgToken),
    hasEnvSyncSecret: Boolean(envSyncSecret),
    hasFixedConfig: Boolean(FIXED_SERVER_CONFIG.mode || FIXED_SERVER_CONFIG.databaseUrl || FIXED_SERVER_CONFIG.gasWebAppUrl)
  };
}

export async function readPublicHealthAutoBind(
  executor?: DbClient
): Promise<{ mode: FixedConnectionMode; gasWebAppUrl: string }> {
  const envGasUrl = sanitizeSecretToken(process.env.GAS_WEBAPP_URL);
  const fixedGasUrl = sanitizeSecretToken(FIXED_SERVER_CONFIG.gasWebAppUrl);
  const fixedMode = normalizeMode(FIXED_SERVER_CONFIG.mode || process.env.CONNECTION_MODE);

  let dbMode: FixedConnectionMode = '';
  let dbGasUrl = '';

  if (executor && isDatabaseConfigured()) {
    try {
      const res = await executor.query<{ key: string; value: string }>(
        `SELECT key, value FROM settings WHERE key = ANY($1::text[])`,
        [['connection_mode', 'gas_webapp_url']]
      );
      for (const row of res.rows) {
        if (row.key === 'connection_mode') dbMode = normalizeMode(row.value);
        if (row.key === 'gas_webapp_url') dbGasUrl = sanitizeSecretToken(row.value);
      }
    } catch {
      // Non-fatal fallback
    }
  }

  const resolvedGasUrl = dbMode === 'sandbox' ? '' : (dbGasUrl || envGasUrl || fixedGasUrl);
  const resolvedMode = resolveEffectivePostgresOrAppMode(
    dbMode,
    normalizeMode(FIXED_SERVER_CONFIG.mode),
    normalizeMode(process.env.CONNECTION_MODE),
    resolvedGasUrl ? 'gas' : ''
  );
  return {
    mode: resolvedMode,
    gasWebAppUrl: resolvedMode === 'sandbox' ? '' : resolvedGasUrl
  };
}
