# ARCHITECTURE — المعمارية العامة وتدفق البيانات

## 1. النظرة المعمارية الشاملة
يعتمد **RENTAL GATE CRM** على معمارية هجينة موجهة بالأحداث (Event-Driven + Outbox Pattern)، تُعدّ فيها **Neon PostgreSQL** مصدر الحقيقة الوحيد (Primary Source of Truth)، بينما تعمل **Google Sheets / Apps Script** كمرآة نسخ احتياطي أحادية الاتجاه (من Neon إلى Sheets) مع إمكانية استقبال تغييرات طارئة من Google Sheets.

```text
[Rental Gate External API]
           │ (HTTPS Poll / Auto-Sync Cron / Manual Pull)
           ▼
[Backend Sync Engine] ──(Transactional Write + Advisory Lock + OCC)──▶ [Neon PostgreSQL]
  (api/crm.ts, server.ts,                                                │   ▲
   backend/syncService.ts)                                               │   │
           │                                                             │   │
           ├──▶ [change_events + pg_notify / SSE] ───────────────────────┼───┼──▶ [Browser Clients]
           │      (api/events.ts + server.ts /api/events)                │        (Delta Sync + UI)
           │                                                             ▼
           └──▶ [sheets_mirror_outbox] ──(Batched Idempotent Dispatch)──▶ [Google Apps Script]
                  (Outbox Flush + Receipt Check)                           (NeonSync.gs -> Sheets)
```

---

## 2. مكونات الطبقات ومسؤولياتها

| الطبقة | الملفات الرئيسية | المسؤولية |
|---|---|---|
| **الواجهة الأمامية (Frontend SPA/PWA)** | `index.html`, `src/main.tsx`, `assets/js/*.js`, `src/assets/js/*.js` | واجهة عربية RTL متجاوبة (Vanilla JS + Vite + Tailwind CSS + PWA Workbox)، تخزين محلي IndexedDB (`idb.js`), تحديث لحظي عبر `EventSource` (`app.js`), وكشف التغييرات التفاضلي `getDeltaSync`. |
| **نقاط الدخول (Entrypoints)** | `server.ts` (Express + Vite/Static)، `api/crm.ts`، `api/sync.ts`، `api/events.ts`، `api/health.ts`، `api/version.ts` | تشغيل محلي / Cloud Run عبر `server.ts`، ونشر Serverless على Vercel عبر مجلد `api/`. |
| **الموجه والأمان (Router & Auth)** | `backend/router.ts`, `backend/auth.ts`, `backend/cache.ts`, `backend/gasProxy.ts` | تحقق الجلسات `sessions` (PBKDF2-SHA512 + SHA-256 token hash)، مصفوفة الصلاحيات RBAC، عزل أحداث SSE، وحماية Idempotency الدائمة. |
| **منطق الأعمال والبيانات (Domain & SQL)** | `backend/queries.ts`, `backend/coreBridge.cjs`, `backend/kbService.ts`, `backend/integrityService.ts`, `backend/healthCenter.ts` | العمليات اليومية (حجوزات، متابعات، مشاكل، موظفين، عملاء، قاعدة المعرفة، تسليم الوردية، مركز الصحة والسلامة). |
| **بوابة الاتصال (PG / Gateway)** | `backend/db.ts`, `backend/gatewayDb.ts`, `gateway/server.ts` | دعم الاتصال المباشر بـ PostgreSQL (`pg.Pool` مع تحجيم تلقائي لـ Vercel/Neon Pooler) أو عبر بوابة HTTP Gateway اختيارية. |
| **منظومة المزامنة (Sync & Outbox)** | `backend/syncService.ts`, `backend/rgApiClient.ts`, `backend/autoSyncLogic.ts`, `backend/autoSyncWorker.ts`, `backend/changeTracker.ts`, `backend/realtime.ts` | سحب متوازي وذكي من Rental Gate API، قفل موزع، كاسر دائرة لـ `401/403`، كتابة Outbox، وتنبيه لحظي عبر `LISTEN/NOTIFY` و`change_events`. |
| **المرآة الاحتياطية (GAS)** | `google-apps-script/NeonSync.gs`, `Database.gs`, `Reservations.gs`, `FollowUps.gs`, `Code.gs` | استقبال دفعات `mirrorBatch` عبر `syncFromNeonMirror`، التحقق من سر المشاركة `SYNC_API_SECRET` في زمن ثابت، الحفاظ على الصفوف المجمدة (`clearContent` دون `deleteRow`)، وإرجاع إيصالات الاستلام `verifyOutboxReceipt`. |

---

## 3. تدفق التعديل (Write Path & Conflict Resolution)
1. يرسل المستخدم طلباً عبر `POST /api/crm` متضمناً `token` و`action` و`payload` و`clientRequestId` و`expectedUpdatedAt`/`expectedRowVersion`.
2. يفحص `runWithIdempotency` في `backend/cache.ts` كلاً من الذاكرة وجدول `idempotency_requests` لضمان عدم تكرار التنفيذ عند إعادة الإرسال.
3. تُفتح معاملة PostgreSQL (`BEGIN ... COMMIT`) وتتأكد من `row_version` (Optimistic Concurrency Control):
   - في حال عدم تعارض الحقول: تُدمج التعديلات الآمنة.
   - في حال تعارض نفس الحقل: يُرفض الطلب بـ `CONFLICT_STALE_DATA` مع إرجاع السجل الخادمي وتسجيل الواقعة في `activity_log`.
4. يُدرج حدث في `change_events` و`realtime_events` + إشعار `pg_notify` + صف مرآة في `sheets_mirror_outbox` داخل نفس المعاملة.
5. يدفع خادم الأحداث (`api/events.ts` / `server.ts`) الحدث للمستخدمين المصرح لهم فقط وفق `isSseEventAllowedForSession`، ثم يُشغّل تفريغ Outbox في الخلفية نحو Apps Script.

---

## 4. القيود المعمارية المعتمدة
- **حظر التعديل الجماعي المدمر في المزامنة**: `deleteAllReservations` محجور تلقائياً في Outbox وApps Script (`BLOCKED_BULK_DELETE`) لحماية النسخة الاحتياطية.
- **مرآة أحادية الاتجاه عند التفعيل القياسي**: التغييرات اليدوية المعتمدة تجري في Neon وتُعكس إلى Sheets، بينما تُعالج التضاربات بالاعتماد على `row_version` وتاريخ التحديث.
