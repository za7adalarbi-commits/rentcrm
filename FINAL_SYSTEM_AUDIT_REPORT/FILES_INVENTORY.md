# FILES INVENTORY — جرد ملفات المشروع

إجمالي حجم الكود المصدري والاختبارات والوثائق في المستودع (باستثناء `node_modules` و`dist`): **~240,069 سطراً** (و**~140,478 سطراً** لملفات التشغيل الأساسية).

---

## 1. ملفات الجذر والتكوين (Root & Entrypoints)

| المسار | الأسطر | الوظيفة |
|---|---:|---|
| `server.ts` | 464 | خادم Express الرئيسي (Dev + Production Node)، يخدم API وSSE ورؤوس الأمان |
| `index.html` | 127 | نقطة دخول SPA وPWA وتحميل السكربتات بالترتيب المعتمد |
| `package.json` | ~95 | تعريف السكربتات (`dev`, `build`, `lint`, `test`, `start`) والاعتماديات |
| `tsconfig.json` | 27 | إعدادات TypeScript الصارمة (`noEmit`, `ES2022`, `bundler`) |
| `vercel.json` | 99 | توجيهات Vercel Serverless Functions + Cron + رؤوس الأمان المضافة |
| `vite.config.ts` | 318 | بناء Vite وPWA Workbox ومزامنة `src/assets/js` أثناء البناء |
| `.env.example` | ~45 | قالب متغيرات البيئة الآمن بدون أي مفاتيح فعلية (أُنشئ في هذا التدقيق) |
| `walkthrough.md` | ~125 | ملخص الأمان وإثبات التحقق (`# Security Summary` & `## PoC Verification`) |
| `metadata.json` | ~10 | تعريف اسم ووصف التطبيق في بيئة الاستضافة |

---

## 2. واجهات Serverless (`api/`)

| المسار | الأسطر | الوظيفة |
|---|---:|---|
| `api/crm.ts` | 443 | نقطة تجميع عمليات CRM (`POST /api/crm`) + بوابات Setup/Auth/Proxy |
| `api/events.ts` | 318 | بث الأحداث اللحظي SSE (`GET /api/events`) مع Catch-up وفلتر الصلاحيات |
| `api/sync.ts` | 185 | بوابة Webhook/Cron للمزامنة التلقائية وتشغيل Outbox مع التحقق الثابت بالسر |
| `api/health.ts` | 100 | فحص الصحة السريع وتوفر قاعدة البيانات وإحصائيات الحجوزات (`GET /api/health`) |
| `api/version.ts` | 15 | نشر بيان النسخة وتوقيعات SHA-256 للأصول (`GET /api/version`) |

---

## 3. الخادم الخلفي (`backend/` — 32 ملفاً)

| المسار | الأسطر | الوظيفة |
|---|---:|---|
| `backend/queries.ts` | 11,661 | جميع استعلامات وعمليات CRM المعاملاتية والـ CRUD وOCC |
| `backend/syncService.ts` | 9,240 | محرك المزامنة مع RG API، دمج/تفريغ Outbox، معالجة الأخطاء وCheckpoints |
| `backend/db.ts` | 4,083 | إدارة `pg.Pool`، التهيئة التلقائية للـ 47 جدولاً، والترحيلات (Migrations) |
| `backend/healthCenter.ts` | 3,583 | فاحص مركز صحة البيانات والنظام وتشخيص Outbox وRG API وData Integrity |
| `backend/kbService.ts` | 2,072 | خدمات قاعدة المعرفة (شركات، فروع، سياسات، أسئلة، ردود سريعة، تدقيق) |
| `backend/integrityService.ts` | 1,229 | خدمة فحص تكامل البيانات واكتشاف الشذوذ وإصلاحها والتراجع |
| `backend/outboxPreviewService.ts` | 1,126 | خدمة معاينة وتنظيف صفوف Outbox المتراكمة بأمان |
| `backend/pgMigration.ts` | 874 | ترحيل البيانات من Google Sheets إلى Neon PostgreSQL |
| `backend/rgApiClient.ts` | 801 | عميل الاتصال الآمن بـ Rental Gate API (Host Allowlist + Retry + Decrypt) |
| `backend/dataIntegrity.ts` | 761 | قواعد فحص سلامة وتناسق الحجوزات والمتابعات والتمديدات |
| `backend/kbLogic.ts` | 757 | منطق البحث والتصنيف لقاعدة المعرفة |
| `backend/autoSyncLogic.ts` | 707 | المنطق الحسابي البحت لدورات السحب التدريجي والكامل |
| `backend/serverConfig.ts` | 699 | حل إعدادات الخادم (DB + Env + Encryption) بدون تسريب الأسرار |
| `backend/router.ts` | 673 | موجه إجراءات `/api/crm` وفحص الصلاحيات وقياس الطلبات |
| `backend/devControlCenter.ts` | 665 | مركز تحكم المطور وإدارة الأخطاء وتشخيصات النظام |
| `backend/auth.ts` | 531 | التشفير (PBKDF2/AES-GCM)، الجلسات، RBAC، وفلتر `isSseEventAllowedForSession` |
| `backend/outboxPreviewLogic.ts` | 519 | قواعد تصنيف وحساب تنظيف Outbox |
| `backend/autoSyncWorker.ts` | 478 | عامل السحب الخلفي وإدارة حالة `sync_worker_state` |
| `backend/cache.ts` | 472 | كاش الاستعلامات + `runWithIdempotency` الدائم في قاعدة البيانات |
| `backend/setupService.ts` | 463 | الإعداد الأولي الموحد للاتصال بقاعدة البيانات وApps Script |
| `backend/customerHelpers.ts` | 431 | تطبيع أرقام الهواتف والهوية وإثراء ملفات العملاء |
| `backend/logger.ts` | 425 | تسجيل الأخطاء البنيوي في `error_logs` دون تسريب بيانات حساسة |
| `backend/gatewayDb.ts` | 421 | محول التنفيذ عبر Gateway HTTP |
| `backend/realtime.ts` | 376 | ناقل الأحداث اللحظي في الذاكرة وPostgreSQL `LISTEN/NOTIFY` |
| `backend/gatewayProtocol.ts` | 372 | توقيع والتحقق من حزم Gateway |
| `backend/changeTracker.ts` | 369 | تسجيل `change_events` و`realtime_events` لتدفق Delta/SSE |
| `backend/coreBinding.ts` | 342 | ربط وتغليف `coreBridge.cjs` للـ TypeScript |
| `backend/vercelEnv.ts` | 270 | مزامنة متغيرات البيئة مع Vercel REST API عند الإعداد |
| `backend/gasProxy.ts` | 259 | وكيل HTTPS الآمن نحو Google Apps Script (Host Allowlist) |
| `backend/requestMonitor.ts` | 244 | مراقبة زمن الاستجابة ونسب الفشل للـ API |
| `backend/versionManifest.ts` | 233 | حساب بصمات SHA-256 للملفات وإصدار البناء |
| `backend/fixedConfig.ts` & `schemaSql.ts` & `coreBridge.cjs` | 13,477 | الثوابت المشتركة، قراءة SQL، والنواة الموحدة مع الواجهة |

---

## 4. الواجهة الأمامية (`assets/js/` و`src/assets/js/` — 29 ملف JS متطابقاً)

| المسار | الأسطر | الوظيفة |
|---|---:|---|
| `assets/js/api.js` | 13,857 | طبقة الاتصال بـ API، الجلسة، Cache، وDelta Sync Client |
| `assets/js/core.js` | 13,447 | القواعد المشتركة (حالات، صلاحيات، تنسيق، حسابات زمنية) |
| `assets/js/app.js` (+ `src/assets/js/app.js`) | 8,187 | المنسق العام للتطبيق، التبويبات، الإشعارات، SSE، وتحديث الإصدار الصامت |
| `assets/js/reservations.js` | 7,097 | جداول وفلاتر الحجوزات وتفاصيل الحجز والتعديلات المتزامنة |
| `assets/js/settings.js` | 6,179 | الإعدادات العامة، المزامنة، Apps Script، الأدوار، وصيانة النظام |
| `assets/js/employees.js` (+ `src/assets/js/employees.js`) | 3,396 | إدارة الموظفين، التفويضات، التخصيص، وصلاحيات الواجهة |
| `assets/js/dashboard.js` | 2,837 | لوحة المؤشرات والتحليلات والبطاقات التنفيذية |
| `assets/js/reports.js` | 2,821 | التقارير وإعدادات التصدير |
| `assets/js/knowledgeBase.js` | 2,479 | قاعدة المعرفة، الشركات، الفروع، والردود السريعة |
| `assets/js/customers.js` | 2,203 | إدارة العملاء وملاحظاتهم ومرفقاتهم وسجلهم |
| `assets/js/followups.js` | 1,890 | لوحة المتابعات (Kanban + قوائم + سحب وإفلات) |
| `assets/js/problems.js` | 1,444 | إدارة الشكاوى والمشاكل وتحديثاتها |
| `assets/js/excelDesigner.js` & `handover.js` & `pdfControls.js` | 4,262 | مصمم Excel، تسليم الوردية، وضبط تقارير PDF |
| بقية الوحدات (`idb.js`, `auth.js`, `dragEngine.js`, `devControlCenter.js`, إلخ) | ~9,500 | التخزين المحلي، السحب والإفلات، مركز المطور، وحالة المزامنة |

---

## 5. طبقة Google Apps Script (`google-apps-script/` — 20 ملفاً) وقاعدة البيانات (`database/`)

- `database/schema.sql` (1,203 سطراً): المخطط المرجعي الكامل (47 جدولاً + الفهارس).
- `google-apps-script/*.gs` (19 سكربت + `appsscript.json`): أبرزها `NeonSync.gs` (1,094 سطراً)، `Reservations.gs` (2,158 سطراً)، `RentalGateAPI.gs` (1,829 سطراً)، `Database.gs` (1,371 سطراً)، `Utils.gs` (1,174 سطراً).
- `tests/*.test.ts`: **54 ملف اختبار تغطي كامل النظام**.
