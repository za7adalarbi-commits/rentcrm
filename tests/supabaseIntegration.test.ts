import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ALLOWED_STORAGE_BUCKETS,
  getSupabaseEnvConfig,
  getSupabaseStatusDiagnostics,
  resetSupabaseClientsForTesting,
  sanitizeStoragePath,
  validateStorageUpload
} from '../backend/supabaseClient.js';
import {
  computeCanonicalRecordHash,
  diffRecordFields,
  targetedSyncReservation
} from '../backend/supabaseSyncEngine.js';
import { isLegacyGasMirrorEnabled } from '../backend/gasGuard.js';
import { getDraftRevisions, restoreDraftRevision, saveDraft } from '../backend/draftsService.js';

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

test('supabaseClient: diagnostics never leak service role key and validate HTTPS URL', () => {
  const prevUrl = process.env.SUPABASE_URL;
  const prevAnon = process.env.SUPABASE_ANON_KEY;
  const prevSrv = process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    process.env.SUPABASE_URL = 'https://example-proj.supabase.co/';
    process.env.SUPABASE_ANON_KEY = 'anon_public_test_key';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'super_secret_service_role_key_DO_NOT_LEAK';
    resetSupabaseClientsForTesting();

    const cfg = getSupabaseEnvConfig();
    assert.equal(cfg.url, 'https://example-proj.supabase.co');
    assert.equal(cfg.configured, true);
    assert.equal(cfg.hasServiceRole, true);

    const diag = getSupabaseStatusDiagnostics();
    assert.equal(diag.urlHost, 'example-proj.supabase.co');
    assert.equal(diag.authReady, true);
    assert.equal(diag.storageReady, true);
    assert.equal(diag.realtimeReady, true);
    assert.equal(JSON.stringify(diag).includes('super_secret_service_role_key_DO_NOT_LEAK'), false);
    assert.equal(JSON.stringify(diag).includes('anon_public_test_key'), false);

    // Reject insecure non-localhost HTTP URL
    process.env.SUPABASE_URL = 'http://evil.example.com';
    assert.equal(getSupabaseEnvConfig().url, '');
    assert.equal(getSupabaseEnvConfig().configured, false);
  } finally {
    if (prevUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = prevUrl;
    if (prevAnon === undefined) delete process.env.SUPABASE_ANON_KEY; else process.env.SUPABASE_ANON_KEY = prevAnon;
    if (prevSrv === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = prevSrv;
    resetSupabaseClientsForTesting();
  }
});

test('supabaseClient: sanitizeStoragePath blocks traversal and validateStorageUpload enforces MIME/bucket/size limits', () => {
  assert.throws(() => sanitizeStoragePath('../secret.txt'), /VALIDATION_ERROR/);
  assert.throws(() => sanitizeStoragePath('folder/../../etc/passwd'), /VALIDATION_ERROR/);
  assert.equal(sanitizeStoragePath('/user_1/تقرير 2026.pdf'), 'user_1/تقرير_2026.pdf');

  assert.equal(ALLOWED_STORAGE_BUCKETS.length, 5);
  assert.throws(
    () => validateStorageUpload({ bucket: 'evil-bucket', fileName: 'a.pdf', mimeType: 'application/pdf', byteSize: 100 }),
    /VALIDATION_ERROR/
  );
  assert.throws(
    () => validateStorageUpload({ bucket: 'knowledge-attachments', fileName: 'x.exe', mimeType: 'application/x-msdownload', byteSize: 100 }),
    /VALIDATION_ERROR/
  );
  assert.throws(
    () => validateStorageUpload({ bucket: 'avatars', fileName: 'big.png', mimeType: 'image/png', byteSize: 6 * 1024 * 1024 }),
    /VALIDATION_ERROR/
  );
  const ok = validateStorageUpload({ bucket: 'knowledge-attachments', fileName: 'guide.pdf', mimeType: 'application/pdf', byteSize: 1024 });
  assert.equal(ok.bucket, 'knowledge-attachments');
  assert.equal(ok.safeName, 'guide.pdf');
});

test('gasGuard: legacy Google Apps Script mirror is disabled by default unless explicitly opted in', () => {
  const prev = process.env.ENABLE_LEGACY_GAS_MIRROR;
  try {
    delete process.env.ENABLE_LEGACY_GAS_MIRROR;
    assert.equal(isLegacyGasMirrorEnabled(), false);
    process.env.ENABLE_LEGACY_GAS_MIRROR = 'false';
    assert.equal(isLegacyGasMirrorEnabled(), false);
    process.env.ENABLE_LEGACY_GAS_MIRROR = 'true';
    assert.equal(isLegacyGasMirrorEnabled(), true);
  } finally {
    if (prev === undefined) delete process.env.ENABLE_LEGACY_GAS_MIRROR; else process.env.ENABLE_LEGACY_GAS_MIRROR = prev;
  }
});

test('supabaseSyncEngine: canonical hash ignores volatile fields and detects exact changed fields', () => {
  const h1 = computeCanonicalRecordHash({
    external_id: 'RG-100',
    customer_name: 'أحمد',
    total_amount: 450,
    updated_at: '2026-12-01T00:00:00Z',
    synced_at: '2026-12-01T00:01:00Z'
  });
  const h2 = computeCanonicalRecordHash({
    total_amount: 450,
    external_id: 'RG-100',
    customer_name: 'أحمد',
    updated_at: '2026-12-27T12:00:00Z',
    row_version: 9
  });
  const h3 = computeCanonicalRecordHash({
    external_id: 'RG-100',
    customer_name: 'أحمد',
    total_amount: 550
  });
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);

  const diffs = diffRecordFields(
    { customer_name: 'أحمد', total_amount: 450, branch_name: 'الرياض' },
    { customer_name: 'أحمد', total_amount: 550, branch_name: 'جدة' },
    ['customer_name', 'total_amount', 'branch_name']
  );
  assert.deepEqual(diffs, ['total_amount', 'branch_name']);
});

test('supabaseSyncEngine: targetedSyncReservation skips UPDATE when hash unchanged and updates only on delta', async () => {
  const prevToken = process.env.RG_TOKEN;
  process.env.RG_TOKEN = 'headerpayload.mockjwtbody123456.signature123456';
  try {
    const baseRecord = {
      external_id: 'RG-777',
      reservation_number: 'RG-777',
      customer_name: 'خالد',
      customer_phone: '0500000000',
      company_name: 'يلو',
      branch_name: 'الرياض',
      car_name: 'كامري',
      start_date: null,
      start_time: null,
      end_date: null,
      end_time: null,
      original_status_code: 'CONFIRMED',
      original_status_ar: 'مؤكد',
      total_amount: 300
    };
    const matchingHash = computeCanonicalRecordHash(baseRecord);

    const unchangedExec = makeExecutor((sql) => {
      if (sql.includes('FROM reservations')) {
        return { rows: [{ id: 'RES_1', ...baseRecord, source_hash: matchingHash }] };
      }
      return { rows: [] };
    });

    const mockFetchSame: any = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({
        data: {
          customerName: 'خالد',
          customerPhone: '0500000000',
          companyName: 'يلو',
          branchName: 'الرياض',
          carName: 'كامري',
          status: 'confirmed',
          totalAmount: 300
        }
      })
    });

    const sameRes = await targetedSyncReservation(unchangedExec, 'RG-777', { fetchFn: mockFetchSame });
    assert.equal(sameRes.outcome, 'unchanged');
    assert.equal(
      unchangedExec.calls.some((c: any) => c.sql.includes('UPDATE reservations')),
      false,
      'unchanged reservation must not trigger UPDATE'
    );

    const changedExec = makeExecutor((sql) => {
      if (sql.includes('FROM reservations')) {
        return { rows: [{ id: 'RES_1', ...baseRecord, source_hash: matchingHash }] };
      }
      return { rows: [] };
    });
    const mockFetchChanged: any = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({
        data: {
          customerName: 'خالد',
          customerPhone: '0500000000',
          companyName: 'يلو',
          branchName: 'الرياض',
          carName: 'كامري',
          status: 'extended',
          totalAmount: 600
        }
      })
    });

    const diffRes = await targetedSyncReservation(changedExec, 'RG-777', { fetchFn: mockFetchChanged });
    assert.equal(diffRes.outcome, 'updated');
    assert.deepEqual(diffRes.changedFields, ['original_status_code', 'original_status_ar', 'total_amount']);
    assert.equal(
      changedExec.calls.some((c: any) => c.sql.includes('UPDATE reservations')),
      true
    );
  } finally {
    if (prevToken === undefined) delete process.env.RG_TOKEN; else process.env.RG_TOKEN = prevToken;
  }
});

test('draftsService: records revisions and supports listing & restoring versions securely', async () => {
  const session: any = { user: { id: 'USR_1', name: 'زياد', role: 'employee' } };
  const exec = makeExecutor((sql, params) => {
    if (sql.includes('FROM workspace_drafts WHERE id = $1 AND user_id = $2') && sql.includes('FOR UPDATE')) {
      return { rows: [{ id: 'DRF_9', user_id: 'USR_1', title: 'v2', content: 'new', version: 2, status: 'draft' }] };
    }
    if (sql.includes('SELECT id FROM workspace_drafts WHERE id = $1 AND user_id = $2')) {
      return { rows: [{ id: 'DRF_9' }] };
    }
    if (/FROM\s+draft_revisions\s+WHERE\s+draft_id/i.test(sql)) {
      return {
        rows: [
          { id: 'DREV_2', draft_id: 'DRF_9', version: 2, title: 'v2', content: 'new', change_reason: 'autosave', metadata: {} },
          { id: 'DREV_1', draft_id: 'DRF_9', version: 1, title: 'v1', content: 'old', change_reason: 'create', metadata: {} }
        ]
      };
    }
    if (/FROM\s+draft_revisions\s+WHERE\s+id/i.test(sql)) {
      return { rows: [{ id: 'DREV_1', draft_id: 'DRF_9', version: 1, title: 'v1', content: 'old' }] };
    }
    if (sql.includes('UPDATE workspace_drafts')) {
      return { rows: [{ id: 'DRF_9', user_id: 'USR_1', title: params?.[2], content: params?.[3], version: 3, status: 'draft' }] };
    }
    return { rows: [] };
  });

  await saveDraft(exec, session, { id: 'DRF_9', title: 'v2', content: 'new', expectedVersion: 2 });
  assert.equal(exec.calls.some((c: any) => c.sql.includes('INSERT INTO draft_revisions')), true);

  const hist = await getDraftRevisions(exec, session, { draftId: 'DRF_9' });
  assert.equal(hist.revisions.length, 2);

  const restored = await restoreDraftRevision(exec, session, { draftId: 'DRF_9', revisionId: 'DREV_1' });
  assert.equal(restored.restoredFromVersion, 1);
  assert.equal(restored.draft.title, 'v1');
  assert.equal(restored.draft.version, 3);
});

test('supabase migration SQL contains required non-destructive architecture, RLS, buckets, and realtime', () => {
  const migPath = path.resolve(process.cwd(), 'supabase/migrations/202612270001_supabase_full_architecture.sql');
  const sql = fs.readFileSync(migPath, 'utf8');
  const sqlNoComments = sql.replace(/--[^\n]*/g, '');

  assert.doesNotMatch(sqlNoComments, /\bDROP\s+TABLE\b/i);
  assert.doesNotMatch(sqlNoComments, /\bDROP\s+CASCADE\b/i);
  for (const tbl of [
    'profiles',
    'user_preferences',
    'followup_comments',
    'followup_activity',
    'storage_files',
    'knowledge_attachments',
    'knowledge_relations',
    'draft_revisions',
    'integration_connections',
    'sync_jobs',
    'sync_errors',
    'sync_events'
  ]) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${tbl}\\b`), `missing table ${tbl}`);
  }
  assert.match(sql, /rg_enforce_max_workspace_accounts/);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /supabase_realtime/);
  assert.match(sql, /knowledge-attachments/);
  assert.match(sql, /idx_reservations_search_tsv/);
  assert.match(sql, /idx_kb_articles_search_tsv/);
});
