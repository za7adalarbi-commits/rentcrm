# Supabase PostgreSQL Migration, Cutover & Rollback Guide

## 1. Pre-Migration Checklist (MANDATORY)
1. **Take a verified backup** of the current database before running any migration:
   ```bash
   pg_dump "$SOURCE_DATABASE_URL" --format=custom --no-owner --no-acl -f backup_pre_supabase_$(date +%Y%m%d_%H%M).dump
   ```
2. **Verify backup integrity**:
   ```bash
   pg_restore --list backup_pre_supabase_*.dump | head -n 40
   ```
3. **Prepare Target Supabase Project**:
   - Copy **Pooler URL** (port `6543`, `?pgbouncer=true`) -> `DATABASE_URL` and `SUPABASE_DATABASE_URL`.
   - Copy **Direct URL** (port `5432`) -> `DIRECT_DATABASE_URL` (used for migrations and `LISTEN/NOTIFY`).
   - Copy **Project URL** -> `SUPABASE_URL`.
   - Copy **Anon Key** -> `SUPABASE_ANON_KEY`.
   - Copy **Service Role Key** -> `SUPABASE_SERVICE_ROLE_KEY` (**SERVER-SIDE SECRET ONLY — never prefix with `VITE_`**).
   - Set `PG_PROVIDER=supabase`, `CONNECTION_MODE=supabase`, and `ENABLE_LEGACY_GAS_MIRROR=false`.
   - Supply a valid `RG_TOKEN` from Rental Gate API.

## 2. Applying Schema & Data Migration
1. Run base schema against target Supabase **Direct URL**:
   ```bash
   psql "$DIRECT_DATABASE_URL" -v ON_ERROR_STOP=1 -f database/schema.sql
   ```
2. Run the additive Supabase architecture upgrade:
   ```bash
   psql "$DIRECT_DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/migrations/202612270001_supabase_full_architecture.sql
   ```
3. Migrate historical rows from old PostgreSQL (if moving from Neon/legacy DB):
   ```bash
   npm run db:migrate:pg
   ```
4. Backfill Full-Text Search vectors once after data copy:
   ```sql
   UPDATE reservations SET customer_name = customer_name WHERE search_tsv IS NULL;
   UPDATE kb_articles SET title = title WHERE search_tsv IS NULL;
   ANALYZE reservations, follow_ups, problems, kb_articles, workspace_drafts, notifications;
   ```

## 3. Post-Migration Verification
- Confirm row counts match source DB across `reservations`, `extensions`, `follow_ups`, `problems`, `customers`, `kb_articles`, `workspace_drafts`, `employees`.
- Confirm 0 duplicate `external_id` / `source_reservation_id` rows.
- Confirm RLS is enabled on all personal, shared, and developer-only tables.
- Confirm `GET /api/health` returns `connected: true`, `provider: "supabase"`.
- Run a **manual targeted sync** from Settings/API and verify a `sync_jobs` row completes with accurate `records_received`, `records_inserted`, `records_updated`, `records_unchanged`.

## 4. Rollback Plan
1. Keep the source database untouched in **read-only mode** for at least 7 days post-cutover.
2. All statements in `202612270001_supabase_full_architecture.sql` are **additive and non-destructive** (no dropped tables or removed columns).
3. If cutover fails:
   - Point `DATABASE_URL` / `DIRECT_DATABASE_URL` back to the pre-migration snapshot/source DB.
   - Restart the app server (`restart_dev_server` or redeploy Vercel).
   - Inspect `sync_errors` and `error_logs` before retrying cutover.
4. To revert only the new additive triggers without losing data:
   ```sql
   DROP TRIGGER IF EXISTS trg_rg_enforce_max_workspace_accounts ON employees;
   DROP TRIGGER IF EXISTS trg_rg_kb_article_tsv ON kb_articles;
   DROP TRIGGER IF EXISTS trg_rg_reservation_tsv ON reservations;
   ```
