import { markChangeEventsDelivered, queryChangeEventsForSession } from '../backend/changeTracker.js';
import { isSseEventAllowedForSession, requireAuth, type AuthSession } from '../backend/auth.js';
import {
  createPgExecutor,
  ensureSchemaInitialized,
  getDatabaseTransportMode,
  getDatabaseUrl,
  isDatabaseConfigured
} from '../backend/db.js';
import { openGatewayRealtimeStream } from '../backend/gatewayDb.js';
import { ensurePgRealtimeListener, subscribeCrmEvents } from '../backend/realtime.js';
import { attachAppVersionHeaders } from '../backend/versionManifest.js';

function parseSinceParam(req: any): number {
  const headerId = req?.headers?.['last-event-id'] ?? req?.headers?.['Last-Event-ID'];
  const raw = req?.query?.since ?? headerId ?? 0;
  const n = Math.floor(Number(raw) || 0);
  return n > 0 ? n : 0;
}

function extractToken(req: any): string {
  const authHeader = String(req?.headers?.authorization || '').trim();
  const bearerToken = /^Bearer\s+/i.test(authHeader)
    ? authHeader.replace(/^Bearer\s+/i, '').trim()
    : '';
  const queryToken = String(req?.query?.token || '').trim();
  return bearerToken || queryToken;
}

export default async function handler(req: any, res: any) {
  const versionInfo = attachAppVersionHeaders(res);

  if (req?.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const rawToken = extractToken(req);
  if (!rawToken) {
    res.status(401).json({
      success: false,
      message: 'UNAUTHORIZED: يلزم تسجيل الدخول لفتح قناة التحديث اللحظي.',
      data: null,
      error: 'UNAUTHORIZED'
    });
    return;
  }

  let userId = 'sandbox';
  let authedSession: AuthSession | null = null;
  let sharedPgExec: ReturnType<typeof createPgExecutor> | null = null;
  if (isDatabaseConfigured()) {
    try {
      sharedPgExec = createPgExecutor();
      await ensureSchemaInitialized(sharedPgExec);
      authedSession = await requireAuth(sharedPgExec, rawToken);
      userId = authedSession.user.id;
    } catch (err: any) {
      res.status(401).json({
        success: false,
        message: String(err?.message || 'UNAUTHORIZED: الجلسة غير صالحة.'),
        data: null,
        error: 'UNAUTHORIZED'
      });
      return;
    }
  }

  const sinceSeq = parseSinceParam(req);
  const windowMs = Math.max(
    1500,
    Math.min(25_000, Number(process.env.VERCEL_SSE_WINDOW_MS || 8500) || 8500)
  );

  if (typeof res.setHeader === 'function') {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  }
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  const writeSse = (chunk: string) => {
    if (!res.writableEnded) {
      res.write(chunk);
    }
  };

  let lastSeq = sinceSeq;
  let closed = false;
  const abortController = new AbortController();

  const cleanupFns: Array<() => void> = [];
  const finishStream = (emitRotate: boolean) => {
    if (closed) return;
    closed = true;
    try {
      abortController.abort();
    } catch {}
    for (const fn of cleanupFns) {
      try {
        fn();
      } catch {}
    }
    if (emitRotate && !res.writableEnded) {
      writeSse(
        `event: rotate\ndata: ${JSON.stringify({ ok: true, lastSeq, at: new Date().toISOString() })}\n\n`
      );
    }
    if (!res.writableEnded) {
      res.end();
    }
  };

  if (typeof req?.on === 'function') {
    const onClose = () => finishStream(false);
    req.on('close', onClose);
    cleanupFns.push(() => {
      if (typeof req.off === 'function') req.off('close', onClose);
    });
  }

  const rotateTimer = setTimeout(() => {
    finishStream(true);
  }, windowMs);
  if (typeof rotateTimer.unref === 'function') {
    rotateTimer.unref();
  }
  cleanupFns.push(() => clearTimeout(rotateTimer));

  const transport = getDatabaseTransportMode();

  if (transport === 'gateway') {
    try {
      const upstream = await openGatewayRealtimeStream(sinceSeq, abortController.signal);
      if (!upstream.ok || !upstream.body) {
        writeSse(
          `retry: 2500\nevent: ready\ndata: ${JSON.stringify({ ok: true, userId, appVersion: versionInfo.version, degraded: true, lastSeq, at: new Date().toISOString() })}\n\n`
        );
        return;
      }

      writeSse(
        `retry: 500\nevent: ready\ndata: ${JSON.stringify({ ok: true, userId, appVersion: versionInfo.version, transport: 'gateway', lastSeq, at: new Date().toISOString() })}\n\n`
      );

      const reader = upstream.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buf = '';

      while (!closed && !abortController.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let sepIdx = buf.indexOf('\n\n');
        while (sepIdx !== -1) {
          const frame = buf.slice(0, sepIdx);
          buf = buf.slice(sepIdx + 2);
          sepIdx = buf.indexOf('\n\n');

          let evName = '';
          let evId = '';
          const dataLines: string[] = [];
          for (const rawLine of frame.split(/\r?\n/)) {
            if (!rawLine || rawLine.startsWith(':')) continue;
            if (rawLine.startsWith('event:')) evName = rawLine.slice(6).trim();
            else if (rawLine.startsWith('id:')) evId = rawLine.slice(3).trim();
            else if (rawLine.startsWith('data:')) dataLines.push(rawLine.slice(5).trim());
          }
          if (evId) {
            const parsedId = Number(evId);
            if (Number.isFinite(parsedId) && parsedId > lastSeq) {
              lastSeq = parsedId;
            }
          }
          if (evName === 'crm' && dataLines.length > 0) {
            const dataPayload = dataLines.join('\n');
            const idHeader = evId ? `id: ${evId}\n` : '';
            writeSse(`${idHeader}event: crm\ndata: ${dataPayload}\n\n`);
          } else if (evName === 'ready' && dataLines.length > 0) {
            try {
              const readyObj = JSON.parse(dataLines.join('\n'));
              if (typeof readyObj?.latestSeq === 'number' && readyObj.latestSeq > lastSeq) {
                lastSeq = readyObj.latestSeq;
              }
            } catch {}
          }
        }
      }
      if (!closed) {
        finishStream(true);
      }
    } catch {
      if (!closed) {
        finishStream(true);
      }
    }
    return;
  }

  const isServerless = process.env.VERCEL === '1' || Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  if (transport === 'pg' && !isServerless) {
    ensurePgRealtimeListener(getDatabaseUrl());
  }

  if (transport === 'pg' && sharedPgExec && authedSession) {
    try {
      const changeCatchup = await queryChangeEventsForSession(sharedPgExec, authedSession, {
        afterSeq: sinceSeq,
        limit: sinceSeq > 0 ? 50 : 1
      });
      if (sinceSeq > 0 && changeCatchup.events.length > 0) {
        const deliveredIds: string[] = [];
        for (const ce of changeCatchup.events) {
          if (ce.seq > lastSeq) lastSeq = ce.seq;
          deliveredIds.push(ce.eventId);
          const evData = {
            type: 'delta',
            action: ce.operationType || 'delta',
            entityType: ce.entityType,
            entityIds: ce.entityId ? [ce.entityId] : [],
            changedFields: ce.changedFields,
            eventId: ce.eventId,
            seq: ce.seq,
            rowVersion: ce.rowVersion,
            actorId: ce.employeeId,
            at: ce.createdAt,
            emittedAtMs: Date.now(),
            version: ce.seq
          };
          writeSse(`id: ${ce.seq}\nevent: crm\ndata: ${JSON.stringify(evData)}\n\n`);
        }
        void markChangeEventsDelivered(sharedPgExec, deliveredIds);
      } else if (changeCatchup.latestSeq > lastSeq) {
        lastSeq = changeCatchup.latestSeq;
      }
    } catch {
      // Fall through to legacy realtime_events catch-up
    }

    try {
      if (sinceSeq > 0) {
        const missed = await sharedPgExec.query<{
          seq: string | number;
          event_type: string;
          operation: string;
          actor_id: string;
          payload: any;
          created_at: any;
        }>(
          `SELECT seq, event_type, operation, actor_id, payload, created_at
           FROM realtime_events
           WHERE seq > $1::bigint
           ORDER BY seq ASC
           LIMIT 20`,
          [sinceSeq]
        );
        for (const r of missed.rows || []) {
          const seqNum = Number(r.seq || 0) || 0;
          if (seqNum > lastSeq) lastSeq = seqNum;
          const payloadObj = r.payload && typeof r.payload === 'object' ? r.payload : {};
          const evData = {
            type: (r.event_type || payloadObj.type || 'delta') as any,
            action: String(payloadObj.action || r.operation || 'delta'),
            entityType: String(payloadObj.entityType || ''),
            entityIds: Array.isArray(payloadObj.entityIds) ? payloadObj.entityIds : [],
            at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at || new Date().toISOString()),
            emittedAtMs: Date.now(),
            actorId: String(r.actor_id || payloadObj.actorId || ''),
            scopes: Array.isArray(payloadObj.scopes) ? payloadObj.scopes : [],
            seq: seqNum,
            version: seqNum
          };
          if (authedSession && !isSseEventAllowedForSession({ ...evData, payload: payloadObj }, authedSession)) {
            continue;
          }
          writeSse(`id: ${seqNum}\nevent: crm\ndata: ${JSON.stringify(evData)}\n\n`);
        }
      } else {
        const latestQ = await sharedPgExec.query<{ max_seq: string | number }>(
          `SELECT COALESCE(MAX(seq), 0) AS max_seq FROM realtime_events`
        );
        const maxSeq = Number(latestQ.rows?.[0]?.max_seq || 0) || 0;
        if (maxSeq > lastSeq) lastSeq = maxSeq;
      }
    } catch {
      // Non-fatal if realtime_events lookup is unavailable
    }
  }

  writeSse(
    `retry: 500\nevent: ready\ndata: ${JSON.stringify({ ok: true, userId, appVersion: versionInfo.version, transport, lastSeq, at: new Date().toISOString() })}\n\n`
  );

  const unsubscribe = subscribeCrmEvents((ev) => {
    if (closed || res.writableEnded) return;
    if (authedSession && !isSseEventAllowedForSession(ev, authedSession)) return;
    const seqVal = Number(ev.seq || ev.version || 0) || 0;
    if (seqVal > lastSeq) {
      lastSeq = seqVal;
    }
    const enriched = {
      ...ev,
      emittedAtMs: ev.emittedAtMs || Date.now()
    };
    const frameId = seqVal ? `id: ${seqVal}\n` : '';
    writeSse(`${frameId}event: crm\ndata: ${JSON.stringify(enriched)}\n\n`);
    if (sharedPgExec && ev.eventId) {
      void markChangeEventsDelivered(sharedPgExec, [ev.eventId]);
    }
  });
  cleanupFns.push(unsubscribe);
}

