import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { sanitizeEndpointForMonitor } from '../backend/requestMonitor.js';
import { classifyErrorDetails, redactSensitiveText } from '../backend/logger.js';
import { parseRetryAfterMs } from '../backend/rgApiClient.js';

const require = createRequire(import.meta.url);
const core = require('../assets/js/core.js');

const BANNED_GENERIC_LABELS = ['أساسي', 'basic', 'default', 'عام'];

test('Follow-up real card classification resolves all 8 categories accurately and rejects generic labels', () => {
  assert.equal(core.FOLLOWUP_CARD_CATEGORIES.length, 8);

  // Rejects generic labels even when explicitly stored in cardType / category fields
  for (const banned of BANNED_GENERIC_LABELS) {
    assert.equal(core.normalizeFollowUpCategoryKey(banned), '');
    const classified = core.classifyFollowUpCard({
      id: 'R_BANNED',
      reservationNumber: 'RG-7001',
      cardType: banned,
      internalStatus: 'تم الحجز',
      hasExtensions: true
    });
    assert.equal(classified.key, 'extension_followup');
    assert.notEqual(classified.labelAr, 'أساسي');
  }

  // Verify all 8 real categories via data signals
  const cases: Array<{ expected: string; labelAr: string; rec: any; ctx?: any }> = [
    {
      expected: 'problem_followup',
      labelAr: 'متابعة مشكلة',
      rec: { id: 'R1', hasProblem: true, internalStatus: 'تم الحجز' }
    },
    {
      expected: 'company_followup',
      labelAr: 'متابعة شركة',
      rec: { id: 'R2', rccStatus: 'تغيير شركة', internalStatus: 'قيد التنفيذ' }
    },
    {
      expected: 'extension_followup',
      labelAr: 'متابعة تمديد',
      rec: { id: 'R3', hasExtensions: true, extensionsCount: 2, internalStatus: 'تم التمديد' }
    },
    {
      expected: 'delivery_followup',
      labelAr: 'متابعة تسليم',
      rec: { id: 'R4', internalStatus: 'في الطريق', pickupTypeAr: 'توصيل للمطار' }
    },
    {
      expected: 'pickup_followup',
      labelAr: 'متابعة استلام',
      rec: { id: 'R5', internalStatus: 'جاهز للاستلام', returnTypeAr: 'استلام من العميل' }
    },
    {
      expected: 'customer_followup',
      labelAr: 'متابعة عميل',
      rec: { id: 'R6', noAnswerCount: 2, internalStatus: 'لم يرد' }
    },
    {
      expected: 'daily_followup',
      labelAr: 'متابعة يومية',
      rec: { id: 'R7', internalStatus: 'نشط الآن', isFollowed: true }
    },
    {
      expected: 'reservation_followup',
      labelAr: 'متابعة حجز',
      rec: { id: 'R8', reservationNumber: 'RG-888', internalStatus: 'تم الإنشاء' }
    }
  ];

  for (const c of cases) {
    const res = core.classifyFollowUpCard(c.rec, c.ctx);
    assert.equal(res.key, c.expected, `Expected key ${c.expected} for ${c.rec.id}`);
    assert.equal(res.labelAr, c.labelAr);
    assert.ok(!BANNED_GENERIC_LABELS.includes(res.labelAr));
  }

  // Explicit valid category wins and supports English mode
  const explicitEn = core.classifyFollowUpCard(
    { id: 'R9', cardType: 'extension_followup', internalStatus: 'جديد' },
    { lang: 'en' }
  );
  assert.equal(explicitEn.key, 'extension_followup');
  assert.equal(explicitEn.label, 'Extension Follow-up');
  assert.equal(explicitEn.isExplicit, true);
});

test('Kanban bucket resolution, saved order sorting, and reorder positions remain deterministic', () => {
  assert.equal(core.resolveFollowUpKanbanBucketKey('جديد'), 'new');
  assert.equal(core.resolveFollowUpKanbanBucketKey('لم يرد'), 'no_answer');
  assert.equal(core.resolveFollowUpKanbanBucketKey('تم الحجز'), 'active');
  assert.equal(core.resolveFollowUpKanbanBucketKey('تم الإرجاع'), 'other');
  assert.equal(core.resolveFollowUpKanbanBucketKey({ internalStatus: 'تم التمديد' }), 'active');
  assert.equal(core.resolveFollowUpKanbanBucketKey({ internalStatus: 'لم يرد' }), 'no_answer');
  assert.equal(core.resolveFollowUpKanbanBucketKey({ internalStatus: 'تم التسليم' }), 'active');
  assert.equal(core.resolveFollowUpKanbanBucketKey({ internalStatus: 'جديد' }), 'new');

  const cards = [
    { id: 'C1', kanbanPosition: 300 },
    { id: 'C2', kanbanPosition: 100 },
    { id: 'C3', kanbanPosition: 200 },
    { id: 'C4' }
  ];
  const sorted = core.sortKanbanCardsBySavedOrder(cards, {
    C3: { sortOrder: 1 },
    C1: { sortOrder: 2 }
  });
  assert.deepEqual(
    sorted.map((x: any) => x.id),
    ['C3', 'C1', 'C2', 'C4']
  );

  const reordered = core.computeReorderPositions(['C3', 'C1', 'C2'], 'C2', 0);
  assert.deepEqual(reordered, ['C2', 'C3', 'C1']);
});

test('Request monitor & error logger sanitize all tokens, secrets, and DB URLs while classifying faults', () => {
  const sanitizedUrl = sanitizeEndpointForMonitor(
    'https://api.rentalgate.net/v1/bookings?token=super_secret_123&page=2&syncSecret=abc'
  );
  assert.ok(!sanitizedUrl.includes('super_secret_123'));
  assert.ok(!sanitizedUrl.includes('abc'));
  assert.ok(sanitizedUrl.includes('page=2'));

  const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepart123';
  const redacted = redactSensitiveText(
    `postgresql://admin:pass123@ep-demo.neon.tech/crm?sslmode=require Bearer secretBearerToken999 ${jwt}`
  );
  assert.ok(!redacted.includes('pass123'));
  assert.ok(!redacted.includes('secretBearerToken999'));
  assert.ok(!redacted.includes('signaturepart123'));

  const authErr = classifyErrorDetails('rgApiClient', 'fetch', 'RG_HTTP_401: Unauthorized token has expired');
  assert.equal(authErr.category, 'auth');
  assert.equal(authErr.severity, 'critical');
  assert.ok(authErr.rootCause.length > 0 && authErr.suggestedFix.length > 0);

  const rateErr = classifyErrorDetails('rgApiClient', 'fetch', 'RG_HTTP_429: Too Many Requests');
  assert.equal(rateErr.category, 'api');
  assert.equal(rateErr.severity, 'high');

  const pgErr = classifyErrorDetails('db', 'query', 'column card_type does not exist', { pgCode: '42703' });
  assert.equal(pgErr.category, 'database');
  assert.equal(pgErr.errorCode, 'PG_42703');
});

test('parseRetryAfterMs parses numeric seconds headers and enforces maxCapMs safely', () => {
  assert.equal(parseRetryAfterMs('3', 10000), 3000);
  assert.equal(parseRetryAfterMs('45', 10000), 10000);
  assert.equal(parseRetryAfterMs('', 10000), null);
  assert.equal(parseRetryAfterMs('invalid-header', 10000), null);
});

test('UI cleanup regressions: session TTL input and topbar ID lookup removed cleanly and mirror pairs match', () => {
  const root = process.cwd();
  const settingsJs = fs.readFileSync(path.join(root, 'assets/js/settings.js'), 'utf8');
  assert.equal(settingsJs.includes('set-ttl'), false, 'Session TTL field must be removed from settings UI');
  assert.equal(settingsJs.includes('مدة صلاحية الجلسة'), false, 'Session TTL label must be removed from settings UI');
  assert.ok(settingsJs.includes('set-reduce-animations'), 'Reduce animations user preference toggle must exist');
  assert.ok(settingsJs.includes('dev-control-center-host'), 'Developer Control Center host must exist in settings');

  const appJs = fs.readFileSync(path.join(root, 'assets/js/app.js'), 'utf8');
  const mirrorAppJs = fs.readFileSync(path.join(root, 'src/assets/js/app.js'), 'utf8');
  assert.equal(appJs.includes('topbar-id-lookup-btn'), false, 'Topbar ID lookup button must be removed');
  assert.equal(appJs.includes('بحث بالهوية'), false, 'Topbar ID lookup text must be removed');
  assert.equal(appJs, mirrorAppJs, 'assets/js/app.js and src/assets/js/app.js must stay identical');

  const coreJs = fs.readFileSync(path.join(root, 'assets/js/core.js'), 'utf8');
  const coreBridge = fs.readFileSync(path.join(root, 'backend/coreBridge.cjs'), 'utf8');
  assert.equal(coreJs, coreBridge, 'assets/js/core.js and backend/coreBridge.cjs must stay identical');

  const dragEngineJs = fs.readFileSync(path.join(root, 'assets/js/dragEngine.js'), 'utf8');
  assert.equal(
    dragEngineJs.includes("getAttribute('draggable') !== 'false'"),
    false,
    'dragEngine.js must not disable pointer dragging on cards where draggable=false disables native HTML5 DnD'
  );
});
