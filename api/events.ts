import { requireAuth } from '../backend/auth.js';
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
  if (isDatabaseConfigured()) {
    try {
      const exec = createPgExecutor();
      await ensureSchemaInitialized(exec);
      const session = await requireAuth(exec, rawToken);
      userId = session.user.id;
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

  if (transport === 'pg') {
    ensurePgRealtimeListener(getDatabaseUrl());
  }

  writeSse(
    `retry: 500\nevent: ready\ndata: ${JSON.stringify({ ok: true, userId, appVersion: versionInfo.version, transport, lastSeq, at: new Date().toISOString() })}\n\n`
  );

  const unsubscribe = subscribeCrmEvents((ev) => {
    if (closed || res.writableEnded) return;
    if (typeof ev.version === 'number' && ev.version > lastSeq) {
      lastSeq = ev.version;
    }
    const frameId = ev.version ? `id: ${ev.version}\n` : '';
    writeSse(`${frameId}event: crm\ndata: ${JSON.stringify(ev)}\n\n`);
  });
  cleanupFns.push(unsubscribe);

  const keepAlive = setInterval(() => {
    if (!closed && !res.writableEnded) {
      writeSse(`: ping ${Date.now()}\n\n`);
    }
  }, 4000);
  if (typeof keepAlive.unref === 'function') {
    keepAlive.unref();
  }
  cleanupFns.push(() => clearInterval(keepAlive));
}
