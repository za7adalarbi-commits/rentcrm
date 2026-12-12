import 'dotenv/config';
import {
  closePool,
  createPgExecutor,
  ensureSchemaInitialized,
  resetSchemaInitFlagForTesting,
  runBoundedPromises
} from '../backend/db.js';
import { diffSchemaManifest, parseSchemaManifestFromSql } from '../backend/healthCenter.js';
import { redactSensitiveText } from '../backend/logger.js';
import { SCHEMA_SQL } from '../backend/schemaSql.js';
import {
  decryptServerSecretWithMeta,
  getRgTokenDiagnostics,
  getSyncSecretDiagnostics,
  reencryptStoredSecrets
} from '../backend/serverConfig.js';

function parseArgs(argv: string[]) {
  const reencrypt = argv.includes('--reencrypt');
  const legacySeeds: string[] = [];
  for (const arg of argv) {
    if (arg.startsWith('--legacy-seed=')) {
      const val = arg.slice('--legacy-seed='.length).trim();
      if (val) legacySeeds.push(val);
    }
  }
  return { reencrypt, legacySeeds };
}

async function main() {
  const { reencrypt, legacySeeds } = parseArgs(process.argv.slice(2));
  const exec = createPgExecutor();

  try {
    resetSchemaInitFlagForTesting();
    await ensureSchemaInitialized(exec);

    const manifest = parseSchemaManifestFromSql(SCHEMA_SQL);
    const [tblQ, colQ, conQ, fkQ, idxQ, migQ, trigQ] = await runBoundedPromises([
      () => exec.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`
      ),
      () => exec.query<{ table_name: string; column_name: string; data_type: string; is_nullable: string }>(
        `SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, ordinal_position`
      ),
      () => exec.query<{ table_name: string; constraint_name: string; constraint_type: string }>(
        `SELECT table_name, constraint_name, constraint_type FROM information_schema.table_constraints WHERE table_schema = 'public' ORDER BY table_name, constraint_name`
      ),
      () => exec.query<{ table_name: string; constraint_name: string; delete_rule: string; convalidated: boolean }>(
        `SELECT tc.table_name, tc.constraint_name, rc.delete_rule, pgc.convalidated
         FROM information_schema.table_constraints tc
         JOIN information_schema.referential_constraints rc
           ON rc.constraint_schema = tc.constraint_schema
          AND rc.constraint_name = tc.constraint_name
         LEFT JOIN pg_constraint pgc
           ON pgc.conname = tc.constraint_name
          AND pgc.connamespace = 'public'::regnamespace
         WHERE tc.table_schema = 'public' AND tc.constraint_type = 'FOREIGN KEY'`
      ),
      () => exec.query<{ tablename: string; indexname: string }>(
        `SELECT tablename, indexname FROM pg_indexes WHERE schemaname = 'public' ORDER BY tablename, indexname`
      ),
      () => exec.query<{ id: string; description: string; applied_at: any }>(
        `SELECT id, description, applied_at FROM schema_migrations ORDER BY applied_at ASC`
      ),
      () => exec.query<{ table_name: string; trigger_name: string }>(
        `SELECT event_object_table AS table_name, trigger_name FROM information_schema.triggers WHERE trigger_schema = 'public'`
      ).catch(() => ({ rows: [] as Array<{ table_name: string; trigger_name: string }> }))
    ], 3);

    const diff = diffSchemaManifest(
      manifest,
      tblQ.rows.map((r) => r.table_name),
      colQ.rows,
      conQ.rows,
      idxQ.rows,
      migQ.rows,
      fkQ.rows,
      trigQ.rows
    );

    let rotationResult: Awaited<ReturnType<typeof reencryptStoredSecrets>> | null = null;
    if (reencrypt) {
      rotationResult = await reencryptStoredSecrets(exec, {
        legacySeeds,
        updatedBy: 'CLI_DB_REPAIR'
      });
    }

    const encRows = await exec.query<{ key: string; value: string }>(
      `SELECT key, value FROM settings WHERE key IN ('rg_token_enc', 'sync_api_secret_enc')`
    );
    const encryptionAudit: Record<string, { present: boolean; isEncrypted: boolean; decrypts: boolean; usedPrimaryKey: boolean; usedFallbackSeed: boolean }> = {};
    for (const row of encRows.rows) {
      const meta = decryptServerSecretWithMeta(row.value, legacySeeds);
      encryptionAudit[row.key] = {
        present: Boolean(row.value),
        isEncrypted: meta.isEncrypted,
        decrypts: Boolean(meta.value),
        usedPrimaryKey: meta.usedPrimaryKey,
        usedFallbackSeed: meta.usedFallbackSeed
      };
    }

    const [rgDiag, syncDiag] = await runBoundedPromises([
      () => getRgTokenDiagnostics(exec),
      () => getSyncSecretDiagnostics(exec)
    ], 2);

    console.log(
      JSON.stringify(
        {
          schemaIntegrity: {
            status: diff.status,
            totalTables: diff.totalTables,
            expectedTables: diff.expectedTables,
            missingTables: diff.missingTables,
            missingColumns: diff.missingColumns,
            extraColumns: diff.extraColumns,
            typeMismatches: diff.typeMismatches,
            missingIndexes: diff.missingIndexes,
            missingTriggers: diff.missingTriggers,
            constraintMismatches: diff.constraintMismatches,
            pendingMigrations: diff.pendingMigrations,
            appliedMigrationsCount: diff.appliedMigrationsCount
          },
          encryption: {
            hasRgEncryptionKey: Boolean(String(process.env.RG_ENCRYPTION_KEY || '').trim()),
            audit: encryptionAudit,
            rotationResult,
            rgTokenConfigured: rgDiag.configured,
            rgTokenSource: rgDiag.source,
            syncSecretConfigured: syncDiag.configured,
            syncSecretSource: syncDiag.source,
            syncDbDecryptFailed: syncDiag.dbDecryptFailed
          }
        },
        null,
        2
      )
    );

    if (diff.status === 'critical') {
      process.exitCode = 1;
    }
  } finally {
    await closePool().catch(() => undefined);
  }
}

main().catch((err) => {
  console.error('DB repair error:', redactSensitiveText(err?.message || String(err)));
  process.exit(1);
});
