export const MAX_WORKSPACE_USERS = 5;

export const UNIFIED_OPERATIONAL_PERMISSIONS: readonly string[] = Object.freeze([
  'view_dashboard',
  'dash_perms_configured',
  'perms_subsections_configured',
  'dash_view_hero_kpis',
  'dash_view_strip_kpis',
  'dash_view_daily_chart',
  'dash_view_recent_activity',
  'dash_view_charts_grid',
  'dash_view_radar',
  'dash_view_heatmap',
  'dash_view_leaderboard',
  'dash_view_bottom_bento',
  'dash_view_handover',
  'view_reservations',
  'view_all_reservations',
  'claim_reservation',
  'update_reservation_status',
  'edit_reservation_details',
  'pin_reservation_note',
  'sub_view_today_tab',
  'sub_view_radar_tab',
  'sub_view_created_tab',
  'sub_view_rejected_tab',
  'sub_view_cancelled_tab',
  'sub_view_myfu_created',
  'sub_view_myfu_mentions',
  'sub_view_myfu_history',
  'sub_view_prb_rates',
  'sub_view_rep_charts',
  'sub_view_cust_dashboard',
  'sub_view_cust_complaints',
  'sub_view_cust_timeline',
  'add_followup',
  'edit_any_followup',
  'create_problem',
  'update_problem',
  'edit_ticket_details',
  'view_customers',
  'view_customer_id',
  'act_customer_id_lookup',
  'edit_customer_details',
  'act_edit_customer',
  'view_knowledge_base',
  'kb_create_content',
  'kb_edit_content',
  'kb_publish_content',
  'kb_delete_content',
  'view_reports',
  'export_reports',
  'view_activity',
  'view_all_logs',
  'view_employees',
  'act_export_excel',
  'act_export_pdf',
  'act_handover_pdf',
  'view_my_drafts',
  'manage_my_day'
]);

export const DEVELOPER_ONLY_PERMISSIONS: readonly string[] = Object.freeze([
  'manage_developer_tools',
  'manage_api_connection',
  'sync_data',
  'manage_settings',
  'manage_role_ui_defaults',
  'customize_ui',
  'delete_reservations',
  'manage_announcements',
  'manage_employees'
]);

export function isDeveloperRole(roleOrUser: unknown): boolean {
  const role = typeof roleOrUser === 'string'
    ? roleOrUser
    : String((roleOrUser as any)?.role || '');
  return role.trim().toLowerCase() === 'developer';
}

export function isDeveloperOnlyPermission(permKey: string): boolean {
  return DEVELOPER_ONLY_PERMISSIONS.includes(String(permKey || '').trim());
}

export function resolveUnifiedPolicyPermissions(role: string): string[] {
  if (isDeveloperRole(role)) {
    return Array.from(new Set([...UNIFIED_OPERATIONAL_PERMISSIONS, ...DEVELOPER_ONLY_PERMISSIONS, 'all']));
  }
  return UNIFIED_OPERATIONAL_PERMISSIONS.slice();
}

export function assertAccountLimitNotExceeded(
  existingRows: Array<{ id?: string; status?: string; deleted_at?: any }>,
  opts: { maxAccounts?: number; excludeEmployeeId?: string; isReactivation?: boolean } = {}
): void {
  const max = opts.maxAccounts ?? MAX_WORKSPACE_USERS;
  const excludeId = String(opts.excludeEmployeeId || '').trim();
  const activeNonDeleted = existingRows.filter((r) => {
    if (r.deleted_at) return false;
    if (excludeId && String(r.id || '').trim() === excludeId) return false;
    if (opts.isReactivation) {
      return String(r.status || 'active').toLowerCase() === 'active';
    }
    return true;
  });
  if (activeNonDeleted.length >= max) {
    throw new Error(
      `USER_LIMIT_EXCEEDED: الحد الأقصى هو ${max} حسابات فقط في مساحة العمل الشخصية (مالك رئيسي + ${max - 1} حسابات إضافية).`
    );
  }
}

export function assertDelegationDisabled(): never {
  throw new Error(
    'FORBIDDEN: تم إيقاف نظام تفويض الصلاحيات وتوحيد صلاحيات جميع الحسابات العادية. لا يمكن منح أو نقل صلاحيات إضافية أو صلاحيات المبرمج لأي حساب.'
  );
}

export function getPermissionsPolicySummary(activeUsersCount = 0) {
  return {
    mode: 'unified',
    maxUsers: MAX_WORKSPACE_USERS,
    activeUsersCount: Math.max(0, Number(activeUsersCount) || 0),
    remainingSlots: Math.max(0, MAX_WORKSPACE_USERS - Math.max(0, Number(activeUsersCount) || 0)),
    delegationEnabled: false,
    customRoleEditingEnabled: false,
    developerExceptionIsolated: true,
    noteAr: `جميع الحسابات العادية تمتلك نفس الصلاحيات التشغيلية الموحّدة (الحد الأقصى ${MAX_WORKSPACE_USERS} حسابات)، وتقتصر الصلاحيات التقنية على حساب المبرمج فقط دون إمكانية تفويضها.`,
    noteEn: `All standard accounts share identical operational permissions (max ${MAX_WORKSPACE_USERS} accounts). Technical system tools remain isolated to the Developer account and cannot be delegated.`
  };
}
