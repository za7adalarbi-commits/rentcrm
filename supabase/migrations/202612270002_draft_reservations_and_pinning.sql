-- ============================================================================
-- Migration: 202612270002_draft_reservations_and_pinning.sql
-- Purpose:
--   1. Add real relational linking table `draft_reservations` for multi-booking
--      Smart Reservation Lookup in My Drafts (no duplicated JSON blobs).
--   2. Add `is_pinned` and `pinned_at` columns to `workspace_drafts`.
-- Safety:
--   - Fully idempotent & non-destructive (preserves all existing rows).
--   - Compatible with existing `reservations(id)` and `workspace_drafts(id)`.
-- ============================================================================

-- 1. Draft pinning support
ALTER TABLE IF EXISTS workspace_drafts
  ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE IF EXISTS workspace_drafts
  ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_workspace_drafts_user_pinned_updated
  ON workspace_drafts (user_id, is_pinned DESC, updated_at DESC);

-- 2. Relational join table linking drafts to one or more reservations
CREATE TABLE IF NOT EXISTS draft_reservations (
  id TEXT PRIMARY KEY,
  draft_id TEXT NOT NULL REFERENCES workspace_drafts(id) ON DELETE CASCADE,
  reservation_id TEXT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  external_id TEXT DEFAULT NULL,
  reservation_number TEXT NOT NULL DEFAULT '',
  created_by_id TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_draft_reservations_pair UNIQUE (draft_id, reservation_id)
);

CREATE INDEX IF NOT EXISTS idx_draft_reservations_draft_id
  ON draft_reservations (draft_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_draft_reservations_reservation_id
  ON draft_reservations (reservation_id);

CREATE INDEX IF NOT EXISTS idx_draft_reservations_res_number
  ON draft_reservations (reservation_number)
  WHERE reservation_number <> '';

-- 3. Guarded RLS policies (only applied when authenticated role exists)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'draft_reservations') THEN
    ALTER TABLE public.draft_reservations ENABLE ROW LEVEL SECURITY;

    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = 'draft_reservations'
        AND policyname = 'draft_reservations_service_full'
    ) THEN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        CREATE POLICY draft_reservations_service_full
          ON public.draft_reservations
          FOR ALL
          TO service_role
          USING (TRUE)
          WITH CHECK (TRUE);
      END IF;
    END IF;
  END IF;
END $$;

-- 4. Backfill existing single linked_reservation_number rows safely (idempotent)
INSERT INTO draft_reservations (id, draft_id, reservation_id, external_id, reservation_number, created_by_id, created_at)
SELECT
  'DR_' || md5(d.id || ':' || r.id),
  d.id,
  r.id,
  COALESCE(NULLIF(r.source_reservation_id, ''), NULL),
  r.reservation_number,
  d.user_id,
  COALESCE(d.updated_at, NOW())
FROM workspace_drafts d
JOIN reservations r
  ON r.deleted_at IS NULL
 AND d.linked_reservation_number <> ''
 AND (r.reservation_number = d.linked_reservation_number OR r.source_reservation_id = d.linked_reservation_number)
ON CONFLICT (draft_id, reservation_id) DO NOTHING;
