# ROLLBACK & RECOVERY — خطة التراجع والاستعادة

## 1. حماية البيانات أثناء أي تراجع
- **قاعدة Neon PostgreSQL:** لم تُجرَ أي تعديلات تدميرية على البيانات الحية أو الجداول. جميع التعديلات البرمجية متوافقة رجعياً (Backward Compatible) مع المخطط القائم.
- **النسخة الاحتياطية في Google Sheets:** تظل سليمة بفضل حماية الصفوف المجمدة ومنع `deleteRow()` ومنع `deleteAllReservations`.

---

## 2. خطوات التراجع السريع (Code Rollback)
في حال رصد أي سلوك غير متوقع بعد النشر:
1. التراجع على مستوى المستودع / Vercel Deployment إلى الإصدار السابق (Instant Rollback في Vercel Dashboard).
2. أو التراجع الانتقائي عن أي وحدة معدّلة:
   - **Outbox Coalescing:** إزالة استدعاء `DELETE FROM sheets_mirror_outbox` داخل `enqueueSheetsMirror` / `enqueueSheetsMirrorBatch` في `backend/syncService.ts`.
   - **DB Idempotency:** تعليق استعلام `idempotency_requests` في `backend/cache.ts` والعودة المؤقتة إلى الكاش بالذاكرة فقط.
   - **Google Apps Script:** إعادة تفعيل الإصدار السابق من قائمة **Manage Deployments** في مشروع Apps Script دون مساس بالبيانات.

---

## 3. خطة استعادة التشغيل بعد توقف المزامنة (Recovery Runbook)
1. **فحص الصحة:** `GET /api/health` والتأكد من `connected: true`.
2. **تحديث التوكن:** إدخال `RG_TOKEN` الصالح في الإعدادات (يعيد ضبط `sync_checkpoints` لـ `rental_gate_direct` من `auth_error`).
3. **تشغيل سحب استردادي:** الضغط على **المزامنة والمطابقة (`reconcileSync`)** لسحب أي حجوزات فاتت منذ `2026-12-07`.
4. **معاينة وتفريغ Outbox:** استدعاء `getOutboxCleanupPreview` ثم استئناف المرآة (`resumeSheetsMirror`).
5. **إعادة فحص التكامل:** تشغيل `runDataIntegrityCheck` و`runDatabaseHealthCenterScan`.
