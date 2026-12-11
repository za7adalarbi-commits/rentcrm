import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { normalizeManifestPayload, readServerVersionManifest, attachAppVersionHeaders } from '../backend/versionManifest.js';
import {
  sanitizeChangePayload,
  redactChangeEventForUser,
  recordChangeEvent,
  queryChangeEventsForSession,
  markChangeEventsDelivered,
  getChangeEventsTelemetry
} from '../backend/changeTracker.js';
import { getDeltaSync, updateReservationDetails, updateCustomerProfile } from '../backend/queries.js';
import { getUpdateSyncTelemetry } from '../backend/devControlCenter.js';
import { dispatchCrmRequest } from '../backend/router.js';
import type { AuthSession } from '../backend/auth.js';
import type { DbExecutor } from '../backend/db.js';

function loadCoreFromDisk() {
  const corePath = path.resolve(process.cwd(), 'assets/js/core.js');
  const code = fs.readFileSync(corePath, 'utf8');
  const sandbox: any = { window: {}, globalThis: {}, console };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return sandbox.RGCrmCore || sandbox.window.RGCrmCore;
}

function createInMemoryChangeDb() {
  let seqCounter = 0;
  const events: any[] = [];
  let rollbackMode = false;

  const mockExec: DbExecutor & { _events: any[]; setRollbackMode: (v: boolean) => void } = {
    _events: events,
    setRollbackMode(v: boolean) {
      rollbackMode = v;
    },
    async query<T = any>(sql: string, params: any[] = []): Promise<{ rows: T[]; rowCount: number }> {
      const s = String(sql || '').trim();
      if (s.includes('INSERT INTO change_events')) {
        seqCounter += 1;
        const row = {
          seq: seqCounter,
          event_id: String(params[0] || `EVT_${seqCounter}`),
          entity_type: String(params[1] || ''),
          entity_id: String(params[2] || ''),
          operation_type: String(params[3] || 'update'),
          changed_fields: JSON.parse(String(params[4] || '[]')),
          payload_json: JSON.parse(String(params[5] || '{}')),
          version: Number(params[6] || seqCounter),
          row_version: Number(params[7] || 1),
          employee_id: String(params[8] || ''),
          transaction_id: String(params[9] || ''),
          delivered_count: 0,
          delivery_status: 'recorded',
          last_error: '',
          created_at: new Date().toISOString()
        };
        events.push(row);
        return { rows: [row as unknown as T], rowCount: 1 };
      }
      if (s.includes('SELECT COALESCE(MAX(seq), 0)::bigint AS max_seq FROM change_events')) {
        const maxSeq = events.length ? events[events.length - 1].seq : 0;
        return { rows: [{ max_seq: maxSeq } as unknown as T], rowCount: 1 };
      }
      if (s.includes('FROM change_events') && s.includes('WHERE seq > $1::bigint')) {
        const afterSeq = Number(params[0] || 0);
        const limit = Number(params[1] || 120);
        const filtered = events.filter((e) => e.seq > afterSeq).slice(0, limit);
        return { rows: filtered as unknown as T[], rowCount: filtered.length };
      }
      if (s.includes('UPDATE change_events') && s.includes("delivery_status = 'delivered'")) {
        const ids = new Set((params[0] || []).map(String));
        for (const e of events) {
          if (ids.has(String(e.event_id))) {
            e.delivered_count += 1;
            e.delivery_status = 'delivered';
            e.last_error = '';
          }
        }
        return { rows: [], rowCount: ids.size };
      }
      if (s.includes('UPDATE change_events') && s.includes("delivery_status = 'failed'")) {
        const ids = new Set((params[0] || []).map(String));
        const errTxt = String(params[1] || '');
        for (const e of events) {
          if (ids.has(String(e.event_id))) {
            e.delivery_status = 'failed';
            e.last_error = errTxt;
          }
        }
        return { rows: [], rowCount: ids.size };
      }
      if (s.includes('delivery_status = \'recorded\'') && s.includes('FROM change_events')) {
        const maxSeq = events.length ? events[events.length - 1].seq : 0;
        const pendingCnt = events.filter((e) => e.delivery_status === 'recorded').length;
        const failedCnt = events.filter((e) => e.delivery_status === 'failed').length;
        const deliveredCnt = events.filter((e) => e.delivery_status === 'delivered').length;
        return {
          rows: [{
            latest_seq: maxSeq,
            total_24h: events.length,
            delivered_24h: deliveredCnt,
            pending_cnt: pendingCnt,
            failed_cnt: failedCnt,
            last_event_at: events.length ? events[events.length - 1].created_at : null
          } as unknown as T],
          rowCount: 1
        };
      }
      if (s.includes('WHERE delivery_status = \'failed\'')) {
        const failedRows = events.filter((e) => e.delivery_status === 'failed').slice(0, 10);
        return { rows: failedRows as unknown as T[], rowCount: failedRows.length };
      }
      return { rows: [], rowCount: 0 };
    },
    async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      const snapLen = events.length;
      const snapSeq = seqCounter;
      try {
        const out = await fn(mockExec);
        if (rollbackMode) throw new Error('FORCED_TX_ROLLBACK');
        return out;
      } catch (err) {
        events.length = snapLen;
        seqCounter = snapSeq;
        throw err;
      }
    }
  };
  return mockExec;
}

function makeSession(overrides: Record<string, any> = {}): AuthSession {
  return {
    token: 'tok_test',
    user: {
      id: 'EMP_1',
      name: 'Tester',
      username: 'tester',
      role: 'general_manager',
      permissions: [
        'view_reservations', 'manage_reservations', 'edit_reservation_details',
        'view_customers', 'edit_customer_details', 'view_customer_id', 'view_activity'
      ],
      active: true,
      ...overrides
    }
  } as any;
}

// 1. Version Manifest schema & SHA-256 verification
test('1. Enriched Version Manifest includes integrityHash, minSupportedVersion, bundleSizeBytes, and assets SHA-256 map', () => {
  const m = readServerVersionManifest();
  assert.ok(m.version.length > 0);
  assert.ok(m.currentVersion.length > 0);
  assert.ok(m.latestVersion.length > 0);
  assert.ok(m.minSupportedVersion.length > 0);
  assert.ok(m.releaseDate.length > 0);
  assert.ok(Array.isArray(m.changelog) && m.changelog.length >= 1);
  assert.match(m.integrityHash, /^[a-f0-9]{64}$/i);
  assert.ok(m.bundleSizeBytes > 0);
  assert.ok(Object.keys(m.assets).length >= 5);

  const mockRes: any = {
    h: {} as Record<string, string>,
    getHeader(k: string) { return this.h[k.toLowerCase()]; },
    setHeader(k: string, v: string) { this.h[k.toLowerCase()] = String(v); }
  };
  attachAppVersionHeaders(mockRes);
  assert.equal(mockRes.h['x-app-version'], m.version);
  assert.equal(mockRes.h['x-app-integrity'], m.integrityHash.slice(0, 16));
});

// 2. SHA-256 asset verification & corrupted manifest rejection
test('2. SHA-256 checksum helper detects valid hashes and rejects tampered bundles', () => {
  const core = loadCoreFromDisk();
  const sampleBuf = Buffer.from('console.log("rg-crm-v2");', 'utf8');
  const expectedHex = crypto.createHash('sha256').update(sampleBuf).digest('hex');
  const tamperedHex = crypto.createHash('sha256').update('tampered').digest('hex');

  assert.equal(core.verifySha256HexEqual(expectedHex, expectedHex.toUpperCase()), true);
  assert.equal(core.verifySha256HexEqual(expectedHex, tamperedHex), false);

  const okMeta = core.verifyManifestMetadata({
    currentVersion: '2026.02.1',
    latestVersion: '2026.03.0',
    minSupportedVersion: '2026.01.0',
    integrityHash: expectedHex,
    assets: { '/app.js': { size: 20, sha256: expectedHex } }
  }, '2026.02.1');
  assert.equal(okMeta.valid, true);

  const badMeta = core.verifyManifestMetadata({
    latestVersion: '2026.03.0',
    minSupportedVersion: '2026.05.0',
    integrityHash: 'not-hex',
    assets: {}
  });
  assert.equal(badMeta.valid, false);
});

// 3. 9-state Update FSM transitions & automatic Rollback watchdog
test('3. 9-state Update FSM enforces valid lifecycle transitions and triggers automatic Rollback', () => {
  const core = loadCoreFromDisk();
  assert.equal(Object.keys(core.UPDATE_FSM_STATES).length, 9);

  let st = core.createUpdateFsmState('v100');
  assert.equal(st.state, 'IDLE');
  assert.equal(st.currentVersion, 'v100');

  st = core.transitionUpdateFsm(st, 'CHECKING', { targetVersion: 'v101' });
  assert.equal(st.state, 'CHECKING');

  st = core.transitionUpdateFsm(st, 'DOWNLOADING', { downloadPct: 45 });
  assert.equal(st.state, 'DOWNLOADING');
  assert.equal(st.downloadPct, 45);

  st = core.transitionUpdateFsm(st, 'VERIFYING', { integrityVerified: true });
  assert.equal(st.state, 'VERIFYING');

  st = core.transitionUpdateFsm(st, 'READY', { downloadPct: 100 });
  assert.equal(st.state, 'READY');

  // Invalid direct jump from IDLE -> APPLYING transitions to FAILED with reason
  const idleStart = core.createUpdateFsmState('v100');
  const rejected = core.transitionUpdateFsm(idleStart, 'APPLYING');
  assert.equal(rejected.state, 'FAILED');
  assert.match(String(rejected.lastError || ''), /INVALID_UPDATE_FSM_TRANSITION/);

  // Rollback trigger threshold check
  assert.equal(core.shouldTriggerRollback({ bootFailures: 1 }).shouldRollback, false);
  assert.equal(core.shouldTriggerRollback({ bootFailures: 2 }).shouldRollback, true);
  assert.equal(core.shouldTriggerRollback({ verifyFailed: true }).shouldRollback, true);

  st = core.transitionUpdateFsm(st, 'FAILED', { lastError: 'sha mismatch' });
  st = core.transitionUpdateFsm(st, 'ROLLBACK', { rollbackReason: 'sha mismatch' });
  assert.equal(st.state, 'ROLLBACK');
});

// 4. Safe Update Point deferral & Zero-Work-Loss snapshot recovery
test('4. Safe Update Point defers during active forms/mutations and Zero-Work-Loss snapshot restores cleanly for same user', () => {
  const core = loadCoreFromDisk();
  const unsafe = core.evaluateSafeUpdatePoint({
    hasInFlightMutations: false,
    isSyncing: false,
    hasOpenModal: true,
    hasDirtyDrafts: true
  });
  assert.equal(unsafe.safe, false);
  assert.ok(unsafe.reasons.includes('open_modal'));
  assert.ok(unsafe.reasons.includes('dirty_form_drafts'));

  const safe = core.evaluateSafeUpdatePoint({
    hasInFlightMutations: false,
    isSyncing: false,
    hasOpenModal: false,
    hasDirtyDrafts: false,
    hasUnsavedChanges: false
  });
  assert.equal(safe.safe, true);

  const snap = core.serializeWorkRecoveryState({
    userId: 'EMP_9',
    route: 'reservations',
    scrollTop: 420,
    drafts: [{ id: 'f-note', tag: 'textarea', selector: '#f-note', value: 'عميل سيسدد غداً' }],
    fromVersion: 'v100',
    toVersion: 'v101'
  });
  assert.ok(snap.length > 20);

  const restoredSame = core.parseWorkRecoveryState(snap, 'EMP_9', 60_000);
  assert.equal(restoredSame?.route, 'reservations');
  assert.equal(restoredSame?.scrollTop, 420);
  assert.equal(restoredSame?.drafts?.[0]?.value, 'عميل سيسدد غداً');

  const blockedOtherUser = core.parseWorkRecoveryState(snap, 'EMP_OTHER', 60_000);
  assert.equal(blockedOtherUser, null);
});

// 5. Transactional change_events ledger + rollback isolation
test('5. Transactional change_events ledger records monotonic seq and rolls back atomically on tx failure', async () => {
  const db = createInMemoryChangeDb();
  let evt1: any = null;
  await db.withTransaction(async (tx) => {
    evt1 = await recordChangeEvent(tx, {
      entityType: 'Reservation',
      entityId: 'RES_100',
      operationType: 'update',
      changedFields: ['status', 'notes'],
      payloadJson: { status: 'confirmed', token: 'SECRET_MUST_BE_STRIPPED' },
      rowVersion: 2,
      employeeId: 'EMP_1'
    });
  });
  assert.equal(evt1.seq, 1);
  assert.equal('token' in evt1.payloadJson, false);

  db.setRollbackMode(true);
  await assert.rejects(() =>
    db.withTransaction(async (tx) => {
      await recordChangeEvent(tx, {
        entityType: 'Problem',
        entityId: 'PRB_99',
        operationType: 'create',
        employeeId: 'EMP_1'
      });
    })
  );
  db.setRollbackMode(false);
  assert.equal(db._events.length, 1);
});

// 6. Strict RBAC filtering & customerIdNumber redaction on change_events + queryChangeEventsForSession
test('6. change_events enforces strict RBAC filtering and redacts customerIdNumber for unauthorized roles', async () => {
  const db = createInMemoryChangeDb();
  await recordChangeEvent(db, {
    entityType: 'Reservation',
    entityId: 'RES_1',
    operationType: 'update',
    changedFields: ['status', 'customerIdNumber'],
    payloadJson: { status: 'active', customerIdNumber: '1099887766' },
    employeeId: 'EMP_ADMIN'
  });
  await recordChangeEvent(db, {
    entityType: 'ActivityLog',
    entityId: 'ACT_1',
    operationType: 'create',
    payloadJson: { action: 'sensitive_audit' },
    employeeId: 'EMP_ADMIN'
  });
  await recordChangeEvent(db, {
    entityType: 'Employee',
    entityId: 'EMP_OTHER',
    operationType: 'update',
    payloadJson: { role: 'supervisor' },
    employeeId: 'EMP_ADMIN'
  });

  const agentSession = makeSession({
    id: 'EMP_AGENT',
    role: 'agent',
    permissions: ['view_reservations']
  });
  const managerSession = makeSession({ id: 'EMP_ADMIN', role: 'general_manager' });

  const agentRes = await queryChangeEventsForSession(db, agentSession, { afterSeq: 0, limit: 50 });
  assert.equal(agentRes.events.length, 1);
  assert.equal(agentRes.events[0].entityType, 'Reservation');
  assert.equal('customerIdNumber' in agentRes.events[0].payloadJson, false);
  assert.equal(agentRes.events[0].changedFields.includes('customerIdNumber'), false);

  const adminRes = await queryChangeEventsForSession(db, managerSession, { afterSeq: 0, limit: 50 });
  assert.equal(adminRes.events.length, 3);
  assert.equal(adminRes.events[0].payloadJson.customerIdNumber, '1099887766');
});

// 7. OCC row_version conflict detection & Conflict Resolution merge model
test('7. OCC row_version conflict rejects stale edits and buildConflictResolutionModel preserves local draft', async () => {
  const mockOccDb: DbExecutor = {
    async query<T = any>(sql: string): Promise<{ rows: T[]; rowCount: number }> {
      if (String(sql).includes('FROM reservations WHERE id = $1')) {
        return {
          rows: [{
            id: 'RES_50',
            reservation_number: '1050',
            customer_name: 'أحمد علي',
            customer_phone: '0501112233',
            customer_id_number: '1010101010',
            status: 'confirmed',
            last_update_text: 'تحديث الخادم الأحدث',
            priority: 'high',
            company: 'شركة',
            branch: 'الرياض',
            row_version: 5,
            updated_at: '2026-12-10T10:00:00.000Z',
            assigned_employee_ids: [],
            assigned_employee_names: [],
            pinned_critical: false
          } as unknown as T],
          rowCount: 1
        };
      }
      return { rows: [], rowCount: 0 };
    },
    async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      return fn(mockOccDb);
    }
  };

  await assert.rejects(
    () =>
      updateReservationDetails(mockOccDb, makeSession(), {
        reservationId: 'RES_50',
        lastUpdateText: 'تعديل المستخدم المحلي',
        baseSnapshot: { lastUpdateText: 'ملاحظة قديمة' },
        expectedRowVersion: 3
      }),
    (err: any) => {
      assert.match(String(err?.message || ''), /CONFLICT_STALE_DATA/);
      assert.equal(err?.conflictDetails?.entityType, 'Reservation');
      assert.equal(err?.conflictDetails?.serverRowVersion, 5);
      assert.ok(Array.isArray(err?.conflictDetails?.conflictingFields));
      assert.ok(err.conflictDetails.conflictingFields.includes('lastUpdateText'));
      return true;
    }
  );

  // Also check Customer OCC rejection
  const mockCustDb: DbExecutor = {
    async query<T = any>(): Promise<{ rows: T[]; rowCount: number }> {
      return {
        rows: [{
          id: 'CUST_1',
          full_name: 'عميل قديم',
          normalized_phone: '966501112233',
          raw_phone: '0501112233',
          customer_category: 'vip',
          classification_notes: 'من الخادم',
          row_version: 4,
          updated_at: '2026-12-10T11:00:00.000Z'
        } as unknown as T],
        rowCount: 1
      };
    },
    async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      return fn(mockCustDb);
    }
  };
  await assert.rejects(
    () => updateCustomerProfile(mockCustDb, makeSession(), { customerId: 'CUST_1', notes: 'مسودة', expectedRowVersion: 2 }),
    /CONFLICT_STALE_DATA/
  );

  const core = loadCoreFromDisk();
  const model = core.buildConflictResolutionModel({
    action: 'updateReservationDetails',
    entityType: 'Reservation',
    entityId: 'RES_50',
    serverRowVersion: 5,
    conflictingFields: ['notes'],
    serverRecord: { id: 'RES_50', rowVersion: 5, notes: 'الخادم' }
  }, { reservationId: 'RES_50', notes: 'مسودتي', expectedRowVersion: 3 });

  assert.equal(model.serverRowVersion, 5);
  assert.equal(model.localDraft.notes, 'مسودتي');
  assert.equal(model.fields.length, 1);
  assert.equal(model.fields[0].field, 'notes');
  assert.equal(model.fields[0].isConflicting, true);
});

// 8. 13-module Delta Sync returns incremental modules & afterSeq cursor pagination
test('8. getDeltaSync returns all 13 CRM modules, enforces RBAC on Customers/ActivityLogs, and serves cursor change_events', async () => {
  const mockDeltaDb: DbExecutor = {
    async query<T = any>(sql: string): Promise<{ rows: T[]; rowCount: number }> {
      const s = String(sql || '');
      if (s.includes('FROM reservations r')) {
        return { rows: [{ id: 'R1', reservation_number: '501', customer_name: 'A', customer_phone: '0500000001', customer_id_number: '1234567890', row_version: 2, updated_at: new Date().toISOString(), assigned_employee_ids: [], assigned_employee_names: [] } as unknown as T], rowCount: 1 };
      }
      if (s.includes('FROM customers')) {
        return { rows: [{ id: 'C1', full_name: 'A', phone: '0500000001', normalized_phone: '966500000001', id_number: '1234567890', row_version: 3, updated_at: new Date().toISOString() } as unknown as T], rowCount: 1 };
      }
      if (s.includes('FROM customer_notes')) {
        return { rows: [{ id: 'CN1', customer_id: 'C1', note_text: 'test', row_version: 1, updated_at: new Date().toISOString() } as unknown as T], rowCount: 1 };
      }
      if (s.includes('FROM follow_up_history')) {
        return { rows: [{ id: 'FH1', follow_up_id: 'F1', reservation_id: 'R1', action: 'edit', changed_at: new Date().toISOString() } as unknown as T], rowCount: 1 };
      }
      if (s.includes('FROM problem_updates')) {
        return { rows: [{ id: 'PU1', problem_id: 'P1', comment: 'note', created_at: new Date().toISOString() } as unknown as T], rowCount: 1 };
      }
      if (s.includes('FROM extensions')) {
        return { rows: [{ id: 'EX1', reservation_id: 'R1', ext_days: 2, updated_at: new Date().toISOString() } as unknown as T], rowCount: 1 };
      }
      if (s.includes('FROM activity_log') && !s.includes("entity_type IN ('Role'")) {
        return { rows: [{ id: 'AL1', user_name: 'Admin', action_type: 'edit', created_at: new Date().toISOString() } as unknown as T], rowCount: 1 };
      }
      if (s.includes('FROM change_events') && s.includes('MAX(seq)')) {
        return { rows: [{ max_seq: 12 } as unknown as T], rowCount: 1 };
      }
      if (s.includes('FROM change_events') && s.includes('WHERE seq >')) {
        return {
          rows: [{
            seq: 12,
            event_id: 'EVT_12',
            entity_type: 'Reservation',
            entity_id: 'R1',
            operation_type: 'update',
            changed_fields: ['notes'],
            payload_json: { notes: 'hi' },
            version: 12,
            row_version: 2,
            created_at: new Date().toISOString(),
            employee_id: 'EMP_1',
            transaction_id: 'TX_12',
            delivered_count: 0,
            delivery_status: 'recorded',
            last_error: ''
          } as unknown as T],
          rowCount: 1
        };
      }
      return { rows: [], rowCount: 0 };
    },
    async withTransaction<T>(fn: (tx: DbExecutor) => Promise<T>): Promise<T> {
      return fn(mockDeltaDb);
    }
  };

  const agentCustNoActSession = makeSession({
    role: 'agent',
    permissions: ['perms_sections_configured', 'view_reservations', 'view_customers']
  });
  const deltaCustRes = await getDeltaSync(mockDeltaDb, agentCustNoActSession, {
    updatedAfter: new Date(Date.now() - 60_000).toISOString(),
    afterSeq: 10
  });
  assert.equal(deltaCustRes.changedReservations.length, 1);
  assert.equal(deltaCustRes.changedCustomers.length, 1);
  assert.equal(deltaCustRes.changedCustomerNotes.length, 1);
  assert.equal(deltaCustRes.changedFollowUpHistory.length, 1);
  assert.equal(deltaCustRes.changedProblemUpdates.length, 1);
  assert.equal(deltaCustRes.changedExtensions.length, 1);
  assert.equal(deltaCustRes.changedActivityLogs.length, 0);
  assert.equal(deltaCustRes.latestSeq, 12);
  assert.equal(deltaCustRes.events.length, 1);

  const agentNoCustSession = makeSession({
    role: 'agent',
    permissions: ['perms_sections_configured', 'view_reservations']
  });
  const deltaBlocked = await getDeltaSync(mockDeltaDb, agentNoCustSession, {
    updatedAfter: new Date(Date.now() - 60_000).toISOString(),
    afterSeq: 10
  });
  assert.equal(deltaBlocked.changedCustomers.length, 0);
  assert.equal(deltaBlocked.changedCustomerNotes.length, 0);
  assert.equal(deltaBlocked.changedActivityLogs.length, 0);
});

// 9. Delivery acknowledgement & telemetry summary + Developer RBAC guard
test('9. markChangeEventsDelivered & getChangeEventsTelemetry track pending/delivered/failed & telemetry route blocks non-developers', async () => {
  const db = createInMemoryChangeDb();
  const e1 = await recordChangeEvent(db, { entityType: 'Reservation', entityId: 'R1', operationType: 'update', employeeId: 'EMP_1' });
  const e2 = await recordChangeEvent(db, { entityType: 'Problem', entityId: 'P1', operationType: 'create', employeeId: 'EMP_1' });
  assert.ok(e1 && e2);

  await markChangeEventsDelivered(db, [e1.eventId]);
  await markChangeEventsDelivered(db, [e2.eventId], 'SSE_STREAM_WRITE_TIMEOUT');

  const telemetry = await getChangeEventsTelemetry(db);
  assert.equal(telemetry.latestSeq, 2);
  assert.equal(telemetry.deliveredEvents24h, 1);
  assert.equal(telemetry.failedEvents, 1);
  assert.equal(telemetry.recentFailures.length, 1);

  const agentSession = makeSession({ role: 'agent' });
  await assert.rejects(
    () => getUpdateSyncTelemetry(db, agentSession),
    /FORBIDDEN/i
  );
  const routerGuardRes = await dispatchCrmRequest(db, {
    action: 'getUpdateSyncTelemetry',
    token: 'invalid'
  });
  assert.equal(routerGuardRes.success, false);
});

// 10. 6-state Realtime Sync FSM & Event Deduplication window
test('10. 6-state Realtime Sync FSM & dedupeRealtimeEventWindow reject duplicates safely', () => {
  const core = loadCoreFromDisk();
  assert.equal(Object.keys(core.REALTIME_SYNC_STATES).length, 6);

  let rFsm = core.createRealtimeSyncFsmState();
  assert.equal(rFsm.state, 'DISCONNECTED');
  rFsm = core.transitionRealtimeSyncState(rFsm, 'CONNECTED', { transport: 'sse' });
  assert.equal(rFsm.state, 'CONNECTED');
  rFsm = core.transitionRealtimeSyncState(rFsm, 'SYNCING', { lastSeq: 15 });
  assert.equal(rFsm.state, 'SYNCING');
  rFsm = core.transitionRealtimeSyncState(rFsm, 'SYNCED', { receivedEventsCount: 4, lastLatencyMs: 22 });
  assert.equal(rFsm.state, 'SYNCED');
  rFsm = core.transitionRealtimeSyncState(rFsm, 'ERROR', { lastError: 'drop' });
  assert.equal(rFsm.state, 'ERROR');
  rFsm = core.transitionRealtimeSyncState(rFsm, 'RECONNECTING', { transport: 'polling' });
  assert.equal(rFsm.state, 'RECONNECTING');

  const win: Record<string, number> = {};
  const t0 = 1_700_000_000_000;
  assert.equal(core.dedupeRealtimeEventWindow(win, 'EVT_1', t0, 10_000).duplicate, false);
  assert.equal(core.dedupeRealtimeEventWindow(win, 'EVT_1', t0 + 1000, 10_000).duplicate, true);
  // After TTL expiry, EVT_1 is accepted again cleanly
  assert.equal(core.dedupeRealtimeEventWindow(win, 'EVT_1', t0 + 15_000, 10_000).duplicate, false);
});

// 11. Concurrency / stress benchmark (500 concurrent change_events + cursor fetch)
test('11. Stress test: 500 rapid change_events writes and cursor catch-up complete cleanly with unique sequences', async () => {
  const db = createInMemoryChangeDb();
  const writes = Array.from({ length: 500 }, (_, i) =>
    recordChangeEvent(db, {
      entityType: i % 2 === 0 ? 'Reservation' : 'FollowUp',
      entityId: `ENT_${i}`,
      operationType: 'update',
      changedFields: ['notes'],
      payloadJson: { idx: i },
      employeeId: 'EMP_STRESS'
    })
  );
  const results = await Promise.all(writes);
  const seqs = results.map((r) => r?.seq).filter(Boolean);
  assert.equal(seqs.length, 500);
  assert.equal(new Set(seqs).size, 500);

  const page1 = await queryChangeEventsForSession(db, makeSession(), { afterSeq: 0, limit: 250 });
  assert.equal(page1.events.length, 250);
  assert.equal(page1.hasMoreEvents, true);

  const lastSeq1 = page1.events[page1.events.length - 1].seq;
  const page2 = await queryChangeEventsForSession(db, makeSession(), { afterSeq: lastSeq1, limit: 250 });
  assert.equal(page2.events.length, 250);
  assert.equal(page2.hasMoreEvents, false);
});
