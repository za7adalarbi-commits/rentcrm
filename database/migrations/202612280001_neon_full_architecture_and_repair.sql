-- =============================================================================
-- ZEYAD Personal Operations Center — Neon PostgreSQL Full Repair Migration
-- Pure PostgreSQL / Neon (NO Supabase auth.users / storage / realtime coupling)
-- Safe & Idempotent: safe to run repeatedly on fresh or existing Neon databases
-- =============================================================================

BEGIN;

-- 1. Fix missing external_id on reservations & backfill safely from source_reservation_id
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS external_id TEXT DEFAULT NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS source_hash TEXT DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS last_sync_at TIMESTAMPTZ DEFAULT NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS source_updated_at TIMESTAMPTZ DEFAULT NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS created_workflow_state TEXT NOT NULL DEFAULT '';

UPDATE reservations
   SET external_id = NULLIF(BTRIM(source_reservation_id), '')
 WHERE (external_id IS NULL OR BTRIM(external_id) = '')
   AND COALESCE(BTRIM(source_reservation_id), '') <> '';

-- Deduplicate external_id safely before creating partial unique index (never delete records)
WITH ranked AS (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY external_id
           ORDER BY (deleted_at IS NULL) DESC, updated_at DESC NULLS LAST, id DESC
         ) AS rn
    FROM reservations
   WHERE external_id IS NOT NULL AND BTRIM(external_id) <> ''
)
UPDATE reservations r
   SET external_id = NULL
  FROM ranked rk
 WHERE r.id = rk.id AND rk.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_reservations_external_id_unique
  ON reservations (external_id)
  WHERE external_id IS NOT NULL AND BTRIM(external_id) <> '';

CREATE INDEX IF NOT EXISTS idx_reservations_external_id_lookup
  ON reservations (external_id)
  WHERE deleted_at IS NULL AND external_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_reservations_source_id_active
  ON reservations (source_reservation_id)
  WHERE deleted_at IS NULL AND COALESCE(source_reservation_id, '') <> '';

CREATE INDEX IF NOT EXISTS idx_reservations_number_active
  ON reservations (reservation_number)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_reservations_status_end_active
  ON reservations (internal_status, original_status_code, end_date)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_reservations_company_end_active
  ON reservations (company_name, end_date)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_reservations_updated_desc_active
  ON reservations (updated_at DESC)
  WHERE deleted_at IS NULL;

-- 2. Ensure Sync Engine & Monitoring Tables Exist (Pure PostgreSQL)
CREATE TABLE IF NOT EXISTS sync_jobs (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'rental_gate',
  job_type TEXT NOT NULL DEFAULT 'incremental',
  status TEXT NOT NULL DEFAULT 'running',
  triggered_by TEXT NOT NULL DEFAULT 'system',
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ DEFAULT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  records_received INTEGER NOT NULL DEFAULT 0,
  records_inserted INTEGER NOT NULL DEFAULT 0,
  records_updated INTEGER NOT NULL DEFAULT 0,
  records_unchanged INTEGER NOT NULL DEFAULT 0,
  records_failed INTEGER NOT NULL DEFAULT 0,
  checkpoint_before JSONB NOT NULL DEFAULT '{}'::jsonb,
  checkpoint_after JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_summary TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_sync_jobs_started_desc ON sync_jobs (started_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_jobs_status ON sync_jobs (status, started_at DESC);

CREATE TABLE IF NOT EXISTS sync_errors (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT 'rental_gate',
  external_id TEXT NOT NULL DEFAULT '',
  error_type TEXT NOT NULL DEFAULT 'SYNC_ERROR',
  error_message TEXT NOT NULL DEFAULT '',
  retry_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sync_errors_status_created ON sync_errors (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_errors_ext ON sync_errors (external_id) WHERE external_id <> '';

CREATE TABLE IF NOT EXISTS sync_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'rental_gate',
  external_id TEXT NOT NULL DEFAULT '',
  event_type TEXT NOT NULL DEFAULT 'updated',
  old_hash TEXT NOT NULL DEFAULT '',
  new_hash TEXT NOT NULL DEFAULT '',
  changed_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sync_events_processed_desc ON sync_events (processed_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_events_ext ON sync_events (external_id) WHERE external_id <> '';

-- 3. Drafts & Draft Reservations Link Table (Pure PostgreSQL)
ALTER TABLE workspace_drafts ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS draft_reservations (
  id TEXT PRIMARY KEY,
  draft_id TEXT NOT NULL REFERENCES workspace_drafts(id) ON DELETE CASCADE,
  reservation_id TEXT DEFAULT NULL,
  external_id TEXT NOT NULL DEFAULT '',
  reservation_number TEXT NOT NULL DEFAULT '',
  created_by_id TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_draft_reservations_draft_id ON draft_reservations (draft_id);
CREATE INDEX IF NOT EXISTS idx_draft_reservations_res_num ON draft_reservations (reservation_number) WHERE reservation_number <> '';
CREATE INDEX IF NOT EXISTS idx_draft_reservations_ext_id ON draft_reservations (external_id) WHERE external_id <> '';

CREATE TABLE IF NOT EXISTS draft_revisions (
  id TEXT PRIMARY KEY,
  draft_id TEXT NOT NULL REFERENCES workspace_drafts(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 1,
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  saved_by_id TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_draft_revisions_draft_ver ON draft_revisions (draft_id, version DESC);

-- 4. Extensions lookup index (status + payment)
CREATE INDEX IF NOT EXISTS idx_extensions_res_paid
  ON extensions (reservation_id, is_accepted_and_paid, end_date DESC);

-- 5. Follow-ups & Problems operational indexes
CREATE INDEX IF NOT EXISTS idx_follow_ups_res_id_updated
  ON follow_ups (reservation_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_problems_res_id_active
  ON problems (reservation_id, status)
  WHERE deleted_at IS NULL;

-- 6. AI Assistant tables & indexes
CREATE INDEX IF NOT EXISTS idx_ai_conversations_user_updated_desc
  ON ai_conversations (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_messages_conv_time
  ON ai_messages (conversation_id, created_at ASC);

-- 7. Record migration idempotently
INSERT INTO schema_migrations (id, description, checksum, applied_at)
VALUES (
  '202612280001_neon_full_architecture_and_repair',
  'Neon PostgreSQL migration: external_id backfill, unique partial index, sync/monitoring/draft/AI indexes',
  'neon_repair_v1',
  NOW()
)
ON CONFLICT (id) DO NOTHING;

COMMIT;
