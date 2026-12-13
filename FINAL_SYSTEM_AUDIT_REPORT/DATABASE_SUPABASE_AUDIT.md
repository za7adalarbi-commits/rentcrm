# DATABASE AUDIT — تدقيق قاعدة بيانات Neon PostgreSQL

*(ملاحظة اسم الملف التاريخي `DATABASE_SUPABASE_AUDIT.md`: قاعدة البيانات الفعلية للنظام هي **Neon PostgreSQL** عبر `pg` أو بوابة Gateway ولا يستخدم النظام Supabase).*

---

## 1. الحالة الحية لقاعدة البيانات (فحص قراءة فقط أثناء التدقيق)
- **المزود الفعلي:** Neon PostgreSQL (`connected: true`, `transport: pg`, `provider: neon`)
- **حجم الحجوزات الحالي:** **`556` حجزاً**
- **أحدث تحديث حجز مسجل:** `2026-12-10T06:12:06.460Z`
- **جدول `sync_checkpoints`:**
  - `rental_gate_direct` في حالة `auth_error` (`RG_API_HTTP_401: Token has expired`) منذ `2026-12-09`؛ آخر سحب ناجح: `2026-12-07T07:20:35.898Z`.
- **جدول `sheets_mirror_outbox`:**
  - إجمالي الصفوف: **`39,779`**
  - توزيع الصفوف المعلقة: **`23,107` صف `pending`** لعملية `upsertReservation` تخص **`142` كياناً فقط** (`entity_id` مكرر) بسبب اختلاف الطوابع الزمنية المتكررة (`updatedAt`).
  - صفوف متعثرة/تاريخية: `8,008` `failed`، `1,195` `dead_letter(auth)`، `208` `dead_letter(timeout)`، `118` `dead_letter(sheet_frozen)`، وصف `1` `dead_letter` لـ `deleteFollowUp`.
- **جدول `idempotency_requests`:** `0` صفوف تاريخية (قبل إصلاح `backend/cache.ts`؛ أصبح الآن يستقبل السجلات تلقائياً).
- **جدول `data_integrity_issues`:** `67` مشكلة مفتوحة متوسطة الخطورة من نوع `extensions_count_mismatch` (أصلها فرق التزامن قبل تجديد `RG_TOKEN` والتكامل اللاحق).

---

## 2. التحقيق التقني وإصلاحات طبقة PostgreSQL

| # | المشكلة | السبب الجذري | الإصلاح | الحالة |
|---|---|---|---|---|
| DB-01 | تضخم `sheets_mirror_outbox` بآلاف اللقطات لنفس الـ 142 حجزاً | كل تعديل أو سحب يضيف `pending` جديد بـ `idempotency_key` مختلف بسبب تغيّر `updatedAt` دون دمج الصفوف المعلقة | إضافة `COALESCEABLE_MIRROR_ACTIONS` ودمج الصفوف `pending` (`retry_count = 0 AND locked_at IS NULL`) عبر `ROW_NUMBER()` في `enqueueSheetsMirror` و`enqueueSheetsMirrorBatch` | `FIXED & VERIFIED` |
| DB-02 | تشويه `error_category` عند استرداد الأقفال المتوقفة | `UPDATE sheets_mirror_outbox` كان يضبط `error_category = 'timeout'` مطلقاً حتى لو احتوى الصف على `last_error = 'UNAUTHORIZED...'` | تعديل الاستعلام ليحفظ `error_category` الموجود ويستنتج التصنيف من `last_error` ولا يسجل `'timeout'` إلا عند خلو الخطأ | `FIXED & VERIFIED` |
| DB-03 | بقاء `idempotency_requests` فارغاً عبر الـ Cold Starts | عدم ربط `runWithIdempotency` في `backend/cache.ts` بالجدول | ربط القراءة والإدراج الدائم داخل `idempotency_requests` مع عزل المستخدم | `FIXED & VERIFIED` |
| DB-04 | خطأ `could not determine data type of parameter $1` | معلمات غير مرمزة في مقارنات `IS NULL`/`COALESCE` تاريخياً | مراجعة جميع الاستعلامات والتحقق من Explicit Casting (`$1::text`, `$2::jsonb`, إلخ) في `queries.ts`, `syncService.ts`, `integrityService.ts`, `healthCenter.ts` | `FIXED & VERIFIED` |
| DB-05 | تنظيف الصفوف التاريخية الـ `39,779` في البيئة الحية + معالجة `67` تنبيه `extensions_count_mismatch` | متراكم من انقطاع مصادقة GAS وRG API في الفترة السابقة (ممنوع المساس بالبيانات الحية آلياً دون إشراف المالك) | تتوفر أدوات `getOutboxCleanupPreview` و`reconcileSync` و`runDataIntegrityCheck` الجاهزة؛ تنفيذها على الإنتاج بيد المشغل بعد تجديد التوكن | `OPEN` |

---

## 3. أمان التجميعة والأقفال (Connection Pooling & Locking)
- يدعم `backend/db.ts` بيئة Serverless (حد اتصالات منخفض، idle timeout مناسب، Neon `-pooler` وpgBouncer transaction mode) وبيئة Node المستمرة.
- استخدام `SAVEPOINT` via `runWithSavepoint` يعزل فشل الاستعلامات البديلة أو الهجرة داخل المعاملات دون كسر المعاملة الكبرى (`25P02 current transaction is aborted`).
- وجود `pg_advisory_xact_lock` يمنع سباق سحب الدفعات بين Cron المتوازي والطلبات اليدوية.
