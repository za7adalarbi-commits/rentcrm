import crypto from 'node:crypto';
import { crmCore, type AuthSession } from './auth.js';
import type { DbClient, DbExecutor } from './db.js';

export type ChangeOperationType = 'create' | 'update' | 'delete' | 'status' | 'assign' | 'restore' | 'sync';

export interface ChangeEventInput {
  entityType: string;
  entityId: string;
  operationType: ChangeOperationType | string;
  changedFields?: string[];
  payloadJson?: Record<string, any>;
  version?: number;
  rowVersion?: number;
  employeeId?: string;
  transactionId?: string;
  eventId?: string;
}

export interface ChangeEventRecord {
  seq: number;
  eventId: string;
  entityType: string;
  entityId: string;
  operationType: string;
  changedFields: string[];
  payloadJson: Record<string, any>;
  version: number;
  rowVersion: number;
  createdAt: string;
  employeeId: string;
  transactionId: string;
  deliveredCount: number;
  deliveryStatus: string;
  lastError: string;
}

const SENSITIVE_KEYS = new Set([
  'password',
  'passwordhash',
  'password_hash',
  'salt',
  'token',
  'tokenhash',
  'token_hash',
  'rgtoken',
  'rg_token',
  'api_token',
  'secret'
]);

function str(v: unknown, fallback = ''): string {
  if (v === null || v === undefined) return fallback;
  return String(v).trim();
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function sanitizeChangePayload(payload: Record<string, any> | undefined | null): Record<string, any> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {};
  }
  const out: Record<string, any> = {};
  for (const [k, val] of Object.entries(payload)) {
    if (SENSITIVE_KEYS.has(k.toLowerCase())) continue;
    if (val === undefined) continue;
    if (typeof val === 'string' && val.length > 4000) {
      out[k] = val.slice(0, 4000);
    } else {
      out[k] = val;
    }
  }
  return out;
}

export function redactChangeEventForUser(event: ChangeEventRecord, user: Record<string, any>): ChangeEventRecord | null {
  const entityLower = str(event.entityType).toLowerCase();
  const userId = str(user?.id);
  const roleKey = typeof crmCore.normalizeRoleKey === 'function'
    ? crmCore.normalizeRoleKey(user?.role)
    : str(user?.role).toLowerCase();
  const isPrivileged = roleKey === 'developer' || roleKey === 'admin' || roleKey === 'general_manager' || roleKey === 'supervisor';

  if (entityLower === 'activitylog' || entityLower === 'activity_log') {
    const canViewActivity = isPrivileged || (typeof crmCore.canUserPerform === 'function' && crmCore.canUserPerform(user, 'view_activity'));
    if (!canViewActivity) return null;
  }

  if (entityLower === 'employee' || entityLower === 'role' || entityLower === 'permission') {
    const canManageEmployees = isPrivileged || (typeof crmCore.canUserPerform === 'function' && crmCore.canUserPerform(user, 'manage_employees'));
    if (!canManageEmployees && str(event.entityId) !== userId) {
      return null;
    }
  }

  if (entityLower === 'notification') {
    const recEmp = str(event.payloadJson?.recipientEmployeeId || event.payloadJson?.recipient_employee_id);
    const recRole = str(event.payloadJson?.recipientRole || event.payloadJson?.recipient_role).toLowerCase();
    if (!isPrivileged) {
      const empMatch = !recEmp || recEmp === userId;
      const roleMatch = !recRole || recRole === roleKey;
      if (!empMatch && !roleMatch) return null;
    }
  }

  const canViewCustomerId = typeof crmCore.canUserViewCustomerId === 'function'
    ? crmCore.canUserViewCustomerId(user)
    : isPrivileged;

  if (!canViewCustomerId) {
    const clonedPayload = { ...event.payloadJson };
    let mutated = false;
    for (const sensitiveIdField of ['customerIdNumber', 'customer_id_number', 'idNumber', 'id_number']) {
      if (sensitiveIdField in clonedPayload) {
        delete clonedPayload[sensitiveIdField];
        mutated = true;
      }
    }
    const filteredFields = Array.isArray(event.changedFields)
      ? event.changedFields.filter((f) => !['customerIdNumber', 'customer_id_number', 'idNumber', 'id_number'].includes(String(f)))
      : [];
    if (mutated) {
      return {
        ...event,
        changedFields: filteredFields,
        payloadJson: clonedPayload
      };
    }
  }

  return event;
}

export async function recordChangeEvent(
  txOrExecutor: DbClient | DbExecutor | null | undefined,
  input: ChangeEventInput
): Promise<ChangeEventRecord | null> {
  if (!txOrExecutor || typeof txOrExecutor.query !== 'function') return null;

  const eventId = str(input.eventId) || `EVT_${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  const entityType = str(input.entityType || 'unknown');
  const entityId = str(input.entityId);
  const operationType = str(input.operationType || 'update');
  const changedFields = Array.isArray(input.changedFields)
    ? Array.from(new Set(input.changedFields.map((f) => str(f)).filter(Boolean))).slice(0, 60)
    : [];
  const payloadJson = sanitizeChangePayload(input.payloadJson);
  const version = Math.max(1, Math.floor(num(input.version, 1)));
  const rowVersion = Math.max(1, Math.floor(num(input.rowVersion, 1)));
  const employeeId = str(input.employeeId);
  const transactionId = str(input.transactionId) || `TX_${crypto.randomBytes(5).toString('hex').toUpperCase()}`;

  try {
    const res = await txOrExecutor.query<{
      seq: string | number;
      event_id: string;
      created_at: any;
    }>(
      `INSERT INTO change_events (
         event_id, entity_type, entity_id, operation_type,
         changed_fields, payload_json, version, row_version,
         employee_id, transaction_id, delivered_count, delivery_status, created_at
       ) VALUES (
         $1::text, $2::text, $3::text, $4::text,
         $5::jsonb, $6::jsonb, $7::bigint, $8::int,
         $9::text, $10::text, 0, 'recorded', NOW()
       )
       RETURNING seq, event_id, created_at`,
      [
        eventId,
        entityType,
        entityId,
        operationType,
        JSON.stringify(changedFields),
        JSON.stringify(payloadJson),
        version,
        rowVersion,
        employeeId,
        transactionId
      ]
    );
    const row = res?.rows?.[0];
    const seqNum = Math.max(0, Math.floor(num(row?.seq, 0)));
    const createdIso = row?.created_at instanceof Date
      ? row.created_at.toISOString()
      : (row?.created_at ? String(row.created_at) : new Date().toISOString());

    return {
      seq: seqNum,
      eventId: str(row?.event_id, eventId),
      entityType,
      entityId,
      operationType,
      changedFields,
      payloadJson,
      version: seqNum || version,
      rowVersion,
      createdAt: createdIso,
      employeeId,
      transactionId,
      deliveredCount: 0,
      deliveryStatus: 'recorded',
      lastError: ''
    };
  } catch {
    // Non-fatal on mocked unit DB executors without change_events table
    return null;
  }
}

export async function queryChangeEventsForSession(
  executor: DbExecutor,
  session: AuthSession,
  opts: { afterSeq?: number; limit?: number } = {}
): Promise<{ events: ChangeEventRecord[]; latestSeq: number; hasMoreEvents: boolean }> {
  const afterSeq = Math.max(0, Math.floor(num(opts.afterSeq, 0)));
  const limit = Math.max(1, Math.min(250, Math.floor(num(opts.limit, 120))));

  try {
    const [maxQ, eventsQ] = await Promise.all([
      executor.query<{ max_seq: string | number }>(
        `SELECT COALESCE(MAX(seq), 0)::bigint AS max_seq FROM change_events`
      ),
      executor.query<any>(
        `SELECT seq, event_id, entity_type, entity_id, operation_type,
                changed_fields, payload_json, version, row_version,
                created_at, employee_id, transaction_id,
                delivered_count, delivery_status, last_error
         FROM change_events
         WHERE seq > $1::bigint
         ORDER BY seq ASC
         LIMIT $2::int`,
        [afterSeq, limit + 1]
      )
    ]);

    const latestSeq = Math.max(afterSeq, Math.floor(num(maxQ?.rows?.[0]?.max_seq, 0)));
    const rawRows = Array.isArray(eventsQ?.rows) ? eventsQ.rows : [];
    const hasMoreEvents = rawRows.length > limit;
    const sliced = hasMoreEvents ? rawRows.slice(0, limit) : rawRows;

    const events: ChangeEventRecord[] = [];
    for (const r of sliced) {
      const record: ChangeEventRecord = {
        seq: Math.max(0, Math.floor(num(r.seq, 0))),
        eventId: str(r.event_id),
        entityType: str(r.entity_type),
        entityId: str(r.entity_id),
        operationType: str(r.operation_type),
        changedFields: Array.isArray(r.changed_fields) ? r.changed_fields.map((x: any) => str(x)).filter(Boolean) : [],
        payloadJson: (r.payload_json && typeof r.payload_json === 'object') ? r.payload_json : {},
        version: Math.max(1, Math.floor(num(r.version, num(r.seq, 1)))),
        rowVersion: Math.max(1, Math.floor(num(r.row_version, 1))),
        createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : str(r.created_at),
        employeeId: str(r.employee_id),
        transactionId: str(r.transaction_id),
        deliveredCount: Math.max(0, Math.floor(num(r.delivered_count, 0))),
        deliveryStatus: str(r.delivery_status, 'recorded'),
        lastError: str(r.last_error)
      };
      const visible = redactChangeEventForUser(record, session.user);
      if (visible) events.push(visible);
    }

    return {
      events,
      latestSeq,
      hasMoreEvents
    };
  } catch {
    return {
      events: [],
      latestSeq: afterSeq,
      hasMoreEvents: false
    };
  }
}

export async function markChangeEventsDelivered(
  executor: DbExecutor | null | undefined,
  eventIds: string[],
  errorMessage = ''
): Promise<void> {
  if (!executor || typeof executor.query !== 'function') return;
  const cleanIds = Array.from(new Set((eventIds || []).map((id) => str(id)).filter(Boolean)));
  if (!cleanIds.length) return;
  try {
    if (errorMessage) {
      await executor.query(
        `UPDATE change_events
         SET delivery_status = 'failed',
             last_error = $2::text
         WHERE event_id = ANY($1::text[])`,
        [cleanIds, str(errorMessage).slice(0, 500)]
      );
    } else {
      await executor.query(
        `UPDATE change_events
         SET delivered_count = COALESCE(delivered_count, 0) + 1,
             delivery_status = 'delivered',
             last_error = ''
         WHERE event_id = ANY($1::text[])`,
        [cleanIds]
      );
    }
  } catch {
    // Non-fatal delivery counter update
  }
}

export async function getChangeEventsTelemetry(executor: DbExecutor): Promise<{
  latestSeq: number;
  totalEvents24h: number;
  deliveredEvents24h: number;
  pendingEvents: number;
  failedEvents: number;
  lastEventAt: string;
  recentFailures: Array<{ eventId: string; entityType: string; lastError: string; createdAt: string }>;
}> {
  try {
    const [statsQ, failQ] = await Promise.all([
      executor.query<any>(
        `SELECT
           COALESCE(MAX(seq), 0)::bigint AS latest_seq,
           COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')::int AS total_24h,
           COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours' AND delivery_status = 'delivered')::int AS delivered_24h,
           COUNT(*) FILTER (WHERE delivery_status = 'recorded')::int AS pending_cnt,
           COUNT(*) FILTER (WHERE delivery_status = 'failed')::int AS failed_cnt,
           MAX(created_at) AS last_event_at
         FROM change_events`
      ),
      executor.query<any>(
        `SELECT event_id, entity_type, last_error, created_at
         FROM change_events
         WHERE delivery_status = 'failed'
         ORDER BY created_at DESC
         LIMIT 10`
      )
    ]);
    const row = statsQ?.rows?.[0] || {};
    return {
      latestSeq: Math.max(0, Math.floor(num(row.latest_seq, 0))),
      totalEvents24h: Math.max(0, Math.floor(num(row.total_24h, 0))),
      deliveredEvents24h: Math.max(0, Math.floor(num(row.delivered_24h, 0))),
      pendingEvents: Math.max(0, Math.floor(num(row.pending_cnt, 0))),
      failedEvents: Math.max(0, Math.floor(num(row.failed_cnt, 0))),
      lastEventAt: row.last_event_at instanceof Date ? row.last_event_at.toISOString() : str(row.last_event_at),
      recentFailures: (failQ?.rows || []).map((r: any) => ({
        eventId: str(r.event_id),
        entityType: str(r.entity_type),
        lastError: str(r.last_error),
        createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : str(r.created_at)
      }))
    };
  } catch {
    return {
      latestSeq: 0,
      totalEvents24h: 0,
      deliveredEvents24h: 0,
      pendingEvents: 0,
      failedEvents: 0,
      lastEventAt: '',
      recentFailures: []
    };
  }
}
