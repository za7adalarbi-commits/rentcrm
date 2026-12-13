import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import type { QueryResult, QueryResultRow } from 'pg';
import { hashPassword, hashToken, isSseEventAllowedForSession } from '../backend/auth.js';
import { runWithIdempotency } from '../backend/cache.js';
import { ensureSchemaInitialized, type DbClient, type DbExecutor } from '../backend/db.js';
import { dispatchCrmRequest } from '../backend/router.js';
import {
  enqueueSheetsMirror,
  enqueueSheetsMirrorBatch,
  flushSheetsMirrorOutbox
} from '../backend/syncService.js';

function qr<T extends QueryResultRow = any>(rows: T[], rowCount = rows.length): QueryResult<T> {
  return { rows, rowCount, command: 'SELECT', oid: 0, fields: [] };
}

function createRichFollowUpAndIdempExecutor(sharedIdempRows?: any[]) {
  const salt = 'audit-salt-1';
  const passwordHash = hashPassword('Audit@2026', salt);
  const idempotencyRows = sharedIdempRows || [];

  const state = {
    employees: [
      {
        id: 'EMP_SUP',
        name: 'سارة المشرفة',
        username: 'sup_audit',
        phone: '0501111111',
        email: 'sup@example.com',
        job_title: 'مشرف',
        role: 'supervisor',
        permissions: JSON.stringify(['add_followup', 'edit_any_followup', 'assign_employees', 'view_activity']),
        status: 'active',
        password_hash: passwordHash,
        salt,
        last_activity: new Date().toISOString(),
        created_at: new Date(),
        updated_at: new Date(),
        row_version: 1
      },
      {
        id: 'EMP_AGENT',
        name: 'أحمد المتابع',
        username: 'agent_audit',
        phone: '0502222222',
        email: 'agent@example.com',
        job_title: 'موظف متابعة',
        role: 'agent',
        permissions: JSON.stringify(['add_followup']),
        status: 'active',
        password_hash: passwordHash,
        salt,
        last_activity: new Date().toISOString(),
        created_at: new Date(),
        updated_at: new Date(),
        row_version: 1
      }
    ],
    sessions: [
      {
        token_hash: hashToken('tok_sup'),
        employee_id: 'EMP_SUP',
        username: 'sup_audit',
        role: 'supervisor',
        expires_at: new Date(Date.now() + 3600_000),
        is_revoked: false,
        last_seen_at: new Date()
      },
      {
        token_hash: hashToken('tok_agent'),
        employee_id: 'EMP_AGENT',
        username: 'agent_audit',
        role: 'agent',
        expires_at: new Date(Date.now() + 3600_000),
        is_revoked: false,
        last_seen_at: new Date()
      }
    ],
    reservations: [
      {
        id: 'RES_AUD_1',
        reservation_number: 'RG-AUD-1',
        source_reservation_id: '10001',
        customer_name: 'عميل التدقيق',
        customer_phone: '0550000001',
        internal_status: 'بانتظار المتابعة',
        original_status_code: 'confirmed',
        original_status_ar: 'مؤكد',
        status_history: [],
        assigned_employee_ids: ['EMP_AGENT'],
        assigned_employee_names: ['أحمد المتابع'],
        last_update_text: '',
        last_updated_by_id: '',
        last_updated_by_name: '',
        last_updated_at: '',
        row_version: 1,
        created_at: new Date(),
        updated_at: new Date()
      }
    ],
    follow_ups: [] as any[],
    follow_up_history: [] as any[],
    activity_log: [] as any[],
    notifications: [] as any[],
    sheets_mirror_outbox: [] as any[],
    sync_tombstones: [] as any[],
    change_events: [] as any[],
    settings: [{ key: 'sheets_mirror_paused', value: 'true' }],
    idempotency_requests: idempotencyRows
  };

  let seqCounter = 1;

  const client: DbClient = {
    async query<T extends QueryResultRow = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
      const q = String(sql || '').trim();
      if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT)/i.test(q)) {
        return qr([] as T[], 0);
      }
      if (/SELECT pg_advisory_xact_lock/i.test(q)) {
        return qr([{ ok: true }] as unknown as T[], 1);
      }
      if (/FROM sessions s\s+JOIN employees e/i.test(q)) {
        const s = state.sessions.find((x) => x.token_hash === params[0] && !x.is_revoked);
        if (!s) return qr([] as T[], 0);
        const e = state.employees.find((emp) => emp.id === s.employee_id)!;
        return qr([{
          token_hash: s.token_hash,
          employee_id: s.employee_id,
          username: s.username,
          role: s.role,
          expires_at: s.expires_at,
          is_revoked: s.is_revoked,
          last_seen_at: s.last_seen_at,
          emp_id: e.id,
          name: e.name,
          emp_username: e.username,
          phone: e.phone,
          email: e.email,
          job_title: e.job_title,
          emp_role: e.role,
          permissions: e.permissions,
          ui_overrides: '{}',
          emp_status: e.status,
          last_activity: e.last_activity,
          created_at: e.created_at,
          updated_at: e.updated_at
        }] as unknown as T[], 1);
      }
      if (/SELECT COUNT\(\*\)::text AS cnt FROM employees/i.test(q)) {
        return qr([{ cnt: String(state.employees.length) }] as unknown as T[], 1);
      }
      if (/SELECT response FROM idempotency_requests WHERE idempotency_key/i.test(q)) {
        const found = state.idempotency_requests.find((r) => r.idempotency_key === params[0]);
        return found ? qr([{ response: found.response }] as unknown as T[], 1) : qr([] as T[], 0);
      }
      if (/INSERT INTO idempotency_requests/i.test(q)) {
        if (!state.idempotency_requests.some((r) => r.idempotency_key === params[0])) {
          state.idempotency_requests.push({
            idempotency_key: params[0],
            action: params[1],
            response: JSON.parse(params[2]),
            created_at: new Date().toISOString()
          });
        }
        return qr([] as T[], 1);
      }
      if (/SELECT \* FROM reservations WHERE id = \$1/i.test(q)) {
        const found = state.reservations.find((r) => r.id === params[0]);
        return qr((found ? [found] : []) as unknown as T[], found ? 1 : 0);
      }
      if (/INSERT INTO follow_ups/i.test(q)) {
        state.follow_ups.push({
          id: params[0],
          reservation_id: params[1],
          reservation_number: params[2],
          customer_name: params[3],
          employee_id: params[4],
          employee_name: params[5],
          status: params[6],
          action: params[7],
          notes: params[8],
          follow_up_date: params[9],
          follow_up_time: params[10],
          created_at: new Date(params[11]),
          updated_at: new Date(params[11]),
          row_version: 1
        });
        return qr([] as T[], 1);
      }
      if (/SELECT \* FROM follow_ups WHERE id = \$1/i.test(q)) {
        const found = state.follow_ups.find((f) => f.id === params[0]);
        return qr((found ? [found] : []) as unknown as T[], found ? 1 : 0);
      }
      if (/UPDATE follow_ups SET status = \$2/i.test(q)) {
        const row = state.follow_ups.find((f) => f.id === params[0]);
        if (row) {
          row.status = params[1];
          row.action = params[2];
          row.notes = params[3];
          row.updated_at = new Date(params[4]);
          row.row_version = (row.row_version || 1) + 1;
        }
        return qr([] as T[], row ? 1 : 0);
      }
      if (/INSERT INTO follow_up_history/i.test(q)) {
        state.follow_up_history.push({ id: params[0], follow_up_id: params[1] });
        return qr([] as T[], 1);
      }
      if (/DELETE FROM follow_up_history WHERE follow_up_id = \$1/i.test(q)) {
        state.follow_up_history = state.follow_up_history.filter((h) => h.follow_up_id !== params[0]);
        return qr([] as T[], 1);
      }
      if (/DELETE FROM follow_ups WHERE id = \$1/i.test(q)) {
        state.follow_ups = state.follow_ups.filter((f) => f.id !== params[0]);
        return qr([] as T[], 1);
      }
      if (/SELECT COUNT\(\*\)::text AS cnt FROM follow_ups WHERE reservation_id = \$1/i.test(q)) {
        const cnt = state.follow_ups.filter((f) => f.reservation_id === params[0]).length;
        return qr([{ cnt: String(cnt) }] as unknown as T[], 1);
      }
      if (/SELECT \* FROM follow_ups WHERE reservation_id = \$1 ORDER BY created_at DESC LIMIT 1/i.test(q)) {
        const items = state.follow_ups
          .filter((f) => f.reservation_id === params[0])
          .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
        return qr((items[0] ? [items[0]] : []) as unknown as T[], items[0] ? 1 : 0);
      }
      if (/UPDATE reservations\s+SET internal_status = \$2/i.test(q)) {
        const r = state.reservations.find((res) => res.id === params[0]);
        if (r) {
          r.internal_status = params[1];
          r.last_update_text = params[2];
          r.last_updated_by_id = params[3];
          r.last_updated_by_name = params[4];
          r.last_updated_at = params[5];
          r.updated_at = new Date(params[6]);
          if (params[7] !== undefined) r.status_history = JSON.parse(params[7]);
          r.row_version = (r.row_version || 1) + 1;
        }
        return qr([] as T[], r ? 1 : 0);
      }
      if (/INSERT INTO sheets_mirror_outbox/i.test(q)) {
        state.sheets_mirror_outbox.push({
          id: params[0],
          entity_type: params[1],
          entity_id: params[2],
          action: params[3],
          payload: JSON.parse(params[4] || '{}'),
          status: 'pending',
          retry_count: 0,
          idempotency_key: params[5] || '',
          created_at: new Date().toISOString()
        });
        return qr([] as T[], 1);
      }
      if (/INSERT INTO change_events/i.test(q)) {
        const s = seqCounter++;
        const ev = { seq: s, event_id: params[0], created_at: new Date() };
        state.change_events.push(ev);
        return qr([ev] as unknown as T[], 1);
      }
      if (/INSERT INTO sync_tombstones/i.test(q)) {
        state.sync_tombstones.push({ entity_type: params[0], entity_id: params[1] });
        return qr([] as T[], 1);
      }
      if (/INSERT INTO activity_log/i.test(q)) {
        state.activity_log.push({ id: params[0], action_type: params[4] });
        return qr([] as T[], 1);
      }
      if (/SELECT key, value FROM settings/i.test(q) || /SELECT value FROM settings/i.test(q)) {
        return qr(state.settings as unknown as T[], state.settings.length);
      }
      return qr([] as T[], 0);
    }
  };

  const executor: DbExecutor = {
    query: client.query,
    async withTransaction<T>(fn: (c: DbClient) => Promise<T>): Promise<T> {
      return fn(client);
    }
  };
  void ensureSchemaInitialized(executor).catch(() => undefined);
  return { executor, state };
}

function createGasMirrorVm() {
  const utilsGs = fs.readFileSync(path.join(process.cwd(), 'google-apps-script', 'Utils.gs'), 'utf8');
  const dbGs = fs.readFileSync(path.join(process.cwd(), 'google-apps-script', 'Database.gs'), 'utf8');
  const neonSyncGs = fs.readFileSync(path.join(process.cwd(), 'google-apps-script', 'NeonSync.gs'), 'utf8');

  const sheetsStore: Record<string, { headers: string[]; rows: any[][] }> = {
    Reservations: {
      headers: [
        'id', 'reservationNumber', 'customerName', 'internalStatus',
        'lastUpdateText', 'lastUpdatedById', 'lastUpdatedByName', 'lastUpdatedAt', 'updatedAt'
      ],
      rows: [
        ['RES_1', 'RG-1001', 'خالد العتيبي', 'قيد المتابعة', 'متابعة قديمة', 'EMP_1', 'سارة', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z']
      ]
    },
    FollowUps: {
      headers: [
        'id', 'reservationId', 'reservationNumber', 'customerName', 'employeeId',
        'employeeName', 'status', 'action', 'notes', 'followUpDate', 'followUpTime', 'createdAt', 'updatedAt'
      ],
      rows: [
        ['FU_1', 'RES_1', 'RG-1001', 'خالد العتيبي', 'EMP_1', 'سارة', 'تم الحجز', 'اتصال أولي', 'ملاحظة 1', '2026-12-01', '10:00:00', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z'],
        ['FU_2', 'RES_1', 'RG-1001', 'خالد العتيبي', 'EMP_1', 'سارة', 'تم التمديد', 'متابعة ثانية', 'ملاحظة 2', '2026-12-02', '11:00:00', '2026-12-02T11:00:00Z', '2026-12-02T11:00:00Z']
      ]
    },
    FollowUpHistory: {
      headers: ['id', 'followUpId', 'reservationId', 'changedAt'],
      rows: [
        ['FUH_1', 'FU_2', 'RES_1', '2026-12-02T11:05:00Z']
      ]
    },
    Problems: { headers: ['id', 'reservationId'], rows: [] },
    Employees: { headers: ['id', 'name'], rows: [] },
    Users: { headers: ['id', 'name'], rows: [] },
    Settings: { headers: ['key', 'value', 'updatedBy', 'updatedAt'], rows: [] }
  };

  let deleteRowCalled = 0;
  const propsStore: Record<string, string> = { SYNC_API_SECRET: 'vm-secret-token-12345' };
  const cacheStore: Record<string, string> = {};

  function makeSheet(name: string) {
    if (!sheetsStore[name]) sheetsStore[name] = { headers: ['id'], rows: [] };
    return {
      getName: () => name,
      getFrozenRows: () => 1,
      getLastRow: () => 1 + sheetsStore[name].rows.length,
      getLastColumn: () => sheetsStore[name].headers.length,
      getMaxRows: () => Math.max(50, sheetsStore[name].rows.length + 10),
      getMaxColumns: () => Math.max(20, sheetsStore[name].headers.length),
      insertRowsAfter: () => {},
      insertColumnsAfter: () => {},
      deleteRow: () => { deleteRowCalled += 1; throw new Error('deleteRow must NEVER be called'); },
      getRange: (r: number, c: number, nr?: number, nc?: number) => {
        const numRows = nr || 1;
        const numCols = nc || 1;
        const data = sheetsStore[name];
        const rangeObj: any = {
          setNumberFormat: () => rangeObj,
          setFontWeight: () => rangeObj,
          setBackground: () => rangeObj,
          setFontColor: () => rangeObj,
          clearNote: () => rangeObj,
          clearContent: () => {
            for (let ri = r; ri < r + numRows; ri++) {
              if (ri >= 2) {
                const idx = ri - 2;
                if (data.rows[idx]) data.rows[idx] = Array(data.headers.length).fill('');
              }
            }
            while (data.rows.length > 0 && data.rows[data.rows.length - 1].every((cell) => cell === '')) {
              data.rows.pop();
            }
            return rangeObj;
          },
          getValues: () => {
            const out: any[][] = [];
            for (let ri = r; ri < r + numRows; ri++) {
              if (ri === 1) {
                out.push(data.headers.slice(c - 1, c - 1 + numCols));
              } else {
                const row = data.rows[ri - 2] || Array(data.headers.length).fill('');
                out.push(row.slice(c - 1, c - 1 + numCols));
              }
            }
            return out;
          },
          setValues: (vals: any[][]) => {
            for (let vi = 0; vi < vals.length; vi++) {
              const targetRow = r + vi;
              if (targetRow === 1) continue;
              const idx = targetRow - 2;
              while (data.rows.length <= idx) data.rows.push(Array(data.headers.length).fill(''));
              for (let ci = 0; ci < vals[vi].length; ci++) {
                data.rows[idx][c - 1 + ci] = vals[vi][ci];
              }
            }
            return rangeObj;
          }
        };
        return rangeObj;
      }
    };
  }

  const fakeSs = {
    getId: () => 'mock-ss-id',
    getSpreadsheetTimeZone: () => 'Asia/Riyadh',
    getSheetByName: (name: string) => makeSheet(name),
    insertSheet: (name: string) => makeSheet(name)
  };

  const ctx: any = {
    console,
    Logger: { log: () => undefined },
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    encodeURIComponent,
    _rgRecordsCache: {},
    _rgDirtyCacheSheets: {},
    RG_HOT_PERSIST_CACHE_SHEETS: {},
    SpreadsheetApp: { getActiveSpreadsheet: () => fakeSs, openById: () => fakeSs },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k: string) => propsStore[k] ?? null,
        setProperty: (k: string, v: string) => { propsStore[k] = String(v); },
        setProperties: (obj: Record<string, string>) => { Object.assign(propsStore, obj); },
        deleteProperty: (k: string) => { delete propsStore[k]; }
      })
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k: string) => cacheStore[k] ?? null,
        put: (k: string, v: string) => { cacheStore[k] = String(v); },
        putAll: (obj: Record<string, string>) => { Object.assign(cacheStore, obj); },
        remove: (k: string) => { delete cacheStore[k]; }
      })
    },
    LockService: {
      getScriptLock: () => ({
        waitLock: () => true,
        releaseLock: () => {}
      })
    },
    Utilities: {
      formatDate: (d: Date, _tz: string, fmt: string) => {
        const iso = d.toISOString();
        if (fmt === 'yyyy-MM-dd') return iso.slice(0, 10);
        if (fmt === 'HH:mm:ss') return iso.slice(11, 19);
        return iso;
      },
      sleep: () => {}
    },
    RG_SHEETS: {
      RESERVATIONS: 'Reservations',
      FOLLOWUPS: 'FollowUps',
      FOLLOWUP_HISTORY: 'FollowUpHistory',
      PROBLEMS: 'Problems',
      ISSUES: 'Issues',
      EMPLOYEES: 'Employees',
      USERS: 'Users',
      SETTINGS: 'Settings'
    },
    RG_DATE_ONLY_FIELDS: { followUpDate: true },
    RG_TIME_ONLY_FIELDS: { followUpTime: true },
    withScriptLock: (fn: () => any) => fn(),
    nowIso: () => '2026-12-13T12:00:00.000Z',
    formatDateOnly: (v: any) => String(v || '').slice(0, 10),
    getSheet: (n: string) => fakeSs.getSheetByName(n),
    bumpCacheVersion_: () => {},
    flushDirtyScriptCaches_: () => undefined
  };

  vm.createContext(ctx);
  vm.runInContext(utilsGs, ctx);
  vm.runInContext(dbGs, ctx);
  vm.runInContext(neonSyncGs, ctx);
  return { ctx, sheetsStore, getDeleteRowCalled: () => deleteRowCalled };
}

test('Follow-ups full CRUD (add, update, delete) keeps DB, row_version, and mirror outbox consistent', async () => {
  const { executor, state } = createRichFollowUpAndIdempExecutor();

  const addRes = await dispatchCrmRequest(executor, {
    action: 'addFollowUp',
    token: 'tok_agent',
    payload: {
      reservationId: 'RES_AUD_1',
      status: 'تم الحجز',
      action: 'اتصال أول',
      notes: 'العميل يطلب مهلة',
      clientRequestId: 'REQ_ADD_1'
    }
  });
  assert.equal(addRes.success, true, addRes.message);
  const fuId = addRes.data.followUp.id;
  assert.equal(state.reservations[0].row_version, 2);
  assert.ok(state.sheets_mirror_outbox.some((o) => o.action === 'appendFollowUp' && o.entity_id === fuId));

  const updRes = await dispatchCrmRequest(executor, {
    action: 'updateFollowUp',
    token: 'tok_agent',
    payload: {
      followUpId: fuId,
      status: 'تم التسليم',
      action: 'تم التأكيد',
      notes: 'تم الدفع',
      clientRequestId: 'REQ_UPD_1'
    }
  });
  assert.equal(updRes.success, true, updRes.message);
  assert.equal(updRes.data.followUp.rowVersion, 2);
  assert.equal(state.reservations[0].row_version, 3);
  assert.equal(state.reservations[0].internal_status, 'تم التسليم');
  assert.ok(state.sheets_mirror_outbox.some((o) => o.action === 'updateFollowUp' && o.entity_id === fuId));
  assert.ok(state.sheets_mirror_outbox.some((o) => o.action === 'upsertReservation' && o.entity_id === 'RES_AUD_1'));

  const delRes = await dispatchCrmRequest(executor, {
    action: 'deleteFollowUp',
    token: 'tok_sup',
    payload: { followUpId: fuId, clientRequestId: 'REQ_DEL_1' }
  });
  assert.equal(delRes.success, true, delRes.message);
  assert.equal(delRes.data.deleted, true);
  assert.equal(state.follow_ups.length, 0);
  assert.equal(state.follow_up_history.length, 0);
  assert.equal(state.reservations[0].internal_status, 'بانتظار المتابعة');
  assert.equal(state.reservations[0].row_version, 4);
  assert.ok(state.sheets_mirror_outbox.some((o) => o.action === 'deleteFollowUp' && o.entity_id === fuId));
});

test('GAS NeonSync handles updateFollowUp and idempotent deleteFollowUp safely without deleteRow', () => {
  const { ctx, sheetsStore, getDeleteRowCalled } = createGasMirrorVm();

  // 1. updateFollowUp updates FU_2 cleanly
  const updOut = ctx.handleNeonMirrorSync_({
    syncSecret: 'vm-secret-token-12345',
    items: [
      {
        id: 'MIR_U1',
        entityType: 'FollowUp',
        entityId: 'FU_2',
        action: 'updateFollowUp',
        idempotencyKey: 'idemp:upd:fu2',
        payload: {
          id: 'FU_2',
          reservationId: 'RES_1',
          reservationNumber: 'RG-1001',
          status: 'تم التسليم',
          action: 'متابعة محدثة',
          notes: 'تم التحديث من Neon'
        }
      }
    ]
  });
  assert.equal(updOut.applied, 1);
  assert.equal(updOut.failedItems.length, 0);
  const fu2Row = sheetsStore.FollowUps.rows.find((r) => r[0] === 'FU_2');
  assert.ok(fu2Row);
  assert.equal(fu2Row[6], 'تم التسليم');
  assert.equal(fu2Row[8], 'تم التحديث من Neon');

  // 2. deleteFollowUp removes FU_2 + FUH_1 and recalculates RES_1 back to FU_1
  const delOut = ctx.handleNeonMirrorSync_({
    syncSecret: 'vm-secret-token-12345',
    items: [
      {
        id: 'MIR_D1',
        entityType: 'FollowUp',
        entityId: 'FU_2',
        action: 'deleteFollowUp',
        idempotencyKey: 'idemp:del:fu2',
        payload: { id: 'FU_2', reservationId: 'RES_1' }
      }
    ]
  });
  assert.equal(delOut.applied, 1);
  assert.equal(delOut.failedItems.length, 0);
  assert.equal(getDeleteRowCalled(), 0);
  assert.equal(sheetsStore.FollowUps.rows.length, 1);
  assert.equal(sheetsStore.FollowUpHistory.rows.length, 0);
  assert.equal(sheetsStore.Reservations.rows[0][3], 'تم الحجز');

  // 3. Deleting an already-deleted/missing record with a brand new outbox key is idempotent & succeeds
  const delMissing = ctx.handleNeonMirrorSync_({
    syncSecret: 'vm-secret-token-12345',
    items: [
      {
        id: 'MIR_D2',
        entityType: 'FollowUp',
        entityId: 'FU_MISSING_99',
        action: 'deleteFollowUp',
        idempotencyKey: 'idemp:del:missing99',
        payload: { id: 'FU_MISSING_99', reservationId: 'RES_1' }
      }
    ]
  });
  assert.equal(delMissing.applied, 1);
  assert.equal(delMissing.failedItems.length, 0);
});

test('Durable DB idempotency persists across simulated serverless restarts and isolates per user', async () => {
  const sharedIdempTable: any[] = [];
  const { executor: exec1 } = createRichFollowUpAndIdempExecutor(sharedIdempTable);
  const { executor: exec2 } = createRichFollowUpAndIdempExecutor(sharedIdempTable);

  let runs = 0;
  const first = await runWithIdempotency(exec1, 'EMP_1', 'addFollowUp', 'REQ_PERSIST_1', async () => {
    runs += 1;
    return { followUp: { id: 'FU_PERSIST_1', action: 'saved' } };
  });
  assert.equal(runs, 1);
  assert.equal(first.followUp.id, 'FU_PERSIST_1');
  assert.equal(sharedIdempTable.length, 1);

  // Fresh executor simulates cold restart (new WeakMap entry) reading from PostgreSQL idempotency_requests
  const replay = await runWithIdempotency(exec2, 'EMP_1', 'addFollowUp', 'REQ_PERSIST_1', async () => {
    runs += 1;
    return { followUp: { id: 'FU_SHOULD_NOT_RUN', action: 'duplicate' } };
  });
  assert.equal(runs, 1);
  assert.equal(replay.followUp.id, 'FU_PERSIST_1');

  // Different user with same clientRequestId must execute independently
  const otherUser = await runWithIdempotency(exec2, 'EMP_2', 'addFollowUp', 'REQ_PERSIST_1', async () => {
    runs += 1;
    return { followUp: { id: 'FU_EMP2', action: 'separate' } };
  });
  assert.equal(runs, 2);
  assert.equal(otherUser.followUp.id, 'FU_EMP2');
});

test('Outbox handles timeout-after-GAS-success receipt recovery, transient 503 backoff, and stale lock error_category preservation', async () => {
  const prevGas = process.env.GAS_WEBAPP_URL;
  const prevSecret = process.env.SYNC_API_SECRET;
  process.env.GAS_WEBAPP_URL = 'https://script.google.com/macros/s/AKfycbAuditReceiptTest/exec';
  process.env.SYNC_API_SECRET = 'audit-secret-32-chars-xxxxxxxxxxxx';

  try {
    // 1. Timeout after remote GAS success -> receipt lookup recovers row as completed
    const timeoutRow: any = {
      id: 'OBX_REC_1',
      entity_type: 'FollowUp',
      entity_id: 'FU_REC_1',
      action: 'updateFollowUp',
      payload: { id: 'FU_REC_1', status: 'نشط الآن', action: 'تأكيد' },
      idempotency_key: 'idemp:rec:1',
      status: 'pending',
      retry_count: 0,
      max_retries: 8,
      created_at: new Date().toISOString()
    };
    const recExec: DbExecutor = {
      async query<T extends QueryResultRow = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
        if (sql.includes('FROM sheets_mirror_outbox') && sql.includes('FOR UPDATE SKIP LOCKED')) {
          const rows = timeoutRow.status === 'pending' ? [timeoutRow] : [];
          return qr(rows as unknown as T[], rows.length);
        }
        if (sql.includes("UPDATE sheets_mirror_outbox") && sql.includes("status = 'completed'")) {
          timeoutRow.status = 'completed';
          return qr([] as T[], 1);
        }
        return qr([] as T[], 0);
      },
      async withTransaction<T>(fn: (c: DbClient) => Promise<T>) {
        return fn(recExec);
      }
    };
    const recFetch = (async (_url: string, init: any) => {
      const parsed = JSON.parse(String(init?.body || '{}'));
      if (parsed.action === 'verifyOutboxReceipt') {
        return new Response(
          JSON.stringify({ success: true, data: { appliedKeys: ['idemp:rec:1'], found: ['idemp:rec:1'] } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'AbortError';
      throw err;
    }) as typeof fetch;

    const recFlush = await flushSheetsMirrorOutbox(recExec, recFetch, {
      verifyAuthBeforeSend: false,
      verifyReceiptOnAbort: true,
      bypassPause: true
    });
    assert.equal(recFlush.sent, 1);
    assert.equal(recFlush.failed, 0);
    assert.equal(timeoutRow.status, 'completed');

    // 2. Transient HTTP 503 -> moves to retry with upstream_5xx category
    const transientRow: any = {
      id: 'OBX_503_1',
      entity_type: 'Reservation',
      entity_id: 'RES_503_1',
      action: 'upsertReservation',
      payload: { id: 'RES_503_1', reservationNumber: 'RG-503' },
      idempotency_key: 'idemp:503:1',
      status: 'pending',
      retry_count: 0,
      max_retries: 8,
      created_at: new Date().toISOString()
    };
    let capturedStaleRecoverySql = '';
    const err503Exec: DbExecutor = {
      async query<T extends QueryResultRow = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
        if (sql.includes("WHERE status = 'processing'") && sql.includes("locked_at < NOW() - INTERVAL '5 minutes'")) {
          if (!capturedStaleRecoverySql) capturedStaleRecoverySql = sql;
        }
        if (sql.includes('FROM sheets_mirror_outbox') && sql.includes('FOR UPDATE SKIP LOCKED')) {
          const rows = transientRow.status === 'pending' ? [transientRow] : [];
          return qr(rows as unknown as T[], rows.length);
        }
        if (sql.includes('UPDATE sheets_mirror_outbox') && sql.includes('SET status = $2')) {
          transientRow.status = params[1];
          transientRow.retry_count = params[2];
          transientRow.last_error = params[3];
          transientRow.error_category = params[5];
          return qr([] as T[], 1);
        }
        return qr([] as T[], 0);
      },
      async withTransaction<T>(fn: (c: DbClient) => Promise<T>) {
        return fn(err503Exec);
      }
    };
    const fetch503 = (async () =>
      new Response('Service Unavailable', { status: 503 })
    ) as typeof fetch;

    const flush503 = await flushSheetsMirrorOutbox(err503Exec, fetch503, {
      verifyAuthBeforeSend: false,
      bypassPause: true
    });
    assert.equal(flush503.failed, 1);
    assert.equal(transientRow.status, 'retry');
    assert.equal(transientRow.error_category, 'upstream_5xx');

    // 3. Stale processing lock recovery SQL must preserve prior error_category when last_error exists
    assert.ok(capturedStaleRecoverySql.includes("WHEN COALESCE(NULLIF(TRIM(error_category), ''), '') <> '' THEN error_category"));
    assert.ok(!/error_category\s*=\s*'timeout'\s*,/i.test(capturedStaleRecoverySql));
  } finally {
    if (prevGas === undefined) delete process.env.GAS_WEBAPP_URL;
    else process.env.GAS_WEBAPP_URL = prevGas;
    if (prevSecret === undefined) delete process.env.SYNC_API_SECRET;
    else process.env.SYNC_API_SECRET = prevSecret;
  }
});

test('enqueueSheetsMirror & enqueueSheetsMirrorBatch coalesce redundant pending snapshots', async () => {
  const executedSqls: Array<{ sql: string; params: any[] }> = [];
  const exec: DbClient = {
    async query<T extends QueryResultRow = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
      executedSqls.push({ sql, params });
      return qr([] as T[], 0);
    }
  };

  await enqueueSheetsMirror(exec, 'Reservation', 'RES_COAL_1', 'upsertReservation', {
    id: 'RES_COAL_1',
    reservationNumber: 'RG-COAL-1',
    updatedAt: '2026-12-13T10:00:00Z'
  });
  assert.ok(
    executedSqls.some(
      (q) =>
        q.sql.includes('DELETE FROM sheets_mirror_outbox') &&
        q.sql.includes("WHERE status = 'pending'") &&
        q.sql.includes('locked_at IS NULL')
    )
  );

  // Batch enqueue for same entity should coalesce in-memory before hitting SQL too
  const batchRes = await enqueueSheetsMirrorBatch(exec, [
    { entityType: 'Reservation', entityId: 'RES_B1', action: 'upsertReservation', payload: { id: 'RES_B1', updatedAt: 't1' } },
    { entityType: 'Reservation', entityId: 'RES_B1', action: 'upsertReservation', payload: { id: 'RES_B1', updatedAt: 't2' } }
  ]);
  assert.equal(batchRes.enqueuedCount, 1);
});

test('SSE RBAC filter blocks unprivileged access to admin/other-user events while preserving parity', () => {
  const agentSession: any = {
    tokenHash: 'h1',
    employeeId: 'EMP_A',
    username: 'agent_a',
    role: 'agent',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    user: { id: 'EMP_A', role: 'agent', permissions: ['add_followup'] }
  };
  const devSession: any = {
    tokenHash: 'h2',
    employeeId: 'EMP_DEV',
    username: 'dev',
    role: 'developer',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    user: { id: 'EMP_DEV', role: 'developer', permissions: [] }
  };

  assert.equal(isSseEventAllowedForSession({ entityType: 'ActivityLog', entityIds: ['ACT_1'] }, agentSession), false);
  assert.equal(isSseEventAllowedForSession({ entityType: 'ActivityLog', entityIds: ['ACT_1'] }, devSession), true);
  assert.equal(isSseEventAllowedForSession({ entityType: 'Employee', entityIds: ['EMP_OTHER'] }, agentSession), false);
  assert.equal(isSseEventAllowedForSession({ entityType: 'Employee', entityIds: ['EMP_A'] }, agentSession), true);
  assert.equal(
    isSseEventAllowedForSession({ entityType: 'Notification', payload: { recipientEmployeeId: 'EMP_B' } }, agentSession),
    false
  );
  assert.equal(
    isSseEventAllowedForSession({ entityType: 'Notification', payload: { recipientEmployeeId: 'EMP_A' } }, agentSession),
    true
  );
  assert.equal(
    isSseEventAllowedForSession({ entityType: 'Reservation', entityIds: ['RES_1'] }, agentSession),
    true
  );

  // Confirm api/events.ts and server.ts both wire isSseEventAllowedForSession
  const apiEventsSrc = fs.readFileSync(path.join(process.cwd(), 'api', 'events.ts'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(process.cwd(), 'server.ts'), 'utf8');
  assert.ok(apiEventsSrc.includes('isSseEventAllowedForSession'));
  assert.ok(serverSrc.includes('isSseEventAllowedForSession'));
});

test('Asset mirrors (app.js, employees.js) and safe .env.example template stay valid', () => {
  const root = process.cwd();
  assert.equal(
    fs.readFileSync(path.join(root, 'assets/js/app.js'), 'utf8'),
    fs.readFileSync(path.join(root, 'src/assets/js/app.js'), 'utf8')
  );
  assert.equal(
    fs.readFileSync(path.join(root, 'assets/js/employees.js'), 'utf8'),
    fs.readFileSync(path.join(root, 'src/assets/js/employees.js'), 'utf8')
  );

  const envEx = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  assert.ok(envEx.includes('DATABASE_URL='));
  assert.ok(envEx.includes('RG_TOKEN='));
  assert.ok(envEx.includes('SYNC_API_SECRET='));
  assert.ok(!/DATABASE_URL=.+postgresql/i.test(envEx));
});
