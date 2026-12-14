# SQL Typing (`42P18`), Schema Compatibility (`42703`), & Transaction (`25P02`) Report

**Overall Status:** `FIXED & VERIFIED`

---

## 1. Historical Failure Patterns Observed
From `error_logs` and live code audit, several recurring PostgreSQL failure signatures undermined stability:
1. **`42P18` / Parameter Type Deduction Failures**:
   - e.g. `"inconsistent types deduced for parameter $13"` and `"CASE types text and timestamp with time zone cannot be matched"`.
   - Caused by passing parameters inside SQL `CASE`, `COALESCE`, `NULLIF`, `IS DISTINCT FROM`, or sub-select expressions without explicit PostgreSQL casts (`::text`, `::int`, `::timestamptz`), especially under PgBouncer / unnamed prepared statements.
2. **`42703` (`column e.ui_overrides does not exist`)**:
   - Logged during authentication queries (`backend/auth.ts`) if a connection hit a schema revision predating `ui_overrides` columns or before startup migrations finished.
3. **`25P02` (`current transaction is aborted, commands ignored until end of transaction block`)**:
   - Logged in `error_logs` (`5` historical occurrences) because inner SQL failures were partially caught or overlaid by rollback/subsequent query errors, masking the original root SQL error.
4. **Silent DDL Skipping in Migrations**:
   - Migrations `006`, `007`, and `008`–`017` swallowed savepoint errors (`runWithSavepoint(..., undefined)`), masking broken DDL while marking migrations applied.

---

## 2. Implemented Code Fixes

### A. Explicit Parameter Casts (`backend/queries.ts`, `backend/logger.ts`, `backend/syncService.ts`)
- **`backend/queries.ts`**:
  - `logActivity` (lines 458–508): explicit `::text`, `::timestamptz` casts on nullable activity metadata.
  - `claimReservation` (lines 2283–2310) & `unclaimReservation` (lines 2361–2382): explicit `::text`, `::timestamptz` parameter typing.
  - `quickUpdateReservationStatus` (lines 2493–2553): typed status/employee/timestamp bindings.
  - `moveFollowUpCard` (lines 2734–2827): explicit `$9::text`, `$2::text` branches (`CASE WHEN $9::text <> '' THEN $9::text ELSE card_type END`) and typed `followup_card_orders` `$1..$5` parameters.
  - `recordNoAnswerFollowUp` (lines 3355–3395): explicit parameter casts.
- **`backend/logger.ts`** (lines 213–219, 412–422):
  - Explicit `CASE WHEN $2::text <> ''` and `WHERE id = $1::text`.
- **`backend/syncService.ts`**:
  - `sync_checkpoints` upserts (lines 2210–2228, 3398–3419): `COALESCE(NULLIF($2::text, ''), ...)` and `WHERE source = $1::text`.
  - `flushSheetsMirrorOutboxInternal` claim CTE (lines 3998–4418): explicit `$3::text`, `LIMIT $2::int`, `worker_id = $1::text`.

### B. Authentication Self-Healing (`backend/auth.ts`, lines 439–479)
- `requireAuth` catches PostgreSQL `42703` (`e.ui_overrides` missing), calls `ensureUiOverridesColumns(executor)`, and retries the auth lookup once.
- If DDL cannot run (e.g., restricted role/read-only replica), falls back safely to selecting `'{}'::jsonb AS ui_overrides` so user authentication never crashes.

### C. Transaction Error Preservation (`backend/db.ts`)
- `withTransaction` captures and attaches `firstTxError` (`rootCauseMessage`, `code`, `pgSqlSnippet`, `cause`) onto `TRANSACTION_ABORTED` errors instead of letting secondary `25P02` messages obscure the root SQL error.
- `runWithSavepoint` rethrows `25P02` / rollback errors strictly rather than silently returning fallback values.
- Removed error-swallowing `runWithSavepoint(..., undefined)` around mandatory DDL in migrations `006`, `007`, and `008`–`017`.

---

## 3. Verification (`FIXED & VERIFIED`)
All behaviors above are directly verified by automated tests in `tests/comprehensiveRecoveryFixes.test.ts`:
- Capturing `firstTxError` + SQL snippet when a query triggers an abort (`25P02`).
- Executing `claimReservation`, `quickUpdateReservationStatus`, `moveFollowUpCard`, `logActivity`, and `logger` queries with explicit casts verified in SQL assertions.
- Reproducing `42703` on `requireAuth` and verifying both auto-heal retry and read-only `'{}'::jsonb` fallback.
- Confirming failed DDL inside migration `008` blocks recording into `schema_migrations`.
