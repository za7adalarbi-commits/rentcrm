import fs from 'node:fs';
import path from 'node:path';
import type { DbExecutor } from './db.js';

export type SchemaColumnMap = Record<string, Set<string>>;

export interface SchemaMismatch {
  file: string;
  table: string;
  column: string;
  alias?: string;
  snippet: string;
}

const RESERVED_SQL_ALIASES = new Set([
  'where', 'on', 'inner', 'left', 'right', 'full', 'cross', 'join', 'order',
  'group', 'having', 'limit', 'offset', 'union', 'set', 'values', 'returning',
  'select', 'and', 'or', 'lateral', 'as', 'from', 'using', 'natural'
]);

const SYSTEM_SCHEMA_NAMES = new Set([
  'pg_stat_activity', 'information_schema', 'pg_class', 'pg_namespace',
  'pg_indexes', 'pg_tables', 'pg_constraint', 'pg_policies', 'pg_roles',
  'pg_publication', 'pg_publication_tables', 'excluded', 'public', 'auth', 'storage'
]);

export function parseCanonicalSchema(rootDir: string = process.cwd()): SchemaColumnMap {
  const parts: string[] = [];
  const schemaPath = path.join(rootDir, 'database', 'schema.sql');
  if (fs.existsSync(schemaPath)) {
    parts.push(fs.readFileSync(schemaPath, 'utf8'));
  }
  const migDir = path.join(rootDir, 'supabase', 'migrations');
  if (fs.existsSync(migDir)) {
    for (const f of fs.readdirSync(migDir).sort()) {
      if (f.endsWith('.sql')) {
        parts.push(fs.readFileSync(path.join(migDir, f), 'utf8'));
      }
    }
  }
  const schemaSqlTs = path.join(rootDir, 'backend', 'schemaSql.ts');
  if (fs.existsSync(schemaSqlTs)) {
    parts.push(fs.readFileSync(schemaSqlTs, 'utf8'));
  }
  const dbTs = path.join(rootDir, 'backend', 'db.ts');
  if (fs.existsSync(dbTs)) {
    const dbText = fs.readFileSync(dbTs, 'utf8');
    parts.push(
      dbText
        .split('\n')
        .filter((l) => /ALTER\s+TABLE|CREATE\s+TABLE/i.test(l))
        .join('\n')
    );
  }

  const combined = parts.join('\n');
  const tables: SchemaColumnMap = {};
  const ensure = (name: string) => {
    const key = name.toLowerCase();
    if (!tables[key]) tables[key] = new Set<string>();
    return tables[key];
  };

  const createRe = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?([a-z_][a-z0-9_]*)\s*\(([\s\S]*?)\);/gi;
  let m: RegExpExecArray | null;
  while ((m = createRe.exec(combined)) !== null) {
    const cols = ensure(m[1]);
    const body = m[2].replace(/\\n/g, '\n');
    for (const rawLine of body.split('\n')) {
      const line = rawLine.replace(/--.*$/, '').trim();
      if (!line || /^(CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK|EXCLUDE)\b/i.test(line)) continue;
      const cm = /^"?([a-z_][a-z0-9_]*)"?\s+[A-Z]/i.exec(line);
      if (cm) cols.add(cm[1].toLowerCase());
    }
  }

  const alterRe = /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:public\.)?([a-z_][a-z0-9_]*)\s+ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([a-z_][a-z0-9_]*)"?/gi;
  while ((m = alterRe.exec(combined)) !== null) {
    ensure(m[1]).add(m[2].toLowerCase());
  }

  return tables;
}

export function scanSqlChunkForAliasMismatches(
  sqlChunk: string,
  tables: SchemaColumnMap,
  fileLabel: string
): SchemaMismatch[] {
  const mismatches: SchemaMismatch[] = [];
  if (!/\bSELECT\b/i.test(sqlChunk) || !/\bFROM\b/i.test(sqlChunk)) return mismatches;
  const cleaned = sqlChunk.replace(/\$\{[^}]*\}/g, ' _EXPR_ ').replace(/--[^\n]*/g, '');
  const aliasMap: Record<string, string> = {};
  const fromRe = /\b(?:FROM|JOIN)\s+(?:public\.)?([a-z_][a-z0-9_]*)\s+(?:AS\s+)?([a-z_][a-z0-9_]*)\b/gi;
  let fm: RegExpExecArray | null;
  while ((fm = fromRe.exec(cleaned)) !== null) {
    const tbl = fm[1].toLowerCase();
    const alias = fm[2].toLowerCase();
    if (tables[tbl] && !RESERVED_SQL_ALIASES.has(alias)) {
      aliasMap[alias] = tbl;
    }
  }

  const refRe = /\b([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\b/gi;
  let rm: RegExpExecArray | null;
  while ((rm = refRe.exec(cleaned)) !== null) {
    const alias = rm[1].toLowerCase();
    const col = rm[2].toLowerCase();
    if (col === '*' || SYSTEM_SCHEMA_NAMES.has(alias)) continue;
    const tbl = aliasMap[alias];
    if (!tbl) continue;
    if (!tables[tbl].has(col)) {
      mismatches.push({
        file: fileLabel,
        table: tbl,
        column: col,
        alias,
        snippet: cleaned.slice(Math.max(0, rm.index - 24), rm.index + 40).replace(/\s+/g, ' ').trim()
      });
    }
  }
  return mismatches;
}

export function auditBackendQueriesAgainstSchema(rootDir: string = process.cwd()): {
  tableCount: number;
  mismatches: SchemaMismatch[];
} {
  const tables = parseCanonicalSchema(rootDir);
  const backendDir = path.join(rootDir, 'backend');
  const mismatches: SchemaMismatch[] = [];
  const seen = new Set<string>();

  if (fs.existsSync(backendDir)) {
    for (const file of fs.readdirSync(backendDir).sort()) {
      if (!file.endsWith('.ts') || file === 'schemaSql.ts' || file === 'schemaValidator.ts') continue;
      const content = fs.readFileSync(path.join(backendDir, file), 'utf8');
      const chunks = content.match(/`[\s\S]*?`/g) || [];
      for (const chunk of chunks) {
        for (const item of scanSqlChunkForAliasMismatches(chunk, tables, `backend/${file}`)) {
          const key = `${item.file}:${item.table}.${item.column}`;
          if (!seen.has(key)) {
            seen.add(key);
            mismatches.push(item);
          }
        }
      }
    }
  }

  return {
    tableCount: Object.keys(tables).length,
    mismatches
  };
}

export function auditBackendInsertUpdateAgainstSchema(rootDir: string = process.cwd()): {
  tableCount: number;
  mismatches: SchemaMismatch[];
} {
  const tables = parseCanonicalSchema(rootDir);
  const backendDir = path.join(rootDir, 'backend');
  const mismatches: SchemaMismatch[] = [];
  const seen = new Set<string>();

  if (fs.existsSync(backendDir)) {
    for (const file of fs.readdirSync(backendDir).sort()) {
      if (!file.endsWith('.ts') || file === 'schemaSql.ts' || file === 'schemaValidator.ts') continue;
      const content = fs.readFileSync(path.join(backendDir, file), 'utf8');
      const insRe = /INSERT\s+INTO\s+(?:public\.)?([a-z_][a-z0-9_]*)\s*\(([^)]+)\)/gi;
      let m: RegExpExecArray | null;
      while ((m = insRe.exec(content)) !== null) {
        const tbl = m[1].toLowerCase();
        if (!tables[tbl]) continue;
        for (const raw of m[2].split(',')) {
          const col = raw.replace(/["\s]/g, '').toLowerCase();
          if (!col || !/^[a-z_][a-z0-9_]*$/.test(col)) continue;
          if (!tables[tbl].has(col)) {
            const key = `backend/${file}:INSERT:${tbl}.${col}`;
            if (!seen.has(key)) {
              seen.add(key);
              mismatches.push({ file: `backend/${file}`, table: tbl, column: col, snippet: `INSERT INTO ${tbl} (... ${col} ...)` });
            }
          }
        }
      }
      const updRe = /UPDATE\s+(?:public\.)?([a-z_][a-z0-9_]*)\s+SET\s+([\s\S]*?)(?:\bWHERE\b|\bRETURNING\b|`;)/gi;
      while ((m = updRe.exec(content)) !== null) {
        const tbl = m[1].toLowerCase();
        if (!tables[tbl]) continue;
        const setPart = m[2].replace(/\$\{[^}]*\}/g, '');
        for (const seg of setPart.split(',')) {
          const sm = /^\s*"?([a-z_][a-z0-9_]*)"?\s*=/i.exec(seg);
          if (sm) {
            const col = sm[1].toLowerCase();
            if (!tables[tbl].has(col)) {
              const key = `backend/${file}:UPDATE:${tbl}.${col}`;
              if (!seen.has(key)) {
                seen.add(key);
                mismatches.push({ file: `backend/${file}`, table: tbl, column: col, snippet: `UPDATE ${tbl} SET ${col} = ...` });
              }
            }
          }
        }
      }
    }
  }

  return {
    tableCount: Object.keys(tables).length,
    mismatches
  };
}

export async function validateLiveDatabaseColumns(
  executor: DbExecutor,
  requiredColumns: Record<string, string[]>
): Promise<{ ok: boolean; missing: Array<{ table: string; column: string }> }> {
  const tableNames = Object.keys(requiredColumns);
  if (!tableNames.length) return { ok: true, missing: [] };
  const res = await executor.query<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name
       FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = ANY($1::text[])`,
    [tableNames]
  );
  const liveMap: Record<string, Set<string>> = {};
  for (const row of res.rows || []) {
    const t = String(row.table_name || '').toLowerCase();
    const c = String(row.column_name || '').toLowerCase();
    if (!liveMap[t]) liveMap[t] = new Set<string>();
    liveMap[t].add(c);
  }
  const missing: Array<{ table: string; column: string }> = [];
  for (const [tbl, cols] of Object.entries(requiredColumns)) {
    const liveCols = liveMap[tbl.toLowerCase()] || new Set<string>();
    for (const col of cols) {
      if (!liveCols.has(col.toLowerCase())) {
        missing.push({ table: tbl, column: col });
      }
    }
  }
  return { ok: missing.length === 0, missing };
}

export const CRITICAL_SCHEMA_CONTRACTS: Record<string, string[]> = {
  reservations: [
    'id', 'reservation_number', 'source_reservation_id', 'external_id', 'customer_name', 'customer_phone',
    'company_name', 'branch_name', 'deliver_branch_name', 'car_name', 'plate_number',
    'start_date', 'start_time', 'end_date', 'end_time', 'extended_until_date',
    'extended_until_time', 'internal_status', 'original_status_ar', 'original_status_code',
    'pickup_type_ar', 'return_type_ar', 'payment_status', 'total_amount', 'paid_amount',
    'created_workflow_state', 'has_problem', 'deleted_at'
  ],
  extensions: ['id', 'reservation_id', 'end_date', 'end_time', 'payment_status', 'is_accepted_and_paid'],
  sync_worker_state: ['id', 'status', 'is_syncing', 'locked_by', 'last_success_at', 'last_run_at', 'last_error'],
  workspace_drafts: ['id', 'user_id', 'draft_type', 'title', 'content', 'status', 'version', 'linked_reservation_number', 'is_pinned'],
  draft_reservations: ['id', 'draft_id', 'reservation_id', 'external_id', 'reservation_number', 'created_at']
};
