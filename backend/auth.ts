import crypto from 'node:crypto';
import crmCoreModule from './coreBridge.cjs';
import { ensureUiOverridesColumns, type DbClient, type DbExecutor } from './db.js';

export const crmCore: any = (crmCoreModule as any)?.default || crmCoreModule;

export interface UiOverridesConfig {
  hiddenKeys?: string[];
  shownKeys?: string[];
  flags?: Record<string, boolean>;
  visibleCols?: string[] | null;
  defaultRoute?: string;
  updatedAt?: string;
  updatedBy?: string;
  [flagKey: string]: any;
}

export interface RoleUiDefaultConfig {
  enabled: boolean;
  uiSimplification: Record<string, any> | null;
  visibleCols: string[];
  forceForRole: boolean;
}

export type RoleUiDefaultsMap = Record<string, RoleUiDefaultConfig>;

export interface AuthEmployee {
  id: string;
  name: string;
  username: string;
  phone: string;
  email: string;
  jobTitle: string;
  role: string;
  baseRole?: string;
  permissions: string[];
  uiOverrides?: UiOverridesConfig;
  activeDelegation?: any;
  status: string;
  lastActivity: string;
  createdAt: string;
  updatedAt: string;
  rowVersion?: number;
}

export interface AuthSession {
  tokenHash: string;
  employeeId: string;
  username: string;
  role: string;
  expiresAt: string;
  user: AuthEmployee;
}

export function generateId(prefix: string): string {
  const hex = crypto.randomBytes(6).toString('hex').toUpperCase();
  return prefix ? `${prefix}_${hex}` : hex;
}

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(String(input), 'utf8').digest('hex');
}

// Identical salt/hash formula to google-apps-script/Auth.gs so existing credentials migrate seamlessly
export function hashPassword(password: string, salt: string): string {
  return sha256Hex(`${String(salt)}::RENTAL_GATE_CRM::${String(password)}`);
}

// Identical token hashing formula to google-apps-script/Auth.gs
export function hashToken(rawToken: string): string {
  return sha256Hex(`TOKEN::${String(rawToken)}`);
}

export function getRiyadhDateTimeParts(input?: Date | number | string): { date: string; time: string; iso: string } {
  const dt = input instanceof Date ? input : (input !== undefined ? new Date(input) : new Date());
  const validDt = isNaN(dt.getTime()) ? new Date() : dt;
  const iso = validDt.toISOString();
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Riyadh',
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
    const parts = fmt.formatToParts(validDt);
    const map: Record<string, string> = {};
    for (const p of parts) {
      if (p.type !== 'literal') map[p.type] = p.value;
    }
    if (map.year && map.month && map.day && map.hour && map.minute && map.second) {
      return {
        date: `${map.year}-${map.month}-${map.day}`,
        time: `${map.hour}:${map.minute}:${map.second}`,
        iso
      };
    }
  } catch {
    // Fallback to fixed UTC+3 arithmetic below
  }
  const shifted = new Date(validDt.getTime() + 3 * 3600000);
  const shiftedIso = shifted.toISOString();
  return {
    date: shiftedIso.slice(0, 10),
    time: shiftedIso.slice(11, 19),
    iso
  };
}

export function normalizeLoginUsername(val: unknown): string {
  if (crmCore && typeof crmCore.normalizeLoginUsername === 'function') {
    return crmCore.normalizeLoginUsername(val);
  }
  const s = String(val === null || val === undefined ? '' : val).trim();
  if (!s) return '';
  return s
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
    .toLowerCase();
}

export function parseJsonArray<T = string>(val: any): T[] {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string' && val.trim()) {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function parseJsonObject<T extends Record<string, any> = Record<string, any>>(val: any): T {
  if (val && typeof val === 'object' && !Array.isArray(val)) return val as T;
  if (typeof val === 'string' && val.trim()) {
    try {
      const parsed = JSON.parse(val);
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed as T : ({} as T);
    } catch {
      return {} as T;
    }
  }
  return {} as T;
}

export function mapEmployeeRow(row: any): AuthEmployee {
  const role = String(row.role || 'agent');
  const rawPerms = parseJsonArray<string>(row.permissions);
  const resolvedPerms = crmCore && typeof crmCore.resolveEffectivePermissions === 'function'
    ? crmCore.resolveEffectivePermissions(role, rawPerms)
    : rawPerms;
  const rawUiOverrides = parseJsonObject<Record<string, any>>(row.ui_overrides ?? row.uiOverrides);
  const uiOverrides = crmCore && typeof crmCore.normalizeUiOverrides === 'function'
    ? crmCore.normalizeUiOverrides(rawUiOverrides)
    : rawUiOverrides;

  return {
    id: String(row.id || ''),
    name: String(row.name || ''),
    username: String(row.username || ''),
    phone: String(row.phone || ''),
    email: String(row.email || ''),
    jobTitle: String(row.job_title ?? row.jobTitle ?? ''),
    role,
    baseRole: role,
    permissions: resolvedPerms,
    uiOverrides,
    activeDelegation: null,
    status: String(row.status || 'active'),
    lastActivity: row.last_activity ? String(row.last_activity) : String(row.lastActivity || ''),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at ?? row.createdAt ?? ''),
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at ?? row.updatedAt ?? ''),
    rowVersion: Math.max(1, Math.floor(Number(row.row_version ?? row.rowVersion ?? 1) || 1))
  };
}

export async function applyDelegationForUser(client: DbClient, user: AuthEmployee): Promise<AuthEmployee> {
  if (!user || !user.id || crmCore.isPrivilegedRole(user.role)) return user;
  try {
    const res = await client.query(
      `SELECT * FROM employee_delegations
       WHERE delegate_employee_id = $1 AND status = 'active' AND revoked_at = ''
       ORDER BY created_at DESC LIMIT 10`,
      [user.id]
    );
    const rows = Array.isArray(res?.rows) ? res.rows : [];
    if (!rows.length) return user;
    const mapped = rows.map((d: any) => ({
      id: String(d.id || ''),
      delegateEmployeeId: String(d.delegate_employee_id || ''),
      delegateEmployeeName: String(d.delegate_employee_name || ''),
      delegatedRole: String(d.delegated_role || 'supervisor'),
      grantedById: String(d.granted_by_id || ''),
      grantedByName: String(d.granted_by_name || ''),
      reason: String(d.reason || ''),
      startsAt: String(d.starts_at || ''),
      expiresAt: String(d.expires_at || ''),
      status: String(d.status || 'active'),
      revokedAt: String(d.revoked_at || '')
    }));
    if (crmCore && typeof crmCore.applyActiveDelegationsToUser === 'function') {
      return crmCore.applyActiveDelegationsToUser(user, mapped, Date.now());
    }
  } catch {
    // Non-fatal fallback for unmigrated or mocked DB clients
  }
  return user;
}

export function verifySharedSecret(provided: string, expected: string): boolean {
  const a = String(provided || '').trim();
  const b = String(expected || '').trim();
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Perform dummy comparison of equal length before returning false
    crypto.timingSafeEqual(bufB, bufB);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function canAccessApi(userOrRole: any): boolean {
  return crmCore.canAccessApi(userOrRole);
}

export function hasPermission(user: any, permKey: string): boolean {
  return crmCore.canUserPerform(user, permKey);
}

export function requirePermission(session: AuthSession, permKey: string): void {
  if (!session || !session.user) {
    throw new Error('UNAUTHORIZED: يلزم تسجيل الدخول.');
  }
  if (!hasPermission(session.user, permKey)) {
    throw new Error(`FORBIDDEN: ليس لديك صلاحية تنفيذ هذا الإجراء (${permKey}).`);
  }
}

export function requireApiAccess(session: AuthSession): void {
  if (!session || !session.user) {
    throw new Error('UNAUTHORIZED: يلزم تسجيل الدخول.');
  }
  if (!canAccessApi(session.user)) {
    throw new Error('FORBIDDEN: الوصول إلى إعدادات API والمزامنة متاح للمبرمج والمدير العام والمشرف فقط.');
  }
}

export function isSseEventAllowedForSession(
  ev: { entityType?: string; entityIds?: string[]; scopes?: string[]; payload?: Record<string, any> } | null | undefined,
  session: AuthSession | null | undefined
): boolean {
  if (!session || !session.user) return false;
  const user = session.user;
  const userId = String(user?.id || '').trim();
  const roleKey = typeof crmCore.normalizeRoleKey === 'function'
    ? crmCore.normalizeRoleKey(user?.role)
    : String(user?.role || '').trim().toLowerCase();
  const isPrivileged = roleKey === 'developer' || roleKey === 'admin' || roleKey === 'general_manager' || roleKey === 'supervisor';
  if (isPrivileged) return true;

  const entityLower = String(ev?.entityType || '').trim().toLowerCase();
  if (entityLower === 'activitylog' || entityLower === 'activity_log') {
    return typeof crmCore.canUserPerform === 'function' && crmCore.canUserPerform(user, 'view_activity');
  }
  if (entityLower === 'employee' || entityLower === 'role' || entityLower === 'permission') {
    const canManage = typeof crmCore.canUserPerform === 'function' && crmCore.canUserPerform(user, 'manage_employees');
    if (canManage) return true;
    return Array.isArray(ev?.entityIds) && ev.entityIds.some((id) => String(id || '').trim() === userId);
  }
  if (entityLower === 'notification') {
    const recEmp = String(ev?.payload?.recipientEmployeeId || ev?.payload?.recipient_employee_id || '').trim();
    const recRole = String(ev?.payload?.recipientRole || ev?.payload?.recipient_role || '').trim().toLowerCase();
    if (recEmp && recEmp !== userId) return false;
    if (!recEmp && recRole && recRole !== 'all' && recRole !== roleKey) return false;
  }
  return true;
}

export async function getSessionTtlHours(client: DbClient): Promise<number> {
  const res = await client.query<{ value: string }>(
    `SELECT value FROM settings WHERE key = 'session_ttl_hours' LIMIT 1`
  );
  const raw = res.rows[0]?.value;
  const n = Number(raw);
  return !isNaN(n) && n >= 1 && n <= 720 ? n : 12;
}

export async function handleLogin(
  executor: DbExecutor,
  payload: Record<string, any>
): Promise<{ token: string; expiresAt: string; user: AuthEmployee }> {
  const username = normalizeLoginUsername(payload?.username);
  const password = String(payload?.password || '');

  if (!username || !password) {
    throw new Error('INVALID_CREDENTIALS: يرجى إدخال اسم المستخدم وكلمة المرور.');
  }

  const empRes = await executor.query(
    `SELECT * FROM employees WHERE LOWER(username) = $1 LIMIT 1`,
    [username]
  );

  let row = empRes.rows[0];
  if (!row) {
    const allRes = await executor.query(`SELECT * FROM employees`);
    row = allRes.rows.find((r) => normalizeLoginUsername(r.username) === username);
  }

  if (!row) {
    throw new Error('INVALID_CREDENTIALS: اسم المستخدم أو كلمة المرور غير صحيحة.');
  }

  if (String(row.status || 'active') !== 'active') {
    throw new Error('ACCOUNT_DISABLED: هذا الحساب موقوف حاليًا. تواصل مع المدير العام.');
  }

  const expectedHash = String(row.password_hash || '');
  const salt = String(row.salt || '');
  const computedHash = hashPassword(password, salt);

  let passwordMatches = false;
  if (expectedHash.length === computedHash.length) {
    passwordMatches = crypto.timingSafeEqual(
      Buffer.from(computedHash, 'utf8'),
      Buffer.from(expectedHash, 'utf8')
    );
  }
  if (!passwordMatches) {
    throw new Error('INVALID_CREDENTIALS: اسم المستخدم أو كلمة المرور غير صحيحة.');
  }

  const rawToken = `SES_${crypto.randomUUID().replace(/-/g, '')}${crypto.randomBytes(6).toString('hex')}`;
  const tokenHash = hashToken(rawToken);
  const now = new Date();
  const ttlHours = await getSessionTtlHours(executor);
  const expiresAt = new Date(now.getTime() + ttlHours * 3600000).toISOString();
  const riyadhNow = getRiyadhDateTimeParts(now);
  const nowIso = riyadhNow.iso;

  await executor.withTransaction(async (tx) => {
    await tx.query(
      `INSERT INTO sessions (token_hash, employee_id, username, role, expires_at, created_at, last_seen_at, is_revoked)
       VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz, $6::timestamptz, FALSE)`,
      [tokenHash, row.id, row.username, row.role, expiresAt, nowIso]
    );
    await tx.query(
      `UPDATE employees SET last_activity = $2, updated_at = $3::timestamptz WHERE id = $1`,
      [row.id, nowIso, nowIso]
    );
    await tx.query(
      `UPDATE users SET last_activity = $2, updated_at = $3::timestamptz WHERE id = $1`,
      [row.id, nowIso, nowIso]
    );
    await tx.query(
      `INSERT INTO activity_log (id, user_id, user_name, user_role, action_type, entity_type, entity_id, details, log_date, log_time, created_at)
       VALUES ($1, $2, $3, $4, 'تسجيل دخول', 'Auth', $2, 'تسجيل دخول إلى النظام عبر قاعدة البيانات السحابية', $5, $6, $7::timestamptz)`,
      [generateId('ACT'), row.id, row.name, row.role, riyadhNow.date, riyadhNow.time, nowIso]
    );
  });

  const baseUser = mapEmployeeRow({ ...row, last_activity: nowIso, updated_at: nowIso });
  const user = await applyDelegationForUser(executor, baseUser);
  return { token: rawToken, expiresAt, user };
}

const AUTH_SESSION_CACHE_TTL_MS = 8000;
const AUTH_LAST_SEEN_TOUCH_MS = 300000;
const authSessionCaches = new WeakMap<
  object,
  Map<string, { cachedUntil: number; lastSeenTouchAt: number; session: AuthSession }>
>();

function getAuthSessionCache(executor: object) {
  let map = authSessionCaches.get(executor);
  if (!map) {
    map = new Map();
    authSessionCaches.set(executor, map);
  }
  return map;
}

export function invalidateAuthSessionCache(
  executor: object,
  opts?: { tokenHash?: string; employeeId?: string; all?: boolean }
): void {
  if (!executor || typeof executor !== 'object') return;
  const map = authSessionCaches.get(executor);
  if (!map || map.size === 0) return;
  if (!opts || opts.all) {
    map.clear();
    return;
  }
  if (opts.tokenHash && map.has(opts.tokenHash)) {
    map.delete(opts.tokenHash);
  }
  if (opts.employeeId) {
    for (const [k, entry] of map.entries()) {
      if (entry.session.employeeId === opts.employeeId) {
        map.delete(k);
      }
    }
  }
}

export async function requireAuth(executor: DbExecutor, rawToken: string): Promise<AuthSession> {
  const token = String(rawToken || '').trim();
  if (!token) {
    throw new Error('UNAUTHORIZED: يلزم تسجيل الدخول أولاً.');
  }
  const tHash = hashToken(token);
  const sesCache = getAuthSessionCache(executor);
  const nowMs = Date.now();
  const cached = sesCache.get(tHash);
  if (cached && nowMs < cached.cachedUntil) {
    const expMs = new Date(cached.session.expiresAt).getTime();
    const delExp = cached.session.user?.activeDelegation?.expiresAt
      ? Date.parse(String(cached.session.user.activeDelegation.expiresAt))
      : 0;
    if ((isNaN(expMs) || nowMs <= expMs) && (!delExp || isNaN(delExp) || nowMs <= delExp)) {
      if (nowMs - cached.lastSeenTouchAt > AUTH_LAST_SEEN_TOUCH_MS) {
        cached.lastSeenTouchAt = nowMs;
        void executor.query(
          `UPDATE sessions SET last_seen_at = $2::timestamptz WHERE token_hash = $1`,
          [tHash, new Date(nowMs).toISOString()]
        ).catch(() => undefined);
      }
      return cached.session;
    }
    sesCache.delete(tHash);
  }

  const sessionSql =
    `SELECT s.token_hash, s.employee_id, s.username, s.role, s.expires_at, s.is_revoked, s.last_seen_at,
            e.id AS emp_id, e.name, e.username AS emp_username, e.phone, e.email,
            e.job_title, e.role AS emp_role, e.permissions, e.ui_overrides, e.status AS emp_status,
            e.last_activity, e.created_at, e.updated_at
     FROM sessions s
     JOIN employees e ON e.id = s.employee_id
     WHERE s.token_hash = $1::text
     LIMIT 1`;
  let sesRes: { rows: any[] };
  try {
    sesRes = await executor.query(sessionSql, [tHash]);
  } catch (sesErr: any) {
    const code = String(sesErr?.code || '').trim();
    const msg = String(sesErr?.message || '');
    if (code === '42703' || /column\s+["']?[a-z0-9_.]*ui_overrides["']?\s+does not exist/i.test(msg)) {
      await ensureUiOverridesColumns(executor).catch(() => undefined);
      try {
        sesRes = await executor.query(sessionSql, [tHash]);
      } catch (retryErr: any) {
        const retryMsg = String(retryErr?.message || '');
        if (String(retryErr?.code || '').trim() === '42703' || /ui_overrides/i.test(retryMsg)) {
          sesRes = await executor.query(
            `SELECT s.token_hash, s.employee_id, s.username, s.role, s.expires_at, s.is_revoked, s.last_seen_at,
                    e.id AS emp_id, e.name, e.username AS emp_username, e.phone, e.email,
                    e.job_title, e.role AS emp_role, e.permissions, '{}'::jsonb AS ui_overrides, e.status AS emp_status,
                    e.last_activity, e.created_at, e.updated_at
             FROM sessions s
             JOIN employees e ON e.id = s.employee_id
             WHERE s.token_hash = $1::text
             LIMIT 1`,
            [tHash]
          );
        } else {
          throw retryErr;
        }
      }
    } else {
      throw sesErr;
    }
  }

  const row = sesRes.rows[0];
  if (!row || row.is_revoked === true) {
    sesCache.delete(tHash);
    throw new Error('UNAUTHORIZED: الجلسة غير صالحة أو تم إنهاؤها.');
  }

  const expTime = new Date(row.expires_at).getTime();
  if (!isNaN(expTime) && Date.now() > expTime) {
    sesCache.delete(tHash);
    await executor.query(`UPDATE sessions SET is_revoked = TRUE WHERE token_hash = $1`, [tHash]);
    throw new Error('UNAUTHORIZED: انتهت صلاحية الجلسة. يرجى تسجيل الدخول مجددًا.');
  }

  if (String(row.emp_status || 'active') !== 'active') {
    sesCache.delete(tHash);
    throw new Error('UNAUTHORIZED: الحساب غير نشط أو غير موجود.');
  }

  // Opportunistic touch at most once every 5 minutes without blocking read/write latency
  const lastSeenMs = row.last_seen_at ? new Date(row.last_seen_at).getTime() : 0;
  if (!lastSeenMs || isNaN(lastSeenMs) || (Date.now() - lastSeenMs) > AUTH_LAST_SEEN_TOUCH_MS) {
    const nowIso = new Date().toISOString();
    void executor.query(
      `UPDATE sessions SET last_seen_at = $2::timestamptz WHERE token_hash = $1`,
      [tHash, nowIso]
    ).catch(() => undefined);
  }

  const baseUser = mapEmployeeRow({
    id: row.emp_id,
    name: row.name,
    username: row.emp_username,
    phone: row.phone,
    email: row.email,
    job_title: row.job_title,
    role: row.emp_role,
    permissions: row.permissions,
    ui_overrides: row.ui_overrides,
    status: row.emp_status,
    last_activity: row.last_activity,
    created_at: row.created_at,
    updated_at: row.updated_at
  });
  const user = await applyDelegationForUser(executor, baseUser);

  const authSession: AuthSession = {
    tokenHash: tHash,
    employeeId: user.id,
    username: user.username,
    role: user.role,
    expiresAt: row.expires_at instanceof Date ? row.expires_at.toISOString() : String(row.expires_at),
    user
  };
  if (sesCache.size > 400) {
    sesCache.clear();
  }
  sesCache.set(tHash, {
    cachedUntil: Date.now() + AUTH_SESSION_CACHE_TTL_MS,
    lastSeenTouchAt: lastSeenMs && !isNaN(lastSeenMs) ? lastSeenMs : Date.now(),
    session: authSession
  });
  return authSession;
}

export async function handleLogout(executor: DbExecutor, session: AuthSession): Promise<{ loggedOut: boolean }> {
  invalidateAuthSessionCache(executor, { tokenHash: session.tokenHash });
  await executor.query(`UPDATE sessions SET is_revoked = TRUE WHERE token_hash = $1`, [session.tokenHash]);
  const riyadhNow = getRiyadhDateTimeParts();
  await executor.query(
    `INSERT INTO activity_log (id, user_id, user_name, user_role, action_type, entity_type, entity_id, details, log_date, log_time, created_at)
     VALUES ($1, $2, $3, $4, 'تسجيل خروج', 'Auth', $2, 'تسجيل خروج من النظام', $5, $6, $7::timestamptz)`,
    [generateId('ACT'), session.user.id, session.user.name, session.user.role, riyadhNow.date, riyadhNow.time, riyadhNow.iso]
  );
  return { loggedOut: true };
}

export async function revokeEmployeeSessions(client: DbClient, employeeId: string): Promise<void> {
  invalidateAuthSessionCache(client as object, { employeeId });
  await client.query(`UPDATE sessions SET is_revoked = TRUE WHERE employee_id = $1`, [employeeId]);
}
