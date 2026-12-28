-- ============================================================================
-- ZEYAD Personal Operations Center
-- Migration: 202612270001_supabase_full_architecture.sql
-- Purpose:   Additive, idempotent Supabase PostgreSQL upgrade preserving
--            100% of existing tables, IDs, and historical data.
-- Safety:    Non-destructive (no DROP TABLE / DROP CASCADE).
--            Supabase-specific blocks (auth.users, storage, supabase_realtime)
--            are guarded so this file runs cleanly on Supabase & vanilla PG.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. User Profiles & Unified Preferences (5-Account Limit + Dev Exception)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  auth_user_id UUID UNIQUE DEFAULT NULL,
  employee_id TEXT UNIQUE REFERENCES employees(id) ON DELETE SET NULL,
  full_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'suspended')),
  preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_seen_at TIMESTAMPTZ DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_profiles_email_lower ON profiles (LOWER(email)) WHERE email <> '';
CREATE INDEX IF NOT EXISTS idx_profiles_status ON profiles (status, updated_at DESC);

CREATE TABLE IF NOT EXISTS user_preferences (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE,
  theme TEXT NOT NULL DEFAULT 'dark' CHECK (theme IN ('dark', 'light', 'system')),
  language TEXT NOT NULL DEFAULT 'ar' CHECK (language IN ('ar', 'en')),
  timezone TEXT NOT NULL DEFAULT 'Asia/Riyadh',
  dashboard_layout JSONB NOT NULL DEFAULT '{}'::jsonb,
  monitoring_layout JSONB NOT NULL DEFAULT '{}'::jsonb,
  notification_settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Link auth_user_id to auth.users(id) only when running inside Supabase
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'auth' AND table_name = 'users') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'fk_profiles_auth_user_id'
    ) THEN
      ALTER TABLE profiles
        ADD CONSTRAINT fk_profiles_auth_user_id
        FOREIGN KEY (auth_user_id) REFERENCES auth.users(id) ON DELETE SET NULL;
    END IF;
  END IF;
END $$;

-- Database-level enforcement of max 5 non-deleted standard/workspace accounts
-- Uses transaction-scoped advisory lock to prevent concurrent signups bypassing the cap.
CREATE OR REPLACE FUNCTION rg_enforce_max_workspace_accounts()
RETURNS trigger AS $$
DECLARE
  v_active_count INTEGER;
  v_max_accounts CONSTANT INTEGER := 5;
BEGIN
  -- Exempt developer technical exception account from blocking standard limit checks
  IF LOWER(COALESCE(NEW.role, '')) = 'developer' THEN
    RETURN NEW;
  END IF;

  -- Skip check on soft-delete or inactive updates
  IF NEW.deleted_at IS NOT NULL OR LOWER(COALESCE(NEW.status, 'active')) <> 'active' THEN
    RETURN NEW;
  END IF;

  -- Serialize concurrent inserts/reactivations for this workspace
  PERFORM pg_advisory_xact_lock(hashtext('rg_max_workspace_accounts_lock_v1'));

  SELECT COUNT(*)::int
    INTO v_active_count
    FROM employees
   WHERE deleted_at IS NULL
     AND LOWER(COALESCE(status, 'active')) = 'active'
     AND LOWER(COALESCE(role, '')) <> 'developer'
     AND id <> NEW.id;

  IF v_active_count >= v_max_accounts THEN
    RAISE EXCEPTION 'USER_LIMIT_EXCEEDED: Maximum of % active workspace accounts reached.', v_max_accounts
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_rg_enforce_max_workspace_accounts ON employees;
CREATE TRIGGER trg_rg_enforce_max_workspace_accounts
  BEFORE INSERT OR UPDATE OF status, deleted_at, role ON employees
  FOR EACH ROW
  EXECUTE FUNCTION rg_enforce_max_workspace_accounts();

-- ----------------------------------------------------------------------------
-- 2. Reservations Integrity & High-Scale Performance (100,000+ rows)
-- ----------------------------------------------------------------------------
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS external_id TEXT DEFAULT NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS source_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS search_tsv tsvector;

-- Backfill external_id safely from existing source_reservation_id where absent
UPDATE reservations
   SET external_id = NULLIF(TRIM(source_reservation_id), '')
 WHERE external_id IS NULL
   AND TRIM(COALESCE(source_reservation_id, '')) <> '';

-- Unique constraint/index on external_id (partial so legacy blank rows don't collide)
CREATE UNIQUE INDEX IF NOT EXISTS idx_reservations_external_id_unique
  ON reservations (external_id)
  WHERE external_id IS NOT NULL AND external_id <> '';

-- Keyset pagination & high-scale composite indexes
CREATE INDEX IF NOT EXISTS idx_reservations_keyset_start
  ON reservations (start_date DESC, id DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_reservations_keyset_updated
  ON reservations (updated_at DESC, id DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_reservations_company_branch_status
  ON reservations (company_name, branch_name, internal_status)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_reservations_source_hash
  ON reservations (source_hash)
  WHERE source_hash <> '';

-- ----------------------------------------------------------------------------
-- 3. Follow-ups Comments & Activity (Preserving existing follow_ups & problems)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS followup_comments (
  id TEXT PRIMARY KEY,
  followup_id TEXT NOT NULL REFERENCES follow_ups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL DEFAULT '',
  user_name TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_followup_comments_fu_created
  ON followup_comments (followup_id, created_at ASC);

CREATE TABLE IF NOT EXISTS followup_activity (
  id TEXT PRIMARY KEY,
  followup_id TEXT NOT NULL REFERENCES follow_ups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL DEFAULT '',
  user_name TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  old_value JSONB DEFAULT NULL,
  new_value JSONB DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_followup_activity_fu_created
  ON followup_activity (followup_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 4. Knowledge Center Attachments, Relations & Full-Text Search (AR + EN)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS storage_files (
  id TEXT PRIMARY KEY,
  bucket TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  file_size BIGINT NOT NULL DEFAULT 0 CHECK (file_size >= 0),
  entity_type TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  uploaded_by TEXT NOT NULL DEFAULT '',
  is_public BOOLEAN NOT NULL DEFAULT FALSE,
  checksum_sha256 TEXT NOT NULL DEFAULT '',
  deleted_at TIMESTAMPTZ DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (bucket, storage_path)
);
CREATE INDEX IF NOT EXISTS idx_storage_files_entity
  ON storage_files (entity_type, entity_id)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS knowledge_attachments (
  id TEXT PRIMARY KEY,
  knowledge_id TEXT NOT NULL REFERENCES kb_articles(id) ON DELETE CASCADE,
  storage_file_id TEXT REFERENCES storage_files(id) ON DELETE SET NULL,
  storage_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  file_size BIGINT NOT NULL DEFAULT 0 CHECK (file_size >= 0),
  created_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_knowledge_attachments_kb
  ON knowledge_attachments (knowledge_id, created_at DESC);

CREATE TABLE IF NOT EXISTS knowledge_relations (
  id TEXT PRIMARY KEY,
  knowledge_id TEXT NOT NULL REFERENCES kb_articles(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (knowledge_id, entity_type, entity_id)
);
CREATE INDEX IF NOT EXISTS idx_knowledge_relations_entity
  ON knowledge_relations (entity_type, entity_id);

-- Full-Text Search columns + triggers (AR/EN friendly using 'simple' + pg_trgm)
ALTER TABLE kb_articles ADD COLUMN IF NOT EXISTS search_tsv tsvector;
ALTER TABLE kb_policies ADD COLUMN IF NOT EXISTS search_tsv tsvector;
ALTER TABLE kb_faqs ADD COLUMN IF NOT EXISTS search_tsv tsvector;

CREATE OR REPLACE FUNCTION rg_update_kb_article_tsv() RETURNS trigger AS $$
BEGIN
  NEW.search_tsv :=
    setweight(to_tsvector('simple', COALESCE(NEW.title, '')), 'A') ||
    setweight(to_tsvector('simple', COALESCE(NEW.linked_reservation_number, '')), 'B') ||
    setweight(to_tsvector('simple', COALESCE(NEW.tags_json::text, '')), 'B') ||
    setweight(to_tsvector('simple', COALESCE(NEW.content, '')), 'C');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_rg_kb_article_tsv ON kb_articles;
CREATE TRIGGER trg_rg_kb_article_tsv
  BEFORE INSERT OR UPDATE OF title, content, tags_json, linked_reservation_number ON kb_articles
  FOR EACH ROW EXECUTE FUNCTION rg_update_kb_article_tsv();

CREATE OR REPLACE FUNCTION rg_update_reservation_tsv() RETURNS trigger AS $$
BEGIN
  NEW.search_tsv :=
    setweight(to_tsvector('simple', COALESCE(NEW.reservation_number, '')), 'A') ||
    setweight(to_tsvector('simple', COALESCE(NEW.customer_name, '')), 'A') ||
    setweight(to_tsvector('simple', COALESCE(NEW.customer_phone, '')), 'A') ||
    setweight(to_tsvector('simple', COALESCE(NEW.company_name, '')), 'B') ||
    setweight(to_tsvector('simple', COALESCE(NEW.branch_name, '')), 'B') ||
    setweight(to_tsvector('simple', COALESCE(NEW.car_name, '')), 'C') ||
    setweight(to_tsvector('simple', COALESCE(NEW.plate_number, '')), 'C');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_rg_reservation_tsv ON reservations;
CREATE TRIGGER trg_rg_reservation_tsv
  BEFORE INSERT OR UPDATE OF reservation_number, customer_name, customer_phone, company_name, branch_name, car_name, plate_number ON reservations
  FOR EACH ROW EXECUTE FUNCTION rg_update_reservation_tsv();

CREATE INDEX IF NOT EXISTS idx_kb_articles_search_tsv ON kb_articles USING GIN (search_tsv);
CREATE INDEX IF NOT EXISTS idx_kb_articles_title_trgm ON kb_articles USING GIN (title gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_kb_policies_search_tsv ON kb_policies USING GIN (search_tsv);
CREATE INDEX IF NOT EXISTS idx_kb_faqs_search_tsv ON kb_faqs USING GIN (search_tsv);
CREATE INDEX IF NOT EXISTS idx_reservations_search_tsv ON reservations USING GIN (search_tsv);

-- ----------------------------------------------------------------------------
-- 5. Draft Revisions (Autosave, Version History & Conflict Recovery)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS draft_revisions (
  id TEXT PRIMARY KEY,
  draft_id TEXT NOT NULL REFERENCES workspace_drafts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  change_reason TEXT NOT NULL DEFAULT 'autosave',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (draft_id, version)
);
CREATE INDEX IF NOT EXISTS idx_draft_revisions_draft_ver
  ON draft_revisions (draft_id, version DESC);

-- ----------------------------------------------------------------------------
-- 6. Unified Integration & Sync Engine Tables (Zero Exposed Secrets)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS integration_connections (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL UNIQUE,
  connection_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'unconfigured' CHECK (status IN ('connected', 'degraded', 'error', 'paused', 'unconfigured')),
  configuration JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_success_at TIMESTAMPTZ DEFAULT NULL,
  last_error_at TIMESTAMPTZ DEFAULT NULL,
  last_error_message TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sync_jobs (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'rental_gate',
  job_type TEXT NOT NULL CHECK (job_type IN ('initial', 'incremental', 'scheduled', 'manual', 'targeted', 'reconciliation')),
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('queued', 'running', 'completed', 'partial', 'failed', 'cancelled')),
  triggered_by TEXT NOT NULL DEFAULT 'system',
  checkpoint_before JSONB NOT NULL DEFAULT '{}'::jsonb,
  checkpoint_after JSONB NOT NULL DEFAULT '{}'::jsonb,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ DEFAULT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  records_received INTEGER NOT NULL DEFAULT 0,
  records_inserted INTEGER NOT NULL DEFAULT 0,
  records_updated INTEGER NOT NULL DEFAULT 0,
  records_unchanged INTEGER NOT NULL DEFAULT 0,
  records_failed INTEGER NOT NULL DEFAULT 0,
  error_summary TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_sync_jobs_provider_started
  ON sync_jobs (provider, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_jobs_status
  ON sync_jobs (status, started_at DESC);

CREATE TABLE IF NOT EXISTS sync_errors (
  id TEXT PRIMARY KEY,
  job_id TEXT REFERENCES sync_jobs(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'rental_gate',
  external_id TEXT NOT NULL DEFAULT '',
  error_type TEXT NOT NULL DEFAULT 'UNKNOWN',
  error_message TEXT NOT NULL DEFAULT '',
  retry_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'retrying', 'resolved', 'ignored')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS idx_sync_errors_status_created
  ON sync_errors (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_errors_job
  ON sync_errors (job_id);

CREATE TABLE IF NOT EXISTS sync_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'rental_gate',
  external_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('inserted', 'updated', 'unchanged', 'reconciled', 'error')),
  old_hash TEXT NOT NULL DEFAULT '',
  new_hash TEXT NOT NULL DEFAULT '',
  changed_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sync_events_external_processed
  ON sync_events (external_id, processed_at DESC);

-- Seed non-secret integration registry rows
INSERT INTO integration_connections (id, provider, connection_name, status, configuration)
VALUES
  ('conn_supabase_pg', 'supabase_postgresql', 'Supabase PostgreSQL Primary', 'connected', '{"role":"primary_database"}'::jsonb),
  ('conn_rental_gate', 'rental_gate_api', 'Rental Gate Read-Only API', 'unconfigured', '{"base_url":"https://api.rentalgate.net/api","read_only":true}'::jsonb)
ON CONFLICT (provider) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 7. Row Level Security (RLS) Policies (Guarded for Supabase auth.uid())
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_table TEXT;
  v_has_auth BOOLEAN;
  v_personal_tables TEXT[] := ARRAY[
    'saved_filters',
    'ai_conversations',
    'ai_messages',
    'user_workspace_prefs',
    'user_preferences',
    'my_day_tasks',
    'workspace_drafts',
    'draft_revisions'
  ];
  v_shared_tables TEXT[] := ARRAY[
    'reservations',
    'extensions',
    'follow_ups',
    'followup_comments',
    'followup_activity',
    'problems',
    'customers',
    'customer_notes',
    'kb_categories',
    'kb_articles',
    'kb_article_revisions',
    'knowledge_attachments',
    'knowledge_relations',
    'storage_files'
  ];
  v_dev_only_tables TEXT[] := ARRAY[
    'settings',
    'integration_connections',
    'sync_jobs',
    'sync_checkpoints',
    'sync_errors',
    'sync_events',
    'sync_worker_state',
    'error_logs',
    'api_request_logs',
    'health_center_runs'
  ];
BEGIN
  v_has_auth := EXISTS (SELECT 1 FROM information_schema.routines WHERE routine_schema = 'auth' AND routine_name = 'uid');

  -- Always enable RLS on these tables (service_role bypasses RLS for trusted backend API)
  FOREACH v_table IN ARRAY (v_personal_tables || v_shared_tables || v_dev_only_tables || ARRAY['profiles', 'notifications']) LOOP
    IF to_regclass('public.' || v_table) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_table);
    END IF;
  END LOOP;

  IF v_has_auth THEN
    -- Profiles: users read/update their own profile only
    DROP POLICY IF EXISTS profiles_self_select ON public.profiles;
    CREATE POLICY profiles_self_select ON public.profiles
      FOR SELECT TO authenticated
      USING (auth_user_id = auth.uid());

    DROP POLICY IF EXISTS profiles_self_update ON public.profiles;
    CREATE POLICY profiles_self_update ON public.profiles
      FOR UPDATE TO authenticated
      USING (auth_user_id = auth.uid())
      WITH CHECK (auth_user_id = auth.uid());

    -- Personal user-scoped tables (matched via profile.employee_id OR auth.uid()::text)
    FOREACH v_table IN ARRAY v_personal_tables LOOP
      IF to_regclass('public.' || v_table) IS NOT NULL THEN
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_table || '_owner_all', v_table);
        EXECUTE format(
          'CREATE POLICY %I ON public.%I FOR ALL TO authenticated
             USING (
               user_id = auth.uid()::text
               OR user_id IN (SELECT employee_id FROM public.profiles WHERE auth_user_id = auth.uid() AND employee_id IS NOT NULL)
             )
             WITH CHECK (
               user_id = auth.uid()::text
               OR user_id IN (SELECT employee_id FROM public.profiles WHERE auth_user_id = auth.uid() AND employee_id IS NOT NULL)
             )',
          v_table || '_owner_all',
          v_table
        );
      END IF;
    END LOOP;

    -- Shared operational tables: authenticated active workspace members only
    FOREACH v_table IN ARRAY v_shared_tables LOOP
      IF to_regclass('public.' || v_table) IS NOT NULL THEN
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_table || '_workspace_member_read', v_table);
        EXECUTE format(
          'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated
             USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.auth_user_id = auth.uid() AND p.status = ''active''))',
          v_table || '_workspace_member_read',
          v_table
        );
      END IF;
    END LOOP;

    -- Notifications: user sees only own or role-wide notifications
    DROP POLICY IF EXISTS notifications_recipient_select ON public.notifications;
    CREATE POLICY notifications_recipient_select ON public.notifications
      FOR SELECT TO authenticated
      USING (
        recipient_employee_id = ''
        OR recipient_employee_id = auth.uid()::text
        OR recipient_employee_id IN (SELECT employee_id FROM public.profiles WHERE auth_user_id = auth.uid() AND employee_id IS NOT NULL)
      );

    -- Technical/Developer-only tables: deny all direct anon/authenticated writes; backend service_role operates securely
    FOREACH v_table IN ARRAY v_dev_only_tables LOOP
      IF to_regclass('public.' || v_table) IS NOT NULL THEN
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_table || '_deny_client_direct', v_table);
        EXECUTE format(
          'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (false)',
          v_table || '_deny_client_direct',
          v_table
        );
      END IF;
    END LOOP;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 8. Supabase Storage Buckets & Policies (Guarded for Supabase Storage)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'storage' AND table_name = 'buckets') THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES
      ('knowledge-attachments', 'knowledge-attachments', false, 26214400, ARRAY['image/png','image/jpeg','image/webp','application/pdf','text/plain','text/csv','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.wordprocessingml.document']),
      ('draft-attachments',     'draft-attachments',     false, 26214400, ARRAY['image/png','image/jpeg','image/webp','application/pdf','text/plain','text/csv']),
      ('followup-attachments',  'followup-attachments',  false, 26214400, ARRAY['image/png','image/jpeg','image/webp','application/pdf','text/plain']),
      ('avatars',               'avatars',               true,  5242880,  ARRAY['image/png','image/jpeg','image/webp']),
      ('personal-documents',    'personal-documents',    false, 26214400, ARRAY['image/png','image/jpeg','image/webp','application/pdf','text/plain'])
    ON CONFLICT (id) DO NOTHING;

    -- Storage RLS: users can only read/write their own folder inside personal-documents
    DROP POLICY IF EXISTS storage_personal_docs_owner ON storage.objects;
    CREATE POLICY storage_personal_docs_owner ON storage.objects
      FOR ALL TO authenticated
      USING (bucket_id = 'personal-documents' AND (storage.foldername(name))[1] = auth.uid()::text)
      WITH CHECK (bucket_id = 'personal-documents' AND (storage.foldername(name))[1] = auth.uid()::text);
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 9. Supabase Realtime Publication (Lightweight Tables Only)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_rt_table TEXT;
  v_rt_tables TEXT[] := ARRAY[
    'follow_ups',
    'notifications',
    'workspace_drafts',
    'my_day_tasks',
    'sync_worker_state',
    'sync_jobs'
  ];
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH v_rt_table IN ARRAY v_rt_tables LOOP
      IF to_regclass('public.' || v_rt_table) IS NOT NULL THEN
        IF NOT EXISTS (
          SELECT 1
            FROM pg_publication_tables
           WHERE pubname = 'supabase_realtime'
             AND schemaname = 'public'
             AND tablename = v_rt_table
        ) THEN
          EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_rt_table);
        END IF;
      END IF;
    END LOOP;
  END IF;
END $$;
