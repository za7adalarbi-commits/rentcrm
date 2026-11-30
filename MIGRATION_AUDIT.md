# RENTAL GATE CRM — PHASE ONE MIGRATION AUDIT (`MIGRATION_AUDIT.md`)

**Audit Date:** 2026-11-29  
**Scope:** Read-only repository, schema, environment, and architecture inspection prior to migrating primary PostgreSQL storage from **Neon PostgreSQL** to a **local 24/7 Windows PostgreSQL** server while keeping the frontend on **Vercel** (`https://rentcrm-zeta.vercel.app`) and source control on **GitHub** (`https://github.com/za7adalarbi-commits/rentcrm`).  
**Status:** Phase One Audit Complete (no production code modified).

---

## 1. Executive Summary

- **RENTAL GATE CRM** is a hybrid SPA + Node.js/TypeScript application using **raw parameterized SQL via `pg` (`node-postgres`)** (no ORM such as Prisma or Drizzle).
- The repository already contains **both**:
  1. **Vercel Serverless Functions** (`/api/crm.ts`, `/api/health.ts`, `/api/sync.ts`, `/api/version.ts` configured in `vercel.json`), and
  2. A **persistent Express server** (`server.ts`, started via `npm run start` -> `NODE_ENV=production tsx server.ts`), plus an **in-process background sync worker** (`backend/autoSyncWorker.ts` / `scripts/auto-sync-worker.ts`) and **PostgreSQL `LISTEN/NOTIFY` + SSE real-time stream** (`/api/events` in `server.ts` and `backend/realtime.ts`).
- Because the Express backend (`server.ts`) already implements the full API, SSE real-time events, and background worker around local `pg.Pool` transactions (`WITH` CTEs, `SAVEPOINT`s, `unnest()` bulk upserts), **Option A (running the persistent Express backend on the Windows computer alongside local PostgreSQL, fronted by a Cloudflare Named Tunnel, with Vercel serving the frontend and routing/calling the tunnel API)** is strongly recommended over Option B (SQL/DB-over-HTTP bridge).
- **Critical Pre-Migration Discovery:** In `backend/serverConfig.ts`, `deriveEncryptionKey()` derives the AES-256-GCM key for `rg_token_enc` and `sync_api_secret_enc` (stored in `settings`) from `process.env.RG_ENCRYPTION_KEY || process.env.DATABASE_URL || ...`. Changing `DATABASE_URL` during migration without setting `RG_ENCRYPTION_KEY` to the previous Neon `DATABASE_URL` (or re-saving/re-encrypting those secrets) will break decryption of the Rental Gate API token and Sync API secret.

---

## 2. Application Architecture Audit

### 2.1 Frontend Architecture
- **Core Application UI:** Modular Vanilla JavaScript + CSS SPA located in `/index.html`, `/assets/js/*.js`, and `/assets/css/*.css`, with vendored client libraries in `/assets/vendor/` (`chart.umd.min.js`, `exceljs.min.js`, `jspdf.umd.min.js`, `xlsx.full.min.js`).
- **React/Vite Shell:** Thin React 19 + TypeScript + Tailwind CSS v4 shell (`/src/main.tsx`, `/src/App.tsx`, `/src/index.css`) mounted over the app to render `GlobalLoadingOverlay` (listening for `rg:syncprogress` DOM events).
- **Build & PWA Layer (`vite.config.ts`):**
  - Built with **Vite 8.3.0** (`npm run build` -> `dist/`).
  - Copies and minifies `assets/` into `dist/assets/` via esbuild, emits `dist/version.json`, and generates a Workbox service worker via `vite-plugin-pwa` (`NetworkOnly` for `/api/.*`, `/version.json`, `/assets/js/config.js`; `NetworkFirst` for JS/CSS assets).
  - Injects build-time globals into `index.html`: `window.__RG_BASE_URL__`, `window.__RG_BUILD_VERSION__`, `window.__RG_BUILD_AT__`, `window.__RG_DEFAULT_GAS_URL__`, `window.__RG_DEFAULT_BACKEND_API_URL__`.
- **Client-Side Caching & Offline Queue (`assets/js/api.js`, `assets/js/idb.js`):**
  - In-memory SWR cache + `sessionStorage` (`rg_crm_swr_v1`) + **IndexedDB** (`rg_crm_idb_v1`) supporting fast local reservation/today-radar queries, optimistic UI updates, delta synchronization (`getDeltaSync`), and offline mutation replay queue.

### 2.2 Backend & Runtime Architecture
All backend business logic lives in `/backend/*.ts` (TypeScript executed by `tsx` locally or bundled by Vercel for `/api/*.ts`):

| Component | Vercel Production (`/vercel.json`) | Persistent Windows/Node Server (`server.ts`) |
|---|---|---|
| Static Frontend | Served from `dist/` via Vercel Edge CDN + SPA rewrites | Served from `dist/` (prod) or Vite middleware (dev) with gzip cache |
| Main CRM RPC API | `api/crm.ts` (`POST /api/crm`) | `app.all('/api/crm')` delegating to `api/crm.ts` |
| Health Probe | `api/health.ts` (`GET /api/health`) | `app.all('/api/health')` delegating to `api/health.ts` |
| GAS Incremental Sync API | `api/sync.ts` (`GET/POST /api/sync`) | `app.all('/api/sync')` delegating to `api/sync.ts` |
| Version Manifest | `api/version.ts` (`GET /api/version`) | `app.all('/api/version')` + `/version.json` |
| Real-Time SSE Stream | **Not present** (no `/api/events.ts`; frontend falls back to 3s polling) | `app.get('/api/events')` using `backend/realtime.ts` + PG `LISTEN/NOTIFY` |
| Background Auto-Sync Worker | **Not continuous** (`api/sync.ts` supports manual `runAutoSyncTick`) | `startAutoSyncWorker()` in `server.ts` (or standalone `npm run worker`) |
| In-Memory Caches (`backend/cache.ts`, `backend/auth.ts`) | Ephemeral per cold/warm Lambda isolate | Persistent in-memory `WeakMap` cache, spam guard, idempotency cache, session cache |

### 2.3 API Routes Inventory
- **`POST /api/crm`** (`api/crm.ts` -> `backend/router.ts` `dispatchCrmRequest`):
  - Pre-auth actions handled in `api/crm.ts` / `router.ts`: `ping`, `login`, `pingGasUrl`, `gasProxy`, `getSetupCapabilities` (fallback), `testDatabaseHealth` (when unconfigured), `applyUnifiedConnectionSetup` (with GM password verification when unauthenticated/switching modes).
  - Authenticated actions (~100 actions in `backend/router.ts`): Reservations (`getReservations`, `getReservationDetails`, `getTodayAndRadar`, `claimReservation`, `unclaimReservation`, `quickUpdateReservationStatus`, `updateReservationDetails`, `saveReservationPinnedNote`, `recordNoAnswerFollowUp`, `togglePinnedCriticalReservation`, `rejectReservation`, `cancelReservation`, `restoreReservation`, `getInactiveReservations`, `bulkReassign*`, `importReservationsFromExcel`, `previewDeleteReservations`, `deleteAllReservations`), Follow-ups (`addFollowUp`, `updateFollowUp`, `deleteFollowUp`, `getFollowUpHistory`, `getMyFollowUps`, `getTeamFollowUps`, `assignEmployees`, `removeAssignment`), Problems (`createProblem`, `updateProblem`, `deleteProblem`, `getProblems`, `getProblemDetails`), Customers & Notes (`getCustomers`, `getCustomerDetails`, `createCustomer`, `updateCustomerProfile`, `searchCustomerByNationalId`, `*CustomerNote*`), Knowledge Base (`getKnowledgeBaseDashboard`, `*KbCompany*`, `*KbBranch*`, `*KbPolicy*`, `*KbFaq*`, `*KbQuickReply*`, `searchKnowledgeBase`, `getKbAuditHistory`, `exportKbBackup`), Operations & Admin (`getEmployees`, `createEmployee`, `updateEmployee`, `disableEmployee`, `deleteEmployee`, `*RolePreset*`, `*PermissionDefinition*`, `getReports`, `exportReportData`, `getSettings`, `updateSettings`, `saveUserLayoutPrefs`, `*Announcement*`, `*Delegation*`, `*ReservationLock*`, `getActivityLogs`, `getNotifications`, `markNotificationRead`, `deleteNotification`, `getShiftHandoverDataset`), Sync & Diagnostics (`pullReservations`, `syncRentalGate`, `retryFailedSyncRecords`, `testConnection`, `getSyncStatus`, `pauseAutoSync`, `resumeAutoSync`, `stopCurrentSync`, `getDeveloperSyncDiagnostics`, `getTriggerStatus`, `getDeltaSync`, `syncLocalCache`), Data Integrity (`*DataIntegrity*`), and Database Health Center (`*DatabaseHealthCenter*`, `verifyGasMirrorAuth`, `probeGasSheetsMirror`, `testOutbox*`, `verifyGasFrozenRowsProtection`, `backfillOutboxIdempotencyKeys`, `getOutboxCleanupPreview`, `cancelOutboxPreview`, `getSheetsSyncControlStatus`).
- **`GET /api/health`** (`api/health.ts`): Returns `{ ok, databaseConfigured, connected, mode, backendApiUrl, gasWebAppUrl, serverlessProxyAvailable, envGasConfigured, syncMeta }`.
- **`GET / POST /api/sync`** (`api/sync.ts`): Authenticated by `SYNC_API_SECRET` (`x-sync-secret`, `Authorization: Bearer ...`, or `body.syncSecret`). Supports `GET` checkpoint lookup, `POST` actions `flushOutbox`, `getWorkerStatus`, `runAutoSyncTick`, and default `ingestIncrementalSyncBatch` + `flushSheetsMirrorOutbox`.
- **`GET /api/version`** (`api/version.ts`): Returns `{ ok, version, buildId, builtAt, checkedAt }`.
- **`GET /api/events`** (`server.ts` only): Authenticated via `Authorization: Bearer <token>` or `?token=<token>`, streams `ready` and `crm` SSE events (`delta`, `announcement`, `lock`, `settings`) with 25s heartbeat comments.

### 2.4 Database Connection Architecture (`backend/db.ts`)
- Driver: **`pg` (`Pool`)**, singleton `cachedPool` per process.
- Connection resolution (`getDatabaseUrl()`): `DATABASE_URL || POSTGRES_URL || NEON_DATABASE_URL || FIXED_SERVER_CONFIG.databaseUrl`.
- SSL logic (`shouldUseSsl()`):
  - Disabled if URL contains `sslmode=disable` or `PGSSLMODE=disable`.
  - Disabled for `localhost` / `127.0.0.1` unless URL explicitly includes `sslmode=require`.
  - Enabled with `{ rejectUnauthorized: false }` for all other hosts (e.g., Neon).
- Pool parameters:
  - `max`: `PG_POOL_MAX` or `3` (Vercel serverless) / `10` (Express persistent server)
  - `idleTimeoutMillis`: `10000` (serverless) / `20000` (Express)
  - `connectionTimeoutMillis`: `15000`
  - `statement_timeout`: `PG_STATEMENT_TIMEOUT_MS || 25000`
  - `query_timeout`: `PG_QUERY_TIMEOUT_MS || 30000`
  - `allowExitOnIdle`: `true`
- Transaction safety: `createPgExecutor().withTransaction()` tracks aborted transaction state (`25P02`), issues `ROLLBACK`, destroys broken connections via `client.release(releaseErr)`, and supports nested `SAVEPOINT` recovery (`runWithSavepoint()`).
- Automatic startup DDL & repair: `ensureSchemaInitialized()` runs once per process lifecycle (`database/schema.sql` if core tables are missing, otherwise `INCREMENTAL_EXISTING_DB_MIGRATIONS`, `runVersionedMigrations()`, `runAuditAndHealthMigrations()`, `ensureNotificationsSchemaAndIndexes()`, and `runLifecycleAndNationalIdMaintenance()`).

### 2.5 Background Workers, Scheduled Tasks & Realtime
- **Background Worker (`backend/autoSyncWorker.ts`, `scripts/auto-sync-worker.ts`):**
  - Started automatically in `server.ts` (`startAutoSyncWorker({ initialDelayMs: 2500 })`) or via `npm run worker`.
  - Uses distributed DB lease locking in `sync_worker_state` (`id = 'primary'`, `is_syncing`, `locked_by`, `lock_expires_at`).
  - When `RG_TOKEN` (env or encrypted in `settings`) is present, executes `pullFromRentalGateDirect()` directly from Rental Gate API (`api.rentalgate.net`) and flushes `sheets_mirror_outbox`. Otherwise falls back to calling GAS `triggerGasIncrementalSyncAction()`.
- **Google Apps Script Triggers (`google-apps-script/Triggers.gs`, `NeonSync.gs`):**
  - `scheduledMinuteSync` / `scheduledAutoSync` run inside Google Apps Script, fetch changes from Rental Gate API (`RentalGateAPI.gs`), compute SHA-256 digests (`NEON_HASH_CHUNK_*`), and push incremental batches to `<origin>/api/sync` (`NEON_SYNC_URL`) authenticated with `x-sync-secret: <SYNC_API_SECRET>`.
  - Outbound CRM mutations write to `sheets_mirror_outbox`, which is flushed to GAS `GAS_WEBAPP_URL` (`syncFromNeonMirror`) to keep Google Sheets synchronized as a backup/mirror.
- **Realtime Architecture (`backend/realtime.ts`, `server.ts`, `assets/js/app.js`):**
  - Every CRM mutation in `backend/router.ts` calls `broadcastCrmEvent()` (local `EventEmitter`) and `publishPgNotify()` (`SELECT pg_notify('crm_sync_events', ...)`).
  - Persistent `server.ts` maintains a dedicated `pg.Client` running `LISTEN crm_sync_events` (`ensurePgRealtimeListener()`), forwarding notifications from other processes (e.g., standalone `worker`) to connected SSE `/api/events` browsers.
  - Client `assets/js/app.js` connects `EventSource('/api/events?token=...')`, automatically falling back to fast delta polling (`3s` when SSE is unavailable, such as on Vercel today) calling `getDeltaSync`.

### 2.6 Authentication & Authorization (`backend/auth.ts`)
- **Authentication:** Custom username/password login (`SHA-256("${salt}::RENTAL_GATE_CRM::${password}")`), generating opaque session tokens stored hashed (`SHA-256("TOKEN::" + rawToken)`) in `sessions` with expiration and `is_revoked` flags, cached in memory (`authSessionCaches`) with DB validation.
- **Authorization (RBAC):** Built-in roles (`general_manager`, `developer`, `supervisor`, `agent`), customizable presets in `roles`, permission catalog in `permissions`, temporary privilege elevation in `employee_delegations`, and per-user UI visibility rules in `employees.ui_overrides` / `settings.role_ui_defaults`.

### 2.7 Current Frontend-to-Backend Transport Coupling (Important Audit Finding)
- Although `vite.config.ts` injects `window.__RG_DEFAULT_BACKEND_API_URL__ = VITE_BACKEND_API_URL` and `assets/js/api.js` defines `getBackendApiUrl()`, several client calls currently use **hardcoded same-origin relative URLs**:
  - `assets/js/api.js:175` & `:12628`: `fetch('/api/health', ...)`
  - `assets/js/api.js:2782`: `fetch('/api/health', ...)`
  - `assets/js/api.js:12574`: `fetch('/api/crm', ...)` (`callBackendSetupEndpoint`)
  - `assets/js/app.js:5199`: `['/api/version?_ts=...', 'version.json?_ts=...']`
  - `assets/js/app.js:5746`: `new EventSource('/api/events?token=...')`
- Furthermore, `api/crm.ts`, `api/health.ts`, `api/sync.ts`, and `server.ts` do **not** currently emit `Access-Control-Allow-Origin` headers for cross-origin browser requests.
- **Architectural Implication:** If the Vercel frontend calls a separate subdomain directly (e.g., `https://api.yourdomain.com`), both CORS headers on the backend and origin-aware URL resolution in `api.js`/`app.js` would be required; **alternatively**, using Vercel `rewrites` from `https://rentcrm-zeta.vercel.app/api/:path*` to the Windows Cloudflare Tunnel origin keeps all `/api/*` calls same-origin (zero CORS needed for standard API calls), while optionally pointing `EventSource` directly to the tunnel URL for unbounded SSE streaming.

---

## 3. Complete Database Architecture Inventory

Source of truth: `/database/schema.sql`, `/backend/db.ts`, and `/backend/healthCenter.ts`.

### 3.1 Extensions, Sequences, Functions & Triggers
- **Extensions:**
  - `pg_trgm` (**REQUIRED** — `CREATE EXTENSION IF NOT EXISTS pg_trgm;`): Used by 5 GIN trigram indexes on `reservations` for fast Arabic/English substring `ILIKE` search.
  - `pg_stat_statements` (**OPTIONAL**): Checked inside a `try/catch` in `backend/healthCenter.ts` for slow-query analytics; falls back cleanly to `pg_stat_activity` if unavailable.
- **Sequences:**
  - `realtime_events_seq_seq` (implicitly created by `realtime_events.seq BIGSERIAL PRIMARY KEY`).
- **Views / Materialized Views / Custom PL/pgSQL Functions / Triggers:**
  - **None.** All timestamps (`updated_at`), extension counts, audit logging, and event notifications are maintained by application TypeScript code (e.g. explicit `NOW()` updates and `SELECT pg_notify(...)`).
- **Neon-specific artifacts:**
  - `playing_with_neon` is referenced in `backend/healthCenter.ts` (`KNOWN_NEON_SAMPLE_TABLES`) as a harmless Neon default sample table that should be excluded when migrating to local PostgreSQL.

### 3.2 Complete Table Inventory (44 Tables)

#### Core CRM Tables (1–17)
1. **`users`**: `id` (TEXT PK), `name`, `username` (UNIQUE), `phone`, `email`, `job_title`, `role` (`'agent'`), `permissions` (JSONB `[]`), `ui_overrides` (JSONB `{}`), `status` (`'active'`), `last_activity`, `created_at` (TIMESTAMPTZ), `updated_at` (TIMESTAMPTZ). Unique index: `idx_users_username_lower_unique (LOWER(username))`.
2. **`employees`**: `id` (TEXT PK), `name`, `username` (UNIQUE), `password_hash`, `salt`, `phone`, `email`, `job_title`, `role`, `permissions` (JSONB), `ui_overrides` (JSONB), `status`, `last_activity`, `last_sync_at` (TIMESTAMPTZ), `created_at`, `updated_at`, `deleted_at` (TIMESTAMPTZ). Indexes: `idx_employees_status_role`, unique `idx_employees_username_lower_unique`.
3. **`reservations`**: 83 columns (`id` TEXT PK, `source_reservation_id`, `reservation_number` UNIQUE, `source_created_at`, customer fields `customer_name`, `customer_phone`, `customer_email`, `customer_id_number`, `customer_id`, company/branch/car fields `company_name`, `company_number`, `new_company_name`, `branch_name`, `deliver_branch_name`, `car_name`, `plate_number`, `car_category`, text date/time fields `start_date`, `start_time`, `original_end_date`, `original_end_time`, `end_date`, `end_time`, `extended_until_date`, `extended_until_time`, integer day counts, `NUMERIC(12,2)` financials `daily_price`, `discount_amount`, `vat_amount`, `base_amount`, `extensions_amount`, `total_amount`, `paid_amount`, `refund_amount`, `penalty_amount`, status/lifecycle fields `original_status_code`, `original_status_ar`, `internal_status`, `priority`, `is_source_cancelled`, `is_source_rejected`, `cancelled_from_decline`, `cancelled_from_hold`, `rcc_status`, `rcc_reason`, JSONB `assigned_employee_ids`, `assigned_employee_names`, `status_history`, `raw_json` TEXT, `source_order` INTEGER, `last_sync_at`, `deleted_at`, `created_at`, `updated_at`).
   - Indexes: 25+ indexes including 5 GIN trigram indexes (`idx_reservations_number_trgm`, `idx_reservations_customer_name_trgm`, `idx_reservations_customer_phone_trgm`, `idx_reservations_car_name_trgm`, `idx_reservations_plate_number_trgm`), GIN `idx_reservations_assigned_ids_gin`, partial indexes on `deleted_at IS NULL`, `source_reservation_id`, `has_problem`, `is_source_cancelled`, `is_source_rejected`, `extended_until_date`, `reference_number`, `customer_id_number`, `company_number`, `new_company_name`, `rejected_at`, `cancelled_at`, plus composite status/date/updated indexes.
4. **`extensions`**: `id` (TEXT PK), `extension_number` (UNIQUE), `sequence_number`, `reservation_id` (FK -> `reservations(id) ON DELETE CASCADE`), `reservation_number`, `source_reservation_id`, type/status/payment fields, `extend_days`, text dates/times, `sub_total`, `vat_amount`, `amount` (`NUMERIC(12,2)`), `is_accepted_and_paid`, `synced_at`. Indexes on `reservation_id`, `reservation_number`, `source_reservation_id`.
5. **`assignments`**: `id` (TEXT PK), `reservation_id` (FK -> `reservations(id) ON DELETE CASCADE`), `reservation_number`, `employee_id` (FK -> `employees(id) ON DELETE CASCADE`), `employee_name`, `assigned_by_id`, `assigned_by_name`, `role_type`, `status`, `assigned_at`, `updated_at`. Indexes: `(reservation_id, status)`, `(employee_id, status)`.
6. **`follow_ups`**: `id` (TEXT PK), `reservation_id` (FK -> `reservations(id) ON DELETE CASCADE`), `reservation_number`, `customer_name`, `employee_id`, `employee_name`, `status`, `action`, `notes`, `follow_up_date`, `follow_up_time`, `last_sync_at`, `created_at`, `updated_at`. 6 B-tree indexes.
7. **`follow_up_history`**: `id` (TEXT PK), `follow_up_id`, `reservation_id` (FK -> `reservations(id) ON DELETE CASCADE`), `reservation_number`, `employee_id`, `employee_name`, `change_type`, `previous_*`, `new_*`, `changed_at`. Index: `(reservation_id, changed_at DESC)`.
8. **`problems`**: `id` (TEXT PK), `problem_number` (UNIQUE), `reservation_id` (FK -> `reservations(id) ON DELETE SET NULL`), `reservation_number`, `customer_name`, `created_by_*`, `assigned_employee_ids` (JSONB), `assigned_employee_names` (JSONB), `description`, `priority`, `status`, `created_at`, `updated_at`, `last_sync_at`, `deleted_at`, `customer_id`, `ticket_type`. Indexes include GIN `idx_problems_assigned_gin` and B-tree indexes.
9. **`issues`**: `id` (TEXT PK), `problem_number` (UNIQUE), `reservation_id` (FK -> `reservations(id) ON DELETE SET NULL`), identical core structure to `problems` for Sheets compatibility (`ticket_type`, `customer_id`).
10. **`problem_updates`**: `id` (TEXT PK), `problem_id` (FK -> `problems(id) ON DELETE CASCADE`), `reservation_number`, `employee_*`, `previous_*`, `new_*`, `note`, `created_at`. Index: `(problem_id, created_at DESC)`.
11. **`activity_log`**: `id` (TEXT PK), `user_id`, `user_name`, `user_role`, `action_type`, `entity_type`, `entity_id`, `details`, `changes` (JSONB), `log_date`, `log_time`, `created_at`. Indexes: `created_at DESC`, `(user_id, log_date)`, `(entity_type, log_date, created_at DESC)`.
12. **`notifications`**: `id` (TEXT PK), `recipient_employee_id`, `recipient_role`, `type`, `title`, `message`, `entity_type`, `entity_id`, `event_key`, `is_read`, `deleted_at`, `deleted_by_id`, `created_at`, `updated_at`. Indexes include unique partial `idx_notifications_event_key_unique (event_key, recipient_employee_id, recipient_role) WHERE event_key <> ''`.
13. **`notification_dismissals`**: `notification_id` (FK -> `notifications(id) ON DELETE CASCADE`), `employee_id`, `deleted_at`, **composite PK `(notification_id, employee_id)`**.
14. **`settings`**: `key` (TEXT PK), `value` (TEXT), `updated_by`, `updated_at`. Stores global runtime configuration, UI defaults, and AES-256-GCM encrypted secrets (`rg_token_enc`, `sync_api_secret_enc`) + `crm_sync_version`.
15. **`roles`**: `id` (TEXT PK), `label`, `job_title`, `role`, `permissions` (JSONB), `updated_by`, `updated_at`.
16. **`permissions`**: `key` (TEXT PK), `label`, `"group"`, `is_custom`, `updated_by`, `updated_at`.
17. **`sessions`**: `token_hash` (TEXT PK), `employee_id` (FK -> `employees(id) ON DELETE CASCADE`), `username`, `role`, `expires_at` (TIMESTAMPTZ), `created_at`, `last_seen_at`, `is_revoked` (BOOLEAN). Indexes: `(employee_id, is_revoked, expires_at)`, `(expires_at, is_revoked)`.
18. **`sync_log`**: `id` (TEXT PK), `triggered_by_id`, `triggered_by_name`, `status`, `imported_count`, `updated_count`, `extensions_count`, `pages_fetched`, `error_message`, `duration_ms`, `run_id`, `api_response_ms`, `db_processing_ms`, `failed_count`, `retry_count`, `remaining_count`, `cancelled`, `started_at`, `finished_at`.

#### Sync, Operations & Collaboration Tables (19–27)
19. **`sync_checkpoints`**: `source` (TEXT PK), `last_sync_at`, `last_successful_at`, `last_cursor`, `last_batch_count`, `last_status`, `last_error`, `meta` (JSONB), `updated_at`.
20. **`sheets_mirror_outbox`**: `id` (TEXT PK), `entity_type`, `entity_id`, `record_id`, `operation`, `action`, `payload` (JSONB), `idempotency_key` (partial UNIQUE where non-empty), `status`, `retry_count`, `max_retries`, `next_retry_at`, `locked_at`, `worker_id`, `correlation_id`, `batch_id`, `last_error`, `error_category`, `last_attempt_at`, `started_at`, `finished_at`, `last_success_at`, `last_error_details_json` (JSONB), `error_history_json` (JSONB), `created_at`, `updated_at`, `processed_at`, `synced_at`.
21. **`error_logs`**: `id` (TEXT PK), `context`, `action`, `message`, `stack`, `meta` (JSONB), `created_at`.
22. **`shift_announcements`**: `id` (TEXT PK), `title`, `message`, `tone`, `is_pinned`, `is_active`, `starts_at`, `expires_at`, `created_by_*`, `created_at`, `updated_at`.
23. **`employee_delegations`**: `id` (TEXT PK), `delegate_employee_id` (FK -> `employees(id) ON DELETE CASCADE`), `delegate_employee_name`, `delegated_role`, `granted_by_*`, `reason`, `starts_at`, `expires_at`, `status`, `revoked_*`, `created_at`, `updated_at`.
24. **`reservation_locks`**: `reservation_id` (TEXT PK, FK -> `reservations(id) ON DELETE CASCADE`), `locked_by_*`, `locked_at`, `expires_at` (`NOW() + INTERVAL '2 minutes'`).
25. **`sync_tombstones`**: `id` (TEXT PK), `entity_type`, `entity_id`, `meta` (JSONB), `deleted_at`.
26. **`sync_worker_state`**: `id` (TEXT PK, `'primary'`), `status`, `is_syncing`, `locked_by`, `lock_expires_at`, `auto_sync_enabled`, `interval_seconds`, `interval_value`, `interval_unit`, `last_run_at`, `last_success_at`, `next_run_at`, performance & retry counters, pause/stop control timestamps, `updated_at`.
27. **`schema_migrations`**: `id` (TEXT PK), `description`, `checksum`, `applied_at`. Tracks migrations `2026_11_27_001` through `2026_11_29_015`.

#### Customers & Customer Notes Tables (28–32)
28. **`customers`**: `id` (TEXT PK), `customer_key` (UNIQUE), `full_name`, `phone`, `country_code` (`'+966'`), `normalized_phone`, `email`, `id_number`, `id_type`, `status`, `status_override`, `assigned_employee_*`, `notes`, `tags` (JSONB), `source`, `last_contact_at`, `last_contact_ts` (TIMESTAMPTZ), `created_at`, `updated_at`.
29. **`customer_note_statuses`**: `id` (TEXT PK), `name` (UNIQUE), `description`, `color`, `sort_order`, `is_active`, `is_default`, `allow_agent_select`, `is_closed_status`, `created_by_*`, `created_at`, `updated_at`.
30. **`customer_notes`**: `id` (TEXT PK), `customer_id` (FK -> `customers(id) ON DELETE CASCADE`), `reservation_id` (FK -> `reservations(id) ON DELETE SET NULL`), `reservation_number`, `note_type`, `content`, `created_by_*`, `problem_id`, `problem_number`, `title`, `status_*`, `assigned_employee_*`, `is_internal`, `is_closed`, `closed_*`, `source_section`, `updated_by_*`, `deleted_*`, `created_at`, `updated_at`.
31. **`customer_note_attachments`**: `id` (TEXT PK), `note_id` (FK -> `customer_notes(id) ON DELETE CASCADE`), `customer_id` (FK -> `customers(id) ON DELETE CASCADE`), `file_name`, `mime_type`, `file_size`, `data_url`, `storage_url`, `uploaded_by_*`, `created_at`, `deleted_at`.
32. **`customer_note_history`**: `id` (TEXT PK), `note_id` (**FK -> `customer_notes(id) ON DELETE RESTRICT`**), `customer_id`, `action_type`, `field_name`, `old_value`, `new_value`, `details`, `source_section`, `actor_id`, `actor_name`, `actor_role`, `created_at`.

#### Integrity, Realtime, Idempotency & Health Tables (33–38)
33. **`data_integrity_runs`**: `id` (TEXT PK), `trigger_type`, `run_mode`, `status`, `started_at`, `finished_at`, `duration_ms`, `rg_total_count`, `neon_total_count`, `reviewed_count`, `discrepancies_count`, `summary_json` (JSONB), `scopes_json` (JSONB), `error_message`, `triggered_by_*`.
34. **`data_integrity_issues`**: `id` (TEXT PK), `run_id`, `reservation_id`, `reservation_number`, `discrepancy_type`, `severity`, `source_scope`, `field_name`, `rg_value`, `neon_value`, `rg_snapshot_json` (JSONB), `neon_snapshot_json` (JSONB), `resolution_status`, `resolved_*`, `last_checked_at`, `created_at`, `updated_at`.
35. **`data_integrity_actions`**: `id` (TEXT PK), `issue_id`, `run_id`, `reservation_id`, `reservation_number`, `action_type`, `before_snapshot_json` (JSONB), `after_snapshot_json` (JSONB), `rolled_back`, `rolled_back_*`, `actor_*`, `rollback_supported`, `created_at`.
36. **`realtime_events`**: `seq` (**`BIGSERIAL PRIMARY KEY`**), `id`, `event_type`, `entity_type`, `record_id`, `operation`, `payload` (JSONB), `actor_id`, `actor_name`, `created_at`.
37. **`idempotency_requests`**: `idempotency_key` (TEXT PK), `action`, `response` (JSONB), `created_at`.
38. **`health_center_runs`**: `id` (TEXT PK), `scope`, `overall_status`, `triggered_by_*`, `duration_ms`, `summary_json` (JSONB), `sections_json` (JSONB), `error_message`, `started_at`, `finished_at`.

#### Knowledge Base Tables (39–44)
39. **`kb_companies`**: `id` (TEXT PK), `name`, `normalized_name`, `logo_url`, `short_description`, `images_json` (JSONB), `phone`, `email`, `website`, `status`, `cities_json` (JSONB), `service_types_json` (JSONB), `internal_notes`, `source_company_id` (added in mig 015), `cars_json` (JSONB, added in mig 015), `cars_count` (INTEGER, added in mig 015), `last_synced_at` (TIMESTAMPTZ, added in mig 015), `created_by_*`, `updated_by_*`, `deleted_at`, `created_at`, `updated_at`.
40. **`kb_branches`**: `id` (TEXT PK), `company_id` (FK -> `kb_companies(id) ON DELETE CASCADE`), `branch_name`, `normalized_key`, `city`, `district`, `full_address`, `google_maps_url`, `phone`, `working_hours`, `status`, `services_json` (JSONB), `notes`, `created_by_*`, `updated_by_*`, `deleted_at`, `created_at`, `updated_at`.
41. **`kb_policies`**: `id` (TEXT PK), `title`, `normalized_key`, `description_html`, `description_text`, `section_key`, `category`, `company_id`, `city`, `keywords_json` (JSONB), `attachments_json` (JSONB), `publish_status`, `usage_count`, `search_hit_count`, `created_by_*`, `updated_by_*`, `deleted_at`, `created_at`, `updated_at`.
42. **`kb_faqs`**: `id` (TEXT PK), `question`, `normalized_key`, `answer_html`, `answer_text`, `category`, `company_id`, `keywords_json` (JSONB), `publish_status`, `usage_count`, `search_hit_count`, `created_by_*`, `updated_by_*`, `deleted_at`, `created_at`, `updated_at`.
43. **`kb_quick_replies`**: `id` (TEXT PK), `title`, `normalized_key`, `message_text`, `category`, `keywords_json` (JSONB), `language`, `company_id`, `status`, `usage_count`, `created_by_*`, `updated_by_*`, `deleted_at`, `created_at`, `updated_at`.
44. **`kb_revisions`**: `id` (TEXT PK), `entity_type`, `entity_id`, `action_type`, `title_snapshot`, `before_json` (JSONB), `after_json` (JSONB), `actor_id`, `actor_name`, `created_at`.

### 3.3 Neon-Specific vs Local PostgreSQL Considerations
1. **SSL Configuration:** Neon enforces `sslmode=require`; local Windows PostgreSQL connecting via `127.0.0.1` / `localhost` does not require TLS by default. `backend/db.ts` and `backend/realtime.ts` already handle this automatically via `shouldUseSsl()` when the connection host is `localhost` or `127.0.0.1` (and honor `PGSSLMODE=disable`).
2. **Database Extensions:** Local PostgreSQL must install/enable `pg_trgm` (`CREATE EXTENSION IF NOT EXISTS pg_trgm;`). Optionally enable `pg_stat_statements` in `postgresql.conf` (`shared_preload_libraries = 'pg_stat_statements'`) for full Health Center slow-query stats.
3. **Pooled vs Direct Connections:** Neon serverless uses `max=3` (`allowExitOnIdle: true`); local Windows Express persistent backend defaults to `max=10` (`PG_POOL_MAX`), and local PostgreSQL supports `LISTEN/NOTIFY` cleanly over a persistent `pg.Client` without Neon scale-to-zero cold disconnects.
4. **AES-256-GCM Secret Key Derivation (`RG_ENCRYPTION_KEY`):** Currently, if `RG_ENCRYPTION_KEY` is unset, `backend/serverConfig.ts` uses `DATABASE_URL` as the key seed. Changing `DATABASE_URL` breaks decryption of `settings.rg_token_enc` and `settings.sync_api_secret_enc` unless `RG_ENCRYPTION_KEY` is pinned to the legacy Neon `DATABASE_URL` or those secrets are re-encrypted/supplied via `.env`.

---

## 4. Environment Variables Inventory

Every variable referenced in `api/`, `backend/`, `server.ts`, `scripts/`, `vite.config.ts`, `assets/`, and `src/`:

| Exact Name | Purpose | Side | Required / Optional | Changes During Migration? | Sensitive? |
|---|---|---|---|---|---|
| `DATABASE_URL` | Primary PostgreSQL connection URI | Backend | **Required** | **Yes** -> `postgresql://...@127.0.0.1:5432/rentcrm` | **Yes** |
| `POSTGRES_URL` | Fallback PostgreSQL URI alias (`db.ts`) | Backend | Optional | Remove/update if present | **Yes** |
| `NEON_DATABASE_URL` | Legacy Neon URI alias (`db.ts`, `serverConfig.ts`) | Backend | Optional | Remove on target Windows host (keep in mind for `RG_ENCRYPTION_KEY`) | **Yes** |
| `PGSSLMODE` | Overrides SSL (`disable` for local TCP) | Backend | Optional | Recommended `disable` for local loopback | No |
| `PG_POOL_MAX` | Max `pg.Pool` connections (default 10 Express / 3 Vercel) | Backend | Optional | Optional tuning (e.g., `15–20` on Windows) | No |
| `PG_STATEMENT_TIMEOUT_MS` | Statement timeout in ms (default `25000`) | Backend | Optional | Keep or tune | No |
| `PG_QUERY_TIMEOUT_MS` | Driver query timeout in ms (default `30000`) | Backend | Optional | Keep or tune | No |
| `RG_ENCRYPTION_KEY` | Explicit AES-256-GCM seed for `settings.*_enc` | Backend | **Critical Recommended** | **Yes** -> Set explicitly before switching `DATABASE_URL` | **Yes** |
| `SYNC_API_SECRET` | Shared secret authenticating GAS `/api/sync` & outbox calls | Backend | Required (or DB) | Keep identical to GAS `ScriptProperties` | **Yes** |
| `RG_TOKEN` | Rental Gate API Bearer token | Backend | Required (or DB) | Preserve existing value | **Yes** |
| `RG_API_BASE_URL` | Rental Gate API base (`https://api.rentalgate.net/api`) | Backend | Optional | Keep as-is | No |
| `GAS_WEBAPP_URL` | Google Apps Script Web App `/exec` URL | Backend | Optional (if in DB) | Keep as-is | Semi-sensitive |
| `CONNECTION_MODE` | Forces `neon`, `gas`, or `sandbox` | Backend | Optional | Keep `neon` (internal DB mode identifier) | No |
| `SETUP_ADMIN_PASSWORD` / `SEED_ADMIN_PASSWORD` | Fallback admin setup/seed verification password | Backend | Optional | Keep if used | **Yes** |
| `PORT` | HTTP listen port for `server.ts` (default `3000`) | Backend | Optional | Set e.g. `3000` (or `4000`) on Windows | No |
| `NODE_ENV` | `production` vs `development` in `server.ts` | Backend | Required (`production`) | Set `production` on Windows service | No |
| `DISABLE_HMR` | Disables Vite HMR in dev (`server.ts`, `vite.config.ts`) | Backend/Build | Optional (dev only) | Not used in production service | No |
| `VERCEL_TOKEN` / `VERCEL_PROJECT_ID` / `VERCEL_TEAM_ID` / `VERCEL_DEPLOY_HOOK_URL` | Optional Settings UI auto-push of env vars to Vercel | Backend | Optional | Remove on Windows or keep disabled | **Yes** |
| `VITE_BACKEND_API_URL` | Build-time default backend API URL injected into `index.html` | Frontend (Build) | Optional | Depends on Option A routing (Vercel rewrite vs direct subdomain) | No |
| `VITE_GAS_WEBAPP_URL` | Build-time default GAS `/exec` URL (only used if backend is unavailable) | Frontend (Build) | Optional | Keep empty or existing | No |
| `VITE_BUILD_VERSION` / `VITE_BASE_PATH` | Optional build version tag and asset base path | Frontend (Build) | Optional | Keep default (`/`) on Vercel | No |
| `VERCEL`, `VERCEL_ENV`, `VERCEL_URL`, `VERCEL_PROJECT_PRODUCTION_URL`, `VERCEL_REGION`, `VERCEL_GIT_COMMIT_SHA`, `VERCEL_DEPLOYMENT_ID`, `AWS_LAMBDA_FUNCTION_NAME`, `K_SERVICE`, `K_REVISION`, `CLOUD_RUN_JOB`, `CLOUD_RUN_REGION`, `FUNCTION_REGION`, `GITHUB_ACTIONS`, `GITHUB_PAGES`, `GITHUB_SHA` | Platform-injected runtime/CI detection flags | Auto-injected | System | Never set manually on Windows | No |

---

## 5. Target Architecture Comparison (Option A vs Option B)

### Option A: Persistent Express Backend on Windows + Cloudflare Named Tunnel (Vercel Hosts Frontend)
- **Topology:** Browser -> Vercel (`https://rentcrm-zeta.vercel.app`) -> [Vercel `/api/*` Rewrite OR Direct `https://api.<domain>`] -> Cloudflare Edge -> `cloudflared` outbound tunnel -> Windows `127.0.0.1:3000` (`server.ts` Express + `autoSyncWorker`) -> `127.0.0.1:5432` PostgreSQL.
- **Database Safety:** PostgreSQL port `5432` is never exposed externally. Only HTTPS API endpoints (`/api/crm`, `/api/sync`, `/api/health`, `/api/events`, `/api/version`) are exposed through Cloudflare Tunnel.
- **Compatibility with Existing Codebase:**
  - Uses existing `server.ts`, `backend/router.ts`, `backend/db.ts` (`pg.Pool` transactions & savepoints), `backend/autoSyncWorker.ts`, and `backend/realtime.ts` (`pg_notify` + SSE `/api/events`) without rewriting ~20,000 lines of SQL/backend code.
  - Only **one** network hop between Backend and PostgreSQL (`<1ms` loopback latency), preserving multi-query `ACID` transaction performance (`ingestIncrementalSyncBatch`, `savepoint` repair, bulk `unnest` upserts).
  - Unlocks real-time SSE (`/api/events`) and native 24/7 `autoSyncWorker` that Vercel serverless lacked.
  - GAS `NEON_SYNC_URL` points directly to `https://api.<domain>/api/sync` (or `https://rentcrm-zeta.vercel.app/api/sync` if proxied), eliminating Vercel 10s–60s serverless function timeouts on large syncs.

### Option B: Keep Backend on Vercel Serverless + Dedicated Local DB HTTP API Bridge on Windows
- **Topology:** Browser -> Vercel Serverless (`/api/crm`, `/api/sync`) -> Cloudflare Tunnel -> Windows DB HTTP Bridge -> `127.0.0.1:5432` PostgreSQL.
- **Why Option B is Problematic for This Repository:**
  1. `backend/queries.ts`, `backend/syncService.ts`, `backend/healthCenter.ts`, and `backend/db.ts` execute complex multi-step `withTransaction()` blocks containing nested `SAVEPOINT`s and conditional logic across dozens of SQL statements per request.
  2. Executing each SQL statement over an HTTPS round-trip from Vercel to Windows would multiply latency by 5x–30x per CRM action, risk orphaned database transactions if a Vercel Lambda times out mid-transaction, and require building a custom stateful transaction-session protocol or refactoring thousands of lines into coarse RPCs (which effectively turns the Windows service into Option A's backend anyway).
  3. Preserves Vercel's existing limitations: no SSE `/api/events`, no continuous background `autoSyncWorker`, cold starts, and serverless execution duration limits.

### Recommendation
**Choose Option A (Persistent Express Backend on Windows + Cloudflare Named Tunnel, Frontend on Vercel).**  
Recommended routing detail to resolve during Phase Two:
- **Best Sub-Variant:** Bind a Named Cloudflare Tunnel to a subdomain (e.g., `https://crm-api.<domain>`), **and** configure Vercel `vercel.json` rewrites for `/api/(.*)` -> `https://crm-api.<domain>/api/$1` (plus optional `VITE_BACKEND_API_URL` + Express CORS for direct SSE `/api/events` so SSE isn't subject to Vercel's proxy timeout). If the user has no custom domain on Cloudflare, we evaluate domain onboarding vs Vercel-proxied/tunnel options explicitly in Phase Two.
