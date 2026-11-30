import crypto from 'node:crypto';

export interface GatewayFieldMeta {
  name: string;
  dataTypeID: number;
}

export interface GatewayQueryRequest {
  sql: string;
  params?: any[];
}

export interface GatewayQueryResponse<T = Record<string, any>> {
  rows: T[];
  rowCount: number | null;
  fields?: GatewayFieldMeta[];
  pool?: GatewayPoolSnapshot;
}

export interface GatewayTxBeginResponse {
  txId: string;
  pool?: GatewayPoolSnapshot;
}

export interface GatewayPoolSnapshot {
  totalCount: number;
  idleCount: number;
  waitingCount: number;
  maxPoolSize: number;
  activeTransactions: number;
}

export interface GatewayRealtimeEventRecord {
  seq: number;
  at: string;
  channel: string;
  payload: Record<string, any>;
}

export interface GatewayHealthResponse {
  ok: boolean;
  service: string;
  connected: boolean;
  latencyMs: number;
  pgVersion?: string;
  database?: string;
  listenerActive: boolean;
  latestSeq: number;
  pool: GatewayPoolSnapshot;
  uptimeSeconds: number;
  error?: string;
}

const MAX_CLOCK_SKEW_MS = 60_000;
const NONCE_TTL_MS = 90_000;

export function deriveHmacSecret(token: string, explicitHmacSecret?: string): string {
  const cleanExplicit = String(explicitHmacSecret || '').trim();
  if (cleanExplicit) return cleanExplicit;
  const cleanToken = String(token || '').trim();
  if (!cleanToken) return '';
  return crypto.createHash('sha256').update(`RG_GATEWAY_HMAC::${cleanToken}`, 'utf8').digest('hex');
}

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function computeGatewaySignature(opts: {
  hmacSecret: string;
  timestamp: string;
  nonce: string;
  method: string;
  pathWithQuery: string;
  bodyText: string;
}): string {
  const bodyHash = sha256Hex(opts.bodyText || '');
  const canonical = `${opts.timestamp}\n${opts.nonce}\n${opts.method.toUpperCase()}\n${opts.pathWithQuery}\n${bodyHash}`;
  return crypto.createHmac('sha256', opts.hmacSecret).update(canonical, 'utf8').digest('hex');
}

export function buildGatewayAuthHeaders(opts: {
  token: string;
  hmacSecret?: string;
  method: string;
  pathWithQuery: string;
  bodyText?: string;
  nowMs?: number;
}): Record<string, string> {
  const token = String(opts.token || '').trim();
  const hmacSecret = deriveHmacSecret(token, opts.hmacSecret);
  const timestamp = String(opts.nowMs ?? Date.now());
  const nonce = crypto.randomBytes(16).toString('hex');
  const signature = computeGatewaySignature({
    hmacSecret,
    timestamp,
    nonce,
    method: opts.method,
    pathWithQuery: opts.pathWithQuery,
    bodyText: opts.bodyText || ''
  });

  return {
    Authorization: `Bearer ${token}`,
    'X-RG-Timestamp': timestamp,
    'X-RG-Nonce': nonce,
    'X-RG-Signature': signature
  };
}

export class NonceReplayGuard {
  private readonly seen = new Map<string, number>();

  checkAndRecord(nonce: string, nowMs: number = Date.now()): boolean {
    if (!nonce || nonce.length < 16 || nonce.length > 128) return false;
    if (this.seen.size > 5000) {
      for (const [k, exp] of this.seen.entries()) {
        if (exp <= nowMs) this.seen.delete(k);
      }
      if (this.seen.size > 10000) {
        this.seen.clear();
      }
    }
    const existing = this.seen.get(nonce);
    if (existing && existing > nowMs) {
      return false;
    }
    this.seen.set(nonce, nowMs + NONCE_TTL_MS);
    return true;
  }
}

function timingSafeHexOrTextEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function verifyGatewayAuthHeaders(opts: {
  headers: Record<string, string | string[] | undefined>;
  method: string;
  pathWithQuery: string;
  bodyText: string;
  expectedToken: string;
  expectedHmacSecret?: string;
  nonceGuard?: NonceReplayGuard;
  nowMs?: number;
}): { ok: boolean; status: number; error: string } {
  const expectedToken = String(opts.expectedToken || '').trim();
  if (!expectedToken) {
    return { ok: false, status: 503, error: 'GATEWAY_MISCONFIGURED' };
  }

  const readHeader = (name: string): string => {
    const lowerTarget = name.toLowerCase();
    let val = opts.headers[lowerTarget] ?? opts.headers[name];
    if (val === undefined) {
      for (const [k, v] of Object.entries(opts.headers)) {
        if (k.toLowerCase() === lowerTarget) {
          val = v;
          break;
        }
      }
    }
    if (Array.isArray(val)) return String(val[0] || '').trim();
    return String(val || '').trim();
  };

  const authHeader = readHeader('authorization');
  const bearer = /^Bearer\s+(.+)$/i.exec(authHeader)?.[1]?.trim() || '';
  if (!bearer || !timingSafeHexOrTextEqual(bearer, expectedToken)) {
    return { ok: false, status: 401, error: 'UNAUTHORIZED_TOKEN' };
  }

  const timestamp = readHeader('x-rg-timestamp');
  const nonce = readHeader('x-rg-nonce');
  const signature = readHeader('x-rg-signature');
  if (!timestamp || !nonce || !signature) {
    return { ok: false, status: 401, error: 'MISSING_HMAC_HEADERS' };
  }

  const tsNum = Number(timestamp);
  const nowMs = opts.nowMs ?? Date.now();
  if (!Number.isFinite(tsNum) || Math.abs(nowMs - tsNum) > MAX_CLOCK_SKEW_MS) {
    return { ok: false, status: 401, error: 'EXPIRED_TIMESTAMP' };
  }

  if (opts.nonceGuard && !opts.nonceGuard.checkAndRecord(nonce, nowMs)) {
    return { ok: false, status: 401, error: 'REPLAY_NONCE_REJECTED' };
  }

  const hmacSecret = deriveHmacSecret(expectedToken, opts.expectedHmacSecret);
  const expectedSig = computeGatewaySignature({
    hmacSecret,
    timestamp,
    nonce,
    method: opts.method,
    pathWithQuery: opts.pathWithQuery,
    bodyText: opts.bodyText || ''
  });

  if (!timingSafeHexOrTextEqual(signature.toLowerCase(), expectedSig.toLowerCase())) {
    return { ok: false, status: 401, error: 'INVALID_HMAC_SIGNATURE' };
  }

  return { ok: true, status: 200, error: '' };
}

/**
 * Strips SQL comments, single-quoted string literals, double-quoted identifiers,
 * and dollar-quoted blocks so structural SQL inspection cannot be fooled by text payloads
 * and does not falsely flag words inside legitimate string values.
 */
export function stripSqlLiteralsAndComments(sql: string): string {
  const src = String(sql || '');
  let out = '';
  let i = 0;
  const n = src.length;

  while (i < n) {
    const ch = src[i];
    const next = src[i + 1] || '';

    // Line comment: -- ...
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      out += ' ';
      continue;
    }

    // Block comment: /* ... */
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }

    // Single-quoted string literal (handle E'...' and '' escapes)
    if (ch === '\'') {
      const isEscaped = i > 0 && (src[i - 1] === 'e' || src[i - 1] === 'E');
      i++;
      while (i < n) {
        if (isEscaped && src[i] === '\\') {
          i += 2;
          continue;
        }
        if (src[i] === '\'') {
          if (src[i + 1] === '\'') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      out += " '' ";
      continue;
    }

    // Double-quoted identifier: "..."
    if (ch === '"') {
      i++;
      while (i < n) {
        if (src[i] === '"') {
          if (src[i + 1] === '"') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      out += ' "" ';
      continue;
    }

    // Dollar-quoted string: $tag$...$tag$
    if (ch === '$') {
      const tagMatch = src.slice(i).match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (tagMatch) {
        const tag = tagMatch[0];
        const endIdx = src.indexOf(tag, i + tag.length);
        if (endIdx !== -1) {
          i = endIdx + tag.length;
          out += ' $$ ';
          continue;
        }
      }
    }

    out += ch;
    i++;
  }

  return out.replace(/\s+/g, ' ').trim();
}

export function validateGatewaySqlPolicy(
  sql: string,
  mode: 'query' | 'tx'
): { allowed: boolean; reason: string } {
  const raw = String(sql || '').trim();
  if (!raw) {
    return { allowed: false, reason: 'SQL_EMPTY' };
  }
  if (raw.length > 250_000) {
    return { allowed: false, reason: 'SQL_TOO_LARGE' };
  }

  const stripped = stripSqlLiteralsAndComments(raw);
  if (!stripped) {
    return { allowed: false, reason: 'SQL_EMPTY_AFTER_STRIP' };
  }

  // Enforce single statement (allow optional trailing semicolon)
  const withoutTrailingSemi = stripped.replace(/;\s*$/, '').trim();
  if (!withoutTrailingSemi) {
    return { allowed: false, reason: 'SQL_EMPTY_STATEMENT' };
  }
  if (withoutTrailingSemi.includes(';')) {
    return { allowed: false, reason: 'SQL_MULTI_STATEMENT_BLOCKED' };
  }

  const upper = withoutTrailingSemi.toUpperCase();

  // Block destructive DDL, privilege escalation, OS/file access, and raw listener control
  if (/\bDROP\s+(DATABASE|SCHEMA|TABLE|VIEW|MATERIALIZED\s+VIEW|INDEX|FUNCTION|PROCEDURE|TRIGGER|ROLE|USER|GROUP|EXTENSION|TYPE|SEQUENCE)\b/.test(upper)) {
    return { allowed: false, reason: 'SQL_DESTRUCTIVE_DROP_BLOCKED' };
  }
  if (/\bTRUNCATE\b/.test(upper)) {
    return { allowed: false, reason: 'SQL_TRUNCATE_BLOCKED' };
  }
  if (/\bCREATE\s+(DATABASE|ROLE|USER|GROUP|FUNCTION|PROCEDURE|TRIGGER|EVENT\s+TRIGGER)\b/.test(upper)) {
    return { allowed: false, reason: 'SQL_DANGEROUS_CREATE_BLOCKED' };
  }
  if (/\bALTER\s+(SYSTEM|DATABASE|ROLE|USER|GROUP)\b/.test(upper)) {
    return { allowed: false, reason: 'SQL_DANGEROUS_ALTER_BLOCKED' };
  }
  if (/\b(GRANT|REVOKE)\b/.test(upper)) {
    return { allowed: false, reason: 'SQL_PRIVILEGE_CHANGE_BLOCKED' };
  }
  if (/\bCOPY\b/.test(upper) && /\bPROGRAM\b/.test(upper)) {
    return { allowed: false, reason: 'SQL_COPY_PROGRAM_BLOCKED' };
  }
  if (/\b(LO_IMPORT|LO_EXPORT|PG_READ_FILE|PG_READ_BINARY_FILE|PG_WRITE_FILE|PG_LS_DIR|PG_STAT_FILE|PG_EXECUTE_SERVER_PROGRAM|DBLINK)\b/.test(upper)) {
    return { allowed: false, reason: 'SQL_UNSAFE_BUILTIN_BLOCKED' };
  }
  if (/^\s*(LISTEN|UNLISTEN|DO)\b/.test(upper)) {
    return { allowed: false, reason: 'SQL_STATEMENT_TYPE_BLOCKED' };
  }

  if (mode === 'query') {
    if (/^\s*(BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE\s+SAVEPOINT)\b/.test(upper)) {
      return { allowed: false, reason: 'SQL_TX_CONTROL_REQUIRES_TX_ENDPOINT' };
    }
  } else {
    // In tx mode, disallow nested BEGIN or direct COMMIT/ROLLBACK (must use /v1/tx/commit or /v1/tx/rollback)
    if (/^\s*(BEGIN|START\s+TRANSACTION|COMMIT|END)\b/.test(upper)) {
      return { allowed: false, reason: 'SQL_USE_TX_LIFECYCLE_ENDPOINT' };
    }
    if (/^\s*ROLLBACK\b/.test(upper) && !/^\s*ROLLBACK\s+TO\s+(?:SAVEPOINT\s+)?[A-Z0-9_]+\s*$/.test(upper)) {
      return { allowed: false, reason: 'SQL_USE_TX_ROLLBACK_ENDPOINT' };
    }
  }

  return { allowed: true, reason: '' };
}
