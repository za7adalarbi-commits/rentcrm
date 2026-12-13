# GOOGLE SHEETS & APPS SCRIPT AUDIT — تدقيق Google Sheets وApps Script

## 1. الدور المعماري الصحيح
- **Google Sheets** في البنية الحالية هي **مرآة نسخ احتياطي وتقارير ثانوية** وليست قاعدة البيانات الأساسية.
- يجب ألا تُفقد البيانات أو تُكسر الصفوف المجمدة أبداً (`frozenRows`).

---

## 2. نقاط الخلل المكتشفة والإصلاحات في `google-apps-script/`

| # | المشكلة | الملف | الحالة | التفاصيل |
|---|---|---|---|---|
| GAS-01 | عدم وجود معالج `updateFollowUp` في `handleNeonMirrorSync_` | `google-apps-script/NeonSync.gs` (سطر 752) | `FIXED - NOT VERIFIED` (تم الاختبار في `vm` محلي؛ بانتظار إعادة النشر على GAS `/exec`) | دمج `action === 'updateFollowUp'` مع `appendFollowUp` وتطبيع `id = normalizeStr(data.id || data.followUpId)` عبر `fuBatch` الدفعي. |
| GAS-02 | عدم وجود معالج `deleteFollowUp` في `handleNeonMirrorSync_` (سبب صفوف `dead_letter` في Outbox) | `google-apps-script/NeonSync.gs` (سطور 756–815) | `FIXED - NOT VERIFIED` (تم الاختبار في `vm` محلي؛ بانتظار إعادة النشر على GAS `/exec`) | تنفيذ حذف نظيف لسجلات `FollowUpHistory` والمتابعة عبر `deleteRecordByKey` (باستخدام `clearContent` + ضغط الصفوف، **صفر `deleteRow()`**)، وإعادة احتساب `internalStatus` و`lastUpdateText` للحجز الأب، وإرجاع نجاح Idempotent حتى لو حُذفت المتابعة مسبقاً من الجدول. |
| GAS-03 | حماية الصفوف المجمدة `frozenRows >= 2` | `google-apps-script/Database.gs` & `NeonSync.gs` | `FIXED & VERIFIED` | استخدام `clearContent` بدلاً من `deleteRow`/`deleteRows` لحماية الصفوف المجمدة ومنع خطأ `"Sorry, it is not possible to delete all non-frozen rows"`. |
| GAS-04 | التحقق من سر المشاركة وتأكيد الاستلام | `google-apps-script/NeonSync.gs` (`verifyNeonMirrorSecret_`, `handleVerifyOutboxReceipt_`) | `FIXED & VERIFIED` | استخدام مقارنة زمن ثابت `constantTimeEqual_` وتخزين إيصالات الاستلام (`appliedKeys`, `found`, `receipts`) لاسترداد عمليات المهلة (Timeout-after-write). |
| GAS-05 | حظر الحذف الكلي عن طريق المزامنة | `google-apps-script/NeonSync.gs` (سطر 878) | `FIXED & VERIFIED` | `action === 'deleteAllReservations'` مرفوض صراحة بـ `BLOCKED_BULK_DELETE` لحماية النسخة الاحتياطية في Sheets. |

---

## 3. متطلبات النشر لـ Google Apps Script (`/exec`)
لتفعيل التعديلات الجديدة (`updateFollowUp` و`deleteFollowUp`) في البيئة السحابية الحية:
1. نسخ ملف `google-apps-script/NeonSync.gs` المحدّث إلى مشروع Google Apps Script المرتبط بجدول البيانات.
2. إنشاء **New Deployment / Manage Deployments** على نوع Web App (تحديث الإصدار النشط).
3. التأكد من تطابق `SYNC_API_SECRET` في Script Properties مع `.env` / Vercel ثم الضغط على **اختبار المصادقة مع GAS** من مركز المطور.
