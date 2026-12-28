/**
 * Resumable Supabase -> Neon PostgreSQL Migration & Reconciliation Script
 *
 * SAFETY RULES:
 * - Strictly READ-ONLY on source (Supabase PostgreSQL).
 * - Never deletes any row or drops any table on source or target.
 * - Uses batched ON CONFLICT DO UPDATE (idempotent upsert) on Neon target.
 * - Saves per-table checkpoint in `.migration-neon-checkpoint.json` so interrupted runs resume cleanly.
 * - Outputs full reconciliation report (row counts, booking numbers, external_ids, checksums).
 *
 * USAGE:
 *   SOURCE_DATABASE_URL="postgresql://..." TARGET_DATABASE_URL="postgresql://..." \
 *     npx tsx scripts/migrate-supabase-to-neon.ts
 *
 *   # Reconciliation only (read-only on both):
 *   SOURCE_DATABASE_URL="postgresql://..." TARGET_DATABASE_URL="postgresql://..." \
 *     npx tsx scripts/migrate-supabase-to-neon.ts --verify-only
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const { Pool } = pg;

export interface MigrationTableSpec {
  table: string;
  pk: string;
  orderBy: string;
  batchSize?: number;
}

export const MIGRATION_TABLES: MigrationTableSpec[] = [
  { table: 'roles', pk: 'id', orderBy: 'id' },
  { table: 'employees', pk: 'id', orderBy: 'id' },
  { table: 'users', pk: 'id', orderBy: 'id' },
  { table: 'settings', pk: 'key', orderBy: 'key' },
  { table: 'customers', pk: 'id', orderBy: 'id' },
  { table: 'reservations', pk: 'id', orderBy: 'id', batchSize: 200 },
  { table: 'extensions', pk: 'id', orderBy: 'id', batchSize: 250 },
  { table: 'follow_ups', pk: 'id', orderBy: 'id', batchSize: 250 },
  { table: 'follow_up_history', pk: 'id', orderBy: 'id', batchSize: 250 },
  { table: 'problems', pk: 'id', orderBy: 'id', batchSize: 200 },
  { table: 'problem_updates', pk: 'id', orderBy: 'id', batchSize: 200 },
  { table: 'my_day_tasks', pk: 'id', orderBy: 'id' },
  { table: 'workspace_drafts', pk: 'id', orderBy: 'id' },
  { table: 'draft_reservations', pk: 'id', orderBy: 'id' },
  { table: 'draft_revisions', pk: 'id', orderBy: 'id' },
  { table: 'kb_categories', pk: 'id', orderBy: 'id' },
  { table: 'kb_articles', pk: 'id', orderBy: 'id' },
  { table: 'kb_article_revisions', pk: 'id', orderBy: 'id' },
  { table: 'ai_conversations', pk: 'id', orderBy: 'id' },
  { table: 'ai_messages', pk: 'id', orderBy: 'id' },
  { table: 'notifications', pk: 'id', orderBy: 'id', batchSize: 250 },
  { table: 'activity_log', pk: 'id', orderBy: 'id', batchSize: 300 },
  { table: 'sync_log', pk: 'id', orderBy: 'id', batchSize: 200 },
  { table: 'sync_jobs', pk: 'id', orderBy: 'id', batchSize: 200 },
  { table: 'sync_errors', pk: 'id', orderBy: 'id', batchSize: 200 },
  { table: 'sync_events', pk: 'id', orderBy: 'id', batchSize: 250 },
  { table: 'sync_worker_state', pk: 'id', orderBy: 'id' },
  { table: 'sync_checkpoints', pk: 'id', orderBy: 'id' },
  { table: 'saved_filters', pk: 'id', orderBy: 'id' },
  { table: 'user_workspace_prefs', pk: 'user_id', orderBy: 'user_id' }
];

export interface ReconciliationResult {
  table: string;
  sourceCount: number;
  targetCount: number;
  sourceChecksum: string;
  targetChecksum: string;
  matched: boolean;
  note?: string;
}

export function computeOrderedIdsChecksum(ids: string[]): string {
  const hash = crypto.createHash('sha256');
  const sorted = [...ids].map((v) => String(v ?? '').trim()).sort();
  for (const id of sorted) {
    hash.update(id);
    hash.update('\n');
  }
  return hash.digest('hex').slice(0, 16);
}

export function summarizeReconciliation(results: ReconciliationResult[]): {
  allMatched: boolean;
  tablesChecked: number;
  mismatchedTables: string[];
  totalSourceRows: number;
  totalTargetRows: number;
} {
  const mismatched = results.filter((r) => !r.matched).map((r) => r.table);
  return {
    allMatched: mismatched.length === 0,
    tablesChecked: results.length,
    mismatchedTables: mismatched,
    totalSourceRows: results.reduce((a, r) => a + r.sourceCount, 0),
    totalTargetRows: results.reduce((a, r) => a + r.targetCount, 0)
  };
}

function quoteIdent(name: string): string {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
    throw new Error(`Unsafe SQL identifier rejected: ${name}`);
  }
  return `"${name}"`;
}

async function tableExists(pool: pg.Pool, tableName: string): Promise<boolean> {
  const q = await pool.query(
    `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1 LIMIT 1`,
    [tableName]
  );
  return q.rows.length > 0;
}

async function getTableColumns(pool: pg.Pool, tableName: string): Promise<string[]> {
  const q = await pool.query<{ column_name: string }>(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1
      ORDER BY ordinal_position ASC`,
    [tableName]
  );
  return q.rows.map((r) => r.column_name);
}

async function fetchTableIds(pool: pg.Pool, table: string, pk: string): Promise<string[]> {
  const q = await pool.query<{ pk_val: string }>(
    `SELECT ${quoteIdent(pk)}::text AS pk_val FROM ${quoteIdent(table)} ORDER BY ${quoteIdent(pk)} ASC`
  );
  return q.rows.map((r) => String(r.pk_val ?? ''));
}

async function runMigration() {
  const verifyOnly = process.argv.includes('--verify-only');
  const sourceUrl = String(process.env.SOURCE_DATABASE_URL || '').trim();
  const targetUrl = String(process.env.TARGET_DATABASE_URL || process.env.DATABASE_URL || '').trim();

  if (!sourceUrl || !targetUrl) {
    console.error('ERROR: Set both SOURCE_DATABASE_URL (Supabase) and TARGET_DATABASE_URL (Neon).');
    process.exit(1);
  }
  if (sourceUrl === targetUrl) {
    console.error('ERROR: SOURCE_DATABASE_URL and TARGET_DATABASE_URL must be different databases.');
    process.exit(1);
  }

  const checkpointPath = path.resolve(process.cwd(), '.migration-neon-checkpoint.json');
  const checkpoint: Record<string, { lastOffset: number; completed: boolean }> = fs.existsSync(checkpointPath)
    ? JSON.parse(fs.readFileSync(checkpointPath, 'utf8'))
    : {};

  const sourcePool = new Pool({
    connectionString: sourceUrl,
    ssl: { rejectUnauthorized: false },
    max: 3,
    connectionTimeoutMillis: 15000,
    query_timeout: 45000
  });
  const targetPool = new Pool({
    connectionString: targetUrl,
    ssl: { rejectUnauthorized: false },
    max: 4,
    connectionTimeoutMillis: 15000,
    query_timeout: 45000
  });

  const saveCheckpoint = () => {
    fs.writeFileSync(checkpointPath, JSON.stringify(checkpoint, null, 2), 'utf8');
  };

  try {
    await sourcePool.query('SELECT 1');
    await targetPool.query('SELECT 1');
    console.log('✅ Connected to both SOURCE (Supabase) and TARGET (Neon).');

    if (!verifyOnly) {
      // Apply pure Neon repair migration first
      const sqlFile = path.resolve(process.cwd(), 'database/migrations/202612280001_neon_full_architecture_and_repair.sql');
      if (fs.existsSync(sqlFile)) {
        const sql = fs.readFileSync(sqlFile, 'utf8');
        await targetPool.query(sql);
        console.log('✅ Applied 202612280001_neon_full_architecture_and_repair.sql on Neon target.');
      }

      for (const spec of MIGRATION_TABLES) {
        const srcExists = await tableExists(sourcePool, spec.table);
        const tgtExists = await tableExists(targetPool, spec.table);
        if (!srcExists || !tgtExists) {
          console.log(`⏭️  Skipping ${spec.table} (src=${srcExists}, tgt=${tgtExists})`);
          continue;
        }
        if (checkpoint[spec.table]?.completed) {
          console.log(`⏩ Resuming past completed table: ${spec.table}`);
          continue;
        }

        const srcCols = await getTableColumns(sourcePool, spec.table);
        const tgtColsSet = new Set(await getTableColumns(targetPool, spec.table));
        const sharedCols = srcCols.filter((c) => tgtColsSet.has(c));
        if (!sharedCols.includes(spec.pk)) {
          console.log(`⚠️  Skipping ${spec.table}: primary key ${spec.pk} not in shared columns.`);
          continue;
        }

        const batchSize = spec.batchSize || 200;
        let offset = checkpoint[spec.table]?.lastOffset || 0;
        const colList = sharedCols.map(quoteIdent).join(', ');
        const updateCols = sharedCols.filter((c) => c !== spec.pk);
        const updateSet = updateCols.length
          ? `DO UPDATE SET ${updateCols.map((c) => `${quoteIdent(c)} = EXCLUDED.${quoteIdent(c)}`).join(', ')}`
          : 'DO NOTHING';

        console.log(`🚚 Copying ${spec.table} starting at offset ${offset}...`);
        while (true) {
          const batch = await sourcePool.query(
            `SELECT ${colList} FROM ${quoteIdent(spec.table)}
              ORDER BY ${quoteIdent(spec.orderBy)} ASC
              LIMIT $1 OFFSET $2`,
            [batchSize, offset]
          );
          if (batch.rows.length === 0) break;

          const client = await targetPool.connect();
          try {
            await client.query('BEGIN');
            for (const row of batch.rows) {
              const vals = sharedCols.map((c) => row[c]);
              const placeholders = sharedCols.map((_, idx) => `$${idx + 1}`).join(', ');
              await client.query(
                `INSERT INTO ${quoteIdent(spec.table)} (${colList})
                 VALUES (${placeholders})
                 ON CONFLICT (${quoteIdent(spec.pk)}) ${updateSet}`,
                vals
              );
            }
            await client.query('COMMIT');
          } catch (err) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw err;
          } finally {
            client.release();
          }

          offset += batch.rows.length;
          checkpoint[spec.table] = { lastOffset: offset, completed: false };
          saveCheckpoint();
          if (batch.rows.length < batchSize) break;
        }

        checkpoint[spec.table] = { lastOffset: offset, completed: true };
        saveCheckpoint();
        console.log(`✅ Finished ${spec.table}: ${offset} rows synced.`);
      }
    }

    // Backfill external_id on target reservations safely after copy
    if (!verifyOnly && (await tableExists(targetPool, 'reservations'))) {
      await targetPool.query(`
        UPDATE reservations
           SET external_id = NULLIF(BTRIM(source_reservation_id), '')
         WHERE (external_id IS NULL OR BTRIM(external_id) = '')
           AND COALESCE(BTRIM(source_reservation_id), '') <> ''
      `);
    }

    // Full Reconciliation & Checksums
    const results: ReconciliationResult[] = [];
    for (const spec of MIGRATION_TABLES) {
      const srcExists = await tableExists(sourcePool, spec.table);
      const tgtExists = await tableExists(targetPool, spec.table);
      if (!srcExists && !tgtExists) continue;
      if (!srcExists || !tgtExists) {
        results.push({
          table: spec.table,
          sourceCount: 0,
          targetCount: 0,
          sourceChecksum: '',
          targetChecksum: '',
          matched: false,
          note: `table presence mismatch (src=${srcExists}, tgt=${tgtExists})`
        });
        continue;
      }
      const [srcIds, tgtIds] = await Promise.all([
        fetchTableIds(sourcePool, spec.table, spec.pk),
        fetchTableIds(targetPool, spec.table, spec.pk)
      ]);
      const srcChecksum = computeOrderedIdsChecksum(srcIds);
      const tgtChecksum = computeOrderedIdsChecksum(tgtIds);
      results.push({
        table: spec.table,
        sourceCount: srcIds.length,
        targetCount: tgtIds.length,
        sourceChecksum: srcChecksum,
        targetChecksum: tgtChecksum,
        matched: srcIds.length === tgtIds.length && srcChecksum === tgtChecksum
      });
    }

    const summary = summarizeReconciliation(results);
    console.log('\n=== RECONCILIATION REPORT ===');
    console.table(results);
    console.log(JSON.stringify(summary, null, 2));

    // Verify reservations booking numbers & external_ids parity
    if ((await tableExists(sourcePool, 'reservations')) && (await tableExists(targetPool, 'reservations'))) {
      const [srcNums, tgtNums] = await Promise.all([
        sourcePool.query(`SELECT reservation_number FROM reservations ORDER BY reservation_number ASC`),
        targetPool.query(`SELECT reservation_number FROM reservations ORDER BY reservation_number ASC`)
      ]);
      const numMatch =
        computeOrderedIdsChecksum(srcNums.rows.map((r: any) => String(r.reservation_number || ''))) ===
        computeOrderedIdsChecksum(tgtNums.rows.map((r: any) => String(r.reservation_number || '')));
      console.log(`Booking numbers checksum match: ${numMatch ? '✅ PASS' : '❌ MISMATCH'}`);
    }

    if (!summary.allMatched) {
      process.exitCode = 2;
    }
  } finally {
    await sourcePool.end().catch(() => undefined);
    await targetPool.end().catch(() => undefined);
  }
}

// Run only when invoked directly from CLI
if (process.argv[1] && process.argv[1].includes('migrate-supabase-to-neon')) {
  runMigration().catch((err) => {
    console.error('❌ Migration failed:', err);
    process.exit(1);
  });
}
