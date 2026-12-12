import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import pg from 'pg';
import { getDatabaseTransportMode, sanitizePostgresConnectionString, type DbExecutor } from './db.js';
import { getGatewayConfig, openGatewayRealtimeStream } from './gatewayDb.js';

export interface CrmRealtimeEvent {
  type: 'delta' | 'announcement' | 'lock' | 'settings';
  action: string;
  at: string;
  actorId?: string;
  originTabId?: string;
  scopes?: string[];
  entityIds?: string[];
  entityType?: string;
  eventId?: string;
  seq?: number;
  emittedAtMs?: number;
  version?: number;
  instanceId?: string;
}

const PG_CHANNEL = 'crm_sync_events';
const REALTIME_SINGLETON_SYMBOL = Symbol.for('rental_gate.realtime_singleton_v1');

interface GlobalRealtimeState {
  instanceId: string;
  emitter: EventEmitter;
  pgListenClient: pg.Client | null;
  pgListenActive: boolean;
  pgListenRetryTimer: ReturnType<typeof setTimeout> | null;
  lastListenConnStr: string;
  gwListenActive: boolean;
  gwListenAbort: AbortController | null;
  gwListenRetryTimer: ReturnType<typeof setTimeout> | null;
  gwLastSeq: number;
  gwRetryAttempt: number;
}

function getRealtimeState(): GlobalRealtimeState {
  const g = globalThis as Record<PropertyKey, any>;
  if (!g[REALTIME_SINGLETON_SYMBOL]) {
    const ev = new EventEmitter();
    ev.setMaxListeners(500);
    g[REALTIME_SINGLETON_SYMBOL] = {
      instanceId: `INST_${crypto.randomBytes(4).toString('hex')}`,
      emitter: ev,
      pgListenClient: null,
      pgListenActive: false,
      pgListenRetryTimer: null,
      lastListenConnStr: '',
      gwListenActive: false,
      gwListenAbort: null,
      gwListenRetryTimer: null,
      gwLastSeq: 0,
      gwRetryAttempt: 0
    } satisfies GlobalRealtimeState;
  }
  return g[REALTIME_SINGLETON_SYMBOL] as GlobalRealtimeState;
}

export function isDirectPgListenAllowed(connectionString?: string): boolean {
  if (process.env.VERCEL === '1' || Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME)) {
    return false;
  }
  const clean = sanitizePostgresConnectionString(connectionString || '');
  if (!clean || !/^postgres(ql)?:\/\//i.test(clean)) {
    return false;
  }
  if (/(?:-pooler\.|pgbouncer=true|pooler\.|pooler=true|:(?:6432|6543)(?:\/|\?|$))/i.test(clean) && process.env.PG_LISTEN_FORCE !== '1') {
    // PgBouncer / Layerbase / Neon transaction poolers do not support persistent LISTEN/NOTIFY and pin pooler connections
    return false;
  }
  return true;
}

function shouldUseSsl(connectionString: string): boolean {
  const lower = connectionString.toLowerCase();
  if (lower.includes('sslmode=disable') || process.env.PGSSLMODE === 'disable') {
    return false;
  }
  if (lower.includes('localhost') || lower.includes('127.0.0.1')) {
    return lower.includes('sslmode=require');
  }
  return true;
}

export function broadcastCrmEvent(event: CrmRealtimeEvent): void {
  const state = getRealtimeState();
  try {
    const resolvedEventId = event.eventId || `EVT_${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    const resolvedEmittedAtMs = typeof event.emittedAtMs === 'number' && event.emittedAtMs > 0 ? event.emittedAtMs : Date.now();
    state.emitter.emit('crm_event', {
      ...event,
      eventId: resolvedEventId,
      emittedAtMs: resolvedEmittedAtMs,
      instanceId: event.instanceId || state.instanceId
    });
  } catch {
    // Non-fatal
  }
}

export function subscribeCrmEvents(listener: (event: CrmRealtimeEvent) => void): () => void {
  const state = getRealtimeState();
  state.emitter.on('crm_event', listener);
  return () => {
    state.emitter.off('crm_event', listener);
  };
}

export async function publishPgNotify(executor: DbExecutor | null | undefined, event: CrmRealtimeEvent): Promise<void> {
  if (!executor || typeof executor.query !== 'function') return;
  const state = getRealtimeState();
  const emittedAtMs = typeof event.emittedAtMs === 'number' && event.emittedAtMs > 0 ? event.emittedAtMs : Date.now();
  const eventId = event.eventId || `EVT_${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  try {
    const payloadStr = JSON.stringify({
      type: event.type,
      action: event.action,
      at: event.at,
      emittedAtMs,
      actorId: event.actorId || '',
      originTabId: event.originTabId || '',
      scopes: Array.isArray(event.scopes) ? event.scopes : [],
      entityIds: Array.isArray(event.entityIds) ? event.entityIds : [],
      entityType: event.entityType || '',
      eventId,
      seq: event.seq || 0,
      version: event.version || 0,
      instanceId: state.instanceId
    });
    if (payloadStr.length > 7500) {
      const compact = JSON.stringify({
        type: event.type,
        action: event.action,
        at: event.at,
        emittedAtMs,
        actorId: event.actorId || '',
        originTabId: event.originTabId || '',
        scopes: Array.isArray(event.scopes) ? event.scopes : [],
        entityType: event.entityType || '',
        eventId,
        seq: event.seq || 0,
        version: event.version || 0,
        instanceId: state.instanceId
      });
      await executor.query(`SELECT pg_notify($1::text, $2::text)`, [PG_CHANNEL, compact]);
      return;
    }
    await executor.query(`SELECT pg_notify($1::text, $2::text)`, [PG_CHANNEL, payloadStr]);
  } catch {
    // Graceful no-op for mock executors or transient notification failures
  }
}

function startGatewayRealtimeListener(): void {
  const state = getRealtimeState();
  const cfg = getGatewayConfig();
  if (!cfg.url || !cfg.token) return;
  if (state.gwListenActive) return;

  if (state.gwListenRetryTimer) {
    clearTimeout(state.gwListenRetryTimer);
    state.gwListenRetryTimer = null;
  }
  if (state.gwListenAbort) {
    try { state.gwListenAbort.abort(); } catch {}
    state.gwListenAbort = null;
  }

  state.gwListenActive = true;
  const controller = new AbortController();
  state.gwListenAbort = controller;

  const scheduleGwRetry = () => {
    state.gwListenActive = false;
    if (state.gwListenAbort === controller) {
      state.gwListenAbort = null;
    }
    if (!state.gwListenRetryTimer) {
      state.gwRetryAttempt = Math.min(state.gwRetryAttempt + 1, 5);
      const delayMs = Math.min(15000, 1500 * Math.pow(2, state.gwRetryAttempt - 1));
      state.gwListenRetryTimer = setTimeout(() => {
        state.gwListenRetryTimer = null;
        if (getDatabaseTransportMode() === 'gateway') {
          startGatewayRealtimeListener();
        }
      }, delayMs);
      if (typeof state.gwListenRetryTimer.unref === 'function') {
        state.gwListenRetryTimer.unref();
      }
    }
  };

  (async () => {
    try {
      const resp = await openGatewayRealtimeStream(state.gwLastSeq, controller.signal);
      if (!resp.ok || !resp.body) {
        scheduleGwRetry();
        return;
      }
      state.gwRetryAttempt = 0;
      const reader = resp.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buf = '';
      while (!controller.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let sepIdx = buf.indexOf('\n\n');
        while (sepIdx !== -1) {
          const frame = buf.slice(0, sepIdx);
          buf = buf.slice(sepIdx + 2);
          sepIdx = buf.indexOf('\n\n');

          let evName = 'message';
          let evId = '';
          const dataLines: string[] = [];
          for (const rawLine of frame.split(/\r?\n/)) {
            if (!rawLine || rawLine.startsWith(':')) continue;
            if (rawLine.startsWith('event:')) evName = rawLine.slice(6).trim();
            else if (rawLine.startsWith('id:')) evId = rawLine.slice(3).trim();
            else if (rawLine.startsWith('data:')) dataLines.push(rawLine.slice(5).trim());
          }
          if (evId && Number(evId) > state.gwLastSeq) {
            state.gwLastSeq = Number(evId);
          }
          if (evName === 'crm' && dataLines.length > 0) {
            try {
              const parsed = JSON.parse(dataLines.join('\n')) as CrmRealtimeEvent & { seq?: number };
              if (parsed && typeof parsed === 'object') {
                if (typeof parsed.seq === 'number' && parsed.seq > state.gwLastSeq) {
                  state.gwLastSeq = parsed.seq;
                }
                if (parsed.instanceId !== state.instanceId) {
                  state.emitter.emit('crm_event', parsed);
                }
              }
            } catch {
              // Ignore malformed event
            }
          } else if (evName === 'ready' && dataLines.length > 0) {
            try {
              const readyObj = JSON.parse(dataLines.join('\n'));
              if (typeof readyObj?.latestSeq === 'number' && readyObj.latestSeq > state.gwLastSeq) {
                state.gwLastSeq = readyObj.latestSeq;
              }
            } catch {
              // Ignore
            }
          }
        }
      }
      scheduleGwRetry();
    } catch {
      scheduleGwRetry();
    }
  })();
}

function stopDirectPgListenerOnly(state: GlobalRealtimeState): void {
  state.pgListenActive = false;
  state.lastListenConnStr = '';
  if (state.pgListenRetryTimer) {
    clearTimeout(state.pgListenRetryTimer);
    state.pgListenRetryTimer = null;
  }
  if (state.pgListenClient) {
    try { void state.pgListenClient.end().catch(() => undefined); } catch {}
    state.pgListenClient = null;
  }
}

export function stopPgRealtimeListener(): void {
  const state = getRealtimeState();
  state.gwListenActive = false;
  if (state.gwListenRetryTimer) {
    clearTimeout(state.gwListenRetryTimer);
    state.gwListenRetryTimer = null;
  }
  if (state.gwListenAbort) {
    try { state.gwListenAbort.abort(); } catch {}
    state.gwListenAbort = null;
  }
  state.gwLastSeq = 0;
  state.gwRetryAttempt = 0;

  stopDirectPgListenerOnly(state);
}

export function ensurePgRealtimeListener(connectionString?: string): void {
  if (getDatabaseTransportMode() === 'gateway') {
    startGatewayRealtimeListener();
    return;
  }

  const state = getRealtimeState();
  if (!isDirectPgListenAllowed(connectionString)) {
    stopDirectPgListenerOnly(state);
    return;
  }

  const clean = sanitizePostgresConnectionString(connectionString || '');
  if (!clean || !/^postgres(ql)?:\/\//i.test(clean)) return;
  if (state.pgListenActive && state.lastListenConnStr === clean) return;

  state.lastListenConnStr = clean;
  if (state.pgListenRetryTimer) {
    clearTimeout(state.pgListenRetryTimer);
    state.pgListenRetryTimer = null;
  }
  if (state.pgListenClient) {
    try {
      void state.pgListenClient.end().catch(() => undefined);
    } catch {
      // ignore
    }
    state.pgListenClient = null;
  }

  state.pgListenActive = true;
  const client = new pg.Client({
    connectionString: clean,
    ssl: shouldUseSsl(clean) ? { rejectUnauthorized: false } : undefined,
    connectionTimeoutMillis: 15000
  });
  state.pgListenClient = client;

  const scheduleRetry = () => {
    state.pgListenActive = false;
    if (state.pgListenClient === client) {
      state.pgListenClient = null;
    }
    try {
      void client.end().catch(() => undefined);
    } catch {
      // ignore
    }
    if (!state.pgListenRetryTimer && state.lastListenConnStr && isDirectPgListenAllowed(state.lastListenConnStr)) {
      state.pgListenRetryTimer = setTimeout(() => {
        state.pgListenRetryTimer = null;
        ensurePgRealtimeListener(state.lastListenConnStr);
      }, 5000);
      if (typeof state.pgListenRetryTimer.unref === 'function') {
        state.pgListenRetryTimer.unref();
      }
    }
  };

  client.on('notification', (msg) => {
    if (msg.channel !== PG_CHANNEL || !msg.payload) return;
    try {
      const parsed = JSON.parse(msg.payload) as CrmRealtimeEvent;
      if (!parsed || typeof parsed !== 'object') return;
      if (parsed.instanceId === state.instanceId) return;
      state.emitter.emit('crm_event', parsed);
    } catch {
      // Ignore malformed payload
    }
  });

  client.on('error', () => {
    scheduleRetry();
  });
  client.on('end', () => {
    scheduleRetry();
  });

  client
    .connect()
    .then(() => client.query(`LISTEN ${PG_CHANNEL}`))
    .catch(() => {
      scheduleRetry();
    });
}
