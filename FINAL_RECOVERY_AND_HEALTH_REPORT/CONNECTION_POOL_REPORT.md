# Connection Pool Health & Telemetry Report

**Overall Status:** `FIXED & VERIFIED`

---

## 1. Root Cause Identified
In `backend/db.ts` and `backend/healthCenter.ts`, pool exhaustion metrics previously relied on **monotonically increasing lifetime counters**:
- `connectionAcquisitionTimeouts`
- `poolExhaustionCount`

Whenever a transient pool spike occurred earlier in process lifetime, `collectDatabaseHealth` continued evaluating `connectionAcquisitionTimeouts > 0 || poolExhaustionCount > 0` as an ongoing `critical` `pool_exhaustion` incident forever—even when `waitingCount === 0`, `activeQueries === 0`, and subsequent queries succeeded cleanly in milliseconds.

---

## 2. Implemented Fixes

### A. Active vs Historical Pool Pressure (`backend/db.ts`)
- Introduced active pressure tracking fields:
  - `activeAcquisitionTimeouts`
  - `consecutiveHealthyQueriesSinceAcqTimeout`
  - `lastAcquisitionTimeoutAt`
- **Recovery Rules**:
  - Pool saturation clears automatically after **3 consecutive healthy queries** when `waitingCount === 0`, OR after **120 seconds cooldown decay**.
  - Cumulative lifetime totals (`connectionAcquisitionTimeouts`, `poolExhaustionCount`) remain preserved for auditability without falsifying live health status.
- Exposed `recordQuerySuccessForTesting` (lines 3983–4002) and updated `resetPoolTelemetryForTesting()` to reset `activeAcquisitionTimeouts` and `consecutiveHealthyQueriesSinceAcqTimeout`.

### B. Health Center Classification (`backend/healthCenter.ts`, lines 1052–1242)
- `collectDatabaseHealth` evaluates:
  - **Active Critical (`critical`)**: Only triggered when `activeAcquisitionTimeouts > 0 || poolExhausted || dbSessionUtilizationPct >= 95`.
  - **Historical Audit Info (`severity: 'info'`, `code: 'pool_exhaustion_historical'`)**: Surfaced when `connectionAcquisitionTimeouts > 0` while active pressure has already recovered (`activeAcquisitionTimeouts === 0`).
- Added `'supabase_postgresql'` to `affectedComponent` classification for Supabase deployments.

### C. Pool Sizing & PgBouncer Compatibility
Live telemetry captured from `getPoolMetrics()`:
- `maxPoolSize: 3`, `queryConcurrencyLimit: 3`, `heavyConcurrencyLimit: 2`
- `idleTimeoutMs: 10000`, `connectionTimeoutMs: 10000`, `queryTimeoutMs: 30000`, `maxUses: 7500`
- `poolerDetected: true`, `avgQueryTimeMs: 185.1`, `activeAcquisitionTimeouts: 0`, `poolExhausted: false`, `poolUtilizationPct: 0%`

Because the server uses parameterized non-named queries (`$1, $2...`) and bounded concurrency (`maxPoolSize = 3`, serverless-safe limits), it is compatible with Supabase PgBouncer Transaction Pooling (`:6543?pgbouncer=true`).

---

## 3. Verification (`FIXED & VERIFIED`)
Verified in `tests/comprehensiveRecoveryFixes.test.ts`:
- Simulated connection acquisition timeout triggers active `pool_exhaustion`.
- Executing 3 healthy queries (`waitingCount === 0`) clears `activeAcquisitionTimeouts`.
- Re-running `runDatabaseHealthCenterScan(..., { scope: 'database_health' })` confirms `status !== 'critical'`, zero active `pool_exhaustion` error, and presence of `pool_exhaustion_historical` at `severity: 'info'`.
