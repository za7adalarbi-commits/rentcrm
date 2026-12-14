# Google Apps Script (`NeonSync.gs`) Mirror Report

**Overall Status:** `FIXED - NOT VERIFIED` *(Code and VM tests verified; live Google Apps Script Web App `/exec` deployment and live Google Sheet write execution could not be performed from this workspace.)*

---

## 1. Architectural Role
Per mandatory system rules:
- **PostgreSQL (Supabase / Neon)** is the sole source of truth for all operational CRM workflows.
- **Google Apps Script (`google-apps-script/NeonSync.gs`)** is strictly a **one-way backup & reporting mirror** driven asynchronously by `sheets_mirror_outbox`.

---

## 2. Live Checkpoint Evidence (Read-Only Dev DB)
From `sync_checkpoints`:
- `google_apps_script_auth`: `last_status: "ok"`, `last_successful_at: 2026-12-10T06:21:44.497Z`
- `google_apps_script_outbox_auth`: `authValid: true`, `httpStatus: 200`, `requestMethod: "POST->GET"`, `receivedVia: "payload.syncSecret"` (`2026-12-02T00:54:43Z`)
- `google_apps_script_sheets` & `google_apps_script_outbox_receipt`: last successful batch upsert recorded `8` rows (`MIR_CD3B8E56931B`), correlation `COR_027BC97F4AC1`, gracefully paused after 4 batches (`22.4s`).
- Historical `dead_letter` breakdown shows prior failures in live GAS runs were `auth` (`1,287`), `timeout` (`213`), and `sheet_frozen` (`122`) before recent hardening.

---

## 3. Code Verification Status
- `google-apps-script/NeonSync.gs` handles:
  - Secret verification (`SYNC_API_SECRET`) via payload/header normalization across Apps Script `POST` redirects (`POST->GET`).
  - Idempotent batch mirror actions (`syncFromNeonMirror`), frozen-row protection guards, and explicit receipt return payload (`receiptCount`, `batchId`) matched by `backend/syncService.ts`.
  - Quarantined protection preventing destructive bulk sheet wipes (`deleteAllReservations` blocked on backend and guarded on GAS).
- **Test Coverage**: Unit/VM test suites in `tests/` validate GAS script logic, secret checks, and receipt verification (`420/420` passing).

---

## 4. Required Manual Verification Steps Outside Workspace (`BLOCKED` / Pending Deploy)
1. Open the target Google Apps Script project and ensure `NeonSync.gs` contains the latest repository version.
2. In Apps Script **Project Settings -> Script Properties**, verify `SYNC_API_SECRET` matches the backend `SYNC_API_SECRET` env var cleanly (no trailing whitespace).
3. Publish a **New Deployment version** (`Deploy -> Manage deployments -> Edit -> New version`) on the `/exec` Web App (`Anyone` access as required for server-to-server webhook).
4. Trigger a single test Outbox auth check + 1 small batch (`batchSize: 8`) from Settings / Health Center and verify `google_apps_script_outbox_receipt` updates cleanly.
