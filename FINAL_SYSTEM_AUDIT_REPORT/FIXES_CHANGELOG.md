# FIXES CHANGELOG — سجل الإصلاحات المنفذة

التغييرات المطبّقة خلال جلسة التدقيق الشاملة:

1. **`assets/js/app.js` & `src/assets/js/app.js`**
   - دمج متغيرات قياس Delta وSSE (`pendingDeltaTriggerAt`, `lastDeltaDurationMs`, `lastSseLatencyMs`, `avgSseLatencyMs`) لتجنب أخطاء `ReferenceError` في strict mode وضمان تطابق تام (`diff -u` = 0).

2. **`src/assets/js/employees.js`**
   - مزامنة كاملة من `assets/js/employees.js` لإزالة فجوة البناء والأصول.

3. **`google-apps-script/NeonSync.gs`**
   - إضافة معالجة `action === 'updateFollowUp'` في `handleNeonMirrorSync_` وتطبيع `id = data.id || data.followUpId`.
   - إضافة معالجة `action === 'deleteFollowUp'` بشكل آمن (`deleteRecordsWhere_` على `FollowUpHistory` + `deleteRecordByKey` بـ `clearContent` دون أي `deleteRow()` + إعادة احتساب حالة الحجز الأب + idempotency عند غياب السجل مسبقاً).

4. **`backend/queries.ts`**
   - تغليف `updateFollowUp` بـ `runWithIdempotency` وحقن `updateFollowUp` و`upsertReservation` في `sheets_mirror_outbox` + `recordChangeEvent` للحجز الأب + تفريغ بالخلفية.
   - إضافة زيادة `row_version = COALESCE(row_version, 1) + 1` عند تحديث الحجز الأب في `deleteFollowUp`.

5. **`backend/cache.ts`**
   - ترقية `runWithIdempotency` للقراءة من `idempotency_requests` وحفظ النتائج فيها (بجانب الذاكرة السريعة `WeakMap`) مع Fallback آمن لمحاكيات الاختبار التي لا تنشئ الجدول.

6. **`backend/syncService.ts`**
   - إضافة `COALESCEABLE_MIRROR_ACTIONS` (`upsertReservation`, `upsertEmployee`, `upsertProblem`, `upsertSetting`) ودمج صفوف `pending` غير المحجوزة (`retry_count = 0 AND locked_at IS NULL`) عبر `ROW_NUMBER()` داخل `enqueueSheetsMirror` و`enqueueSheetsMirrorBatch`.
   - إصلاح استرداد الأقفال المتوقفة (`status = 'processing' AND locked_at < NOW() - INTERVAL '5 minutes'`) لحفظ `error_category` غير الفارغة أو استنتاجها من `last_error` بدلاً من فرض `'timeout'` عشوائياً.

7. **`backend/auth.ts` & `api/events.ts` & `server.ts`**
   - تصدير `isSseEventAllowedForSession(ev, session)` من `backend/auth.ts` وإلزامه في `api/events.ts` (لأحداث Catch-up وأحداث البث الحي) وفي `server.ts`.
   - إضافة Middleware الرؤوس الأمنية (`X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`) في `server.ts` و`api/events.ts` و`vercel.json`.

8. **`.env.example`**
   - إنشاء قالب متغيرات البيئة القياسي بدون أي أسرار أو كلمات مرور.

9. **`tests/comprehensiveAuditFixes.test.ts` & `tests/productionSyncAndGasAuthDiagnostics.test.ts`**
   - إضافة 7 اختبارات شاملة جديدة وتحديث تأكيد SQL في اختبار استرداد القفل المتوقف ليتوافق مع الحفاظ على `error_category` الأصلي.
