import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { DbExecutor } from './db.js';

export const ALLOWED_STORAGE_BUCKETS = [
  'knowledge-attachments',
  'draft-attachments',
  'followup-attachments',
  'avatars',
  'personal-documents'
] as const;

export type StorageBucketName = typeof ALLOWED_STORAGE_BUCKETS[number];

export const ALLOWED_UPLOAD_MIME_TYPES = new Set<string>([
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
]);

const MAX_GENERAL_FILE_BYTES = 25 * 1024 * 1024; // 25 MB
const MAX_AVATAR_FILE_BYTES = 5 * 1024 * 1024;   // 5 MB

export interface SupabaseEnvConfig {
  url: string;
  anonKey: string;
  serviceRoleKey: string;
  defaultBucket: string;
  configured: boolean;
  hasServiceRole: boolean;
  hasAnonKey: boolean;
}

export function getSupabaseEnvConfig(): SupabaseEnvConfig {
  const url = String(process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const anonKey = String(process.env.SUPABASE_ANON_KEY || '').trim();
  const serviceRoleKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const defaultBucket = String(process.env.SUPABASE_STORAGE_BUCKET || 'knowledge-attachments').trim();
  const validUrl = /^https:\/\//i.test(url) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(url);

  return {
    url: validUrl ? url : '',
    anonKey,
    serviceRoleKey,
    defaultBucket,
    configured: Boolean(validUrl && (serviceRoleKey || anonKey)),
    hasServiceRole: Boolean(validUrl && serviceRoleKey),
    hasAnonKey: Boolean(validUrl && anonKey)
  };
}

let cachedAdminClient: SupabaseClient | null = null;
let cachedAdminKeySig = '';
let cachedAnonClient: SupabaseClient | null = null;
let cachedAnonKeySig = '';

function hashSig(url: string, key: string): string {
  return crypto.createHash('sha256').update(`${url}::${key}`).digest('hex').slice(0, 16);
}

export function getSupabaseAdminClient(): SupabaseClient | null {
  const cfg = getSupabaseEnvConfig();
  if (!cfg.url || !cfg.serviceRoleKey) return null;
  const sig = hashSig(cfg.url, cfg.serviceRoleKey);
  if (cachedAdminClient && cachedAdminKeySig === sig) return cachedAdminClient;
  cachedAdminClient = createClient(cfg.url, cfg.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });
  cachedAdminKeySig = sig;
  return cachedAdminClient;
}

export function getSupabaseAnonClient(): SupabaseClient | null {
  const cfg = getSupabaseEnvConfig();
  if (!cfg.url || !cfg.anonKey) return null;
  const sig = hashSig(cfg.url, cfg.anonKey);
  if (cachedAnonClient && cachedAnonKeySig === sig) return cachedAnonClient;
  cachedAnonClient = createClient(cfg.url, cfg.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });
  cachedAnonKeySig = sig;
  return cachedAnonClient;
}

export function resetSupabaseClientsForTesting(): void {
  cachedAdminClient = null;
  cachedAdminKeySig = '';
  cachedAnonClient = null;
  cachedAnonKeySig = '';
}

export function sanitizeStoragePath(rawPath: string): string {
  const normalized = String(rawPath || '')
    .replace(/\\/g, '/')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/^\/+/, '')
    .trim();

  if (!normalized) {
    throw new Error('VALIDATION_ERROR: مسار الملف غير صالح أو فارغ.');
  }
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0 || segments.some((s) => s === '.' || s === '..')) {
    throw new Error('VALIDATION_ERROR: مسار الملف غير آمن (تم رفض الانتقال بين المجلدات).');
  }
  const safeSegments = segments.map((s) =>
    s.replace(/[^a-zA-Z0-9._\-\u0600-\u06FF]/g, '_').slice(0, 120)
  );
  return safeSegments.join('/');
}

export function validateStorageUpload(input: {
  bucket: string;
  fileName: string;
  mimeType: string;
  byteSize: number;
}): { bucket: StorageBucketName; safeName: string; mimeType: string; byteSize: number } {
  const bucket = String(input.bucket || '').trim() as StorageBucketName;
  if (!(ALLOWED_STORAGE_BUCKETS as readonly string[]).includes(bucket)) {
    throw new Error(`VALIDATION_ERROR: حاوية التخزين غير مسموح بها (${bucket}).`);
  }
  const mimeType = String(input.mimeType || '').trim().toLowerCase();
  if (!ALLOWED_UPLOAD_MIME_TYPES.has(mimeType)) {
    throw new Error(`VALIDATION_ERROR: نوع الملف غير مدعوم (${mimeType || 'unknown'}).`);
  }
  const byteSize = Math.floor(Number(input.byteSize || 0));
  if (!Number.isFinite(byteSize) || byteSize <= 0) {
    throw new Error('VALIDATION_ERROR: حجم الملف غير صالح.');
  }
  const limit = bucket === 'avatars' ? MAX_AVATAR_FILE_BYTES : MAX_GENERAL_FILE_BYTES;
  if (byteSize > limit) {
    const mbLimit = Math.round(limit / (1024 * 1024));
    throw new Error(`VALIDATION_ERROR: حجم الملف يتجاوز الحد المسموح (${mbLimit}MB).`);
  }
  const rawName = String(input.fileName || 'file').split(/[\\/]/).pop() || 'file';
  const safeName = rawName.replace(/[^a-zA-Z0-9._\-\u0600-\u06FF]/g, '_').slice(0, 140) || 'file';
  return { bucket, safeName, mimeType, byteSize };
}

export async function verifySupabaseAccessToken(accessToken: string): Promise<{
  id: string;
  email: string;
  userMetadata: Record<string, any>;
} | null> {
  const token = String(accessToken || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;
  const client = getSupabaseAdminClient() || getSupabaseAnonClient();
  if (!client) return null;

  const { data, error } = await client.auth.getUser(token);
  if (error || !data?.user) return null;
  return {
    id: data.user.id,
    email: String(data.user.email || '').trim(),
    userMetadata: (data.user.user_metadata && typeof data.user.user_metadata === 'object')
      ? data.user.user_metadata
      : {}
  };
}

export async function syncSupabaseProfile(
  executor: DbExecutor,
  authUser: { id: string; email: string; fullName?: string; avatarUrl?: string },
  employeeId?: string | null
): Promise<void> {
  const profileId = `PRF_${authUser.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 20).toUpperCase()}`;
  await executor.query(
    `INSERT INTO profiles (id, auth_user_id, employee_id, full_name, email, avatar_url, status, last_seen_at, updated_at)
     VALUES ($1, $2::uuid, $3, $4, $5, $6, 'active', NOW(), NOW())
     ON CONFLICT (auth_user_id) DO UPDATE SET
       employee_id = COALESCE(EXCLUDED.employee_id, profiles.employee_id),
       full_name = COALESCE(NULLIF(EXCLUDED.full_name, ''), profiles.full_name),
       email = COALESCE(NULLIF(EXCLUDED.email, ''), profiles.email),
       avatar_url = COALESCE(NULLIF(EXCLUDED.avatar_url, ''), profiles.avatar_url),
       last_seen_at = NOW(),
       updated_at = NOW()`,
    [
      profileId,
      authUser.id,
      employeeId || null,
      String(authUser.fullName || '').trim(),
      String(authUser.email || '').trim(),
      String(authUser.avatarUrl || '').trim()
    ]
  );
}

export async function uploadStorageObject(
  executor: DbExecutor,
  input: {
    bucket: string;
    fileName: string;
    mimeType: string;
    base64Content: string;
    folderPrefix?: string;
    entityType?: string;
    entityId?: string;
    uploadedBy: string;
  }
) {
  const client = getSupabaseAdminClient();
  if (!client) {
    throw new Error('SUPABASE_UNCONFIGURED: يجب ضبط SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY لرفع الملفات إلى Supabase Storage.');
  }
  const cleanB64 = String(input.base64Content || '').replace(/^data:[^;]+;base64,/i, '').trim();
  const buffer = Buffer.from(cleanB64, 'base64');
  const validated = validateStorageUpload({
    bucket: input.bucket,
    fileName: input.fileName,
    mimeType: input.mimeType,
    byteSize: buffer.byteLength
  });

  const prefix = input.folderPrefix ? sanitizeStoragePath(input.folderPrefix) : 'uploads';
  const storagePath = sanitizeStoragePath(
    `${prefix}/${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}_${validated.safeName}`
  );
  const checksum = crypto.createHash('sha256').update(buffer).digest('hex');

  const { error } = await client.storage
    .from(validated.bucket)
    .upload(storagePath, buffer, { contentType: validated.mimeType, upsert: false });
  if (error) {
    throw new Error(`STORAGE_UPLOAD_FAILED: ${String(error.message || 'Upload failed').slice(0, 200)}`);
  }

  const fileId = `FILE_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const isPublic = validated.bucket === 'avatars';
  await executor.query(
    `INSERT INTO storage_files (
       id, bucket, storage_path, file_name, mime_type, file_size,
       entity_type, entity_id, uploaded_by, is_public, checksum_sha256, created_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW())`,
    [
      fileId,
      validated.bucket,
      storagePath,
      validated.safeName,
      validated.mimeType,
      validated.byteSize,
      String(input.entityType || '').trim(),
      String(input.entityId || '').trim(),
      String(input.uploadedBy || '').trim(),
      isPublic,
      checksum
    ]
  );

  return {
    id: fileId,
    bucket: validated.bucket,
    storagePath,
    fileName: validated.safeName,
    mimeType: validated.mimeType,
    fileSize: validated.byteSize,
    checksumSha256: checksum,
    isPublic
  };
}

export async function createSignedStorageUrl(bucket: string, storagePath: string, expiresInSec = 900) {
  const client = getSupabaseAdminClient();
  if (!client) {
    throw new Error('SUPABASE_UNCONFIGURED: Supabase Storage غير مهيأ.');
  }
  if (!(ALLOWED_STORAGE_BUCKETS as readonly string[]).includes(bucket)) {
    throw new Error('VALIDATION_ERROR: حاوية التخزين غير صالحة.');
  }
  const safePath = sanitizeStoragePath(storagePath);
  const ttl = Math.max(60, Math.min(86400, Math.floor(Number(expiresInSec) || 900)));
  const { data, error } = await client.storage.from(bucket).createSignedUrl(safePath, ttl);
  if (error || !data?.signedUrl) {
    throw new Error(`STORAGE_SIGN_FAILED: ${String(error?.message || 'Unable to sign URL').slice(0, 160)}`);
  }
  return { signedUrl: data.signedUrl, expiresInSec: ttl };
}

export async function deleteStorageObject(executor: DbExecutor, fileId: string, actorId: string) {
  const client = getSupabaseAdminClient();
  if (!client) {
    throw new Error('SUPABASE_UNCONFIGURED: Supabase Storage غير مهيأ.');
  }
  const res = await executor.query<any>(
    `SELECT * FROM storage_files WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
    [String(fileId || '').trim()]
  );
  const row = res.rows?.[0];
  if (!row) throw new Error('NOT_FOUND: الملف غير موجود.');

  // Guard: refuse to orphan active knowledge_attachments rows
  const relRes = await executor.query<any>(
    `SELECT COUNT(*)::int AS cnt FROM knowledge_attachments WHERE storage_file_id = $1`,
    [row.id]
  ).catch(() => ({ rows: [{ cnt: 0 }] }));
  if (Number(relRes.rows?.[0]?.cnt || 0) > 0) {
    throw new Error('CONFLICT_STALE_DATA: الملف مرتبط بمادة في مركز المعرفة — احذف الارتباط أولاً قبل حذف الملف.');
  }

  const { error } = await client.storage.from(String(row.bucket)).remove([String(row.storage_path)]);
  if (error) {
    throw new Error(`STORAGE_DELETE_FAILED: ${String(error.message || 'Delete failed').slice(0, 160)}`);
  }
  await executor.query(
    `UPDATE storage_files SET deleted_at = NOW(), uploaded_by = COALESCE(NULLIF(uploaded_by, ''), $2) WHERE id = $1`,
    [row.id, actorId]
  );
  return { deleted: true, id: row.id };
}

export async function publishSupabaseRealtimeEvent(event: {
  type: string;
  action: string;
  entityType?: string;
  entityIds?: string[];
  actorId?: string;
  seq?: number;
  at?: string;
}): Promise<boolean> {
  const client = getSupabaseAdminClient();
  if (!client) return false;
  try {
    const channel = client.channel('zeyad-ops-realtime');
    const status = await channel.send({
      type: 'broadcast',
      event: 'crm_delta',
      payload: {
        type: event.type,
        action: event.action,
        entityType: event.entityType || '',
        entityIds: Array.isArray(event.entityIds) ? event.entityIds.slice(0, 25) : [],
        actorId: event.actorId || '',
        seq: Number(event.seq || 0),
        at: event.at || new Date().toISOString()
      }
    });
    await client.removeChannel(channel).catch(() => undefined);
    return status === 'ok';
  } catch {
    return false;
  }
}

export function getSupabaseStatusDiagnostics() {
  const cfg = getSupabaseEnvConfig();
  return {
    configured: cfg.configured,
    urlHost: cfg.url ? (() => { try { return new URL(cfg.url).hostname; } catch { return ''; } })() : '',
    hasAnonKey: cfg.hasAnonKey,
    hasServiceRoleKey: cfg.hasServiceRole,
    storageBuckets: [...ALLOWED_STORAGE_BUCKETS],
    authReady: Boolean(cfg.url && (cfg.hasAnonKey || cfg.hasServiceRole)),
    storageReady: Boolean(cfg.url && cfg.hasServiceRole),
    realtimeReady: Boolean(cfg.url && (cfg.hasServiceRole || cfg.hasAnonKey))
  };
}
