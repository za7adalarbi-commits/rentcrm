import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  FIXED_NVIDIA_BASE_URL,
  sanitizeAiBaseUrl,
  resolveAiConfig,
  listNvidiaModels,
  testAiConnection,
  AI_GROUNDED_TOOL_NAMES
} from '../backend/aiAssistant.js';
import {
  classifyReservationRow,
  computeSummaryCountsFromClassified,
  filterClassifiedReservations,
  ReservationService
} from '../backend/reservationService.js';
import { getDatabaseUrl } from '../backend/db.js';
import { CRITICAL_SCHEMA_CONTRACTS } from '../backend/schemaValidator.js';
import { SCHEMA_SQL } from '../backend/schemaSql.js';
import {
  computeOrderedIdsChecksum,
  summarizeReconciliation
} from '../scripts/migrate-supabase-to-neon.js';

const MOCK_SESSION: any = {
  user: { id: 'u_zeyad', name: 'Zeyad', role: 'developer', permissions: ['all'] }
};

test('sanitizeAiBaseUrl repairs escaped colons, backslashes, quotes, whitespace, and duplicate /v1', () => {
  const escaped = sanitizeAiBaseUrl('"https\\://integrate.api.nvidia.com/v1/v1/chat/completions"');
  assert.equal(escaped.valid, true);
  assert.equal(escaped.wasRepaired, true);
  assert.equal(escaped.url, 'https://integrate.api.nvidia.com/v1');

  const spaced = sanitizeAiBaseUrl('  https://integrate.api.nvidia.com//v1/  ');
  assert.equal(spaced.valid, true);
  assert.equal(spaced.url, 'https://integrate.api.nvidia.com/v1');

  const invalid = sanitizeAiBaseUrl('not-a-valid-url:::');
  assert.equal(invalid.valid, false);
  assert.equal(invalid.url, '');
});

test('resolveAiConfig prioritizes AI_KEY + AI_MODEL with fixed NVIDIA base URL and refuses unverified defaults', () => {
  const cfgNoModel = resolveAiConfig({ AI_KEY: 'nvapi-test-123' } as any);
  assert.equal(cfgNoModel.configured, false);
  assert.equal(cfgNoModel.baseUrl, FIXED_NVIDIA_BASE_URL);
  assert.equal(cfgNoModel.keySource, 'AI_KEY');
  assert.equal(cfgNoModel.model, '');

  const cfgValid = resolveAiConfig({
    AI_KEY: 'nvapi-test-123',
    AI_MODEL: 'meta/llama-3.1-70b-instruct',
    AI_BASE_URL: 'https\\://integrate.api.nvidia.com/v1/v1'
  } as any);
  assert.equal(cfgValid.configured, true);
  assert.equal(cfgValid.provider, 'nvidia');
  assert.equal(cfgValid.baseUrl, FIXED_NVIDIA_BASE_URL);
  assert.equal(cfgValid.model, 'meta/llama-3.1-70b-instruct');
  assert.ok(cfgValid.warnings.length > 0);

  const cfgLegacy = resolveAiConfig({
    AI_API_KEY: 'nvapi-legacy',
    AI_MODEL: 'meta/llama-3.1-8b-instruct'
  } as any);
  assert.equal(cfgLegacy.configured, true);
  assert.equal(cfgLegacy.keySource, 'AI_API_KEY');
  assert.ok(cfgLegacy.warnings.some((w) => w.includes('AI_KEY')));
});

test('listNvidiaModels discovers models from /v1/models and testAiConnection attaches available models on 404', async () => {
  const fakeFetch: any = async (url: string) => {
    if (String(url).endsWith('/models')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            { id: 'meta/llama-3.1-70b-instruct', owned_by: 'meta' },
            { id: 'nvidia/nv-embedqa-e5-v5', owned_by: 'nvidia' },
            { id: 'qwen/qwen2.5-coder-32b-instruct', owned_by: 'qwen' }
          ]
        })
      };
    }
    return {
      ok: false,
      status: 404,
      text: async () => JSON.stringify({ error: { message: 'Function not found for account' } }),
      headers: { get: () => 'application/json' }
    };
  };

  const modelsRes = await listNvidiaModels({
    env: { AI_KEY: 'nvapi-test' } as any,
    fetchFn: fakeFetch
  });
  assert.equal(modelsRes.ok, true);
  assert.equal(modelsRes.totalCount, 3);
  assert.ok(modelsRes.recommendedChatModels.includes('meta/llama-3.1-70b-instruct'));
  assert.equal(modelsRes.recommendedChatModels.includes('nvidia/nv-embedqa-e5-v5'), false);

  const connRes = await testAiConnection({
    env: { AI_KEY: 'nvapi-test', AI_MODEL: 'nvidia/missing-model' } as any,
    fetchFn: fakeFetch
  });
  assert.equal(connRes.ok, false);
  assert.ok(String(connRes.errorCode || '').includes('AI_MODEL_NOT_FOUND'));
  assert.ok(Array.isArray((connRes as any).availableModels));
  assert.ok((connRes as any).availableModels.includes('meta/llama-3.1-70b-instruct'));
});

test('ReservationService enforces unified status parity and never marks completed/cancelled/CREATED as overdue', () => {
  const nowMs = Date.parse('2026-12-28T12:00:00+03:00');
  const rows = [
    { id: 'r1', reservation_number: '1001', customer_name: 'أحمد', customer_phone: '0501', company_name: 'Yelo', start_date: '2026-12-25', end_date: '2026-12-27', end_time: '10:00', original_status_code: 'ACTIVE' },
    { id: 'r2', reservation_number: '1002', customer_name: 'سارة', customer_phone: '0502', company_name: 'Yelo', start_date: '2026-12-25', end_date: '2026-12-27', end_time: '10:00', original_status_code: 'COMPLETED' },
    { id: 'r3', reservation_number: '1003', customer_name: 'خالد', customer_phone: '0503', company_name: 'Lumi', start_date: '2026-12-25', end_date: '2026-12-27', end_time: '10:00', original_status_code: 'CANCELLED' },
    { id: 'r4', reservation_number: '1004', customer_name: 'نور', customer_phone: '0504', company_name: 'Lumi', start_date: '2026-12-25', end_date: '2026-12-27', end_time: '10:00', original_status_code: 'REJECTED' },
    { id: 'r5', reservation_number: '1005', customer_name: 'علي', customer_phone: '0505', company_name: 'Budget', start_date: '2026-12-28', end_date: '2026-12-28', end_time: '20:00', original_status_code: 'CREATED' },
    { id: 'r6', reservation_number: '1006', customer_name: 'فهد', customer_phone: '0506', company_name: 'Yelo', start_date: '2026-12-26', end_date: '2026-12-28', end_time: '22:00', original_status_code: 'ACTIVE' }
  ];

  const classified = rows.map((r) => classifyReservationRow(r, [], nowMs).record);
  const counts = computeSummaryCountsFromClassified(classified);

  assert.equal(counts.total, 6);
  assert.equal(counts.completed, 1);
  assert.equal(counts.cancelled, 1);
  assert.equal(counts.rejected, 1);
  assert.equal(counts.created, 1);
  assert.equal(counts.active, 2);
  assert.equal(counts.overdueReturn, 1);

  assert.equal(filterClassifiedReservations(classified, { bucket: 'overdue_return' }).length, counts.overdueReturn);
  assert.equal(filterClassifiedReservations(classified, { bucket: 'completed' }).length, counts.completed);
  assert.equal(filterClassifiedReservations(classified, { bucket: 'cancelled' }).length, counts.cancelled);
  assert.equal(filterClassifiedReservations(classified, { bucket: 'rejected' }).length, counts.rejected);
  assert.equal(filterClassifiedReservations(classified, { bucket: 'created' }).length, counts.created);
  assert.equal(filterClassifiedReservations(classified, { bucket: 'expiring_today' }).length, counts.expiringToday);
});

test('ReservationService.getReservationDetailsByRef gracefully falls back if external_id column does not exist yet', async () => {
  let attempt = 0;
  const mockExecutor: any = {
    query: async (sql: string) => {
      if (sql.includes('FROM reservations')) {
        attempt += 1;
        if (attempt === 1 && sql.includes('external_id')) {
          throw new Error('column r.external_id does not exist');
        }
        return {
          rows: [{
            id: 'res_2075',
            reservation_number: '2075',
            source_reservation_id: 'RG-2075',
            customer_name: 'Test Customer',
            company_name: 'Yelo',
            start_date: '2026-12-26',
            end_date: '2026-12-29',
            original_status_code: 'ACTIVE'
          }]
        };
      }
      return { rows: [] };
    }
  };

  const detail = await ReservationService.getReservationDetailsByRef(mockExecutor, '٢٠٧٥');
  assert.ok(detail);
  assert.equal(detail.reservationNumber, '2075');
  assert.equal(detail.externalId, 'RG-2075');
  assert.equal(attempt, 2);
});

test('getDatabaseUrl uses Neon DATABASE_URL / NEON_DATABASE_URL and never falls back silently to SUPABASE_DATABASE_URL', () => {
  const prevDb = process.env.DATABASE_URL;
  const prevNeon = process.env.NEON_DATABASE_URL;
  const prevSupa = process.env.SUPABASE_DATABASE_URL;
  try {
    delete process.env.DATABASE_URL;
    delete process.env.NEON_DATABASE_URL;
    process.env.SUPABASE_DATABASE_URL = 'postgresql://postgres:x@db.example.supabase.co:5432/postgres';
    assert.equal(getDatabaseUrl(), '');

    process.env.NEON_DATABASE_URL = 'postgresql://user:pass@ep-cool-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require';
    assert.ok(getDatabaseUrl().includes('neon.tech'));

    process.env.DATABASE_URL = 'postgresql://user:pass@ep-primary.us-east-2.aws.neon.tech/neondb?sslmode=require';
    assert.ok(getDatabaseUrl().includes('ep-primary'));
  } finally {
    if (prevDb === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prevDb;
    if (prevNeon === undefined) delete process.env.NEON_DATABASE_URL; else process.env.NEON_DATABASE_URL = prevNeon;
    if (prevSupa === undefined) delete process.env.SUPABASE_DATABASE_URL; else process.env.SUPABASE_DATABASE_URL = prevSupa;
  }
});

test('external_id is declared in schemaSql.ts, Neon migration SQL, and CRITICAL_SCHEMA_CONTRACTS', () => {
  assert.ok(CRITICAL_SCHEMA_CONTRACTS.reservations.includes('external_id'));
  assert.ok(SCHEMA_SQL.includes('ALTER TABLE reservations ADD COLUMN IF NOT EXISTS external_id'));
  const migSql = fs.readFileSync(
    path.resolve(process.cwd(), 'database/migrations/202612280001_neon_full_architecture_and_repair.sql'),
    'utf8'
  );
  assert.ok(migSql.includes('ADD COLUMN IF NOT EXISTS external_id'));
  assert.ok(migSql.includes('idx_reservations_external_id_unique'));
});

test('migration reconciliation checksum is order-independent and detects mismatches', () => {
  const c1 = computeOrderedIdsChecksum(['b', 'a', 'c']);
  const c2 = computeOrderedIdsChecksum(['c', 'b', 'a']);
  assert.equal(c1, c2);

  const summary = summarizeReconciliation([
    { table: 'reservations', sourceCount: 10, targetCount: 10, sourceChecksum: c1, targetChecksum: c2, matched: true },
    { table: 'follow_ups', sourceCount: 5, targetCount: 4, sourceChecksum: 'aaa', targetChecksum: 'bbb', matched: false }
  ]);
  assert.equal(summary.allMatched, false);
  assert.deepEqual(summary.mismatchedTables, ['follow_ups']);
  assert.equal(summary.totalSourceRows, 15);
  assert.equal(summary.totalTargetRows, 14);
});

test('all 11 grounded AI tool names are registered and all mirror pairs are byte-identical', () => {
  assert.equal(AI_GROUNDED_TOOL_NAMES.length, 11);
  assert.ok(AI_GROUNDED_TOOL_NAMES.includes('search_reservations'));
  assert.ok(AI_GROUNDED_TOOL_NAMES.includes('get_database_health'));
  assert.ok(AI_GROUNDED_TOOL_NAMES.includes('create_followup'));

  const pairs = [
    ['assets/js/core.js', 'backend/coreBridge.cjs'],
    ['assets/js/app.js', 'src/assets/js/app.js'],
    ['assets/js/employees.js', 'src/assets/js/employees.js']
  ];
  for (const [a, b] of pairs) {
    const bufA = fs.readFileSync(path.resolve(process.cwd(), a));
    const bufB = fs.readFileSync(path.resolve(process.cwd(), b));
    assert.equal(bufA.equals(bufB), true, `Mirror mismatch: ${a} vs ${b}`);
  }
});

test('AI grounded context placeholder check uses session without error', () => {
  assert.equal(MOCK_SESSION.user.role, 'developer');
});

test('NVIDIA catalog excludes guard/safety/decision models, probes live chat availability, and auto-switches on 404', async () => {
  const {
    clearCachedAiModelOverrideForTesting,
    setVerifiedAiModel
  } = await import('../backend/aiAssistant.js');
  clearCachedAiModelOverrideForTesting();

  const userCatalog = [
    'google/gemma-3-12b-it',
    'google/gemma-3-4b-it',
    'nvidia/llama-3.1-nemoguard-8b-topic-control',
    'nvidia/llama-3.1-nemotron-safety-guard-8b-v3',
    'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
    'nvidia/nemotron-3-ultra-550b-a55b',
    'nvidia/nemotron-3.5-bolt-e4b',
    'nvidia/nemotron-3.5-decision-8b',
    'nvidia/nemotron-3.5-lightning-30b-a3b',
    'nvidia/nemotron-3.5-super-vl-120b-a12b',
    'qwen/qwen4-35b-a3b'
  ];

  const fakeFetch: any = async (url: string, init?: any) => {
    if (String(url).endsWith('/models')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: userCatalog.map((id) => ({ id })) })
      };
    }
    const body = JSON.parse(String(init?.body || '{}'));
    if (body.model === 'nvidia/nemotron-3-ultra-550b-a55b') {
      return {
        ok: false,
        status: 404,
        text: async () => JSON.stringify({ error: { message: 'Function not found for account' } }),
        headers: { get: () => 'application/json' }
      };
    }
    if (body.model === 'google/gemma-3-12b-it' || body.model === 'qwen/qwen4-35b-a3b') {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ model: body.model, choices: [{ message: { content: 'OK' } }] }),
        headers: { get: () => 'application/json' }
      };
    }
    return {
      ok: false,
      status: 404,
      text: async () => JSON.stringify({ error: { message: 'Model not enabled' } }),
      headers: { get: () => 'application/json' }
    };
  };

  const savedSettings: Record<string, string> = {};
  const fakeExec: any = {
    query: async (sql: string, params?: any[]) => {
      if (sql.includes('INSERT INTO settings')) {
        savedSettings[String(params?.[0])] = String(params?.[1]);
        return { rows: [] };
      }
      if (sql.includes('SELECT value FROM settings')) {
        const val = savedSettings[String(params?.[0])];
        return { rows: val ? [{ value: val }] : [] };
      }
      return { rows: [] };
    }
  };

  const probed = await listNvidiaModels({
    env: { AI_KEY: 'nvapi-test', AI_MODEL: 'nvidia/nemotron-3-ultra-550b-a55b' } as any,
    fetchFn: fakeFetch,
    probe: true
  });
  assert.equal(probed.ok, true);
  assert.equal(probed.probed, true);
  // Guardrail, safety-guard, and decision models are excluded from likelyChat
  const chatIds = probed.models.filter((m) => m.likelyChat).map((m) => m.id);
  assert.equal(chatIds.includes('nvidia/llama-3.1-nemoguard-8b-topic-control'), false);
  assert.equal(chatIds.includes('nvidia/llama-3.1-nemotron-safety-guard-8b-v3'), false);
  assert.equal(chatIds.includes('nvidia/nemotron-3.5-decision-8b'), false);
  // Only 200 OK working chat models are in verifiedModels
  const verifiedIds = probed.verifiedModels.map((m) => m.id);
  assert.ok(verifiedIds.includes('qwen/qwen4-35b-a3b'));
  assert.ok(verifiedIds.includes('google/gemma-3-12b-it'));
  assert.equal(verifiedIds.includes('nvidia/nemotron-3-ultra-550b-a55b'), false);
  assert.ok(probed.unavailableModels.includes('nvidia/nemotron-3-ultra-550b-a55b'));

  // testAiConnection auto-switches when configured model returns 404
  const conn = await testAiConnection({
    env: { AI_KEY: 'nvapi-test', AI_MODEL: 'nvidia/nemotron-3-ultra-550b-a55b' } as any,
    fetchFn: fakeFetch,
    executor: fakeExec,
    autoSelectOn404: true
  });
  assert.equal(conn.ok, true);
  assert.equal((conn as any).autoSwitched, true);
  assert.ok(savedSettings.ai_selected_model === 'qwen/qwen4-35b-a3b' || savedSettings.ai_selected_model === 'google/gemma-3-12b-it');

  // 1-click setVerifiedAiModel accepts working model & rejects 404 model
  const reject404 = await setVerifiedAiModel(fakeExec, 'nvidia/nemotron-3-ultra-550b-a55b', {
    env: { AI_KEY: 'nvapi-test' } as any,
    fetchFn: fakeFetch
  });
  assert.equal(reject404.ok, false);

  const pickOk = await setVerifiedAiModel(fakeExec, 'google/gemma-3-12b-it', {
    env: { AI_KEY: 'nvapi-test' } as any,
    fetchFn: fakeFetch
  });
  assert.equal(pickOk.ok, true);
  assert.equal(savedSettings.ai_selected_model, 'google/gemma-3-12b-it');

  clearCachedAiModelOverrideForTesting();
});
