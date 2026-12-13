# ISSUES REGISTER — سجل المشاكل المكتشفة

| ID | الخطورة | المجال | الوصف | الحالة | المرجع |
|---|---|---|---|---|---|
| ISS-01 | High | Frontend Parity | انجراف `assets/js/app.js` vs `src/assets/js/app.js` (متغيرات strict-mode مفقودة و`pendingDeltaTriggerAt`) وفقدان `src/assets/js/employees.js` مما أفشل 15 اختباراً | `FIXED & VERIFIED` | `assets/js/*`, `src/assets/js/*` |
| ISS-02 | High | GAS Mirror | عدم دعم `updateFollowUp` و`deleteFollowUp` في `google-apps-script/NeonSync.gs` وتسبب ذلك في صفوف `dead_letter` | `FIXED - NOT VERIFIED` (اختبار VM نجح؛ بانتظار نشر `/exec`) | `google-apps-script/NeonSync.gs:752-815` |
| ISS-03 | High | Security / SSE | غياب فلتر `isSseEventAllowedForSession` عن `api/events.ts` مقارنة بـ `server.ts` | `FIXED & VERIFIED` | `backend/auth.ts:482`, `api/events.ts` |
| ISS-04 | Medium | Backend Idempotency | `runWithIdempotency` في `backend/cache.ts` كان محفوظاً في الذاكرة فقط و`updateFollowUp` غير محمي بـ Idempotency | `FIXED & VERIFIED` | `backend/cache.ts`, `backend/queries.ts` |
| ISS-05 | Medium | Outbox Bloat | تضخم صفوف `pending` المكررة لنفس الحجز (`23,107` صفاً عبر `142` كياناً بالقاعدة الحية) | `FIXED & VERIFIED` (برمجياً للقادم) / `OPEN` (تنظيف التاريخي بالقاعدة الحية) | `backend/syncService.ts` |
| ISS-06 | Medium | Outbox Diagnostics | استرداد قفل `processing` كان يبدل `error_category` إلى `'timeout'` رغم وجود `UNAUTHORIZED` | `FIXED & VERIFIED` | `backend/syncService.ts:4258` |
| ISS-07 | Medium | Security Headers | غياب `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy` في Express وVercel وSSE | `FIXED & VERIFIED` | `server.ts`, `api/events.ts`, `vercel.json` |
| ISS-08 | Low | DevEx / Config | عدم وجود `.env.example` مرجعي آمن في المستودع | `FIXED & VERIFIED` | `.env.example` |
| ISS-09 | Critical (Operational) | RG Auto-Sync | انتهاء صلاحية `RG_TOKEN` منذ `2026-12-09` (`RG_API_HTTP_401: Token has expired`) مع استمرار محاولات `worker.js` | `BLOCKED` | `sync_checkpoints` (`rental_gate_direct`) |
| ISS-10 | Medium | Data Integrity | `67` حالة مفتوحة `extensions_count_mismatch` في جدول `data_integrity_issues` | `OPEN` | قاعدة Neon الحية |
| ISS-11 | Low | Security Transport | تمرير التوكن في query string لـ `GET /api/events?token=...` بسبب قيد `EventSource` | `OPEN` | `api/events.ts`, `assets/js/app.js` |
| ISS-12 | Low | Dependencies | تنبيهات حزم عابرة في `bun.lock` (`dompurify`, `unzipper`, `esbuild`, `workbox-build`) غير مستغلة مباشرة | `OPEN` | `bun.lock` |
