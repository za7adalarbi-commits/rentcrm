import crypto from 'node:crypto';
import type { DbExecutor } from './db.js';
import { redactSensitiveText } from './logger.js';

export type ApiRequestDirection = 'inbound' | 'outbound';

export interface ApiRequestMetricEntry {
  id: string;
  requestId: string;
  correlationId: string;
  direction: ApiRequestDirection;
  endpoint: string;
  method: string;
  statusCode: number;
  durationMs: number;
  actorId: string;
  actorRole: string;
  errorMessage: string;
  createdAt: string;
}

const MAX_BUFFER = 250;
const ringBuffer: ApiRequestMetricEntry[] = [];

export function sanitizeEndpointForMonitor(rawUrl: unknown): string {
  const s = String(rawUrl ?? '').trim();
  if (!s) return '/';
  try {
    if (/^https?:\/\//i.test(s)) {
      const u = new URL(s);
      const safeParams = new URLSearchParams();
      u.searchParams.forEach((v, k) => {
        if (/token|secret|password|auth|key|jwt/i.test(k)) {
          safeParams.set(k, '[REDACTED]');
        } else {
          safeParams.set(k, redactSensitiveText(v).slice(0, 60));
        }
      });
      const qs = safeParams.toString();
      return `${u.origin}${u.pathname}${qs ? `?${qs}` : ''}`.slice(0, 320);
    }
  } catch {
    // fallback below
  }
  return redactSensitiveText(s)
    .replace(/([?&](?:token|secret|password|auth|syncSecret|rgToken)=)[^&\s]+/gi, '$1[REDACTED]')
    .slice(0, 320);
}

export async function recordApiRequestMetric(
  executor: DbExecutor | null,
  input: {
    id?: string;
    requestId?: string;
    correlationId?: string;
    direction?: ApiRequestDirection;
    endpoint: string;
    method?: string;
    statusCode?: number;
    durationMs?: number;
    actorId?: string;
    actorRole?: string;
    errorMessage?: string;
    createdAt?: string;
  }
): Promise<ApiRequestMetricEntry> {
  const entry: ApiRequestMetricEntry = {
    id: String(input.id || `REQ_${crypto.randomBytes(5).toString('hex').toUpperCase()}`),
    requestId: String(input.requestId || `rid_${crypto.randomBytes(6).toString('hex')}`),
    correlationId: String(input.correlationId || ''),
    direction: input.direction === 'outbound' ? 'outbound' : 'inbound',
    endpoint: sanitizeEndpointForMonitor(input.endpoint),
    method: String(input.method || 'POST').toUpperCase().slice(0, 12),
    statusCode: Math.max(0, Math.round(Number(input.statusCode || 0))),
    durationMs: Math.max(0, Math.round(Number(input.durationMs || 0))),
    actorId: String(input.actorId || '').slice(0, 80),
    actorRole: String(input.actorRole || '').slice(0, 40),
    errorMessage: redactSensitiveText(input.errorMessage || '').slice(0, 360),
    createdAt: String(input.createdAt || new Date().toISOString())
  };

  ringBuffer.unshift(entry);
  if (ringBuffer.length > MAX_BUFFER) {
    ringBuffer.length = MAX_BUFFER;
  }

  if (executor) {
    void executor
      .query(
        `INSERT INTO api_request_logs (
           id, request_id, correlation_id, direction, endpoint, method,
           status_code, duration_ms, actor_id, actor_role, error_message, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::timestamptz)`,
        [
          entry.id,
          entry.requestId,
          entry.correlationId,
          entry.direction,
          entry.endpoint,
          entry.method,
          entry.statusCode,
          entry.durationMs,
          entry.actorId,
          entry.actorRole,
          entry.errorMessage,
          entry.createdAt
        ]
      )
      .catch(() => undefined);
  }

  return entry;
}

export function getInMemoryApiRequestMetrics(limit = 100): ApiRequestMetricEntry[] {
  return ringBuffer.slice(0, Math.max(1, Math.min(MAX_BUFFER, limit)));
}

export async function queryApiRequestMetrics(
  executor: DbExecutor | null,
  filters: {
    direction?: string;
    statusGroup?: string;
    search?: string;
    limit?: number;
  } = {}
): Promise<{
  items: ApiRequestMetricEntry[];
  summary: {
    total: number;
    avgLatencyMs: number;
    maxLatencyMs: number;
    errorCount: number;
    status2xxCount: number;
    status4xxCount: number;
    status5xxCount: number;
    rateLimit429Count: number;
    networkErrorCount: number;
    outboundCount: number;
    inboundCount: number;
  };
}> {
  const limit = Math.max(10, Math.min(200, Number(filters.limit || 80) || 80));
  const merged = new Map<string, ApiRequestMetricEntry>();

  for (const item of ringBuffer) {
    merged.set(item.id, item);
  }

  if (executor) {
    try {
      const dbRes = await executor.query<any>(
        `SELECT id, request_id, correlation_id, direction, endpoint, method,
                status_code, duration_ms, actor_id, actor_role, error_message, created_at
         FROM api_request_logs
         ORDER BY created_at DESC
         LIMIT $1`,
        [limit]
      );
      for (const r of dbRes.rows || []) {
        const id = String(r.id || '');
        if (!id || merged.has(id)) continue;
        merged.set(id, {
          id,
          requestId: String(r.request_id || ''),
          correlationId: String(r.correlation_id || ''),
          direction: r.direction === 'outbound' ? 'outbound' : 'inbound',
          endpoint: sanitizeEndpointForMonitor(r.endpoint),
          method: String(r.method || 'POST'),
          statusCode: Number(r.status_code || 0),
          durationMs: Number(r.duration_ms || 0),
          actorId: String(r.actor_id || ''),
          actorRole: String(r.actor_role || ''),
          errorMessage: redactSensitiveText(r.error_message || ''),
          createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at || '')
        });
      }
    } catch {
      // Fallback gracefully to ringBuffer if api_request_logs is unavailable
    }
  }

  let items = Array.from(merged.values()).sort((a, b) =>
    String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  );

  const dirFilter = String(filters.direction || '').trim().toLowerCase();
  if (dirFilter === 'inbound' || dirFilter === 'outbound') {
    items = items.filter((i) => i.direction === dirFilter);
  }

  const statusGroup = String(filters.statusGroup || '').trim().toLowerCase();
  if (statusGroup === '2xx') {
    items = items.filter((i) => i.statusCode >= 200 && i.statusCode < 300);
  } else if (statusGroup === '4xx') {
    items = items.filter((i) => i.statusCode >= 400 && i.statusCode < 500);
  } else if (statusGroup === '5xx') {
    items = items.filter((i) => i.statusCode >= 500 || i.statusCode === 0);
  } else if (statusGroup === 'errors') {
    items = items.filter((i) => i.statusCode >= 400 || i.statusCode === 0 || Boolean(i.errorMessage));
  }

  const search = String(filters.search || '').trim().toLowerCase();
  if (search) {
    items = items.filter((i) =>
      i.endpoint.toLowerCase().includes(search) ||
      i.method.toLowerCase().includes(search) ||
      i.requestId.toLowerCase().includes(search) ||
      i.correlationId.toLowerCase().includes(search) ||
      i.errorMessage.toLowerCase().includes(search) ||
      String(i.statusCode).includes(search)
    );
  }

  const sliced = items.slice(0, limit);
  const total = sliced.length;
  const totalMs = sliced.reduce((acc, i) => acc + Math.max(0, i.durationMs || 0), 0);
  const maxLatencyMs = sliced.reduce((mx, i) => Math.max(mx, i.durationMs || 0), 0);
  const errorCount = sliced.filter((i) => i.statusCode >= 400 || i.statusCode === 0 || Boolean(i.errorMessage)).length;
  const status2xxCount = sliced.filter((i) => i.statusCode >= 200 && i.statusCode < 300).length;
  const status4xxCount = sliced.filter((i) => i.statusCode >= 400 && i.statusCode < 500).length;
  const status5xxCount = sliced.filter((i) => i.statusCode >= 500).length;
  const rateLimit429Count = sliced.filter((i) => i.statusCode === 429).length;
  const networkErrorCount = sliced.filter((i) => i.statusCode === 0 || (!i.statusCode && Boolean(i.errorMessage))).length;
  const outboundCount = sliced.filter((i) => i.direction === 'outbound').length;
  const inboundCount = sliced.filter((i) => i.direction === 'inbound').length;

  return {
    items: sliced,
    summary: {
      total,
      avgLatencyMs: total > 0 ? Math.round(totalMs / total) : 0,
      maxLatencyMs,
      errorCount,
      status2xxCount,
      status4xxCount,
      status5xxCount,
      rateLimit429Count,
      networkErrorCount,
      outboundCount,
      inboundCount
    }
  };
}
