import crypto from 'node:crypto';
import type { DbClient } from './db.js';

export interface ColumnMeta {
  tableName: string;
  columnName: string;
  dataType: string;
  udtName: string;
  isNullable: boolean;
  ordinalPosition: number;
}

export interface ForeignKeyEdge {
  constraintName: string;
  tableName: string;
  columnNames: string[];
  refTableName: string;
  refColumnNames: string[];
  deleteRule: string;
}

export interface SequenceMeta {
  sequenceName: string;
  tableName: string;
  columnName: string;
  lastValue: string | number | null;
}

export interface DatabaseInspectionReport {
  pgVersion: string;
  databaseName: string;
  tables: string[];
  columnsByTable: Record<string, ColumnMeta[]>;
  primaryKeysByTable: Record<string, string[]>;
  foreignKeys: ForeignKeyEdge[];
  indexesCount: number;
  sequences: SequenceMeta[];
  rowCounts: Record<string, number>;
  totalRows: number;
}

export interface TableCountDiff {
  table: string;
  sourceCount: number;
  targetCount: number;
  delta: number;
  matched: boolean;
}

export function quoteIdent(ident: string): string {
  return `"${String(ident || '').replace(/"/g, '""')}"`;
}

export function computeTableTopologicalOrder(
  tables: string[],
  foreignKeys: Array<{ tableName: string; refTableName: string }>
): string[] {
  const uniqueTables = Array.from(
    new Set(tables.map((t) => String(t || '').trim().toLowerCase()).filter(Boolean))
  ).sort();
  const tableSet = new Set(uniqueTables);

  // Edge: parent (refTableName) -> child (tableName)
  const childrenByParent = new Map<string, Set<string>>();
  const inDegree = new Map<string, number>();

  for (const t of uniqueTables) {
    childrenByParent.set(t, new Set());
    inDegree.set(t, 0);
  }

  for (const fk of foreignKeys || []) {
    const child = String(fk.tableName || '').trim().toLowerCase();
    const parent = String(fk.refTableName || '').trim().toLowerCase();
    if (!child || !parent || child === parent) continue;
    if (!tableSet.has(child) || !tableSet.has(parent)) continue;
    const children = childrenByParent.get(parent)!;
    if (!children.has(child)) {
      children.add(child);
      inDegree.set(child, (inDegree.get(child) || 0) + 1);
    }
  }

  const queue = uniqueTables.filter((t) => (inDegree.get(t) || 0) === 0).sort();
  const ordered: string[] = [];

  while (queue.length > 0) {
    const curr = queue.shift()!;
    ordered.push(curr);
    const children = Array.from(childrenByParent.get(curr) || []).sort();
    for (const ch of children) {
      const nextDeg = (inDegree.get(ch) || 0) - 1;
      inDegree.set(ch, nextDeg);
      if (nextDeg === 0) {
        queue.push(ch);
        queue.sort();
      }
    }
  }

  // Deterministic fallback for any cyclic FK graphs
  if (ordered.length < uniqueTables.length) {
    for (const t of uniqueTables) {
      if (!ordered.includes(t)) {
        ordered.push(t);
      }
    }
  }

  return ordered;
}

export function formatPgColumnValue(val: unknown, col?: Pick<ColumnMeta, 'dataType' | 'udtName'>): unknown {
  if (val === null || val === undefined) return null;

  const dt = String(col?.dataType || '').toLowerCase();
  const udt = String(col?.udtName || '').toLowerCase();

  if (dt === 'jsonb' || dt === 'json' || udt === 'jsonb' || udt === 'json') {
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (!trimmed) return '{}';
      try {
        JSON.parse(trimmed);
        return trimmed;
      } catch {
        return JSON.stringify(val);
      }
    }
    return JSON.stringify(val);
  }

  if (val instanceof Date) {
    return val.toISOString();
  }

  if (dt.includes('array') || udt.startsWith('_')) {
    return Array.isArray(val) ? val : [val];
  }

  if (typeof val === 'object' && !Buffer.isBuffer(val)) {
    return JSON.stringify(val);
  }

  return val;
}

export function buildSafeBatchInsertSql(
  tableName: string,
  columns: ColumnMeta[],
  rows: Array<Record<string, any>>,
  conflictColumns: string[] = []
): { sql: string; params: any[] } {
  if (!columns.length || !rows.length) {
    return { sql: '', params: [] };
  }

  const colNamesSql = columns.map((c) => quoteIdent(c.columnName)).join(', ');
  const params: any[] = [];
  const tuplePlaceholders: string[] = [];

  for (const row of rows) {
    const rowPlaceholders: string[] = [];
    for (const col of columns) {
      params.push(formatPgColumnValue(row[col.columnName], col));
      const idx = params.length;
      const dt = col.dataType.toLowerCase();
      const udt = col.udtName.toLowerCase();
      if (dt === 'jsonb' || udt === 'jsonb') {
        rowPlaceholders.push(`$${idx}::jsonb`);
      } else if (dt === 'json' || udt === 'json') {
        rowPlaceholders.push(`$${idx}::json`);
      } else if (dt.includes('timestamp with time zone') || udt === 'timestamptz') {
        rowPlaceholders.push(`$${idx}::timestamptz`);
      } else if (dt.includes('timestamp without time zone') || udt === 'timestamp') {
        rowPlaceholders.push(`$${idx}::timestamp`);
      } else {
        rowPlaceholders.push(`$${idx}`);
      }
    }
    tuplePlaceholders.push(`(${rowPlaceholders.join(', ')})`);
  }

  const conflictClause =
    conflictColumns.length > 0
      ? `ON CONFLICT (${conflictColumns.map(quoteIdent).join(', ')}) DO NOTHING`
      : 'ON CONFLICT DO NOTHING';

  const sql = `INSERT INTO "public".${quoteIdent(tableName)} (${colNamesSql}) VALUES ${tuplePlaceholders.join(', ')} ${conflictClause}`;
  return { sql, params };
}

export function computeBackupChecksum(tablesData: Record<string, any[]>): string {
  const canonical: Record<string, any[]> = {};
  for (const key of Object.keys(tablesData || {}).sort()) {
    canonical[key] = Array.isArray(tablesData[key]) ? tablesData[key] : [];
  }
  return crypto.createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

export function verifyBackupSnapshotIntegrity(snapshot: {
  createdAt?: string;
  tables?: Record<string, any[]>;
  counts?: Record<string, number>;
  checksumSha256?: string;
}): { valid: boolean; errors: string[]; tableCount: number; totalRows: number } {
  const errors: string[] = [];
  if (!snapshot || typeof snapshot !== 'object') {
    return { valid: false, errors: ['Snapshot object is missing or invalid'], tableCount: 0, totalRows: 0 };
  }
  const tables = snapshot.tables && typeof snapshot.tables === 'object' ? snapshot.tables : null;
  const counts = snapshot.counts && typeof snapshot.counts === 'object' ? snapshot.counts : null;
  if (!tables || !counts) {
    return { valid: false, errors: ['Snapshot is missing tables or counts maps'], tableCount: 0, totalRows: 0 };
  }

  let totalRows = 0;
  const tableKeys = Object.keys(counts);
  for (const t of tableKeys) {
    const arr = tables[t];
    if (!Array.isArray(arr)) {
      errors.push(`Missing array for table "${t}"`);
      continue;
    }
    const expectedCount = Number(counts[t] || 0);
    if (arr.length !== expectedCount) {
      errors.push(`Row count mismatch on "${t}": expected ${expectedCount}, got ${arr.length}`);
    }
    totalRows += arr.length;
  }

  if (snapshot.checksumSha256) {
    const actualHash = computeBackupChecksum(tables);
    if (actualHash !== snapshot.checksumSha256) {
      errors.push(`SHA-256 checksum mismatch (expected ${snapshot.checksumSha256}, got ${actualHash})`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    tableCount: tableKeys.length,
    totalRows
  };
}

export function compareSourceAndTargetCounts(
  sourceCounts: Record<string, number>,
  targetCounts: Record<string, number>
): { allMatched: boolean; diffs: TableCountDiff[]; mismatches: TableCountDiff[] } {
  const allTables = Array.from(
    new Set([...Object.keys(sourceCounts || {}), ...Object.keys(targetCounts || {})])
  ).sort();

  const diffs: TableCountDiff[] = allTables.map((table) => {
    const sourceCount = Number(sourceCounts[table] || 0);
    const targetCount = Number(targetCounts[table] || 0);
    return {
      table,
      sourceCount,
      targetCount,
      delta: targetCount - sourceCount,
      matched: sourceCount === targetCount
    };
  });

  const mismatches = diffs.filter((d) => !d.matched);
  return {
    allMatched: mismatches.length === 0,
    diffs,
    mismatches
  };
}

export async function inspectPostgresSchemaAndCounts(client: DbClient): Promise<DatabaseInspectionReport> {
  const verRes = await client.query<{ ver: string; db: string }>(
    `SELECT version() AS ver, current_database() AS db`
  );
  const pgVersion = String(verRes.rows?.[0]?.ver || '');
  const databaseName = String(verRes.rows?.[0]?.db || '');

  const tblRes = await client.query<{ table_name: string }>(
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
     ORDER BY table_name ASC`
  );
  const tables = (tblRes.rows || []).map((r) => String(r.table_name));

  const colRes = await client.query<{
    table_name: string;
    column_name: string;
    data_type: string;
    udt_name: string;
    is_nullable: string;
    ordinal_position: number;
  }>(
    `SELECT table_name, column_name, data_type, udt_name, is_nullable, ordinal_position
     FROM information_schema.columns
     WHERE table_schema = 'public'
     ORDER BY table_name ASC, ordinal_position ASC`
  );

  const columnsByTable: Record<string, ColumnMeta[]> = {};
  for (const r of colRes.rows || []) {
    const tbl = String(r.table_name);
    if (!columnsByTable[tbl]) columnsByTable[tbl] = [];
    columnsByTable[tbl].push({
      tableName: tbl,
      columnName: String(r.column_name),
      dataType: String(r.data_type),
      udtName: String(r.udt_name || r.data_type),
      isNullable: String(r.is_nullable).toUpperCase() === 'YES',
      ordinalPosition: Number(r.ordinal_position || 0)
    });
  }

  const pkRes = await client.query<{ table_name: string; column_name: string }>(
    `SELECT tc.table_name, kcu.column_name
     FROM information_schema.table_constraints tc
     JOIN information_schema.key_column_usage kcu
       ON kcu.constraint_schema = tc.constraint_schema
      AND kcu.constraint_name = tc.constraint_name
      AND kcu.table_name = tc.table_name
     WHERE tc.table_schema = 'public' AND tc.constraint_type = 'PRIMARY KEY'
     ORDER BY tc.table_name ASC, kcu.ordinal_position ASC`
  );
  const primaryKeysByTable: Record<string, string[]> = {};
  for (const r of pkRes.rows || []) {
    const tbl = String(r.table_name);
    if (!primaryKeysByTable[tbl]) primaryKeysByTable[tbl] = [];
    primaryKeysByTable[tbl].push(String(r.column_name));
  }

  const fkRes = await client.query<{
    constraint_name: string;
    table_name: string;
    column_name: string;
    ref_table_name: string;
    ref_column_name: string;
    delete_rule: string;
  }>(
    `SELECT
       tc.constraint_name,
       tc.table_name,
       kcu.column_name,
       ccu.table_name AS ref_table_name,
       ccu.column_name AS ref_column_name,
       rc.delete_rule
     FROM information_schema.table_constraints tc
     JOIN information_schema.key_column_usage kcu
       ON kcu.constraint_schema = tc.constraint_schema
      AND kcu.constraint_name = tc.constraint_name
      AND kcu.table_name = tc.table_name
     JOIN information_schema.referential_constraints rc
       ON rc.constraint_schema = tc.constraint_schema
      AND rc.constraint_name = tc.constraint_name
     JOIN information_schema.constraint_column_usage ccu
       ON ccu.constraint_schema = rc.unique_constraint_schema
      AND ccu.constraint_name = rc.unique_constraint_name
     WHERE tc.table_schema = 'public' AND tc.constraint_type = 'FOREIGN KEY'
     ORDER BY tc.table_name ASC, tc.constraint_name ASC, kcu.ordinal_position ASC`
  );

  const fkMap = new Map<string, ForeignKeyEdge>();
  for (const r of fkRes.rows || []) {
    const key = `${r.table_name}::${r.constraint_name}`;
    let edge = fkMap.get(key);
    if (!edge) {
      edge = {
        constraintName: String(r.constraint_name),
        tableName: String(r.table_name),
        columnNames: [],
        refTableName: String(r.ref_table_name),
        refColumnNames: [],
        deleteRule: String(r.delete_rule || 'NO ACTION')
      };
      fkMap.set(key, edge);
    }
    edge.columnNames.push(String(r.column_name));
    edge.refColumnNames.push(String(r.ref_column_name));
  }

  const idxRes = await client.query<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt FROM pg_indexes WHERE schemaname = 'public'`
  );
  const indexesCount = Number(idxRes.rows?.[0]?.cnt || 0);

  let sequences: SequenceMeta[] = [];
  try {
    const seqRes = await client.query<{
      seq_name: string;
      table_name: string;
      column_name: string;
      last_value: string | number | null;
    }>(
      `SELECT
         s.sequencename AS seq_name,
         d.refobjid::regclass::text AS table_name,
         a.attname AS column_name,
         s.last_value
       FROM pg_sequences s
       JOIN pg_class sc ON sc.relname = s.sequencename AND sc.relnamespace = 'public'::regnamespace
       LEFT JOIN pg_depend d ON d.objid = sc.oid AND d.deptype IN ('a', 'i')
       LEFT JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
       WHERE s.schemaname = 'public'
       ORDER BY s.sequencename ASC`
    );
    sequences = (seqRes.rows || []).map((r) => ({
      sequenceName: String(r.seq_name),
      tableName: String(r.table_name || '').replace(/^public\./, ''),
      columnName: String(r.column_name || ''),
      lastValue: r.last_value ?? null
    }));
  } catch {
    sequences = [];
  }

  const rowCounts: Record<string, number> = {};
  let totalRows = 0;
  for (const tbl of tables) {
    const cRes = await client.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM "public".${quoteIdent(tbl)}`
    );
    const cnt = Number(cRes.rows?.[0]?.cnt || 0);
    rowCounts[tbl] = cnt;
    totalRows += cnt;
  }

  return {
    pgVersion,
    databaseName,
    tables,
    columnsByTable,
    primaryKeysByTable,
    foreignKeys: Array.from(fkMap.values()),
    indexesCount,
    sequences,
    rowCounts,
    totalRows
  };
}
