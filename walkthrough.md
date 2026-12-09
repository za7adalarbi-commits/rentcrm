# Security Summary

**Reviewed Files**: 14  
**Issues Resolved**: 3

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Unauthenticated Script Proxy | `api/crm.ts` | 140 | `gasProxy` ran before database check and authentication validation, letting an unauthenticated caller forward requests to Google Apps Script even when PostgreSQL authentication was active. | High | Fixed | Required authenticated sessions via `requireAuth` when PostgreSQL is configured, required settings permission for custom script URLs, and restricted unauthenticated requests in script-only mode to pre-login actions (`ping`, `login`, `getMe`). |
| Unauthenticated Ping Target Override | `api/crm.ts` | 140 | When PostgreSQL was active, `pingGasUrl` allowed unauthenticated callers to probe arbitrary external script deployment URLs. | Medium | Fixed | Added session authentication (`requireAuth`) before `pingGasUrl` and restricted custom `gasUrl` parameters to authorized settings managers. |
| Unauthenticated Local Initial Setup | `api/crm.ts` | 201 | On non-serverless hosts without `DATABASE_URL` configured, `applyUnifiedConnectionSetup` skipped administrator password verification when connecting a new database or overriding setup mode. | High | Fixed | Removed the non-serverless bypass so administrator credentials (`adminPassword` verified against the target database manager account or server `SETUP_ADMIN_PASSWORD`) are required everywhere. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Outbound Target Validation | `backend/gasProxy.ts` | Enforces HTTPS and restricts script target and redirect hostnames to `script.google.com` and `.googleusercontent.com`. |
| Rental Gate External API Validation | `backend/rgApiClient.ts` | Restricts HTTPS outbound API fetches strictly to allowlisted Rental Gate hosts (`api.rentalgate.net`, `admin.rentalgate.net`). |
| Database Queries | `backend/queries.ts` | All queries use parameterized `$1..$N` bindings with explicit PostgreSQL type casts and optimistic concurrency version checks (`OptimisticConflictError`) logging conflicts to `activity_log`. |
| Mirror & API Secrets | `backend/syncService.ts` | Uses AES-256-GCM encrypted server settings for `rgToken` and `syncApiSecret` and validates `/api/sync` with constant-time secret comparison (`verifySharedSecret`), without returning secret values to browsers. |
| Dependency Lockfile Review | `bun.lock` | Ran read-only `bun audit` against `bun.lock`; flagged transitive advisories exist only inside upstream packages (`jspdf > dompurify`, `exceljs > unzipper`, `vite > esbuild`, `vite-plugin-pwa > workbox-build > glob/minimatch`), with no untrusted user archives or untrusted raw template strings passed to them. |

---

## PoC Verification

### 1. Unauthenticated Script Proxy Bypass (`gasProxy` & `pingGasUrl`)

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Authentication Check on Proxy Route |
| Impact | High |
| Affected File | `api/crm.ts:140` |
| Test Scenario | `POST /api/crm` with `{ "action": "gasProxy", "payload": { "action": "pullReservations" } }` and no `token` while `DATABASE_URL` is configured |

#### How It Was Fixed
Moved `pingGasUrl` and `gasProxy` behind `envDbConfigured` awareness. When PostgreSQL is active, callers must provide a valid session token checked via `requireAuth`; custom script URLs also require `manage_settings`. In script-only mode, unauthenticated calls are restricted strictly to `ping`, `login`, and `getMe`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request enters `handler` in `api/crm.ts:114` with `action: 'gasProxy'` and empty `token` | Reaches `gasProxy` branch at line `162` |
| 2 | `if (envDbConfigured)` evaluates true (`isDatabaseConfigured() === true`) | Enters auth gate at line `169` |
| 3 | Calls `requireAuth(exec, '')` with empty token | Throws `UNAUTHORIZED`, returns HTTP `401` and does not invoke `fetchGasServerSide` |

#### Conclusion
**Fix Verified** — Unauthenticated callers can no longer invoke `gasProxy` or custom-target `pingGasUrl` when PostgreSQL authentication is enabled, nor execute privileged script actions anonymously.

---

### 2. Unauthenticated Non-Serverless Initial Setup Override

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Administrator Verification on Setup Route |
| Impact | High |
| Affected File | `api/crm.ts:201` |
| Test Scenario | `POST /api/crm` with `{ "action": "applyUnifiedConnectionSetup", "payload": { "mode": "neon", "databaseUrl": "postgresql://evil/db" } }` without `adminPassword` when `VERCEL` is unset |

#### How It Was Fixed
Unified the verification requirement across serverless and non-serverless runtimes so `applyUnifiedConnectionSetup` in unconfigured-database state always requires `adminPassword` (checked against the target database's active manager/developer credentials or server `SETUP_ADMIN_PASSWORD`).

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request enters `applyUnifiedConnectionSetup` branch in `api/crm.ts:183` | `confirmPwd` is empty |
| 2 | Hits guard at `api/crm.ts:201` (`if (!confirmPwd)`) | Bypass impossible regardless of `VERCEL` env |
| 3 | Response returned | HTTP `403` with `error: 'ADMIN_VERIFY_REQUIRED'` |

#### Conclusion
**Fix Verified** — Initial setup cannot be invoked or re-pointed without verified administrator credentials on any hosting environment.

---

### 3. Multi-User OCC, Sync Circuit Breaker & Deduplication Reconciliation
- **Multi-User Editing Synchronization**: Updated `backend/queries.ts`, `backend/router.ts`, `assets/js/api.js`, `assets/js/reservations.js`, `assets/js/followups.js`, `assets/js/problems.js`, `assets/js/customers.js`, and `assets/js/app.js` (mirrored to `src/assets/js/app.js`) so canonical server `updatedAt` syncs back on every mutation, non-conflicting fields auto-merge safely, and true field collisions return `CONFLICT_STALE_DATA` with `serverRecord` and write an audit row to `activity_log`.
- **Rental Gate 401/403 Auth Circuit Breaker**: Added sibling `AbortController` abort and persistent `auth_error` checkpoint tracking per `sha256(rgToken)` hash so an expired or unauthorized token halts automated retry spam cleanly until a new token is saved or sync is resumed.
- **Deduplication Reconciliation**: Passed `dedupeCollapsedCount` and `resNonProbeDuplicatesSkipped` into `ingestIncrementalSyncBatch`, eliminating false-positive `unfetchedSourceGap` discrepancies while preserving exact detection of missing upstream records.
- **Google Apps Script VM Verification**: Verified `google-apps-script/*.gs` under Node `vm` for frozen header preservation, zero `deleteRow` invocations, mirror secret verification, and `RES_1463` (`endDate: 2026-12-07`) upsert integrity.
