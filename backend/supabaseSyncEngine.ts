import crypto from 'node:crypto';
import type { DbExecutor } from './db.js';
import {
  buildRgAuthHeaders,
  parseRgJsonResponseSafe,
  resolveSafeRgEndpointUrl,
  rgFetchWithRetry,
  validateAllowedRgExternalUrl
} from './rgApiClient.js';
import { resolveServerConfig } from './serverConfig.js';

export type SyncJobType = 'initial' | 'incremental' | 'scheduled' | 'manual' | 'targeted' | 'reconciliation';

const VOLATILE_HASH_KEYS = new Set([
  'synced_at',
  'last_sync_at',
  'updated_at',
  'created_at',
  'row_version',
  'search_tsv',
  'source_hash',
  'raw_json'
]);

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableSortValue);
  }
  if (value && typeof value === 'object') {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(src).sort()) {
      if (VOLATILE_HASH_KEYS.has(key)) continue;
      out[key] = stableSortValue(src[key]);
    }
    return out;
  }
  if (value === undefined) return null;
  return value;
}

export function computeCanonicalRecordHash(record: Record<string, unknown>): string {
  const canonical = JSON.stringify(stableSortValue(record));
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function diffRecordFields(
  existing: Record<string, any> | null,
  incoming: Record<string, any>,
  comparableFields: string[]
): string[] {
  if (!existing) return comparableFields.filter((f) => incoming[f] !== undefined);
  const changed: string[] = [];
  for (const field of comparableFields) {
    if (incoming[field] === undefined) continue;
    const prevVal = existing[field] === null || existing[field] === undefined ? '' : String(existing[field]);
    const nextVal = incoming[field] === null || incoming[field] === undefined ? '' : String(incoming[field]);
    if (prevVal !== nextVal) {
      changed.push(field);
    }
  }
  return changed;
}

function genId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

export async function startSyncJob(
  executor: DbExecutor,
  opts: {
    provider?: string;
    jobType: SyncJobType;
    triggeredBy?: string;
    checkpointBefore?: Record<string, any>;
  }
): Promise<string> {
  const jobId = genId('SJOB');
  await executor.query(
    `INSERT INTO sync_jobs (id, provider, job_type, status, triggered_by, checkpoint_before, started_at)
     VALUES ($1, $2, $3, 'running', $4, $5::jsonb, NOW())`,
    [
      jobId,
      String(opts.provider || 'rental_gate').trim(),
      opts.jobType,
      String(opts.triggeredBy || 'system').trim(),
      JSON.stringify(opts.checkpointBefore || {})
    ]
  );
  return jobId;
}

export async function finishSyncJob(
  executor: DbExecutor,
  jobId: string,
  stats: {
    status: 'completed' | 'partial' | 'failed' | 'cancelled';
    recordsReceived: number;
    recordsInserted: number;
    recordsUpdated: number;
    recordsUnchanged: number;
    recordsFailed: number;
    durationMs: number;
    checkpointAfter?: Record<string, any>;
    errorSummary?: string;
  }
): Promise<void> {
  await executor.query(
    `UPDATE sync_jobs
        SET status = $2,
            completed_at = NOW(),
            duration_ms = $3::int,
            records_received = $4::int,
            records_inserted = $5::int,
            records_updated = $6::int,
            records_unchanged = $7::int,
            records_failed = $8::int,
            checkpoint_after = $9::jsonb,
            error_summary = $10
      WHERE id = $1`,
    [
      jobId,
      stats.status,
      Math.max(0, Math.round(stats.durationMs)),
      Math.max(0, Math.round(stats.recordsReceived)),
      Math.max(0, Math.round(stats.recordsInserted)),
      Math.max(0, Math.round(stats.recordsUpdated)),
      Math.max(0, Math.round(stats.recordsUnchanged)),
      Math.max(0, Math.round(stats.recordsFailed)),
      JSON.stringify(stats.checkpointAfter || {}),
      String(stats.errorSummary || '').slice(0, 500)
    ]
  );
}

export async function recordSyncError(
  executor: DbExecutor,
  opts: {
    jobId?: string | null;
    provider?: string;
    externalId?: string;
    errorType: string;
    errorMessage: string;
  }
): Promise<void> {
  await executor.query(
    `INSERT INTO sync_errors (id, job_id, provider, external_id, error_type, error_message, status, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, 'open', NOW())`,
    [
      genId('SERR'),
      opts.jobId || null,
      String(opts.provider || 'rental_gate').trim(),
      String(opts.externalId || '').trim(),
      String(opts.errorType || 'SYNC_ERROR').slice(0, 80),
      String(opts.errorMessage || '').slice(0, 500)
    ]
  ).catch(() => undefined);
}

export async function recordSyncEvent(
  executor: DbExecutor,
  opts: {
    provider?: string;
    externalId: string;
    eventType: 'inserted' | 'updated' | 'unchanged' | 'reconciled' | 'error';
    oldHash?: string;
    newHash?: string;
    changedFields?: string[];
  }
): Promise<void> {
  await executor.query(
    `INSERT INTO sync_events (id, provider, external_id, event_type, old_hash, new_hash, changed_fields, processed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, NOW())`,
    [
      genId('SEVT'),
      String(opts.provider || 'rental_gate').trim(),
      String(opts.externalId || '').trim(),
      opts.eventType,
      String(opts.oldHash || ''),
      String(opts.newHash || ''),
      JSON.stringify(Array.isArray(opts.changedFields) ? opts.changedFields : [])
    ]
  ).catch(() => undefined);
}

export async function getSyncEngineDashboard(executor: DbExecutor) {
  const [jobsRes, errorsRes, eventsRes, checkpointsRes, connectionsRes, workerRes] = await Promise.all([
    executor.query<any>(
      `SELECT id, provider, job_type, status, triggered_by, started_at, completed_at, duration_ms,
              records_received, records_inserted, records_updated, records_unchanged, records_failed, error_summary
         FROM sync_jobs
        ORDER BY started_at DESC
        LIMIT 25`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT id, job_id, provider, external_id, error_type, error_message, retry_count, status, created_at
         FROM sync_errors
        WHERE status IN ('open', 'retrying')
        ORDER BY created_at DESC
        LIMIT 25`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT event_type, COUNT(*)::int AS cnt
         FROM sync_events
        WHERE processed_at >= NOW() - INTERVAL '24 hours'
        GROUP BY event_type`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT * FROM sync_checkpoints ORDER BY updated_at DESC LIMIT 10`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT id, provider, connection_name, status, configuration, last_success_at, last_error_at, last_error_message, updated_at
         FROM integration_connections
        ORDER BY provider ASC`
    ).catch(() => ({ rows: [] })),
    executor.query<any>(
      `SELECT * FROM sync_worker_state WHERE id = 'primary' LIMIT 1`
    ).catch(() => ({ rows: [] }))
  ]);

  const events24h: Record<string, number> = { inserted: 0, updated: 0, unchanged: 0, reconciled: 0, error: 0 };
  for (const r of eventsRes.rows || []) {
    const k = String(r.event_type || '');
    if (k in events24h) events24h[k] = Number(r.cnt || 0);
  }

  return {
    checkedAt: new Date().toISOString(),
    worker: workerRes.rows?.[0] || null,
    connections: connectionsRes.rows || [],
    checkpoints: checkpointsRes.rows || [],
    recentJobs: jobsRes.rows || [],
    openErrors: errorsRes.rows || [],
    events24h
  };
}

export async function targetedSyncReservation(
  executor: DbExecutor,
  externalIdRaw: string,
  opts: { triggeredBy?: string; fetchFn?: typeof fetch } = {}
) {
  const externalId = String(externalIdRaw || '').trim();
  if (!externalId) {
    throw new Error('VALIDATION_ERROR: معرف الحجز الخارجي (external_id) مطلوب للمزامنة المحددة.');
  }
  const startedMs = Date.now();
  const jobId = await startSyncJob(executor, {
    provider: 'rental_gate',
    jobType: 'targeted',
    triggeredBy: opts.triggeredBy || 'manual',
    checkpointBefore: { externalId }
  });

  try {
    const cfg = await resolveServerConfig(executor);
    const headers = buildRgAuthHeaders(cfg.rgToken);
    const rawUrl = resolveSafeRgEndpointUrl(cfg.rgApiBaseUrl, `reservations/${encodeURIComponent(externalId)}`);
    const safeUrl = validateAllowedRgExternalUrl(rawUrl);

    const resp = await rgFetchWithRetry(safeUrl, {
      fetchFn: opts.fetchFn,
      headers,
      maxRetries: 2,
      timeoutMs: 15000,
      endpointLabel: 'reservations/:id'
    });
    if (!resp.ok) {
      throw new Error(`RG_API_HTTP_${resp.status}: فشل جلب تفاصيل الحجز ${externalId} من المصدر.`);
    }
    const parsed = await parseRgJsonResponseSafe(resp, 'reservations/:id');
    const sourceRow = (parsed?.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data))
      ? parsed.data
      : parsed;

    if (!sourceRow || typeof sourceRow !== 'object') {
      throw new Error('RG_API_INVALID_PAYLOAD: الاستجابة لا تحتوي على بيانات حجز صالحة.');
    }

    const mappedIncoming: Record<string, any> = {
      external_id: externalId,
      customer_name: String(sourceRow.customerName ?? sourceRow.customer_name ?? sourceRow.user?.name ?? '').trim(),
      customer_phone: String(sourceRow.customerPhone ?? sourceRow.customer_phone ?? sourceRow.user?.phone ?? '').trim(),
      company_name: String(sourceRow.companyName ?? sourceRow.company_name ?? sourceRow.company?.name ?? '').trim(),
      branch_name: String(sourceRow.branchName ?? sourceRow.branch_name ?? sourceRow.branch?.name ?? '').trim(),
      car_name: String(sourceRow.carName ?? sourceRow.car_name ?? sourceRow.vehicle?.name ?? '').trim(),
      original_status_code: String(sourceRow.status ?? sourceRow.statusCode ?? '').trim(),
      total_amount: Number(sourceRow.totalAmount ?? sourceRow.total_amount ?? sourceRow.price ?? 0) || 0
    };

    const newHash = computeCanonicalRecordHash(mappedIncoming);
    const existingRes = await executor.query<any>(
      `SELECT id, external_id, source_reservation_id, source_hash,
              customer_name, customer_phone, company_name, branch_name, car_name,
              original_status_code, total_amount
         FROM reservations
        WHERE external_id = $1 OR source_reservation_id = $1 OR reservation_number = $1
        LIMIT 1`,
      [externalId]
    );
    const existing = existingRes.rows?.[0] || null;
    if (!existing) {
      await finishSyncJob(executor, jobId, {
        status: 'completed',
        recordsReceived: 1,
        recordsInserted: 0,
        recordsUpdated: 0,
        recordsUnchanged: 0,
        recordsFailed: 0,
        durationMs: Date.now() - startedMs,
        checkpointAfter: { externalId, outcome: 'not_present_locally' }
      });
      return { jobId, externalId, outcome: 'not_present_locally', changedFields: [], hash: newHash };
    }

    const oldHash = String(existing.source_hash || '');
    const comparableFields = Object.keys(mappedIncoming);
    const changedFields = diffRecordFields(existing, mappedIncoming, comparableFields);

    if (oldHash && oldHash === newHash && changedFields.length === 0) {
      await recordSyncEvent(executor, { externalId, eventType: 'unchanged', oldHash, newHash, changedFields: [] });
      await finishSyncJob(executor, jobId, {
        status: 'completed',
        recordsReceived: 1,
        recordsInserted: 0,
        recordsUpdated: 0,
        recordsUnchanged: 1,
        recordsFailed: 0,
        durationMs: Date.now() - startedMs,
        checkpointAfter: { externalId, outcome: 'unchanged' }
      });
      return { jobId, externalId, outcome: 'unchanged', changedFields: [], hash: newHash };
    }

    // Update ONLY changed source fields; preserve local notes, assignments, follow-ups, and problems
    await executor.query(
      `UPDATE reservations
          SET external_id = $2,
              customer_name = COALESCE(NULLIF($3, ''), customer_name),
              customer_phone = COALESCE(NULLIF($4, ''), customer_phone),
              company_name = COALESCE(NULLIF($5, ''), company_name),
              branch_name = COALESCE(NULLIF($6, ''), branch_name),
              car_name = COALESCE(NULLIF($7, ''), car_name),
              original_status_code = COALESCE(NULLIF($8, ''), original_status_code),
              total_amount = CASE WHEN $9::numeric > 0 THEN $9::numeric ELSE total_amount END,
              source_hash = $10,
              last_sync_at = NOW(),
              updated_at = NOW()
        WHERE id = $1`,
      [
        existing.id,
        externalId,
        mappedIncoming.customer_name,
        mappedIncoming.customer_phone,
        mappedIncoming.company_name,
        mappedIncoming.branch_name,
        mappedIncoming.car_name,
        mappedIncoming.original_status_code,
        mappedIncoming.total_amount,
        newHash
      ]
    );

    await recordSyncEvent(executor, { externalId, eventType: 'updated', oldHash, newHash, changedFields });
    await finishSyncJob(executor, jobId, {
      status: 'completed',
      recordsReceived: 1,
      recordsInserted: 0,
      recordsUpdated: 1,
      recordsUnchanged: 0,
      recordsFailed: 0,
      durationMs: Date.now() - startedMs,
      checkpointAfter: { externalId, outcome: 'updated', changedFields }
    });

    return { jobId, externalId, outcome: 'updated', changedFields, hash: newHash };
  } catch (err: any) {
    const msg = String(err?.message || 'TARGETED_SYNC_FAILED');
    await recordSyncError(executor, {
      jobId,
      externalId,
      errorType: msg.split(':')[0] || 'TARGETED_SYNC_FAILED',
      errorMessage: msg
    });
    await finishSyncJob(executor, jobId, {
      status: 'failed',
      recordsReceived: 0,
      recordsInserted: 0,
      recordsUpdated: 0,
      recordsUnchanged: 0,
      recordsFailed: 1,
      durationMs: Date.now() - startedMs,
      errorSummary: msg
    });
    throw err;
  }
}
