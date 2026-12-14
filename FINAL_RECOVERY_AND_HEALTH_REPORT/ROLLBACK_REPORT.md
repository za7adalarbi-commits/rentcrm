# Rollback Report & Safety Procedures

## 1. Safety Guarantee During This Recovery Pass
- **Zero `.env` mutations**: Existing development `DATABASE_URL` and secrets were never modified.
- **Zero destructive database changes**: No `DROP TABLE`, `TRUNCATE`, `DELETE`, or `ALTER` wipes were executed on live data (`556` reservations, `441` customers, `405` extensions, `39,779` outbox rows intact).
- **Backward-Compatible Migrations**: Migrations `001`–`017` are idempotent (`IF NOT EXISTS`); no destructive down-migrations are needed or recommended.

---

## 2. Source Code Rollback Instructions (Per Area)
If a specific change ever needs reverting cleanly without disturbing unrelated fixes, use `git checkout <baseline-commit> -- <file>` selectively:

1. **Frontend Strictly Synced Counters**:
   - Files: `assets/js/app.js`, `src/assets/js/app.js`
   - Action: Keep both files identical (`diff -q assets/js/app.js src/assets/js/app.js`); do NOT revert only one copy.
2. **Supabase Mode Routing & Vercel Env Sync**:
   - Files: `backend/fixedConfig.ts`, `backend/coreBinding.ts`, `backend/serverConfig.ts`, `backend/setupService.ts`, `backend/vercelEnv.ts`
   - Note: Reverting these is NOT recommended unless switching away from `'supabase'`; `CONNECTION_MODE=neon` still works seamlessly with the updated code.
3. **Database Pooling, Transaction Errors & Migrations**:
   - File: `backend/db.ts`
   - Safety note: Reverting `withTransaction` or `activeAcquisitionTimeouts` will re-introduce `25P02` masking and sticky false `critical` pool alerts. Prefer targeted patch edits if ever adjusting pool thresholds (`120s` / `3` queries).
4. **SQL Casts & Auth Self-Heal**:
   - Files: `backend/queries.ts`, `backend/logger.ts`, `backend/syncService.ts`, `backend/auth.ts`
   - Zero schema dependency risk: all explicit casts (`::text`, `::int`, `::timestamptz`) and `42703` self-healing are strictly defensive and safe on both Neon and Supabase PostgreSQL.
5. **Health Center & AutoSync Cron Route**:
   - Files: `backend/healthCenter.ts`, `api/sync.ts`
   - To disable Vercel Cron pulls without rolling back code, simply omit or remove the Vercel Cron schedule or rotate `CRON_SECRET`.
6. **Tests & Reports**:
   - Files: `tests/comprehensiveRecoveryFixes.test.ts`, `tests/layerbaseMigrationAndStability.test.ts`, `FINAL_RECOVERY_AND_HEALTH_REPORT/*`
   - Purely verification/documentation files; safe to remove or retain independently of runtime code.

---

## 3. Database Rollback Rule (Critical)
- **Never run `DROP` / `TRUNCATE`** on `reservations`, `customers`, `extensions`, `follow_ups`, `sheets_mirror_outbox`, or `sync_checkpoints`.
- To revert from Supabase back to Neon after a cutover, restore Vercel/env `DATABASE_URL` -> Neon URL and `CONNECTION_MODE=neon`, restart deployment, and run a read-only Health Center scan.
