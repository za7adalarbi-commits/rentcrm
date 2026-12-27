import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_WORKSPACE_USERS,
  UNIFIED_OPERATIONAL_PERMISSIONS,
  DEVELOPER_ONLY_PERMISSIONS,
  isDeveloperRole,
  isDeveloperOnlyPermission,
  resolveUnifiedPolicyPermissions,
  assertAccountLimitNotExceeded,
  assertDelegationDisabled,
  getPermissionsPolicySummary
} from '../backend/permissionsPolicy.js';
import {
  DRAFT_TYPES,
  saveDraft,
  duplicateDraft,
  convertDraft
} from '../backend/draftsService.js';
import {
  DEFAULT_KB_CATEGORIES,
  KB_TEMPLATES,
  computeTitleSimilarity,
  getKbDuplicates,
  unifiedKbSearch
} from '../backend/kbV2Service.js';
import {
  saveMyDayTask,
  toggleMyDayTask,
  getActionCenterData,
  getSystemHealthSummary
} from '../backend/workspaceOps.js';
import { detectPendingActionProposal } from '../backend/aiAssistant.js';
import { SCHEMA_SQL } from '../backend/schemaSql.js';

const MOCK_USER_SESSION: any = {
  user: { id: 'USR_1', name: 'زياد', email: 'zeyad@example.com', role: 'employee' }
};

function makeExecutor(handler: (sql: string, params?: any[]) => any) {
  const exec: any = {
    calls: [] as Array<{ sql: string; params: any[] }>,
    async query(sql: string, params: any[] = []) {
      exec.calls.push({ sql, params });
      return handler(sql, params);
    },
    async withTransaction(fn: (tx: any) => Promise<any>) {
      return fn(exec);
    }
  };
  return exec;
}

test('permissionsPolicy: standard roles receive identical operational permissions and never dev-only tools', () => {
  assert.equal(MAX_WORKSPACE_USERS, 5);
  const empPerms = resolveUnifiedPolicyPermissions('employee');
  const ownerPerms = resolveUnifiedPolicyPermissions('owner');
  const managerPerms = resolveUnifiedPolicyPermissions('manager');
  assert.deepEqual(empPerms, ownerPerms);
  assert.deepEqual(empPerms, managerPerms);
  for (const devPerm of DEVELOPER_ONLY_PERMISSIONS) {
    assert.equal(isDeveloperOnlyPermission(devPerm), true);
    assert.equal(empPerms.includes(devPerm), false, `standard role must not have ${devPerm}`);
  }
  assert.equal(isDeveloperRole('developer'), true);
  assert.equal(isDeveloperRole({ role: 'DEVELOPER' }), true);
  assert.equal(isDeveloperRole('employee'), false);
  const devPerms = resolveUnifiedPolicyPermissions('developer');
  assert.equal(devPerms.includes('all'), true);
  assert.equal(devPerms.includes('manage_developer_tools'), true);
  assert.equal(empPerms.length, UNIFIED_OPERATIONAL_PERMISSIONS.length);
});

test('permissionsPolicy: 5-account limit enforced on create and reactivation, delegation disabled', () => {
  const fiveRows = [
    { id: 'U1', status: 'active' },
    { id: 'U2', status: 'active' },
    { id: 'U3', status: 'active' },
    { id: 'U4', status: 'active' },
    { id: 'U5', status: 'active' }
  ];
  assert.throws(() => assertAccountLimitNotExceeded(fiveRows), /USER_LIMIT_EXCEEDED/);
  assert.throws(
    () => assertAccountLimitNotExceeded(fiveRows, { isReactivation: true, excludeEmployeeId: 'U6' }),
    /USER_LIMIT_EXCEEDED/
  );
  // 4 active + 1 inactive allows reactivation up to 5
  const fourActiveOneInactive = [
    { id: 'U1', status: 'active' },
    { id: 'U2', status: 'active' },
    { id: 'U3', status: 'active' },
    { id: 'U4', status: 'active' },
    { id: 'U5', status: 'inactive' }
  ];
  assert.doesNotThrow(() =>
    assertAccountLimitNotExceeded(fourActiveOneInactive, { isReactivation: true, excludeEmployeeId: 'U5' })
  );
  assert.throws(() => assertDelegationDisabled(), /FORBIDDEN/);
  const summary = getPermissionsPolicySummary(3);
  assert.equal(summary.maxUsers, 5);
  assert.equal(summary.remainingSlots, 2);
  assert.equal(summary.delegationEnabled, false);
  assert.equal(summary.developerExceptionIsolated, true);
});

test('draftsService: exposes 8 draft types, detects optimistic version conflicts, duplicates, and converts safely', async () => {
  assert.equal(DRAFT_TYPES.length, 8);

  // Optimistic conflict on stale version
  const conflictExec = makeExecutor((sql) => {
    if (sql.includes('SELECT * FROM workspace_drafts')) {
      return {
        rows: [{ id: 'DRF_1', user_id: 'USR_1', draft_type: 'note', title: 'Latest', content: 'v3', version: 3, status: 'draft' }]
      };
    }
    return { rows: [] };
  });
  await assert.rejects(
    () => saveDraft(conflictExec, MOCK_USER_SESSION, { id: 'DRF_1', title: 'Old', content: 'v1', expectedVersion: 1 }),
    /CONFLICT_STALE_DATA/
  );

  // Duplicate
  const dupExec = makeExecutor((sql, params) => {
    if (sql.includes('SELECT * FROM workspace_drafts')) {
      return { rows: [{ id: 'DRF_1', draft_type: 'knowledge_note', title: 'سياسة التأخير', content: 'نص', category: 'cat_general', tags_json: ['سياسة'] }] };
    }
    if (sql.includes('INSERT INTO workspace_drafts')) {
      return { rows: [{ id: params?.[0], draft_type: params?.[2], title: params?.[3], content: params?.[4], version: 1, status: 'draft' }] };
    }
    return { rows: [] };
  });
  const dup = await duplicateDraft(dupExec, MOCK_USER_SESSION, { id: 'DRF_1' });
  assert.match(dup.draft.title, /\(نسخة\)/);

  // Convert to follow_up without valid reservation -> clean VALIDATION_ERROR (no FK crash)
  const noResExec = makeExecutor((sql) => {
    if (sql.includes('SELECT * FROM workspace_drafts')) {
      return { rows: [{ id: 'DRF_2', user_id: 'USR_1', title: 'متابعة', content: 'تفاصيل', linked_reservation_number: 'MISSING-999' }] };
    }
    return { rows: [] };
  });
  await assert.rejects(
    () => convertDraft(noResExec, MOCK_USER_SESSION, { id: 'DRF_2', target: 'follow_up' }),
    /VALIDATION_ERROR/
  );

  // Convert to problem uses created_by_id/created_by_name and null reservation_id when unlinked
  const prbExec = makeExecutor((sql, params) => {
    if (sql.includes('SELECT * FROM workspace_drafts')) {
      return { rows: [{ id: 'DRF_3', user_id: 'USR_1', title: 'مشكلة سيارة', content: 'وصف', linked_reservation_number: '', linked_entity_id: '' }] };
    }
    if (sql.includes('UPDATE workspace_drafts')) {
      return { rows: [{ id: 'DRF_3', status: 'converted', converted_entity_type: 'problem', converted_entity_id: params?.[3], version: 2 }] };
    }
    return { rows: [] };
  });
  const conv = await convertDraft(prbExec, MOCK_USER_SESSION, { id: 'DRF_3', target: 'problem' });
  assert.equal(conv.converted, true);
  assert.equal(conv.target, 'problem');
  const prbInsert = prbExec.calls.find((c: any) => c.sql.includes('INSERT INTO problems'));
  assert.ok(prbInsert, 'should insert into problems');
  assert.match(prbInsert.sql, /created_by_id/);
  assert.doesNotMatch(prbInsert.sql, /reported_by_id/);
  assert.equal(prbInsert.params[2], null, 'nullable reservation_id must be null when unlinked');
});

test('kbV2Service: 10 categories, 4 templates, duplicate similarity, and unified search column parity', async () => {
  assert.equal(DEFAULT_KB_CATEGORIES.length, 10);
  assert.equal(KB_TEMPLATES.length, 4);
  assert.ok(computeTitleSimilarity('سياسة تمديد الحجز للعملاء', 'سياسة تمديد الحجز') >= 0.55);
  assert.ok(computeTitleSimilarity('أرقام الفروع الرياض', 'خصومات نهاية الأسبوع') < 0.3);

  const dupExec = makeExecutor(() => ({
    rows: [
      { id: 'A1', title: 'سياسة تمديد الحجز اليومي', category_id: 'cat_policies' },
      { id: 'A2', title: 'سياسة تمديد الحجز', category_id: 'cat_policies' }
    ]
  }));
  const dups = await getKbDuplicates(dupExec, MOCK_USER_SESSION);
  assert.equal(dups.duplicates.length, 1);

  const searchExec = makeExecutor((sql) => {
    if (sql.includes('FROM kb_quick_replies')) {
      assert.match(sql, /message_text/, 'kb_quick_replies must query message_text');
      assert.doesNotMatch(sql, /reply_text/);
      return { rows: [{ id: 'QR1', title: 'رد سريع للتأخير', message_text: 'نعتذر عن التأخير', category: 'late' }] };
    }
    if (sql.includes('FROM kb_companies')) {
      assert.match(sql, /short_description/, 'kb_companies must query short_description');
      assert.doesNotMatch(sql, /name_ar/);
      return { rows: [{ id: 'CO1', name: 'شركة يلو للتأجير', short_description: 'تأجير يومي', internal_notes: '' }] };
    }
    return { rows: [] };
  });
  const res = await unifiedKbSearch(searchExec, MOCK_USER_SESSION, { query: 'تأخير' });
  assert.equal(res.total, 2);
  assert.ok(res.results.some((r) => r.source === 'quick_reply'));
  assert.ok(res.results.some((r) => r.source === 'company'));
});

test('workspaceOps V2: My Day task CRUD, Action Center, and System Health summary work cleanly', async () => {
  const exec = makeExecutor((sql, params) => {
    if (sql.includes('INSERT INTO my_day_tasks')) {
      return { rows: [{ id: params?.[0], user_id: params?.[1], title: params?.[2], status: 'open', priority: params?.[4] }] };
    }
    if (sql.includes('UPDATE my_day_tasks')) {
      return { rows: [{ id: params?.[0], status: 'done' }] };
    }
    if (sql.includes('reservations_cnt')) {
      return { rows: [{ reservations_cnt: 42, follow_ups_cnt: 12, problems_cnt: 3, drafts_cnt: 5, kb_articles_cnt: 7, active_users_cnt: 2 }] };
    }
    if (sql.includes('pending_cnt')) {
      return { rows: [{ pending_cnt: 0, processing_cnt: 0, retry_cnt: 0, failed_cnt: 0 }] };
    }
    if (sql.includes('FROM reservations')) return { rows: [] };
    if (sql.includes('FROM follow_ups')) return { rows: [] };
    if (sql.includes('FROM problems')) return { rows: [] };
    if (sql.includes('FROM sync_log')) return { rows: [] };
    return { rows: [] };
  });
  const saved = await saveMyDayTask(exec, MOCK_USER_SESSION, { title: 'مراجعة حجوزات اليوم', priority: 'high' });
  assert.equal(saved.title, 'مراجعة حجوزات اليوم');
  const toggled = await toggleMyDayTask(exec, MOCK_USER_SESSION, { id: saved.id });
  assert.equal(toggled.status, 'done');
  const ac = await getActionCenterData(exec, MOCK_USER_SESSION);
  assert.equal(typeof ac.summary.total, 'number');
  const health = await getSystemHealthSummary(exec, MOCK_USER_SESSION);
  assert.equal(health.database.healthy, true);
  assert.equal(health.integrity.reservations, 42);
});

test('aiAssistant: detects create_draft action and queries activity_log.action_type', () => {
  const draftAct = detectPendingActionProposal('أنشئ مسودة ملاحظة في مركز المعرفة حول سياسة التأخير');
  assert.ok(draftAct, 'should detect create_draft intent');
  assert.equal(draftAct?.type, 'create_draft');
  const src = fs.readFileSync(path.resolve('backend/aiAssistant.ts'), 'utf8');
  assert.match(src, /SELECT action_type, entity_type, details, created_at FROM activity_log/);
  assert.doesNotMatch(src, /SELECT action, entity_type, details, created_at FROM activity_log/);
});

test('mirror parity: all 4 byte-identical mirror pairs stay strictly synced', () => {
  const pairs = [
    ['assets/js/app.js', 'src/assets/js/app.js'],
    ['assets/js/employees.js', 'src/assets/js/employees.js'],
    ['assets/js/core.js', 'backend/coreBridge.cjs']
  ];
  for (const [a, b] of pairs) {
    assert.equal(
      fs.readFileSync(path.resolve(a), 'utf8'),
      fs.readFileSync(path.resolve(b), 'utf8'),
      `mirror mismatch: ${a} !== ${b}`
    );
  }
  assert.equal(
    fs.readFileSync(path.resolve('database/schema.sql'), 'utf8'),
    SCHEMA_SQL,
    'database/schema.sql !== backend/schemaSql.ts'
  );
});
