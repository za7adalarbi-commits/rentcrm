# Executive Summary — Rental Gate CRM Recovery & Audit

## 1. Mission & Architectural Alignment
This recovery pass audited and fixed root-cause defects across the **Rental Gate CRM** codebase to enforce its target production architecture:
- **Vercel** hosts Frontend, Express/serverless API routes, and scheduled Cron ticks.
- **PostgreSQL (Supabase PostgreSQL / Neon PostgreSQL)** serves as the **Single Source of Truth**.
- **Google Sheets / Google Apps Script (`NeonSync.gs`)** operates strictly as a secondary reporting/backup mirror fed via `sheets_mirror_outbox`.

All fixes were implemented at the root code, SQL, transaction, and telemetry layers without modifying `.env` or running destructive SQL against the live database.

---

## 2. Core Root Causes Resolved

1. **Frontend Strict-Mode Runtime Errors (`FIXED & VERIFIED`)**:
   - In `assets/js/app.js` and `src/assets/js/app.js`, strict-mode counters (`receivedEventsCount`, `processedEventsCount`, `failedEventsCount`) were assigned before declaration, causing `ReferenceError` breaks during SSE/event processing.
   - Added module-level `var` declarations and verified byte-for-byte parity between `assets/js/app.js` and `src/assets/js/app.js` plus zero undeclared identifiers via `npx tsc --allowJs --checkJs --noEmit`.

2. **Supabase PostgreSQL Provider Block & Silent Neon Fallback (`PARTIALLY FIXED`)**:
   - Previous code rejected Supabase hosts as unapproved (`UNAPPROVED_DB_PROVIDER`) and omitted `'supabase'` from `FixedConnectionMode`, `setupService.ts`, and `vercelEnv.ts`.
   - `backend/db.ts`, `backend/fixedConfig.ts`, `backend/coreBinding.ts`, `backend/serverConfig.ts`, `backend/setupService.ts`, and `backend/vercelEnv.ts` now support Supabase as a first-class primary PostgreSQL target (including `:6543` PgBouncer pooler detection) with **zero silent fallback to Neon**.
   - **External blocker**: Switching `.env` / Vercel `DATABASE_URL` and migrating live rows into the target Supabase project awaits user credentials (`BLOCKED`).

3. **SQL Parameter Typing (`42P18`), Missing `ui_overrides` (`42703`), & Transaction Masking (`25P02`) (`FIXED & VERIFIED`)**:
   - Added explicit `::text`, `::int`, and `::timestamptz` PostgreSQL parameter casts across `backend/queries.ts`, `backend/logger.ts`, and `backend/syncService.ts`.
   - Hardened `requireAuth` in `backend/auth.ts` to auto-heal `42703` (`column e.ui_overrides does not exist`) via `ensureUiOverridesColumns` and safely degrade to `'{}'::jsonb` if DDL is restricted.
   - Updated `withTransaction` and `runWithSavepoint` in `backend/db.ts` to preserve `firstTxError` instead of masking root failures behind PostgreSQL `25P02`, and removed error-swallowing DDL wrappers from migrations `006`–`017`.

4. **Connection Pool False-Critical Exhaustion (`FIXED & VERIFIED`)**:
   - Lifetime counters (`connectionAcquisitionTimeouts`, `poolExhaustionCount`) previously kept the Health Center permanently stuck in `critical` state long after transient pressure cleared.
   - Split active pressure telemetry (`activeAcquisitionTimeouts`) with automatic recovery (3 consecutive healthy queries with `waitingCount === 0`, or 120s cooldown decay) and downgraded past incidents to `severity: 'info'` (`pool_exhaustion_historical`).

5. **Health Center Blind Spots & Vercel Cron Trigger (`FIXED & VERIFIED`)**:
   - `diffSchemaManifest` now checks all 11 `trg_rg_bump_rv_*` triggers when `triggersChecked: true`.
   - `collectSyncHealth` now checks expired locks on both `primary` and `outbox_mirror` workers (`stale_worker_lease`) and avoids false `critical` alerts when `auto_sync_enabled === false` with no prior run.
   - `api/sync.ts` now accepts authenticated `GET /api/sync?action=runAutoSyncTick` via `SYNC_API_SECRET` or `CRON_SECRET` for Vercel Cron scheduling.

---

## 3. Live Read-Only Dev Database Snapshot (Verified Safe Queries Only)

Executed strictly `SELECT`-only inspection against the configured dev database (`.env` untouched):
- **Provider / Schema**: `Neon PostgreSQL` | `48` live public tables (`47` manifest tables + `1` extra), `19` applied migrations, `0` missing tables, `0` missing columns, `0` missing indexes, `0` missing triggers, `0` constraint mismatches.
- **Core Records**: `556` active reservations (`0` soft-deleted, `556` with `source_reservation_id`), `441` customers, `405` extensions, `15` follow-ups (`9,315` history entries), `9` employees, `5,186` activity logs.
- **Relational Integrity Counters**: `0` duplicate `source_reservation_id` values, `0` orphan `follow_ups`, `0` orphan `extensions`, `0` orphan `customer_notes`, `0` long numeric swapped reservation numbers, `0` customers missing phone, `0` reservations missing `customer_id`. (`74` rows exist in historical `data_integrity_issues`.)
- **Outbox Mirror Queue (`sheets_mirror_outbox`: `39,779` rows)**: `22,588` `pending`, `8,622` `failed`, `6,848` `completed`, `1,654` `dead_letter`, `67` `retry` (`0` missing `idempotency_key`; `32` `deleteAllReservations` safely quarantined as `dead_letter`).
- **AutoSync Checkpoint (`sync_checkpoints` & `sync_worker_state`)**: `rental_gate_direct` last succeeded `2026-12-07T07:20:35.898Z`; latest attempts (`2026-12-13T17:02:39Z`) failed with `RG_API_UNAUTHORIZED_401` (`Token has expired`).

---

## 4. Automated Verification Summary

| Check | Command / Tool | Result |
|---|---|---|
| Unit & Integration Test Suite | `npm test` (`tsx --test tests/*.test.ts`) | **PASS — 420 / 420** (0 failed) |
| TypeScript Compiler Check | `npm run lint` (`tsc --noEmit`) | **PASS — 0 errors** |
| Frontend Vanilla JS Undeclared Check | `npx tsc --allowJs --checkJs --noEmit --target es2022 --lib es2022,dom assets/js/*.js` | **PASS — 0 `TS2304`/`TS2552` errors** |
| Production Bundle Build | `npm run build` (`vite build`) & `compile_applet` | **PASS** |
| Browser Visual & Console Audit | `playwright-cli` on `http://localhost:3000` (`1440x900` & `390x844`) | **PASS — 0 console errors, 0 warnings, `GET /api/health` 200 OK** |

---

## 5. External Blockers Remaining Outside Codebase
1. **Live Supabase Cutover (`BLOCKED`)**: Target Supabase `DATABASE_URL` / `DIRECT_DATABASE_URL` must be configured in `.env` / Vercel and initial schema + data migrated.
2. **Rental Gate API Token Expired (`BLOCKED`)**: Saved `rg_token_enc` in dev DB returns `HTTP 401 Token has expired` from Rental Gate API (`last_success_at: 2026-12-07T07:20:20Z`). User must supply a fresh valid token in Settings to resume live pulls.
3. **Google Apps Script Live Verification (`FIXED - NOT VERIFIED`)**: `google-apps-script/NeonSync.gs` is fixed in source and VM tests; redeploying the GAS `/exec` Web App and validating live parity + draining the `sheets_mirror_outbox` backlog must run against the live Apps Script endpoint.
4. **Vercel Production Deploy (`BLOCKED`)**: Updated code is verified locally and ready for `git push` / Vercel deployment.
