# BACKEND API AUDIT — تدقيق الخادم وواجهة API

## 1. نطاق المراجعة
- نقاط الدخول: `server.ts`, `api/crm.ts`, `api/events.ts`, `api/sync.ts`, `api/health.ts`, `api/version.ts`
- الموجه والأعمال: `backend/router.ts`, `backend/queries.ts`, `backend/cache.ts`, `backend/auth.ts`, `backend/kbService.ts`, `backend/integrityService.ts`, `backend/healthCenter.ts`

---

## 2. المشاكل المكتشفة وما تم إصلاحه

| # | المشكلة | الموقع | الحالة | الإجراء المتخذ |
|---|---|---|---|---|
| BE-01 | `runWithIdempotency` في `backend/cache.ts` كان يحفظ النتائج في `WeakMap` بالذاكرة فقط ولا يستخدم جدول PostgreSQL `idempotency_requests`، مما يفقد الحماية بعد Restart أو بين Serverless Instances | `backend/cache.ts` | `FIXED & VERIFIED` | الترقية لقراءة والكتابة في جدول `idempotency_requests` مع حفظ عزل المستخدم عبر المفتاح المركب `idemp:<employeeId>:<action>:<clientRequestId>` وتمرير fallback نظيف عند غياب الجدول في الاختبارات الجزئية. |
| BE-02 | إجراء `updateFollowUp` في `backend/queries.ts` لم يكن يغلف العملية بـ `runWithIdempotency` ولا يسجل `updateFollowUp` في `sheets_mirror_outbox` و`change_events` للأب `Reservation` | `backend/queries.ts` | `FIXED & VERIFIED` | إضافه `runWithIdempotency` وإدراج `updateFollowUp` + `upsertReservation` بالـ Outbox + `recordChangeEvent` للحجز الأب + تفريغ بالخلفية. |
| BE-03 | `deleteFollowUp` عند إعادة احتساب حالة الحجز الأب لم يكن يرفع `row_version` على جدول `reservations` | `backend/queries.ts` | `FIXED & VERIFIED` | إضافة `row_version = COALESCE(row_version, 1) + 1` عند تحديث الحجز الأب بعد حذف المتابعة، مع التحقق من تسلسل النسخ (`1 -> 2 -> 3 -> 4`). |
| BE-04 | مسارات HTTP في `server.ts` و`api/events.ts` افتقرت إلى رؤوس الأمان القياسية (`X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`) | `server.ts`, `api/events.ts`, `vercel.json` | `FIXED & VERIFIED` | إضافة Middleware عام في `server.ts` وإعدادات في `api/events.ts` و`vercel.json` دون كسر تضمين iframe. |
| BE-05 | دالة `applyUnifiedConnectionSetup` في `api/crm.ts` و`gasProxy` و`pingGasUrl` | `api/crm.ts` | `FIXED & VERIFIED` | مراجعة وتحقق تام من إلزامية `requireAuth` و`adminPassword` في كل بيئات التشغيل. |
| BE-06 | تدفق الإعداد الكامل للعمليات (`150+` action في `router.ts`) و`api_request_logs` | `backend/router.ts`, `backend/requestMonitor.ts` | `FIXED & VERIFIED` | فحص الربط واختباره بالكامل ضمن 412 اختباراً مع تتبع `requestId` ومعالجة الأخطاء البنيوية دون كشف أي Stack Trace خام للمتصفح. |

---

## 3. التحقق من المعاملات والتزامن (Transactions & OCC)
- جميع عمليات الكتابة الأساسية (`addFollowUp`, `updateFollowUp`, `deleteFollowUp`, `updateReservationDetails`, `quickUpdateReservationStatus`, `assignEmployees`, `createProblem`, `updateProblem`, `moveFollowUpCard`) تنفذ داخل `withTransaction` مع `pg_advisory_xact_lock` عند الحاجة.
- تستخدم استعلامات PostgreSQL المعلمات المرقمة `$1..$N` مع Explicit Casting (`::text`, `::int`, `::boolean`, `::jsonb`, `::timestamptz`) لتفادي أخطاء `could not determine data type of parameter $1` نهائياً.
- تحققات `row_version` و`expectedUpdatedAt` تحفظ السلامة عند التعديل المتوازي من أكثر من موظف.
