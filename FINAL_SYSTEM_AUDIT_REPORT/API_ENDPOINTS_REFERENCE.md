# API ENDPOINTS REFERENCE — مرجع نقاط API

## 1. مسارات HTTP الرئيسية

| المسار | الطريقة | الغرض | المصادقة / الحماية |
|---|---|---|---|
| `/api/health` | `GET` | فحص اتصال الخادم وPostgreSQL وإحصائيات `syncMeta` | عام (يعرض metadata غير حساسة فقط) |
| `/api/version` | `GET` | بيان الإصدار وبصمات SHA-256 للأصول | عام (مع رؤوس `no-store` + security headers) |
| `/api/events` | `GET` | بث الأحداث اللحظي SSE (`change_events` + `realtime_events`) | يتطلب `token` صالح؛ يعيد `401` بدونه؛ يطبق `isSseEventAllowedForSession` |
| `/api/sync` | `POST` | استلام تنبيهات Cron / Webhook وتشغيل السحب وOutbox | يتطلب `SYNC_API_SECRET` عبر مقارنة ثابتة الزمن |
| `/api/crm` | `POST` | البوابة الموحدة لعمليات CRM (~150+ إجراء) | معظمها يتطلب `requireAuth(token)` + فحص صلاحية الدور |

---

## 2. تصنيف إجراءات `POST /api/crm` (`backend/router.ts`)

- **ما قبل الدخول والإعداد (`api/crm.ts`):** `ping`, `login`, `pingGasUrl`, `gasProxy`, `getSetupCapabilities`, `applyUnifiedConnectionSetup` (مؤمنة جميعها بمصادقة و`adminPassword` عند تفعيل DB أو تغيير الإعدادات).
- **الجلسة والتمهيد:** `logout`, `getMe`, `getAppBootstrap`, `syncLocalCache`, `getDeltaSync`, `reportClientError`
- **الحجوزات واللوحة:** `getDashboard`, `getTodayAndRadar`, `getReservations`, `getReservationDetails`, `claimReservation`, `unclaimReservation`, `quickUpdateReservationStatus`, `updateReservationDetails`, `saveReservationPinnedNote`, `recordNoAnswerFollowUp`, `togglePinnedCriticalReservation`, `assignEmployees`, `removeAssignment`, `bulkReassignEmployeeReservations`, `bulkReassignSelectedReservations`, `rejectReservation`, `cancelReservation`, `restoreReservation`, `getInactiveReservations`, `previewDeleteReservations`, `deleteAllReservations`, `importReservationsFromExcel`, `getReservationLocks`, `acquireReservationLock`, `releaseReservationLock`
- **المتابعات:** `addFollowUp`, `updateFollowUp`, `deleteFollowUp`, `moveFollowUpCard`, `getFollowUpHistory`, `getMyFollowUps`, `getTeamFollowUps`
- **المشاكل:** `createProblem`, `updateProblem`, `deleteProblem`, `getProblems`, `getProblemDetails`
- **العملاء وملاحظاتهم:** `searchCustomerByNationalId`, `getCustomers`, `getCustomerDetails`, `createCustomer`, `updateCustomerProfile`, `getCustomerNotesConfig`, `saveCustomerNotesConfig`, `getCustomerNoteStatuses`, `saveCustomerNoteStatus`, `toggleCustomerNoteStatus`, `deleteCustomerNoteStatus`, `getCustomerNotes`, `addCustomerNote`, `updateCustomerNote`, `changeCustomerNoteStatus`, `assignCustomerNoteEmployee`, `deleteCustomerNote`, `addCustomerNoteAttachment`, `deleteCustomerNoteAttachment`, `getCustomerNoteHistory`
- **الموظفون والأدوار والواجهة:** `getEmployees`, `getEmployeeDetails`, `createEmployee`, `updateEmployee`, `disableEmployee`, `deleteEmployee`, `saveRolePreset`, `deleteRolePreset`, `resetRolePresets`, `savePermissionDefinition`, `deletePermissionDefinition`, `saveEmployeeUiOverrides`, `saveRoleUiDefaults`, `restoreUiDefaults`, `saveUserLayoutPrefs`
- **الإشعارات والنشاط والوردية:** `getActivityLogs`, `getNotifications`, `markNotificationRead`, `deleteNotification`, `getAnnouncements`, `saveAnnouncement`, `deleteAnnouncement`, `getDelegations`, `saveDelegation`, `revokeDelegation`, `getShiftHandoverDataset`
- **التقارير والإعدادات:** `getReports`, `exportReportData`, `getSettings`, `updateSettings`
- **قاعدة المعرفة (KB):** `getKnowledgeBaseDashboard`, `getKbCompanies`, `saveKbCompany`, `syncKbCompaniesFromApi`, `deleteKbCompany`, `getKbBranches`, `saveKbBranch`, `deleteKbBranch`, `getKbPolicies`, `saveKbPolicy`, `deleteKbPolicy`, `recordKbPolicyView`, `getKbFaqs`, `saveKbFaq`, `deleteKbFaq`, `recordKbFaqUsage`, `getKbQuickReplies`, `saveKbQuickReply`, `deleteKbQuickReply`, `recordKbQuickReplyUsage`, `searchKnowledgeBase`, `getKbAuditHistory`, `exportKbBackup`
- **المزامنة، مركز المطور، Integrity & Health Center:** `pullReservations`, `syncRentalGate`, `retryFailedSyncRecords`, `testConnection`, `testDatabaseHealth`, `saveApiToken`, `saveGlobalConnectionSettings`, `getSyncStatus`, `pauseAutoSync`, `resumeAutoSync`, `stopCurrentSync`, `pauseCurrentSync`, `resumeCurrentSync`, `reconcileSync`, `getDeveloperSyncDiagnostics`, `getDeveloperControlCenter`, `getUpdateSyncTelemetry`, `getApiRequestMonitor`, `getErrorCenter`, `resolveSystemError`, `reopenSystemError`, `runSystemDiagnosticsSuite`, `getTriggerStatus`, `getDataIntegritySettings`, `saveDataIntegritySettings`, `controlDataIntegrityMonitor`, `getDataIntegrityReport`, `runDataIntegrityCheck`, `getDataIntegrityStatus`, `recheckDataIntegrityRecord`, `resolveDataIntegrityIssue`, `rollbackDataIntegrityAction`, `getDatabaseHealthCenterReport`, `runDatabaseHealthCenterScan`, `saveHealthCenterSettings`, `retryHealthCenterFailedSync`, `verifyGasMirrorAuth`, `probeGasSheetsMirror`, `testOutboxSingleUpsert`, `testOutboxThreeWaySuite`, `verifyGasFrozenRowsProtection`, `backfillOutboxIdempotencyKeys`, `getOutboxCleanupPreview`, `cancelOutboxPreview`, `getSheetsSyncControlStatus`, `pauseSheetsMirror`, `resumeSheetsMirror`
