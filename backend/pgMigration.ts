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

export interface ExtensionMeta {
  name: string;
  version: string;
  schema: string;
}

export interface TriggerMeta {
  triggerName: string;
  tableName: string;
  timing: string;
  event: string;
  statement: string;
}

export interface FunctionMeta {
  functionName: string;
  arguments: string;
  returnType: string;
  language: string;
}

export interface ConstraintMeta {
  constraintName: string;
  tableName: string;
  constraintType: 'PRIMARY KEY' | 'FOREIGN KEY' | 'UNIQUE' | 'CHECK' | string;
  validated: boolean;
  definition: string;
}

export interface IndexMeta {
  indexName: string;
  tableName: string;
  indexDef: string;
}

export interface PostgresCompatibilityFinding {
  severity: 'info' | 'warning' | 'blocker';
  code: string;
  message: string;
  target?: string;
}

export interface PostgresCompatibilityAudit {
  sourcePgMajor: number | null;
  targetPgMajorExpected: number;
  compatible: boolean;
  findings: PostgresCompatibilityFinding[];
  summary: {
    tables: number;
    tablesWithoutPk: string[];
    unvalidatedConstraints: string[];
    extensions: number;
    triggers: number;
    functions: number;
    indexes: number;
    sequences: number;
  };
}

export interface OrphanCheckResult {
  name: string;
  orphanCount: number;
}

export interface DatabaseInspectionReport {
  pgVersion: string;
  databaseName: string;
  tables: string[];
  columnsByTable: Record<string, ColumnMeta[]>;
  primaryKeysByTable: Record<string, string[]>;
  foreignKeys: ForeignKeyEdge[];
  indexesCount: number;
  indexes: IndexMeta[];
  extensions: ExtensionMeta[];
  triggers: TriggerMeta[];
  functions: FunctionMeta[];
  constraints: ConstraintMeta[];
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

export async function inspectPostgresSchemaAndCounts(
  client: DbClient,
  opts: { excludeSampleTables?: boolean } = {}
): Promise<DatabaseInspectionReport> {
  const excludeSampleTables = opts.excludeSampleTables !== false;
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
  const sampleTableSet = new Set(['playing_with_neon']);
  const tables = (tblRes.rows || [])
    .map((r) => String(r.table_name))
    .filter((tbl) => !(excludeSampleTables && sampleTableSet.has(tbl.toLowerCase())));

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

  let indexes: IndexMeta[] = [];
  try {
    const idxListRes = await client.query<{
      indexname: string;
      tablename: string;
      indexdef: string;
    }>(
      `SELECT indexname, tablename, indexdef
       FROM pg_indexes
       WHERE schemaname = 'public'
       ORDER BY tablename ASC, indexname ASC`
    );
    indexes = (idxListRes.rows || [])
      .filter((r) => !(excludeSampleTables && sampleTableSet.has(String(r.tablename || '').toLowerCase())))
      .map((r) => ({
        indexName: String(r.indexname || ''),
        tableName: String(r.tablename || ''),
        indexDef: String(r.indexdef || '')
      }));
  } catch {
    indexes = [];
  }

  let extensions: ExtensionMeta[] = [];
  try {
    const extListRes = await client.query<{
      extname: string;
      extversion: string;
      schema_name: string;
    }>(
      `SELECT e.extname, e.extversion, n.nspname AS schema_name
       FROM pg_extension e
       JOIN pg_namespace n ON n.oid = e.extnamespace
       ORDER BY e.extname ASC`
    );
    extensions = (extListRes.rows || []).map((r) => ({
      name: String(r.extname || ''),
      version: String(r.extversion || ''),
      schema: String(r.schema_name || 'public')
    }));
  } catch {
    extensions = [];
  }

  let triggers: TriggerMeta[] = [];
  try {
    const trgRes = await client.query<{
      trigger_name: string;
      event_object_table: string;
      action_timing: string;
      event_manipulation: string;
      action_statement: string;
    }>(
      `SELECT trigger_name, event_object_table, action_timing, event_manipulation, action_statement
       FROM information_schema.triggers
       WHERE trigger_schema = 'public'
       ORDER BY event_object_table ASC, trigger_name ASC`
    );
    triggers = (trgRes.rows || []).map((r) => ({
      triggerName: String(r.trigger_name || ''),
      tableName: String(r.event_object_table || ''),
      timing: String(r.action_timing || ''),
      event: String(r.event_manipulation || ''),
      statement: String(r.action_statement || '')
    }));
  } catch {
    triggers = [];
  }

  let functions: FunctionMeta[] = [];
  try {
    const fnRes = await client.query<{
      proname: string;
      args: string;
      ret_type: string;
      lang: string;
    }>(
      `SELECT
         p.proname,
         pg_get_function_identity_arguments(p.oid) AS args,
         pg_get_function_result(p.oid) AS ret_type,
         l.lanname AS lang
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       JOIN pg_language l ON l.oid = p.prolang
       WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p')
       ORDER BY p.proname ASC`
    );
    functions = (fnRes.rows || []).map((r) => ({
      functionName: String(r.proname || ''),
      arguments: String(r.args || ''),
      returnType: String(r.ret_type || ''),
      language: String(r.lang || 'sql')
    }));
  } catch {
    functions = [];
  }

  let constraints: ConstraintMeta[] = [];
  try {
    const conRes = await client.query<{
      conname: string;
      table_name: string;
      contype: string;
      convalidated: boolean;
      condef: string;
    }>(
      `SELECT
         c.conname,
         rel.relname AS table_name,
         c.contype,
         c.convalidated,
         pg_get_constraintdef(c.oid, true) AS condef
       FROM pg_constraint c
       JOIN pg_class rel ON rel.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = rel.relnamespace
       WHERE n.nspname = 'public' AND rel.relkind = 'r'
       ORDER BY rel.relname ASC, c.conname ASC`
    );
    const typeLabel = (t: string) => {
      switch (String(t)) {
        case 'p': return 'PRIMARY KEY';
        case 'f': return 'FOREIGN KEY';
        case 'u': return 'UNIQUE';
        case 'c': return 'CHECK';
        default: return String(t || 'OTHER');
      }
    };
    constraints = (conRes.rows || [])
      .filter((r) => !(excludeSampleTables && sampleTableSet.has(String(r.table_name || '').toLowerCase())))
      .map((r) => ({
        constraintName: String(r.conname || ''),
        tableName: String(r.table_name || ''),
        constraintType: typeLabel(r.contype),
        validated: r.convalidated !== false,
        definition: String(r.condef || '')
      }));
  } catch {
    constraints = [];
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
    indexesCount: Math.max(indexesCount, indexes.length),
    indexes,
    extensions,
    triggers,
    functions,
    constraints,
    sequences,
    rowCounts,
    totalRows
  };
}

export async function checkExtensionAvailability(
  client: DbClient,
  extensionName = 'pg_trgm'
): Promise<{ installed: boolean; available: boolean }> {
  try {
    const extQ = await client.query<{ extname: string }>(
      `SELECT extname FROM pg_extension WHERE extname = $1 LIMIT 1`,
      [extensionName]
    );
    if ((extQ.rows || []).length > 0) {
      return { installed: true, available: true };
    }
    const availQ = await client.query<{ name: string }>(
      `SELECT name FROM pg_available_extensions WHERE name = $1 LIMIT 1`,
      [extensionName]
    );
    return { installed: false, available: (availQ.rows || []).length > 0 };
  } catch {
    return { installed: false, available: false };
  }
}

export async function auditCoreTableDuplicates(
  client: DbClient
): Promise<Array<{ check: string; duplicateCount: number }>> {
  const checks = [
    {
      check: 'reservations.id',
      sql: `SELECT COUNT(*)::int AS cnt FROM (SELECT id FROM reservations GROUP BY id HAVING COUNT(*) > 1) t`
    },
    {
      check: 'reservations.source_reservation_id',
      sql: `SELECT COUNT(*)::int AS cnt FROM (SELECT source_reservation_id FROM reservations WHERE deleted_at IS NULL AND COALESCE(source_reservation_id, '') <> '' GROUP BY source_reservation_id HAVING COUNT(*) > 1) t`
    },
    {
      check: 'customers.id',
      sql: `SELECT COUNT(*)::int AS cnt FROM (SELECT id FROM customers GROUP BY id HAVING COUNT(*) > 1) t`
    },
    {
      check: 'employees.username',
      sql: `SELECT COUNT(*)::int AS cnt FROM (SELECT LOWER(username) FROM employees GROUP BY LOWER(username) HAVING COUNT(*) > 1) t`
    },
    {
      check: 'follow_ups.id',
      sql: `SELECT COUNT(*)::int AS cnt FROM (SELECT id FROM follow_ups GROUP BY id HAVING COUNT(*) > 1) t`
    },
    {
      check: 'extensions.id',
      sql: `SELECT COUNT(*)::int AS cnt FROM (SELECT id FROM extensions GROUP BY id HAVING COUNT(*) > 1) t`
    },
    {
      check: 'problems.id',
      sql: `SELECT COUNT(*)::int AS cnt FROM (SELECT id FROM problems GROUP BY id HAVING COUNT(*) > 1) t`
    }
  ];
  const results: Array<{ check: string; duplicateCount: number }> = [];
  for (const c of checks) {
    try {
      const r = await client.query<{ cnt: number }>(c.sql);
      results.push({ check: c.check, duplicateCount: Number(r.rows?.[0]?.cnt || 0) });
    } catch {
      // Ignore if optional table does not exist yet
    }
  }
  return results;
}

export function parsePgMajorVersion(versionStr: string): number | null {
  const m = String(versionStr || '').match(/PostgreSQL\s+(\d+)(?:\.\d+)?/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function auditPostgres19AndLayerbaseCompatibility(
  report: DatabaseInspectionReport,
  targetPgMajorExpected = 19
): PostgresCompatibilityAudit {
  const findings: PostgresCompatibilityFinding[] = [];
  const sourcePgMajor = parsePgMajorVersion(report.pgVersion);

  const tablesWithoutPk = (report.tables || []).filter(
    (tbl) => !(report.primaryKeysByTable?.[tbl] && report.primaryKeysByTable[tbl].length > 0)
  );
  if (tablesWithoutPk.length > 0) {
    findings.push({
      severity: 'warning',
      code: 'TABLES_MISSING_PK',
      message: `${tablesWithoutPk.length} table(s) lack a PRIMARY KEY; batch upsert ON CONFLICT will use generic ON CONFLICT DO NOTHING.`,
      target: tablesWithoutPk.join(', ')
    });
  }

  const unvalidatedConstraints = (report.constraints || [])
    .filter((c) => c.validated === false)
    .map((c) => `${c.tableName}.${c.constraintName}`);
  if (unvalidatedConstraints.length > 0) {
    findings.push({
      severity: 'warning',
      code: 'UNVALIDATED_CONSTRAINTS',
      message: `Unvalidated constraints detected (${unvalidatedConstraints.length}); validate before strict enforcement.`,
      target: unvalidatedConstraints.join(', ')
    });
  }

  const extNames = new Set((report.extensions || []).map((e) => e.name.toLowerCase()));
  if (!extNames.has('pg_trgm')) {
    findings.push({
      severity: 'info',
      code: 'EXTENSION_PG_TRGM_OPTIONAL',
      message: 'pg_trgm is not currently installed on source; search trigram indexes remain optional and non-blocking on Layerbase PG 19.'
    });
  }
  for (const legacyExt of ['adminpack', 'plv8', 'old_snapshot']) {
    if (extNames.has(legacyExt)) {
      findings.push({
        severity: 'warning',
        code: 'LEGACY_EXTENSION',
        message: `Extension "${legacyExt}" may require replacement or review on PostgreSQL ${targetPgMajorExpected}.`,
        target: legacyExt
      });
    }
  }

  for (const tbl of report.tables || []) {
    const cols = report.columnsByTable?.[tbl] || [];
    for (const c of cols) {
      const dt = String(c.dataType || '').toLowerCase();
      if (dt === 'abstime' || dt === 'reltime' || dt === 'tinterval') {
        findings.push({
          severity: 'blocker',
          code: 'REMOVED_PG_TYPE',
          message: `Column "${tbl}.${c.columnName}" uses removed legacy PostgreSQL type "${c.dataType}".`,
          target: `${tbl}.${c.columnName}`
        });
      }
    }
  }

  if (sourcePgMajor && sourcePgMajor < targetPgMajorExpected) {
    findings.push({
      severity: 'info',
      code: 'MAJOR_VERSION_UPGRADE',
      message: `Cross-version migration PostgreSQL ${sourcePgMajor} -> ${targetPgMajorExpected}.0.0 (SCRAM-SHA-256 & standard_conforming_strings active; logical row copy preserves encoding & sequences).`
    });
  }

  const hasBlocker = findings.some((f) => f.severity === 'blocker');
  return {
    sourcePgMajor,
    targetPgMajorExpected,
    compatible: !hasBlocker,
    findings,
    summary: {
      tables: (report.tables || []).length,
      tablesWithoutPk,
      unvalidatedConstraints,
      extensions: (report.extensions || []).length,
      triggers: (report.triggers || []).length,
      functions: (report.functions || []).length,
      indexes: report.indexesCount || (report.indexes || []).length,
      sequences: (report.sequences || []).length
    }
  };
}

export async function runPreMigrationOrphanChecks(client: DbClient): Promise<OrphanCheckResult[]> {
  const fkChecks = [
    {
      name: 'extensions.reservation_id -> reservations.id',
      sql: `SELECT COUNT(*)::int AS cnt FROM extensions e LEFT JOIN reservations r ON r.id = e.reservation_id WHERE COALESCE(e.reservation_id, '') <> '' AND r.id IS NULL`
    },
    {
      name: 'follow_ups.reservation_id -> reservations.id',
      sql: `SELECT COUNT(*)::int AS cnt FROM follow_ups f LEFT JOIN reservations r ON r.id = f.reservation_id WHERE COALESCE(f.reservation_id, '') <> '' AND r.id IS NULL`
    },
    {
      name: 'assignments.reservation_id -> reservations.id',
      sql: `SELECT COUNT(*)::int AS cnt FROM assignments a LEFT JOIN reservations r ON r.id = a.reservation_id WHERE COALESCE(a.reservation_id, '') <> '' AND r.id IS NULL`
    },
    {
      name: 'problems.reservation_id -> reservations.id',
      sql: `SELECT COUNT(*)::int AS cnt FROM problems p LEFT JOIN reservations r ON r.id = p.reservation_id WHERE COALESCE(p.reservation_id, '') <> '' AND r.id IS NULL`
    },
    {
      name: 'customer_notes.customer_id -> customers.id',
      sql: `SELECT COUNT(*)::int AS cnt FROM customer_notes n LEFT JOIN customers c ON c.id = n.customer_id WHERE COALESCE(n.customer_id, '') <> '' AND c.id IS NULL`
    },
    {
      name: 'customer_note_history.note_id -> customer_notes.id',
      sql: `SELECT COUNT(*)::int AS cnt FROM customer_note_history h LEFT JOIN customer_notes n ON n.id = h.note_id WHERE COALESCE(h.note_id, '') <> '' AND n.id IS NULL`
    },
    {
      name: 'kb_branches.company_id -> kb_companies.id',
      sql: `SELECT COUNT(*)::int AS cnt FROM kb_branches b LEFT JOIN kb_companies c ON c.id = b.company_id WHERE COALESCE(b.company_id, '') <> '' AND c.id IS NULL`
    }
  ];

  const results: OrphanCheckResult[] = [];
  for (const chk of fkChecks) {
    try {
      const r = await client.query<{ cnt: number }>(chk.sql);
      results.push({ name: chk.name, orphanCount: Number(r.rows?.[0]?.cnt || 0) });
    } catch {
      // Ignore if optional table absent
    }
  }
  return results;
}
