import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPgPoolConfig,
  createPgExecutor,
  sanitizePostgresConnectionString,
  shouldUseSsl
} from '../backend/db';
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
    assert.equal(cfg.max, 2);
    assert.equal(cfg.idleTimeoutMillis, 5000);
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
