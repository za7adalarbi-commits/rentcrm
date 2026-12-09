import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { hashToken, type AuthSession } from '../backend/auth';
import { type DbClient, type DbExecutor, type QueryResult } from '../backend/db';
import { FIXED_SERVER_CONFIG } from '../backend/fixedConfig';
import { dispatchCrmRequest } from '../backend/router';
import {
  OptimisticConflictError,
  quickUpdateReservationStatus,
  saveApiToken,
  saveReservationPinnedNote
} from '../backend/queries';
import { runAutoSyncCycle } from '../backend/autoSyncWorker';
import { computeRgTokenHash, pullFromRentalGateDirect } from '../backend/syncService';

function makeSession(id: string, name: string, role = 'general_manager'): AuthSession {
  const nowIso = new Date().toISOString();
  return {
    tokenHash: hashToken(`tok_${id}`),
    employeeId: id,
    username: id.toLowerCase(),
    role,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    user: {
      id,
      name,
      username: id.toLowerCase(),
      phone: '0500000001',
      email: `${id.toLowerCase()}@rentalgate.sa`,
      jobTitle: role,
      role,
      permissions: ['all'],
      status: 'active',
      lastActivity: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso
    }
  };
}

function makeMockRes() {
  const out = { statusCode: 200, headers: {} as Record<string, string>, body: null as any, ended: false };
  const res = {
    headersSent: false,
    setHeader(k: string, v: string) { out.headers[k] = v; },
    status(code: number) { out.statusCode = code; return res; },
    json(data: any) { out.body = data; res.headersSent = true; return res; },
    end() { out.ended = true; return res; }
  };
  return { res, out };
}

function createComprehensiveMockDb(): DbExecutor & {
  state: {
    reservations: any[];
    extensions: any[];
    follow_ups: any[];
    problems: any[];
    customers: any[];
    settings: any[];
    sessions: any[];
    employees: any[];
    activity_log: any[];
    notifications: any[];
    error_logs: any[];
    sync_log: any[];
    sync_checkpoints: any[];
    sync_worker_state: any[];
    sheets_mirror_outbox: any[];
  };
} {
  const state = {
    reservations: [] as any[],
    extensions: [] as any[],
    follow_ups: [] as any[],
    problems: [] as any[],
    customers: [] as any[],
    settings: [] as any[],
    sessions: [] as any[],
    employees: [] as any[],
    activity_log: [] as any[],
    notifications: [] as any[],
    error_logs: [] as any[],
    sync_log: [] as any[],
    sync_checkpoints: [] as any[],
    sync_worker_state: [
      {
        id: 'primary',
        status: 'running',
        is_syncing: false,
        locked_by: '',
        lock_expires_at: null as Date | null,
        auto_sync_enabled: true,
        interval_seconds: 300,
        interval_value: 5,
        interval_unit: 'minutes',
        last_run_at: null as Date | null,
        last_success_at: null as Date | null,
        next_run_at: new Date(Date.now() - 1000) as Date | null,
        last_duration_ms: 0,
        last_imported_count: 0,
        last_updated_count: 0,
        last_extensions_count: 0,
        error_count: 0,
        consecutive_errors: 0,
        last_error: '',
        last_trigger_type: '',
        worker_heartbeat_at: null as Date | null,
        updated_at: new Date()
      }
    ],
    sheets_mirror_outbox: [] as any[]
  };

  async function runQuery<T extends Record<string, any> = any>(sqlRaw: string, params: any[] = []): Promise<QueryResult<T>> {
    const sql = sqlRaw.replace(/(\$\d+)::[a-z_]+(?:\[\])?/gi, '$1').replace(/\s+/g, ' ').trim();

    if (sql.startsWith('SAVEPOINT ') || sql.startsWith('RELEASE SAVEPOINT ') || sql.startsWith('ROLLBACK TO SAVEPOINT ') || sql.startsWith('SELECT pg_notify(')) {
      return { rows: [], rowCount: 0 };
    }

    if (sql.includes('FROM sessions s') && sql.includes('JOIN employees e')) {
      const th = String(params[0] || '');
      const sess = state.sessions.find((s) => s.token_hash === th && !s.is_revoked);
      if (!sess) return { rows: [], rowCount: 0 };
      const emp = state.employees.find((e) => e.id === sess.employee_id);
      if (!emp) return { rows: [], rowCount: 0 };
      return { rows: [{ ...sess, ...emp, emp_id: emp.id }] as any[], rowCount: 1 };
    }

    if (sql.startsWith('SELECT * FROM reservations WHERE id = $1')) {
      const id = String(params[0] || '');
      const r = state.reservations.find((x) => x.id === id);
      return { rows: r ? ([r] as any[]) : [], rowCount: r ? 1 : 0 };
    }

    if (sql.startsWith('SELECT * FROM reservations WHERE source_reservation_id = ANY') || sql.startsWith('SELECT * FROM reservations WHERE reservation_number = ANY')) {
      const a0: string[] = Array.isArray(params[0]) ? params[0] : [];
      const a1: string[] = Array.isArray(params[1]) ? params[1] : [];
      const rows = state.reservations.filter(
        (r) => a0.includes(r.source_reservation_id) || a0.includes(r.reservation_number) || a1.includes(r.id) || a1.includes(r.reservation_number)
      );
      return { rows: rows as any[], rowCount: rows.length };
    }

    if (sql.startsWith('SELECT id, reservation_number, source_reservation_id, internal_status, original_status_code, original_status_ar, is_source_cancelled, is_source_rejected FROM reservations')) {
      return { rows: state.reservations as any[], rowCount: state.reservations.length };
    }

    if (sql.startsWith('SELECT reservation_number, source_reservation_id FROM reservations')) {
      return {
        rows: state.reservations.map((r) => ({ reservation_number: r.reservation_number, source_reservation_id: r.source_reservation_id })) as any[],
        rowCount: state.reservations.length
      };
    }

    if (sql.startsWith('SELECT COUNT(*)::text AS cnt FROM reservations')) {
      return { rows: [{ cnt: String(state.reservations.length) }] as any[], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE reservations SET internal_status = $2')) {
      const r = state.reservations.find((x) => x.id === params[0]);
      if (!r) return { rows: [], rowCount: 0 };
      r.internal_status = params[1];
      r.last_update_text = params[2];
      r.last_updated_by_id = params[3];
      r.last_updated_by_name = params[4];
      r.last_updated_at = params[5];
      r.updated_at = new Date(params[6]);
      r.status_history = typeof params[7] === 'string' ? JSON.parse(params[7]) : params[7];
      return { rows: [r] as any[], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE reservations SET pinned_note = $2')) {
      const r = state.reservations.find((x) => x.id === params[0]);
      if (!r) return { rows: [], rowCount: 0 };
      r.pinned_note = params[1];
      r.pinned_note_by_id = params[2];
      r.pinned_note_by_name = params[3];
      r.pinned_note_updated_at = params[4];
      r.updated_at = new Date(params[5]);
      return { rows: [r] as any[], rowCount: 1 };
    }

    if (sql.startsWith('INSERT INTO reservations (')) {
      const count = Array.isArray(params[0]) ? params[0].length : 0;
      const outRows: Array<{ inserted: boolean }> = [];
      for (let i = 0; i < count; i++) {
        const rec: any = {
          id: params[0][i],
          source_reservation_id: params[1][i],
          reservation_number: params[2][i],
          customer_name: params[4][i],
          customer_phone: params[5][i],
          internal_status: params[39][i],
          assigned_employee_ids: JSON.parse(params[41][i]),
          assigned_employee_names: JSON.parse(params[42][i]),
          created_at: new Date(params[48][i]),
          updated_at: new Date(params[49][i]),
          status_history: JSON.parse(params[50][i])
        };
        const idx = state.reservations.findIndex(
          (r) => (rec.source_reservation_id && r.source_reservation_id === rec.source_reservation_id) || r.reservation_number === rec.reservation_number
        );
        if (idx === -1) {
          state.reservations.push(rec);
          outRows.push({ inserted: true });
        } else {
          state.reservations[idx] = { ...rec, id: state.reservations[idx].id };
          outRows.push({ inserted: false });
        }
      }
      return { rows: outRows as any[], rowCount: outRows.length };
    }

    if (sql.startsWith('INSERT INTO settings')) {
      const [key, value, updated_by = 'SYSTEM'] = params;
      const existing = state.settings.find((s) => s.key === key);
      if (!existing) state.settings.push({ key, value, updated_by, updated_at: new Date() });
      else if (sql.includes('DO UPDATE')) {
        existing.value = value;
        existing.updated_by = updated_by;
        existing.updated_at = new Date();
      }
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('SELECT key, value FROM settings')) {
      return { rows: state.settings as any[], rowCount: state.settings.length };
    }

    if (sql.startsWith("SELECT value FROM settings WHERE key = '")) {
      const kMatch = sql.match(/key = '([^']+)'/);
      const row = kMatch ? state.settings.find((s) => s.key === kMatch[1]) : null;
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }

    if (sql.startsWith('INSERT INTO activity_log')) {
      state.activity_log.push({ id: params[0], user_id: params[1], user_name: params[2], user_role: params[3], action_type: params[4], entity_type: params[5], entity_id: params[6], details: params[7] });
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('INSERT INTO notifications')) {
      state.notifications.push({ id: params[0], type: params[3], title: params[4], message: params[5] });
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('INSERT INTO error_logs')) {
      state.error_logs.push({ id: params[0], source: params[1], operation: params[2], message: params[3] });
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('INSERT INTO sync_log')) {
      state.sync_log.push({ id: params[0], status: params[3], error_message: params[4] || params[8] || '' });
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith("INSERT INTO sync_checkpoints")) {
      const src = String(params[0] || '');
      const existing = state.sync_checkpoints.find((c) => c.source === src);
      const isAuthErrUpsert = sql.includes("'auth_error'");
      const row = isAuthErrUpsert
        ? {
            source: src,
            last_status: 'auth_error',
            last_error: String(params[2] || ''),
            meta: JSON.parse(String(params[3] || '{}')),
            updated_at: new Date()
          }
        : {
            source: src,
            last_status: String(params[5] || 'success'),
            last_error: String(params[6] || ''),
            meta: JSON.parse(String(params[7] || '{}')),
            updated_at: new Date()
          };
      if (!existing) state.sync_checkpoints.push(row);
      else Object.assign(existing, row);
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith("UPDATE sync_checkpoints SET last_status = CASE WHEN last_status = 'auth_error'")) {
      for (const ck of state.sync_checkpoints) {
        if (ck.source === 'rental_gate_direct') {
          if (ck.last_status === 'auth_error') ck.last_status = 'idle';
          ck.last_error = '';
          if (ck.meta && typeof ck.meta === 'object') {
            delete ck.meta.authBlocked;
            delete ck.meta.authBlockedTokenHash;
            delete ck.meta.authBlockedStatus;
            delete ck.meta.authBlockedAt;
            delete ck.meta.authBlockedMessage;
            delete ck.meta.lastBlockedAttemptAt;
          }
        }
      }
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('SELECT * FROM sync_checkpoints')) {
      return { rows: state.sync_checkpoints as any[], rowCount: state.sync_checkpoints.length };
    }

    if (sql.includes("FROM sync_worker_state WHERE id = 'primary'")) {
      return { rows: state.sync_worker_state.slice(0, 1) as any[], rowCount: state.sync_worker_state.length ? 1 : 0 };
    }

    if (sql.startsWith('UPDATE sync_worker_state SET is_syncing = TRUE')) {
      const row = state.sync_worker_state[0];
      if (row.is_syncing && row.lock_expires_at && Date.parse(String(row.lock_expires_at)) > Date.now()) {
        return { rows: [], rowCount: 0 };
      }
      row.is_syncing = true;
      row.locked_by = String(params[0] || '');
      row.lock_expires_at = new Date(Date.now() + 300_000);
      return { rows: [{ id: 'primary' }] as any[], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE sync_worker_state SET is_syncing = FALSE')) {
      const row = state.sync_worker_state[0];
      row.is_syncing = false;
      row.locked_by = '';
      row.lock_expires_at = null;
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith("UPDATE sync_worker_state SET status = 'error', next_run_at = NULL")) {
      const row = state.sync_worker_state[0];
      row.status = 'error';
      row.next_run_at = null;
      row.last_error = String(params[0] || '');
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith("UPDATE sync_worker_state SET status = 'error', last_error = $1, next_run_at = NULL")) {
      const row = state.sync_worker_state[0];
      row.status = 'error';
      row.next_run_at = null;
      row.last_error = String(params[0] || '');
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE sync_worker_state SET status = CASE WHEN auto_sync_enabled')) {
      const row = state.sync_worker_state[0];
      row.status = row.auto_sync_enabled ? 'running' : 'stopped';
      row.consecutive_errors = 0;
      row.last_error = '';
      row.next_run_at = row.auto_sync_enabled ? new Date(Date.now() + 5000) : null;
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE sync_worker_state SET status = $1, is_syncing = FALSE, locked_by =')) {
      const row = state.sync_worker_state[0];
      row.status = String(params[0]);
      row.is_syncing = false;
      row.locked_by = '';
      row.next_run_at = params[7] ? new Date(params[7]) : null;
      row.consecutive_errors = Number(params[14] || 0);
      row.last_error = String(params[15] || '');
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('SELECT * FROM follow_ups WHERE reservation_id = $1')) {
      return { rows: state.follow_ups.filter((f) => f.reservation_id === params[0]) as any[], rowCount: 0 };
    }

    if (sql.startsWith('SELECT * FROM problems WHERE reservation_id = $1')) {
      return { rows: state.problems.filter((p) => p.reservation_id === params[0]) as any[], rowCount: 0 };
    }

    if (sql.startsWith('SELECT * FROM extensions')) {
      return { rows: [] as any[], rowCount: 0 };
    }

    return { rows: [], rowCount: 0 };
  }

  return {
    state,
    query: runQuery,
    async withTransaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
      return fn({ query: runQuery });
    }
  };
}

test('Multi-user OCC merges non-conflicting concurrent edits safely and logs true conflicts with serverRecord', async () => {
  const db = createComprehensiveMockDb();
  const initialUpdatedAt = '2026-12-08T10:00:00.000Z';
  db.state.reservations.push({
    id: 'RES_OCC_1',
    source_reservation_id: '90001',
    reservation_number: 'RG-90001',
    customer_name: 'أحمد العتيبي',
    customer_phone: '0551234567',
    internal_status: 'جديد',
    pinned_note: '',
    last_update_text: 'تم السحب',
    last_updated_by_id: 'SYSTEM',
    last_updated_by_name: 'System',
    last_updated_at: initialUpdatedAt,
    assigned_employee_ids: [],
    assigned_employee_names: [],
    status_history: [],
    created_at: new Date('2026-12-08T09:00:00.000Z'),
    updated_at: new Date(initialUpdatedAt)
  });

  const userA = makeSession('EMP_A', 'موظف أ', 'supervisor');
  const userB = makeSession('EMP_B', 'موظف ب', 'general_manager');
  db.state.employees.push({
    id: userA.employeeId,
    name: userA.user.name,
    username: userA.username,
    role: userA.role,
    permissions: ['all'],
    status: 'active'
  });
  db.state.sessions.push({
    token_hash: userA.tokenHash,
    employee_id: userA.employeeId,
    username: userA.username,
    role: userA.role,
    expires_at: new Date(Date.now() + 3600_000),
    is_revoked: false
  });

  // 1. User B updates status concurrently (server updatedAt advances)
  const bRes = await quickUpdateReservationStatus(db, userB, {
    reservationId: 'RES_OCC_1',
    status: 'بانتظار الدفع',
    expectedUpdatedAt: initialUpdatedAt,
    baseStatus: 'جديد'
  });
  assert.equal(bRes.reservation.internalStatus, 'بانتظار الدفع');
  assert.notEqual(bRes.reservation.updatedAt, initialUpdatedAt);

  // 2. User A edits pinnedNote with STALE expectedUpdatedAt & basePinnedNote='' -> NON-CONFLICTING -> succeeds!
  const aNoteRes = await saveReservationPinnedNote(db, userA, {
    reservationId: 'RES_OCC_1',
    note: 'العميل يطلب التواصل مساءً',
    expectedUpdatedAt: initialUpdatedAt,
    basePinnedNote: ''
  });
  assert.equal(aNoteRes.reservation.pinnedNote, 'العميل يطلب التواصل مساءً');
  assert.equal(aNoteRes.reservation.internalStatus, 'بانتظار الدفع');

  // 3. User A attempts conflicting status change with stale expectedUpdatedAt & old baseStatus='جديد' -> CONFLICT_STALE_DATA + serverRecord + activity_log!
  await assert.rejects(
    () =>
      quickUpdateReservationStatus(db, userA, {
        reservationId: 'RES_OCC_1',
        status: 'تم التسليم',
        expectedUpdatedAt: initialUpdatedAt,
        baseStatus: 'جديد'
      }),
    (err: any) => {
      assert.ok(err instanceof OptimisticConflictError || String(err.message).includes('CONFLICT_STALE_DATA'));
      assert.equal(err.conflictDetails?.conflictingFields?.[0], 'internalStatus');
      assert.equal(err.conflictDetails?.serverRecord?.internalStatus, 'بانتظار الدفع');
      return true;
    }
  );
  assert.ok(db.state.activity_log.some((a) => a.action_type === 'تعارض تعديل متزامن'));

  // 4. Router returns conflictDetails in response.data
  const routerConflict = await dispatchCrmRequest(db, {
    action: 'quickUpdateReservationStatus',
    token: `tok_${userA.employeeId}`,
    payload: {
      reservationId: 'RES_OCC_1',
      status: 'تم التسليم',
      expectedUpdatedAt: initialUpdatedAt,
      baseStatus: 'جديد'
    }
  });
  assert.equal(routerConflict.success, false);
  assert.equal(routerConflict.error, 'CONFLICT_STALE_DATA');
  assert.equal(routerConflict.data?.serverRecord?.internalStatus, 'بانتظار الدفع');
});

test('RG 401 circuit breaker aborts sibling endpoints, stops auto-sync spam for unchanged token, and resets when token changes', async () => {
  const prevToken = FIXED_SERVER_CONFIG.rgToken;
  const expiredJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJleHBpcmVkIn0.sigExpired123';
  const freshJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmcmVzaCJ9.sigFresh456';
  FIXED_SERVER_CONFIG.rgToken = expiredJwt;

  const db = createComprehensiveMockDb();
  const gm = makeSession('EMP_GM', 'المدير العام', 'general_manager');
  db.state.settings.push(
    { key: 'auto_sync_enabled', value: 'true', updated_by: 'SYSTEM', updated_at: new Date() },
    { key: 'auto_sync_interval_seconds', value: '5', updated_by: 'SYSTEM', updated_at: new Date() }
  );

  let rgHttpCalls = 0;
  let tokenState: 'expired' | 'valid' = 'expired';
  const mockFetch = (async (url: string) => {
    rgHttpCalls++;
    if (tokenState === 'expired') {
      return new Response(JSON.stringify({ message: 'Token has expired' }), { status: 401 });
    }
    const u = new URL(String(url));
    if (u.pathname.endsWith('/reservations/filter')) {
      return new Response(
        JSON.stringify({
          content: [
            {
              reservationId: 7001,
              reservationNumber: 'RG-7001',
              status: 'confirmed',
              startDate: '2026-12-08',
              endDate: '2026-12-10',
              clientName: 'عميل سليم',
              clientMobile: '0550007001'
            }
          ],
          totalElements: 1,
          totalPages: 1
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ content: [], totalElements: 0, totalPages: 1 }), { status: 200 });
  }) as unknown as typeof fetch;

  try {
    // Cycle 1 hits 401, aborts siblings cleanly, pauses next_run_at, logs ONCE
    const cycle1 = await runAutoSyncCycle(db, { fetchFn: mockFetch });
    assert.equal(cycle1.executed, false);
    assert.equal(cycle1.reason, 'auth_paused');
    assert.equal(cycle1.nextRunAt, null);
    assert.ok(rgHttpCalls <= 4, `Expected quick sibling abort, got ${rgHttpCalls} calls`);
    assert.equal(db.state.error_logs.length, 1);
    assert.equal(db.state.sync_checkpoints[0]?.last_status, 'auth_error');
    assert.equal(db.state.sync_checkpoints[0]?.meta?.authBlockedTokenHash, computeRgTokenHash(expiredJwt));

    const callsBeforeSpamCheck = rgHttpCalls;
    // Cycles 2 & 3 with same expired token must make ZERO HTTP requests and ZERO extra error_logs
    const cycle2 = await runAutoSyncCycle(db, { fetchFn: mockFetch });
    const cycle3 = await runAutoSyncCycle(db, { fetchFn: mockFetch });
    assert.equal(cycle2.reason, 'auth_paused');
    assert.equal(cycle3.reason, 'auth_paused');
    assert.equal(rgHttpCalls, callsBeforeSpamCheck);
    assert.equal(db.state.error_logs.length, 1);

    // Saving a new valid token clears circuit breaker immediately
    tokenState = 'valid';
    FIXED_SERVER_CONFIG.rgToken = freshJwt;
    await saveApiToken(db, gm, { token: freshJwt });
    const cycleAfterSave = await runAutoSyncCycle(db, { forceDue: true, fetchFn: mockFetch });
    assert.equal(cycleAfterSave.executed, true);
    assert.equal(cycleAfterSave.reason, 'completed');
    assert.equal(cycleAfterSave.importedCount, 1);
  } finally {
    FIXED_SERVER_CONFIG.rgToken = prevToken;
    delete process.env.RG_TOKEN;
  }
});

test('pullFromRentalGateDirect reports unfetchedSourceGap = 0 when dedupeReservationsByNumber collapses duplicates and keeps true missing gaps accurate', async () => {
  const prevRgToken = process.env.RG_TOKEN;
  process.env.RG_TOKEN = 'test-rg-token-dedupe-56';
  const db = createComprehensiveMockDb();

  // Build 100 unique bookings + 56 duplicate booking numbers (different sourceReservationId, same reservationNumber lacking collision rule? No: same phone & reservationNumber -> collapsed by dedupeReservationsByNumber!)
  const rowsWithDupes: any[] = [];
  for (let i = 1; i <= 100; i++) {
    rowsWithDupes.push({
      reservationId: 60000 + i,
      reservationNumber: `RG-UNIQ-${i}`,
      clientName: `عميل ${i}`,
      clientMobile: `055${String(i).padStart(7, '0')}`,
      startDate: '2026-12-01',
      endDate: '2026-12-03',
      status: 'CONFIRMED',
      total: 300
    });
  }
  for (let d = 1; d <= 56; d++) {
    rowsWithDupes.push({
      reservationNumber: `RG-UNIQ-${d}`,
      clientName: `عميل ${d}`,
      clientMobile: `055${String(d).padStart(7, '0')}`,
      startDate: '2026-12-01',
      endDate: '2026-12-03',
      status: 'CONFIRMED',
      total: 300
    });
  }

  const mockFetch = (async (input: string) => {
    const u = new URL(String(input));
    if (u.pathname.endsWith('/reservations/filter')) {
      const page = Number(u.searchParams.get('page') || 0);
      const size = Number(u.searchParams.get('size') || 100);
      const slice = rowsWithDupes.slice(page * size, (page + 1) * size);
      return new Response(
        JSON.stringify({ content: slice, totalElements: rowsWithDupes.length, totalPages: 2 }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ content: [], totalElements: 0, totalPages: 1 }), { status: 200 });
  }) as unknown as typeof fetch;

  try {
    const res = await pullFromRentalGateDirect(db, { id: 'GM_1', name: 'المدير العام', role: 'general_manager' }, {}, mockFetch);
    assert.equal(res.status, 'success');
    assert.equal(res.syncComplete, true);
    assert.equal(res.unfetchedSourceGap, 0);
    assert.equal(res.dbTotalReservations, 100);
  } finally {
    if (prevRgToken === undefined) delete process.env.RG_TOKEN;
    else process.env.RG_TOKEN = prevRgToken;
  }
});

test('GAS scripts enforce frozen header protection, never call deleteRow, preserve RES_1463 (2026-12-07), and enforce mirror auth in Node vm', () => {
  const gasDir = path.resolve(process.cwd(), 'google-apps-script');
  const files = fs.readdirSync(gasDir).filter((f) => f.endsWith('.gs')).sort();

  const propsStore: Record<string, string> = {
    SYNC_API_SECRET: 'SUPER_SECRET_MIRROR_12345'
  };
  const sheets = new Map<string, { name: string; grid: unknown[][]; frozenRows: number; maxRows: number; maxCols: number }>();
  let deleteRowCalls = 0;

  function ensureSheet(name: string) {
    if (!sheets.has(name)) {
      sheets.set(name, { name, grid: [], frozenRows: 0, maxRows: 50, maxCols: 50 });
    }
    const sh = sheets.get(name)!;
    const api: any = {
      getName: () => sh.name,
      getLastRow: () => {
        for (let r = sh.grid.length - 1; r >= 0; r--) {
          if (sh.grid[r] && sh.grid[r].some((v) => v !== '' && v !== null && v !== undefined)) {
            return r + 1;
          }
        }
        return 0;
      },
      getLastColumn: () => sh.grid.reduce((m, r) => Math.max(m, r.length), 0),
      getMaxRows: () => Math.max(sh.grid.length, sh.maxRows),
      getMaxColumns: () => Math.max(sh.grid.reduce((m, r) => Math.max(m, r.length), 0), sh.maxCols),
      getFrozenRows: () => sh.frozenRows,
      setFrozenRows: (n: number) => { sh.frozenRows = n; },
      getFilter: () => null,
      insertColumnsAfter: (_after: number, count: number) => { sh.maxCols += count; return api; },
      insertRowsBefore: (pos: number, count: number) => { for (let i = 0; i < count; i++) sh.grid.splice(Math.max(0, pos - 1), 0, []); sh.maxRows += count; },
      insertRowsAfter: (_after: number, count: number) => { sh.maxRows += count; },
      deleteRow: () => { deleteRowCalls++; throw new Error('GAS_DELETE_ROW_FORBIDDEN'); },
      deleteRows: () => { deleteRowCalls++; throw new Error('GAS_DELETE_ROWS_FORBIDDEN'); },
      clearContents: () => { sh.grid = []; },
      clear: () => { sh.grid = []; },
      getRange: (row: number, col: number, numRows = 1, numCols = 1) => {
        const rangeApi: any = {
          setValues: (vals: unknown[][]) => {
            for (let r = 0; r < vals.length; r++) {
              const tr = row - 1 + r;
              while (sh.grid.length <= tr) sh.grid.push([]);
              for (let c = 0; c < vals[r].length; c++) sh.grid[tr][col - 1 + c] = vals[r][c];
            }
            return rangeApi;
          },
          setValue: (v: unknown) => rangeApi.setValues([[v]]),
          getValues: () => {
            const out: unknown[][] = [];
            for (let r = 0; r < numRows; r++) {
              const rowArr = sh.grid[row - 1 + r] || [];
              const line: unknown[] = [];
              for (let c = 0; c < numCols; c++) line.push(rowArr[col - 1 + c] ?? '');
              out.push(line);
            }
            return out;
          },
          getValue: () => (sh.grid[row - 1] ? (sh.grid[row - 1][col - 1] ?? '') : ''),
          clearContent: () => {
            for (let r = 0; r < numRows; r++) {
              const rowArr = sh.grid[row - 1 + r];
              if (rowArr) {
                for (let c = 0; c < numCols; c++) rowArr[col - 1 + c] = '';
              }
            }
            return rangeApi;
          },
          clearNote: () => rangeApi,
          setFontWeight: () => rangeApi,
          setFontColor: () => rangeApi,
          setFontSize: () => rangeApi,
          setBackground: () => rangeApi,
          setHorizontalAlignment: () => rangeApi,
          setVerticalAlignment: () => rangeApi,
          setNumberFormat: () => rangeApi,
          setDataValidation: () => rangeApi,
          setWrap: () => rangeApi,
          setBorder: () => rangeApi,
          clearFormat: () => rangeApi,
          clearDataValidations: () => rangeApi
        };
        return rangeApi;
      }
    };
    return api;
  }

  const ssMock = {
    getId: () => 'mock-ss-id',
    getSheetByName: (n: string) => (sheets.has(n) ? ensureSheet(n) : null),
    insertSheet: (n: string) => ensureSheet(n),
    getSpreadsheetTimeZone: () => 'Asia/Riyadh',
    toast: () => {}
  };

  const cacheMap = new Map<string, string>();
  const ctx: any = vm.createContext({
    console,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
    RegExp,
    Error,
    Logger: { log: () => {} },
    Utilities: {
      base64Decode: (s: string) => Buffer.from(s, 'base64'),
      newBlob: (b: any) => ({ getDataAsString: () => Buffer.from(b).toString('utf8') }),
      formatDate: (d: Date) => new Date(d).toISOString().slice(0, 10)
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k: string) => propsStore[k] ?? null,
        setProperty: (k: string, v: string) => { propsStore[k] = String(v); },
        setProperties: (o: Record<string, string>) => Object.assign(propsStore, o)
      })
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k: string) => cacheMap.get(k) ?? null,
        getAll: (ks: string[]) => Object.fromEntries(ks.filter((k) => cacheMap.has(k)).map((k) => [k, cacheMap.get(k)!])),
        put: (k: string, v: string) => cacheMap.set(k, v),
        putAll: (m: Record<string, string>) => Object.entries(m).forEach(([k, v]) => cacheMap.set(k, v)),
        remove: (k: string) => cacheMap.delete(k),
        removeAll: (ks: string[]) => ks.forEach((k) => cacheMap.delete(k))
      })
    },
    LockService: {
      getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {}, tryLock: () => true })
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ssMock,
      openById: () => ssMock,
      newDataValidation: () => ({
        requireValueInList: function () { return this; },
        requireDate: function () { return this; },
        setAllowInvalid: function () { return this; },
        setHelpText: function () { return this; },
        build: () => ({})
      }),
      BorderStyle: { SOLID_MEDIUM: 'SOLID_MEDIUM' }
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (txt: string) => ({ _txt: txt, setMimeType() { return this; } })
    }
  });

  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(gasDir, f), 'utf8'), ctx, { filename: f });
  }

  // 1. Auth check: invalid secret rejected
  const badAuth = JSON.parse(
    ctx.doPost({
      parameter: {},
      postData: { contents: JSON.stringify({ action: 'verifyMirrorAuth', payload: { syncSecret: 'WRONG_SECRET' } }) }
    })._txt
  );
  assert.equal(badAuth.success, false);

  // 2. Auth check: valid secret accepted
  const goodAuth = JSON.parse(
    ctx.doPost({
      parameter: {},
      postData: { contents: JSON.stringify({ action: 'verifyMirrorAuth', payload: { syncSecret: 'SUPER_SECRET_MIRROR_12345' } }) }
    })._txt
  );
  assert.equal(goodAuth.success, true, goodAuth.message);
  assert.equal(goodAuth.data.verified, true);

  // 3. Frozen rows protection probe passes without calling deleteRow
  const frozenProbe = JSON.parse(
    ctx.doPost({
      parameter: {},
      postData: { contents: JSON.stringify({ action: 'verifyFrozenRowsProtection', payload: { syncSecret: 'SUPER_SECRET_MIRROR_12345' } }) }
    })._txt
  );
  assert.equal(frozenProbe.success, true, frozenProbe.message);
  assert.equal(frozenProbe.data.actualFrozenRowsTestPassed, true, JSON.stringify(frozenProbe.data));
  assert.equal(frozenProbe.data.deleteRowCallsBlocked, true);
  assert.equal(deleteRowCalls, 0);

  // 4. Mirror upsert writes RES_1463 with endDate=2026-12-07 while preserving frozen header row
  const mirrorRes = JSON.parse(
    ctx.doPost({
      parameter: {},
      postData: {
        contents: JSON.stringify({
          action: 'syncFromNeonMirror',
          payload: {
            syncSecret: 'SUPER_SECRET_MIRROR_12345',
            items: [
              {
                id: 'OBX_1463',
                entityType: 'Reservation',
                entityId: 'RES_1463',
                action: 'upsertReservation',
                idempotencyKey: 'RES:RES_1463:2026-12-07',
                payload: {
                  id: 'RES_1463',
                  reservationNumber: '1463',
                  sourceReservationId: '1463',
                  customerName: 'عميل 1463',
                  endDate: '2026-12-07',
                  internalStatus: 'ساري'
                }
              }
            ]
          }
        })
      }
    })._txt
  );
  assert.equal(mirrorRes.success, true);
  const resSheet = sheets.get(ctx.RG_SHEETS.RESERVATIONS);
  assert.ok(resSheet);
  assert.ok(resSheet.frozenRows >= 1);
  const headerIdxEnd = resSheet.grid[0].indexOf('endDate');
  assert.ok(headerIdxEnd >= 0);
  const row1463 = resSheet.grid.slice(1).find((row) => row.includes('RES_1463'));
  assert.ok(row1463);
  assert.equal(row1463[headerIdxEnd], '2026-12-07');
  assert.equal(deleteRowCalls, 0);
});

test('/api/crm enforces auth on gasProxy/pingGasUrl in DB mode and blocks unauthenticated GAS-mode privileged actions & setup', async () => {
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    POSTGRES_URL: process.env.POSTGRES_URL,
    NEON_DATABASE_URL: process.env.NEON_DATABASE_URL,
    VERCEL: process.env.VERCEL,
    SETUP_ADMIN_PASSWORD: process.env.SETUP_ADMIN_PASSWORD,
    SEED_ADMIN_PASSWORD: process.env.SEED_ADMIN_PASSWORD
  };
  const prevFixedDb = FIXED_SERVER_CONFIG.databaseUrl;

  try {
    const { default: crmHandler } = await import('../api/crm.js');

    // 1. In DB-configured mode, unauthenticated gasProxy & pingGasUrl MUST return 401
    FIXED_SERVER_CONFIG.databaseUrl = 'postgresql://user:pass@ep-demo.aws.neon.tech/neondb?sslmode=require';
    process.env.DATABASE_URL = 'postgresql://user:pass@ep-demo.aws.neon.tech/neondb?sslmode=require';

    const unauthProxyDb = makeMockRes();
    await crmHandler({
      method: 'POST',
      headers: {},
      body: { action: 'gasProxy', payload: { action: 'pullReservations', payload: {} } }
    }, unauthProxyDb.res);
    assert.equal(unauthProxyDb.out.statusCode, 401);
    assert.equal(unauthProxyDb.out.body.error, 'UNAUTHORIZED');

    const unauthPingDb = makeMockRes();
    await crmHandler({
      method: 'POST',
      headers: {},
      body: { action: 'pingGasUrl', payload: { gasUrl: 'https://script.google.com/macros/s/evil/exec' } }
    }, unauthPingDb.res);
    assert.equal(unauthPingDb.out.statusCode, 401);
    assert.equal(unauthPingDb.out.body.error, 'UNAUTHORIZED');

    // 2. In unconfigured DB mode (both Vercel AND non-serverless), gasProxy blocks non-pre-auth actions without token & setup blocks without adminPassword
    FIXED_SERVER_CONFIG.databaseUrl = '';
    delete process.env.DATABASE_URL;
    delete process.env.POSTGRES_URL;
    delete process.env.NEON_DATABASE_URL;
    delete process.env.VERCEL;

    const unauthGasAction = makeMockRes();
    await crmHandler({
      method: 'POST',
      headers: {},
      body: { action: 'gasProxy', payload: { action: 'getReservations', gasUrl: 'https://script.google.com/macros/s/abc/exec' } }
    }, unauthGasAction.res);
    assert.equal(unauthGasAction.out.statusCode, 401);
    assert.equal(unauthGasAction.out.body.error, 'UNAUTHORIZED');

    const unauthLocalSetup = makeMockRes();
    await crmHandler({
      method: 'POST',
      headers: {},
      body: { action: 'applyUnifiedConnectionSetup', payload: { mode: 'neon', databaseUrl: 'postgresql://evil/db' } }
    }, unauthLocalSetup.res);
    assert.equal(unauthLocalSetup.out.statusCode, 403);
    assert.equal(unauthLocalSetup.out.body.error, 'ADMIN_VERIFY_REQUIRED');
  } finally {
    if (prevEnv.DATABASE_URL === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    if (prevEnv.POSTGRES_URL === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevEnv.POSTGRES_URL;
    if (prevEnv.NEON_DATABASE_URL === undefined) delete process.env.NEON_DATABASE_URL;
    else process.env.NEON_DATABASE_URL = prevEnv.NEON_DATABASE_URL;
    if (prevEnv.VERCEL === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevEnv.VERCEL;
    if (prevEnv.SETUP_ADMIN_PASSWORD === undefined) delete process.env.SETUP_ADMIN_PASSWORD;
    else process.env.SETUP_ADMIN_PASSWORD = prevEnv.SETUP_ADMIN_PASSWORD;
    if (prevEnv.SEED_ADMIN_PASSWORD === undefined) delete process.env.SEED_ADMIN_PASSWORD;
    else process.env.SEED_ADMIN_PASSWORD = prevEnv.SEED_ADMIN_PASSWORD;
    FIXED_SERVER_CONFIG.databaseUrl = prevFixedDb;
  }
});
