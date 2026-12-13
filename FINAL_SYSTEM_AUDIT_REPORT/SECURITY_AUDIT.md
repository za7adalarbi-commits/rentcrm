# SECURITY AUDIT — التدقيق الأمني الشامل

## 1. ملخص الوضع الأمني
تمت مراجعة طبقات المصادقة، الصلاحيات (RBAC)، حقن SQL، XSS، SSRF، تدفق الأسرار، رؤوس الاستجابة، والبث اللحظي SSE.

| # | البند الأمني | النتيجة والحالة | المرجع البرمجي |
|---|---|---|---|
| SEC-01 | تسريب أحداث SSE الإدارية أو الخاصة بمستخدمين آخرين عبر `api/events.ts` | `FIXED & VERIFIED` | نقل `isSseEventAllowedForSession` إلى `backend/auth.ts:482` وتطبيقه في `api/events.ts` (Catch-up + Live) و`server.ts` مع اختبارات صريحة. |
| SEC-02 | غياب رؤوس الحماية المتصفحية في Express وServerless | `FIXED & VERIFIED` | إضافة `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()` في `server.ts`, `api/events.ts`, و`vercel.json` (دون `X-Frame-Options` لضمان عمل المعاينة داخل iframe). |
| SEC-03 | غياب ملف قالب `.env.example` واضح وخالٍ من الأسرار | `FIXED & VERIFIED` | إنشاء `.env.example` بقيم فارغة تماماً لجميع المتغيرات المطلوبة دون أي تسريب لبيانات `.env` الحية. |
| SEC-04 | مسارات `gasProxy` / `pingGasUrl` / `applyUnifiedConnectionSetup` في `api/crm.ts` | `FIXED & VERIFIED` | فرض `requireAuth` و`manage_settings` و`adminPassword` في البيئات كافة. |
| SEC-05 | حماية من SQL Injection & SSRF & XSS | `FIXED & VERIFIED` | جميع استعلامات PG ممررة عبر `$1..$N`، وحدود Host Allowlist مفروضة في `gasProxy.ts` (`script.google.com`, `.googleusercontent.com`) و`rgApiClient.ts` (`api.rentalgate.net`, `admin.rentalgate.net`)، وتطهير DOM بـ `esc()`/`escapeHtml()` بدون `eval`/`document.write`. |
| SEC-06 | تشفير الأسرار الحساسة وحماية `/api/sync` | `FIXED & VERIFIED` | تشفير `rgToken` و`syncApiSecret` داخل قاعدة البيانات بـ AES-256-GCM ومقارنة ثابتة الزمن `verifySharedSecret`. |
| SEC-07 | تمرير توكن الجلسة في رابط `GET /api/events?token=...` (محدودية Browser `EventSource`) | `OPEN` | لأن واجهة `EventSource` في المتصفح لا تدعم إرسال Header `Authorization` مخصصاً؛ التوكن قصير الأجل ومخزن كـ Hash (`sha256`) في DB، ويوصى مستقبلاً باستبداله بتذكرة SSE لمرة واحدة (`exchangeSseTicket`) أو Cookie `HttpOnly`. |
| SEC-08 | استدعاء `npm audit` / تنبيهات الاعتماديات العابرة في `bun.lock` | `OPEN` (غير معرّض عملياً) | التنبيهات في حزم عابرة داخل `jspdf > dompurify`, `exceljs > unzipper`, `vite > esbuild`, و`workbox-build`؛ لا تُمرر أرشيفات مستخدمين غير موثوقين ولا قوالب HTML خام للمكتبات. يُنصح بترقية الحزم المجمعة دورياً في صيانة مقبلة. |

---

## 2. التحقق الحي من الأمان
- الطلب غير المصادق على `GET /api/events` أعاد **`HTTP 401`** فوراً.
- `GET /api/health` و`GET /api/version` أعادا رؤوس الأمان الثلاثة المضافة.
- انظر أيضاً ملف [walkthrough.md](../walkthrough.md) لتفاصيل خطوات الإثبات (`PoC Verification`).
