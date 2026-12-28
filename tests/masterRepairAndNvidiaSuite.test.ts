import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  normalizeDateYmd,
  normalizeTimeHm,
  parseNullableAmount,
  mapOriginalStatusToOperational,
  validateReservationRecord,
  mergeSafeSourceUpdate
} from '../backend/dataAccuracyEngine.js';
import {
  resolveAiConfig,
  stripReasoningAndThinkTags,
  parseOpenAiSseStream,
  callOpenAiCompatibleChat,
  testAiConnection,
  extractBookingNumberFromPrompt,
  buildGroundedOperationalContext,
  confirmAiAction
} from '../backend/aiAssistant.js';
import { getLiveMonitoringData } from '../backend/workspaceOps.js';
import { auditBackendQueriesAgainstSchema } from '../backend/schemaValidator.js';

test('dataAccuracyEngine normalizes dates, times, nullable amounts, and preserves CREATED status', () => {
  assert.equal(normalizeDateYmd('2026-12-28T14:35:00Z'), '2026-12-28');
  assert.equal(normalizeDateYmd('28/12/2026'), '2026-12-28');
  assert.equal(normalizeDateYmd('2026-02-31'), null);
  assert.equal(normalizeTimeHm('2026-12-28T14:05:00Z'), '14:05');
  assert.equal(normalizeTimeHm('2:30 PM'), '14:30');
  assert.deepEqual(parseNullableAmount(null), { value: null, invalid: false });
  assert.deepEqual(parseNullableAmount(''), { value: null, invalid: false });
  assert.deepEqual(parseNullableAmount('1,250.50'), { value: 1250.5, invalid: false });
  assert.deepEqual(parseNullableAmount(-10), { value: null, invalid: true });

  const st = mapOriginalStatusToOperational('CREATED');
  assert.equal(st.originalCode, 'CREATED');
  assert.equal(st.originalAr, 'تم الإنشاء');
  assert.equal(st.internalStatus, 'تم الإنشاء');
});

test('dataAccuracyEngine validates required fields, detects end_date < start_date, and never overwrites valid data with empty/null', () => {
  const bad = validateReservationRecord({
    id: 'ext_bad',
    reservationNumber: '2075',
    startDate: '2026-12-30',
    endDate: '2026-12-20',
    status: 'ACTIVE'
  });
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.some((e) => e.code === 'END_BEFORE_START'));

  const existing = {
    external_id: 'ext_2075',
    reservation_number: '2075',
    customer_name: 'أحمد علي',
    customer_phone: '0501234567',
    company_name: 'شركة المثال',
    branch_name: 'الرياض',
    car_name: 'كامري 2025',
    start_date: '2026-12-20',
    end_date: '2026-12-28',
    original_status_code: 'ACTIVE',
    total_amount: 1500
  };
  const merged = mergeSafeSourceUpdate(existing, {
    id: 'ext_2075',
    reservationNumber: '2075',
    customerName: '',
    customerPhone: null,
    companyName: 'شركة المثال الجديدة',
    totalAmount: null,
    status: 'EXTENDED'
  });
  assert.equal(merged.valid, true);
  assert.equal(merged.mergePatch.customer_name, 'أحمد علي');
  assert.equal(merged.mergePatch.customer_phone, '0501234567');
  assert.equal(merged.mergePatch.total_amount, 1500);
  assert.equal(merged.mergePatch.company_name, 'شركة المثال الجديدة');
  assert.ok(merged.protectedFields.includes('customer_name'));
  assert.ok(merged.protectedFields.includes('total_amount'));
  assert.ok(merged.changedFields.includes('company_name'));
  assert.ok(merged.changedFields.includes('original_status_code'));
});

test('aiAssistant resolves NVIDIA Nemotron config cleanly and flags AI_STREAN typo', () => {
  const missing = resolveAiConfig({
    AI_PROVIDER: 'nvidia',
    AI_BASE_URL: 'https://integrate.api.nvidia.com/v1',
    AI_MODEL: 'nvidia/nemotron-3-ultra-550b-a55b',
    AI_STREAN: 'true'
  });
  assert.equal(missing.configured, false);
  assert.equal(missing.provider, 'nvidia');
  assert.ok(missing.missingReason.includes('AI_API_KEY'));
  assert.ok(missing.warnings.some((w) => w.includes('AI_STREAN')));

  const valid = resolveAiConfig({
    AI_PROVIDER: 'nvidia',
    AI_BASE_URL: 'https://integrate.api.nvidia.com/v1',
    AI_API_KEY: 'nvapi-test-placeholder-only',
    AI_MODEL: 'nvidia/nemotron-3-ultra-550b-a55b',
    AI_STREAM: 'true'
  });
  assert.equal(valid.configured, true);
  assert.equal(valid.provider, 'nvidia');
  assert.equal(valid.stream, true);
});

test('aiAssistant strips reasoning_content and <think> tags from SSE streaming and JSON responses', async () => {
  assert.equal(stripReasoningAndThinkTags('<think>secret reasoning</think>النتيجة النهائية'), 'النتيجة النهائية');

  const sseBody = [
    'data: {"model":"nvidia/nemotron-3-ultra-550b-a55b","choices":[{"delta":{"reasoning_content":"internal plan"}}]}',
    'data: {"model":"nvidia/nemotron-3-ultra-550b-a55b","choices":[{"delta":{"content":"<think>hidden</think>تم العثور على "}}]}',
    'data: {"model":"nvidia/nemotron-3-ultra-550b-a55b","choices":[{"delta":{"content":"الحجز #2075."},"finish_reason":"stop"}]}',
    'data: [DONE]'
  ].join('\n');

  const parsed = parseOpenAiSseStream(sseBody);
  assert.equal(parsed.content, 'تم العثور على الحجز #2075.');
  assert.equal(parsed.content.includes('internal plan'), false);
  assert.equal(parsed.content.includes('hidden'), false);

  const mockFetch = (async () => new Response(sseBody, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' }
  })) as typeof fetch;

  const cfg = resolveAiConfig({
    AI_PROVIDER: 'nvidia',
    AI_BASE_URL: 'https://integrate.api.nvidia.com/v1',
    AI_API_KEY: 'nvapi-test-placeholder-only',
    AI_MODEL: 'nvidia/nemotron-3-ultra-550b-a55b',
    AI_STREAM: 'true'
  });

  const chatRes = await callOpenAiCompatibleChat(cfg, [{ role: 'user', content: '2075' }], { fetchFn: mockFetch });
  assert.equal(chatRes.content, 'تم العثور على الحجز #2075.');
  assert.equal(chatRes.usedStream, true);

  const failFetch = (async () => new Response(JSON.stringify({ error: { message: 'Invalid key' } }), {
    status: 401,
    headers: { 'content-type': 'application/json' }
  })) as typeof fetch;
  await assert.rejects(
    () => callOpenAiCompatibleChat(cfg, [{ role: 'user', content: 'hi' }], { fetchFn: failFetch }),
    /AI_AUTH_ERROR/
  );

  const okProbe = await testAiConnection({
    env: {
      AI_PROVIDER: 'nvidia',
      AI_BASE_URL: 'https://integrate.api.nvidia.com/v1',
      AI_API_KEY: 'nvapi-test-placeholder-only',
      AI_MODEL: 'nvidia/nemotron-3-ultra-550b-a55b'
    },
    fetchFn: (async () => new Response(JSON.stringify({
      model: 'nvidia/nemotron-3-ultra-550b-a55b',
      choices: [{ message: { content: 'OK', reasoning_content: 'skip me' } }]
    }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch
  });
  assert.equal(okProbe.ok, true);
  assert.equal(okProbe.replyPreview, 'OK');
});

test('aiAssistant extracts booking 2075 and populates targetedReservation + monitoringSummary + confirmed draft creation', async () => {
  assert.equal(extractBookingNumberFromPrompt('اعطني تفاصيل حجز 2075'), '2075');
  assert.equal(extractBookingNumberFromPrompt('check #2075'), '2075');
  assert.equal(extractBookingNumberFromPrompt('الحجز ٢٠٧٥'), '2075');

  const queriesSeen: string[] = [];
  const executor: any = {
    query: async (sql: string) => {
      queriesSeen.push(sql);
      if (sql.includes('FROM reservations') && sql.includes('LIMIT 1')) {
        return {
          rows: [{
            id: 'res_2075',
            reservation_number: '2075',
            external_id: 'ext_2075',
            customer_name: 'عميل 2075',
            company_name: 'شركة النخبة',
            start_date: '2026-12-20',
            end_date: '2026-12-30',
            original_status_code: 'ACTIVE',
            original_status_ar: 'نشط',
            total_amount: 990
          }]
        };
      }
      if (sql.includes('FROM sync_errors')) {
        return { rows: [{ external_id: 'ext_99', error_type: 'HTTP_500', error_message: 'timeout', created_at: new Date() }] };
      }
      if (sql.includes('INSERT INTO workspace_drafts')) {
        return { rows: [] };
      }
      return { rows: [] };
    }
  };
  const session: any = { user: { id: 'u1', name: 'زياد', role: 'employee', permissions: [] } };
  const ctx = await buildGroundedOperationalContext(executor, session, 'تفاصيل الحجز 2075');
  assert.ok(ctx.targetedReservation);
  assert.equal(ctx.targetedReservation?.reservationNumber, '2075');
  assert.equal(ctx.counts.openSyncErrors, 1);
  assert.equal(queriesSeen.some((q) => /r\.is_accepted_and_paid/.test(q)), false);

  const created = await confirmAiAction(executor, session, {
    type: 'create_draft',
    payload: { title: 'متابعة 2075', content: 'اختبار', draftType: 'note' }
  });
  assert.equal(created.executed, true);
  assert.equal(created.type, 'create_draft');
});

test('workspaceOps.getLiveMonitoringData returns all 5 real monitoring sections without invalid SQL references', async () => {
  const seenSql: string[] = [];
  const executor: any = {
    query: async (sql: string) => {
      seenSql.push(sql);
      if (sql.includes('SELECT 1')) return { rows: [{ ok: 1 }] };
      if (sql.includes('reservations_count')) {
        return { rows: [{ reservations_count: 12, follow_ups_count: 4, problems_count: 2, drafts_count: 3, notifications_count: 1, kb_articles_count: 5, sync_jobs_count: 7 }] };
      }
      if (sql.includes('orphan_follow_ups')) {
        return { rows: [{ orphan_follow_ups: 0, orphan_problems: 0 }] };
      }
      if (sql.includes('FROM reservations r')) {
        return { rows: [{ id: 'r1', reservation_number: '2075', customer_name: 'اختبار', customer_phone: '0500000000', company_name: 'الشركة', start_date: '2026-12-20', end_date: '2026-12-29', internal_status: 'نشط', updated_at: new Date() }] };
      }
      return { rows: [] };
    }
  };
  const session: any = { user: { id: 'u1', name: 'زياد', role: 'developer', permissions: ['all'] } };
  const data = await getLiveMonitoringData(executor, session);
  assert.equal(data.dataSource, 'postgresql');
  assert.equal(data.sections.database.connected, true);
  assert.equal(data.sections.database.rowCounts.reservations, 12);
  assert.ok(data.sections.api);
  assert.ok(data.sections.sync);
  assert.ok(data.sections.integrity);
  assert.ok(data.sections.activity);
  assert.equal(seenSql.some((q) => /r\.is_accepted_and_paid|reservations\.is_accepted_and_paid/.test(q)), false);
});

test('mirror parity and static backend schema query audit pass cleanly', () => {
  const coreA = fs.readFileSync('assets/js/core.js');
  const coreB = fs.readFileSync('backend/coreBridge.cjs');
  assert.ok(coreA.equals(coreB), 'core.js and coreBridge.cjs must stay byte-identical');

  const appA = fs.readFileSync('assets/js/app.js');
  const appB = fs.readFileSync('src/assets/js/app.js');
  assert.ok(appA.equals(appB), 'assets/js/app.js and src/assets/js/app.js must stay byte-identical');

  const empA = fs.readFileSync('assets/js/employees.js');
  const empB = fs.readFileSync('src/assets/js/employees.js');
  assert.ok(empA.equals(empB), 'assets/js/employees.js and src/assets/js/employees.js must stay byte-identical');

  const audit = auditBackendQueriesAgainstSchema();
  assert.ok(audit.tableCount > 0, 'Expected schema tables to be scanned');
  assert.equal(audit.mismatches.length, 0, `Schema audit mismatches found: ${JSON.stringify(audit.mismatches)}`);
});
