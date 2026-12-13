# BUTTONS & FEATURES INVENTORY — جرد الأزرار والوظائف

تغطي واجهة **RENTAL GATE CRM** جميع العمليات عبر الشاشات التالية (المعزولة بالصلاحيات من `core.js` و`employees.js`):

---

## 1. شاشة الدخول والشريط العلوي
- تسجيل الدخول (`login`) / خروج (`logout`) / إظهار وإخفاء كلمة المرور
- تبديل اللغة (`AR` / `EN`) والوضع الليلي/النهاري
- شريط الإشعارات (`getNotifications`, `markNotificationRead`, `deleteNotification`)
- مؤشر المزامنة الحي وحالة الاتصال (`syncStateManager.js`: إيقاف مؤقت، استئناف، إخفاء، استعادة)
- لوحة الأوامر السريعة (`Command Palette`) وتخصيص تخطيط المستخدم (`saveUserLayoutPrefs`)

---

## 2. لوحة المؤشرات والرادار (`dashboard.js`)
- مؤشرات اليوم والرادار (`getTodayAndRadar`, `getDashboard`): الحجوزات النشطة، المنتهية اليوم، التمديدات، الحجوزات دون متابعة
- بطاقات الوصول السريع والبحث الفوري برقم الحجز أو الجوال أو الهوية (`searchCustomerByNationalId`)

---

## 3. الحجوزات والتمديدات (`reservations.js` & `inactive.js`)
- جدول الحجوزات الكامل مع فلاتر الحالة والشركة والفرع والتاريخ والموظف
- استلام الحجز (`claimReservation`) / تحرير الاستلام (`unclaimReservation`)
- إسناد موظفين (`assignEmployees`) / إزالة إسناد (`removeAssignment`) / إعادة توزيع جماعي (`bulkReassignEmployeeReservations`, `bulkReassignSelectedReservations`)
- تحديث الحالة السريع (`quickUpdateReservationStatus`) والتعديل التفصيلي (`updateReservationDetails`) مع حماية OCC
- الملاحظة المثبتة (`saveReservationPinnedNote`) وتمييز الحجز الحرج (`togglePinnedCriticalReservation`)
- تسجيل عدم الرد (`recordNoAnswerFollowUp`)
- إلغاء/رفض/استعادة الحجز (`cancelReservation`, `rejectReservation`, `restoreReservation`) واستعراض غير النشطين (`getInactiveReservations`)
- استيراد Excel (`importReservationsFromExcel`) وتصدير Excel المصمم (`excelDesigner.js`) وPDF (`pdfControls.js`, `pdfPreview.js`, `exportMenu.js`)

---

## 4. المتابعات والمشاكل والعملاء (`followups.js`, `problems.js`, `customers.js`)
- عرض Kanban والسحب والإفلات (`moveFollowUpCard`, `dragEngine.js`)
- إضافة وتعديل وحذف المتابعة (`addFollowUp`, `updateFollowUp`, `deleteFollowUp`) واستعراض السجل (`getFollowUpHistory`)
- قائمة متابعاتي ومتابعات الفريق (`getMyFollowUps`, `getTeamFollowUps`)
- فتح وتحديث وحذف المشاكل (`createProblem`, `updateProblem`, `deleteProblem`, `getProblems`, `getProblemDetails`)
- ملفات العملاء، إضافة عميل، تعديل الملف، ملاحظات العملاء، حالاتها المخصصة، مرفقاتها، وسجل التغييرات (`getCustomers`, `addCustomerNote`, `addCustomerNoteAttachment`, إلخ)

---

## 5. الإدارة، الوردية، قاعدة المعرفة، ومركز المطور (`employees.js`, `handover.js`, `knowledgeBase.js`, `settings.js`, `devControlCenter.js`)
- إدارة الموظفين والأدوار والصلاحيات وتخصيص الواجهة (`createEmployee`, `updateEmployee`, `disableEmployee`, `deleteEmployee`, `saveRolePreset`, `savePermissionDefinition`, `saveEmployeeUiOverrides`, `saveRoleUiDefaults`)
- التفويضات والتعميمات وتسليم الوردية (`getDelegations`, `saveDelegation`, `saveAnnouncement`, `getShiftHandoverDataset`)
- قاعدة المعرفة كاملةً: شركات، فروع، سياسات، أسئلة شائعة، ردود سريعة، بحث، تدقيق، نسخ احتياطي (`getKnowledgeBaseDashboard`, `syncKbCompaniesFromApi`, إلخ)
- الإعدادات والمزامنة: حفظ `RG_TOKEN` و`GAS_WEBAPP_URL` و`SYNC_API_SECRET`، اختبار الاتصال وصحة القاعدة، سحب يدوي (`pullReservations`, `syncRentalGate`, `reconcileSync`)، إيقاف/استئناف السحب التلقائي ومرآة Sheets
- مركز المطور ومركز صحة البيانات: فحص التكامل (`runDataIntegrityCheck`, `resolveDataIntegrityIssue`, `rollbackDataIntegrityAction`)، مركز الصحة (`runDatabaseHealthCenterScan`, `retryHealthCenterFailedSync`)، اختبارات Outbox والمصادقة (`verifyGasMirrorAuth`, `probeGasSheetsMirror`, `testOutboxSingleUpsert`, `verifyGasFrozenRowsProtection`)، ومعاينة/إلغاء تنظيف Outbox (`getOutboxCleanupPreview`, `cancelOutboxPreview`)
