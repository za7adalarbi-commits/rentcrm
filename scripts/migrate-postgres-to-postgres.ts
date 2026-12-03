import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import {
  buildPgPoolConfig,
  createPgExecutor,
  ensureSchemaInitialized,
  sanitizePostgresConnectionString
} from '../backend/db.js';
import {
  auditCoreTableDuplicates,
  auditPostgres19AndLayerbaseCompatibility,
  buildSafeBatchInsertSql,
  checkExtensionAvailability,
  compareSourceAndTargetCounts,
  computeBackupChecksum,
  computeTableTopologicalOrder,
  inspectPostgresSchemaAndCounts,
  quoteIdent,
  runPreMigrationOrphanChecks,
  verifyBackupSnapshotIntegrity
} from '../backend/pgMigration.js';

const { Pool } = pg;

function parseCliArgs(argv: string[]) {
  const mode = argv.includes('--migrate')
    ? 'migrate'
    : argv.includes('--dry-run')
      ? 'dry-run'
      : argv.includes('--audit')
        ? 'audit'
        : argv.includes('--backup-source')
          ? 'backup-source'
          : argv.includes('--verify')
            ? 'verify'
            : 'inspect-source';

  const getArg = (flag: string) => {
    const idx = argv.indexOf(flag);
    return idx !== -1 && argv[idx + 1] ? String(argv[idx + 1]).trim() : '';
  };

  return {
    mode,
    sourceUrl: sanitizePostgresConnectionString(
      getArg('--source') || process.env.SOURCE_DATABASE_URL || ''
    ),
    targetUrl: sanitizePostgresConnectionString(
      getArg('--direct-target') ||
        getArg('--target') ||
        process.env.TARGET_DIRECT_DATABASE_URL ||
        process.env.TARGET_DATABASE_URL ||
        process.env.DIRECT_DATABASE_URL ||
        process.env.DATABASE_URL ||
        ''
    ),
    backupPath: getArg('--backup-file'),
    batchSize: Math.max(50, Math.min(500, Number(getArg('--batch-size') || 200) || 200))
  };
}

function maskUrl(urlStr: string): string {
  try {
    const u = new URL(urlStr);
    return `${u.protocol}//***@${u.host}${u.pathname}`;
  } catch {
    return 'postgresql://***';
  }
}

function decryptWithSeed(storedValue: string, seed: string): string | null {
  const PREFIX = 'enc:v1:';
  if (!storedValue || !storedValue.startsWith(PREFIX)) return null;
  try {
    const parts = storedValue.slice(PREFIX.length).split(':');
    if (parts.length !== 3) return null;
    const key = crypto.createHash('sha256').update(`RG_AES_KEY::${seed}`, 'utf8').digest();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parts[0], 'hex'));
    decipher.setAuthTag(Buffer.from(parts[1], 'hex'));
    const dec = Buffer.concat([
      decipher.update(Buffer.from(parts[2], 'hex')),
      decipher.final()
    ]);
    return dec.toString('utf8');
  } catch {
    return null;
  }
}

function encryptWithSeed(plainText: string, seed: string): string {
  const key = crypto.createHash('sha256').update(`RG_AES_KEY::${seed}`, 'utf8').digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  return `enc:v1:${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${enc.toString('hex')}`;
}

async function createAndVerifySourceBackup(sourcePool: pg.Pool, outDir: string) {
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outPath = path.join(outDir, `source-pre-migration-${stamp}.json`);

  const inspection = await inspectPostgresSchemaAndCounts(sourcePool);
  const tables: Record<string, any[]> = {};
  const counts: Record<string, number> = {};

  for (const tbl of inspection.tables) {
    const res = await sourcePool.query(`SELECT * FROM "public".${quoteIdent(tbl)}`);
    tables[tbl] = res.rows;
    counts[tbl] = res.rows.length;
  }

  const snapshot = {
    formatVersion: 2,
    createdAt: new Date().toISOString(),
    pgVersion: inspection.pgVersion,
    databaseName: inspection.databaseName,
    sequences: inspection.sequences,
    foreignKeys: inspection.foreignKeys,
    primaryKeysByTable: inspection.primaryKeysByTable,
    tables,
    counts,
    checksumSha256: computeBackupChecksum(tables)
  };

  fs.writeFileSync(outPath, JSON.stringify(snapshot, null, 2), 'utf8');

  const reloaded = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  const verification = verifyBackupSnapshotIntegrity(reloaded);
  if (!verification.valid) {
    throw new Error(`Source backup verification failed: ${verification.errors.join('; ')}`);
  }

  return { outPath, inspection, verification };
}

async function runVerificationSuite(
  targetPool: pg.Pool,
  sourcePool?: pg.Pool
) {
  const targetExec = createPgExecutor(targetPool);
  const targetInspection = await inspectPostgresSchemaAndCounts(targetPool);
  const selectErrors: Array<{ table: string; error: string }> = [];

  for (const tbl of targetInspection.tables) {
    try {
      await targetPool.query(`SELECT * FROM "public".${quoteIdent(tbl)} LIMIT 1`);
    } catch (err: any) {
      selectErrors.push({ table: tbl, error: String(err?.message || err) });
    }
  }

  // Safe rolled-back write test inside explicit transaction (zero production mutations)
  let txWriteRollbackOk = false;
  const txClient = await targetPool.connect();
  try {
    await txClient.query('BEGIN');
    const testId = `MIG_VERIFY_${Date.now()}`;
    await txClient.query(
      `INSERT INTO settings (key, value, updated_at, updated_by)
       VALUES ($1, $2, NOW(), 'migration_verifier')
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [testId, 'verify_ok']
    );
    const chk = await txClient.query(`SELECT value FROM settings WHERE key = $1`, [testId]);
    if (chk.rows?.[0]?.value !== 'verify_ok') {
      throw new Error('Rolled-back write verification could not read inserted value.');
    }
    await txClient.query('ROLLBACK');
    txWriteRollbackOk = true;
  } catch (err) {
    await txClient.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    txClient.release();
  }

  // Foreign key orphan audit on core parent-child relations
  const fkResults = await runPreMigrationOrphanChecks(targetExec);
  const duplicateAudits = await auditCoreTableDuplicates(targetPool);
  const pgTrgmStatus = await checkExtensionAvailability(targetPool, 'pg_trgm');
  const compatibilityAudit = auditPostgres19AndLayerbaseCompatibility(targetInspection);

  let countComparison: ReturnType<typeof compareSourceAndTargetCounts> | null = null;
  let schemaParity: {
    missingTablesOnTarget: string[];
    indexesSource: number;
    indexesTarget: number;
    triggersSource: number;
    triggersTarget: number;
    functionsSource: number;
    functionsTarget: number;
    sequencesSource: number;
    sequencesTarget: number;
  } | null = null;

  if (sourcePool) {
    const sourceInspection = await inspectPostgresSchemaAndCounts(sourcePool);
    countComparison = compareSourceAndTargetCounts(
      sourceInspection.rowCounts,
      targetInspection.rowCounts
    );
    const targetTableSet = new Set(targetInspection.tables);
    schemaParity = {
      missingTablesOnTarget: sourceInspection.tables.filter((t) => !targetTableSet.has(t)),
      indexesSource: sourceInspection.indexesCount,
      indexesTarget: targetInspection.indexesCount,
      triggersSource: sourceInspection.triggers.length,
      triggersTarget: targetInspection.triggers.length,
      functionsSource: sourceInspection.functions.length,
      functionsTarget: targetInspection.functions.length,
      sequencesSource: sourceInspection.sequences.length,
      sequencesTarget: targetInspection.sequences.length
    };
  }

  return {
    targetPgVersion: targetInspection.pgVersion,
    targetTablesCount: targetInspection.tables.length,
    targetTotalRows: targetInspection.totalRows,
    rowCounts: targetInspection.rowCounts,
    selectErrors,
    txWriteRollbackOk,
    fkResults,
    duplicateAudits,
    pgTrgmStatus,
    compatibilityAudit,
    schemaParity,
    countComparison
  };
}

async function main() {
  const args = parseCliArgs(process.argv);

  if (args.mode === 'inspect-source') {
    if (!args.sourceUrl) {
      throw new Error('SOURCE_DATABASE_URL (or --source) is required for --inspect-source.');
    }
    const sourcePool = new Pool(buildPgPoolConfig(args.sourceUrl, { maxPoolSize: 2, queryTimeoutMs: 60000 }));
    try {
      const report = await inspectPostgresSchemaAndCounts(sourcePool);
      const compatibility = auditPostgres19AndLayerbaseCompatibility(report);
      console.log(JSON.stringify({
        mode: 'inspect-source',
        source: maskUrl(args.sourceUrl),
        pgVersion: report.pgVersion,
        databaseName: report.databaseName,
        tablesCount: report.tables.length,
        indexesCount: report.indexesCount,
        extensionsCount: report.extensions.length,
        triggersCount: report.triggers.length,
        functionsCount: report.functions.length,
        constraintsCount: report.constraints.length,
        foreignKeysCount: report.foreignKeys.length,
        sequencesCount: report.sequences.length,
        totalRows: report.totalRows,
        rowCounts: report.rowCounts,
        compatibility
      }, null, 2));
    } finally {
      await sourcePool.end().catch(() => undefined);
    }
    return;
  }

  if (args.mode === 'audit' || args.mode === 'dry-run') {
    if (!args.sourceUrl) {
      throw new Error('SOURCE_DATABASE_URL (or --source) is required for --audit / --dry-run.');
    }
    const sourcePool = new Pool(buildPgPoolConfig(args.sourceUrl, { maxPoolSize: 2, queryTimeoutMs: 60000 }));
    const targetPool = args.targetUrl && args.targetUrl !== args.sourceUrl
      ? new Pool(buildPgPoolConfig(args.targetUrl, { maxPoolSize: 2, queryTimeoutMs: 60000 }))
      : undefined;
    try {
      const sourceReport = await inspectPostgresSchemaAndCounts(sourcePool);
      const sourceCompat = auditPostgres19AndLayerbaseCompatibility(sourceReport);
      const sourceOrphans = await runPreMigrationOrphanChecks(sourcePool);
      const sourceDuplicates = await auditCoreTableDuplicates(sourcePool);
      const orderedTables = computeTableTopologicalOrder(
        sourceReport.tables,
        sourceReport.foreignKeys
      );
      const targetReport = targetPool ? await inspectPostgresSchemaAndCounts(targetPool) : null;
      const targetTrgm = targetPool ? await checkExtensionAvailability(targetPool, 'pg_trgm') : null;

      console.log(JSON.stringify({
        mode: args.mode,
        readOnly: true,
        source: maskUrl(args.sourceUrl),
        target: args.targetUrl && targetPool ? maskUrl(args.targetUrl) : null,
        sourcePgVersion: sourceReport.pgVersion,
        targetPgVersion: targetReport?.pgVersion || null,
        compatibilityAudit: sourceCompat,
        extensions: sourceReport.extensions,
        triggersCount: sourceReport.triggers.length,
        functionsCount: sourceReport.functions.length,
        constraintsCount: sourceReport.constraints.length,
        indexesCount: sourceReport.indexesCount,
        sequencesCount: sourceReport.sequences.length,
        orderedTables,
        totalRowsToCopy: sourceReport.totalRows,
        rowCounts: sourceReport.rowCounts,
        sourceOrphans,
        sourceDuplicates,
        targetPgTrgm: targetTrgm
      }, null, 2));

      const hasDuplicates = sourceDuplicates.some((d) => d.duplicateCount > 0);
      if (!sourceCompat.compatible || hasDuplicates) {
        process.exitCode = 1;
      }
    } finally {
      await sourcePool.end().catch(() => undefined);
      if (targetPool) await targetPool.end().catch(() => undefined);
    }
    return;
  }

  if (args.mode === 'backup-source') {
    if (!args.sourceUrl) {
      throw new Error('SOURCE_DATABASE_URL (or --source) is required for --backup-source.');
    }
    const sourcePool = new Pool(buildPgPoolConfig(args.sourceUrl, { maxPoolSize: 2, queryTimeoutMs: 60000 }));
    try {
      const res = await createAndVerifySourceBackup(sourcePool, path.resolve(process.cwd(), 'backups'));
      console.log(JSON.stringify({
        mode: 'backup-source',
        source: maskUrl(args.sourceUrl),
        backupPath: res.outPath,
        verification: res.verification,
        rowCounts: res.inspection.rowCounts
      }, null, 2));
    } finally {
      await sourcePool.end().catch(() => undefined);
    }
    return;
  }

  if (args.mode === 'verify') {
    if (!args.targetUrl) {
      throw new Error('TARGET_DATABASE_URL or DATABASE_URL (or --target) is required for --verify.');
    }
    const targetPool = new Pool(buildPgPoolConfig(args.targetUrl, { maxPoolSize: 2, queryTimeoutMs: 60000 }));
    const sourcePool = args.sourceUrl
      ? new Pool(buildPgPoolConfig(args.sourceUrl, { maxPoolSize: 2, queryTimeoutMs: 60000 }))
      : undefined;
    try {
      const verification = await runVerificationSuite(targetPool, sourcePool);
      console.log(JSON.stringify({
        mode: 'verify',
        target: maskUrl(args.targetUrl),
        source: args.sourceUrl ? maskUrl(args.sourceUrl) : null,
        ...verification
      }, null, 2));
      if (verification.selectErrors.length > 0 || (verification.countComparison && !verification.countComparison.allMatched)) {
        process.exitCode = 1;
      }
    } finally {
      await targetPool.end().catch(() => undefined);
      if (sourcePool) await sourcePool.end().catch(() => undefined);
    }
    return;
  }

  // --migrate mode
  if (!args.sourceUrl || !args.targetUrl) {
    throw new Error('Both SOURCE_DATABASE_URL (--source) and TARGET_DATABASE_URL / DATABASE_URL (--target) are required for --migrate.');
  }
  if (args.sourceUrl === args.targetUrl) {
    throw new Error('SOURCE_DATABASE_URL and TARGET_DATABASE_URL must point to different databases.');
  }

  const sourcePool = new Pool(buildPgPoolConfig(args.sourceUrl, { maxPoolSize: 2, queryTimeoutMs: 60000 }));
  const targetPool = new Pool(buildPgPoolConfig(args.targetUrl, { maxPoolSize: 2, queryTimeoutMs: 60000 }));

  try {
    // 1. Mandatory pre-migration verified backup of source
    const backup = await createAndVerifySourceBackup(sourcePool, path.resolve(process.cwd(), 'backups'));
    const snapshot = JSON.parse(fs.readFileSync(backup.outPath, 'utf8'));

    // 2. Apply schema cleanly on target (non-destructive CREATE IF NOT EXISTS / migrations)
    const trgmPreCheck = await checkExtensionAvailability(targetPool, 'pg_trgm');
    if (!trgmPreCheck.installed && trgmPreCheck.available) {
      await targetPool.query(`CREATE EXTENSION IF NOT EXISTS pg_trgm`).catch(() => undefined);
    }
    const targetExec = createPgExecutor(targetPool);
    await ensureSchemaInitialized(targetExec);
    const targetInspectionBefore = await inspectPostgresSchemaAndCounts(targetPool);

    // 3. Migrate tables in topological FK order (never DROP/TRUNCATE, preserve all IDs)
    const orderedTables = computeTableTopologicalOrder(
      backup.inspection.tables,
      backup.inspection.foreignKeys
    );

    const migrationStats: Record<string, { sourceRows: number; insertedBatches: number }> = {};
    const stableEncryptionKey = String(process.env.RG_ENCRYPTION_KEY || process.env.DB_GATEWAY_HMAC_SECRET || '').trim();
    const shouldReEncryptSettings = !stableEncryptionKey;

    await targetExec.withTransaction(async (tx) => {
      for (const tbl of orderedTables) {
        const srcRows = Array.isArray(snapshot.tables[tbl]) ? snapshot.tables[tbl] : [];
        migrationStats[tbl] = { sourceRows: srcRows.length, insertedBatches: 0 };
        if (srcRows.length === 0) continue;

        const targetCols = targetInspectionBefore.columnsByTable[tbl];
        if (!targetCols || targetCols.length === 0) {
          throw new Error(`Target database is missing table "${tbl}". Apply schema before migrating data.`);
        }

        const srcColNames = new Set((backup.inspection.columnsByTable[tbl] || []).map((c) => c.columnName));
        const commonCols = targetCols.filter((c) => srcColNames.has(c.columnName));
        if (commonCols.length === 0) continue;

        // Re-encrypt encrypted settings if RG_ENCRYPTION_KEY was not explicitly set (previously derived from source DATABASE_URL)
        const preparedRows = srcRows.map((row: Record<string, any>) => {
          if (tbl === 'settings' && shouldReEncryptSettings && (row.key === 'rg_token_enc' || row.key === 'sync_api_secret_enc')) {
            const plain = decryptWithSeed(String(row.value || ''), args.sourceUrl);
            if (plain) {
              return { ...row, value: encryptWithSeed(plain, args.targetUrl) };
            }
          }
          return row;
        });

        const pkCols = targetInspectionBefore.primaryKeysByTable[tbl] || [];
        for (let i = 0; i < preparedRows.length; i += args.batchSize) {
          const chunk = preparedRows.slice(i, i + args.batchSize);
          const { sql, params } = buildSafeBatchInsertSql(tbl, commonCols, chunk, pkCols);
          if (sql) {
            await tx.query(sql, params);
            migrationStats[tbl].insertedBatches += 1;
          }
        }
      }

      // 4. Sync sequences on target so future inserts never collide
      for (const seq of targetInspectionBefore.sequences) {
        if (!seq.tableName || !seq.columnName) continue;
        await tx.query(
          `SELECT setval($1::regclass, COALESCE((SELECT MAX(${quoteIdent(seq.columnName)}) FROM "public".${quoteIdent(seq.tableName)}), 1), COALESCE((SELECT COUNT(*) > 0 FROM "public".${quoteIdent(seq.tableName)}), false))`,
          [`public.${seq.sequenceName}`]
        );
      }
    });

    // 5. Post-migration verification (counts, SELECTs, FK check, rolled-back write check)
    const verification = await runVerificationSuite(targetPool, sourcePool);

    console.log(JSON.stringify({
      mode: 'migrate',
      source: maskUrl(args.sourceUrl),
      target: maskUrl(args.targetUrl),
      backupPath: backup.outPath,
      backupChecksum: backup.verification,
      orderedTablesCount: orderedTables.length,
      migrationStats,
      verification
    }, null, 2));

    if (verification.selectErrors.length > 0 || (verification.countComparison && !verification.countComparison.allMatched)) {
      process.exitCode = 1;
    }
  } finally {
    await sourcePool.end().catch(() => undefined);
    await targetPool.end().catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error('PostgreSQL migration tool failed:', err?.message || err);
    process.exit(1);
  });
}
