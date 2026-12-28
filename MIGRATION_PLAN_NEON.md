# خطة الترحيل الآمنة من Supabase إلى Neon PostgreSQL

> **قاعدة أمان أساسية**: لا تقم بحذف مشروع Supabase القديم أو مسح أي بيانات منه قبل إتمام الترحيل ونجاح التحقق الكامل (100%).

## المتغيرات المطلوبة فقط (مبسّطة)
```env
DATABASE_URL=postgresql://<user>:<password>@<neon-host>/<db>?sslmode=require
AI_KEY=<your-nvidia-api-key>
AI_MODEL=<verified-model-id-from-/v1/models>
```

## خطوات الترحيل القابلة للاستكمال (12 خطوة)

1. **إنشاء قاعدة بيانات Neon**: أنشئ مشروع Neon PostgreSQL وانسخ رابط الاتصال `postgresql://...` مع `sslmode=require`.
2. **تهيئة الجداول على Neon**: عند أول تشغيل للتطبيق مع `DATABASE_URL` يقوم النظام تلقائياً بتطبيق المخطط الكامل، أو يمكنك تطبيق ملف الهجرة مباشرةً:
   ```bash
   psql "$TARGET_DATABASE_URL" -f database/migrations/202612280001_neon_full_architecture_and_repair.sql
   ```
3. **تشغيل النسخ التدريجي القابل للاستكمال (القراءة فقط من Supabase)**:
   ```bash
   SOURCE_DATABASE_URL="postgresql://<supabase-url>" \
   TARGET_DATABASE_URL="postgresql://<neon-url>" \
   npx tsx scripts/migrate-supabase-to-neon.ts
   ```
4. **استكمال الترحيل عند الانقطاع**: يحفظ السكربت تقدمه داخل `.migration-neon-checkpoint.json`. أعد تشغيل نفس الأمر وسيتابع من حيث توقف دون تكرار أو حذف.
5. **المطابقة والتحقق من سلامة البيانات (Checksums)**:
   ```bash
   SOURCE_DATABASE_URL="postgresql://<supabase-url>" \
   TARGET_DATABASE_URL="postgresql://<neon-url>" \
   npx tsx scripts/migrate-supabase-to-neon.ts --verify-only
   ```
6. **مقارنة الحقول الحرجة**: تحقق من تطابق `reservations` (`reservation_number`, `external_id`, `source_reservation_id`), `customers`, `follow_ups`, `workspace_drafts`, `activity_log`, `notifications`, `sync_log`.
7. **تحديث متغيرات البيئة على Vercel**: اضبط `DATABASE_URL` على رابط Neon (مع حذف أو إيقاف `SUPABASE_DATABASE_URL`).
8. **التحقق من NVIDIA AI**: اضبط `AI_KEY` واضغط **«عرض النماذج المتاحة»** داخل المساعد الذكي لاختيار نموذج متاح فعلياً لحسابك وضبط `AI_MODEL`.
9. **اختبار `/api/health`**: تأكد من ظهور `"provider": "neon"` و`"connected": true`.
10. **اختبار شاشة المراقبة**: تأكد من تطابق أرقام الحالات مع قسم الحجوزات عند الضغط على أي بطاقة.
11. **إجراء مزامنة تجريبية**: شغّل مزامنة يدوية من Rental Gate وتأكد من عدم حدوث أخطاء `external_id` أو `timeout`.
12. **الاحتفاظ بنسخة Supabase لفترة أمان**: أبقِ Supabase كنسخة قراءة فقط لمدة 14 يوماً قبل الأرشفة.
