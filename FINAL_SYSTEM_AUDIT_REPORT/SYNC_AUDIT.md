# SYNC AUDIT — تدقيق المزامنة وRental Gate API وOutbox

## 1. طبقات المزامنة في النظام
1. **السحب التلقائي والتدريجي من Rental Gate API** (`backend/rgApiClient.ts`, `backend/syncService.ts`, `backend/autoSyncLogic.ts`, `backend/autoSyncWorker.ts`)
2. **التزامن اللحظي للمتصفح** (`backend/changeTracker.ts`, `backend/realtime.ts`, `api/events.ts`, `server.ts`, `assets/js/app.js`)
3. **طابور المرآة إلى Google Sheets** (`sheets_mirror_outbox` في `backend/syncService.ts` + `google-apps-script/NeonSync.gs`)

---

## 2. الحالة الحية والمشاكل الجذرية

| # | المكون | الحالة | الوصف والتشخيص |
|---|---|---|---|
| SYN-01 | سحب Rental Gate المباشر (`rental_gate_direct`) | `BLOCKED` (اعتماد خارجي) | توقف منذ `2026-12-09` بسبب `RG_API_HTTP_401: Token has expired`. كاسر الدائرة (`401/403 Auth Circuit Breaker`) أوقف التكرار العشوائي بنجاح وسجّل `auth_error` في `sync_checkpoints`. عامل الكرون الخارجي `worker.js` ما زال يعاود المحاولة كل 15 دقيقة حتى يتم تجديد `RG_TOKEN`. |
| SYN-02 | دمج صفوف `pending` المكررة في Outbox | `FIXED & VERIFIED` | كان تحديث أي حجز ينشئ صف `upsertReservation` جديداً دون إزالة اللقطة القديمة غير المسحوبة (مما راكم `23,107` صفاً لـ `142` حجزاً). أُضيف منطق Dublicate Coalescing عبر `ROW_NUMBER()` لـ `upsertReservation`, `upsertEmployee`, `upsertProblem`, `upsertSetting` في `enqueueSheetsMirror` و`enqueueSheetsMirrorBatch`. |
| SYN-03 | تصنيف أخطاء الاسترداد من قفل المعالجة (`processing > 5m`) | `FIXED & VERIFIED` | إزالة فرض `'timeout'` الأعمى واستبداله باستنتاج `error_category` من `last_error` الحالي مع حفظ `'auth'`, `'sheet_frozen'`, `'validation'` إلخ. |
| SYN-04 | استرداد ما بعد المهلة (Timeout-after-write) | `FIXED & VERIFIED` | عند `AbortError` أو خطأ الشبكة، يستدعي `verifyOutboxReceiptInGas` التحقق عبر `verifyOutboxReceipt` ويميز الصفوف المطبقة فعلياً في Sheets بـ `completed` دون تكرار. |
| SYN-05 | مزامنة تعديل وحذف المتابعات (`updateFollowUp` / `deleteFollowUp`) | `FIXED - NOT VERIFIED` (بانتظار إعادة نشر GAS) | أضيف الدعم الكامل في `NeonSync.gs` والربط مع `queries.ts`. |
| SYN-06 | تدقيق التطابق وحذف السجلات المكررة (Deduplication Reconciliation) | `FIXED & VERIFIED` | تمرير `dedupeCollapsedCount` و`resNonProbeDuplicatesSkipped` في `ingestIncrementalSyncBatch` يمنع تحذيرات `unfetchedSourceGap` الكاذبة. |
| SYN-07 | زمن وتوافق Delta Sync وSSE | `FIXED & VERIFIED` | توحيد متغيرات `pendingDeltaTriggerAt`, `lastDeltaDurationMs`, `lastSseLatencyMs`, `avgSseLatencyMs` بين `assets/js/app.js` و`src/assets/js/app.js` وتفعيل RBAC في `api/events.ts`. |
| SYN-08 | تصفية التراكم التاريخي لـ Outbox (`39,779` صفاً) بالقاعدة الحية | `OPEN` | يتطلب تشغيل `getOutboxCleanupPreview` وتنفيذه بعد نشر `NeonSync.gs` وتحديث سر المشاركة. |

---

## 3. توصيات التشغيل الفوري للمزامنة
1. تجديد `RG_TOKEN` في الإعدادات (يُصفّر كاسر الدائرة تلقائياً عبر Hash التوكن الجديد).
2. إعادة نشر `google-apps-script/NeonSync.gs` والتحقق عبر `probeGasSheetsMirror`.
3. استخدام معاينة التنظيف في مركز المطور لطيّ الصفوف المكررة التاريخية ثم استئناف Outbox.
