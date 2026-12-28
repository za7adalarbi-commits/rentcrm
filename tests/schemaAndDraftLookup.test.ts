import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  auditBackendQueriesAgainstSchema,
  auditBackendInsertUpdateAgainstSchema,
  validateLiveDatabaseColumns,
  CRITICAL_SCHEMA_CONTRACTS
} from '../backend/schemaValidator.js';
import {
  searchReservationsForDraft,
  linkDraftReservation,
  unlinkDraftReservation,
  getDraftReservations,
  getDraftById,
  toggleDraftPin,
  convertDraft
} from '../backend/draftsService.js';

const USER_SESSION: any = {
  user: { id: 'USR_ZEYAD', name: 'زياد', email: 'zeyad@example.com', role: 'employee', permissions: ['view_all_reservations'] }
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

test('schemaValidator: zero alias-column and INSERT/UPDATE mismatches across backend SQL queries', () => {
  const report = auditBackendQueriesAgainstSchema(process.cwd());
  assert.ok(report.tableCount >= 60, `Expected >= 60 parsed tables, got ${report.tableCount}`);
  assert.deepEqual(
    report.mismatches,
    [],
    `Found mismatched SQL column references:\n${report.mismatches.map((m) => `${m.file}: ${m.alias}.${m.column} (${m.table})`).join('\n')}`
  );
  const mutReport = auditBackendInsertUpdateAgainstSchema(process.cwd());
  assert.deepEqual(
    mutReport.mismatches,
    [],
    `Found mismatched INSERT/UPDATE columns:\n${mutReport.mismatches.map((m) => `${m.file}: ${m.table}.${m.column}`).join('\n')}`
  );
});

test('schema fix regression: removed r.is_accepted_and_paid, last_sync_finished_at, and lock_owner', () => {
  const ws = fs.readFileSync(path.join(process.cwd(), 'backend/workspaceOps.ts'), 'utf8');
  const ai = fs.readFileSync(path.join(process.cwd(), 'backend/aiAssistant.ts'), 'utf8');
  const hc = fs.readFileSync(path.join(process.cwd(), 'backend/healthCenter.ts'), 'utf8');

  assert.doesNotMatch(ws, /\br\.is_accepted_and_paid\b/);
  assert.doesNotMatch(ai, /\bis_accepted_and_paid\b[\s\S]{0,120}FROM reservations/i);
  assert.doesNotMatch(ai, /\blast_sync_finished_at\b/);
  assert.match(ai, /last_success_at/);
  assert.doesNotMatch(hc, /\block_owner\b/);
  assert.match(hc, /\blocked_by\b/);
});

test('validateLiveDatabaseColumns reports missing columns honestly', async () => {
  const exec = makeExecutor((sql) => {
    assert.match(sql, /information_schema\.columns/i);
    return {
      rows: [
        { table_name: 'reservations', column_name: 'id' },
        { table_name: 'extensions', column_name: 'is_accepted_and_paid' }
      ]
    };
  });
  const res = await validateLiveDatabaseColumns(exec, {
    reservations: ['id', 'reservation_number'],
    extensions: ['is_accepted_and_paid']
  });
  assert.equal(res.ok, false);
  assert.deepEqual(res.missing, [{ table: 'reservations', column: 'reservation_number' }]);
  assert.ok(CRITICAL_SCHEMA_CONTRACTS.draft_reservations.includes('reservation_id'));
});

test('migration 202612270002 is non-destructive, idempotent, and adds draft_reservations + is_pinned', () => {
  const raw = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/202612270002_draft_reservations_and_pinning.sql'),
    'utf8'
  );
  const sqlNoComments = raw.replace(/--.*$/gm, '');
  assert.doesNotMatch(sqlNoComments, /\bDROP\s+TABLE\b/i);
  assert.doesNotMatch(sqlNoComments, /\bDROP\s+CASCADE\b/i);
  assert.match(sqlNoComments, /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+draft_reservations/i);
  assert.match(sqlNoComments, /UNIQUE\s*\(\s*draft_id\s*,\s*reservation_id\s*\)/i);
  assert.match(sqlNoComments, /ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+is_pinned/i);
});

test('searchReservationsForDraft finds booking 2075 with parameterized SQL and honest nulls', async () => {
  const exec = makeExecutor((sql, params) => {
    assert.match(sql, /FROM\s+extensions\s+e/i);
    assert.doesNotMatch(sql, /\br\.is_accepted_and_paid\b/i);
    assert.equal(params?.[0], '2075');
    return {
      rows: [{
        id: 'RES_2075',
        reservation_number: '2075',
        source_reservation_id: 'SRC_2075',
        customer_name: 'أحمد العتيبي',
        customer_phone: '',
        car_name: 'كامري 2025',
        company_name: 'يلو',
        branch_name: 'الرياض',
        start_date: '2026-12-20',
        end_date: '2026-12-28',
        internal_status: 'نشط',
        total_amount: '1250.50',
        has_paid_extension: true
      }]
    };
  });

  const out = await searchReservationsForDraft(exec, USER_SESSION, { query: '#2075' });
  assert.equal(out.query, '2075');
  assert.equal(out.total, 1);
  assert.equal(out.items[0].reservationNumber, '2075');
  assert.equal(out.items[0].customerPhone, null, 'missing phone must be null, never fabricated');
  assert.equal(out.items[0].totalAmount, 1250.5);
  assert.equal(out.items[0].isAcceptedAndPaid, true);
});

test('draft_reservations link, duplicate guard, hydrate on getDraftById, and unlink work', async () => {
  const links = new Set<string>();
  const exec = makeExecutor((sql, params) => {
    if (sql.includes('FROM workspace_drafts WHERE id = $1')) {
      return { rows: [{ id: 'DRF_10', user_id: 'USR_ZEYAD', title: 'مراجعة', content: '2075', linked_reservation_number: '' }] };
    }
    if (sql.includes('FROM reservations r') && sql.includes('LIMIT 1')) {
      return { rows: [{ id: 'RES_2075', reservation_number: '2075', source_reservation_id: 'SRC_2075', customer_name: 'عميل' }] };
    }
    if (sql.includes('INSERT INTO draft_reservations')) {
      const pair = `${params?.[1]}:${params?.[2]}`;
      if (links.has(pair)) return { rows: [] };
      links.add(pair);
      return { rows: [{ id: params?.[0] }] };
    }
    if (sql.includes('DELETE FROM draft_reservations')) {
      links.delete(`${params?.[0]}:${params?.[1]}`);
      return { rows: [] };
    }
    if (sql.includes('FROM draft_reservations dr')) {
      return {
        rows: links.has('DRF_10:RES_2075')
          ? [{ id: 'RES_2075', reservation_number: '2075', source_reservation_id: 'SRC_2075', customer_name: 'عميل محدث', total_amount: 900 }]
          : []
      };
    }
    return { rows: [] };
  });

  const first = await linkDraftReservation(exec, USER_SESSION, { draftId: 'DRF_10', reservationId: 'RES_2075' });
  assert.equal(first.linked, true);
  assert.equal(first.alreadyLinked, false);
  assert.equal(first.items.length, 1);

  const dup = await linkDraftReservation(exec, USER_SESSION, { draftId: 'DRF_10', reservationId: 'RES_2075' });
  assert.equal(dup.alreadyLinked, true);
  assert.equal(dup.items.length, 1);

  const reloaded = await getDraftById(exec, USER_SESSION, { id: 'DRF_10' });
  assert.equal(reloaded.linkedReservations.length, 1);
  assert.equal(reloaded.linkedReservations[0].customerName, 'عميل محدث');

  const onlyLinks = await getDraftReservations(exec, USER_SESSION, { draftId: 'DRF_10' });
  assert.equal(onlyLinks.items.length, 1);

  const removed = await unlinkDraftReservation(exec, USER_SESSION, { draftId: 'DRF_10', reservationId: 'RES_2075' });
  assert.equal(removed.unlinked, true);
  assert.equal(removed.items.length, 0);
});

test('toggleDraftPin and convertDraft to report work cleanly', async () => {
  const exec = makeExecutor((sql, params) => {
    if (sql.includes('SET is_pinned =')) {
      return { rows: [{ id: 'DRF_7', user_id: 'USR_ZEYAD', is_pinned: true, pinned_at: new Date(), status: 'draft' }] };
    }
    if (sql.includes('FROM workspace_drafts WHERE id = $1')) {
      return { rows: [{ id: 'DRF_7', user_id: 'USR_ZEYAD', title: 'تقرير يومي', content: 'تفاصيل', linked_reservation_number: '' }] };
    }
    if (sql.includes('UPDATE workspace_drafts SET')) {
      return { rows: [{ id: 'DRF_7', status: 'converted', converted_entity_type: params?.[2], converted_entity_id: params?.[3] }] };
    }
    return { rows: [] };
  });

  const pinned = await toggleDraftPin(exec, USER_SESSION, { id: 'DRF_7' });
  assert.equal(pinned.draft.isPinned, true);

  const rep = await convertDraft(exec, USER_SESSION, { id: 'DRF_7', target: 'report' });
  assert.equal(rep.converted, true);
  assert.equal(rep.target, 'report');
  const insertKb = exec.calls.find((c: any) => c.sql.includes('INSERT INTO kb_articles'));
  assert.ok(insertKb);
  assert.equal(insertKb.params[4], 'report');
});

test('RGDrafts callback safety (no b.call error), booking # detection, and mirror parity', async () => {
  const draftsSrc = fs.readFileSync(path.join(process.cwd(), 'assets/js/drafts.js'), 'utf8');
  const sandbox: any = { window: undefined, console };
  sandbox.window = sandbox;
  vm.runInNewContext(draftsSrc, sandbox);
  const RGDrafts = sandbox.RGDrafts;

  assert.deepEqual(Array.from(RGDrafts._detectBookingNumbers('متابعة حجز #2075 مع حجز 3090 و 2075')), ['2075', '3090']);
  const summary = RGDrafts._formatBookingSummaryText({ reservationNumber: '2075', customerName: null }, true);
  assert.match(summary, /غير متوفر/);

  const resCallApi = await RGDrafts._invokeApi({ callApi: (a: string) => ({ ok: true, via: 'callApi', a }) }, 'getDrafts', {});
  assert.equal(resCallApi.via, 'callApi');

  const resCall = await RGDrafts._invokeApi({ call: (a: string) => ({ ok: true, via: 'call', a }) }, 'getDrafts', {});
  assert.equal(resCall.via, 'call');

  await assert.rejects(() => RGDrafts._invokeApi({}, 'getDrafts', {}), /API_UNAVAILABLE/);

  // Parity checks required by repository tests
  assert.equal(
    fs.readFileSync(path.join(process.cwd(), 'assets/js/core.js'), 'utf8'),
    fs.readFileSync(path.join(process.cwd(), 'backend/coreBridge.cjs'), 'utf8')
  );
  assert.equal(
    fs.readFileSync(path.join(process.cwd(), 'assets/js/app.js'), 'utf8'),
    fs.readFileSync(path.join(process.cwd(), 'src/assets/js/app.js'), 'utf8')
  );
});

test('RGMotion parses KPI values cleanly and honors reduced motion instantaneously', () => {
  const motionSrc = fs.readFileSync(path.join(process.cwd(), 'assets/js/motion.js'), 'utf8');
  const fakeDoc = {
    documentElement: { dataset: { reducedMotion: 'true' } },
    readyState: 'complete',
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {}
  };
  const sandbox: any = {
    window: undefined,
    document: fakeDoc,
    console,
    setTimeout,
    matchMedia: () => ({ matches: false })
  };
  sandbox.window = sandbox;
  vm.runInNewContext(motionSrc, sandbox);
  const RGMotion = sandbox.RGMotion;
  assert.equal(RGMotion.isReducedMotion(), true);
  assert.deepEqual(
    { ...RGMotion.parseNumericText('1,250.50 ر.س') },
    { prefix: '', value: 1250.5, decimals: 2, hasComma: true, suffix: ' ر.س' }
  );
  const fakeEl: any = { textContent: '0' };
  RGMotion.animateCounter(fakeEl, 245);
  assert.equal(fakeEl.textContent, '245');
});
