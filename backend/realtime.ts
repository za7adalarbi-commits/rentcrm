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
  version?: number;
  instanceId?: string;
}

const PG_CHANNEL = 'crm_sync_events';
const PROCESS_INSTANCE_ID = `INST_${crypto.randomBytes(4).toString('hex')}`;

const emitter = new EventEmitter();
emitter.setMaxListeners(500);

let pgListenClient: pg.Client | null = null;
let pgListenActive = false;
let pgListenRetryTimer: ReturnType<typeof setTimeout> | null = null;
let lastListenConnStr = '';

let gwListenActive = false;
let gwListenAbort: AbortController | null = null;
let gwListenRetryTimer: ReturnType<typeof setTimeout> | null = null;
let gwLastSeq = 0;
let gwRetryAttempt = 0;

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
  try {
    emitter.emit('crm_event', {
      ...event,
      instanceId: event.instanceId || PROCESS_INSTANCE_ID
    });
  } catch {
    // Non-fatal
  }
}

export function subscribeCrmEvents(listener: (event: CrmRealtimeEvent) => void): () => void {
  emitter.on('crm_event', listener);
  return () => {
    emitter.off('crm_event', listener);
  };
}

export async function publishPgNotify(executor: DbExecutor | null | undefined, event: CrmRealtimeEvent): Promise<void> {
  if (!executor || typeof executor.query !== 'function') return;
  try {
    const payloadStr = JSON.stringify({
      type: event.type,
      action: event.action,
      at: event.at,
      actorId: event.actorId || '',
      originTabId: event.originTabId || '',
      scopes: Array.isArray(event.scopes) ? event.scopes : [],
      entityIds: Array.isArray(event.entityIds) ? event.entityIds : [],
      version: event.version || 0,
      instanceId: PROCESS_INSTANCE_ID
    });
    if (payloadStr.length > 7500) {
      const compact = JSON.stringify({
        type: event.type,
        action: event.action,
        at: event.at,
        actorId: event.actorId || '',
        originTabId: event.originTabId || '',
        scopes: Array.isArray(event.scopes) ? event.scopes : [],
        version: event.version || 0,
        instanceId: PROCESS_INSTANCE_ID
      });
      await executor.query(`SELECT pg_notify($1, $2)`, [PG_CHANNEL, compact]);
      return;
    }
    await executor.query(`SELECT pg_notify($1, $2)`, [PG_CHANNEL, payloadStr]);
  } catch {
    // Graceful no-op for mock executors or transient notification failures
  }
}

function startGatewayRealtimeListener(): void {
  const cfg = getGatewayConfig();
  if (!cfg.url || !cfg.token) return;
  if (gwListenActive) return;

  if (gwListenRetryTimer) {
    clearTimeout(gwListenRetryTimer);
    gwListenRetryTimer = null;
  }
  if (gwListenAbort) {
    try { gwListenAbort.abort(); } catch {}
    gwListenAbort = null;
  }

  gwListenActive = true;
  const controller = new AbortController();
  gwListenAbort = controller;

  const scheduleGwRetry = () => {
    gwListenActive = false;
    if (gwListenAbort === controller) {
      gwListenAbort = null;
    }
    if (!gwListenRetryTimer) {
      gwRetryAttempt = Math.min(gwRetryAttempt + 1, 5);
      const delayMs = Math.min(15000, 1500 * Math.pow(2, gwRetryAttempt - 1));
      gwListenRetryTimer = setTimeout(() => {
        gwListenRetryTimer = null;
        if (getDatabaseTransportMode() === 'gateway') {
          startGatewayRealtimeListener();
        }
      }, delayMs);
      if (typeof gwListenRetryTimer.unref === 'function') {
        gwListenRetryTimer.unref();
      }
    }
  };

  (async () => {
    try {
      const resp = await openGatewayRealtimeStream(gwLastSeq, controller.signal);
      if (!resp.ok || !resp.body) {
        scheduleGwRetry();
        return;
      }
      gwRetryAttempt = 0;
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
          if (evId && Number(evId) > gwLastSeq) {
            gwLastSeq = Number(evId);
          }
          if (evName === 'crm' && dataLines.length > 0) {
            try {
              const parsed = JSON.parse(dataLines.join('\n')) as CrmRealtimeEvent & { seq?: number };
              if (parsed && typeof parsed === 'object') {
                if (typeof parsed.seq === 'number' && parsed.seq > gwLastSeq) {
                  gwLastSeq = parsed.seq;
                }
                if (parsed.instanceId !== PROCESS_INSTANCE_ID) {
                  emitter.emit('crm_event', parsed);
                }
              }
            } catch {
              // Ignore malformed event
            }
          } else if (evName === 'ready' && dataLines.length > 0) {
            try {
              const readyObj = JSON.parse(dataLines.join('\n'));
              if (typeof readyObj?.latestSeq === 'number' && readyObj.latestSeq > gwLastSeq) {
                gwLastSeq = readyObj.latestSeq;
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

export function stopPgRealtimeListener(): void {
  gwListenActive = false;
  if (gwListenRetryTimer) {
    clearTimeout(gwListenRetryTimer);
    gwListenRetryTimer = null;
  }
  if (gwListenAbort) {
    try { gwListenAbort.abort(); } catch {}
    gwListenAbort = null;
  }
  gwLastSeq = 0;
  gwRetryAttempt = 0;

  pgListenActive = false;
  lastListenConnStr = '';
  if (pgListenRetryTimer) {
    clearTimeout(pgListenRetryTimer);
    pgListenRetryTimer = null;
  }
  if (pgListenClient) {
    try { void pgListenClient.end().catch(() => undefined); } catch {}
    pgListenClient = null;
  }
}

export function ensurePgRealtimeListener(connectionString?: string): void {
  if (getDatabaseTransportMode() === 'gateway') {
    startGatewayRealtimeListener();
    return;
  }

  const clean = sanitizePostgresConnectionString(connectionString || '');
  if (!clean || !/^postgres(ql)?:\/\//i.test(clean)) return;
  if (pgListenActive && lastListenConnStr === clean) return;

  lastListenConnStr = clean;
  if (pgListenRetryTimer) {
    clearTimeout(pgListenRetryTimer);
    pgListenRetryTimer = null;
  }
  if (pgListenClient) {
    try {
      void pgListenClient.end().catch(() => undefined);
    } catch {
      // ignore
    }
    pgListenClient = null;
  }

  pgListenActive = true;
  const client = new pg.Client({
    connectionString: clean,
    ssl: shouldUseSsl(clean) ? { rejectUnauthorized: false } : undefined,
    connectionTimeoutMillis: 15000
  });
  pgListenClient = client;

  const scheduleRetry = () => {
    pgListenActive = false;
    if (pgListenClient === client) {
      pgListenClient = null;
    }
    try {
      void client.end().catch(() => undefined);
    } catch {
      // ignore
    }
    if (!pgListenRetryTimer && lastListenConnStr) {
      pgListenRetryTimer = setTimeout(() => {
        pgListenRetryTimer = null;
        ensurePgRealtimeListener(lastListenConnStr);
      }, 5000);
      if (typeof pgListenRetryTimer.unref === 'function') {
        pgListenRetryTimer.unref();
      }
    }
  };

  client.on('notification', (msg) => {
    if (msg.channel !== PG_CHANNEL || !msg.payload) return;
    try {
      const parsed = JSON.parse(msg.payload) as CrmRealtimeEvent;
      if (!parsed || typeof parsed !== 'object') return;
      if (parsed.instanceId === PROCESS_INSTANCE_ID) return;
      emitter.emit('crm_event', parsed);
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
