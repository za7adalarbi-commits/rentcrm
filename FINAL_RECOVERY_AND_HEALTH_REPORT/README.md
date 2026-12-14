# Rental Gate CRM — Final Recovery & Data Health Report Index

**Date:** 2026-12-14  
**Scope:** Full-Stack Engineering Recovery (Frontend, Backend, PostgreSQL / Supabase Architecture, Transactions & SQL Typing, Connection Pooling, Outbox Mirror, Google Apps Script, AutoSync Worker, Rental Gate Reconciliation, Security, Automated Verification, and Data Health Audit)

---

## Overall Honest Recovery Summary

| Category | Honest Status | Summary |
|---|---|---|
| Frontend Strict-Mode JS Counters (`app.js` / `src/assets/js/app.js`) | `FIXED & VERIFIED` | Undeclared `receivedEventsCount`, `processedEventsCount`, `failedEventsCount` declared; `tsc --checkJs` = 0 errors; both files byte-identical; headless Chromium desktop & mobile clean |
| Supabase PostgreSQL First-Class Architecture | `PARTIALLY FIXED` | Code/config/pooler/CLI/Vercel sync fully supports `'supabase'` with zero fallback to Neon (`FIXED & VERIFIED` in code & tests). Live `.env` / production `DATABASE_URL` cutover remains `BLOCKED` on user provisioning the target Supabase URL |
| SQL Typing (`42P18`), Missing Columns (`42703`), & Transaction Recovery (`25P02`) | `FIXED & VERIFIED` | Explicit SQL casts across `queries.ts`, `logger.ts`, `syncService.ts`; `auth.ts` self-heals `ui_overrides`; `withTransaction` preserves root `firstTxError`; strict migrations 006–017 |
| Connection Pool Health & Telemetry Classification | `FIXED & VERIFIED` | Active pressure (`activeAcquisitionTimeouts`) decoupled from lifetime historical counters; 3-query + 120s decay recovery; historical events downgraded to `info` |
| Outbox Pattern (`sheets_mirror_outbox`) | `PARTIALLY FIXED` | Claim CTE casts, idempotency, backoff, `deleteAllReservations` quarantine, and batch pacing fixed (`FIXED & VERIFIED`). Live drain of backlog (`22,588` pending / `8,622` failed / `1,654` dead-letter) + live GAS receipt parity is `FIXED - NOT VERIFIED` pending GAS `/exec` redeploy & manual batch replay |
| Google Apps Script (`NeonSync.gs`) | `FIXED - NOT VERIFIED` | Frozen-row safety, auth verification, and payload handling verified in Node `vm` tests; live `/exec` Web App redeploy & secret match cannot be executed from offline workspace |
| AutoSync Worker & Vercel Cron | `PARTIALLY FIXED` | Stale lease detection in `healthCenter.ts` & `GET /api/sync?action=runAutoSyncTick` fixed & verified (`FIXED & VERIFIED`). Live RG API pull currently `BLOCKED` by expired `RG_TOKEN` (`HTTP 401`) |
| Rental Gate Data Reconciliation | `PARTIALLY FIXED` | Pagination (`fetchPaged`) 1-based clamping & 459/459 idempotent reconciliation verified in tests; live RG API token refresh (`RG_TOKEN` returning `401 Token has expired`) is `BLOCKED` |
| Security & Secret Hygiene | `FIXED & VERIFIED` | AES-256-GCM token storage, `redactSensitiveText`, RBAC guards on developer health endpoints, `CRON_SECRET` / `SYNC_API_SECRET` validation, zero secrets in repo or reports |
| Schema & Triggers Detection (`healthCenter.ts`) | `FIXED & VERIFIED` | `diffSchemaManifest` checks all 11 `trg_rg_bump_rv_*` triggers when `triggersChecked: true`; read-only dev DB check confirms 0 missing tables/columns/indexes/triggers |

---

## Report Directory (All 16 Files)

1. [EXECUTIVE_SUMMARY.md](./EXECUTIVE_SUMMARY.md) — Executive overview of root causes, code changes, verified checks, live read-only telemetry, and external blockers.
2. [DATABASE_SUPABASE_REPORT.md](./DATABASE_SUPABASE_REPORT.md) — Supabase first-class integration across `db.ts`, `fixedConfig.ts`, `coreBinding.ts`, `serverConfig.ts`, `setupService.ts`, and `vercelEnv.ts`.
3. [FRONTEND_ERRORS_REPORT.md](./FRONTEND_ERRORS_REPORT.md) — Strict-mode counter fixes, asset sync parity, `tsc --checkJs` audit, and Playwright browser inspection.
4. [SQL_AND_TRANSACTIONS_REPORT.md](./SQL_AND_TRANSACTIONS_REPORT.md) — Explicit PostgreSQL type casts (`42P18`), `ui_overrides` self-heal (`42703`), `25P02` root-cause propagation, and strict migrations.
5. [CONNECTION_POOL_REPORT.md](./CONNECTION_POOL_REPORT.md) — Pool saturation false-positive elimination, recovery thresholds, and Supabase `:6543` transaction pooler readiness.
6. [OUTBOX_RECOVERY_REPORT.md](./OUTBOX_RECOVERY_REPORT.md) — Live read-only Outbox metrics, CTE parameter casts, backoff, quarantine safeguards, and safe draining procedure.
7. [GOOGLE_APPS_SCRIPT_REPORT.md](./GOOGLE_APPS_SCRIPT_REPORT.md) — Mirror-only GAS architecture, `NeonSync.gs` safeguards, and pending Web App `/exec` verification steps.
8. [AUTOSYNC_REPORT.md](./AUTOSYNC_REPORT.md) — Background sync worker, stale lease flagging, Vercel Cron `GET /api/sync?action=runAutoSyncTick`, and checkpoint cursors.
9. [RENTAL_GATE_DATA_RECONCILIATION.md](./RENTAL_GATE_DATA_RECONCILIATION.md) — Pagination & idempotent reconciliation verification plus live read-only entity/anomaly counts.
10. [SECURITY_REPORT.md](./SECURITY_REPORT.md) — Auth, RBAC, token encryption, log redaction, cron secret verification, and static security posture.
11. [TEST_RESULTS.md](./TEST_RESULTS.md) — Complete output ledger for `npm test` (420/420), `tsc --noEmit`, `tsc --checkJs`, `vite build`, and Playwright desktop/mobile checks.
12. [FIXES_CHANGELOG.md](./FIXES_CHANGELOG.md) — File-by-file inventory of all modified source files and test suites.
13. [REMAINING_ERRORS.md](./REMAINING_ERRORS.md) — Honest accounting of every `OPEN`, `BLOCKED`, or `FIXED - NOT VERIFIED` external dependency.
14. [ROLLBACK_REPORT.md](./ROLLBACK_REPORT.md) — Safe source rollback guide and strict non-destructive database rules.
15. [FINAL_DATA_HEALTH.md](./FINAL_DATA_HEALTH.md) — Live read-only PostgreSQL telemetry snapshot alongside post-fix Health Center engine behavior.
