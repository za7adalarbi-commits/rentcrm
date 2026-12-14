# Database & Supabase Architecture Report

**Overall Status:** `PARTIALLY FIXED`  
*(Codebase architecture, driver configuration, pooler detection, and Vercel env synchronization: `FIXED & VERIFIED`; live `.env` / Vercel cutover & live data migration to Supabase: `BLOCKED` pending user-supplied Supabase credentials.)*

---

## 1. Root Causes Identified

1. **Artificial Rejection of Supabase Hosts**:
   - `backend/db.ts` and `backend/setupService.ts` previously contained `isSupabaseApproved()` guards returning `false` / `UNAPPROVED_DB_PROVIDER` and `isSupabaseHostUrl()` rejection paths.
2. **Incomplete `FixedConnectionMode` Support**:
   - `backend/fixedConfig.ts`, `backend/coreBinding.ts`, `backend/serverConfig.ts`, `backend/setupService.ts`, and `backend/vercelEnv.ts` only modeled `'' | 'neon' | 'gas' | 'sandbox'`.
   - Attempting to store or resolve `'supabase'` mode dropped or misrouted the mode, or risk-exposed silent fallbacks to `NEON_DATABASE_URL`.
3. **Silent DDL Error Masking in Migrations**:
   - Migrations `006`, `007`, and `008`–`017` wrapped mandatory schema statements in error-swallowing `runWithSavepoint(..., undefined)` blocks, letting failed DDL advance `schema_migrations`.
4. **Supabase Pooler (`:6543`) Awareness**:
   - PgBouncer transaction-mode poolers (`pooler.supabase.com` / port `6543` / `pgbouncer=true`) require proper pooler detection, prepared-statement-safe parameterized queries, and separation between runtime `DATABASE_URL` (transaction pooler `:6543`) and migration `DIRECT_DATABASE_URL` (session/direct `:5432`).

---

## 2. Implemented Changes (`FIXED & VERIFIED` in Code & Tests)

### A. First-Class `'supabase'` Mode Across Config & Binding Modules
- **`backend/fixedConfig.ts`**: Expanded `FixedConnectionMode` to `'' | 'neon' | 'supabase' | 'gas' | 'sandbox'`; updated `normalizeMode` to recognize `'supabase'`.
- **`backend/coreBinding.ts`**: `persistCoreFilesOnDisk` emits `backendApiUrl: '/api/crm'` symmetrically for both `'neon'` and `'supabase'`.
- **`backend/serverConfig.ts`**: `resolveEffectivePostgresOrAppMode` resolves `'supabase'` directly when the active DB URL targets Supabase without falling back to Neon.
- **`backend/setupService.ts`**: Removed `isSupabaseHostUrl` rejections; unified `isPgPrimaryMode` for `'neon' | 'supabase'`.
- **`backend/vercelEnv.ts`**: Accepts `FixedConnectionMode`, treats `'neon' | 'supabase'` as `isPgMode`, and syncs `DATABASE_URL`, `DIRECT_DATABASE_URL`, and `PG_PROVIDER='supabase'` to Vercel env vars.

### B. Strict URL Priority & Provider Detection (`backend/db.ts`)
- `isSupabaseApproved()` now defaults to `true`.
- `getDatabaseUrl()` enforces deterministic precedence:
  `[DATABASE_URL, SUPABASE_DATABASE_URL, POSTGRES_PRISMA_URL, POSTGRES_URL]` **before** `[NEON_DATABASE_URL, FIXED_SERVER_CONFIG.databaseUrl]`.
  When a primary env var specifies Supabase (or any target Postgres URL), there is **zero silent fallback** to Neon.
- `getDatabaseProviderInfo(connectionString?)` identifies `provider: 'supabase'`, `label: 'Supabase PostgreSQL'`, and `pooler: true` for `:6543`, `pgbouncer=true`, or `*.pooler.supabase.com`.

### C. Strict DDL Migration Integrity (`backend/db.ts`)
- Removed error-swallowing `runWithSavepoint(..., undefined)` wrappers from migrations `006`, `007`, and `008`–`017`.
- Verified via unit tests (`tests/comprehensiveRecoveryFixes.test.ts` & `tests/layerbaseMigrationAndStability.test.ts`) that failed mandatory migration DDL aborts cleanly and does **not** record the migration ID into `schema_migrations`.

---

## 3. Current Dev Environment Telemetry (Read-Only Snapshot)
- **Active `.env` Provider**: `Neon PostgreSQL` (deliberately untouched per safety rules; SSL active).
- **Schema Completeness Against Code Manifest (`SCHEMA_SQL`)**:
  - Expected tables: `47` | Live tables: `48` (`1` extra table)
  - Applied migrations: `19` (`2026_11_27_001` through `2026_12_11_017_row_version_delta_sync_and_checkpoints_integrity`)
  - Missing tables: `0` | Missing columns: `0` | Type mismatches: `0` | Missing indexes: `0` | Missing triggers (`trg_rg_bump_rv_*`): `0` | Pending migrations: `0`

---

## 4. Production Supabase Cutover Procedure (`BLOCKED` — User Action Required)
1. Provision Supabase PostgreSQL and retrieve:
   - **Transaction Pooler URI (`:6543?pgbouncer=true`)** -> set as `DATABASE_URL`
   - **Direct / Session URI (`:5432`)** -> set as `DIRECT_DATABASE_URL`
2. Set `CONNECTION_MODE=supabase` and `PG_PROVIDER=supabase` in Vercel & deployment `.env`.
3. Export existing database safely (`pg_dump` schema-or-data from Neon via direct URL) and restore into `DIRECT_DATABASE_URL` on Supabase.
4. Run `runDatabaseMigrations()` once via direct connection, then run `/api/crm` Database Health Center scan to verify `47+` tables, `19` migrations, and `11` row-version triggers on Supabase.
