# DATABASE SCHEMA REFERENCE — مرجع مخطط قاعدة البيانات

المرجع الكامل: `database/schema.sql` (`1,203` سطراً، **47 جدولاً** في Neon PostgreSQL، تُنشأ وتُرقّى تلقائياً عبر `backend/db.ts`).

---

## 1. الجداول الأساسية (Core CRM)
- **`users`**: بيانات المصادقة (`id`, `username`, `password_hash`, `salt`).
- **`employees`**: ملفات الموظفين والأدوار والصلاحيات و`ui_overrides` و`row_version`.
- **`sessions`**: جلسات الدخول (`token_hash`, `employee_id`, `role`, `expires_at`, `is_revoked`, `last_seen_at`).
- **`roles` & `permissions`**: قوالب الأدوار وتعريفات الصلاحيات الديناميكية.
- **`reservations`**: السجل المركزي للحجوزات (`id`, `reservation_number`, `source_reservation_id`, `customer_name`, `customer_phone`, `customer_id_number`, `internal_status`, `original_status_code`, `original_status_ar`, `status_history`, `assigned_employee_ids`, `assigned_employee_names`, `has_extensions`, `has_problem`, `pinned_note`, `is_critical_pinned`, `row_version`, `created_at`, `updated_at`).
- **`extensions`**: تمديدات الحجوزات المرتبطة بـ `reservation_id`.
- **`assignments`**: إسناد الموظفين للحجوزات.
- **`follow_ups` & `follow_up_history` & `followup_card_orders`**: المتابعات وسجل تغيّرها وترتيب بطاقات Kanban.
- **`problems` & `issues` & `problem_updates`**: الشكاوى والمشاكل والتحديثات المرتبطة.
- **`activity_log`**: سجل التدقيق والنشاطات وتعارضات OCC.
- **`notifications` & `notification_dismissals`**: الإشعارات الشخصية والمشتركة وحالة إخفائها لكل موظف.

---

## 2. العملاء وقاعدة المعرفة والوردية
- **`customers`**, **`customer_note_statuses`**, **`customer_notes`**, **`customer_note_attachments`**, **`customer_note_history`**
- **`kb_companies`**, **`kb_branches`**, **`kb_policies`**, **`kb_faqs`**, **`kb_quick_replies`**, **`kb_revisions`**
- **`shift_announcements`**, **`employee_delegations`**, **`reservation_locks`**

---

## 3. المزامنة والأحداث والأمان وصحة البيانات
- **`sync_log`**: سجل عمليات السحب والمزامنة.
- **`sync_checkpoints`**: نقاط الاسترداد وحالة المحركات (`rental_gate_direct`, `google_apps_script_sheets`, `google_sheets_mirror`, `google_apps_script_outbox_receipt`).
- **`sheets_mirror_outbox`**: طابور Outbox لنشر التعديلات إلى Google Sheets (`id`, `entity_type`, `entity_id`, `action`, `payload`, `status`, `retry_count`, `max_retries`, `idempotency_key`, `error_category`, `last_error`, `last_error_details_json`, `error_history_json`, `locked_at`, `worker_id`, `correlation_id`, `batch_id`, `next_retry_at`, `finished_at`).
- **`sync_worker_state`**: حالة عامل السحب التلقائي (`primary`).
- **`sync_tombstones`**: سجلات الحذف لمنع إحياء السجلات المحذوفة أثناء المزامنة.
- **`change_events` & `realtime_events`**: بث التغييرات التفاضلية (seq متسلسل لـ Delta Sync وSSE).
- **`idempotency_requests`**: جدول منع تكرار الطلبات (`idempotency_key`, `action`, `response`, `created_at`) — مفعّل الآن عبر `backend/cache.ts`.
- **`settings`**: إعدادات النظام والأسرار المشفرة AES-256-GCM.
- **`schema_migrations`**, **`error_logs`**, **`api_request_logs`**
- **`data_integrity_runs`**, **`data_integrity_issues`**, **`data_integrity_actions`**, **`health_center_runs`**
