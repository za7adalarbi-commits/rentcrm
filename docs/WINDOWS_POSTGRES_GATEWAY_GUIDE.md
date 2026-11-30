# دليل ربط Rental Gate CRM على Vercel بقاعدة PostgreSQL المحلية على Windows

هذا الدليل يوضح خطوة بخطوة كيفية تشغيل قاعدة البيانات **`rentcrm`** على جهاز **Windows** بأمان، وربط تطبيق **Vercel** بها عبر **بوابة HTTPS محلية (Database & Realtime Gateway)** و**Cloudflare Tunnel**، مع الحفاظ على كامل المزايا (Transactions، Savepoints، Connection Pool، و`LISTEN/NOTIFY` للبث اللحظي).

---

## 1. البنية التقنية المعتمدة (ولماذا تم اختيارها)

- **PostgreSQL (Windows `127.0.0.1:5432`)**: يعمل محليًا فقط على جهاز Windows بدون فتح المنفذ `5432` على الإنترنت أو الراوتر.
- **Database & Realtime Gateway (`gateway/server.ts` على `127.0.0.1:4100`)**:
  - يدير `pg.Pool` محليًا بجانب قاعدة البيانات.
  - يحتفظ باتصال `pg.Client` دائم ينفذ `LISTEN crm_sync_events` ويعيد الاتصال تلقائيًا مع فحص نبض كل 30 ثانية.
  - يوفر معاملات ACID حقيقية ممسوكة على نفس اتصال PostgreSQL (`/v1/tx/begin`, `/v1/tx/query`, `/v1/tx/commit`, `/v1/tx/rollback`) لدعم `BEGIN` و`COMMIT` و`ROLLBACK` و`SAVEPOINT`.
  - يطبّق سياسة SQL أمنية صارمة تمنع أوامر التدمير (`DROP TABLE`, `DROP DATABASE`, `TRUNCATE`, `COPY ... PROGRAM`, `GRANT/REVOKE`, وتعدد الجمل `;`).
  - يتحقق من كل طلب قادم من Vercel عبر **Bearer Token + توقيع HMAC-SHA256 + Timestamp + Nonce لمنع Replay**.
- **Cloudflare Tunnel (`cloudflared`)**: ينشئ نفق HTTPS مشفر صادر من جهاز Windows إلى `https://db.yourdomain.com` ويوجهه محليًا إلى `http://127.0.0.1:4100` فقط.
- **Vercel Serverless Functions + `/api/events`**:
  - جميع طلبات CRM تتصل عبر HTTPS بالبوابة باستخدام `backend/gatewayDb.ts`.
  - نقطة `/api/events` على Vercel تربط المتصفح ببث Gateway SSE وتدير تدوير الاتصال (`rotate`) كل ~8.5 ثانية قبل مهلة Vercel Serverless مع تمرير `since=<lastSeq>` لعدم فقد أي حدث.

---

## 2. تحضير PostgreSQL على جهاز Windows (التحقق بدون مسح أي بيانات)

> **المكان:** PowerShell **كـ مسؤول (Run as Administrator)** على جهاز Windows.

1. تحقق من تشغيل خدمة PostgreSQL واسمها الفعلي:
```powershell
Get-Service -Name "postgresql*"
```

2. تأكد أن PostgreSQL يستمع على **`127.0.0.1:5432`** (أو `localhost`) وليس مكشوفًا في جدار الحماية للخارج. افتح ملف `postgresql.conf` (عادةً داخل `C:\Program Files\PostgreSQL\<version>\data\postgresql.conf`) وتأكد من:
```ini
listen_addresses = '127.0.0.1'
port = 5432
```
وفي `pg_hba.conf` تأكد أن الاتصالات محلية فقط (`127.0.0.1/32` و`::1/128`).

3. تأكد من عدم وجود قاعدة سماح في Windows Firewall تفتح المنفذ `5432` للخارج:
```powershell
Get-NetFirewallRule | Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' } |
  Get-NetFirewallPortFilter | Where-Object { $_.LocalPort -eq 5432 }
```
*(إذا ظهرت أي قاعدة Inbound للمنفذ `5432` احذفها أو عطّلها فورًا.)*

4. تحقق من اتصال المستخدم `rentcrm_owner` بقاعدة `rentcrm` ووجود الجداول المستوردة من `E:\RentalGateBackup\rentcrm_schema.sql` (لن يتم حذف أو إعادة إنشاء أي شيء):
```powershell
psql -h 127.0.0.1 -p 5432 -U rentcrm_owner -d rentcrm -c "\dt"
```

---

## 3. تجهيز المشروع وتوليد المفاتيح السرية على Windows

> **المكان:** PowerShell داخل مجلد المشروع `E:\rentcrm`.

1. انتقل لمجلد المشروع وثبّت الحزم:
```powershell
Set-Location E:\rentcrm
npm install
```

2. شغّل سكربت توليد المفاتيح السرية العشوائية القوية:
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\windows\generate-secrets.ps1
```
احتفظ بالقيم الظاهرة (`DB_GATEWAY_TOKEN`, `DB_GATEWAY_HMAC_SECRET`, `RG_ENCRYPTION_KEY`, `SYNC_API_SECRET`) لأنك ستضعها في `.env` على Windows وفي Vercel Environment Variables.

3. أنشئ ملف `.env` من القالب:
```powershell
Copy-Item .env.example .env
notepad .env
```

املأ القيم داخل `E:\rentcrm\.env` كالتالي (مع استبدال القيم الفعلية):
```env
CONNECTION_MODE=neon
DB_TRANSPORT=pg
GATEWAY_HOST=127.0.0.1
GATEWAY_PORT=4100

PGHOST=127.0.0.1
PGPORT=5432
PGDATABASE=rentcrm
PGUSER=rentcrm_owner
PGPASSWORD=<كلمة_مرور_rentcrm_owner>
PGSSLMODE=disable
DATABASE_URL=postgresql://rentcrm_owner:<كلمة_مرور_rentcrm_owner>@127.0.0.1:5432/rentcrm?sslmode=disable

DB_GATEWAY_TOKEN=<القيمة_المولدة>
DB_GATEWAY_HMAC_SECRET=<القيمة_المولدة>
RG_ENCRYPTION_KEY=<القيمة_المولدة>
SYNC_API_SECRET=<القيمة_المولدة>
RG_TOKEN=<توكن_RentalGate_إن_وجد>
RG_API_BASE_URL=https://api.rentalgate.net/api
```

> **مهم جدًا:** تأكد أن `.env` موجود ضمن `.gitignore` ولا يتم رفعه إلى GitHub مطلقًا.

4. اختبر تشغيل البوابة محليًا قبل إعداد Cloudflare:
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\windows\start-gateway.ps1 -Mode gateway
```
وفي نافذة PowerShell ثانية اختبر نبض البوابة:
```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:4100/healthz"
```
يجب أن يعود `ok : True` و`status : alive`. (اضغط `Ctrl+C` لإيقاف التشغيل التجريبي قبل تسجيل الخدمات الدائمة).

---

## 4. إعداد Cloudflare Tunnel (HTTPS آمن بدون فتح منافذ)

> **المكان:** PowerShell على جهاز Windows + حساب Cloudflare الذي يملك نطاقك (Domain).

1. ثبّت `cloudflared`:
```powershell
winget install --id Cloudflare.cloudflared -e
```

2. سجّل الدخول في Cloudflare (سيفتح المتصفح لاختيار النطاق):
```powershell
cloudflared tunnel login
```

3. أنشئ نفقًا باسم `rentcrm-db`:
```powershell
cloudflared tunnel create rentcrm-db
```
انسخ **Tunnel UUID** الظاهر في المخرجات (مثال: `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`).

4. أنشئ سجل DNS للنطاق الفرعي (مثال: `db-gw.yourdomain.com`):
```powershell
cloudflared tunnel route dns rentcrm-db db-gw.yourdomain.com
```

5. أنشئ ملف إعدادات النفق `$env:USERPROFILE\.cloudflared\config.yml`:
```powershell
$cfDir = Join-Path $env:USERPROFILE ".cloudflared"
@"
tunnel: <ضع_هنا_TUNNEL_UUID>
credentials-file: $cfDir\<ضع_هنا_TUNNEL_UUID>.json

ingress:
  - hostname: db-gw.yourdomain.com
    service: http://127.0.0.1:4100
    originRequest:
      noTLSVerify: false
      connectTimeout: 10s
      keepAliveTimeout: 90s
  - service: http_status:404
"@ | Set-Content -Path (Join-Path $cfDir "config.yml") -Encoding UTF8
```

6. **(مستحسن جدًا في Cloudflare Dashboard)**:
   - فعّل **Always Use HTTPS**.
   - تأكد أن Cloudflare لا يضع صفحة تحدي/Bot Fight Mode أو Cloudflare Access Login HTML أمام `db-gw.yourdomain.com` لأن طلبات Vercel البرمجية تستخدم ترويسات `Authorization + X-RG-Signature`. (أو أضف WAF Skip Rule للمسارات `/v1/*` مع الإبقاء على Rate Limiting معقول).
   - بعد تشغيل النفق تحقق من الاتصال عبر HTTPS:
```powershell
Invoke-RestMethod -Uri "https://db-gw.yourdomain.com/healthz"
```

---

## 5. إعداد متغيرات البيئة على Vercel

> **المكان:** لوحة تحكم Vercel → المشروع → **Settings → Environment Variables** (لبيئة Production و Preview).

1. **احذف** أو عطّل متغير `DATABASE_URL` / `NEON_DATABASE_URL` / `POSTGRES_URL` القديم الخاص بـ Neon من Vercel حتى لا يتصل Vercel بـ Neon بالخطأ.
2. أضف المتغيرات التالية في Vercel (بنفس القيم المولدة في `.env` على Windows):

| المتغير | القيمة |
|---|---|
| `CONNECTION_MODE` | `neon` |
| `DB_TRANSPORT` | `gateway` |
| `DB_GATEWAY_URL` | `https://db-gw.yourdomain.com` |
| `DB_GATEWAY_TOKEN` | نفس قيمة `DB_GATEWAY_TOKEN` في Windows |
| `DB_GATEWAY_HMAC_SECRET` | نفس قيمة `DB_GATEWAY_HMAC_SECRET` في Windows |
| `RG_ENCRYPTION_KEY` | نفس قيمة `RG_ENCRYPTION_KEY` في Windows |
| `SYNC_API_SECRET` | نفس قيمة `SYNC_API_SECRET` في Windows |
| `RG_API_BASE_URL` | `https://api.rentalgate.net/api` |
| `RG_TOKEN` | توكن Rental Gate (اختياري إذا كان محفوظًا ومشفرًا داخل قاعدة البيانات) |
| `VERCEL_SSE_WINDOW_MS` | `8500` |

3. ادفع التحديثات إلى GitHub ثم أعد نشر المشروع (**Redeploy**) على Vercel.

---

## 6. التشغيل التلقائي عند إقلاع Windows والمراقبة الدائمة

> **المكان:** PowerShell **كـ مسؤول (Run as Administrator)** داخل `E:\rentcrm`.

1. سجّل مهام التشغيل التلقائي (`RentalGate-DbGateway`, `RentalGate-AutoSyncWorker`, `RentalGate-Cloudflared`, `RentalGate-Watchdog`):
```powershell
Set-Location E:\rentcrm
powershell -ExecutionPolicy Bypass -File .\scripts\windows\install-services.ps1
```

2. تحقّق أن المهام تعمل:
```powershell
Get-ScheduledTask -TaskName "RentalGate-*" | Select-Object TaskName, State
```

3. امنع جهاز Windows من الدخول في وضع السكون (Sleep / Hibernate) حتى يظل متصلًا على مدار الساعة:
```powershell
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
```

4. لمعاينة السجلات (Logs) على Windows في أي وقت:
```powershell
Get-Content E:\rentcrm\logs\gateway.log -Tail 50 -Wait
```

---

## 7. قائمة التحقق والاختبار النهائية

1. **فحص صحة Vercel (`/api/health`)**: افتح `https://<your-vercel-app>/api/health` — تأكد من ظهور:
   - `"connected": true`
   - `"transport": "gateway"`
   - `"mode": "neon"`
2. **فحص مركز صحة قاعدة البيانات من لوحة CRM**: سجل الدخول، ثم من الإعدادات شغّل فحص الاتصال (تظهر رسالة: `اتصال PostgreSQL (بوابة Windows الآمنة) ناجح`).
3. **اختبار التحديث اللحظي (`LISTEN/NOTIFY` + SSE)**: افتح التطبيق في متصفحين/نافذتين، أنشئ متابعة أو حدّث حالة حجز في إحداهما، ولاحظ تحديث النافذة الأخرى لحظيًا عبر `/api/events`.
4. **اختبار انقطاع الإنترنت / إعادة التشغيل**: افصل الإنترنت 10 ثوانٍ على Windows ثم أعده؛ يعود `cloudflared` و`LISTEN crm_sync_events` تلقائيًا وتستعيد النافذة التزامن.

---

## 8. دليل الصيانة والنسخ الاحتياطي

### النسخ الاحتياطي اليومي لقاعدة `rentcrm`
شغّل الأمر التالي في PowerShell لأخذ نسخة احتياطية مضغوطة:
```powershell
New-Item -ItemType Directory -Path "E:\RentalGateBackup\daily" -Force | Out-Null
$stamp = Get-Date -Format "yyyyMMdd_HHmmss"
pg_dump -h 127.0.0.1 -p 5432 -U rentcrm_owner -F c -f "E:\RentalGateBackup\daily\rentcrm_$stamp.dump" rentcrm
```

### تدوير المفاتيح السرية (Key Rotation)
1. شغّل `.\scripts\windows\generate-secrets.ps1` لتوليد `DB_GATEWAY_TOKEN` و`DB_GATEWAY_HMAC_SECRET` جديدين (لا تغيّر `RG_ENCRYPTION_KEY` إلا إذا كنت ستعيد حفظ التوكن المشفر في الإعدادات).
2. حدّث Vercel Environment Variables أولًا ثم حدّث `E:\rentcrm\.env`.
3. أعد تشغيل مهمة البوابة على Windows ثم اعمل Redeploy على Vercel:
```powershell
Restart-ScheduledTask -TaskName "RentalGate-DbGateway"
```
### إيقاف أو إعادة تشغيل الخدمات يدويًا
```powershell
Get-ScheduledTask -TaskName "RentalGate-*" | Restart-ScheduledTask
```
