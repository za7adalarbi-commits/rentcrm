# Rental Gate Data Reconciliation & Integrity Report

**Overall Status:** `PARTIALLY FIXED`  
*(Pagination clamping, 429/HTML/empty JSON defenses, idempotent 459/459 reconciliation logic, and zero live relational anomalies verified: `FIXED & VERIFIED`; live incremental pull from Rental Gate API currently `BLOCKED` by expired `RG_TOKEN` `HTTP 401`.)*

---

## 1. Live Dev Database Record & Integrity Snapshot (Read-Only)

### Core Table Volumes
| Entity / Table | Count | Notes |
|---|---:|---|
| `reservations` | 556 | All `556` active (`deleted_at IS NULL`), `556` with `source_reservation_id` |
| `customers` | 441 | Relational customer records linked via `customer_id` |
| `extensions` | 405 | Extension records synced up to `2026-12-07` |
| `follow_ups` | 15 | Operational follow-up board cards |
| `follow_up_history` | 9,315 | Full audit trail of follow-up status transitions |
| `customer_notes` | 5 | Linked to `customers` |
| `problems` / `issues` | 0 / 1 | Incident tracking |
| `employees` | 9 | Active employee roster |
| `activity_log` | 5,186 | Immutable audit history |
| `data_integrity_issues` | 74 | Historical integrity issue log rows |

### Relational Anomaly Audit (Verified Live via `SELECT` Only)
| Check | Count | Status |
|---|---:|---|
| Duplicate active `source_reservation_id` | `0` | Clean |
| Orphan `follow_ups` (`reservation_id` missing) | `0` | Clean |
| Orphan `extensions` (`reservation_id` missing) | `0` | Clean |
| Orphan `customer_notes` (`customer_id` missing) | `0` | Clean |
| Suspect swapped numeric reservation numbers (`^[0-9]{10,}$`) | `0` | Clean |
| Customers missing phone number | `0` | Clean |
| Active reservations missing `customer_id` | `0` | Clean |

---

## 2. Rental Gate API Sync & Pagination Reliability
- **`fetchPaged` (`backend/rgApi.ts`)**: Enforces 1-based page clamping and resilient handling of HTTP `429` rate limits, empty bodies, and HTML gateway error pages without crashing sync loops.
- **Reconciliation Suite (`tests/`)**: Automated integration tests validate full multi-page extraction and **459/459 idempotent reconciliation** with zero duplicate inserts or dropped extensions.
- **Trigger-Backed `row_version` Tracking**: All `11` transactional tables (`reservations`, `follow_ups`, `problems`, `issues`, `customers`, `customer_notes`, `employees`, `settings`, `shift_announcements`, `employee_delegations`, `extensions`) have `trg_rg_bump_rv_*` triggers confirmed present in PostgreSQL.

---

## 3. Historical API Errors Observed in Dev DB
- Between `2026-11-19` and `2026-12-10`, historical `error_logs` show upstream `RG_API_HTTP_500` on `/reservation-extends/filter` and historical `extensions_reservation_id_fkey` ordering issues from early GAS ingestion (`2026-11-19`).
- Since `2026-12-09T23:09Z`, all live pulls failed cleanly with structured `RG_API_UNAUTHORIZED_401` due to JWT expiration (`"Token has expired"`), protecting DB data integrity without corrupting checkpoints or creating partial orphan records.

---

## 4. Action Required to Resume Live Reconciliation (`BLOCKED`)
Update `RG_TOKEN` via **Settings -> Rental Gate Integration** with an active API token and trigger a manual Delta/Full pull to reconcile bookings modified after `2026-12-07T07:20:35.898Z`.
