# Outbox Recovery & Sheets Mirror Reliability Report

**Overall Status:** `PARTIALLY FIXED`  
*(Codebase CTE SQL casts, claim locks, exponential backoff, `deleteAllReservations` quarantine, and batch controls: `FIXED & VERIFIED`; live backlog replay & live Google Apps Script receipt end-to-end drain: `FIXED - NOT VERIFIED` / `OPEN` operational backlog.)*

---

## 1. Live Read-Only Outbox Telemetry (`sheets_mirror_outbox`)
Captured directly from dev PostgreSQL (`39,779` total rows, `0` rows missing `idempotency_key`):

| Status | Error Category | Count | Operational Meaning |
|---|---|---:|---|
| `pending` | *(none)* | 22,588 | Queued mirror operations awaiting batch flush to Google Sheets |
| `failed` | *(none)* | 8,579 | Failed historical writes (`upsertReservation`, `upsertSetting`, `appendFollowUp`, etc.) |
| `completed` | *(none)* | 6,848 | Successfully mirrored to Google Sheets |
| `dead_letter` | `auth` | 1,287 | Historical GAS `SYNC_API_SECRET` / 401/403 auth mismatches |
| `dead_letter` | `timeout` | 213 | Exceeded retry cap during GAS 22–25s timeouts |
| `dead_letter` | `sheet_frozen` | 122 | Frozen-row / non-frozen sheet protection errors in Sheets |
| `retry` | *(none)* | 67 | Scheduled retry backlog |
| `dead_letter` | `validation` | 32 | Permanent payload validation / quarantined records |
| `failed` | `timeout` | 23 | Transient timeout failures |
| `failed` | `auth` | 20 | Auth failures |

### Safety & Quarantine Check
- **`deleteAllReservations`**: `32` entries remain safely quarantined in `dead_letter` (never re-queued automatically). (`2` entries had completed historically before quarantine enforcement was introduced.)
- **Latest GAS Mirror Checkpoint**: `google_sheets_mirror` & `google_apps_script_outbox_receipt` last succeeded on `2026-12-02T00:54:43.716Z` (`lastBatchSucceeded: 8`, `status: ok`, gracefully paused after 4 batches via `TIME_BUDGET_PAUSE` at `22,657ms` to prevent serverless request timeouts).

---

## 2. Root-Cause Code Fixes Implemented

1. **Outbox Claim CTE Explicit Casts (`backend/syncService.ts`, lines 3998–4418)**:
   - Added explicit `$3::text`, `LIMIT $2::int`, and `worker_id = $1::text` casts on `flushSheetsMirrorOutboxInternal` claim updates so PgBouncer / PostgreSQL never reject parameter types (`42P18`).
2. **Stale Lock Recovery & Lease Safety**:
   - Locks held beyond 5 minutes (`locked_at`) are cleanly reclaimed; concurrent workers use `FOR UPDATE SKIP LOCKED`.
3. **Time-Budget & Batch Sizing Pacing**:
   - Serverless flush limits batch sizes (`8–10` records per GAS round-trip) with safe time-budget breaks (`TIME_BUDGET_PAUSE`) instead of letting Vercel serverless functions hit hard timeouts and leave rows stuck in `processing`.
4. **Strict `deleteAllReservations` Quarantine (`backend/healthCenter.ts`)**:
   - Both `reprocessFailedOutboxBatch` and fallback requeue SQL explicitly exclude `COALESCE(action, '') <> 'deleteAllReservations'` and `QUARANTINED_BULK_DELETE` records.
5. **Typed Retries (`backend/healthCenter.ts`, lines 3512–3620)**:
   - Separates `outbox_transient`, `outbox_auth`, `outbox_sheet_frozen`, `outbox_timeout`, and `outbox_validation`, performing pre-flight GAS auth verification so invalid secrets halt immediately (`haltedByAuth: true`) instead of exhausting retries across thousands of queued rows.

---

## 3. Recommended Safe Operational Drain Sequence (`OPEN` / Operational Task)
1. Confirm live Google Apps Script `/exec` deployment matches `NeonSync.gs` and `SYNC_API_SECRET` matches `GAS_SYNC_SECRET` / Vercel env.
2. Verify Health Center GAS Auth pre-flight returns `authValid: true` (`HTTP 200`).
3. Drain `pending` & transient `retry`/`failed` batches gradually via Outbox batch flush (`batchSize: 8–10`), leaving `deleteAllReservations` permanently quarantined.
4. Once `sheet_frozen` script guards are verified in live Google Sheet, run `outbox_sheet_frozen` controlled replay if needed.
