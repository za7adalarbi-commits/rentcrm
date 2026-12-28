import { crmCore, handleLogin, handleLogout, hashToken, invalidateAuthSessionCache, requireAuth, type AuthSession } from './auth.js';
import { checkMutationSpamLimit, getMutationSyncSpec, invalidateAndBumpVersion, runWithIdempotency } from './cache.js';
import { ensureSchemaInitialized, type DbExecutor } from './db.js';
import { logBackendError } from './logger.js';
import { broadcastCrmEvent, publishPgNotify } from './realtime.js';
import * as dataIntegrity from './dataIntegrity.js';
import * as integrityService from './integrityService.js';
import * as healthCenter from './healthCenter.js';
import * as kbService from './kbService.js';
import * as outboxPreview from './outboxPreviewService.js';
import * as devControlCenter from './devControlCenter.js';
import * as aiAssistant from './aiAssistant.js';
import * as workspaceOps from './workspaceOps.js';
import * as draftsService from './draftsService.js';
import * as kbV2Service from './kbV2Service.js';
import { getPermissionsPolicySummary, isDeveloperRole } from './permissionsPolicy.js';
import * as supabaseClient from './supabaseClient.js';
import * as supabaseSyncEngine from './supabaseSyncEngine.js';
import * as queries from './queries.js';

export interface CrmApiResponse<T = any> {
  success: boolean;
  message: string;
  data: T | null;
  error: string | null;
}

export interface CrmDispatchRequest {
  action: string;
  token?: string;
  payload?: Record<string, any>;
}

export async function dispatchCrmRequest(
  executor: DbExecutor,
  req: CrmDispatchRequest
): Promise<CrmApiResponse> {
  const action = String(req.action || '').trim();
  const token = String(req.token || '').trim();
  const payload = (req.payload && typeof req.payload === 'object') ? req.payload : {};

  try {
    if (!action || action === 'ping') {
      return {
        success: true,
        message: 'RENTAL GATE CRM PostgreSQL API متصل ويعمل بنجاح.',
        data: {
          service: 'RENTAL GATE CRM (Neon PostgreSQL)',
          timestamp: new Date().toISOString()
        },
        error: null
      };
    }

    await ensureSchemaInitialized(executor);
    await queries.ensureSeededDatabase(executor);

    if (action === 'login') {
      const loginData = await handleLogin(executor, payload);
      if (payload.includeBootstrap) {
        const tempSession: AuthSession = {
          tokenHash: hashToken(loginData.token),
          employeeId: loginData.user.id,
          username: loginData.user.username,
          role: loginData.user.role,
          expiresAt: loginData.expiresAt,
          user: loginData.user
        };
        const bootstrap = await queries.getAppBootstrap(executor, tempSession, {
          range: payload.range || '30d'
        });
        return {
          success: true,
          message: 'تم تسجيل الدخول بنجاح.',
          data: { ...loginData, bootstrap },
          error: null
        };
      }
      return { success: true, message: 'تم تسجيل الدخول بنجاح.', data: loginData, error: null };
    }

    const session = await requireAuth(executor, token);
    const spamCheck = checkMutationSpamLimit(executor, session.user.id, action, payload);
    if (!spamCheck.allowed) {
      const code = spamCheck.reason || 'RATE_LIMITED';
      throw new Error(`${code}: ${spamCheck.message || 'تم رفض الطلب مؤقتًا بواسطة مانع التكرار.'}`);
    }
    const syncSpec = getMutationSyncSpec(action);
    const executeAction = async () => {
    let result: any = null;

    switch (action) {
      case 'logout':
        result = await handleLogout(executor, session);
        break;
      case 'getMe': {
        const meSettings = await queries.getSettingsMap(executor).catch(() => ({} as Record<string, any>));
        const meRoleDefaults = typeof crmCore.normalizeRoleUiDefaults === 'function'
          ? crmCore.normalizeRoleUiDefaults(meSettings.role_ui_defaults)
          : {};
        const meUiSimp = typeof crmCore.normalizeUiSimplificationSettings === 'function'
          ? crmCore.normalizeUiSimplificationSettings(meSettings.ui_simplification)
          : {};
        const activeEmpCountRes = await executor.query<any>(
          `SELECT COUNT(*)::int AS cnt FROM employees WHERE deleted_at IS NULL AND COALESCE(status, 'active') = 'active'`
        ).catch(() => ({ rows: [{ cnt: 1 }] }));
        result = {
          user: session.user,
          layoutPrefs: await queries.getUserLayoutPrefs(executor, session),
          roleUiDefaults: meRoleDefaults,
          uiSimplification: meUiSimp,
          permissionsPolicy: getPermissionsPolicySummary(Number(activeEmpCountRes.rows?.[0]?.cnt || 1))
        };
        break;
      }
      case 'getAppBootstrap':
        result = await queries.getAppBootstrap(executor, session, payload);
        break;
      case 'getDashboard':
        result = await queries.getDashboard(executor, session, payload);
        break;
      case 'getTodayAndRadar':
        result = await queries.getTodayAndRadar(executor, session, payload);
        break;
      case 'getReservations':
        result = await queries.getReservations(executor, session, payload);
        break;
      case 'getCreatedReservations':
        result = await queries.getCreatedReservations(executor, session, payload);
        break;
      case 'getCreatedPickupFollowUps':
        result = await queries.getCreatedPickupFollowUps(executor, session, payload);
        break;
      case 'claimCreatedReservation':
        result = await queries.claimCreatedReservation(executor, session, payload);
        break;
      case 'unclaimCreatedReservation':
        result = await queries.unclaimCreatedReservation(executor, session, payload);
        break;
      case 'updateCreatedReservationFollowUp':
        result = await queries.updateCreatedReservationFollowUp(executor, session, payload);
        break;
      case 'syncCreatedReservations':
        result = await queries.syncCreatedReservations(executor, session, payload);
        break;
      case 'syncLocalCache':
        result = await queries.syncLocalCache(executor, session, payload);
        break;
      case 'getReservationDetails':
        result = await queries.getReservationDetails(executor, session, payload);
        break;
      case 'claimReservation':
        result = await queries.claimReservation(executor, session, payload);
        break;
      case 'unclaimReservation':
        result = await queries.unclaimReservation(executor, session, payload);
        break;
      case 'quickUpdateReservationStatus':
        result = await queries.quickUpdateReservationStatus(executor, session, payload);
        break;
      case 'moveFollowUpCard':
        result = await queries.moveFollowUpCard(executor, session, payload);
        break;
      case 'updateReservationDetails':
        result = await queries.updateReservationDetails(executor, session, payload);
        break;
      case 'saveReservationPinnedNote':
        result = await queries.saveReservationPinnedNote(executor, session, payload);
        break;
      case 'recordNoAnswerFollowUp':
        result = await queries.recordNoAnswerFollowUp(executor, session, payload);
        break;
      case 'togglePinnedCriticalReservation':
        result = await queries.togglePinnedCriticalReservation(executor, session, payload);
        break;
      case 'addFollowUp':
        result = await queries.addFollowUp(executor, session, payload);
        break;
      case 'updateFollowUp':
        result = await queries.updateFollowUp(executor, session, payload);
        break;
      case 'deleteFollowUp':
        result = await queries.deleteFollowUp(executor, session, payload);
        break;
      case 'getFollowUpHistory':
        result = await queries.getFollowUpHistory(executor, session, payload);
        break;
      case 'assignEmployees':
        result = await queries.assignEmployees(executor, session, payload);
        break;
      case 'removeAssignment':
        result = await queries.removeAssignment(executor, session, payload);
        break;
      case 'getMyFollowUps':
        result = await queries.getMyFollowUps(executor, session, payload);
        break;
      case 'getTeamFollowUps':
        result = await queries.getTeamFollowUps(executor, session, payload);
        break;
      case 'createProblem':
        result = await queries.createProblem(executor, session, payload);
        break;
      case 'updateProblem':
        result = await queries.updateProblem(executor, session, payload);
        break;
      case 'deleteProblem':
        result = await queries.deleteProblem(executor, session, payload);
        break;
      case 'getProblems':
        result = await queries.getProblems(executor, session, payload);
        break;
      case 'getProblemDetails':
        result = await queries.getProblemDetails(executor, session, payload);
        break;
      case 'getEmployees':
        result = await queries.getEmployees(executor, session);
        break;
      case 'getEmployeeDetails':
        result = await queries.getEmployeeDetails(executor, session, payload);
        break;
      case 'createEmployee':
        result = await queries.createEmployee(executor, session, payload);
        break;
      case 'updateEmployee':
        result = await queries.updateEmployee(executor, session, payload);
        break;
      case 'disableEmployee':
        result = await queries.disableEmployee(executor, session, payload);
        break;
      case 'deleteEmployee':
        result = await queries.deleteEmployee(executor, session, payload);
        break;
      case 'saveRolePreset':
        result = await queries.saveRolePreset(executor, session, payload);
        break;
      case 'deleteRolePreset':
        result = await queries.deleteRolePreset(executor, session, payload);
        break;
      case 'resetRolePresets':
        result = await queries.resetRolePresets(executor, session);
        break;
      case 'savePermissionDefinition':
        result = await queries.savePermissionDefinition(executor, session, payload);
        break;
      case 'deletePermissionDefinition':
        result = await queries.deletePermissionDefinition(executor, session, payload);
        break;
      case 'getActivityLogs':
        result = await queries.getActivityLogs(executor, session, payload);
        break;
      case 'getNotifications':
        result = await queries.getNotifications(executor, session, payload);
        break;
      case 'markNotificationRead':
        result = await queries.markNotificationRead(executor, session, payload);
        break;
      case 'deleteNotification':
        result = await queries.deleteNotification(executor, session, payload);
        break;
      case 'pullReservations':
        result = await queries.pullOrSyncReservations(executor, session, 'pullReservations', payload);
        break;
      case 'syncRentalGate':
        result = await queries.pullOrSyncReservations(executor, session, 'syncRentalGate', payload);
        break;
      case 'retryFailedSyncRecords':
        result = await queries.retryFailedSyncRecordsAction(executor, session, payload);
        break;
      case 'testConnection':
        result = await queries.testRentalGateConnection(executor, session);
        break;
      case 'testDatabaseHealth':
        result = await queries.testDatabaseHealth(executor, session);
        break;
      case 'saveApiToken':
        result = await queries.saveApiToken(executor, session, payload);
        break;
      case 'saveGlobalConnectionSettings':
        result = await queries.saveGlobalConnectionSettings(executor, session, payload);
        break;
      case 'getSetupCapabilities':
        result = await queries.getSetupCapabilitiesAction(executor, session);
        break;
      case 'applyUnifiedConnectionSetup':
        result = await queries.applyUnifiedConnectionSetupAction(executor, session, payload);
        break;
      case 'getSyncStatus':
        result = await queries.getSyncStatus(executor, session);
        break;
      case 'pauseAutoSync':
        result = await queries.pauseAutoSync(executor, session, payload);
        break;
      case 'resumeAutoSync':
        result = await queries.resumeAutoSync(executor, session, payload);
        break;
      case 'stopCurrentSync':
        result = await queries.stopCurrentSync(executor, session);
        break;
      case 'pauseCurrentSync':
        result = await queries.pauseCurrentSync(executor, session);
        break;
      case 'resumeCurrentSync':
        result = await queries.resumeCurrentSyncAction(executor, session, payload);
        break;
      case 'reconcileSync':
        result = await queries.reconcileSyncAction(executor, session, payload);
        break;
      case 'getDeveloperSyncDiagnostics':
        result = await queries.getDeveloperSyncDiagnostics(executor, session, payload);
        break;
      case 'getDeveloperControlCenter':
        result = await devControlCenter.getDeveloperControlCenter(executor, session, payload);
        break;
      case 'getUpdateSyncTelemetry':
        result = await devControlCenter.getUpdateSyncTelemetry(executor, session);
        break;
      case 'getApiRequestMonitor':
        result = await devControlCenter.getApiRequestMonitor(executor, session, payload);
        break;
      case 'getErrorCenter':
        result = await devControlCenter.getErrorCenter(executor, session, payload);
        break;
      case 'resolveSystemError':
        result = await devControlCenter.resolveSystemError(executor, session, payload);
        break;
      case 'reopenSystemError':
        result = await devControlCenter.reopenSystemError(executor, session, payload);
        break;
      case 'runSystemDiagnosticsSuite':
        result = await devControlCenter.runSystemDiagnosticsSuite(executor, session, payload);
        break;
      case 'getTriggerStatus':
        result = await queries.getTriggerStatus(executor, session);
        break;
      case 'getReports':
        result = await queries.getReports(executor, session, payload);
        break;
      case 'exportReportData':
        result = await queries.exportReportData(executor, session, payload);
        break;
      case 'getSettings':
        result = await queries.getSettings(executor, session);
        break;
      case 'updateSettings':
        result = await queries.updateSettings(executor, session, payload);
        break;
      case 'saveUserLayoutPrefs':
        result = await queries.saveUserLayoutPrefs(executor, session, payload);
        break;
      case 'previewDeleteReservations':
        result = await queries.previewDeleteReservations(executor, session, payload);
        break;
      case 'deleteAllReservations':
        result = await queries.deleteAllReservations(executor, session, payload);
        break;
      case 'importReservationsFromExcel':
        result = await queries.importReservationsFromExcel(executor, session, payload);
        break;
      case 'getAnnouncements':
        result = await queries.getAnnouncements(executor, session);
        break;
      case 'saveAnnouncement':
        result = await queries.saveAnnouncement(executor, session, payload);
        break;
      case 'deleteAnnouncement':
        result = await queries.deleteAnnouncement(executor, session, payload);
        break;
      case 'getDelegations':
        result = await queries.getDelegations(executor, session);
        break;
      case 'saveDelegation':
        result = await queries.saveDelegation(executor, session, payload);
        break;
      case 'revokeDelegation':
        result = await queries.revokeDelegation(executor, session, payload);
        break;
      case 'getReservationLocks':
        result = await queries.getReservationLocks(executor, session);
        break;
      case 'acquireReservationLock':
        result = await queries.acquireReservationLock(executor, session, payload);
        break;
      case 'releaseReservationLock':
        result = await queries.releaseReservationLock(executor, session, payload);
        break;
      case 'getDeltaSync':
        result = await queries.getDeltaSync(executor, session, payload);
        break;
      case 'bulkReassignEmployeeReservations':
        result = await queries.bulkReassignEmployeeReservations(executor, session, payload);
        break;
      case 'bulkReassignSelectedReservations':
        result = await queries.bulkReassignSelectedReservations(executor, session, payload);
        break;
      case 'rejectReservation':
        result = await queries.rejectReservation(executor, session, payload);
        break;
      case 'cancelReservation':
        result = await queries.cancelReservation(executor, session, payload);
        break;
      case 'restoreReservation':
        result = await queries.restoreReservation(executor, session, payload);
        break;
      case 'getInactiveReservations':
        result = await queries.getInactiveReservations(executor, session, payload);
        break;
      case 'searchCustomerByNationalId':
        result = await queries.searchCustomerByNationalId(executor, session, payload);
        break;
      case 'saveEmployeeUiOverrides':
        result = await queries.saveEmployeeUiOverrides(executor, session, payload);
        break;
      case 'saveRoleUiDefaults':
        result = await queries.saveRoleUiDefaults(executor, session, payload);
        break;
      case 'restoreUiDefaults':
        result = await queries.restoreUiDefaults(executor, session, payload);
        break;
      case 'getDataIntegritySettings':
        result = await integrityService.getDataIntegritySettings(executor, session);
        break;
      case 'saveDataIntegritySettings':
        result = await integrityService.saveDataIntegritySettings(executor, session, payload);
        break;
      case 'controlDataIntegrityMonitor':
        result = await integrityService.controlDataIntegrityMonitor(executor, session, payload);
        break;
      case 'getDataIntegrityReport':
        result = await integrityService.getDataIntegrityReport(executor, session, payload);
        break;
      case 'runDataIntegrityCheck':
        result = await integrityService.runDataIntegrityCheck(executor, session, payload);
        break;
      case 'getDataIntegrityStatus':
        result = await dataIntegrity.getDataIntegrityStatus(executor, session, payload);
        break;
      case 'recheckDataIntegrityRecord':
        result = await integrityService.recheckDataIntegrityRecord(executor, session, payload);
        break;
      case 'resolveDataIntegrityIssue':
        result = (payload && (payload.previewOnly !== undefined || payload.resolutionAction !== undefined || payload.approved !== undefined))
          ? await integrityService.resolveDataIntegrityIssue(executor, session, payload)
          : await dataIntegrity.resolveDataIntegrityIssue(executor, session, payload);
        break;
      case 'rollbackDataIntegrityAction':
        result = await integrityService.rollbackDataIntegrityAction(executor, session, payload);
        break;
      case 'getDatabaseHealthCenterReport':
        result = await healthCenter.getDatabaseHealthCenterReport(executor, session, payload);
        break;
      case 'runDatabaseHealthCenterScan':
        result = await healthCenter.runDatabaseHealthCenterScan(executor, session, payload);
        break;
      case 'saveHealthCenterSettings':
        result = await healthCenter.saveHealthCenterSettings(executor, session, payload);
        break;
      case 'retryHealthCenterFailedSync':
        result = await healthCenter.retryHealthCenterFailedSync(executor, session, payload);
        break;
      case 'verifyGasMirrorAuth':
        result = await healthCenter.verifyGasMirrorAuthAction(executor, session);
        break;
      case 'probeGasSheetsMirror':
        result = await healthCenter.probeGasSheetsMirrorAction(executor, session, payload);
        break;
      case 'testOutboxSingleUpsert':
        result = await healthCenter.testOutboxSingleUpsertAction(executor, session, payload);
        break;
      case 'testOutboxThreeWaySuite':
        result = await healthCenter.testOutboxThreeWaySuiteAction(executor, session, payload);
        break;
      case 'verifyGasFrozenRowsProtection':
        result = await healthCenter.verifyGasFrozenRowsProtectionAction(executor, session);
        break;
      case 'backfillOutboxIdempotencyKeys':
        result = await healthCenter.backfillOutboxIdempotencyKeysAction(executor, session);
        break;
      case 'getOutboxCleanupPreview':
        result = await outboxPreview.getOutboxCleanupPreview(executor, session, payload);
        break;
      case 'cancelOutboxPreview':
        result = await outboxPreview.cancelOutboxPreview(executor, session, payload);
        break;
      case 'getSheetsSyncControlStatus':
        result = await outboxPreview.getSheetsSyncControlStatus(executor, session);
        break;
      case 'pauseSheetsMirror':
        result = await outboxPreview.setSheetsMirrorPausedState(executor, session, true, payload?.reason);
        break;
      case 'resumeSheetsMirror':
        result = await outboxPreview.setSheetsMirrorPausedState(executor, session, false, '');
        break;
      case 'getShiftHandoverDataset':
        result = await queries.getShiftHandoverDataset(executor, session, payload);
        break;
      case 'getCustomers':
        result = await queries.getCustomers(executor, session, payload);
        break;
      case 'getCustomerDetails':
        result = await queries.getCustomerDetails(executor, session, payload);
        break;
      case 'createCustomer':
        result = await queries.createCustomer(executor, session, payload);
        break;
      case 'updateCustomerProfile':
        result = await queries.updateCustomerProfile(executor, session, payload);
        break;
      case 'getCustomerNotesConfig':
        result = await queries.getCustomerNotesConfig(executor, session);
        break;
      case 'saveCustomerNotesConfig':
        result = await queries.saveCustomerNotesConfig(executor, session, payload);
        break;
      case 'getCustomerNoteStatuses':
        result = await queries.getCustomerNoteStatuses(executor, session);
        break;
      case 'saveCustomerNoteStatus':
        result = await queries.saveCustomerNoteStatus(executor, session, payload);
        break;
      case 'toggleCustomerNoteStatus':
        result = await queries.toggleCustomerNoteStatus(executor, session, payload);
        break;
      case 'deleteCustomerNoteStatus':
        result = await queries.deleteCustomerNoteStatus(executor, session, payload);
        break;
      case 'getCustomerNotes':
        result = await queries.getCustomerNotes(executor, session, payload);
        break;
      case 'addCustomerNote':
        result = await queries.addCustomerNote(executor, session, payload);
        break;
      case 'updateCustomerNote':
        result = await queries.updateCustomerNote(executor, session, payload);
        break;
      case 'changeCustomerNoteStatus':
        result = await queries.changeCustomerNoteStatus(executor, session, payload);
        break;
      case 'assignCustomerNoteEmployee':
        result = await queries.assignCustomerNoteEmployee(executor, session, payload);
        break;
      case 'deleteCustomerNote':
        result = await queries.deleteCustomerNote(executor, session, payload);
        break;
      case 'addCustomerNoteAttachment':
        result = await queries.addCustomerNoteAttachment(executor, session, payload);
        break;
      case 'deleteCustomerNoteAttachment':
        result = await queries.deleteCustomerNoteAttachment(executor, session, payload);
        break;
      case 'getCustomerNoteHistory':
        result = await queries.getCustomerNoteHistory(executor, session, payload);
        break;
      case 'getKnowledgeBaseDashboard':
        result = await kbService.getKnowledgeBaseDashboard(executor, session);
        break;
      case 'getKbCompanies':
        result = await kbService.getKbCompanies(executor, session, payload);
        break;
      case 'saveKbCompany':
        result = await kbService.saveKbCompany(executor, session, payload);
        break;
      case 'syncKbCompaniesFromApi':
        result = await kbService.syncKbCompaniesFromApi(executor, session, payload);
        break;
      case 'deleteKbCompany':
        result = await kbService.deleteKbCompany(executor, session, payload);
        break;
      case 'getKbBranches':
        result = await kbService.getKbBranches(executor, session, payload);
        break;
      case 'saveKbBranch':
        result = await kbService.saveKbBranch(executor, session, payload);
        break;
      case 'deleteKbBranch':
        result = await kbService.deleteKbBranch(executor, session, payload);
        break;
      case 'getKbPolicies':
        result = await kbService.getKbPolicies(executor, session, payload);
        break;
      case 'saveKbPolicy':
        result = await kbService.saveKbPolicy(executor, session, payload);
        break;
      case 'deleteKbPolicy':
        result = await kbService.deleteKbPolicy(executor, session, payload);
        break;
      case 'recordKbPolicyView':
        result = await kbService.recordKbPolicyView(executor, session, payload);
        break;
      case 'getKbFaqs':
        result = await kbService.getKbFaqs(executor, session, payload);
        break;
      case 'saveKbFaq':
        result = await kbService.saveKbFaq(executor, session, payload);
        break;
      case 'deleteKbFaq':
        result = await kbService.deleteKbFaq(executor, session, payload);
        break;
      case 'recordKbFaqUsage':
        result = await kbService.recordKbFaqUsage(executor, session, payload);
        break;
      case 'getKbQuickReplies':
        result = await kbService.getKbQuickReplies(executor, session, payload);
        break;
      case 'saveKbQuickReply':
        result = await kbService.saveKbQuickReply(executor, session, payload);
        break;
      case 'deleteKbQuickReply':
        result = await kbService.deleteKbQuickReply(executor, session, payload);
        break;
      case 'recordKbQuickReplyUsage':
        result = await kbService.recordKbQuickReplyUsage(executor, session, payload);
        break;
      case 'searchKnowledgeBase':
        result = await kbService.searchKnowledgeBase(executor, session, payload);
        break;
      case 'getKbAuditHistory':
        result = await kbService.getKbAuditHistory(executor, session, payload);
        break;
      case 'exportKbBackup':
        result = await kbService.exportKbBackup(executor, session);
        break;
      case 'reportClientError':
        result = await queries.reportClientError(executor, session, payload);
        break;
      case 'getAiStatus': {
        const savedModel = await aiAssistant.getActiveAiModelOverride(executor);
        result = aiAssistant.getAiStatus(process.env, savedModel);
        break;
      }
      case 'testAiConnection':
        result = await aiAssistant.testAiConnection({ executor, autoSelectOn404: true });
        break;
      case 'listAiModels': {
        const savedModel = await aiAssistant.getActiveAiModelOverride(executor);
        result = await aiAssistant.listNvidiaModels({ probe: payload?.probe !== false, modelOverride: savedModel });
        break;
      }
      case 'setAiModel':
        result = await aiAssistant.setVerifiedAiModel(executor, String(payload?.model || payload?.modelId || ''));
        break;
      case 'aiChat':
        result = await aiAssistant.runAiChat(executor, session, payload);
        break;
      case 'getAiConversations':
        result = await aiAssistant.getAiConversations(executor, session, payload);
        break;
      case 'getAiConversationMessages':
        result = await aiAssistant.getAiConversationMessages(executor, session, payload);
        break;
      case 'deleteAiConversation':
        result = await aiAssistant.deleteAiConversation(executor, session, payload);
        break;
      case 'confirmAiAction':
        result = await aiAssistant.confirmAiAction(executor, session, payload);
        break;
      case 'getLiveMonitoringData':
        result = await workspaceOps.getLiveMonitoringData(executor, session);
        break;
      case 'getSavedFilters':
        result = await workspaceOps.getSavedFilters(executor, session, payload);
        break;
      case 'saveFilterPreset':
        result = await workspaceOps.saveFilterPreset(executor, session, payload);
        break;
      case 'deleteFilterPreset':
        result = await workspaceOps.deleteFilterPreset(executor, session, payload);
        break;
      case 'getUserWorkspacePrefs':
        result = await workspaceOps.getUserWorkspacePrefs(executor, session);
        break;
      case 'saveUserWorkspacePrefs':
        result = await workspaceOps.saveUserWorkspacePrefs(executor, session, payload);
        break;
      case 'markAllNotificationsRead':
        result = await workspaceOps.markAllNotificationsRead(executor, session);
        break;
      case 'getMyDayData':
        result = await workspaceOps.getMyDayData(executor, session);
        break;
      case 'saveMyDayTask':
        result = await workspaceOps.saveMyDayTask(executor, session, payload);
        break;
      case 'toggleMyDayTask':
        result = await workspaceOps.toggleMyDayTask(executor, session, payload);
        break;
      case 'reorderMyDayTasks':
        result = await workspaceOps.reorderMyDayTasks(executor, session, payload);
        break;
      case 'deleteMyDayTask':
        result = await workspaceOps.deleteMyDayTask(executor, session, payload);
        break;
      case 'getActionCenterData':
        result = await workspaceOps.getActionCenterData(executor, session);
        break;
      case 'getPersonalAnalyticsData':
        result = await workspaceOps.getPersonalAnalyticsData(executor, session, payload);
        break;
      case 'getSystemHealthSummary':
        result = await workspaceOps.getSystemHealthSummary(executor, session);
        break;
      case 'getPermissionsPolicy': {
        const cntRes = await executor.query<any>(
          `SELECT COUNT(*)::int AS cnt FROM employees WHERE deleted_at IS NULL AND COALESCE(status, 'active') = 'active'`
        ).catch(() => ({ rows: [{ cnt: 1 }] }));
        result = getPermissionsPolicySummary(Number(cntRes.rows?.[0]?.cnt || 1));
        break;
      }
      case 'getDrafts':
        result = await draftsService.getDrafts(executor, session, payload);
        break;
      case 'getDraftById':
        result = await draftsService.getDraftById(executor, session, payload);
        break;
      case 'saveDraft':
        result = await draftsService.saveDraft(executor, session, payload);
        break;
      case 'duplicateDraft':
        result = await draftsService.duplicateDraft(executor, session, payload);
        break;
      case 'archiveDraft':
        result = await draftsService.setDraftStatus(executor, session, payload, 'archived');
        break;
      case 'restoreDraft':
        result = await draftsService.setDraftStatus(executor, session, payload, 'draft');
        break;
      case 'deleteDraft':
        result = await draftsService.deleteDraft(executor, session, payload);
        break;
      case 'convertDraft':
        result = await draftsService.convertDraft(executor, session, payload);
        break;
      case 'getKbHubOverview':
        result = await kbV2Service.getKbHubOverview(executor, session);
        break;
      case 'saveKbCategory':
        result = await kbV2Service.saveKbCategory(executor, session, payload);
        break;
      case 'deleteKbCategory':
        result = await kbV2Service.deleteKbCategory(executor, session, payload);
        break;
      case 'getKbArticles':
        result = await kbV2Service.getKbArticles(executor, session, payload);
        break;
      case 'getKbArticleDetails':
        result = await kbV2Service.getKbArticleDetails(executor, session, payload);
        break;
      case 'saveKbArticle':
        result = await kbV2Service.saveKbArticle(executor, session, payload);
        break;
      case 'toggleKbArticlePin':
        result = await kbV2Service.toggleKbArticleFlag(executor, session, payload, 'is_pinned');
        break;
      case 'toggleKbArticleFavorite':
        result = await kbV2Service.toggleKbArticleFlag(executor, session, payload, 'is_favorite');
        break;
      case 'archiveKbArticle':
        result = await kbV2Service.toggleKbArticleFlag(executor, session, payload, 'is_archived');
        break;
      case 'deleteKbArticle':
        result = await kbV2Service.deleteKbArticle(executor, session, payload);
        break;
      case 'getKbDuplicates':
        result = await kbV2Service.getKbDuplicates(executor, session);
        break;
      case 'unifiedKbSearch':
        result = await kbV2Service.unifiedKbSearch(executor, session, payload);
        break;
      case 'getDraftRevisions':
        result = await draftsService.getDraftRevisions(executor, session, payload);
        break;
      case 'restoreDraftRevision':
        result = await draftsService.restoreDraftRevision(executor, session, payload);
        break;
      case 'searchReservationsForDraft':
        result = await draftsService.searchReservationsForDraft(executor, session, payload);
        break;
      case 'getDraftReservations':
        result = await draftsService.getDraftReservations(executor, session, payload);
        break;
      case 'linkDraftReservation':
        result = await draftsService.linkDraftReservation(executor, session, payload);
        break;
      case 'unlinkDraftReservation':
        result = await draftsService.unlinkDraftReservation(executor, session, payload);
        break;
      case 'toggleDraftPin':
        result = await draftsService.toggleDraftPin(executor, session, payload);
        break;
      case 'getSupabaseStatus':
        if (!isDeveloperRole(session.user)) {
          throw new Error('FORBIDDEN: فحص إعدادات Supabase متاح لحساب المبرمج فقط.');
        }
        result = supabaseClient.getSupabaseStatusDiagnostics();
        break;
      case 'getSyncEngineDashboard':
        if (!isDeveloperRole(session.user)) {
          throw new Error('FORBIDDEN: لوحة محرك المزامنة متاحة لحساب المبرمج فقط.');
        }
        result = await supabaseSyncEngine.getSyncEngineDashboard(executor);
        break;
      case 'targetedSyncReservation':
        if (!isDeveloperRole(session.user)) {
          throw new Error('FORBIDDEN: المزامنة المحددة للحجز متاحة لحساب المبرمج فقط.');
        }
        result = await supabaseSyncEngine.targetedSyncReservation(executor, String(payload.externalId || payload.reservationNumber || ''), {
          triggeredBy: session.user.id
        });
        break;
      case 'uploadStorageFile':
        result = await supabaseClient.uploadStorageObject(executor, {
          bucket: String(payload.bucket || 'knowledge-attachments'),
          fileName: String(payload.fileName || ''),
          mimeType: String(payload.mimeType || ''),
          base64Content: String(payload.base64Content || ''),
          folderPrefix: String(payload.folderPrefix || session.user.id),
          entityType: String(payload.entityType || ''),
          entityId: String(payload.entityId || ''),
          uploadedBy: session.user.id
        });
        break;
      case 'getSignedStorageUrl':
        result = await supabaseClient.createSignedStorageUrl(
          String(payload.bucket || ''),
          String(payload.storagePath || ''),
          Number(payload.expiresInSec || 900)
        );
        break;
      case 'deleteStorageFile':
        result = await supabaseClient.deleteStorageObject(executor, String(payload.fileId || payload.id || ''), session.user.id);
        break;
      default:
        throw new Error(`UNKNOWN_ACTION: الإجراء المطلوب غير معروف (${action}).`);
    }

    const outResult = result;
    if (
      action === 'saveRolePreset' ||
      action === 'deleteRolePreset' ||
      action === 'resetRolePresets' ||
      action === 'savePermissionDefinition' ||
      action === 'deletePermissionDefinition' ||
      action === 'applyUnifiedConnectionSetup' ||
      action === 'updateSettings' ||
      action === 'saveEmployeeUiOverrides' ||
      action === 'saveRoleUiDefaults' ||
      action === 'restoreUiDefaults'
    ) {
      invalidateAuthSessionCache(executor, { all: true });
    }

    if (syncSpec) {
      let version = 0;
      if (syncSpec.scopes.length > 0) {
        version = await invalidateAndBumpVersion(executor, syncSpec.scopes, syncSpec.persistVersion).catch(() => 0);
      }
      const entityIds: string[] = [];
      const candidateResId = String(payload?.reservationId || outResult?.reservation?.id || outResult?.id || outResult?.note?.id || outResult?.customer?.id || '').trim();
      if (candidateResId) entityIds.push(candidateResId);
      const originTabId = String(payload?.originTabId || '').trim() || undefined;
      const changeSeq = Number(outResult?._changeEventSeq || outResult?.changeEvent?.seq || 0) || undefined;
      const changeEventId = String(outResult?._changeEventId || outResult?.changeEvent?.eventId || '').trim() || undefined;
      const rtEvent = {
        type: syncSpec.eventType,
        action,
        scopes: syncSpec.scopes,
        entityIds: entityIds.length ? entityIds : undefined,
        entityType: syncSpec.scopes[0] || undefined,
        eventId: changeEventId,
        seq: changeSeq || (version || undefined),
        actorId: session.user.id,
        originTabId,
        version: changeSeq || version || undefined,
        emittedAtMs: Date.now(),
        at: new Date().toISOString()
      };
      broadcastCrmEvent(rtEvent);
      await publishPgNotify(executor, rtEvent).catch(() => undefined);
      void supabaseClient.publishSupabaseRealtimeEvent(rtEvent).catch(() => undefined);
    }

    return outResult;
    };

    const useIdempotency = Boolean(syncSpec && syncSpec.eventType !== 'lock' && payload?.clientRequestId);
    const finalResult = useIdempotency
      ? await runWithIdempotency(executor, session.user.id, action, String(payload.clientRequestId), executeAction)
      : await executeAction();

    return {
      success: true,
      message: 'تمت العملية بنجاح.',
      data: finalResult,
      error: null
    };
  } catch (err: any) {
    const msg = String(err?.message || 'حدث خطأ غير متوقع.');
    const rawCodePrefix = msg.includes(':') ? msg.split(':')[0].trim().split(/\s+/)[0].trim() : '';
    const errorCode = /^[A-Za-z0-9_.-]{2,64}$/.test(rawCodePrefix) ? rawCodePrefix : 'SERVER_ERROR';
    const isExpectedClientErr = /^(UNAUTHORIZED|FORBIDDEN|VALIDATION_ERROR|NOT_FOUND|INVALID_CREDENTIALS|ACCOUNT_DISABLED|DUPLICATE_USERNAME|DUPLICATE_ENTRY|NO_RG_TOKEN|RG_TOKEN_MALFORMED|RG_TOKEN_EXPIRED|RG_API_UNAUTHORIZED_401|RG_API_FORBIDDEN_403|RG_API_HTTP_401|RG_API_HTTP_403|DATABASE_CONNECTION_ERROR|CONFLICT_STALE_DATA|RATE_LIMITED|DUPLICATE_SUBMISSION|SYNC_IN_PROGRESS|SYNC_CANCELLED|SYNC_PAUSED|UNKNOWN_ACTION)$/.test(errorCode);
    if (!isExpectedClientErr) {
      await logBackendError(executor, 'router', action, err, { payload });
    }
    return {
      success: false,
      message: msg,
      data: (err && typeof err === 'object' && err.conflictDetails) ? err.conflictDetails : null,
      error: errorCode
    };
  }
}
