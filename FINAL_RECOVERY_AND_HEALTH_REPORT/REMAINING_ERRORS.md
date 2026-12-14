# Remaining Errors, Open Items & External Blockers

Every item below cannot be completed automatically inside the local coding sandbox without external credentials, user-provisioned services, or live production actions. Status labels strictly distinguish code fixes already completed from live operational verification.

---

## 1. Live Rental Gate API Token Expired (`BLOCKED`)
- **Evidence (Dev DB `sync_worker_state` & `sync_checkpoints`)**:
  - `primary` worker failed on `2026-12-13T17:02:39Z` (`21` consecutive errors) with:
    `RG_API_UNAUTHORIZED_401 ... "detail":"Token has expired"`
  - Last successful sync occurred on `2026-12-07T07:20:20.342Z` (`556` reservations, `405` extensions).
- **Resolution Step**: Paste a fresh valid `RG_TOKEN` in **Settings -> Rental Gate Integration** (re-encrypted cleanly into `rg_token_enc`) and trigger a reconciliation pull.

---

## 2. Live Supabase Database Cutover (`BLOCKED`)
- **Code Status**: `FIXED & VERIFIED` — `db.ts`, `fixedConfig.ts`, `coreBinding.ts`, `serverConfig.ts`, `setupService.ts`, and `vercelEnv.ts` support Supabase first-class with `:6543` pooler compatibility and zero Neon fallback.
- **Why Blocked**: Dev `.env` intentionally remains on the existing `Neon PostgreSQL` instance (left untouched per safety constraints) because target Supabase `DATABASE_URL` / `DIRECT_DATABASE_URL` credentials have not yet been supplied.
- **Resolution Step**: Supply Supabase pooler + direct URLs, set `CONNECTION_MODE=supabase` / `PG_PROVIDER=supabase`, migrate schema + rows via `DIRECT_DATABASE_URL`, and verify Health Center scan on Supabase.

---

## 3. Google Apps Script `/exec` Redeploy & Outbox Backlog Drain (`FIXED - NOT VERIFIED` / `OPEN`)
- **Evidence (Dev DB `sheets_mirror_outbox`)**:
  - Total queue rows: `39,779` (`22,588` `pending`, `8,622` `failed`, `6,848` `completed`, `1,654` `dead_letter`, `67` `retry`).
  - Last successful GAS batch flush: `2026-12-02T00:54:43.716Z`.
- **Why Partially External**: Updating the Apps Script `/exec` deployment in Google Workspace and executing controlled mirror flushes against live Google Sheets cannot be performed from the local offline workspace.
- **Resolution Step**: Deploy `google-apps-script/NeonSync.gs` as a new Web App version, confirm `SYNC_API_SECRET` matches Script Properties, run Health Center pre-flight auth check, and drain pending/transient batches (`deleteAllReservations` remains quarantined).

---

## 4. Historical Open `error_logs` & `data_integrity_issues` Triage (`OPEN` Operational Hygiene)
- Dev DB still retains `2,250` historical `open` `error_logs` rows (many dating back to `2026-11-19` upstream RG API `500`s and pre-fix extension FK runs) and `74` `data_integrity_issues` rows.
- Verified relational integrity (`SELECT` checks) confirms `0` current orphan `follow_ups`/`extensions`/`customer_notes`, `0` duplicate `source_reservation_id`, and `0` missing customer phones.
- Once live RG Token + Supabase are connected, administrators can resolve/archive pre-fix historical `error_logs` cleanly from Health Center UI without deleting audit history blindly.

---

## 5. Production Vercel Redeployment (`BLOCKED`)
- Local build (`npm run build`), `tsc --noEmit`, `420/420` unit tests, and Playwright runtime audit are clean.
- Deploying to production Vercel requires pushing committed changes and configuring Vercel env vars (`DATABASE_URL`, `DIRECT_DATABASE_URL`, `CONNECTION_MODE=supabase`, `CRON_SECRET`, `SYNC_API_SECRET`).
