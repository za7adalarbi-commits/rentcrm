import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeReconciliationDiff,
  DEFAULT_SYNC_BATCH_SIZE,
  filterIncrementalRows,
  resolveSyncExecutionPlan,
  toCanonicalSyncLifecycleState
} from '../backend/autoSyncLogic';
import { crmCore } from '../backend/auth';
import { isPoolExhaustionError, isTransientPgError, type DbExecutor, type QueryResult } from '../backend/db';
import {
  ingestIncrementalSyncBatch,
  pullFromRentalGateDirect,
  reconcileSyncWithSource,
  requestPauseCurrentSync,
  resumeCurrentSync
} from '../backend/syncService';

function createHybridMockDb(): DbExecutor & { state: Record<string, any[]>; queries: string[] } {
  const state: Record<string, any[]> = {
    employees: [],
    settings: [{ key: 'excluded_statuses', value: [] }],
    reservations: [],
    extensions: [],
    follow_up_history: [],
    sheets_mirror_outbox: [],
    notifications: [],
    sync_log: [],
    sync_checkpoints: [],
    sync_worker_state: [{
      id: 'primary',
      status: 'running',
      is_syncing: false,
      locked_by: '',
      lock_expires_at: null,
      auto_sync_enabled: true,
      interval_seconds: 300,
      interval_value: 5,
      interval_unit: 'minutes',
      last_run_at: null,
      last_success_at: null,
      next_run_at: null,
      last_duration_ms: 0,
      last_imported_count: 0,
      last_updated_count: 0,
      last_extensions_count: 0,
      error_count: 0,
      consecutive_errors: 0,
      last_error: '',
      last_trigger_type: '',
      updated_at: new Date()
    }]
  };
  const queries: string[] = [];
  const savepoints = new Map<string, string>();

  async function runQuery<T extends Record<string, any> = any>(sqlRaw: string, params: any[] = []): Promise<QueryResult<T>> {
    const sql = sqlRaw.replace(/\s+/g, ' ').trim();
    queries.push(sql);

    if (sql.startsWith('SAVEPOINT ')) {
      const sp = sql.slice('SAVEPOINT '.length).trim();
      savepoints.set(sp, JSON.stringify({ reservations: state.reservations, extensions: state.extensions }));
      return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('RELEASE SAVEPOINT ')) {
      savepoints.delete(sql.slice('RELEASE SAVEPOINT '.length).trim());
      return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('ROLLBACK TO SAVEPOINT ')) {
      const sp = sql.slice('ROLLBACK TO SAVEPOINT '.length).trim();
      const raw = savepoints.get(sp);
      if (raw) {
        const snap = JSON.parse(raw);
        state.reservations = snap.reservations || [];
        state.extensions = snap.extensions || [];
      }
      return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith('SELECT pg_notify(')) {
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith("INSERT INTO sync_worker_state (id) VALUES ('primary')")) {
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE sync_worker_state SET is_syncing = TRUE')) {
      const row = state.sync_worker_state[0];
      const nowMs = Date.now();
      const lockExpired = !row.lock_expires_at || Date.parse(String(row.lock_expires_at)) < nowMs;
      if (row.is_syncing && !lockExpired) {
        return { rows: [], rowCount: 0 };
      }
      row.is_syncing = true;
      row.locked_by = String(params[0] || '');
      row.lock_expires_at = new Date(nowMs + Number(params[1] || 300) * 1000);
      return { rows: [{ id: 'primary' }] as any[], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE sync_worker_state SET is_syncing = FALSE')) {
      const row = state.sync_worker_state[0];
      if (row && (row.locked_by === params[0] || row.locked_by === '')) {
        row.is_syncing = false;
        row.locked_by = '';
        row.lock_expires_at = null;
      }
      return { rows: [], rowCount: 1 };
    }

    if (sql.includes('FROM sync_worker_state')) {
      return { rows: state.sync_worker_state.slice(0, 1) as any[], rowCount: 1 };
    }

    if (sql.startsWith('SELECT * FROM settings') || sql.startsWith('SELECT key, value FROM settings')) {
      return { rows: state.settings as any[], rowCount: state.settings.length };
    }

    if (sql.startsWith("SELECT value FROM settings WHERE key = '")) {
      const m = sql.match(/WHERE key = '([^']+)'/);
      const row = m ? state.settings.find((s) => s.key === m[1]) : null;
      return { rows: row ? [row] : ([] as any[]), rowCount: row ? 1 : 0 };
    }

    if (sql.startsWith('INSERT INTO settings')) {
      const [key, value, updated_by = 'SYSTEM'] = params;
      const existing = state.settings.find((s) => s.key === key);
      if (!existing) state.settings.push({ key, value, updated_by, updated_at: new Date() });
      else existing.value = value;
      return { rows: [], rowCount: 1 };
    }

    if (sql.includes('FROM sync_checkpoints')) {
      const targetSource = sql.includes('rental_gate_direct') ? 'rental_gate_direct' : (params[0] || 'rental_gate_direct');
      const row = state.sync_checkpoints.find((c) => c.source === targetSource || c.source_name === targetSource);
      return { rows: row ? [row] : ([] as any[]), rowCount: row ? 1 : 0 };
    }

    if (sql.startsWith('INSERT INTO sync_checkpoints (')) {
      const source = String(params[0] || 'rental_gate_direct');
      let existing = state.sync_checkpoints.find((c) => c.source === source);
      let lastCursor = '';
      let lastStatus = 'idle';
      let lastSuccessAt: Date | null = null;
      let imported = 0;
      let parsedMeta: Record<string, any> = {};

      if (sql.includes('last_successful_at') && sql.includes('last_batch_count') && params.length >= 8) {
        // [sourceName, finishedAt, syncComplete ? finishedAt : null, cursor, batchCount, finalStatus, statusMessage, JSON.stringify(meta)]
        lastSuccessAt = params[2] ? new Date(String(params[2])) : null;
        lastCursor = String(params[3] || '');
        imported = Number(params[4] || 0);
        lastStatus = String(params[5] || 'idle');
        parsedMeta = typeof params[7] === 'string' ? JSON.parse(params[7]) : (params[7] || {});
      } else if (sql.includes('last_successful_at') && sql.includes('last_batch_count') && params.length === 6) {
        // [source, status, batchCount, cleanErr, JSON.stringify(meta), cleanCursor]
        lastStatus = String(params[1] || 'idle');
        imported = Number(params[2] || 0);
        parsedMeta = typeof params[4] === 'string' ? JSON.parse(params[4]) : (params[4] || {});
        lastCursor = String(params[5] || '');
        if (lastStatus === 'ok' || lastStatus === 'success') lastSuccessAt = new Date();
      } else if (params.length <= 3) {
        lastStatus = 'error';
      }

      if (!existing) {
        existing = {
          source,
          source_name: source,
          last_cursor: lastCursor,
          last_status: lastStatus,
          last_success_at: lastSuccessAt,
          last_successful_at: lastSuccessAt,
          last_error: '',
          last_imported_count: imported,
          last_updated_count: 0,
          meta: parsedMeta,
          updated_at: new Date()
        };
        state.sync_checkpoints.push(existing);
      } else {
        if (lastCursor) existing.last_cursor = lastCursor;
        existing.last_status = lastStatus || existing.last_status;
        if (lastSuccessAt) {
          existing.last_success_at = lastSuccessAt;
          existing.last_successful_at = lastSuccessAt;
        }
        existing.last_imported_count = imported;
        existing.meta = { ...(existing.meta || {}), ...parsedMeta };
        existing.updated_at = new Date();
      }
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE sync_checkpoints SET last_status =')) {
      const existing = state.sync_checkpoints.find((c) => c.source === 'rental_gate_direct') || state.sync_checkpoints[0];
      if (existing) {
        if (sql.includes("'success'") && params.length === 0) {
          existing.last_status = 'success';
          existing.last_error = '';
        } else if (params.length >= 5) {
          existing.last_status = params[1];
          existing.last_error = params[3] || '';
          const metaPatch = typeof params[4] === 'string' ? JSON.parse(params[4]) : (params[4] || {});
          existing.meta = { ...(existing.meta || {}), ...metaPatch };
          if (params[1] === 'success' && params[2]) {
            existing.last_successful_at = new Date(String(params[2]));
            existing.last_success_at = existing.last_successful_at;
          }
        }
      }
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('UPDATE sync_checkpoints SET meta =')) {
      const existing = state.sync_checkpoints.find((c) => c.source === 'rental_gate_direct') || state.sync_checkpoints[0];
      const patch = typeof params[0] === 'string' ? JSON.parse(params[0]) : (params[0] || {});
      if (existing) existing.meta = { ...(existing.meta || {}), ...patch };
      else state.sync_checkpoints.push({ source: 'rental_gate_direct', source_name: 'rental_gate_direct', last_cursor: '', last_status: 'idle', meta: patch });
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('SELECT reservation_number, source_reservation_id, original_status_code, internal_status')) {
      const rows = state.reservations.filter((r) => !r.deleted_at);
      return { rows: rows as any[], rowCount: rows.length };
    }

    if (sql.startsWith('SELECT id, reservation_number, source_reservation_id, original_status_code, last_sync_at, updated_at FROM reservations')) {
      const rows = state.reservations.filter((r) => !r.deleted_at);
      return { rows: rows as any[], rowCount: rows.length };
    }

    if (sql.startsWith('SELECT * FROM reservations WHERE reservation_number = ANY')) {
      const nums: string[] = params[0] || [];
      const ids: string[] = params[1] || [];
      const rows = state.reservations.filter(
        (r) => nums.includes(r.reservation_number) || nums.includes(r.source_reservation_id) || ids.includes(r.id)
      );
      return { rows: rows as any[], rowCount: rows.length };
    }

    if (sql.startsWith('SELECT reservation_number, source_reservation_id FROM reservations')) {
      const nums: string[] = Array.isArray(params[0]) ? params[0] : [];
      const srcIds: string[] = Array.isArray(params[1]) ? params[1] : [];
      const rows = state.reservations
        .filter((r) => nums.includes(r.reservation_number) || srcIds.includes(r.source_reservation_id) || srcIds.includes(r.reservation_number))
        .map((r) => ({ reservation_number: r.reservation_number, source_reservation_id: r.source_reservation_id }));
      return { rows: rows as any[], rowCount: rows.length };
    }

    if (sql.startsWith('SELECT id, reservation_number, source_reservation_id FROM reservations')) {
      const ids: string[] = params[0] || [];
      const refs: string[] = params[1] || [];
      const rows = state.reservations.filter(
        (r) => ids.includes(r.id) || refs.includes(r.reservation_number) || refs.includes(r.source_reservation_id)
      );
      return { rows: rows as any[], rowCount: rows.length };
    }

    if (sql.startsWith('SELECT COUNT(*)::int AS cnt FROM reservations')) {
      return { rows: [{ cnt: state.reservations.filter((r) => !r.deleted_at).length }] as any[], rowCount: 1 };
    }

    if (sql.startsWith('SELECT * FROM reservations WHERE deleted_at IS NULL AND (')) {
      const rows = state.reservations.filter((r) => !r.deleted_at);
      return { rows: rows as any[], rowCount: rows.length };
    }

    if (sql.startsWith('SELECT * FROM reservations WHERE deleted_at IS NULL')) {
      const rows = state.reservations.filter((r) => !r.deleted_at);
      return { rows: rows as any[], rowCount: rows.length };
    }

    if (sql.startsWith('SELECT * FROM reservations')) {
      return { rows: state.reservations as any[], rowCount: state.reservations.length };
    }

    if (sql.startsWith('SELECT * FROM extensions')) {
      return { rows: state.extensions as any[], rowCount: state.extensions.length };
    }

    if (sql.startsWith('INSERT INTO reservations (')) {
      const colMatch = sql.match(/INSERT INTO reservations\s*\(([^)]+)\)/i);
      const cols = colMatch
        ? colMatch[1].split(',').map((c) => c.trim()).filter(Boolean)
        : [];
      const rowCount = Array.isArray(params[0]) ? params[0].length : 0;
      const returningRows: Array<{ inserted: boolean }> = [];
      for (let i = 0; i < rowCount; i++) {
        const row: Record<string, any> = { deleted_at: null };
        for (let c = 0; c < cols.length; c++) {
          const valArr = params[c];
          row[cols[c]] = Array.isArray(valArr) ? valArr[i] : valArr;
        }
        if (!row.last_sync_at) row.last_sync_at = row.updated_at || new Date();
        const idx = state.reservations.findIndex(
          (r) =>
            r.reservation_number === row.reservation_number ||
            (r.source_reservation_id && row.source_reservation_id && r.source_reservation_id === row.source_reservation_id)
        );
        if (idx >= 0) {
          state.reservations[idx] = { ...state.reservations[idx], ...row };
          returningRows.push({ inserted: false });
        } else {
          state.reservations.push(row);
          returningRows.push({ inserted: true });
        }
      }
      return { rows: returningRows as any[], rowCount };
    }

    if (sql.startsWith('INSERT INTO sync_log')) {
      state.sync_log.unshift({
        id: params[0],
        run_id: params[1] || params[0],
        source: params[2],
        status: params[5],
        imported_count: params[6],
        updated_count: params[7],
        finished_at: params[19]
      });
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('INSERT INTO sheets_mirror_outbox')) {
      state.sheets_mirror_outbox.push({ id: params[0] });
      return { rows: [], rowCount: 1 };
    }

    if (sql.startsWith('SELECT COUNT(*)::int AS cnt FROM')) {
      return { rows: [{ cnt: 0 }] as any[], rowCount: 1 };
    }

    return { rows: [], rowCount: 0 };
  }

  return {
    state,
    queries,
    query: runQuery,
    async withTransaction<T>(fn: (client: any) => Promise<T>): Promise<T> {
      return fn({ query: runQuery });
    }
  };
}

function makeMockBooking(n: number, opts: { status?: string; updatedAt?: string; id?: number } = {}) {
  const numStr = `RG-${String(n).padStart(5, '0')}`;
  return {
    id: opts.id ?? 1000 + n,
    code: numStr,
    reservationNumber: numStr,
    customerName: `عميل ${n}`,
    customerPhone: `050${String(1000000 + n)}`,
    companyName: 'Test Rent',
    carName: 'Toyota Camry',
    startDate: '2026-12-01T10:00:00Z',
    endDate: '2026-12-05T10:00:00Z',
    totalAmount: 1200,
    paidAmount: 200,
    status: opts.status || 'Confirmed',
    updatedAt: opts.updatedAt || '2026-12-01T12:00:00Z',
    createdAt: '2026-12-01T09:00:00Z'
  };
}

test('Hybrid sync plan chooses initial (batchSize 500) before first sync and incremental with overlap afterward', () => {
  const initialPlan = resolveSyncExecutionPlan({
    requestedMode: 'hybrid',
    lastSuccessfulAt: null
  });
  assert.equal(initialPlan.mode, 'initial');
  assert.equal(initialPlan.batchSize, DEFAULT_SYNC_BATCH_SIZE);
  assert.equal(initialPlan.sinceIso, '');

  const lastAt = '2026-12-10T10:00:00.000Z';
  const incPlan = resolveSyncExecutionPlan({
    requestedMode: 'hybrid',
    lastSuccessfulAt: lastAt,
    overlapMinutes: 10
  });
  assert.equal(incPlan.mode, 'incremental');
  assert.equal(incPlan.sinceIso, '2026-12-10T09:50:00.000Z');

  const recPlan = resolveSyncExecutionPlan({ requestedMode: 'reconcile', lastSuccessfulAt: lastAt });
  assert.equal(recPlan.mode, 'reconcile');
});

test('filterIncrementalRows detects modified older Booking IDs, missing DB bookings, and status drift', () => {
  const sinceMs = Date.parse('2026-12-10T09:50:00.000Z');
  const existingByKey = new Map<string, { statusCode?: string }>([
    ['1001', { statusCode: 'confirmed' }],
    ['1002', { statusCode: 'confirmed' }],
    ['1003', { statusCode: 'pending' }]
  ]);

  const rows = [
    // Old booking ID #1001 whose status was edited inside overlap window -> MUST include
    makeMockBooking(1, { id: 1001, status: 'Active', updatedAt: '2026-12-10T09:55:00.000Z' }),
    // Completely unchanged older booking #1002 -> MAY skip
    makeMockBooking(2, { id: 1002, status: 'confirmed', updatedAt: '2026-12-01T08:00:00.000Z' }),
    // Older booking #1003 with older updatedAt BUT status drifted in source -> MUST include
    makeMockBooking(3, { id: 1003, status: 'completed', updatedAt: '2026-12-01T08:00:00.000Z' }),
    // Booking #1004 missing from DB entirely even with old timestamp -> MUST include
    makeMockBooking(4, { id: 1004, status: 'confirmed', updatedAt: '2026-11-20T08:00:00.000Z' })
  ];

  const out = filterIncrementalRows(rows, {
    mode: 'incremental',
    sinceMs,
    existingByKey,
    extractKey: (r) => String(r.id),
    extractStatusCode: (r) => crmCore.extractReservationStatusCode(r, false)
  });

  const keptIds = out.changedRows.map((r) => r.id);
  assert.deepEqual(keptIds, [1001, 1003, 1004]);
  assert.equal(out.skippedUnchangedCount, 1);
});

test('toCanonicalSyncLifecycleState maps all 9 required lifecycle states accurately', () => {
  assert.equal(toCanonicalSyncLifecycleState({ isSyncing: false, phase: 'idle' }), 'Idle');
  assert.equal(toCanonicalSyncLifecycleState({ isSyncing: true, phase: 'initializing' }), 'Initializing');
  assert.equal(toCanonicalSyncLifecycleState({ isSyncing: true, phase: 'fetching_bookings' }), 'Running');
  assert.equal(toCanonicalSyncLifecycleState({ isSyncing: true, pauseRequested: true }), 'Pausing');
  assert.equal(toCanonicalSyncLifecycleState({ isSyncing: false, phase: 'paused' }), 'Paused');
  assert.equal(toCanonicalSyncLifecycleState({ isSyncing: true, cancelRequested: true }), 'Stopping');
  assert.equal(toCanonicalSyncLifecycleState({ isSyncing: false, phase: 'cancelled' }), 'Stopped');
  assert.equal(toCanonicalSyncLifecycleState({ isSyncing: false, phase: 'completed' }), 'Completed');
  assert.equal(toCanonicalSyncLifecycleState({ isSyncing: false, phase: 'error' }), 'Failed');
});

test('computeReconciliationDiff reports countDiff, unsynced, statusDrift, oldModified, and duplicates', () => {
  const diff = computeReconciliationDiff(
    [
      { key: '1', reservationNumber: 'RG-00001', statusCode: 'confirmed', updatedAtMs: 1000 },
      { key: '2', reservationNumber: 'RG-00002', statusCode: 'completed', updatedAtMs: 1000 },
      { key: '3', reservationNumber: 'RG-00003', statusCode: 'confirmed', updatedAtMs: 25000 },
      { key: '4', reservationNumber: 'RG-00004', statusCode: 'confirmed', updatedAtMs: 1000 }
    ],
    [
      { key: '1', reservationNumber: 'RG-00001', statusCode: 'confirmed', lastSyncAtMs: 1000, updatedAtMs: 1000 },
      { key: '2', reservationNumber: 'RG-00002', statusCode: 'pending', lastSyncAtMs: 1000, updatedAtMs: 1000 },
      { key: '3', reservationNumber: 'RG-00003', statusCode: 'confirmed', lastSyncAtMs: 5000, updatedAtMs: 5000 },
      { key: '3', reservationNumber: 'RG-00003', statusCode: 'confirmed', lastSyncAtMs: 5000, updatedAtMs: 5000 }
    ]
  );

  assert.equal(diff.apiCount, 4);
  assert.equal(diff.pgCount, 4);
  assert.deepEqual(diff.unsyncedIds, ['4']);
  assert.equal(diff.statusDrift.length, 1);
  assert.equal(diff.statusDrift[0].identifier, '2');
  assert.deepEqual(diff.oldModifiedIds, ['3']);
  assert.deepEqual(diff.duplicateIds, ['3']);
});

test('isPoolExhaustionError and isTransientPgError identify PG 53300 and max_client_conn cleanly', () => {
  assert.equal(isPoolExhaustionError({ code: '53300', message: 'too many clients' }), true);
  assert.equal(isPoolExhaustionError(new Error('remaining connection slots are reserved: max_client_conn')), true);
  assert.equal(isTransientPgError({ code: '53300' }), true);
  assert.equal(isPoolExhaustionError(new Error('syntax error at or near SELECT')), false);
});

test('Streamed initial import saves batches of 500 records + checkpoints, and failure preserves existing DB data', async () => {
  const db = createHybridMockDb();
  const prevToken = process.env.RG_TOKEN;
  process.env.RG_TOKEN = 'test_token_hybrid_sync_123456';

  try {
    // Seed 1,050 unique source bookings across 3 pages (350 each) to trigger >2 flushed 500-record batches
    const allBookings = Array.from({ length: 1050 }, (_, i) => makeMockBooking(i + 1));

    const mockFetch = (async (url: string) => {
      const u = String(url);
      const rawPage = new URL(u, 'https://api.test.local').searchParams.get('page');
      const pageNum = rawPage !== null ? Math.max(0, Number(rawPage)) : 0;
      if (u.includes('/cancelled-reservations') || u.includes('/company-changes')) {
        return new Response(JSON.stringify({ content: [], totalPages: 1, totalElements: 0, number: 0, last: true }), { status: 200 });
      }
      const start = pageNum * 350;
      const slice = allBookings.slice(start, start + 350);
      return new Response(
        JSON.stringify({
          content: slice,
          number: pageNum,
          totalPages: 3,
          totalElements: 1050,
          size: 350,
          last: pageNum >= 2
        }),
        { status: 200 }
      );
    }) as any;

    const actor = { id: 'USR_1', name: 'Dev', role: 'developer' };
    const result = await pullFromRentalGateDirect(
      db,
      actor,
      { syncMode: 'initial', batchSize: 500, maxPages: 10 },
      mockFetch
    );

    assert.equal(result.syncMode, 'initial');
    assert.equal(result.batchSize, 500);
    assert.equal(result.importedCount, 1050);
    assert.equal(db.state.reservations.length, 1050);
    const ck = db.state.sync_checkpoints.find((c) => c.source_name === 'rental_gate_direct');
    assert.ok(ck);
    assert.equal(ck.last_status, 'success');

    // Now simulate an API 500 outage — existing 1,050 DB reservations MUST remain intact
    const failingFetch = (async () => new Response('Server Error', { status: 500 })) as any;
    await assert.rejects(
      () => pullFromRentalGateDirect(db, actor, { syncMode: 'incremental' }, failingFetch),
      /HTTP_ERROR|RENTAL_GATE_API_ERROR|500/i
    );
    assert.equal(db.state.reservations.length, 1050);
  } finally {
    if (prevToken === undefined) delete process.env.RG_TOKEN;
    else process.env.RG_TOKEN = prevToken;
  }
});

test('Incremental sync uses updatedFrom overlap window and updates modified older Booking IDs', async () => {
  const db = createHybridMockDb();
  const prevToken = process.env.RG_TOKEN;
  process.env.RG_TOKEN = 'test_token_hybrid_sync_123456';

  try {
    const actor = { id: 'USR_1', name: 'Dev', role: 'developer' };
    // Pre-populate an older booking ID (#150) & unchanged booking (#151)
    await ingestIncrementalSyncBatch(db, {
      source: 'rental_gate_direct',
      actor,
      isFullSnapshot: false,
      reservations: [
        makeMockBooking(150, { id: 150, status: 'Pending', updatedAt: '2026-12-01T10:00:00Z' }),
        makeMockBooking(151, { id: 151, status: 'Confirmed', updatedAt: '2026-12-01T10:00:00Z' })
      ]
    });
    // Seed checkpoint with last_successful_at
    db.state.sync_checkpoints.length = 0;
    db.state.sync_checkpoints.push({
      source: 'rental_gate_direct',
      source_name: 'rental_gate_direct',
      last_cursor: '',
      last_status: 'success',
      last_success_at: new Date('2026-12-10T10:00:00.000Z'),
      last_successful_at: new Date('2026-12-10T10:00:00.000Z'),
      last_error: '',
      last_imported_count: 2,
      last_updated_count: 0,
      meta: {}
    });

    const requestedUrls: string[] = [];
    const mockFetch = (async (url: string) => {
      const u = String(url);
      requestedUrls.push(u);
      if (u.includes('/cancelled-reservations') || u.includes('/company-changes')) {
        return new Response(JSON.stringify({ content: [], number: 0, totalPages: 1, totalElements: 0, last: true }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          content: [
            // Older ID #150 modified within overlap window!
            makeMockBooking(150, { id: 150, status: 'Confirmed', updatedAt: '2026-12-10T09:56:00.000Z' }),
            // Unchanged older ID #151
            makeMockBooking(151, { id: 151, status: 'Confirmed', updatedAt: '2026-12-01T10:00:00Z' }),
            // Brand new booking #999
            makeMockBooking(999, { id: 999, status: 'Confirmed', updatedAt: '2026-12-10T10:02:00.000Z' })
          ],
          number: 0,
          totalPages: 1,
          totalElements: 3,
          last: true
        }),
        { status: 200 }
      );
    }) as any;

    const res = await pullFromRentalGateDirect(
      db,
      actor,
      { syncMode: 'incremental', overlapMinutes: 10 },
      mockFetch
    );

    assert.equal(res.syncMode, 'incremental');
    assert.ok(requestedUrls.some((u) => u.includes('updatedFrom=2026-12-10T09%3A50%3A00')));
    assert.equal(res.importedCount, 1);
    assert.equal(res.updatedCount, 1);
    const updatedOld = db.state.reservations.find((r) => r.reservation_number === 'RG-00150');
    assert.equal(updatedOld?.original_status_code, 'confirmed');
  } finally {
    if (prevToken === undefined) delete process.env.RG_TOKEN;
    else process.env.RG_TOKEN = prevToken;
  }
});

test('Reconciliation selectively repairs unsynced & status-drifted bookings without full re-import', async () => {
  const db = createHybridMockDb();
  const prevToken = process.env.RG_TOKEN;
  process.env.RG_TOKEN = 'test_token_hybrid_sync_123456';

  try {
    const actor = { id: 'USR_1', name: 'Dev', role: 'developer' };
    await ingestIncrementalSyncBatch(db, {
      source: 'rental_gate_direct',
      actor,
      isFullSnapshot: false,
      reservations: [
        makeMockBooking(201, { id: 201, status: 'Confirmed', updatedAt: '2026-12-01T10:00:00Z' }),
        makeMockBooking(202, { id: 202, status: 'Pending', updatedAt: '2026-12-01T10:00:00Z' })
      ]
    });

    const mockFetch = (async (url: string) => {
      const u = String(url);
      if (u.includes('/cancelled-reservations') || u.includes('/company-changes')) {
        return new Response(JSON.stringify({ content: [], number: 0, totalPages: 1, totalElements: 0, last: true }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          content: [
            makeMockBooking(201, { id: 201, status: 'Confirmed', updatedAt: '2026-12-01T10:00:00Z' }),
            // Status drift on #202
            makeMockBooking(202, { id: 202, status: 'Completed', updatedAt: '2026-12-09T10:00:00Z' }),
            // Unsynced missing booking #203
            makeMockBooking(203, { id: 203, status: 'Confirmed', updatedAt: '2026-12-02T10:00:00Z' })
          ],
          number: 0,
          totalPages: 1,
          totalElements: 3,
          last: true
        }),
        { status: 200 }
      );
    }) as any;

    const rec = await reconcileSyncWithSource(db, actor, {}, mockFetch);
    assert.equal(rec.summary.apiCount, 3);
    assert.equal(rec.summary.unsyncedIds.length, 1);
    assert.equal(rec.summary.statusDrift.length, 1);
    assert.equal(rec.repairedCount, 2);
    assert.equal(db.state.reservations.length, 3);
    assert.equal(db.state.reservations.find((r) => r.reservation_number === 'RG-00202')?.original_status_code, 'completed');
  } finally {
    if (prevToken === undefined) delete process.env.RG_TOKEN;
    else process.env.RG_TOKEN = prevToken;
  }
});

test('Double loading spinner guards, auth token preservation, and mirror sync parity hold', () => {
  const rootDir = process.cwd();
  const css = fs.readFileSync(path.join(rootDir, 'assets/css/style.css'), 'utf8');
  const appJs = fs.readFileSync(path.join(rootDir, 'assets/js/app.js'), 'utf8');
  const mirrorAppJs = fs.readFileSync(path.join(rootDir, 'src/assets/js/app.js'), 'utf8');
  const authJs = fs.readFileSync(path.join(rootDir, 'assets/js/auth.js'), 'utf8');

  assert.equal(appJs, mirrorAppJs, 'assets/js/app.js and src/assets/js/app.js must be byte-identical');
  assert.match(
    css,
    /\.btn\[aria-busy="true"\]:not\(\.rg-uiv-send-btn\):not\(\.rg-pull-mini-car-btn\):not\(\.rg-spinning\):not\(\.btn-icon\):not\(\[data-single-spinner="true"\]\)::after/
  );
  assert.ok(appJs.includes('جارٍ تسجيل الدخول...'), 'Arabic login button loading text must be exact');
  assert.ok(
    appJs.includes("root.RGUiverse.setSendState(submitBtn, 'idle', idleLabel);"),
    'Failed login must cleanly reset button back to idle state'
  );
  assert.ok(
    appJs.includes('id="refresh-view-btn" data-single-spinner="true"'),
    'Topbar refresh button must prevent second pseudo-element spinner'
  );
  assert.ok(
    authJs.includes('isExplicitUnauthorizedResult') && authJs.includes('restoreSessionPromise'),
    'Auth session restoration must be deduplicated and preserve tokens on transient errors'
  );
});
