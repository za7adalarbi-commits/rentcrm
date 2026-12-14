import type { DbClient } from './db.js';
import {
  buildRentalGateEndpointUrl,
  DEFAULT_RG_API_BASE_URL,
  normalizeRgApiBaseUrl
} from './coreBinding.js';
import { recordApiRequestMetric, sanitizeEndpointForMonitor } from './requestMonitor.js';
import {
  getRgTokenDiagnostics,
  inspectJwtExpiryInfo,
  normalizeBearerToken,
  resolveServerConfig,
  type JwtExpiryInfo,
  type RgTokenDiagnostics
} from './serverConfig.js';

export { inspectJwtExpiryInfo, type JwtExpiryInfo };

export interface RgTokenValidationResult {
  valid: boolean;
  token: string;
  reasonCode: '' | 'EMPTY' | 'INVALID_CHARS' | 'MALFORMED_JWT' | 'TOO_SHORT';
  message: string;
  looksLikeJwt: boolean;
  hadBearerPrefix: boolean;
  hadQuotesOrWhitespace: boolean;
}

export function normalizeRgToken(raw: unknown): string {
  return normalizeBearerToken(raw);
}

export function validateRgToken(raw: unknown): RgTokenValidationResult {
  const rawStr = String(raw ?? '');
  const hadBearerPrefix = /^(?:\s*["']*\s*Bearer\s+)/i.test(rawStr);
  const hadQuotesOrWhitespace = /[\r\n\t]/.test(rawStr) || rawStr !== rawStr.trim() || /^["']|["']$/.test(rawStr.trim());
  const clean = normalizeRgToken(rawStr);

  if (!clean) {
    return {
      valid: false,
      token: '',
      reasonCode: 'EMPTY',
      message: 'NO_RG_TOKEN: توكن Rental Gate غير مضبوط أو فارغ.',
      looksLikeJwt: false,
      hadBearerPrefix,
      hadQuotesOrWhitespace
    };
  }

  // Reject any internal whitespace or control characters left after normalization
  if (/[\s\u0000-\u001f\u007f]/.test(clean)) {
    return {
      valid: false,
      token: '',
      reasonCode: 'INVALID_CHARS',
      message: 'RG_TOKEN_MALFORMED: يحتوي توكن Rental Gate على مسافات أو أحرف تحكم غير صالحة.',
      looksLikeJwt: false,
      hadBearerPrefix,
      hadQuotesOrWhitespace: true
    };
  }

  const dotParts = clean.split('.');
  const looksLikeJwt = dotParts.length === 3 || clean.startsWith('eyJ');
  if (looksLikeJwt) {
    if (dotParts.length !== 3 || dotParts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p) || p.length < 4)) {
      return {
        valid: false,
        token: '',
        reasonCode: 'MALFORMED_JWT',
        message: 'RG_TOKEN_MALFORMED: صيغة JWT لتوكن Rental Gate غير مكتملة أو تالفة (تأكد من نسخه كاملاً بدون اقتطاع).',
        looksLikeJwt: true,
        hadBearerPrefix,
        hadQuotesOrWhitespace
      };
    }
  } else if (clean.length < 12) {
    return {
      valid: false,
      token: '',
      reasonCode: 'TOO_SHORT',
      message: 'RG_TOKEN_MALFORMED: طول توكن Rental Gate قصير جداً وغير صالح.',
      looksLikeJwt: false,
      hadBearerPrefix,
      hadQuotesOrWhitespace
    };
  }

  return {
    valid: true,
    token: clean,
    reasonCode: '',
    message: '',
    looksLikeJwt,
    hadBearerPrefix,
    hadQuotesOrWhitespace
  };
}

export function buildRgAuthHeaders(rawToken: unknown, extra: Record<string, string> = {}): Record<string, string> {
  const check = validateRgToken(rawToken);
  if (!check.valid) {
    throw new Error(check.message);
  }
  return {
    Authorization: `Bearer ${check.token}`,
    Accept: 'application/json',
    lang: 'ar',
    ...extra
  };
}

export function resolveSafeRgEndpointUrl(
  baseApi: unknown,
  endpoint: string,
  query?: Record<string, string | number | boolean | undefined | null>
): string {
  const normalizedBase = normalizeRgApiBaseUrl(baseApi || DEFAULT_RG_API_BASE_URL);
  return buildRentalGateEndpointUrl(normalizedBase, endpoint, query);
}

export function buildRgHttpError(status: number, bodySnippet = '', endpoint = ''): Error {
  const cleanSnippet = String(bodySnippet || '').trim().slice(0, 160);
  const epTag = endpoint ? ` [${endpoint}]` : '';
  const suffix = cleanSnippet ? ` — ${cleanSnippet}` : '';
  let err: Error;
  if (status === 401) {
    const isMalformed = /malformed|invalid token|jwt/i.test(cleanSnippet);
    err = new Error(
      isMalformed
        ? `RG_API_HTTP_401${epTag}: Token is malformed — تحقق من قيمة RG_TOKEN في متغيرات البيئة (بدون مسافات أو اقتباس أو تكرار Bearer)${suffix}`
        : `RG_API_UNAUTHORIZED_401${epTag}: توكن Rental Gate غير مصرح به أو منتهي الصلاحية (401)${suffix}`
    );
  } else if (status === 403) {
    err = new Error(`RG_API_FORBIDDEN_403${epTag}: توكن Rental Gate مرفوض الصلاحية (403)${suffix}`);
  } else {
    err = new Error(`RG_API_HTTP_${status}${epTag}${cleanSnippet ? `: ${cleanSnippet}` : ''}`);
  }
  (err as any).httpStatus = status;
  (err as any).permanent = status === 401 || status === 403 || status === 400 || status === 404 || status === 422;
  (err as any).noRetry = (err as any).permanent;
  (err as any).isAuthError = status === 401 || status === 403;
  return err;
}

export interface RgFetchRetryOptions {
  fetchFn?: typeof fetch;
  headers: Record<string, string>;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  endpointLabel?: string;
  signal?: AbortSignal;
  onRetry?: () => void;
}

const isRetryableRgStatus = (status: number) =>
  status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;

export function parseRetryAfterMs(headerVal: string | null | undefined, maxCapMs = 10000): number | null {
  const raw = String(headerVal || '').trim();
  if (!raw) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const secs = Number(raw);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(maxCapMs, Math.round(secs * 1000));
    }
  }
  const parsedDate = Date.parse(raw);
  if (!Number.isNaN(parsedDate)) {
    const delta = parsedDate - Date.now();
    if (delta > 0) {
      return Math.min(maxCapMs, delta);
    }
    return 0;
  }
  return null;
}

export async function rgFetchWithRetry(
  targetUrl: string,
  opts: RgFetchRetryOptions
): Promise<Response> {
  const fetchFn = opts.fetchFn || fetch;
  const maxRetries = Math.max(1, Math.min(4, Number(opts.maxRetries ?? 3) || 3));
  const retryBaseDelayMs = Math.max(0, Math.min(2000, Number(opts.retryBaseDelayMs ?? 150)));
  const timeoutMs = Math.max(3000, Math.min(60000, Number(opts.timeoutMs ?? 25000) || 25000));
  const externalSignal = opts.signal;
  const safeEndpoint = sanitizeEndpointForMonitor(opts.endpointLabel || targetUrl);

  const throwIfExternallyAborted = () => {
    if (externalSignal && externalSignal.aborted) {
      const abortErr: any = new Error('SYNC_ABORTED: تم إيقاف عملية المزامنة بناءً على طلب المستخدم.');
      abortErr.name = 'AbortError';
      abortErr.noRetry = true;
      abortErr.permanent = true;
      abortErr.isSyncCancelled = true;
      throw abortErr;
    }
  };

  const waitBackoff = async (attemptIdx: number, retryAfterMs?: number | null): Promise<void> => {
    if (retryBaseDelayMs <= 0 && !retryAfterMs) return;
    throwIfExternallyAborted();
    const expMs = Math.min(10000, retryBaseDelayMs * Math.pow(2, Math.max(0, attemptIdx - 1)));
    const jitterMs = retryBaseDelayMs > 0 ? Math.floor(Math.random() * Math.min(250, Math.max(10, retryBaseDelayMs))) : 0;
    const totalWaitMs = retryAfterMs !== null && retryAfterMs !== undefined
      ? Math.max(expMs, retryAfterMs)
      : (expMs + jitterMs);
    if (totalWaitMs <= 0) return;
    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const onAbort = () => {
        if (timer) clearTimeout(timer);
        if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
        const abortErr: any = new Error('SYNC_ABORTED: تم إيقاف عملية المزامنة بناءً على طلب المستخدم.');
        abortErr.name = 'AbortError';
        abortErr.noRetry = true;
        abortErr.permanent = true;
        abortErr.isSyncCancelled = true;
        reject(abortErr);
      };
      if (externalSignal) {
        if (externalSignal.aborted) {
          onAbort();
          return;
        }
        externalSignal.addEventListener('abort', onAbort, { once: true });
      }
      timer = setTimeout(() => {
        if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
        resolve();
      }, totalWaitMs);
    });
  };

  let lastErr: any = null;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    throwIfExternallyAborted();
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let onExtAbort: (() => void) | null = null;
    if (ctrl && externalSignal) {
      onExtAbort = () => {
        try { ctrl.abort(); } catch {}
      };
      if (externalSignal.aborted) onExtAbort();
      else externalSignal.addEventListener('abort', onExtAbort, { once: true });
    }
    const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch {} }, timeoutMs) : null;
    const startedMs = Date.now();
    try {
      const resp = await fetchFn(targetUrl, {
        method: 'GET',
        signal: ctrl?.signal,
        headers: opts.headers
      });
      if (timer) clearTimeout(timer);
      if (ctrl && externalSignal && onExtAbort) {
        externalSignal.removeEventListener('abort', onExtAbort);
      }
      const elapsedMs = Math.max(1, Date.now() - startedMs);
      void recordApiRequestMetric(null, {
        direction: 'outbound',
        endpoint: safeEndpoint,
        method: 'GET',
        statusCode: resp.status,
        durationMs: elapsedMs,
        errorMessage: resp.ok ? '' : `HTTP_${resp.status}`
      });
      throwIfExternallyAborted();
      if (resp.ok || !isRetryableRgStatus(resp.status) || attempt === maxRetries) {
        return resp;
      }
      const retryAfterMs = parseRetryAfterMs(resp.headers?.get?.('retry-after'), 10000);
      if (typeof opts.onRetry === 'function') opts.onRetry();
      await waitBackoff(attempt, retryAfterMs);
    } catch (err: any) {
      if (timer) clearTimeout(timer);
      if (ctrl && externalSignal && onExtAbort) {
        externalSignal.removeEventListener('abort', onExtAbort);
      }
      const elapsedMs = Math.max(1, Date.now() - startedMs);
      void recordApiRequestMetric(null, {
        direction: 'outbound',
        endpoint: safeEndpoint,
        method: 'GET',
        statusCode: Number(err?.httpStatus || 0),
        durationMs: elapsedMs,
        errorMessage: String(err?.message || 'RG_NETWORK_ERROR')
      });
      throwIfExternallyAborted();
      lastErr = err;
      if (err?.noRetry || err?.permanent || attempt >= maxRetries) {
        throw err;
      }
      if (typeof opts.onRetry === 'function') opts.onRetry();
      await waitBackoff(attempt);
    }
  }
  throw lastErr || new Error(`RG_API_NETWORK_ERROR${opts.endpointLabel ? ` (${opts.endpointLabel})` : ''}`);
}

export async function parseRgJsonResponseSafe(resp: Response, endpoint = ''): Promise<any> {
  const epTag = endpoint ? ` [${endpoint}]` : '';
  const contentType = String(resp.headers?.get?.('content-type') || '').toLowerCase();
  let rawText = '';
  if (typeof (resp as any).text === 'function') {
    rawText = await resp.text().catch(() => '');
  } else if (typeof (resp as any).json === 'function') {
    // Support minimal mock Response objects in unit tests that only define .json()
    try {
      const parsedDirect = await resp.json();
      if (parsedDirect === null || parsedDirect === undefined) {
        throw new Error(`RG_API_EMPTY_RESPONSE${epTag}: استجابة فارغة من Rental Gate API.`);
      }
      return parsedDirect;
    } catch (jsonErr: any) {
      if (String(jsonErr?.message || '').includes('RG_API_')) throw jsonErr;
      throw new Error(`RG_API_INVALID_JSON${epTag}: تعذر قراءة استجابة JSON من Rental Gate API.`);
    }
  }
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    throw new Error(`RG_API_EMPTY_RESPONSE${epTag}: أعادت واجهة Rental Gate استجابة فارغة.`);
  }
  if (contentType.includes('text/html') || /^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) {
    throw new Error(`RG_API_HTML_RESPONSE${epTag}: أعادت واجهة Rental Gate صفحة HTML بدلاً من JSON.`);
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    throw new Error(`RG_API_INVALID_JSON${epTag}: استجابة JSON غير مكتملة أو تالفة من Rental Gate API.`);
  }
}

export interface RgEndpointProbeResult {
  endpoint: string;
  url: string;
  ok: boolean;
  statusCode: number;
  authOk: boolean;
  message: string;
  sampleCount?: number;
  totalElements?: number;
}

export interface RgConnectionTestResult {
  connected: boolean;
  authValid: boolean;
  statusCode: number;
  hasToken: boolean;
  baseUrl: string;
  tokenDiagnostics: RgTokenDiagnostics & { looksLikeJwt: boolean; reasonCode: string };
  endpoints: RgEndpointProbeResult[];
  sampleCount: number;
  totalElements: number;
  message: string;
}

function summarizePayloadCounts(parsed: any): { sampleCount: number; totalElements: number; apiRejected: boolean; rejectMessage: string } {
  if (!parsed || typeof parsed !== 'object') {
    return { sampleCount: 0, totalElements: 0, apiRejected: false, rejectMessage: '' };
  }
  if (Array.isArray(parsed)) {
    return { sampleCount: parsed.length, totalElements: parsed.length, apiRejected: false, rejectMessage: '' };
  }
  const container = parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
  const rows =
    (Array.isArray(parsed.content) ? parsed.content : null) ||
    (Array.isArray(parsed.items) ? parsed.items : null) ||
    (Array.isArray(parsed.data) ? parsed.data : null) ||
    (Array.isArray(container.content) ? container.content : null) ||
    (Array.isArray(container.items) ? container.items : null) ||
    (Array.isArray(container.rows) ? container.rows : null) ||
    [];
  const totalRaw = container.totalElements ?? container.totalItems ?? container.total ?? parsed.totalElements ?? parsed.totalItems ?? parsed.total;
  const totalElements = totalRaw !== undefined && totalRaw !== null && !isNaN(Number(totalRaw)) ? Number(totalRaw) : rows.length;
  const apiRejected = parsed.success === false && !parsed.data && !parsed.content && !parsed.items;
  return {
    sampleCount: rows.length,
    totalElements,
    apiRejected,
    rejectMessage: apiRejected ? String(parsed.message || parsed.error || 'RG_API_REJECTED') : ''
  };
}

export async function testRgApiConnectionSafe(
  executor: DbClient,
  opts: { fetchFn?: typeof fetch; checkAllEndpoints?: boolean } = {}
): Promise<RgConnectionTestResult> {
  const fetchFn = opts.fetchFn || fetch;
  const serverCfg = await resolveServerConfig(executor);
  const baseUrl = normalizeRgApiBaseUrl(serverCfg.rgApiBaseUrl);
  const diag = await getRgTokenDiagnostics(executor).catch(() => ({
    configured: false,
    source: 'none' as const,
    length: 0,
    hasQuotes: false,
    hasWhitespace: false,
    hasBearerPrefix: false
  }));
  const tokenCheck = validateRgToken(serverCfg.rgToken);
  const gasUrl = String(serverCfg.gasWebAppUrl || '').trim();

  if (!tokenCheck.valid) {
    return {
      connected: Boolean(gasUrl) && tokenCheck.reasonCode === 'EMPTY',
      authValid: false,
      statusCode: 0,
      hasToken: Boolean(serverCfg.rgToken),
      baseUrl,
      tokenDiagnostics: {
        ...diag,
        looksLikeJwt: tokenCheck.looksLikeJwt,
        reasonCode: tokenCheck.reasonCode
      },
      endpoints: [],
      sampleCount: 0,
      totalElements: 0,
      message:
        tokenCheck.reasonCode === 'EMPTY'
          ? gasUrl
            ? 'الربط يعمل عبر Google Apps Script المضبوط على الخادم (متغير RG_TOKEN غير مضبوط محلياً).'
            : 'متغير RG_TOKEN غير مضبوط في إعدادات بيئة الخادم (.env / Vercel).'
          : tokenCheck.message
    };
  }

  const expInfo = inspectJwtExpiryInfo(tokenCheck.token);
  if (expInfo.expired) {
    return {
      connected: false,
      authValid: false,
      statusCode: 401,
      hasToken: true,
      baseUrl,
      tokenDiagnostics: {
        ...diag,
        looksLikeJwt: tokenCheck.looksLikeJwt,
        reasonCode: 'TOKEN_EXPIRED',
        expired: true,
        expiresAt: expInfo.expiresAt
      },
      endpoints: [],
      sampleCount: 0,
      totalElements: 0,
      message: `RG_API_UNAUTHORIZED_401: توكن Rental Gate منتهي الصلاحية (${expInfo.expiresAt || 'JWT expired'}) — يرجى تحديث RG_TOKEN من الإعدادات.`
    };
  }

  const headers = buildRgAuthHeaders(tokenCheck.token);
  const targetEndpoints = opts.checkAllEndpoints !== false
    ? ['reservations/filter', 'reservation-company-changes/admin/filter', 'admin/cancelled-reservations']
    : ['reservations/filter'];

  const endpoints: RgEndpointProbeResult[] = [];
  for (const ep of targetEndpoints) {
    const url = resolveSafeRgEndpointUrl(baseUrl, ep, { page: 0, size: 1 });
    try {
      const resp = await rgFetchWithRetry(url, {
        fetchFn,
        headers,
        maxRetries: 2,
        timeoutMs: 12000,
        endpointLabel: ep
      });
      const rawText = await resp.text().catch(() => '');
      let parsed: any = null;
      try {
        parsed = rawText ? JSON.parse(rawText) : null;
      } catch {
        parsed = null;
      }
      const stats = summarizePayloadCounts(parsed);
      const authOk = resp.status !== 401 && resp.status !== 403;
      const ok = resp.ok && !stats.apiRejected && parsed !== null;
      const msg = ok
        ? `OK (HTTP ${resp.status}, total=${stats.totalElements})`
        : (!authOk
            ? buildRgHttpError(resp.status, rawText.slice(0, 140), ep).message
            : (stats.rejectMessage || `HTTP ${resp.status}${rawText ? `: ${rawText.slice(0, 120)}` : ''}`));
      endpoints.push({
        endpoint: ep,
        url,
        ok,
        statusCode: resp.status,
        authOk,
        message: msg,
        sampleCount: stats.sampleCount,
        totalElements: stats.totalElements
      });
      // Stop early on hard auth failure so we don't spam invalid auth attempts
      if (!authOk) {
        break;
      }
    } catch (err: any) {
      endpoints.push({
        endpoint: ep,
        url,
        ok: false,
        statusCode: Number(err?.httpStatus || 0),
        authOk: Number(err?.httpStatus || 0) !== 401 && Number(err?.httpStatus || 0) !== 403,
        message: String(err?.message || 'RG_CONNECTION_FAILED').slice(0, 200)
      });
    }
  }

  const primary = endpoints[0];
  const allOk = endpoints.length > 0 && endpoints.every((e) => e.ok);
  const authValid = endpoints.length > 0 && endpoints.every((e) => e.authOk);
  const failedList = endpoints.filter((e) => !e.ok);

  return {
    connected: Boolean(primary?.ok) && allOk,
    authValid,
    statusCode: primary?.statusCode || 0,
    hasToken: true,
    baseUrl,
    tokenDiagnostics: {
      ...diag,
      looksLikeJwt: tokenCheck.looksLikeJwt,
      reasonCode: allOk ? '' : (authValid ? 'ENDPOINT_ERROR' : 'AUTH_REJECTED')
    },
    endpoints,
    sampleCount: primary?.sampleCount || 0,
    totalElements: primary?.totalElements || 0,
    message: allOk
      ? `المصادقة مع Rental Gate API ناجحة عبر ${endpoints.length} نقاط اتصال (${primary?.totalElements ? `إجمالي الحجوزات: ${primary.totalElements}` : `عينة: ${primary?.sampleCount || 0}`}).`
      : (failedList[0]?.message || `فشل فحص الاتصال بـ Rental Gate API (HTTP ${primary?.statusCode || 0})`)
  };
}

export const RG_ALLOWED_EXTERNAL_HOSTS = new Set(['api.rentalgate.net', 'admin.rentalgate.net']);

export function validateAllowedRgExternalUrl(
  rawUrl: string,
  extraAllowedHosts: string[] = []
): string {
  const clean = String(rawUrl || '').trim();
  if (!clean) {
    throw new Error('VALIDATION_ERROR: رابط نقطة الاتصال الخارجي فارغ.');
  }
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error(`VALIDATION_ERROR: رابط غير صالح: ${clean.slice(0, 80)}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`FORBIDDEN_HOST: يُسمح فقط ببروتوكول HTTPS عند الاتصال بـ Rental Gate API (${parsed.protocol}).`);
  }
  const host = parsed.hostname.toLowerCase();
  const allowed = new Set(RG_ALLOWED_EXTERNAL_HOSTS);
  for (const h of extraAllowedHosts) {
    const cleanHost = String(h || '').trim().toLowerCase();
    if (cleanHost) allowed.add(cleanHost);
  }
  if (!allowed.has(host)) {
    throw new Error(`FORBIDDEN_HOST: النطاق غير مصرح به للاتصال الخارجي (${host}).`);
  }
  return parsed.toString();
}

function extractPagedRowsAndMeta(parsed: any, pageIndex: number, pageSize: number) {
  if (!parsed || typeof parsed !== 'object') {
    return { rows: [] as any[], totalPages: 1, totalElements: 0, isLast: true, nextPageUrl: '' };
  }
  if (Array.isArray(parsed)) {
    return {
      rows: parsed,
      totalPages: 1,
      totalElements: parsed.length,
      isLast: parsed.length < pageSize,
      nextPageUrl: ''
    };
  }
  const containers = [parsed, parsed.data, parsed.result, parsed.payload, parsed.response].filter(
    (c) => c && typeof c === 'object'
  );
  let rows: any[] | null = null;
  let metaHolder: any = parsed;
  const rowKeys = ['content', 'items', 'results', 'companies', 'cars', 'companyCars', 'records', 'rows', 'list', 'data'];
  for (const cont of containers) {
    if (Array.isArray(cont)) {
      rows = cont;
      break;
    }
    for (const k of rowKeys) {
      if (Array.isArray(cont[k])) {
        rows = cont[k];
        metaHolder = cont;
        break;
      }
    }
    if (rows) break;
    if (cont.data && typeof cont.data === 'object' && !Array.isArray(cont.data)) {
      for (const k of rowKeys) {
        if (Array.isArray(cont.data[k])) {
          rows = cont.data[k];
          metaHolder = cont.data;
          break;
        }
      }
      if (rows) break;
    }
  }
  const safeRows = Array.isArray(rows) ? rows : [];
  const rawTotalPages = metaHolder?.totalPages ?? metaHolder?.total_pages ?? metaHolder?.last_page ?? parsed?.totalPages ?? parsed?.last_page;
  const totalPages = rawTotalPages !== undefined && rawTotalPages !== null && !isNaN(Number(rawTotalPages)) && Number(rawTotalPages) > 0
    ? Number(rawTotalPages)
    : 1;
  const rawTotal = metaHolder?.totalElements ?? metaHolder?.totalItems ?? metaHolder?.total ?? parsed?.totalElements ?? parsed?.total;
  const totalElements = rawTotal !== undefined && rawTotal !== null && !isNaN(Number(rawTotal))
    ? Number(rawTotal)
    : safeRows.length;
  const explicitLast = metaHolder?.last ?? parsed?.last;
  const explicitHasMore = metaHolder?.hasMore ?? metaHolder?.has_more ?? parsed?.hasMore;
  const nextPageUrl = String(metaHolder?.next_page_url || metaHolder?.nextPageUrl || parsed?.next_page_url || '').trim();
  let isLast: boolean;
  if (safeRows.length === 0) isLast = true;
  else if (explicitLast === true || explicitHasMore === false) isLast = true;
  else if (nextPageUrl) isLast = false;
  else if (rawTotalPages !== undefined && Number(rawTotalPages) > 0) isLast = pageIndex + 1 >= totalPages;
  else if (totalElements > safeRows.length && safeRows.length > 0) isLast = (pageIndex + 1) * pageSize >= totalElements;
  else isLast = safeRows.length < pageSize;

  return { rows: safeRows, totalPages, totalElements, isLast, nextPageUrl };
}

async function fetchPaginatedRgList(
  candidateUrls: string[],
  headers: Record<string, string>,
  extraAllowedHosts: string[],
  fetchFn?: typeof fetch
): Promise<{ rows: any[]; endpointUsed: string; authError?: Error; warning?: string }> {
  const maxPages = 100;
  const pageSize = 100;
  const errors: string[] = [];

  for (const rawCandidate of candidateUrls) {
    if (!rawCandidate) continue;
    let safeBase: string;
    try {
      safeBase = validateAllowedRgExternalUrl(rawCandidate, extraAllowedHosts);
    } catch (err: any) {
      errors.push(String(err?.message || err));
      continue;
    }

    const collected: any[] = [];
    const seenIds = new Set<string>();
    let candidateSucceeded = false;
    let lastPageCount = 0;

    for (let page = 0; page < maxPages; page++) {
      const u = new URL(safeBase);
      if (!u.pathname.endsWith('/all')) {
        if (!u.searchParams.has('page')) u.searchParams.set('page', String(page));
        if (!u.searchParams.has('size')) u.searchParams.set('size', String(pageSize));
      }
      const reqUrl = validateAllowedRgExternalUrl(u.toString(), extraAllowedHosts);
      const resp = await rgFetchWithRetry(reqUrl, {
        fetchFn,
        headers,
        maxRetries: 2,
        timeoutMs: 15000,
        endpointLabel: u.pathname
      });
      const contentType = String(resp.headers?.get?.('content-type') || '').toLowerCase();
      const rawText = await resp.text().catch(() => '');

      if (resp.status === 401 || resp.status === 403) {
        return { rows: [], endpointUsed: reqUrl, authError: buildRgHttpError(resp.status, rawText.slice(0, 140), u.pathname) };
      }
      if (!resp.ok) {
        errors.push(`${u.pathname} -> HTTP ${resp.status}`);
        break;
      }
      const trimmed = rawText.trim();
      if (contentType.includes('text/html') || trimmed.startsWith('<!doctype') || trimmed.startsWith('<html')) {
        errors.push(`${u.host}${u.pathname} -> أرجع صفحة HTML بدلاً من JSON`);
        break;
      }

      let parsed: any = null;
      try {
        parsed = trimmed ? JSON.parse(trimmed) : null;
      } catch {
        errors.push(`${u.pathname} -> استجابة JSON غير صالحة`);
        break;
      }

      candidateSucceeded = true;
      const info = extractPagedRowsAndMeta(parsed, page, pageSize);
      let addedNow = 0;
      for (const r of info.rows) {
        const key = String(r?.ccId || r?.companyCarId || r?.companyId || r?.id || '').trim();
        if (key) {
          if (seenIds.has(key)) continue;
          seenIds.add(key);
        }
        collected.push(r);
        addedNow++;
      }
      lastPageCount++;

      if (u.pathname.endsWith('/all') || info.isLast || info.rows.length === 0 || (page > 0 && addedNow === 0)) {
        return { rows: collected, endpointUsed: safeBase };
      }
    }

    if (candidateSucceeded) {
      return {
        rows: collected,
        endpointUsed: safeBase,
        warning: lastPageCount >= maxPages ? 'تم بلوغ الحد الأقصى لعدد الصفحات أثناء السحب.' : undefined
      };
    }
  }

  return {
    rows: [],
    endpointUsed: candidateUrls[0] || '',
    warning: errors.join(' | ').slice(0, 300)
  };
}

export interface FetchRgCompaniesAndCarsResult {
  companiesCount: number;
  carsCount: number;
  rawCompanies: any[];
  rawCars: any[];
  endpointsUsed: {
    companies: string;
    companyCars: string;
  };
  warnings: string[];
}

export async function fetchRgCompaniesAndCars(
  executor: DbClient,
  opts: {
    fetchFn?: typeof fetch;
    rgToken?: string;
    rgApiBaseUrl?: string;
    companiesUrl?: string;
    companyCarsUrl?: string;
  } = {}
): Promise<FetchRgCompaniesAndCarsResult> {
  const serverCfg = await resolveServerConfig(executor);
  const token = normalizeRgToken(opts.rgToken ?? serverCfg.rgToken);
  const headers = buildRgAuthHeaders(token);
  const baseApi = normalizeRgApiBaseUrl(opts.rgApiBaseUrl || serverCfg.rgApiBaseUrl || DEFAULT_RG_API_BASE_URL);

  const extraHosts: string[] = [];
  try {
    const parsedBase = new URL(baseApi);
    if (parsedBase.hostname) extraHosts.push(parsedBase.hostname);
  } catch {
    // ignore
  }

  if (opts.companiesUrl) {
    validateAllowedRgExternalUrl(opts.companiesUrl, extraHosts);
  }
  if (opts.companyCarsUrl) {
    validateAllowedRgExternalUrl(opts.companyCarsUrl, extraHosts);
  }

  const companyCandidates = Array.from(
    new Set(
      (opts.companiesUrl
        ? [opts.companiesUrl]
        : [
            resolveSafeRgEndpointUrl(baseApi, 'companies'),
            resolveSafeRgEndpointUrl(baseApi, 'companies/all'),
            'https://api.rentalgate.net/api/companies',
            'https://api.rentalgate.net/api/companies/all'
          ]
      ).filter((x): x is string => Boolean(x))
    )
  );

  const carCandidates = Array.from(
    new Set(
      (opts.companyCarsUrl
        ? [opts.companyCarsUrl]
        : [
            resolveSafeRgEndpointUrl(baseApi, 'company-cars'),
            'https://api.rentalgate.net/api/company-cars',
            resolveSafeRgEndpointUrl(baseApi, 'company/cars'),
            'https://api.rentalgate.net/api/company/cars',
            'https://admin.rentalgate.net/api/company/cars'
          ]
      ).filter((x): x is string => Boolean(x))
    )
  );

  const [compRes, carsRes] = await Promise.all([
    fetchPaginatedRgList(companyCandidates, headers, extraHosts, opts.fetchFn),
    fetchPaginatedRgList(carCandidates, headers, extraHosts, opts.fetchFn)
  ]);

  if (compRes.authError) throw compRes.authError;
  if (carsRes.authError && compRes.rows.length === 0) throw carsRes.authError;

  const warnings: string[] = [];
  if (compRes.warning) warnings.push(`الشركات: ${compRes.warning}`);
  if (carsRes.warning) warnings.push(`السيارات: ${carsRes.warning}`);

  if (compRes.rows.length === 0 && carsRes.rows.length === 0 && warnings.length > 0) {
    throw new Error(`RG_API_SYNC_FAILED: تعذر سحب بيانات الشركات أو سيارات الشركات من Rental Gate API (${warnings.join(' | ')})`);
  }

  return {
    companiesCount: compRes.rows.length,
    carsCount: carsRes.rows.length,
    rawCompanies: compRes.rows,
    rawCars: carsRes.rows,
    endpointsUsed: {
      companies: compRes.endpointUsed,
      companyCars: carsRes.endpointUsed
    },
    warnings
  };
}
