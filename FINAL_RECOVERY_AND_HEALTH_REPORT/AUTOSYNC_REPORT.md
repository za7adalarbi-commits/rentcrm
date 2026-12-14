# AutoSync Worker & Scheduled Synchronization Report

**Overall Status:** `PARTIALLY FIXED`  
*(Worker lease monitoring, health false-critical guard, and Vercel Cron `GET /api/sync?action=runAutoSyncTick` endpoint: `FIXED & VERIFIED`; live automatic pull execution from Rental Gate API: `BLOCKED` by expired `RG_TOKEN` returning `HTTP 401`.)*

---

## 1. Live Dev Database Telemetry (Read-Only Snapshot)

### `sync_worker_state`
- **`primary` worker**:
  - `auto_sync_enabled: true`, `interval_seconds: 5` (`5 seconds`)
  - `is_syncing: false`, `locked_by: ""`, `lock_expires_at: null`
  - `last_success_at: 2026-12-07T07:20:20.342Z` (imported `0`, updated `556`, extensions `405`, run `RUN_912522CE2E02`)
  - `last_run_at: 2026-12-13T17:02:39.180Z`, `status: "error"`, `consecutive_errors: 21`, `error_count: 23`
  - `last_error`: `RG_API_UNAUTHORIZED_401 [admin/cancelled-reservations]: توكن Rental Gate غير مصرح به أو منتهي الصلاحية (401) — {"type":"about:blank","title":"Authentication Failed","status":401,"detail":"Token has expired"...}`
- **`outbox_mirror` worker**:
  - `auto_sync_enabled: true`, `interval_seconds: 43200` (`12 hours`)
  - `status: "idle"`, `is_syncing: false`, `error_count: 0`, `consecutive_errors: 0`

### `sync_checkpoints` & `sync_log`
- `sync_checkpoints` (`8` sources): `rental_gate_direct` last succeeded `2026-12-07T07:20:35.898Z`; latest pull on `2026-12-13T17:02:39.578Z` stopped immediately at `401` across RG endpoints (`admin/cancelled-reservations`, `reservation-company-changes/admin/filter`, `reservation-extends/filter`).
- Note: `auto_sync_interval_seconds` in `settings` is currently set very aggressively at `5s`. Once a valid token is restored, a realistic server/cron cadence (`>= 60s`) is recommended to avoid unnecessary API rate pressure (`429`).

---

## 2. Root-Cause Code Fixes Implemented

### A. Vercel Cron / Serverless AutoSync Entrypoint (`api/sync.ts`)
- Previously, serverless `GET` invocations lacked an authenticated Cron tick entrypoint for automatic background pulls when long-lived Node intervals are absent on Vercel.
- Added authenticated **`GET /api/sync?action=runAutoSyncTick`**:
  - Validates Bearer / query secret against `CRON_SECRET` or `SYNC_API_SECRET` using timing-safe comparison.
  - Preserves existing `POST` and `GET ?source=...` behavior untouched.

### B. Stale Worker Lease Detection & False-Critical Fix (`backend/healthCenter.ts`, lines 1917–2606)
- `collectSyncHealth` now queries `lock_expires_at` and `lock_owner` for **both** `primary` and `outbox_mirror` worker rows.
- Detects expired active leases (`stalePrimaryLease` / `staleOutboxLease`) and reports explicit `stale_worker_lease` warnings instead of silently showing workers as healthy while stuck locked.
- Fixed false `critical` error when `lastSyncFailed && !w?.last_success_at && w?.auto_sync_enabled === false` (uninitialized manual-mode sync no longer fires false alarms).

### C. Checkpoint Parameter Casts (`backend/syncService.ts`, lines 2210–2228, 3398–3419)
- Added explicit `::text` casts on `sync_checkpoints` `COALESCE(NULLIF($2::text, ''), ...)` and `WHERE source = $1::text` upserts so checkpoint persistence never fails under typed statement checking.

---

## 3. Verification & Blocker
- **Code & Unit Tests (`FIXED & VERIFIED`)**: Stale lease detection (`primary` & `outbox_mirror`) and `GET /api/sync?action=runAutoSyncTick` auth guards verified in `tests/comprehensiveRecoveryFixes.test.ts`.
- **Live Sync (`BLOCKED`)**: Requires updating the encrypted Rental Gate API token (`rg_token_enc` in Settings / `RG_TOKEN`) because the current live token expired after `2026-12-07`.
