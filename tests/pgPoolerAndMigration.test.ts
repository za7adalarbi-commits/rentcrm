import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUDIT_AND_HEALTH_MIGRATIONS,
  buildPgPoolConfig,
  closePool,
  createPgExecutor,
  getPool,
  getPoolMetrics,
  type DbClient,
  type DbExecutor,
  type QueryResult,
  type QueryResultRow,
  resetPoolForReconfig,
  sanitizePostgresConnectionString,
  shouldUseSsl
} from '../backend/db';
import { ensurePgRealtimeListener, isDirectPgListenAllowed } from '../backend/realtime';
import eventsHandler from '../api/events';
import {
  EXPECTED_MIGRATION_IDS,
  parseSchemaManifestFromSql
} from '../backend/healthCenter';
import { SCHEMA_SQL } from '../backend/schemaSql';
import {
  decryptServerSecret,
  decryptServerSecretWithMeta,
  encryptServerSecret,
  reencryptStoredSecrets
} from '../backend/serverConfig';
import {
  buildSafeBatchInsertSql,
  compareSourceAndTargetCounts,
  computeBackupChecksum,
  computeTableTopologicalOrder,
  formatPgColumnValue,
  verifyBackupSnapshotIntegrity
} from '../backend/pgMigration';

test('buildPgPoolConfig never emits unsupported startup parameter statement_timeout even when PG_STATEMENT_TIMEOUT_MS is set', () => {
  const prevStmt = process.env.PG_STATEMENT_TIMEOUT_MS;
  const prevQuery = process.env.PG_QUERY_TIMEOUT_MS;
  const prevVercel = process.env.VERCEL;
  try {
    process.env.PG_STATEMENT_TIMEOUT_MS = '25000';
    process.env.PG_QUERY_TIMEOUT_MS = '22000';
    process.env.VERCEL = '1';

    const cfg = buildPgPoolConfig(
      'postgresql://user:pass@crm-rent-high-pearl-pooler.cedar.cloud.layerbase.dev/crm_rent?sslmode=require&options=-c%20statement_timeout%3D25000'
    ) as Record<string, any>;

    assert.equal(cfg.statement_timeout, undefined, 'statement_timeout must NEVER be sent in pg PoolConfig');
    assert.equal(cfg.lock_timeout, undefined);
    assert.equal(cfg.idle_in_transaction_session_timeout, undefined);
    assert.equal(cfg.query_timeout, 22000);
    assert.equal(cfg.max, 3);
    assert.equal(cfg.idleTimeoutMillis, 10000);
    assert.equal(cfg.connectionTimeoutMillis, 10000);
    assert.equal(cfg.allowExitOnIdle, true);
    assert.deepEqual(cfg.ssl, { rejectUnauthorized: false });
    assert.ok(
      !String(cfg.connectionString).toLowerCase().includes('statement_timeout'),
      'sanitized connectionString must strip statement_timeout option'
    );
    assert.ok(
      String(cfg.connectionString).includes('sslmode=require'),
      'SSL mode must remain intact'
    );
  } finally {
    if (prevStmt === undefined) delete process.env.PG_STATEMENT_TIMEOUT_MS;
    else process.env.PG_STATEMENT_TIMEOUT_MS = prevStmt;
    if (prevQuery === undefined) delete process.env.PG_QUERY_TIMEOUT_MS;
    else process.env.PG_QUERY_TIMEOUT_MS = prevQuery;
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
  }
});

test('sanitizePostgresConnectionString preserves Neon/Supabase SSL & channel_binding while removing startup timeouts', () => {
  const clean = sanitizePostgresConnectionString(
    'postgresql://u:p@ep-demo-pooler.us-east-1.aws.neon.tech/rentcrm?sslmode=require&channel_binding=require&statement_timeout=15000'
  );
  assert.ok(!clean.includes('statement_timeout'));
  assert.ok(clean.includes('sslmode=require'));
  assert.ok(clean.includes('channel_binding=require'));
  assert.equal(shouldUseSsl(clean), true);
  assert.equal(shouldUseSsl('postgresql://u:p@127.0.0.1:5432/rentcrm'), false);
  assert.equal(shouldUseSsl('postgresql://u:p@127.0.0.1:5432/rentcrm?sslmode=require'), true);
});

test('Strict pooler simulator rejecting startup statement_timeout works with createPgExecutor', async () => {
  const poolConfig = buildPgPoolConfig('postgresql://u:p@ep-demo-pooler.aws.neon.tech/rentcrm?sslmode=require');
  if ('statement_timeout' in poolConfig && poolConfig.statement_timeout !== undefined) {
    throw new Error('unsupported startup parameter: statement_timeout');
  }
  const strictPool = {
    async query(sql: string) {
      return { rows: [{ ok: 1, sql }], rowCount: 1 };
    },
    async connect() {
      return {
        async query() {
          return { rows: [{ ok: 1 }], rowCount: 1 };
        },
        release() {}
      };
    }
  };
  const exec = createPgExecutor(strictPool as any);
  const res = await exec.query('SELECT 1 AS ok');
  assert.equal(res.rows[0].ok, 1);
  await exec.withTransaction(async (tx) => {
    const r = await tx.query('SELECT 1 AS ok');
    assert.equal(r.rows[0].ok, 1);
  });
});

test('computeTableTopologicalOrder orders parent tables before FK children', () => {
  const ordered = computeTableTopologicalOrder(
    ['customer_note_history', 'customer_notes', 'customers', 'extensions', 'reservations', 'kb_branches', 'kb_companies'],
    [
      { tableName: 'extensions', refTableName: 'reservations' },
      { tableName: 'customer_notes', refTableName: 'customers' },
      { tableName: 'customer_note_history', refTableName: 'customer_notes' },
      { tableName: 'kb_branches', refTableName: 'kb_companies' }
    ]
  );

  assert.ok(ordered.indexOf('reservations') < ordered.indexOf('extensions'));
  assert.ok(ordered.indexOf('customers') < ordered.indexOf('customer_notes'));
  assert.ok(ordered.indexOf('customer_notes') < ordered.indexOf('customer_note_history'));
  assert.ok(ordered.indexOf('kb_companies') < ordered.indexOf('kb_branches'));
});

test('buildSafeBatchInsertSql formats jsonb arrays, timestamptz, and ON CONFLICT DO NOTHING without altering IDs', () => {
  const cols = [
    { tableName: 'kb_policies', columnName: 'id', dataType: 'text', udtName: 'text', isNullable: false, ordinalPosition: 1 },
    { tableName: 'kb_policies', columnName: 'keywords_json', dataType: 'jsonb', udtName: 'jsonb', isNullable: false, ordinalPosition: 2 },
    { tableName: 'kb_policies', columnName: 'created_at', dataType: 'timestamp with time zone', udtName: 'timestamptz', isNullable: false, ordinalPosition: 3 }
  ];
  const created = new Date('2026-11-30T10:15:30.000Z');
  const { sql, params } = buildSafeBatchInsertSql(
    'kb_policies',
    cols,
    [{ id: 'KBPOL_1', keywords_json: ['تأمين', 'وديعة'], created_at: created }],
    ['id']
  );

  assert.match(sql, /INSERT INTO "public"\."kb_policies"/);
  assert.match(sql, /\$2::jsonb/);
  assert.match(sql, /\$3::timestamptz/);
  assert.match(sql, /ON CONFLICT \("id"\) DO NOTHING/);
  assert.equal(params[0], 'KBPOL_1');
  assert.equal(params[1], JSON.stringify(['تأمين', 'وديعة']));
  assert.equal(params[2], '2026-11-30T10:15:30.000Z');
  assert.equal(formatPgColumnValue(null, cols[1]), null);
});

test('verifyBackupSnapshotIntegrity and compareSourceAndTargetCounts detect exact matches and checksum mismatches', () => {
  const tables = {
    reservations: [{ id: 'RES_1' }],
    customers: [{ id: 'CUS_1' }, { id: 'CUS_2' }]
  };
  const counts = { reservations: 1, customers: 2 };
  const checksumSha256 = computeBackupChecksum(tables);

  const ok = verifyBackupSnapshotIntegrity({ tables, counts, checksumSha256 });
  assert.equal(ok.valid, true);
  assert.equal(ok.totalRows, 3);

  const tampered = verifyBackupSnapshotIntegrity({
    tables: { ...tables, reservations: [] },
    counts,
    checksumSha256
  });
  assert.equal(tampered.valid, false);
  assert.ok(tampered.errors.length >= 1);

  const diff = compareSourceAndTargetCounts(counts, { reservations: 1, customers: 1 });
  assert.equal(diff.allMatched, false);
  assert.equal(diff.mismatches.length, 1);
  assert.equal(diff.mismatches[0].table, 'customers');
});

test('Migrations 003 and 006 repair legacy DHC_F7EB001F366D state (missing 7 tables & rollback_supported) idempotently without aborting', async () => {
  const existingTables = new Set<string>([
    'employees',
    'reservations',
    'notifications',
    'sessions',
    'settings',
    'activity_log',
    'sync_log',
    'follow_ups',
    'problems',
    'sync_tombstones',
    'sheets_mirror_outbox',
    'data_integrity_runs',
    'data_integrity_issues',
    'data_integrity_actions',
    'extensions',
    'error_logs'
  ]);
  const tableColumns = new Map<string, Set<string>>([
    ['data_integrity_actions', new Set(['id', 'issue_id', 'run_id', 'action_type'])],
    ['data_integrity_runs', new Set(['id', 'trigger_type', 'status'])],
    ['notifications', new Set(['id', 'recipient_employee_id', 'recipient_role', 'event_key', 'is_read', 'created_at'])],
    ['reservations', new Set(['id', 'reservation_number', 'extensions_count', 'has_extensions'])],
    ['employees', new Set(['id', 'name', 'username'])],
    ['follow_ups', new Set(['id', 'reservation_id'])],
    ['problems', new Set(['id', 'problem_number'])],
    ['sheets_mirror_outbox', new Set(['id', 'status', 'next_retry_at', 'created_at'])]
  ]);
  const createdIndexes = new Set<string>();
  const existingActions = [{ id: 'DIA_LEGACY_1', rollback_supported: undefined as boolean | undefined }];

  const txClient: DbClient = {
    async query<T extends QueryResultRow = any>(sql: string): Promise<QueryResult<T>> {
      const clean = sql.trim();

      const createMatch = clean.match(/^CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([a-zA-Z0-9_]+)\s*\(([\s\S]*)\)\s*;?$/i);
      if (createMatch) {
        const tbl = createMatch[1].toLowerCase();
        existingTables.add(tbl);
        if (!tableColumns.has(tbl)) {
          tableColumns.set(tbl, new Set());
        }
        const cols = tableColumns.get(tbl)!;
        for (const line of createMatch[2].split('\n')) {
          const colMatch = line.trim().match(/^"?([a-zA-Z0-9_]+)"?\s+[A-Z]/i);
          if (colMatch && !/^(PRIMARY|UNIQUE|CONSTRAINT|FOREIGN|CHECK)$/i.test(colMatch[1])) {
            cols.add(colMatch[1].toLowerCase());
          }
        }
        return { rows: [] as T[], rowCount: 0 };
      }

      const alterAddMatch = clean.match(
        /^ALTER\s+TABLE\s+([a-zA-Z0-9_]+)\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+([a-zA-Z0-9_]+)\b/i
      );
      if (alterAddMatch) {
        const tbl = alterAddMatch[1].toLowerCase();
        const col = alterAddMatch[2].toLowerCase();
        if (!existingTables.has(tbl)) {
          throw new Error(`relation "${tbl}" does not exist`);
        }
        tableColumns.get(tbl)?.add(col);
        if (tbl === 'data_integrity_actions' && col === 'rollback_supported') {
          for (const row of existingActions) {
            if (row.rollback_supported === undefined) row.rollback_supported = false;
          }
        }
        return { rows: [] as T[], rowCount: 0 };
      }

      const idxMatch = clean.match(
        /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\s+([a-zA-Z0-9_]+)\s+ON\s+([a-zA-Z0-9_]+)/i
      );
      if (idxMatch) {
        const idxName = idxMatch[1].toLowerCase();
        const tbl = idxMatch[2].toLowerCase();
        if (!existingTables.has(tbl)) {
          throw new Error(`relation "${tbl}" does not exist`);
        }
        createdIndexes.add(idxName);
        return { rows: [] as T[], rowCount: 0 };
      }

      if (/^UPDATE\s+customer_note_attachments\b/i.test(clean)) {
        if (!existingTables.has('customer_note_attachments')) {
          throw new Error('relation "customer_note_attachments" does not exist');
        }
        return { rows: [] as T[], rowCount: 0 };
      }

      if (clean.includes('FROM information_schema.columns') && clean.includes("table_name = 'customers'")) {
        return { rows: [{ data_type: 'timestamp with time zone' }] as unknown as T[], rowCount: 1 };
      }

      if (clean.includes('FROM pg_constraint')) {
        return {
          rows: [{ conname: 'fk_customer_note_history_note_id', condef: 'FOREIGN KEY (note_id) REFERENCES customer_notes(id) ON DELETE RESTRICT' }] as unknown as T[],
          rowCount: 1
        };
      }

      if (/^SAVEPOINT|^RELEASE\s+SAVEPOINT|^ROLLBACK\s+TO\s+SAVEPOINT/i.test(clean)) {
        return { rows: [] as T[], rowCount: 0 };
      }

      return { rows: [] as T[], rowCount: 0 };
    }
  };

  const mig003 = AUDIT_AND_HEALTH_MIGRATIONS.find((m) => m.id === '2026_11_27_003_audit_schema_alignment_and_indexes');
  const mig005 = AUDIT_AND_HEALTH_MIGRATIONS.find((m) => m.id === '2026_11_27_005_audit_indexes_and_constraints');
  const mig006 = AUDIT_AND_HEALTH_MIGRATIONS.find((m) => m.id === '2026_11_27_006_integrity_schema_and_extensions_recalc');
  assert.ok(mig003 && mig005 && mig006);

  // First run on legacy DB missing all 7 tables and rollback_supported
  await mig003.run(txClient);
  await mig005.run(txClient);
  await mig006.run(txClient);

  for (const tbl of [
    'customers',
    'customer_note_statuses',
    'customer_notes',
    'customer_note_attachments',
    'customer_note_history',
    'realtime_events',
    'idempotency_requests'
  ]) {
    assert.ok(existingTables.has(tbl), `Expected table ${tbl} to be created by migration 003/006`);
  }
  assert.ok(tableColumns.get('data_integrity_actions')?.has('rollback_supported'));
  assert.equal(existingActions[0].rollback_supported, false, 'Existing rows must default rollback_supported to FALSE');
  assert.ok(createdIndexes.has('idx_realtime_events_created'));
  assert.ok(createdIndexes.has('idx_customers_phone_norm'));
  assert.ok(createdIndexes.has('idx_reservations_deleted_at'));
  assert.ok(createdIndexes.has('idx_sheets_outbox_pending_entity'));

  // Second run must be 100% idempotent
  await mig003.run(txClient);
  await mig005.run(txClient);
  await mig006.run(txClient);
});

test('SCHEMA_SQL and EXPECTED_MIGRATION_IDS stay aligned with kb_companies synced columns and latest migrations', () => {
  const manifest = parseSchemaManifestFromSql(SCHEMA_SQL);
  const kbCols = manifest.tables.get('kb_companies')?.columns;
  assert.ok(kbCols?.has('source_company_id'));
  assert.ok(kbCols?.has('cars_json'));
  assert.ok(kbCols?.has('cars_count'));
  assert.ok(kbCols?.has('last_synced_at'));
  assert.ok(manifest.indexes.has('idx_kb_companies_source_id_active'));

  for (const mig of AUDIT_AND_HEALTH_MIGRATIONS) {
    assert.ok(
      EXPECTED_MIGRATION_IDS.includes(mig.id),
      `Expected EXPECTED_MIGRATION_IDS to include ${mig.id}`
    );
  }
});

test('RG_ENCRYPTION_KEY fallback decryption and reencryptStoredSecrets preserve DB tokens during key rollout', async () => {
  const prevKey = process.env.RG_ENCRYPTION_KEY;
  const prevDbUrl = process.env.DATABASE_URL;
  try {
    delete process.env.RG_ENCRYPTION_KEY;
    process.env.DATABASE_URL = 'postgresql://u:oldpass@ep-old.aws.neon.tech/rentcrm?sslmode=require';
    const legacyCipher = encryptServerSecret('rg_live_secret_token_from_legacy_db_seed');
    assert.equal(decryptServerSecret(legacyCipher), 'rg_live_secret_token_from_legacy_db_seed');

    // Now operator sets RG_ENCRYPTION_KEY in Vercel without re-saving settings first
    process.env.RG_ENCRYPTION_KEY = 'vercel-prod-encryption-key-2026';
    const metaBefore = decryptServerSecretWithMeta(legacyCipher);
    assert.equal(metaBefore.value, 'rg_live_secret_token_from_legacy_db_seed');
    assert.equal(metaBefore.usedPrimaryKey, false);
    assert.equal(metaBefore.usedFallbackSeed, true);

    const dbStore = new Map<string, string>([['rg_token_enc', legacyCipher]]);
    const mockExec: DbExecutor = {
      async query<T extends QueryResultRow = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
        if (sql.includes('FROM settings WHERE key = ANY')) {
          const rows = Array.from(dbStore.entries())
            .filter(([k]) => (params[0] || []).includes(k))
            .map(([key, value]) => ({ key, value }));
          return { rows: rows as unknown as T[], rowCount: rows.length };
        }
        if (sql.includes('INSERT INTO settings')) {
          dbStore.set(String(params[0]), String(params[1]));
          return { rows: [] as T[], rowCount: 1 };
        }
        return { rows: [] as T[], rowCount: 0 };
      },
      async withTransaction(fn) {
        return fn(mockExec);
      }
    };

    const rotated = await reencryptStoredSecrets(mockExec);
    assert.deepEqual(rotated.rotatedKeys, ['rg_token_enc']);
    assert.deepEqual(rotated.failedKeys, []);

    // Even if DATABASE_URL later changes, the rotated row now decrypts directly with RG_ENCRYPTION_KEY
    process.env.DATABASE_URL = 'postgresql://u:newpass@ep-new.aws.neon.tech/rentcrm?sslmode=require';
    const metaAfter = decryptServerSecretWithMeta(dbStore.get('rg_token_enc') || '');
    assert.equal(metaAfter.value, 'rg_live_secret_token_from_legacy_db_seed');
    assert.equal(metaAfter.usedPrimaryKey, true);
    assert.equal(metaAfter.usedFallbackSeed, false);
  } finally {
    if (prevKey === undefined) delete process.env.RG_ENCRYPTION_KEY;
    else process.env.RG_ENCRYPTION_KEY = prevKey;
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
  }
});

test('Singleton globalThis pool reuses one Pool across repeated calls and exposes secret-free diagnostics', async () => {
  const prevDbUrl = process.env.DATABASE_URL;
  const prevVercel = process.env.VERCEL;
  const prevPoolMax = process.env.PG_POOL_MAX;
  const prevQueryTimeout = process.env.PG_QUERY_TIMEOUT_MS;
  try {
    await resetPoolForReconfig('postgresql://user:supersecretpass@ep-demo-pooler.us-east-1.aws.neon.tech/rentcrm?sslmode=require');
    process.env.VERCEL = '1';
    delete process.env.PG_POOL_MAX;
    delete process.env.PG_QUERY_TIMEOUT_MS;

    const p1 = getPool();
    const p2 = getPool();
    assert.equal(p1, p2, 'Repeated getPool() calls in same runtime must return the exact same globalThis singleton Pool');

    const exec1 = createPgExecutor();
    const exec2 = createPgExecutor();
    assert.equal(exec1, exec2, 'Repeated createPgExecutor() calls must return the shared singleton executor');

    const metrics = getPoolMetrics();
    assert.equal(metrics.initialized, true);
    assert.equal(metrics.maxPoolSize, 3);
    assert.equal(metrics.idleTimeoutMs, 10000);
    assert.equal(metrics.connectionTimeoutMs, 10000);
    assert.equal(metrics.queryTimeoutMs, 30000);
    assert.equal(metrics.poolExhausted, false);
    assert.equal(typeof metrics.poolExhaustionCount, 'number');
    assert.equal(typeof metrics.poolUtilizationPct, 'number');
    assert.equal(typeof metrics.poolNearLimit, 'boolean');
    assert.equal(metrics.poolerDetected, true);
    assert.equal(metrics.serverlessMode, true);
    assert.ok(metrics.poolCreatedCount >= 1);
    const serialized = JSON.stringify(metrics);
    assert.equal(serialized.includes('supersecretpass'), false, 'Pool metrics must never expose passwords or DATABASE_URL');
    assert.equal(serialized.includes('ep-demo-pooler'), false, 'Pool metrics must never expose raw DB host');

    await closePool();
  } finally {
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevPoolMax === undefined) delete process.env.PG_POOL_MAX;
    else process.env.PG_POOL_MAX = prevPoolMax;
    if (prevQueryTimeout === undefined) delete process.env.PG_QUERY_TIMEOUT_MS;
    else process.env.PG_QUERY_TIMEOUT_MS = prevQueryTimeout;
    await resetPoolForReconfig();
  }
});

test('isDirectPgListenAllowed blocks dedicated pg.Client LISTEN in Vercel Serverless and PgBouncer Pooler URLs', () => {
  const prevVercel = process.env.VERCEL;
  const prevForce = process.env.PG_LISTEN_FORCE;
  try {
    delete process.env.PG_LISTEN_FORCE;
    process.env.VERCEL = '1';
    assert.equal(
      isDirectPgListenAllowed('postgresql://u:p@db.example.com:5432/rentcrm?sslmode=require'),
      false,
      'Must block dedicated pg.Client LISTEN in Vercel Serverless'
    );

    delete process.env.VERCEL;
    assert.equal(
      isDirectPgListenAllowed('postgresql://u:p@ep-demo-pooler.us-east-1.aws.neon.tech/rentcrm?sslmode=require'),
      false,
      'Must block dedicated pg.Client LISTEN on PgBouncer/Neon -pooler endpoints'
    );
    assert.equal(
      isDirectPgListenAllowed('postgresql://u:p@ep-demo.us-east-1.aws.neon.tech/rentcrm?sslmode=require'),
      true,
      'Direct persistent Node runtime without pooler may use LISTEN'
    );
    // Calling ensurePgRealtimeListener in Serverless must be a safe no-op without allocating a Client
    process.env.VERCEL = '1';
    ensurePgRealtimeListener('postgresql://u:p@ep-demo-pooler.us-east-1.aws.neon.tech/rentcrm?sslmode=require');
    assert.equal(typeof eventsHandler, 'function');
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevForce === undefined) delete process.env.PG_LISTEN_FORCE;
    else process.env.PG_LISTEN_FORCE = prevForce;
  }
});

test('buildPgPoolConfig defaults every Backend instance to max=3, idle=10000, conn=10000, query=30000', () => {
  const prevVercel = process.env.VERCEL;
  const prevPoolMax = process.env.PG_POOL_MAX;
  const prevIdle = process.env.PG_IDLE_TIMEOUT_MS;
  const prevConn = process.env.PG_CONN_TIMEOUT_MS;
  const prevQuery = process.env.PG_QUERY_TIMEOUT_MS;
  try {
    delete process.env.VERCEL;
    delete process.env.PG_POOL_MAX;
    delete process.env.PG_IDLE_TIMEOUT_MS;
    delete process.env.PG_CONN_TIMEOUT_MS;
    delete process.env.PG_QUERY_TIMEOUT_MS;

    const cfg = buildPgPoolConfig(
      'postgresql://u:p@ep-demo-pooler.us-east-1.aws.neon.tech/rentcrm?sslmode=require'
    ) as Record<string, any>;

    assert.equal(cfg.max, 3);
    assert.equal(cfg.idleTimeoutMillis, 10000);
    assert.equal(cfg.connectionTimeoutMillis, 10000);
    assert.equal(cfg.query_timeout, 30000);
    assert.equal(cfg.statement_timeout, undefined);
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevPoolMax === undefined) delete process.env.PG_POOL_MAX;
    else process.env.PG_POOL_MAX = prevPoolMax;
    if (prevIdle === undefined) delete process.env.PG_IDLE_TIMEOUT_MS;
    else process.env.PG_IDLE_TIMEOUT_MS = prevIdle;
    if (prevConn === undefined) delete process.env.PG_CONN_TIMEOUT_MS;
    else process.env.PG_CONN_TIMEOUT_MS = prevConn;
    if (prevQuery === undefined) delete process.env.PG_QUERY_TIMEOUT_MS;
    else process.env.PG_QUERY_TIMEOUT_MS = prevQuery;
  }
});



