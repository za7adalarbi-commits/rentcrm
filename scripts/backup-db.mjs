import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

const { Pool } = pg;

function sanitizeConnStr(rawUrl) {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    for (const k of Array.from(parsed.searchParams.keys())) {
      if (['statement_timeout', 'lock_timeout', 'idle_in_transaction_session_timeout'].includes(k.toLowerCase())) {
        parsed.searchParams.delete(k);
      }
    }
    const opts = parsed.searchParams.get('options');
    if (opts) {
      const cleaned = opts
        .replace(/(?:^|\s+)(?:-c\s*|--)(?:statement_timeout|lock_timeout|idle_in_transaction_session_timeout)(?:\s*=\s*|\s+)\S+/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (cleaned) parsed.searchParams.set('options', cleaned);
      else parsed.searchParams.delete('options');
    }
    return parsed.toString();
  } catch {
    return clean;
  }
}

function shouldUseSsl(connStr) {
  const lower = String(connStr || '').toLowerCase();
  if (lower.includes('sslmode=disable') || process.env.PGSSLMODE === 'disable') return false;
  if (lower.includes('localhost') || lower.includes('127.0.0.1')) return lower.includes('sslmode=require');
  return true;
}

function quoteIdent(ident) {
  return `"${String(ident || '').replace(/"/g, '""')}"`;
}

function computeTablesSha256(tablesObj) {
  const canonical = {};
  for (const key of Object.keys(tablesObj || {}).sort()) {
    canonical[key] = Array.isArray(tablesObj[key]) ? tablesObj[key] : [];
  }
  return crypto.createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

export function verifyBackupFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || !parsed.tables || !parsed.counts) {
    throw new Error('Backup file is missing required tables or counts metadata.');
  }
  for (const [tbl, expected] of Object.entries(parsed.counts)) {
    const rows = parsed.tables[tbl];
    if (!Array.isArray(rows) || rows.length !== Number(expected)) {
      throw new Error(`Backup verification failed for table "${tbl}": expected ${expected}, got ${Array.isArray(rows) ? rows.length : 'non-array'}.`);
    }
  }
  if (parsed.checksumSha256) {
    const actual = computeTablesSha256(parsed.tables);
    if (actual !== parsed.checksumSha256) {
      throw new Error(`Backup SHA-256 checksum mismatch (${actual} !== ${parsed.checksumSha256}).`);
    }
  }
  return {
    verified: true,
    tablesCount: Object.keys(parsed.counts).length,
    totalRows: Object.values(parsed.counts).reduce((sum, n) => sum + Number(n || 0), 0),
    checksumSha256: parsed.checksumSha256 || null
  };
}

export async function runDatabaseBackup({
  outDir = path.resolve(process.cwd(), 'backups'),
  prefix = 'backup',
  connectionString: overrideConnectionString = '',
  verify = true
} = {}) {
  const connectionString = sanitizeConnStr(
    overrideConnectionString || process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.NEON_DATABASE_URL || ''
  );
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set in environment variables.');
  }

  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outPath = path.join(outDir, `${prefix}-${stamp}.json`);

  const pool = new Pool({
    connectionString,
    ssl: shouldUseSsl(connectionString) ? { rejectUnauthorized: false } : undefined,
    max: 2,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 15000,
    query_timeout: 60000,
    allowExitOnIdle: true
  });

  try {
    const tblRes = await pool.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       ORDER BY table_name ASC`
    );
    const tablesList = (tblRes.rows || []).map((r) => String(r.table_name));

    let sequences = [];
    try {
      const seqRes = await pool.query(
        `SELECT s.sequencename AS sequence_name, d.refobjid::regclass::text AS table_name, a.attname AS column_name, s.last_value
         FROM pg_sequences s
         JOIN pg_class sc ON sc.relname = s.sequencename AND sc.relnamespace = 'public'::regnamespace
         LEFT JOIN pg_depend d ON d.objid = sc.oid AND d.deptype IN ('a', 'i')
         LEFT JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
         WHERE s.schemaname = 'public'
         ORDER BY s.sequencename ASC`
      );
      sequences = seqRes.rows || [];
    } catch {
      sequences = [];
    }

    const snapshot = {
      formatVersion: 2,
      createdAt: new Date().toISOString(),
      tables: {},
      counts: {},
      sequences,
      checksumSha256: ''
    };

    for (const table of tablesList) {
      const res = await pool.query(`SELECT * FROM "public".${quoteIdent(table)}`);
      snapshot.tables[table] = res.rows;
      snapshot.counts[table] = res.rows.length;
    }
    snapshot.checksumSha256 = computeTablesSha256(snapshot.tables);

    fs.writeFileSync(outPath, JSON.stringify(snapshot, null, 2), 'utf8');

    let verification = null;
    if (verify) {
      verification = verifyBackupFile(outPath);
    }

    return {
      outPath,
      counts: snapshot.counts,
      checksumSha256: snapshot.checksumSha256,
      verified: Boolean(verification?.verified),
      tablesCount: tablesList.length,
      totalRows: Object.values(snapshot.counts).reduce((sum, n) => sum + Number(n || 0), 0)
    };
  } finally {
    await pool.end().catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const verifyFlag = process.argv.includes('--verify') || !process.argv.includes('--no-verify');
  const prefixArgIdx = process.argv.indexOf('--prefix');
  const prefix = prefixArgIdx !== -1 && process.argv[prefixArgIdx + 1] ? process.argv[prefixArgIdx + 1] : 'backup';
  runDatabaseBackup({ prefix, verify: verifyFlag })
    .then(({ outPath, counts, tablesCount, totalRows, checksumSha256, verified }) => {
      console.log(`Database backup created successfully at: ${outPath}`);
      console.log(`Tables: ${tablesCount}, Total rows: ${totalRows}, Verified: ${verified}, SHA-256: ${checksumSha256}`);
      console.log('Row counts:', JSON.stringify(counts, null, 2));
    })
    .catch((err) => {
      console.error('Backup failed:', err.message || err);
      process.exit(1);
    });
}

