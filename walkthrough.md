# Security Summary

**Reviewed Files**: 22  
**Issues Resolved**: 6  
**External / Operational Risks Open**: 3 (Documented below; none expose unauthenticated endpoints)

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Unauthenticated Script Proxy | `api/crm.ts` | 140 | `gasProxy` ran before database check and authentication validation, letting an unauthenticated caller forward requests to Google Apps Script even when PostgreSQL authentication was active. | High | Fixed | Required authenticated sessions via `requireAuth` when PostgreSQL is configured, required settings permission for custom script URLs, and restricted unauthenticated requests in script-only mode to pre-login actions (`ping`, `login`, `getMe`). |
| Unauthenticated Ping Target Override | `api/crm.ts` | 140 | When PostgreSQL was active, `pingGasUrl` allowed unauthenticated callers to probe arbitrary external script deployment URLs. | Medium | Fixed | Added session authentication (`requireAuth`) before `pingGasUrl` and restricted custom `gasUrl` parameters to authorized settings managers. |
| Unauthenticated Local Initial Setup | `api/crm.ts` | 201 | On non-serverless hosts without `DATABASE_URL` configured, `applyUnifiedConnectionSetup` skipped administrator password verification when connecting a new database or overriding setup mode. | High | Fixed | Removed the non-serverless bypass so administrator credentials (`adminPassword` verified against the target database manager account or server `SETUP_ADMIN_PASSWORD`) are required everywhere. |
| Cross-User / Admin SSE Event Exposure | `backend/auth.ts`, `api/events.ts`, `server.ts` | 482 / 145 / 323 | Serverless `api/events.ts` streamed catch-up `realtime_events` and live `change_events` without calling `isSseEventAllowedForSession`, allowing an authenticated agent to observe admin `ActivityLog`, other employees' `Employee` events, or other users' `Notification` payloads. | High | Fixed | Extracted `isSseEventAllowedForSession(ev, session)` into `backend/auth.ts` and enforced it identically across both `api/events.ts` (catch-up loop + live listener) and `server.ts`. |
| Missing HTTP Security Headers | `server.ts`, `api/events.ts`, `vercel.json` | 44 / 109 / 76 | Responses lacked baseline browser hardening headers (`X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`). | Medium | Fixed | Applied `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy: camera=(), microphone=(), geolocation=()` globally in Express (`server.ts`), SSE (`api/events.ts`), and `vercel.json` (preserving iframe embedding compatibility). |
| In-Memory-Only Request Idempotency | `backend/cache.ts`, `backend/queries.ts` | 247 / 3500 | `runWithIdempotency` cached mutation responses only in per-process memory (`WeakMap`), allowing retried follow-up mutations after a serverless cold start to duplicate inserts/updates. | Medium | Fixed | Upgraded `runWithIdempotency` to check and persist responses in PostgreSQL `idempotency_requests` keyed by `idemp:<employeeId>:<action>:<clientRequestId>` and wrapped `updateFollowUp` in it. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Outbound Target Validation | `backend/gasProxy.ts` | Enforces HTTPS and restricts script target and redirect hostnames to `script.google.com` and `.googleusercontent.com`. |
| Rental Gate External API Validation | `backend/rgApiClient.ts` | Restricts HTTPS outbound API fetches strictly to allowlisted Rental Gate hosts (`api.rentalgate.net`, `admin.rentalgate.net`). |
| Database Queries | `backend/queries.ts` | All SQL queries use parameterized `$1..$N` bindings with explicit PostgreSQL casts and optimistic concurrency (`row_version`) checks. |
| Mirror & API Secrets | `backend/syncService.ts` | Uses AES-256-GCM encrypted server settings for `rgToken` and `syncApiSecret` and validates `/api/sync` with constant-time comparison (`verifySharedSecret`). |
| Secret Template Hygiene | `.env.example` | Added `.env.example` containing only empty placeholders (`DATABASE_URL=`, `RG_TOKEN=`, `SYNC_API_SECRET=`, etc.) with zero live secrets. |
| Dependency Lockfile Review | `bun.lock` | Transitive upstream notices exist only in `jspdf > dompurify`, `exceljs > unzipper`, `vite > esbuild`, and `vite-plugin-pwa > workbox-build > glob/minimatch`; no untrusted archives or raw untrusted HTML templates are passed to them. |

---

## PoC Verification

### 1. Unauthenticated Script Proxy Bypass (`gasProxy` & `pingGasUrl`)
| Field | Value |
|---|---|
| Issue Type | Missing Authentication Check on Proxy Route |
| Impact | High |
| Affected File | `api/crm.ts:140` |
| Test Scenario | `POST /api/crm` with `{ "action": "gasProxy", "payload": { "action": "pullReservations" } }` and no `token` while `DATABASE_URL` is configured |

**Step-by-Step Verification**:
1. Request enters `handler` in `api/crm.ts:114` with `action: 'gasProxy'` and empty `token`.
2. `envDbConfigured` evaluates `true` (`isDatabaseConfigured() === true`).
3. Calls `requireAuth(exec, '')`, throwing `UNAUTHORIZED` -> HTTP `401` without invoking `fetchGasServerSide`.
**Conclusion**: **FIXED & VERIFIED**

---

### 2. Unauthenticated Non-Serverless Initial Setup Override
| Field | Value |
|---|---|
| Issue Type | Missing Administrator Verification on Setup Route |
| Impact | High |
| Affected File | `api/crm.ts:201` |
| Test Scenario | `POST /api/crm` with `{ "action": "applyUnifiedConnectionSetup", "payload": { "mode": "neon", "databaseUrl": "postgresql://evil/db" } }` without `adminPassword` when `VERCEL` is unset |

**Step-by-Step Verification**:
1. Request enters `applyUnifiedConnectionSetup` branch in `api/crm.ts:183` with empty `confirmPwd`.
2. Guard `if (!confirmPwd)` rejects regardless of serverless vs. Node runtime, returning HTTP `403` (`ADMIN_VERIFY_REQUIRED`).
**Conclusion**: **FIXED & VERIFIED**

---

### 3. Cross-User & Privileged SSE Event Leakage (`api/events.ts` Parity with `server.ts`)
| Field | Value |
|---|---|
| Issue Type | Inconsistent Role & Ownership Authorization on Real-Time Stream |
| Impact | High |
| Affected Files | `backend/auth.ts:482`, `api/events.ts:145`, `api/events.ts:218`, `server.ts:323` |
| Test Scenario | Authenticated `agent` connects to `/api/events` while `ActivityLog`, `Employee` (`EMP_OTHER`), or `Notification` (`recipientEmployeeId: 'EMP_B'`) events are emitted; unauthenticated `GET /api/events` with no token |

**How It Was Fixed**:
Exported `isSseEventAllowedForSession(ev, session)` from `backend/auth.ts` and wired it into both the catch-up `realtime_events` loop and live `subscribeCrmEvents` callback in `api/events.ts`, as well as `server.ts`:
- `ActivityLog` / `Role` / `Permission` require `manage_employees`, `view_activity`, or manager/developer role.
- `Employee` events require `manage_employees`, manager/developer role, or matching `session.employeeId`.
- `Notification` events filter by `recipientEmployeeId === session.employeeId` or `recipientRole === 'all' || recipientRole === session.role`.

**Verification**:
- Live probe: `GET http://localhost:3000/api/events` (no token) returned HTTP `401`.
- Automated unit assertions in `tests/comprehensiveAuditFixes.test.ts` verified `agentSession` is denied `ActivityLog`, other-employee `Employee`, and other-user `Notification` events while allowed `Reservation` and own `Notification`/`Employee` events (`412/412` passing).
**Conclusion**: **FIXED & VERIFIED** (SSE `?token=` transport limitation due to browser `EventSource` remains documented as an operational item in `FINAL_SYSTEM_AUDIT_REPORT/REMAINING_ISSUES.md`).

---

### 4. Security Response Headers Verification (`server.ts`, `api/events.ts`, `vercel.json`)
| Field | Value |
|---|---|
| Test Scenario | `GET http://localhost:3000/api/health` and `GET http://localhost:3000/api/version` |
| Observed Output | `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()` present on live HTTP 200 responses; `vercel.json` configures the identical headers on `/(.*)`. |
**Conclusion**: **FIXED & VERIFIED**

---

### 5. Follow-ups Mirror Parity, Durable DB Idempotency & Outbox Reliability
- **Follow-ups Full CRUD + GAS Mirror Parity**: `backend/queries.ts` (`updateFollowUp`, `deleteFollowUp`) + `google-apps-script/NeonSync.gs` (`updateFollowUp`, idempotent `deleteFollowUp` using frozen-row-safe `clearContent` compaction, zero `deleteRow`) verified via `tests/comprehensiveAuditFixes.test.ts` and GAS `vm` sandbox.
- **Durable Idempotency**: `backend/cache.ts` (`runWithIdempotency`) persists and replays across fresh executor restarts via `idempotency_requests` and isolates keys per `employeeId`.
- **Outbox Coalescing & Stale Lock Recovery**: `backend/syncService.ts` coalesces redundant unclaimed `pending` snapshots (`upsertReservation`, `upsertEmployee`, `upsertProblem`, `upsertSetting`) and preserves non-timeout `error_category` during stale lock recovery.
**Conclusion**: **FIXED & VERIFIED** (local codebase & tests); **FIXED - NOT VERIFIED** on remote Google Apps Script `/exec` deployment until `NeonSync.gs` is redeployed to script.google.com.
