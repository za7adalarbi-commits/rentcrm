import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { getLiveMonitoringData, saveUserWorkspacePrefs } from '../backend/workspaceOps.js';

const ROOT = process.cwd();

function loadIifeModule(relPath: string, globalKey: string): any {
  const code = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
  const sandbox: any = {
    globalThis: {},
    localStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {}
    },
    Intl,
    Date,
    Promise,
    JSON,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    RegExp,
    Error,
    isFinite,
    isNaN,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox, { filename: relPath });
  return sandbox[globalKey];
}

test('RGApi exports call: callApi alias to prevent "b.call is not a function"', () => {
  const apiJs = fs.readFileSync(path.join(ROOT, 'assets/js/api.js'), 'utf8');
  assert.match(apiJs, /\bcall\s*:\s*callApi\b/, 'assets/js/api.js must export call: callApi on root.RGApi');
  assert.match(apiJs, /\bcallApi\s*:\s*callApi\b/, 'assets/js/api.js must keep callApi: callApi');
});

test('All mirror pairs remain byte-identical', () => {
  const pairs: Array<[string, string]> = [
    ['assets/js/app.js', 'src/assets/js/app.js'],
    ['assets/js/employees.js', 'src/assets/js/employees.js'],
    ['assets/js/core.js', 'backend/coreBridge.cjs']
  ];
  for (const [a, b] of pairs) {
    const ba = fs.readFileSync(path.join(ROOT, a));
    const bb = fs.readFileSync(path.join(ROOT, b));
    assert.ok(ba.equals(bb), `Mirror mismatch: ${a} !== ${b}`);
  }
});

test('core.js includes V2 read cache policies, mutation invalidations, and spam-guard exemptions', () => {
  const coreSrc = fs.readFileSync(path.join(ROOT, 'assets/js/core.js'), 'utf8');
  const coreMod = loadIifeModule('assets/js/core.js', 'RGCrmCore');
  assert.ok(coreMod && coreMod.SPAM_GUARD_EXEMPT_ACTIONS, 'core.js must expose SPAM_GUARD_EXEMPT_ACTIONS');
  for (const action of [
    'getLiveMonitoringData',
    'getMyDayData',
    'getActionCenterData',
    'getPersonalAnalyticsData',
    'getSystemHealthSummary',
    'getUserWorkspacePrefs',
    'getDrafts',
    'getKbHubOverview',
    'getKbArticles',
    'getAiStatus',
    'getAiConversations'
  ]) {
    assert.ok(coreSrc.includes(`${action}:`), `Missing cache policy for ${action}`);
    assert.equal(coreMod.SPAM_GUARD_EXEMPT_ACTIONS[action], true, `Missing spam-guard exemption for ${action}`);
  }
  for (const mut of ['saveUserWorkspacePrefs', 'saveDraft', 'convertDraft', 'saveKbArticle', 'deleteKbArticle', 'saveMyDayTask']) {
    assert.ok(coreSrc.includes(`${mut}:`), `Missing mutation invalidation for ${mut}`);
  }
});

test('getLiveMonitoringData grants employee workspace access, pings DB, and computes needsIntervention + missingData', async () => {
  const capturedSqls: string[] = [];
  const fakeExec = {
    query: async (sql: string, params?: any[]) => {
      capturedSqls.push(sql);
      if (/SELECT 1/i.test(sql)) return { rows: [{ ok: 1 }] };
      if (/FROM reservations r/i.test(sql)) {
        // Under unified permissions policy, employee must NOT be scoped to assigned_employee_ids
        assert.ok(!sql.includes('assigned_employee_ids'), `Employee should see workspace reservations; got: ${sql}`);
        assert.equal((params || []).length, 0);
        const yesterday = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
        const today = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
        return {
          rows: [
            {
              id: 'RES_1',
              reservation_number: 'RG-1001',
              customer_name: 'أحمد علي',
              customer_phone: '', // missing phone!
              company_name: 'بدجت',
              branch_name: 'الرياض',
              car_name: 'كامري',
              start_date: yesterday,
              start_time: '10:00',
              end_date: yesterday,
              end_time: '10:00',
              extended_until_date: '',
              extended_until_time: '',
              internal_status: 'نشط',
              original_status_ar: 'نشط',
              original_status_code: 'ACTIVE',
              is_accepted_and_paid: false,
              updated_at: new Date(Date.now() - 60 * 3600000).toISOString(),
              has_problem: false
            },
            {
              id: 'RES_2',
              reservation_number: 'RG-1002',
              customer_name: 'سالم محمد',
              customer_phone: '0500000001',
              company_name: 'المفتاح',
              branch_name: 'جدة',
              car_name: 'سوناتا',
              start_date: today,
              start_time: '08:00',
              end_date: today,
              end_time: '23:00',
              extended_until_date: '',
              extended_until_time: '',
              internal_status: 'مستلم',
              original_status_ar: 'مستلم',
              original_status_code: 'PICKED_UP',
              is_accepted_and_paid: true,
              updated_at: new Date().toISOString(),
              has_problem: true
            }
          ]
        };
      }
      if (/FROM sync_worker_state/i.test(sql)) {
        return {
          rows: [{
            status: 'running',
            canonical_status: 'healthy',
            last_success_at: '2026-12-27T10:00:00.000Z',
            next_run_at: '2026-12-27T10:15:00.000Z',
            api_response_ms: 210,
            db_processing_ms: 45,
            last_imported_count: 5,
            last_updated_count: 12,
            consecutive_errors: 0,
            is_syncing: false
          }]
        };
      }
      if (/FROM my_day_tasks/i.test(sql)) {
        return { rows: [{ id: 'T1', title: 'اتصال بالعميل أحمد', priority: 'high', status: 'open', linked_reservation_number: 'RG-1001' }] };
      }
      if (/FROM notifications/i.test(sql)) {
        return { rows: [{ id: 'N1', title: 'تأخر حجز', message: 'RG-1001', type: 'warning', is_read: false, created_at: new Date().toISOString() }] };
      }
      return { rows: [] };
    }
  };

  const session: any = { user: { id: 'EMP_1', role: 'employee', name: 'Test User' } };
  const result = await getLiveMonitoringData(fakeExec as any, session);

  assert.equal(result.dataSource, 'postgresql');
  assert.equal(result.sync.dbHealthy, true);
  assert.ok(result.sync.dbLatencyMs >= 1);
  assert.equal(result.sync.lastSyncAt, '2026-12-27T10:00:00.000Z');
  assert.equal(result.sync.nextRunAt, '2026-12-27T10:15:00.000Z');
  assert.equal(result.counts.totalActive, 2);
  assert.equal(result.counts.missingData, 1);
  assert.equal(result.lists.missingData[0].missingFields.includes('رقم الجوال'), true);
  assert.ok(result.counts.needsIntervention >= 2);
  assert.equal(result.lists.myDayTasks.length, 1);
  assert.equal(result.lists.notifications.length, 1);
  assert.equal(result.queryErrors.length, 0);
  assert.ok(capturedSqls.some((s) => /SELECT 1/i.test(s)), 'Must run real DB ping');
});

test('getLiveMonitoringData reports dbHealthy: false and records queryErrors when DB ping fails', async () => {
  const failingExec = {
    query: async (sql: string) => {
      if (/SELECT 1/i.test(sql)) throw new Error('Connection refused');
      return { rows: [] };
    }
  };
  const session: any = { user: { id: 'DEV_1', role: 'developer', name: 'Dev' } };
  const result = await getLiveMonitoringData(failingExec as any, session);
  assert.equal(result.sync.dbHealthy, false);
  assert.ok(result.queryErrors.some((e) => e.includes('db_ping')));
});

test('saveUserWorkspacePrefs merges JSONB with existing prefs without wiping sibling sections', async () => {
  let savedParams: any[] = [];
  const fakeExec = {
    query: async (sql: string, params?: any[]) => {
      if (/SELECT dashboard_json/i.test(sql)) {
        return {
          rows: [{
            dashboard_json: { hiddenCards: ['charts'] },
            notifications_json: { sound: true },
            monitoring_json: { refreshSec: 30 }
          }]
        };
      }
      if (/INSERT INTO user_workspace_prefs/i.test(sql)) {
        savedParams = params || [];
        return { rows: [] };
      }
      return { rows: [] };
    }
  };
  const session: any = { user: { id: 'U1', role: 'employee', name: 'User' } };
  const res = await saveUserWorkspacePrefs(fakeExec as any, session, {
    monitoring: { miniScreen: { fontSize: 'lg' } }
  });
  assert.deepEqual(res.dashboard, { hiddenCards: ['charts'] }, 'Existing dashboard prefs must be preserved');
  assert.deepEqual(res.notifications, { sound: true }, 'Existing notifications prefs must be preserved');
  assert.equal((res.monitoring as any).refreshSec, 30, 'Existing monitoring keys must be preserved');
  assert.deepEqual((res.monitoring as any).miniScreen, { fontSize: 'lg' });
  assert.ok(savedParams.length >= 4);
});

test('drafts.js _invokeApi and kbHub.js invokeApi gracefully fall back to callApi', async () => {
  const RGDrafts = loadIifeModule('assets/js/drafts.js', 'RGDrafts');
  const RGKbHub = loadIifeModule('assets/js/kbHub.js', 'RGKbHub');
  const apiOnlyCallApi = {
    callApi: async (action: string, payload: any) => ({ success: true, action, payload })
  };
  const dResp = await RGDrafts._invokeApi(apiOnlyCallApi, 'getDrafts', { tab: 'all' });
  assert.equal(dResp.success, true);
  assert.equal(dResp.action, 'getDrafts');

  const kResp = await RGKbHub.invokeApi(apiOnlyCallApi, 'getKbHubOverview', {});
  assert.equal(kResp.success, true);
  assert.equal(kResp.action, 'getKbHubOverview');

  const sorted = RGKbHub.sortArticles([
    { id: '1', title: 'ب', viewCount: 2, isPinned: false, updatedAt: '2026-12-01' },
    { id: '2', title: 'أ', viewCount: 10, isPinned: false, updatedAt: '2026-12-05' },
    { id: '3', title: 'ج', viewCount: 1, isPinned: true, updatedAt: '2026-12-02' }
  ], 'pinned');
  assert.equal(sorted[0].id, '3', 'Pinned must come first');
  assert.equal(RGKbHub.sortArticles(sorted, 'most_viewed')[0].id, '2');
  assert.equal(RGKbHub.sortArticles(sorted, 'recent')[0].id, '2');
});

test('monitoring.js normalizeMiniConfig validates widget order, sizes, appearance, and dock', () => {
  const RGMonitoring = loadIifeModule('assets/js/monitoring.js', 'RGMonitoring');
  const defs = RGMonitoring.getWidgetDefinitions();
  assert.ok(defs.length >= 10, 'Mini screen should provide full widget board definitions');

  const normalized = RGMonitoring.normalizeMiniConfig({
    order: ['sync', 'sync', 'INVALID_WIDGET', 'overdue'],
    hidden: { clock: true, unknown: true },
    sizes: { overdue: 'expanded', clock: 'huge' },
    fontSize: 'xl',
    density: 'compact',
    surface: 'solid',
    dock: 'top-end',
    refreshSec: 9999
  });

  assert.equal(normalized.order[0], 'sync');
  assert.equal(normalized.order[1], 'overdue');
  assert.equal(normalized.order.includes('INVALID_WIDGET'), false);
  assert.equal(new Set(normalized.order).size, defs.length, 'All valid widgets must be present exactly once');
  assert.equal(normalized.hidden.clock, true);
  assert.equal(normalized.hidden.unknown, undefined);
  assert.equal(normalized.sizes.overdue, 'expanded');
  assert.equal(normalized.sizes.clock, 'compact', 'Invalid size must fall back to default');
  assert.equal(normalized.fontSize, 'md', 'Invalid font size must fall back to md');
  assert.equal(normalized.density, 'compact');
  assert.equal(normalized.surface, 'solid');
  assert.equal(normalized.dock, 'top-end');
  assert.equal(normalized.refreshSec, 600, 'Refresh interval must clamp at 600s');
});

test('V2 frontend modules no longer contain unguarded api.call(...) calls', () => {
  for (const rel of ['assets/js/monitoring.js', 'assets/js/kbHub.js', 'assets/js/drafts.js', 'assets/js/workspaceHub.js', 'assets/js/aiAssistant.js']) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const unguarded = src.match(/(?<!typeof\s)(?:ctx\.)?api\.call\(/g) || [];
    // Only the safe target.call(...) inside invokeApi is allowed, never direct api.call(
    assert.equal(unguarded.length, 0, `${rel} still contains direct api.call( calls: ${unguarded.join(', ')}`);
  }
});
