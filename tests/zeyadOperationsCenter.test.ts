import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

import { MAX_WORKSPACE_USERS, createEmployee } from '../backend/queries.js';
import { runAutoSyncCycle } from '../backend/autoSyncWorker.js';
import {
  getAiStatus,
  detectPendingActionProposal,
  runAiChat,
  confirmAiAction
} from '../backend/aiAssistant.js';
import {
  getLiveMonitoringData,
  getSavedFilters,
  saveFilterPreset,
  deleteFilterPreset,
  createDedupedNotification,
  markAllNotificationsRead
} from '../backend/workspaceOps.js';

const ROOT = process.cwd();
const require = createRequire(import.meta.url);

function makeFakeSession(role = 'developer', id = 'EMP_OWNER') {
  return {
    tokenHash: 'hash_test',
    employeeId: id,
    username: 'zeyad',
    role,
    expiresAt: new Date(Date.now() + 86400_000).toISOString(),
    user: {
      id,
      name: 'Zeyad Owner',
      username: 'zeyad',
      role,
      permissions: ['*'],
      status: 'active'
    }
  } as any;
}

test('ZEYAD OPS: MAX_WORKSPACE_USERS is strictly 5 and createEmployee blocks 6th active account', async () => {
  assert.equal(MAX_WORKSPACE_USERS, 5);

  const activeRows = [
    { id: 'U1', username: 'u1', email: 'u1@example.com', phone: '0500000001', deleted_at: null },
    { id: 'U2', username: 'u2', email: 'u2@example.com', phone: '0500000002', deleted_at: null },
    { id: 'U3', username: 'u3', email: 'u3@example.com', phone: '0500000003', deleted_at: null },
    { id: 'U4', username: 'u4', email: 'u4@example.com', phone: '0500000004', deleted_at: null },
    { id: 'U5', username: 'u5', email: 'u5@example.com', phone: '0500000005', deleted_at: null }
  ];

  const fakeExecutor: any = {
    async query(sql: string) {
      if (sql.includes('SELECT * FROM employees')) {
        return { rows: activeRows };
      }
      return { rows: [] };
    },
    async withTransaction(fn: any) {
      return fn(this);
    }
  };

  await assert.rejects(
    () => createEmployee(fakeExecutor, makeFakeSession(), {
      name: 'Sixth User',
      username: 'sixthuser',
      password: 'Password@123',
      role: 'agent'
    }),
    /USER_LIMIT_EXCEEDED/
  );
});

test('ZEYAD OPS: autoSyncWorker requires direct rgToken and never falls back to GAS', async () => {
  const queriesSeen: string[] = [];
  const fakeExecutor: any = {
    async query(sql: string) {
      queriesSeen.push(sql);
      if (sql.includes('FROM settings')) {
        return {
          rows: [
            { key: 'auto_sync_enabled', value: 'true' },
            { key: 'auto_sync_interval_seconds', value: '300' },
            { key: 'gas_webapp_url', value: 'https://script.google.com/macros/s/FAKE/exec' },
            { key: 'rg_token', value: '' }
          ]
        };
      }
      if (sql.includes('FROM sync_worker_state')) {
        return {
          rows: [{
            id: 'primary',
            status: 'idle',
            is_syncing: false,
            last_sync_finished_at: null,
            next_run_at: new Date(Date.now() - 60_000).toISOString(),
            last_error: ''
          }]
        };
      }
      return { rows: [] };
    }
  };

  const prevEnvToken = process.env.RG_TOKEN;
  const prevEnvApiToken = process.env.RENTAL_GATE_TOKEN;
  delete process.env.RG_TOKEN;
  delete process.env.RENTAL_GATE_TOKEN;
  try {
    const result = await runAutoSyncCycle(fakeExecutor, { forceDue: true });
    assert.equal(result.executed, false);
    assert.equal(result.reason, 'no_token');
    assert.ok(String(result.error || '').includes('NO_RG_TOKEN'));
  } finally {
    if (prevEnvToken !== undefined) process.env.RG_TOKEN = prevEnvToken;
    if (prevEnvApiToken !== undefined) process.env.RENTAL_GATE_TOKEN = prevEnvApiToken;
  }
});

test('ZEYAD OPS: AI Assistant status, action proposal detection, honest unconfigured error, and confirmation execution', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevAiKey = process.env.AI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.AI_API_KEY;
  try {
    const status = getAiStatus();
    assert.equal(status.configured, false);
    assert.equal(status.model, 'nvidia/nemotron-3-ultra-550b-a55b');

    const fakeExec: any = {
      async query(sql: string) {
        if (sql.includes('SELECT id, reservation_number, customer_name FROM reservations')) {
          return {
            rows: [{
              id: 'RES_100',
              reservation_number: 'RG-9988',
              customer_name: 'أحمد علي'
            }]
          };
        }
        return { rows: [] };
      }
    };

    await assert.rejects(
      () => runAiChat(fakeExec, makeFakeSession(), { message: 'ما الحجوزات التي تنتهي اليوم؟' }),
      /AI_NOT_CONFIGURED/
    );

    const propFu = detectPendingActionProposal('أنشئ متابعة للحجز رقم RG-9988 للتواصل معه غداً');
    assert.ok(propFu);
    assert.equal(propFu.type, 'create_follow_up');
    assert.equal(propFu.payload.reservationNumber, 'RG-9988');

    const propKb = detectPendingActionProposal('احفظ لي ملاحظة أن فرع الرياض يغلق الساعة 10 مساءً');
    assert.ok(propKb);
    assert.equal(propKb.type, 'create_kb_note');

    const confirmed = await confirmAiAction(fakeExec, makeFakeSession(), {
      type: 'create_follow_up',
      payload: { reservationNumber: 'RG-9988', notes: 'متابعة تجريبية' }
    });
    assert.equal(confirmed.executed, true);
    assert.equal(confirmed.reservationNumber, 'RG-9988');
  } finally {
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    if (prevAiKey !== undefined) process.env.AI_API_KEY = prevAiKey;
  }
});

test('ZEYAD OPS: Live monitoring categorization, saved filters CRUD, and notification deduplication', async () => {
  const nowMs = Date.now();
  const todayYmd = new Date(nowMs + 3 * 3600000).toISOString().slice(0, 10);
  const yesterdayYmd = new Date(nowMs + 3 * 3600000 - 86400_000).toISOString().slice(0, 10);

  const savedStore: any[] = [];
  const notifStore: any[] = [];

  const fakeExec: any = {
    async query(sql: string, params: any[] = []) {
      if (sql.includes('FROM reservations r')) {
        return {
          rows: [
            {
              id: 'R1',
              reservation_number: '1001',
              customer_name: 'عميل متأخر',
              company_name: 'Rental Co',
              start_date: yesterdayYmd,
              end_date: yesterdayYmd,
              end_time: '09:00',
              internal_status: 'تم التسليم',
              original_status_ar: 'نشط',
              original_status_code: 'ACTIVE',
              is_accepted_and_paid: false,
              updated_at: new Date(nowMs - 72 * 3600000).toISOString()
            },
            {
              id: 'R2',
              reservation_number: '1002',
              customer_name: 'عميل اليوم',
              company_name: 'Rental Co',
              start_date: todayYmd,
              end_date: todayYmd,
              end_time: '23:59',
              internal_status: 'تم التسليم',
              original_status_ar: 'نشط',
              original_status_code: 'ACTIVE',
              is_accepted_and_paid: true,
              updated_at: new Date(nowMs).toISOString()
            }
          ]
        };
      }
      if (sql.includes('FROM follow_ups')) return { rows: [] };
      if (sql.includes('FROM problems')) return { rows: [{ id: 'P1', problem_number: 'PRB-1', reservation_number: '1001', customer_name: 'عميل متأخر', priority: 'عاجل', status: 'مفتوحة', description: 'تأخر الإرجاع' }] };
      if (sql.includes('FROM sync_worker_state')) return { rows: [{ status: 'idle', last_sync_finished_at: new Date(nowMs).toISOString() }] };
      if (sql.includes('FROM sync_logs')) return { rows: [] };
      if (sql.includes('INSERT INTO saved_filters')) {
        savedStore.push({
          id: params[0],
          user_id: params[1],
          scope: params[2],
          name: params[3],
          filters_json: JSON.parse(params[4]),
          is_favorite: params[5],
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        });
        return { rows: [] };
      }
      if (sql.includes('FROM saved_filters')) {
        if (sql.includes('DELETE FROM saved_filters')) {
          const idx = savedStore.findIndex((x) => x.id === params[0] && x.user_id === params[1]);
          if (idx >= 0) savedStore.splice(idx, 1);
          return { rows: [] };
        }
        return { rows: savedStore.filter((x) => x.user_id === params[0] && x.scope === params[1]) };
      }
      if (sql.includes('SELECT id FROM notifications WHERE event_key')) {
        return { rows: notifStore.filter((n) => n.event_key === params[0] && n.recipient_employee_id === params[1]) };
      }
      if (sql.includes('INSERT INTO notifications')) {
        notifStore.push({ id: params[0], recipient_employee_id: params[1], event_key: params[8], is_read: false });
        return { rows: [] };
      }
      if (sql.includes('UPDATE notifications') && sql.includes('is_read = TRUE')) {
        notifStore.forEach((n) => { if (n.recipient_employee_id === params[0]) n.is_read = true; });
        return { rows: [] };
      }
      return { rows: [] };
    }
  };

  const mon = await getLiveMonitoringData(fakeExec, makeFakeSession());
  assert.ok(mon.counts.expiringToday >= 1);
  assert.ok(mon.counts.staleBookings >= 1);
  assert.equal(mon.counts.openProblems, 1);
  assert.equal(mon.lists.openProblems.length, 1);

  const saved = await saveFilterPreset(fakeExec, makeFakeSession(), {
    name: 'حجوزات اليوم المتأخرة',
    scope: 'reservations',
    filters: { overdueUnpaidOnly: true }
  });
  assert.ok(saved.id);
  const fetched = await getSavedFilters(fakeExec, makeFakeSession(), { scope: 'reservations' });
  assert.equal(fetched.items.length, 1);
  assert.equal(fetched.items[0].name, 'حجوزات اليوم المتأخرة');
  await deleteFilterPreset(fakeExec, makeFakeSession(), { id: saved.id });
  const afterDel = await getSavedFilters(fakeExec, makeFakeSession(), { scope: 'reservations' });
  assert.equal(afterDel.items.length, 0);

  const n1 = await createDedupedNotification(fakeExec, {
    recipientEmployeeId: 'EMP_OWNER',
    type: 'overdue',
    title: 'تنبيه حجز متأخر',
    message: 'الحجز 1001 متأخر',
    eventKey: 'OVERDUE:1001:2026-12-27'
  });
  const n2 = await createDedupedNotification(fakeExec, {
    recipientEmployeeId: 'EMP_OWNER',
    type: 'overdue',
    title: 'تنبيه حجز متأخر',
    message: 'الحجز 1001 متأخر',
    eventKey: 'OVERDUE:1001:2026-12-27'
  });
  assert.equal(n1.created, true);
  assert.equal(n2.created, false);
  assert.equal(notifStore.length, 1);

  await markAllNotificationsRead(fakeExec, makeFakeSession());
  assert.equal(notifStore[0].is_read, true);
});

test('ZEYAD OPS: Branding, Dark Theme default, zero GAS preconnects, and mirror parity', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('ZEYAD Personal Operations Center'));
  assert.ok(!indexHtml.includes('script.google.com'), 'index.html must not preconnect to GAS');
  assert.ok(!indexHtml.includes('script.googleusercontent.com'), 'index.html must not preconnect to GAS content host');
  assert.ok(indexHtml.includes('monitoring.js'));
  assert.ok(indexHtml.includes('aiAssistant.js'));

  const appJs = fs.readFileSync(path.join(ROOT, 'assets/js/app.js'), 'utf8');
  assert.equal(appJs, fs.readFileSync(path.join(ROOT, 'src/assets/js/app.js'), 'utf8'), 'app.js mirror mismatch');
  assert.ok(appJs.includes("id: 'monitoring'"));
  assert.ok(appJs.includes("id: 'ai-assistant'"));
  assert.ok(appJs.includes("nav_employees: 'المستخدمون'"));
  assert.ok(!appJs.includes("id: 'problems', key: 'nav_problems'"), 'standalone problems nav item must be merged into my-followups');

  const empJs = fs.readFileSync(path.join(ROOT, 'assets/js/employees.js'), 'utf8');
  assert.equal(empJs, fs.readFileSync(path.join(ROOT, 'src/assets/js/employees.js'), 'utf8'), 'employees.js mirror mismatch');
  assert.ok(empJs.includes('maxUsersLimit = 5'));

  const coreJs = fs.readFileSync(path.join(ROOT, 'assets/js/core.js'), 'utf8');
  assert.equal(coreJs, fs.readFileSync(path.join(ROOT, 'backend/coreBridge.cjs'), 'utf8'), 'coreBridge.cjs mirror mismatch');

  const schemaSql = fs.readFileSync(path.join(ROOT, 'database/schema.sql'), 'utf8');
  assert.ok(schemaSql.includes('CREATE TABLE IF NOT EXISTS saved_filters'));
  assert.ok(schemaSql.includes('CREATE TABLE IF NOT EXISTS ai_conversations'));
  assert.ok(schemaSql.includes('CREATE TABLE IF NOT EXISTS ai_messages'));

  const schemaTsMod = require('../backend/schemaSql.ts');
  assert.equal(schemaTsMod.SCHEMA_SQL || schemaTsMod.default, schemaSql, 'schemaSql.ts mirror mismatch');
});

test('ZEYAD OPS: Live Monitoring mini pop-out window API, clamping, and safe iframe behavior', () => {
  const vm = require('node:vm');
  const monSrc = fs.readFileSync(path.join(ROOT, 'assets/js/monitoring.js'), 'utf8');
  assert.ok(monSrc.includes('zeyad-mon-popout-btn'), 'full screen header must have pop-out button');
  assert.ok(monSrc.includes('zeyad-mon-pip-drag'), 'pop-out must support dragging');
  assert.ok(monSrc.includes('zeyad-pip-minimize'), 'pop-out must support minimizing to bar');
  assert.ok(monSrc.includes('zeyad-pip-ai'), 'pop-out must link to AI drawer');
  assert.ok(!monSrc.includes('window.open('), 'pop-out must never call window.open inside iframe');

  const sandbox: any = {
    window: { innerWidth: 1000, innerHeight: 700 },
    console,
    setInterval,
    clearInterval,
    Intl,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Boolean,
    JSON,
    Promise
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(monSrc, sandbox);
  const mon = sandbox.window.RGMonitoring;
  assert.ok(mon);
  assert.equal(typeof mon.openMiniPopout, 'function');
  assert.equal(typeof mon.closeMiniPopout, 'function');
  assert.equal(typeof mon.toggleMiniPopout, 'function');
  assert.equal(typeof mon.mountMiniLauncher, 'function');

  const fakeEl = { offsetWidth: 360, offsetHeight: 420 };
  const clampedHigh = mon.clampPipPosition(2500, 1500, fakeEl);
  assert.equal(clampedHigh.left, 1000 - 360 - 8);
  assert.equal(clampedHigh.top, 700 - 64 - 8);

  const clampedLow = mon.clampPipPosition(-120, -40, fakeEl);
  assert.equal(clampedLow.left, 8);
  assert.equal(clampedLow.top, 8);

  const appJs = fs.readFileSync(path.join(ROOT, 'assets/js/app.js'), 'utf8');
  assert.ok(appJs.includes('mountMiniLauncher'), 'app.js must mount monitoring mini launcher');
});

