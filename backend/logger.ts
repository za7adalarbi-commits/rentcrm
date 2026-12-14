import crypto from 'node:crypto';
import type { DbExecutor } from './db.js';

const SENSITIVE_KEYS = new Set([
  'password',
  'newPassword',
  'token',
  'rgToken',
  'syncSecret',
  'secret',
  'authorization',
  'passwordHash',
  'salt',
  'DATABASE_URL',
  'POSTGRES_URL',
  'RG_TOKEN',
  'SYNC_API_SECRET'
]);

export function redactSensitiveText(raw: unknown): string {
  const s = String(raw ?? '');
  if (!s) return '';
  return s
    .replace(/postgres(?:ql)?:\/\/[^\s"'`)<>]+/gi, '[REDACTED_DATABASE_URL]')
    .replace(/\bBearer\s+[A-Za-z0-9._\-+/=]{8,}/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g, '[REDACTED_JWT]')
    .replace(/\b(DATABASE_URL|POSTGRES_URL|NEON_DATABASE_URL|SYNC_API_SECRET|RG_TOKEN|rgToken|syncSecret|password|token)\s*[:=]\s*["']?[^\s"',;}{]+["']?/gi, '$1=[REDACTED]');
}

export function sanitizeLogMeta(input: any, depth = 0): any {
  if (depth > 4) return '[TRUNCATED]';
  if (input === null || input === undefined) return input;
  if (typeof input === 'string') {
    if (/^(eyJ[A-Za-z0-9_-]+\.|Bearer\s+|postgres(ql)?:\/\/)/i.test(input)) {
      return '[REDACTED]';
    }
    const clean = redactSensitiveText(input);
    return clean.length > 500 ? `${clean.slice(0, 500)}...` : clean;
  }
  if (typeof input !== 'object') return input;
  if (Array.isArray(input)) {
    return input.slice(0, 25).map((item) => sanitizeLogMeta(item, depth + 1));
  }
  const out: Record<string, any> = {};
  for (const k of Object.keys(input)) {
    if (SENSITIVE_KEYS.has(k) || /password|secret|token|authorization/i.test(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = sanitizeLogMeta(input[k], depth + 1);
    }
  }
  return out;
}

export interface ClassifiedErrorDetails {
  errorCode: string;
  category: 'auth' | 'database' | 'api' | 'sync' | 'outbox' | 'validation' | 'system';
  severity: 'critical' | 'high' | 'medium' | 'low';
  affectedService: string;
  rootCause: string;
  suggestedFix: string;
}

export function classifyErrorDetails(
  context: string,
  action: string,
  message: string,
  meta?: Record<string, any>
): ClassifiedErrorDetails {
  const ctx = String(context || '').trim();
  const act = String(action || '').trim();
  const msg = String(message || '').trim();
  const lower = `${ctx} ${act} ${msg}`.toLowerCase();

  const colonPrefix = msg.includes(':') ? msg.split(':')[0].trim() : '';
  const candidateCode = colonPrefix.split(/\s+/)[0]?.trim().slice(0, 64) || '';
  let errorCode = /^[A-Za-z0-9_.-]{2,64}$/.test(candidateCode) ? candidateCode : '';
  if (!errorCode) {
    errorCode = meta?.pgCode ? `PG_${meta.pgCode}` : `${ctx.toUpperCase()}_${act.toUpperCase()}`.slice(0, 48);
  }

  if (/401|403|unauthorized|forbidden|rg_token|token has expired|malformed/i.test(lower)) {
    return {
      errorCode: errorCode || 'AUTH_TOKEN_ERROR',
      category: 'auth',
      severity: 'critical',
      affectedService: /rg|rental/i.test(lower) ? 'Rental Gate API Auth' : 'Authentication Service',
      rootCause: 'انتهاء صلاحية توكن الاتصال (RG_TOKEN) أو رفض صلاحية الوصول (401/403).',
      suggestedFix: 'تحقق من تحديث RG_TOKEN في إعدادات الربط وإعادة اختبار الاتصال من مركز التحكم.'
    };
  }

  if (/429|rate.?limit|too many requests/i.test(lower)) {
    return {
      errorCode: errorCode || 'API_RATE_LIMIT',
      category: 'api',
      severity: 'high',
      affectedService: 'Rental Gate API',
      rootCause: 'تجاوز حد الطلبات المسموح به في واجهة Rental Gate API (HTTP 429).',
      suggestedFix: 'تفعيل إعادة المحاولة مع التراجع الأسي (Exponential Backoff) وزيادة الفاصل بين دورات السحب.'
    };
  }

  if (meta?.pgCode || /postgres|neon|database|econnreset|pool|deadlock|constraint|sql/i.test(lower)) {
    return {
      errorCode: errorCode || (meta?.pgCode ? `PG_${meta.pgCode}` : 'DATABASE_ERROR'),
      category: 'database',
      severity: /pool|econnreset|timeout|connection/i.test(lower) ? 'critical' : 'high',
      affectedService: 'Neon PostgreSQL',
      rootCause: meta?.pgCode
        ? `خطأ تنفيذ استعلام PostgreSQL (رمز ${meta.pgCode}) أثناء عملية ${act || ctx}.`
        : 'تعذر إتمام عملية قاعدة البيانات السحابية أو انقطاع مؤقت في الاتصال.',
      suggestedFix: 'افحص مقاييس تجمع الاتصالات والاستعلامات البطيئة في تبويب تشخيص قاعدة البيانات.'
    };
  }

  if (/outbox|sheets|gas|apps script/i.test(lower)) {
    return {
      errorCode: errorCode || 'OUTBOX_MIRROR_ERROR',
      category: 'outbox',
      severity: 'medium',
      affectedService: 'Google Sheets Mirror Outbox',
      rootCause: 'تعثر تسليم نسخة المرآة إلى Google Sheets أو قفل معالجة متأخر.',
      suggestedFix: 'تحقق من رابط Apps Script أو أعد معالجة السجلات العالقة من قائمة Outbox.'
    };
  }

  if (/reconciliation|sync|pull|checkpoint|missing|mismatch|abort/i.test(lower) || ctx === 'syncService') {
    return {
      errorCode: errorCode || 'SYNC_PIPELINE_ERROR',
      category: 'sync',
      severity: /discrepancy|mismatch|failed/i.test(lower) ? 'high' : 'medium',
      affectedService: 'Sync Engine & Reconciliation',
      rootCause: 'تباين أو انقطاع أثناء دورة السحب والمطابقة بين Rental Gate وقاعدة Neon.',
      suggestedFix: 'شغّل فحص المطابقة أو أعد سحب السجلات المفقودة مع مراقبة نقطة الاستئناف (Checkpoint).'
    };
  }

  if (/http_5\d\d|fetch|network|etimedout|timeout/i.test(lower)) {
    return {
      errorCode: errorCode || 'EXTERNAL_API_ERROR',
      category: 'api',
      severity: 'high',
      affectedService: 'External API Transport',
      rootCause: 'فشل شبكة أو استجابة 5xx مؤقتة من الخادم الخارجي.',
      suggestedFix: 'تحقق من سجل الطلبات API Monitor وأعد الاختبار بعد التأكد من استقرار الشبكة.'
    };
  }

  return {
    errorCode: errorCode || 'INTERNAL_SYSTEM_ERROR',
    category: 'system',
    severity: 'medium',
    affectedService: ctx || 'CRM Backend',
    rootCause: msg.slice(0, 240) || 'خطأ تشغيلي غير متوقع في وحدة الخادم.',
    suggestedFix: 'راجع تفاصيل التتبع وسجل الطلبات لمعرفة السياق وإعادة الاختبار.'
  };
}

export async function logBackendError(
  executor: DbExecutor | null,
  context: string,
  action: string,
  err: unknown,
  meta?: Record<string, any>
): Promise<void> {
  const rawMessage = err instanceof Error ? err.message : String(err || 'Unknown error');
  const rawStack = err instanceof Error && err.stack ? err.stack : '';
  const message = redactSensitiveText(rawMessage);
  const stack = redactSensitiveText(rawStack).slice(0, 2000);
  const rawErr: any = err && typeof err === 'object' ? err : null;
  const enrichedMeta: Record<string, any> = { ...(meta || {}) };
  if (rawErr?.code && !enrichedMeta.pgCode) {
    enrichedMeta.pgCode = String(rawErr.code);
  }
  if (rawErr?.pgSqlSnippet && !enrichedMeta.sqlSnippet) {
    enrichedMeta.sqlSnippet = String(rawErr.pgSqlSnippet);
  }
  const safeMeta = sanitizeLogMeta(enrichedMeta);
  const classified = classifyErrorDetails(context, action, message, enrichedMeta);

  try {
    console.error(JSON.stringify({
      level: 'error',
      ts: new Date().toISOString(),
      context,
      action,
      errorCode: classified.errorCode,
      severity: classified.severity,
      message,
      meta: safeMeta
    }));
  } catch {
    // ignore console errors
  }

  if (!executor) return;
  try {
    const cleanMsg = message.slice(0, 1000);
    const existing = await executor.query<{ id: string }>(
      `SELECT id FROM error_logs
       WHERE resolution_status = 'open'
         AND context = $1
         AND action = $2
         AND error_code = $3
         AND message = $4
         AND last_seen_at >= NOW() - INTERVAL '24 hours'
       ORDER BY last_seen_at DESC
       LIMIT 1`,
      [context, action, classified.errorCode, cleanMsg]
    ).catch(() => ({ rows: [] as Array<{ id: string }> }));

    if (existing.rows[0]?.id) {
      await executor.query(
        `UPDATE error_logs
         SET occurrences = COALESCE(occurrences, 1) + 1,
             last_seen_at = NOW(),
             stack = CASE WHEN $2::text <> '' THEN $2::text ELSE stack END,
             meta = $3::jsonb
         WHERE id = $1::text`,
        [existing.rows[0].id, stack, JSON.stringify(safeMeta || {})]
      );
      return;
    }

    const id = 'ERR_' + crypto.randomBytes(6).toString('hex').toUpperCase();
    await executor.query(
      `INSERT INTO error_logs (
         id, context, action, message, stack, meta,
         error_code, category, severity, affected_service,
         first_seen_at, last_seen_at, occurrences,
         root_cause, suggested_fix, resolution_status, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,NOW(),NOW(),1,$11,$12,'open',NOW())`,
      [
        id,
        context,
        action,
        cleanMsg,
        stack,
        JSON.stringify(safeMeta || {}),
        classified.errorCode,
        classified.category,
        classified.severity,
        classified.affectedService,
        classified.rootCause,
        classified.suggestedFix
      ]
    ).catch(async () => {
      await executor.query(
        `INSERT INTO error_logs (id, context, action, message, stack, meta, created_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, NOW())`,
        [id, context, action, cleanMsg, stack, JSON.stringify(safeMeta || {})]
      );
    });
  } catch {
    // Do not cascade error logging failures
  }
}

export interface ErrorCenterEntry {
  id: string;
  errorCode: string;
  category: string;
  severity: string;
  affectedService: string;
  context: string;
  action: string;
  message: string;
  stack: string;
  rootCause: string;
  suggestedFix: string;
  resolutionStatus: 'open' | 'resolved';
  occurrences: number;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedById: string;
  resolvedByName: string;
  resolvedAt: string;
  resolutionNote: string;
  meta: any;
}

function mapErrorLogRow(r: any): ErrorCenterEntry {
  let meta: any = {};
  if (r.meta) {
    try {
      meta = typeof r.meta === 'string' ? JSON.parse(r.meta) : r.meta;
    } catch {
      meta = {};
    }
  }
  const iso = (v: any) => (v instanceof Date ? v.toISOString() : String(v || ''));
  const cls = (!r.category || !r.root_cause)
    ? classifyErrorDetails(String(r.context || ''), String(r.action || ''), String(r.message || ''), meta)
    : null;
  return {
    id: String(r.id || ''),
    errorCode: String(r.error_code || cls?.errorCode || 'SYSTEM_ERROR'),
    category: String(r.category || cls?.category || 'system'),
    severity: String(r.severity || cls?.severity || 'medium'),
    affectedService: String(r.affected_service || cls?.affectedService || r.context || 'CRM Backend'),
    context: String(r.context || ''),
    action: String(r.action || ''),
    message: redactSensitiveText(r.message || ''),
    stack: redactSensitiveText(r.stack || ''),
    rootCause: String(r.root_cause || cls?.rootCause || ''),
    suggestedFix: String(r.suggested_fix || cls?.suggestedFix || ''),
    resolutionStatus: String(r.resolution_status || 'open') === 'resolved' ? 'resolved' : 'open',
    occurrences: Math.max(1, Number(r.occurrences || 1) || 1),
    firstSeenAt: iso(r.first_seen_at || r.created_at),
    lastSeenAt: iso(r.last_seen_at || r.created_at),
    resolvedById: String(r.resolved_by_id || ''),
    resolvedByName: String(r.resolved_by_name || ''),
    resolvedAt: iso(r.resolved_at),
    resolutionNote: String(r.resolution_note || ''),
    meta: sanitizeLogMeta(meta)
  };
}

export async function listErrorCenterEntries(
  executor: DbExecutor,
  filters: {
    status?: string;
    category?: string;
    severity?: string;
    search?: string;
    limit?: number;
  } = {}
): Promise<{
  items: ErrorCenterEntry[];
  counts: { open: number; resolved: number; criticalOpen: number; totalOccurrences: number };
}> {
  const limit = Math.max(10, Math.min(200, Number(filters.limit || 60) || 60));
  const [rowsRes, summaryRes] = await Promise.all([
    executor.query<any>(
      `SELECT * FROM error_logs ORDER BY COALESCE(last_seen_at, created_at) DESC LIMIT 200`
    ).catch(() => ({ rows: [] as any[] })),
    executor.query<any>(
      `SELECT
         COUNT(*) FILTER (WHERE COALESCE(resolution_status, 'open') = 'open')::int AS open_cnt,
         COUNT(*) FILTER (WHERE resolution_status = 'resolved')::int AS resolved_cnt,
         COUNT(*) FILTER (WHERE COALESCE(resolution_status, 'open') = 'open' AND COALESCE(severity, 'medium') = 'critical')::int AS crit_open_cnt,
         COALESCE(SUM(COALESCE(occurrences, 1)), 0)::int AS occ_total
       FROM error_logs`
    ).catch(() => ({ rows: [] as any[] }))
  ]);

  let items = (rowsRes.rows || []).map(mapErrorLogRow);
  const statusFilter = String(filters.status || '').trim().toLowerCase();
  if (statusFilter === 'open' || statusFilter === 'resolved') {
    items = items.filter((e) => e.resolutionStatus === statusFilter);
  }
  const catFilter = String(filters.category || '').trim().toLowerCase();
  if (catFilter && catFilter !== 'all') {
    items = items.filter((e) => e.category.toLowerCase() === catFilter);
  }
  const sevFilter = String(filters.severity || '').trim().toLowerCase();
  if (sevFilter && sevFilter !== 'all') {
    items = items.filter((e) => e.severity.toLowerCase() === sevFilter);
  }
  const search = String(filters.search || '').trim().toLowerCase();
  if (search) {
    items = items.filter((e) =>
      e.id.toLowerCase().includes(search) ||
      e.errorCode.toLowerCase().includes(search) ||
      e.message.toLowerCase().includes(search) ||
      e.affectedService.toLowerCase().includes(search) ||
      e.context.toLowerCase().includes(search) ||
      e.action.toLowerCase().includes(search)
    );
  }

  const sRow = summaryRes.rows?.[0];
  return {
    items: items.slice(0, limit),
    counts: {
      open: Number(sRow?.open_cnt ?? items.filter((e) => e.resolutionStatus === 'open').length),
      resolved: Number(sRow?.resolved_cnt ?? items.filter((e) => e.resolutionStatus === 'resolved').length),
      criticalOpen: Number(sRow?.crit_open_cnt ?? items.filter((e) => e.resolutionStatus === 'open' && e.severity === 'critical').length),
      totalOccurrences: Number(sRow?.occ_total ?? items.reduce((a, b) => a + b.occurrences, 0))
    }
  };
}

export async function resolveErrorCenterEntry(
  executor: DbExecutor,
  errorId: string,
  actor: { id: string; name: string },
  note = ''
): Promise<ErrorCenterEntry | null> {
  const id = String(errorId || '').trim();
  if (!id) throw new Error('VALIDATION_ERROR: معرف الخطأ مطلوب.');
  const res = await executor.query<any>(
    `UPDATE error_logs
     SET resolution_status = 'resolved',
         resolved_by_id = $2,
         resolved_by_name = $3,
         resolved_at = NOW(),
         resolution_note = $4
     WHERE id = $1
     RETURNING *`,
    [id, String(actor.id || ''), String(actor.name || ''), String(note || '').trim().slice(0, 500)]
  );
  if (!res.rows[0]) throw new Error('NOT_FOUND: سجل الخطأ غير موجود.');
  return mapErrorLogRow(res.rows[0]);
}

export async function reopenErrorCenterEntry(
  executor: DbExecutor,
  errorId: string,
  note = ''
): Promise<ErrorCenterEntry | null> {
  const id = String(errorId || '').trim();
  if (!id) throw new Error('VALIDATION_ERROR: معرف الخطأ مطلوب.');
  const res = await executor.query<any>(
    `UPDATE error_logs
     SET resolution_status = 'open',
         resolution_note = CASE WHEN $2::text <> '' THEN $2::text ELSE resolution_note END,
         last_seen_at = NOW()
     WHERE id = $1::text
     RETURNING *`,
    [id, String(note || '').trim().slice(0, 500)]
  );
  if (!res.rows[0]) throw new Error('NOT_FOUND: سجل الخطأ غير موجود.');
  return mapErrorLogRow(res.rows[0]);
}

