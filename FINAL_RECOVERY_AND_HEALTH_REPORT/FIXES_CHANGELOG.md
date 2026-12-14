# Fixes Changelog (File-by-File Inventory)

This changelog documents every source and test file created or modified during this engineering recovery pass.

---

## 1. Frontend Files
- **`/assets/js/app.js` & `/src/assets/js/app.js`** (byte-identical):
  - Declared `var receivedEventsCount = 0; var processedEventsCount = 0; var failedEventsCount = 0;` near line 520 to eliminate strict-mode `ReferenceError` crashes during SSE/delta-sync event processing.

---

## 2. Backend Architecture & Supabase First-Class Integration
- **`/backend/fixedConfig.ts`**:
  - Added `'supabase'` to `FixedConnectionMode` (`'' | 'neon' | 'supabase' | 'gas' | 'sandbox'`) and updated `normalizeMode`.
- **`/backend/coreBinding.ts`**:
  - Updated `persistCoreFilesOnDisk` to emit `backendApiUrl: '/api/crm'` for both `'neon'` and `'supabase'`.
- **`/backend/serverConfig.ts`**:
  - Updated `resolveEffectivePostgresOrAppMode` to resolve `'supabase'` directly when configured, with zero fallback to Neon.
- **`/backend/setupService.ts`**:
  - Removed `isSupabaseHostUrl` rejections and unified `isPgPrimaryMode` handling across `'neon'` and `'supabase'`.
- **`/backend/vercelEnv.ts`**:
  - Updated mode typing to `FixedConnectionMode` and `isPgMode` checks so Vercel env syncing handles `DATABASE_URL`, `DIRECT_DATABASE_URL`, and `PG_PROVIDER='supabase'` cleanly.

---

## 3. Database Driver, Transactions, SQL Casts & Self-Healing
- **`/backend/db.ts`**:
  - Enabled `isSupabaseApproved()` (`true` by default) and prioritized `[DATABASE_URL, SUPABASE_DATABASE_URL, POSTGRES_PRISMA_URL, POSTGRES_URL]` ahead of Neon fallback env vars.
  - Added Supabase first-class detection (`label: 'Supabase PostgreSQL'`) and `:6543` / `pgbouncer=true` / `*.pooler.supabase.com` pooler flag detection.
  - Split active vs cumulative pool pressure (`activeAcquisitionTimeouts`, `consecutiveHealthyQueriesSinceAcqTimeout`, 3-query recovery & 120s decay, exported `recordQuerySuccessForTesting` and updated `resetPoolTelemetryForTesting`).
  - Updated `withTransaction` to preserve `firstTxError` (`rootCauseMessage`, `code`, `pgSqlSnippet`, `cause`) and hardened `runWithSavepoint` + migrations `006`–`017` against error-swallowing DDL masks.
- **`/backend/queries.ts`**:
  - Added explicit `::text`, `::int`, `::timestamptz` casts in `logActivity`, `claimReservation`, `unclaimReservation`, `quickUpdateReservationStatus`, `moveFollowUpCard`, and `recordNoAnswerFollowUp`.
- **`/backend/auth.ts`**:
  - Added `42703` (`e.ui_overrides` missing) auto-heal via `ensureUiOverridesColumns` + single retry + read-only `'{}'::jsonb` fallback inside `requireAuth`.
- **`/backend/logger.ts`**:
  - Added `::text` casts on `CASE WHEN $2::text <> ''` and `WHERE id = $1::text`.
- **`/backend/syncService.ts`**:
  - Added `::text` and `::int` casts on `sync_checkpoints` upserts and `flushSheetsMirrorOutboxInternal` Outbox claim CTE SQL.

---

## 4. Health Center, Worker Telemetry & API Endpoints
- **`/backend/healthCenter.ts`**:
  - Added `{ triggersChecked?: boolean }` option to `diffSchemaManifest` so all 11 `trg_rg_bump_rv_*` triggers are audited accurately; updated `extraTables` messaging to provider-neutral `PostgreSQL`.
  - Updated `collectDatabaseHealth` to gate critical alerts on `activeAcquisitionTimeouts` and report past pool spikes as `severity: 'info'` (`pool_exhaustion_historical`), adding `'supabase_postgresql'` component classification.
  - Updated `collectSyncHealth` to detect stale leases on both `primary` and `outbox_mirror`, prevent false `critical` when `auto_sync_enabled === false`, and include `supabasePostgres` in source telemetry.
- **`/api/sync.ts`**:
  - Added authenticated `GET /api/sync?action=runAutoSyncTick` handler secured via `CRON_SECRET` / `SYNC_API_SECRET`.

---

## 5. Automated Tests
- **`/tests/layerbaseMigrationAndStability.test.ts`**:
  - Updated provider/mode expectations to reflect first-class Supabase PostgreSQL support, `:6543` pooler detection, and no Neon fallback.
- **`/tests/comprehensiveRecoveryFixes.test.ts`** *(New File)*:
  - Added 8 comprehensive unit & integration tests validating every fixed regression above.

---

## 6. Recovery Documentation Suite
- **`/FINAL_RECOVERY_AND_HEALTH_REPORT/*.md`**:
  - Created all 16 recovery, reconciliation, security, test, changelog, rollback, and final health report documents.
