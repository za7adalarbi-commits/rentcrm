# EMPLOYEE WORKFLOW AUDIT — تدقيق مسارات عمل الموظفين

## 1. الأدوار والصلاحيات (RBAC)
يدعم النظام 4 أدوار رئيسية قابلة للتخصيص عبر `roles` و`permissions` و`ui_overrides`:
- `developer` (المبرمج): صلاحيات كاملة تشمل مركز المطور وصيانة البيانات والمزامنة.
- `general_manager` (المدير العام): إدارة شاملة للموظفين والتقارير والتفويضات والإعدادات.
- `supervisor` (المشرف): متابعة الفريق، إعادة التوزيع، تعديل/حذف أي متابعة، وإقفال التوجيهات.
- `agent` (موظف خدمة العملاء): استلام الحجوزات، المتابعات الشخصية، تسجيل عدم الرد، وإدارة المشاكل المسندة.

---

## 2. المسارات اليومية المفحوصة

| المسار | الدوال الخادمية والواجهات | التحقق والحالة |
|---|---|---|
| **لوحة اليوم والرادار (Today & Radar)** | `getTodayAndRadar`, `assets/js/dashboard.js`, `radarHandover.test.ts` | `FIXED & VERIFIED` — يعرض الحجوزات النشطة والمنتهية والتمديدات وحجوزات اليوم بدقة المنطقة الزمنية. |
| **استلام وإسناد الحجوزات** | `claimReservation`, `unclaimReservation`, `assignEmployees`, `removeAssignment`, `bulkReassign*` | `FIXED & VERIFIED` — أقفال المعاملات والتنبيهات الفورية وتحديث `row_version` متناسقة. |
| **المتابعات وسحب وإفلات Kanban** | `addFollowUp`, `updateFollowUp`, `deleteFollowUp`, `moveFollowUpCard`, `followup_card_orders`, `dragEngine.js`, `followups.js` | `FIXED & VERIFIED` (باستثناء نشر `NeonSync.gs` على `/exec` لتحديث وحذف Sheets -> `FIXED - NOT VERIFIED` خارجياً). |
| **تسجيل عدم الرد والملاحظات المثبتة** | `recordNoAnswerFollowUp`, `saveReservationPinnedNote`, `togglePinnedCriticalReservation` | `FIXED & VERIFIED` |
| **التمديدات ومطابقتها** | جدول `extensions` ومطابقة RG | `FIXED & VERIFIED` برمجياً؛ توجد `67` حالة `extensions_count_mismatch` تاريخية مفتوحة بالقاعدة (`OPEN`) تعالج بعد استئناف سحب RG. |
| **المشاكل والشكاوى** | `createProblem`, `updateProblem`, `deleteProblem`, `problems.js` | `FIXED & VERIFIED` — تدعم التسجيل المرحلي وOCC والمرآة إلى `Problems`/`Issues`. |
| **ملفات العملاء والملاحظات والمرفقات** | `getCustomers`, `addCustomerNote`, `addCustomerNoteAttachment`, `customers.js` | `FIXED & VERIFIED` — تطبيع الهواتف والهوية وسجل التاريخ (`customer_note_history`). |
| **تسليم الوردية والتفويضات والتعميمات** | `getShiftHandoverDataset`, `employee_delegations`, `shift_announcements`, `handover.js` | `FIXED & VERIFIED` — نقل العهدة وحساب المتابعات المعلقة بدقة. |
| **قاعدة المعرفة والردود السريعة** | `kbService.ts`, `kbLogic.ts`, `knowledgeBase.js` | `FIXED & VERIFIED` — شاملة للشركات والفروع والسياسات والأسئلة الشائعة والتدقيق. |
