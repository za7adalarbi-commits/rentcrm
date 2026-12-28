-- ============================================================================
-- RENTAL GATE CRM — Neon PostgreSQL Schema (17 Exact Core Tables + 3 Ops Tables)
-- Preserves 100% of fields from google-apps-script/Database.gs (RG_SHEETS_SCHEMA)
-- Designed for 100,000+ reservations, trigram full-text search, FKs & transactions
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. Users (mirrors RG_SHEETS.USERS)
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  job_title TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'agent',
  permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
  ui_overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'active',
  last_activity TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Employees (mirrors RG_SHEETS.EMPLOYEES)
CREATE TABLE IF NOT EXISTS employees (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL DEFAULT '',
  salt TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  job_title TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'agent',
  permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
  ui_overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'active',
  last_activity TEXT NOT NULL DEFAULT '',
  last_sync_at TIMESTAMPTZ DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ DEFAULT NULL
);

-- 3. Reservations (mirrors RG_SHEETS.RESERVATIONS — 52 columns)
-- Date-only & time-only fields are stored as TEXT (YYYY-MM-DD / HH:mm[:ss]) to avoid UTC midnight shift.
CREATE TABLE IF NOT EXISTS reservations (
  id TEXT PRIMARY KEY,
  source_reservation_id TEXT NOT NULL DEFAULT '',
  reservation_number TEXT NOT NULL UNIQUE,
  source_created_at TEXT NOT NULL DEFAULT '',
  customer_name TEXT NOT NULL DEFAULT '',
  customer_phone TEXT NOT NULL DEFAULT '',
  customer_email TEXT NOT NULL DEFAULT '',
  customer_id_number TEXT NOT NULL DEFAULT '',
  company_name TEXT NOT NULL DEFAULT '',
  branch_name TEXT NOT NULL DEFAULT '',
  deliver_branch_name TEXT NOT NULL DEFAULT '',
  car_name TEXT NOT NULL DEFAULT '',
  plate_number TEXT NOT NULL DEFAULT '',
  car_category TEXT NOT NULL DEFAULT '',
  start_date TEXT NOT NULL DEFAULT '',
  start_time TEXT NOT NULL DEFAULT '',
  original_end_date TEXT NOT NULL DEFAULT '',
  original_end_time TEXT NOT NULL DEFAULT '',
  end_date TEXT NOT NULL DEFAULT '',
  end_time TEXT NOT NULL DEFAULT '',
  extended_until_date TEXT NOT NULL DEFAULT '',
  extended_until_time TEXT NOT NULL DEFAULT '',
  days_count INTEGER NOT NULL DEFAULT 0,
  extended_days_count INTEGER NOT NULL DEFAULT 0,
  total_days_count INTEGER NOT NULL DEFAULT 0,
  original_status_code TEXT NOT NULL DEFAULT '',
  original_status_ar TEXT NOT NULL DEFAULT '',
  pickup_type_ar TEXT NOT NULL DEFAULT '',
  return_type_ar TEXT NOT NULL DEFAULT '',
  payment_method TEXT NOT NULL DEFAULT '',
  payment_status TEXT NOT NULL DEFAULT '',
  daily_price NUMERIC(12, 2) NOT NULL DEFAULT 0,
  discount_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  vat_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  base_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  extensions_count INTEGER NOT NULL DEFAULT 0,
  extensions_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  total_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  has_extensions BOOLEAN NOT NULL DEFAULT FALSE,
  internal_status TEXT NOT NULL DEFAULT 'تم الإنشاء',
  priority TEXT NOT NULL DEFAULT 'عادي',
  assigned_employee_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  assigned_employee_names JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_update_text TEXT NOT NULL DEFAULT '',
  last_updated_by_id TEXT NOT NULL DEFAULT '',
  last_updated_by_name TEXT NOT NULL DEFAULT '',
  last_updated_at TEXT NOT NULL DEFAULT '',
  has_problem BOOLEAN NOT NULL DEFAULT FALSE,
  pinned_note TEXT NOT NULL DEFAULT '',
  pinned_note_by_id TEXT NOT NULL DEFAULT '',
  pinned_note_by_name TEXT NOT NULL DEFAULT '',
  pinned_note_updated_at TEXT NOT NULL DEFAULT '',
  no_answer_count INTEGER NOT NULL DEFAULT 0,
  company_number TEXT NOT NULL DEFAULT '',
  new_company_name TEXT NOT NULL DEFAULT '',
  rejection_reason TEXT NOT NULL DEFAULT '',
  car_status_at_request TEXT NOT NULL DEFAULT '',
  refund_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  rejected_by_id TEXT NOT NULL DEFAULT '',
  rejected_by_name TEXT NOT NULL DEFAULT '',
  rejected_at TEXT NOT NULL DEFAULT '',
  cancellation_reason TEXT NOT NULL DEFAULT '',
  cancelled_by_id TEXT NOT NULL DEFAULT '',
  cancelled_by_name TEXT NOT NULL DEFAULT '',
  cancelled_at TEXT NOT NULL DEFAULT '',
  reference_number TEXT NOT NULL DEFAULT '',
  paid_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  delivery_failure_reason TEXT NOT NULL DEFAULT '',
  driver_notes TEXT NOT NULL DEFAULT '',
  is_source_cancelled BOOLEAN DEFAULT NULL,
  is_source_rejected BOOLEAN DEFAULT NULL,
  rcc_status TEXT NOT NULL DEFAULT '',
  rcc_reason TEXT NOT NULL DEFAULT '',
  cancelled_from_decline BOOLEAN NOT NULL DEFAULT FALSE,
  cancelled_from_hold BOOLEAN NOT NULL DEFAULT FALSE,
  penalty_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_sync_at TIMESTAMPTZ DEFAULT NULL,
  deleted_at TIMESTAMPTZ DEFAULT NULL,
  status_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  raw_json TEXT NOT NULL DEFAULT '',
  source_order INTEGER,
  customer_id TEXT NOT NULL DEFAULT '',
  card_type TEXT NOT NULL DEFAULT '',
  kanban_position INTEGER NOT NULL DEFAULT 0,
  source_updated_at TIMESTAMPTZ DEFAULT NULL
);

-- 4. Extensions (mirrors RG_SHEETS.EXTENSIONS — 23 columns)
CREATE TABLE IF NOT EXISTS extensions (
  id TEXT PRIMARY KEY,
  extension_number TEXT NOT NULL UNIQUE,
  sequence_number INTEGER NOT NULL DEFAULT 0,
  reservation_id TEXT REFERENCES reservations(id) ON DELETE CASCADE,
  reservation_number TEXT NOT NULL DEFAULT '',
  source_reservation_id TEXT NOT NULL DEFAULT '',
  extension_type TEXT NOT NULL DEFAULT '',
  extension_type_ar TEXT NOT NULL DEFAULT '',
  status_code TEXT NOT NULL DEFAULT '',
  status_ar TEXT NOT NULL DEFAULT '',
  payment_status TEXT NOT NULL DEFAULT '',
  payment_date TEXT NOT NULL DEFAULT '',
  payment_method TEXT NOT NULL DEFAULT '',
  extend_days INTEGER NOT NULL DEFAULT 0,
  start_date TEXT NOT NULL DEFAULT '',
  start_time TEXT NOT NULL DEFAULT '',
  end_date TEXT NOT NULL DEFAULT '',
  end_time TEXT NOT NULL DEFAULT '',
  sub_total NUMERIC(12, 2) NOT NULL DEFAULT 0,
  vat_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  is_accepted_and_paid BOOLEAN NOT NULL DEFAULT FALSE,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Assignments (mirrors RG_SHEETS.ASSIGNMENTS)
CREATE TABLE IF NOT EXISTS assignments (
  id TEXT PRIMARY KEY,
  reservation_id TEXT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  reservation_number TEXT NOT NULL DEFAULT '',
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  employee_name TEXT NOT NULL DEFAULT '',
  assigned_by_id TEXT NOT NULL DEFAULT '',
  assigned_by_name TEXT NOT NULL DEFAULT '',
  role_type TEXT NOT NULL DEFAULT 'followup',
  status TEXT NOT NULL DEFAULT 'active',
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. FollowUps (mirrors RG_SHEETS.FOLLOWUPS)
CREATE TABLE IF NOT EXISTS follow_ups (
  id TEXT PRIMARY KEY,
  reservation_id TEXT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  reservation_number TEXT NOT NULL DEFAULT '',
  customer_name TEXT NOT NULL DEFAULT '',
  employee_id TEXT NOT NULL DEFAULT '',
  employee_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  follow_up_date TEXT NOT NULL DEFAULT '',
  follow_up_time TEXT NOT NULL DEFAULT '',
  card_type TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  last_sync_at TIMESTAMPTZ DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. FollowUpHistory (mirrors RG_SHEETS.FOLLOWUP_HISTORY)
CREATE TABLE IF NOT EXISTS follow_up_history (
  id TEXT PRIMARY KEY,
  follow_up_id TEXT NOT NULL DEFAULT '',
  reservation_id TEXT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  reservation_number TEXT NOT NULL DEFAULT '',
  employee_id TEXT NOT NULL DEFAULT '',
  employee_name TEXT NOT NULL DEFAULT '',
  change_type TEXT NOT NULL DEFAULT 'update',
  previous_status TEXT NOT NULL DEFAULT '',
  new_status TEXT NOT NULL DEFAULT '',
  previous_action TEXT NOT NULL DEFAULT '',
  new_action TEXT NOT NULL DEFAULT '',
  previous_notes TEXT NOT NULL DEFAULT '',
  new_notes TEXT NOT NULL DEFAULT '',
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. Problems (mirrors RG_SHEETS.PROBLEMS — 14 columns)
CREATE TABLE IF NOT EXISTS problems (
  id TEXT PRIMARY KEY,
  problem_number TEXT NOT NULL UNIQUE,
  reservation_id TEXT REFERENCES reservations(id) ON DELETE SET NULL,
  reservation_number TEXT NOT NULL DEFAULT '',
  customer_name TEXT NOT NULL DEFAULT '',
  created_by_id TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  assigned_employee_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  assigned_employee_names JSONB NOT NULL DEFAULT '[]'::jsonb,
  description TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'متوسط',
  status TEXT NOT NULL DEFAULT 'جديدة',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_sync_at TIMESTAMPTZ DEFAULT NULL,
  deleted_at TIMESTAMPTZ DEFAULT NULL,
  customer_id TEXT NOT NULL DEFAULT '',
  ticket_type TEXT NOT NULL DEFAULT 'problem'
);

-- 9. Issues (mirrors RG_SHEETS.ISSUES — identical schema to Problems for Sheets compatibility)
CREATE TABLE IF NOT EXISTS issues (
  id TEXT PRIMARY KEY,
  problem_number TEXT NOT NULL UNIQUE,
  reservation_id TEXT REFERENCES reservations(id) ON DELETE SET NULL,
  reservation_number TEXT NOT NULL DEFAULT '',
  customer_name TEXT NOT NULL DEFAULT '',
  created_by_id TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  assigned_employee_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  assigned_employee_names JSONB NOT NULL DEFAULT '[]'::jsonb,
  description TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'متوسط',
  status TEXT NOT NULL DEFAULT 'جديدة',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  customer_id TEXT NOT NULL DEFAULT '',
  ticket_type TEXT NOT NULL DEFAULT 'problem'
);

-- 10. ProblemUpdates (mirrors RG_SHEETS.PROBLEM_UPDATES)
CREATE TABLE IF NOT EXISTS problem_updates (
  id TEXT PRIMARY KEY,
  problem_id TEXT NOT NULL REFERENCES problems(id) ON DELETE CASCADE,
  reservation_number TEXT NOT NULL DEFAULT '',
  employee_id TEXT NOT NULL DEFAULT '',
  employee_name TEXT NOT NULL DEFAULT '',
  previous_status TEXT NOT NULL DEFAULT '',
  new_status TEXT NOT NULL DEFAULT '',
  previous_priority TEXT NOT NULL DEFAULT '',
  new_priority TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 11. ActivityLog (mirrors RG_SHEETS.ACTIVITY_LOG)
CREATE TABLE IF NOT EXISTS activity_log (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT '',
  user_name TEXT NOT NULL DEFAULT '',
  user_role TEXT NOT NULL DEFAULT '',
  action_type TEXT NOT NULL DEFAULT '',
  entity_type TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  details TEXT NOT NULL DEFAULT '',
  changes JSONB NOT NULL DEFAULT '[]'::jsonb,
  log_date TEXT NOT NULL DEFAULT '',
  log_time TEXT NOT NULL DEFAULT '',
  operation_source TEXT NOT NULL DEFAULT 'ui',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 12. Notifications (mirrors RG_SHEETS.NOTIFICATIONS)
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  recipient_employee_id TEXT NOT NULL DEFAULT '',
  recipient_role TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  entity_type TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  event_key TEXT NOT NULL DEFAULT '',
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at TIMESTAMPTZ DEFAULT NULL,
  deleted_by_id TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 12b. Per-recipient dismissals for shared/role-wide notifications
CREATE TABLE IF NOT EXISTS notification_dismissals (
  notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (notification_id, employee_id)
);

-- 13. Settings (mirrors RG_SHEETS.SETTINGS)
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 14. Roles (mirrors RG_SHEETS.ROLES)
CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL DEFAULT '',
  job_title TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'agent',
  permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 15. Permissions (mirrors RG_SHEETS.PERMISSIONS)
CREATE TABLE IF NOT EXISTS permissions (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL DEFAULT '',
  "group" TEXT NOT NULL DEFAULT 'عام',
  is_custom BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 16. Sessions (mirrors RG_SHEETS.SESSIONS)
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  username TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'agent',
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  is_revoked BOOLEAN NOT NULL DEFAULT FALSE
);

-- 17. SyncLog (mirrors RG_SHEETS.SYNC_LOG)
CREATE TABLE IF NOT EXISTS sync_log (
  id TEXT PRIMARY KEY,
  triggered_by_id TEXT NOT NULL DEFAULT '',
  triggered_by_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'success',
  imported_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  extensions_count INTEGER NOT NULL DEFAULT 0,
  pages_fetched INTEGER NOT NULL DEFAULT 0,
  error_message TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  run_id TEXT NOT NULL DEFAULT '',
  api_response_ms INTEGER NOT NULL DEFAULT 0,
  db_processing_ms INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  retry_count INTEGER NOT NULL DEFAULT 0,
  remaining_count INTEGER NOT NULL DEFAULT 0,
  cancelled BOOLEAN NOT NULL DEFAULT FALSE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- Operational Tables for Hybrid Cloud Sync, Deduplication & Sheets Mirroring
-- ============================================================================

-- 18. Incremental Sync Checkpoints & Hash State
CREATE TABLE IF NOT EXISTS sync_checkpoints (
  source TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL DEFAULT 'reservations',
  last_sync_at TIMESTAMPTZ,
  last_successful_at TIMESTAMPTZ,
  last_updated_at_cursor TIMESTAMPTZ DEFAULT NULL,
  last_cursor TEXT NOT NULL DEFAULT '',
  last_run_id TEXT NOT NULL DEFAULT '',
  last_page INTEGER NOT NULL DEFAULT 0,
  last_batch_count INTEGER NOT NULL DEFAULT 0,
  processed_count INTEGER NOT NULL DEFAULT 0,
  inserted_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  last_status TEXT NOT NULL DEFAULT 'idle',
  last_error TEXT NOT NULL DEFAULT '',
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 19. CRM -> Google Sheets Write-Back Outbox Queue (for backup mirror resilience)
CREATE TABLE IF NOT EXISTS sheets_mirror_outbox (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  record_id TEXT NOT NULL DEFAULT '',
  operation TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  retry_count INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 8,
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_at TIMESTAMPTZ DEFAULT NULL,
  worker_id TEXT NOT NULL DEFAULT '',
  correlation_id TEXT NOT NULL DEFAULT '',
  batch_id TEXT NOT NULL DEFAULT '',
  last_error TEXT NOT NULL DEFAULT '',
  error_category TEXT NOT NULL DEFAULT '',
  last_attempt_at TIMESTAMPTZ DEFAULT NULL,
  started_at TIMESTAMPTZ DEFAULT NULL,
  finished_at TIMESTAMPTZ DEFAULT NULL,
  last_success_at TIMESTAMPTZ DEFAULT NULL,
  last_error_details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_history_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ,
  synced_at TIMESTAMPTZ DEFAULT NULL
);

-- 20. Server Error & Diagnostics Log (sanitized, never stores secrets)
CREATE TABLE IF NOT EXISTS error_logs (
  id TEXT PRIMARY KEY,
  context TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  stack TEXT NOT NULL DEFAULT '',
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_code TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'application',
  severity TEXT NOT NULL DEFAULT 'error',
  affected_service TEXT NOT NULL DEFAULT 'backend',
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  occurrences INTEGER NOT NULL DEFAULT 1,
  root_cause TEXT NOT NULL DEFAULT '',
  suggested_fix TEXT NOT NULL DEFAULT '',
  resolution_status TEXT NOT NULL DEFAULT 'open',
  resolved_by_id TEXT NOT NULL DEFAULT '',
  resolved_by_name TEXT NOT NULL DEFAULT '',
  resolved_at TIMESTAMPTZ DEFAULT NULL,
  resolution_note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- Performance Indexes for 100,000+ Reservations & Fast Faceted Queries
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_reservations_source_order ON reservations (source_order ASC NULLS LAST);
CREATE INDEX IF NOT EXISTS idx_reservations_updated_at_desc ON reservations (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_reservations_created_at_desc ON reservations (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reservations_start_date ON reservations (start_date DESC);
CREATE INDEX IF NOT EXISTS idx_reservations_end_date ON reservations (end_date DESC);
CREATE INDEX IF NOT EXISTS idx_reservations_internal_status ON reservations (internal_status);
CREATE INDEX IF NOT EXISTS idx_reservations_priority ON reservations (priority);
CREATE INDEX IF NOT EXISTS idx_reservations_company_name ON reservations (company_name);
CREATE INDEX IF NOT EXISTS idx_reservations_branch_name ON reservations (branch_name);
CREATE INDEX IF NOT EXISTS idx_reservations_has_problem ON reservations (has_problem) WHERE has_problem = TRUE;
CREATE INDEX IF NOT EXISTS idx_reservations_source_id ON reservations (source_reservation_id);
CREATE INDEX IF NOT EXISTS idx_reservations_assigned_ids_gin ON reservations USING GIN (assigned_employee_ids);
CREATE INDEX IF NOT EXISTS idx_reservations_customer_phone ON reservations (customer_phone);

-- Trigram GIN indexes for instant substring ILIKE search across 100k+ records
CREATE INDEX IF NOT EXISTS idx_reservations_number_trgm ON reservations USING GIN (reservation_number gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_reservations_customer_name_trgm ON reservations USING GIN (customer_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_reservations_customer_phone_trgm ON reservations USING GIN (customer_phone gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_reservations_car_name_trgm ON reservations USING GIN (car_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_reservations_plate_number_trgm ON reservations USING GIN (plate_number gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_extensions_reservation_id ON extensions (reservation_id);
CREATE INDEX IF NOT EXISTS idx_extensions_reservation_number ON extensions (reservation_number);
CREATE INDEX IF NOT EXISTS idx_extensions_source_res_id ON extensions (source_reservation_id);

CREATE INDEX IF NOT EXISTS idx_assignments_res_active ON assignments (reservation_id, status);
CREATE INDEX IF NOT EXISTS idx_assignments_emp_active ON assignments (employee_id, status);

CREATE INDEX IF NOT EXISTS idx_follow_ups_res_created ON follow_ups (reservation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_follow_ups_emp_created ON follow_ups (employee_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_follow_ups_date ON follow_ups (follow_up_date);

CREATE INDEX IF NOT EXISTS idx_follow_up_history_res ON follow_up_history (reservation_id, changed_at DESC);

CREATE INDEX IF NOT EXISTS idx_problems_res_id ON problems (reservation_id);
CREATE INDEX IF NOT EXISTS idx_problems_status_priority ON problems (status, priority, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_problems_assigned_gin ON problems USING GIN (assigned_employee_ids);

CREATE INDEX IF NOT EXISTS idx_problem_updates_problem_id ON problem_updates (problem_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_activity_log_created_at ON activity_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_log_user_date ON activity_log (user_id, log_date);

CREATE INDEX IF NOT EXISTS idx_reservations_status_updated ON reservations (internal_status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_reservations_company_updated ON reservations (company_name, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications (recipient_employee_id, is_read, created_at DESC);
-- 21. Shift Announcements Banner (Supervisor / General Manager)
CREATE TABLE IF NOT EXISTS shift_announcements (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  tone TEXT NOT NULL DEFAULT 'warning',
  is_pinned BOOLEAN NOT NULL DEFAULT TRUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  starts_at TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL DEFAULT '',
  created_by_id TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  created_by_role TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 22. Temporary Supervisor Permission Delegations
CREATE TABLE IF NOT EXISTS employee_delegations (
  id TEXT PRIMARY KEY,
  delegate_employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  delegate_employee_name TEXT NOT NULL DEFAULT '',
  delegated_role TEXT NOT NULL DEFAULT 'supervisor',
  granted_by_id TEXT NOT NULL DEFAULT '',
  granted_by_name TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  starts_at TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  revoked_at TEXT NOT NULL DEFAULT '',
  revoked_by_id TEXT NOT NULL DEFAULT '',
  revoked_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 23. Collaborative Soft Locks on Open Reservation Drawers
CREATE TABLE IF NOT EXISTS reservation_locks (
  reservation_id TEXT PRIMARY KEY REFERENCES reservations(id) ON DELETE CASCADE,
  locked_by_id TEXT NOT NULL DEFAULT '',
  locked_by_name TEXT NOT NULL DEFAULT '',
  locked_by_role TEXT NOT NULL DEFAULT '',
  locked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '2 minutes')
);

-- 24. Cross-Client Deletion Tombstones for Real-Time Delta Sync
CREATE TABLE IF NOT EXISTS sync_tombstones (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL DEFAULT '',
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 25. Background Auto-Sync Worker State, Distributed Lease Lock & Telemetry
CREATE TABLE IF NOT EXISTS sync_worker_state (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'stopped',
  is_syncing BOOLEAN NOT NULL DEFAULT FALSE,
  locked_by TEXT NOT NULL DEFAULT '',
  lock_expires_at TIMESTAMPTZ,
  auto_sync_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  interval_seconds INTEGER NOT NULL DEFAULT 300,
  interval_value INTEGER NOT NULL DEFAULT 5,
  interval_unit TEXT NOT NULL DEFAULT 'minutes',
  last_run_at TIMESTAMPTZ,
  last_success_at TIMESTAMPTZ,
  next_run_at TIMESTAMPTZ,
  last_duration_ms INTEGER NOT NULL DEFAULT 0,
  last_imported_count INTEGER NOT NULL DEFAULT 0,
  last_updated_count INTEGER NOT NULL DEFAULT 0,
  last_extensions_count INTEGER NOT NULL DEFAULT 0,
  error_count INTEGER NOT NULL DEFAULT 0,
  consecutive_errors INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  last_trigger_type TEXT NOT NULL DEFAULT '',
  worker_heartbeat_at TIMESTAMPTZ,
  current_run_id TEXT NOT NULL DEFAULT '',
  last_successful_run_id TEXT NOT NULL DEFAULT '',
  api_response_ms INTEGER NOT NULL DEFAULT 0,
  db_processing_ms INTEGER NOT NULL DEFAULT 0,
  avg_duration_ms INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  retry_count INTEGER NOT NULL DEFAULT 0,
  remaining_count INTEGER NOT NULL DEFAULT 0,
  paused_by TEXT NOT NULL DEFAULT '',
  paused_at TIMESTAMPTZ DEFAULT NULL,
  stop_requested_at TIMESTAMPTZ DEFAULT NULL,
  concurrent_detected_count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_role_read ON notifications (recipient_role, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_employee_active ON sessions (employee_id, is_revoked, expires_at);
CREATE INDEX IF NOT EXISTS idx_sync_log_started_at ON sync_log (started_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_log_run_id ON sync_log (run_id) WHERE COALESCE(run_id, '') <> '';
CREATE INDEX IF NOT EXISTS idx_mirror_outbox_pending ON sheets_mirror_outbox (status, next_retry_at) WHERE status IN ('pending', 'retry');
CREATE INDEX IF NOT EXISTS idx_error_logs_created_at ON error_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shift_announcements_active ON shift_announcements (is_active, is_pinned, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_employee_delegations_emp ON employee_delegations (delegate_employee_id, status);
CREATE INDEX IF NOT EXISTS idx_reservation_locks_expires ON reservation_locks (expires_at);
CREATE INDEX IF NOT EXISTS idx_reservations_start_status ON reservations (start_date, internal_status);
CREATE INDEX IF NOT EXISTS idx_reservations_end_status ON reservations (end_date, internal_status);
CREATE INDEX IF NOT EXISTS idx_reservations_ext_until ON reservations (extended_until_date) WHERE extended_until_date <> '';
CREATE INDEX IF NOT EXISTS idx_follow_ups_created_desc ON follow_ups (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_follow_ups_updated_desc ON follow_ups (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_problems_created_desc ON problems (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_employees_status_role ON employees (status, role);
CREATE INDEX IF NOT EXISTS idx_sync_tombstones_type_deleted ON sync_tombstones (entity_type, deleted_at DESC);

-- Idempotent column migrations for existing deployments
ALTER TABLE users ADD COLUMN IF NOT EXISTS ui_overrides JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS ui_overrides JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS company_number TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS new_company_name TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS rejection_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS car_status_at_request TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS refund_amount NUMERIC(12, 2) NOT NULL DEFAULT 0;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS rejected_by_id TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS rejected_by_name TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS rejected_at TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS cancellation_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS cancelled_by_id TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS cancelled_by_name TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS cancelled_at TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS reference_number TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS paid_amount NUMERIC(12, 2) NOT NULL DEFAULT 0;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS delivery_failure_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS driver_notes TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS is_source_cancelled BOOLEAN DEFAULT NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS is_source_rejected BOOLEAN DEFAULT NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS rcc_status TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS rcc_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS cancelled_from_decline BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS cancelled_from_hold BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS penalty_amount NUMERIC(12, 2) NOT NULL DEFAULT 0;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS event_key TEXT NOT NULL DEFAULT '';
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS deleted_by_id TEXT NOT NULL DEFAULT '';
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_reservations_customer_id_number ON reservations (customer_id_number) WHERE customer_id_number <> '';
CREATE INDEX IF NOT EXISTS idx_reservations_company_number ON reservations (company_number) WHERE company_number <> '';
CREATE INDEX IF NOT EXISTS idx_reservations_new_company_name ON reservations (new_company_name) WHERE new_company_name <> '';
CREATE INDEX IF NOT EXISTS idx_reservations_rejected_at ON reservations (rejected_at DESC) WHERE rejected_at <> '';
CREATE INDEX IF NOT EXISTS idx_reservations_cancelled_at ON reservations (cancelled_at DESC) WHERE cancelled_at <> '';
CREATE INDEX IF NOT EXISTS idx_reservations_reference_number ON reservations (reference_number) WHERE reference_number <> '';
CREATE INDEX IF NOT EXISTS idx_reservations_is_source_cancelled ON reservations (is_source_cancelled) WHERE is_source_cancelled = TRUE;
CREATE INDEX IF NOT EXISTS idx_reservations_is_source_rejected ON reservations (is_source_rejected) WHERE is_source_rejected = TRUE;
CREATE INDEX IF NOT EXISTS idx_notifications_active_emp ON notifications (recipient_employee_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_active_role ON notifications (recipient_role, created_at DESC) WHERE BTRIM(COALESCE(recipient_employee_id, '')) = '' AND deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_event_key_unique ON notifications (event_key, recipient_employee_id, recipient_role) WHERE event_key <> '';
CREATE INDEX IF NOT EXISTS idx_notification_dismissals_emp ON notification_dismissals (employee_id, notification_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower_unique ON users (LOWER(username));
CREATE UNIQUE INDEX IF NOT EXISTS idx_employees_username_lower_unique ON employees (LOWER(username));

-- 26. Schema Migration History
CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  description TEXT NOT NULL DEFAULT '',
  checksum TEXT NOT NULL DEFAULT '',
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 27. Customers & Customer Notes Tables (aligned with Neon production schema)
CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  customer_key TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  country_code TEXT NOT NULL DEFAULT '+966',
  normalized_phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  id_number TEXT NOT NULL DEFAULT '',
  id_type TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'جديد',
  status_override BOOLEAN NOT NULL DEFAULT FALSE,
  assigned_employee_id TEXT NOT NULL DEFAULT '',
  assigned_employee_name TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  source TEXT NOT NULL DEFAULT 'sync',
  last_contact_at TEXT NOT NULL DEFAULT '',
  last_contact_ts TIMESTAMPTZ DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS customer_note_statuses (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#3b82f6',
  sort_order INTEGER NOT NULL DEFAULT 100,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  allow_agent_select BOOLEAN NOT NULL DEFAULT TRUE,
  is_closed_status BOOLEAN NOT NULL DEFAULT FALSE,
  created_by_id TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS customer_notes (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  reservation_id TEXT REFERENCES reservations(id) ON DELETE SET NULL,
  reservation_number TEXT NOT NULL DEFAULT '',
  note_type TEXT NOT NULL DEFAULT 'ملاحظة',
  content TEXT NOT NULL DEFAULT '',
  created_by_id TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  problem_id TEXT NOT NULL DEFAULT '',
  problem_number TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  status_id TEXT NOT NULL DEFAULT '',
  status_name TEXT NOT NULL DEFAULT 'جديدة',
  status_color TEXT NOT NULL DEFAULT '#3b82f6',
  assigned_employee_id TEXT NOT NULL DEFAULT '',
  assigned_employee_name TEXT NOT NULL DEFAULT '',
  is_internal BOOLEAN NOT NULL DEFAULT FALSE,
  is_closed BOOLEAN NOT NULL DEFAULT FALSE,
  closed_at TIMESTAMPTZ DEFAULT NULL,
  closed_by_id TEXT NOT NULL DEFAULT '',
  closed_by_name TEXT NOT NULL DEFAULT '',
  source_section TEXT NOT NULL DEFAULT 'customers',
  updated_by_id TEXT NOT NULL DEFAULT '',
  updated_by_name TEXT NOT NULL DEFAULT '',
  deleted_at TIMESTAMPTZ DEFAULT NULL,
  deleted_by_id TEXT NOT NULL DEFAULT '',
  deleted_by_name TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS customer_note_attachments (
  id TEXT PRIMARY KEY,
  note_id TEXT NOT NULL REFERENCES customer_notes(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL DEFAULT '',
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  file_size INTEGER NOT NULL DEFAULT 0,
  data_url TEXT NOT NULL DEFAULT '',
  storage_url TEXT NOT NULL DEFAULT '',
  uploaded_by_id TEXT NOT NULL DEFAULT '',
  uploaded_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ DEFAULT NULL
);

CREATE TABLE IF NOT EXISTS customer_note_history (
  id TEXT PRIMARY KEY,
  note_id TEXT NOT NULL REFERENCES customer_notes(id) ON DELETE RESTRICT,
  customer_id TEXT NOT NULL DEFAULT '',
  action_type TEXT NOT NULL DEFAULT 'update',
  field_name TEXT NOT NULL DEFAULT '',
  old_value TEXT NOT NULL DEFAULT '',
  new_value TEXT NOT NULL DEFAULT '',
  details TEXT NOT NULL DEFAULT '',
  source_section TEXT NOT NULL DEFAULT 'customers',
  actor_id TEXT NOT NULL DEFAULT '',
  actor_name TEXT NOT NULL DEFAULT '',
  actor_role TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 28. Data Integrity Monitor Tables
CREATE TABLE IF NOT EXISTS data_integrity_runs (
  id TEXT PRIMARY KEY,
  trigger_type TEXT NOT NULL DEFAULT 'manual',
  run_mode TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL DEFAULT 'completed',
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ DEFAULT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  rg_total_count INTEGER NOT NULL DEFAULT 0,
  neon_total_count INTEGER NOT NULL DEFAULT 0,
  reviewed_count INTEGER NOT NULL DEFAULT 0,
  discrepancies_count INTEGER NOT NULL DEFAULT 0,
  summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  scopes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  error_message TEXT NOT NULL DEFAULT '',
  triggered_by_id TEXT NOT NULL DEFAULT '',
  triggered_by_name TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS data_integrity_issues (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL DEFAULT '',
  reservation_id TEXT NOT NULL DEFAULT '',
  reservation_number TEXT NOT NULL DEFAULT '',
  discrepancy_type TEXT NOT NULL DEFAULT '',
  severity TEXT NOT NULL DEFAULT 'medium',
  source_scope TEXT NOT NULL DEFAULT 'reservations',
  field_name TEXT NOT NULL DEFAULT '',
  rg_value TEXT NOT NULL DEFAULT '',
  neon_value TEXT NOT NULL DEFAULT '',
  rg_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  neon_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  resolution_status TEXT NOT NULL DEFAULT 'open',
  resolved_by_id TEXT NOT NULL DEFAULT '',
  resolved_by_name TEXT NOT NULL DEFAULT '',
  resolved_at TIMESTAMPTZ DEFAULT NULL,
  resolution_note TEXT NOT NULL DEFAULT '',
  last_checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS data_integrity_actions (
  id TEXT PRIMARY KEY,
  issue_id TEXT NOT NULL DEFAULT '',
  run_id TEXT NOT NULL DEFAULT '',
  reservation_id TEXT NOT NULL DEFAULT '',
  reservation_number TEXT NOT NULL DEFAULT '',
  action_type TEXT NOT NULL DEFAULT '',
  before_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  after_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  rolled_back BOOLEAN NOT NULL DEFAULT FALSE,
  rolled_back_at TIMESTAMPTZ DEFAULT NULL,
  rolled_back_by_id TEXT NOT NULL DEFAULT '',
  rolled_back_by_name TEXT NOT NULL DEFAULT '',
  actor_id TEXT NOT NULL DEFAULT '',
  actor_name TEXT NOT NULL DEFAULT '',
  rollback_supported BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 29. Realtime Event Stream
CREATE TABLE IF NOT EXISTS realtime_events (
  seq BIGSERIAL PRIMARY KEY,
  id TEXT NOT NULL DEFAULT '',
  event_type TEXT NOT NULL DEFAULT '',
  entity_type TEXT NOT NULL DEFAULT '',
  record_id TEXT NOT NULL DEFAULT '',
  operation TEXT NOT NULL DEFAULT '',
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  actor_id TEXT NOT NULL DEFAULT '',
  actor_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 30. Idempotency Request Deduplication Store
CREATE TABLE IF NOT EXISTS idempotency_requests (
  idempotency_key TEXT PRIMARY KEY,
  action TEXT NOT NULL DEFAULT '',
  response JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 31. Developer Database Health Center Runs
CREATE TABLE IF NOT EXISTS health_center_runs (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL DEFAULT 'all',
  overall_status TEXT NOT NULL DEFAULT 'unknown',
  triggered_by_id TEXT NOT NULL DEFAULT '',
  triggered_by_name TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  sections_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT NOT NULL DEFAULT '',
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ DEFAULT NULL
);

ALTER TABLE data_integrity_runs ADD COLUMN IF NOT EXISTS run_mode TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS customer_id TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS last_contact_ts TIMESTAMPTZ DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_data_integrity_runs_started ON data_integrity_runs (started_at DESC);
CREATE INDEX IF NOT EXISTS idx_data_integrity_issues_status ON data_integrity_issues (resolution_status, discrepancy_type, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_data_integrity_actions_created ON data_integrity_actions (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_revoked ON sessions (expires_at, is_revoked);
CREATE INDEX IF NOT EXISTS idx_notifications_deleted_at ON notifications (deleted_at, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_tombstones_deleted_at ON sync_tombstones (deleted_at DESC);
CREATE INDEX IF NOT EXISTS idx_sheets_outbox_status_created ON sheets_mirror_outbox (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_note_attachments_note ON customer_note_attachments (note_id, created_at ASC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_customer_note_history_note ON customer_note_history (note_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customers_phone_norm ON customers (normalized_phone) WHERE normalized_phone <> '';
CREATE INDEX IF NOT EXISTS idx_customers_id_num ON customers (id_number) WHERE id_number <> '';
CREATE INDEX IF NOT EXISTS idx_realtime_events_created ON realtime_events (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_health_center_runs_started ON health_center_runs (started_at DESC);
CREATE INDEX IF NOT EXISTS idx_reservations_deleted_at ON reservations (deleted_at) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_reservations_src_id_active ON reservations (source_reservation_id) WHERE deleted_at IS NULL AND COALESCE(source_reservation_id, '') <> '';
CREATE INDEX IF NOT EXISTS idx_data_integrity_issues_run ON data_integrity_issues (run_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_error_logs_created ON error_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_log_started ON sync_log (started_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sheets_outbox_idempotency_key ON sheets_mirror_outbox (idempotency_key) WHERE COALESCE(idempotency_key, '') <> '';
CREATE INDEX IF NOT EXISTS idx_sheets_outbox_corr_id ON sheets_mirror_outbox (correlation_id) WHERE COALESCE(correlation_id, '') <> '';

-- 32. Knowledge Base: Rental Companies
CREATE TABLE IF NOT EXISTS kb_companies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  normalized_name TEXT NOT NULL DEFAULT '',
  logo_url TEXT NOT NULL DEFAULT '',
  short_description TEXT NOT NULL DEFAULT '',
  images_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  website TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  cities_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  service_types_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  internal_notes TEXT NOT NULL DEFAULT '',
  source_company_id TEXT NOT NULL DEFAULT '',
  cars_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  cars_count INTEGER NOT NULL DEFAULT 0,
  last_synced_at TIMESTAMPTZ DEFAULT NULL,
  created_by_id TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  updated_by_id TEXT NOT NULL DEFAULT '',
  updated_by_name TEXT NOT NULL DEFAULT '',
  deleted_at TIMESTAMPTZ DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 33. Knowledge Base: Company Branches & Locations
CREATE TABLE IF NOT EXISTS kb_branches (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES kb_companies(id) ON DELETE CASCADE,
  branch_name TEXT NOT NULL DEFAULT '',
  normalized_key TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  district TEXT NOT NULL DEFAULT '',
  full_address TEXT NOT NULL DEFAULT '',
  google_maps_url TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  working_hours TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  services_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes TEXT NOT NULL DEFAULT '',
  created_by_id TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  updated_by_id TEXT NOT NULL DEFAULT '',
  updated_by_name TEXT NOT NULL DEFAULT '',
  deleted_at TIMESTAMPTZ DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 34. Knowledge Base: Policies & Terms
CREATE TABLE IF NOT EXISTS kb_policies (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  normalized_key TEXT NOT NULL DEFAULT '',
  description_html TEXT NOT NULL DEFAULT '',
  description_text TEXT NOT NULL DEFAULT '',
  section_key TEXT NOT NULL DEFAULT 'rental_gate_policies',
  category TEXT NOT NULL DEFAULT 'rental_gate',
  company_id TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  keywords_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  attachments_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  publish_status TEXT NOT NULL DEFAULT 'published',
  usage_count INTEGER NOT NULL DEFAULT 0,
  search_hit_count INTEGER NOT NULL DEFAULT 0,
  created_by_id TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  updated_by_id TEXT NOT NULL DEFAULT '',
  updated_by_name TEXT NOT NULL DEFAULT '',
  deleted_at TIMESTAMPTZ DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 35. Knowledge Base: Frequently Asked Questions
CREATE TABLE IF NOT EXISTS kb_faqs (
  id TEXT PRIMARY KEY,
  question TEXT NOT NULL DEFAULT '',
  normalized_key TEXT NOT NULL DEFAULT '',
  answer_html TEXT NOT NULL DEFAULT '',
  answer_text TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'general',
  company_id TEXT NOT NULL DEFAULT '',
  keywords_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  publish_status TEXT NOT NULL DEFAULT 'published',
  usage_count INTEGER NOT NULL DEFAULT 0,
  search_hit_count INTEGER NOT NULL DEFAULT 0,
  created_by_id TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  updated_by_id TEXT NOT NULL DEFAULT '',
  updated_by_name TEXT NOT NULL DEFAULT '',
  deleted_at TIMESTAMPTZ DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 36. Knowledge Base: Quick Replies Templates
CREATE TABLE IF NOT EXISTS kb_quick_replies (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  normalized_key TEXT NOT NULL DEFAULT '',
  message_text TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'greeting',
  keywords_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  language TEXT NOT NULL DEFAULT 'ar',
  company_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  usage_count INTEGER NOT NULL DEFAULT 0,
  created_by_id TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  updated_by_id TEXT NOT NULL DEFAULT '',
  updated_by_name TEXT NOT NULL DEFAULT '',
  deleted_at TIMESTAMPTZ DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 37. Knowledge Base: Revision & Backup Audit History
CREATE TABLE IF NOT EXISTS kb_revisions (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  action_type TEXT NOT NULL DEFAULT '',
  title_snapshot TEXT NOT NULL DEFAULT '',
  before_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  after_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  actor_id TEXT NOT NULL DEFAULT '',
  actor_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_kb_companies_norm_name_active ON kb_companies (normalized_name) WHERE deleted_at IS NULL AND normalized_name <> '';
CREATE INDEX IF NOT EXISTS idx_kb_companies_status_upd ON kb_companies (status, updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_kb_companies_source_id_active ON kb_companies (source_company_id) WHERE deleted_at IS NULL AND source_company_id <> '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_kb_branches_norm_key_active ON kb_branches (normalized_key) WHERE deleted_at IS NULL AND normalized_key <> '';
CREATE INDEX IF NOT EXISTS idx_kb_branches_company_city ON kb_branches (company_id, city, status) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_kb_policies_norm_key_active ON kb_policies (normalized_key) WHERE deleted_at IS NULL AND normalized_key <> '';
CREATE INDEX IF NOT EXISTS idx_kb_policies_sec_cat ON kb_policies (section_key, category, publish_status, updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_kb_policies_company ON kb_policies (company_id, city) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_kb_faqs_norm_key_active ON kb_faqs (normalized_key) WHERE deleted_at IS NULL AND normalized_key <> '';
CREATE INDEX IF NOT EXISTS idx_kb_faqs_cat_usage ON kb_faqs (category, publish_status, usage_count DESC, updated_at DESC) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_kb_quick_replies_norm_key_active ON kb_quick_replies (normalized_key) WHERE deleted_at IS NULL AND normalized_key <> '';
CREATE INDEX IF NOT EXISTS idx_kb_quick_replies_cat_lang ON kb_quick_replies (category, language, status, usage_count DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_kb_revisions_entity_created ON kb_revisions (entity_type, entity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_kb_revisions_created ON kb_revisions (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_follow_ups_status_date_created ON follow_ups (status, follow_up_date, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_problems_updated_desc ON problems (updated_at DESC, id);
CREATE INDEX IF NOT EXISTS idx_activity_log_entity_date_created ON activity_log (entity_type, log_date, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sheets_outbox_status_action_created ON sheets_mirror_outbox (status, action, created_at DESC);

-- 38. Follow-Up Kanban Card Ordering & Real Classification Overrides
CREATE TABLE IF NOT EXISTS followup_card_orders (
  employee_id TEXT NOT NULL,
  card_id TEXT NOT NULL,
  status_bucket TEXT NOT NULL DEFAULT 'new',
  sort_order INTEGER NOT NULL DEFAULT 0,
  card_type TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (employee_id, card_id)
);
CREATE INDEX IF NOT EXISTS idx_followup_card_orders_emp_bucket ON followup_card_orders (employee_id, status_bucket, sort_order ASC);

-- 39. API Request Telemetry & Correlation Monitor (strictly sanitized)
CREATE TABLE IF NOT EXISTS api_request_logs (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL DEFAULT '',
  correlation_id TEXT NOT NULL DEFAULT '',
  direction TEXT NOT NULL DEFAULT 'inbound',
  endpoint TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL DEFAULT 'POST',
  status_code INTEGER NOT NULL DEFAULT 200,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  actor_id TEXT NOT NULL DEFAULT '',
  actor_role TEXT NOT NULL DEFAULT '',
  error_message TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_api_request_logs_created ON api_request_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_api_request_logs_status_created ON api_request_logs (status_code, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_error_logs_res_status_seen ON error_logs (resolution_status, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_reservations_last_sync_at ON reservations (last_sync_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_reservations_number_active ON reservations (reservation_number) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_sync_checkpoints_updated ON sync_checkpoints (updated_at DESC);

-- 40. Transactional Change Events Stream & Delivery Tracking (Real-Time Delta Sync)
CREATE TABLE IF NOT EXISTS change_events (
  seq BIGSERIAL UNIQUE,
  event_id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL DEFAULT '',
  operation_type TEXT NOT NULL DEFAULT 'update',
  changed_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  version BIGINT NOT NULL DEFAULT 1,
  row_version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  employee_id TEXT NOT NULL DEFAULT '',
  transaction_id TEXT NOT NULL DEFAULT '',
  delivered_count INTEGER NOT NULL DEFAULT 0,
  delivery_status TEXT NOT NULL DEFAULT 'recorded',
  last_error TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_change_events_seq_asc ON change_events (seq ASC);
CREATE INDEX IF NOT EXISTS idx_change_events_created_desc ON change_events (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_change_events_entity_created ON change_events (entity_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_change_events_tx_id ON change_events (transaction_id) WHERE transaction_id <> '';
CREATE INDEX IF NOT EXISTS idx_change_events_delivery_status ON change_events (delivery_status, created_at DESC);

-- Optimistic Concurrency Control row_version columns & 13-Module Delta Sync timestamps/indexes
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS source_updated_at TIMESTAMPTZ DEFAULT NULL;
ALTER TABLE follow_ups ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE problems ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE issues ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE customer_notes ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE shift_announcements ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE employee_delegations ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE extensions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE extensions ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1;

-- Sync checkpoint operational columns (idempotent upgrade for existing DBs)
ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS entity_type TEXT NOT NULL DEFAULT 'reservations';
ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS last_updated_at_cursor TIMESTAMPTZ DEFAULT NULL;
ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS last_run_id TEXT NOT NULL DEFAULT '';
ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS last_page INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS processed_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS inserted_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS updated_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS skipped_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sync_checkpoints ADD COLUMN IF NOT EXISTS error_count INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_reservations_source_updated_desc ON reservations (source_updated_at DESC NULLS LAST) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_customers_updated_desc ON customers (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_customer_notes_updated_desc ON customer_notes (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_follow_up_history_changed_desc ON follow_up_history (changed_at DESC);
CREATE INDEX IF NOT EXISTS idx_problem_updates_created_desc ON problem_updates (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_extensions_updated_desc ON extensions (updated_at DESC, synced_at DESC);
CREATE INDEX IF NOT EXISTS idx_employees_updated_desc ON employees (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_settings_updated_desc ON settings (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_roles_updated_desc ON roles (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_employee_delegations_updated_desc ON employee_delegations (updated_at DESC);

-- Safe database-level row_version auto-increment on UPDATE when query does not already bump it
CREATE OR REPLACE FUNCTION rg_bump_row_version() RETURNS trigger AS $$
BEGIN
  IF NEW.row_version IS NULL THEN
    NEW.row_version := COALESCE(OLD.row_version, 1) + 1;
  ELSIF NEW.row_version IS NOT DISTINCT FROM OLD.row_version THEN
    NEW.row_version := COALESCE(OLD.row_version, 1) + 1;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_rg_bump_rv_reservations ON reservations;
CREATE TRIGGER trg_rg_bump_rv_reservations BEFORE UPDATE ON reservations FOR EACH ROW EXECUTE FUNCTION rg_bump_row_version();

DROP TRIGGER IF EXISTS trg_rg_bump_rv_follow_ups ON follow_ups;
CREATE TRIGGER trg_rg_bump_rv_follow_ups BEFORE UPDATE ON follow_ups FOR EACH ROW EXECUTE FUNCTION rg_bump_row_version();

DROP TRIGGER IF EXISTS trg_rg_bump_rv_problems ON problems;
CREATE TRIGGER trg_rg_bump_rv_problems BEFORE UPDATE ON problems FOR EACH ROW EXECUTE FUNCTION rg_bump_row_version();

DROP TRIGGER IF EXISTS trg_rg_bump_rv_issues ON issues;
CREATE TRIGGER trg_rg_bump_rv_issues BEFORE UPDATE ON issues FOR EACH ROW EXECUTE FUNCTION rg_bump_row_version();

DROP TRIGGER IF EXISTS trg_rg_bump_rv_customers ON customers;
CREATE TRIGGER trg_rg_bump_rv_customers BEFORE UPDATE ON customers FOR EACH ROW EXECUTE FUNCTION rg_bump_row_version();

DROP TRIGGER IF EXISTS trg_rg_bump_rv_customer_notes ON customer_notes;
CREATE TRIGGER trg_rg_bump_rv_customer_notes BEFORE UPDATE ON customer_notes FOR EACH ROW EXECUTE FUNCTION rg_bump_row_version();

DROP TRIGGER IF EXISTS trg_rg_bump_rv_employees ON employees;
CREATE TRIGGER trg_rg_bump_rv_employees BEFORE UPDATE ON employees FOR EACH ROW EXECUTE FUNCTION rg_bump_row_version();

DROP TRIGGER IF EXISTS trg_rg_bump_rv_settings ON settings;
CREATE TRIGGER trg_rg_bump_rv_settings BEFORE UPDATE ON settings FOR EACH ROW EXECUTE FUNCTION rg_bump_row_version();

DROP TRIGGER IF EXISTS trg_rg_bump_rv_shift_announcements ON shift_announcements;
CREATE TRIGGER trg_rg_bump_rv_shift_announcements BEFORE UPDATE ON shift_announcements FOR EACH ROW EXECUTE FUNCTION rg_bump_row_version();

DROP TRIGGER IF EXISTS trg_rg_bump_rv_employee_delegations ON employee_delegations;
CREATE TRIGGER trg_rg_bump_rv_employee_delegations BEFORE UPDATE ON employee_delegations FOR EACH ROW EXECUTE FUNCTION rg_bump_row_version();

DROP TRIGGER IF EXISTS trg_rg_bump_rv_extensions ON extensions;
CREATE TRIGGER trg_rg_bump_rv_extensions BEFORE UPDATE ON extensions FOR EACH ROW EXECUTE FUNCTION rg_bump_row_version();

-- 41. Created Reservations (CREATED) Workflow Columns, History Table & Indexes
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS created_workflow_state TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS created_claimed_by_id TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS created_claimed_by_name TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS created_claimed_at TIMESTAMPTZ DEFAULT NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS created_transferred_at TIMESTAMPTZ DEFAULT NULL;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS created_source_status TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS created_last_checked_at TIMESTAMPTZ DEFAULT NULL;

CREATE TABLE IF NOT EXISTS created_reservation_history (
  id TEXT PRIMARY KEY,
  reservation_id TEXT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  source_reservation_id TEXT NOT NULL DEFAULT '',
  reservation_number TEXT NOT NULL DEFAULT '',
  event_type TEXT NOT NULL DEFAULT '',
  from_state TEXT NOT NULL DEFAULT '',
  to_state TEXT NOT NULL DEFAULT '',
  api_status_code TEXT NOT NULL DEFAULT '',
  actor_id TEXT NOT NULL DEFAULT '',
  actor_name TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reservations_created_wf_state ON reservations (created_workflow_state, updated_at DESC) WHERE deleted_at IS NULL AND created_workflow_state <> '';
CREATE INDEX IF NOT EXISTS idx_reservations_created_claimer ON reservations (created_claimed_by_id, created_workflow_state) WHERE deleted_at IS NULL AND created_workflow_state IN ('created', 'claimed');
CREATE INDEX IF NOT EXISTS idx_created_res_history_res_created ON created_reservation_history (reservation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_created_res_history_event_created ON created_reservation_history (event_type, created_at DESC);

-- 42. Auto Sync Modes, Unchanged Telemetry & Riyadh-TZ Date Indexes
INSERT INTO settings (key, value, updated_by, updated_at)
VALUES ('auto_sync_mode', 'fetch_new_and_update_existing', 'SYSTEM', NOW())
ON CONFLICT (key) DO NOTHING;

ALTER TABLE sync_log ADD COLUMN IF NOT EXISTS sync_mode TEXT NOT NULL DEFAULT 'fetch_new_and_update_existing';
ALTER TABLE sync_log ADD COLUMN IF NOT EXISTS unchanged_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sync_log ADD COLUMN IF NOT EXISTS canonical_status TEXT NOT NULL DEFAULT '';

ALTER TABLE sync_worker_state ADD COLUMN IF NOT EXISTS auto_sync_mode TEXT NOT NULL DEFAULT 'fetch_new_and_update_existing';
ALTER TABLE sync_worker_state ADD COLUMN IF NOT EXISTS last_unchanged_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sync_worker_state ADD COLUMN IF NOT EXISTS canonical_status TEXT NOT NULL DEFAULT 'Idle';

CREATE INDEX IF NOT EXISTS idx_reservations_created_at_riyadh_date ON reservations (((created_at AT TIME ZONE 'Asia/Riyadh')::date)) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_reservations_updated_at_riyadh_date ON reservations (((updated_at AT TIME ZONE 'Asia/Riyadh')::date)) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_reservations_start_date_prefix ON reservations (LEFT(start_date, 10), source_order ASC NULLS LAST) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_reservations_created_wf_created_at ON reservations (created_workflow_state, created_at DESC) WHERE deleted_at IS NULL AND created_workflow_state IN ('created', 'claimed');
CREATE INDEX IF NOT EXISTS idx_sync_log_mode_started ON sync_log (sync_mode, started_at DESC);

-- 43. ZEYAD Personal Operations Center: Saved Filters, AI Assistant Conversations & Workspace Preferences
CREATE TABLE IF NOT EXISTS saved_filters (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'reservations',
  name TEXT NOT NULL,
  filters_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_favorite BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_saved_filters_user_scope ON saved_filters (user_id, scope, is_favorite DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS ai_conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT 'محادثة جديدة',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_conversations_user_updated ON ai_conversations (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS ai_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL DEFAULT '',
  meta_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ai_messages_conv_created ON ai_messages (conversation_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_ai_messages_user_created ON ai_messages (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS user_workspace_prefs (
  user_id TEXT PRIMARY KEY,
  dashboard_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  notifications_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  monitoring_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- High-scale operational query indexes
CREATE INDEX IF NOT EXISTS idx_reservations_end_date_active ON reservations (LEFT(COALESCE(NULLIF(extended_until_date, ''), NULLIF(end_date, ''), NULLIF(original_end_date, '')), 10)) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_follow_ups_res_status_date ON follow_ups (reservation_id, status, follow_up_date);
CREATE INDEX IF NOT EXISTS idx_problems_status_priority_created ON problems (status, priority, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_event_key_recip ON notifications (event_key, recipient_employee_id) WHERE event_key <> '' AND deleted_at IS NULL;

-- 44. ZEYAD V2: My Day Tasks, My Drafts, and Redesigned Knowledge Center Tables (Non-Destructive)
CREATE TABLE IF NOT EXISTS my_day_tasks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'open',
  due_date TEXT NOT NULL DEFAULT '',
  due_time TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  linked_reservation_id TEXT NOT NULL DEFAULT '',
  linked_reservation_number TEXT NOT NULL DEFAULT '',
  completed_at TIMESTAMPTZ DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_my_day_tasks_user_due ON my_day_tasks (user_id, status, due_date, sort_order ASC);

CREATE TABLE IF NOT EXISTS workspace_drafts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  draft_type TEXT NOT NULL DEFAULT 'note',
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  tags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  attachments_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  links_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  linked_entity_type TEXT NOT NULL DEFAULT '',
  linked_entity_id TEXT NOT NULL DEFAULT '',
  linked_reservation_number TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  converted_entity_type TEXT NOT NULL DEFAULT '',
  converted_entity_id TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_workspace_drafts_user_status ON workspace_drafts (user_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_workspace_drafts_type ON workspace_drafts (user_id, draft_type, updated_at DESC);

CREATE TABLE IF NOT EXISTS kb_categories (
  id TEXT PRIMARY KEY,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT 'file',
  color TEXT NOT NULL DEFAULT '#9e2a47',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS kb_articles (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  content_format TEXT NOT NULL DEFAULT 'markdown',
  category_id TEXT NOT NULL DEFAULT '',
  info_type TEXT NOT NULL DEFAULT 'general',
  tags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  attachments_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  links_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  linked_entity_type TEXT NOT NULL DEFAULT '',
  linked_entity_id TEXT NOT NULL DEFAULT '',
  linked_reservation_number TEXT NOT NULL DEFAULT '',
  is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  is_favorite BOOLEAN NOT NULL DEFAULT FALSE,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  view_count INTEGER NOT NULL DEFAULT 0,
  last_viewed_at TIMESTAMPTZ DEFAULT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_by_id TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  updated_by_id TEXT NOT NULL DEFAULT '',
  updated_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_kb_articles_active_updated ON kb_articles (is_archived, is_pinned DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_kb_articles_category ON kb_articles (category_id, is_archived, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_kb_articles_res_link ON kb_articles (linked_reservation_number) WHERE linked_reservation_number <> '';

CREATE TABLE IF NOT EXISTS kb_article_revisions (
  id TEXT PRIMARY KEY,
  article_id TEXT NOT NULL REFERENCES kb_articles(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 1,
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  tags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  edited_by_id TEXT NOT NULL DEFAULT '',
  edited_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_kb_article_revisions_art ON kb_article_revisions (article_id, version DESC);


-- 45. Neon PostgreSQL Repair: ensure external_id on reservations & partial unique index
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS external_id TEXT DEFAULT NULL;
UPDATE reservations SET external_id = NULLIF(BTRIM(source_reservation_id), '') WHERE (external_id IS NULL OR BTRIM(external_id) = '') AND COALESCE(BTRIM(source_reservation_id), '') <> '';
CREATE INDEX IF NOT EXISTS idx_reservations_external_id_lookup ON reservations (external_id) WHERE deleted_at IS NULL AND external_id IS NOT NULL;

