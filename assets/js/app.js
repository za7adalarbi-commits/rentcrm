/**
 * RENTAL GATE CRM — Main Application Controller, Routing, i18n, Theme & Notifications
 */
(function (root) {
  'use strict';

  var PREFS_KEY = 'rg_crm_user_prefs';
  var UI_SIMP_STORAGE_KEY = 'rg_crm_ui_simplification_v1';
  var ROUTE_FILTERS_STORAGE_KEY = 'rg_crm_route_filters_v1';
  var VALID_ROUTES = ['dashboard', 'reservations', 'customers', 'knowledge-base', 'my-followups', 'team-followups', 'problems', 'monitoring', 'drafts', 'ai-assistant', 'reports', 'employees', 'activity', 'settings'];

  function saveRouteFilters(userOverride) {
    try {
      if (typeof sessionStorage === 'undefined') return;
      var u = userOverride || (root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null);
      var uid = u && u.id ? String(u.id).trim() : '';
      if (!uid) return;
      var payload = { userId: uid, filters: {} };
      if (state.dashboard && typeof state.dashboard === 'object') {
        payload.filters.dashboard = {
          range: state.dashboard.range || '30d',
          dateFrom: state.dashboard.dateFrom || '',
          dateTo: state.dashboard.dateTo || ''
        };
      }
      if (state.reservations && typeof state.reservations === 'object') {
        var r = state.reservations;
        var resFilters = (root.RGCrmCore && root.RGCrmCore.buildReservationQueryPayload)
          ? root.RGCrmCore.buildReservationQueryPayload(r)
          : {
              search: r.search || '',
              reservationNumber: r.reservationNumber || '',
              company: r.company || '',
              branch: r.branch || '',
              status: r.status || '',
              employeeId: r.employeeId || '',
              priority: r.priority || '',
              dateField: r.dateField || 'auto',
              dateFrom: r.dateFrom || '',
              dateTo: r.dateTo || '',
              timeField: r.timeField || 'both',
              timeFrom: r.timeFrom || '',
              timeTo: r.timeTo || '',
              unfollowedOnly: Boolean(r.unfollowedOnly),
              hasProblemsOnly: Boolean(r.hasProblemsOnly),
              overdueUnpaidOnly: Boolean(r.overdueUnpaidOnly),
              sortBy: r.sortBy || 'sourceOrder',
              sortDir: (!r.sortBy || r.sortBy === 'sourceOrder') ? (r.sortDir === 'desc' ? 'desc' : 'asc') : (r.sortDir === 'asc' ? 'asc' : 'desc'),
              page: Math.max(1, Number(r.page || 1)),
              pageSize: Math.max(1, Number(r.pageSize || 20))
            };
        payload.filters.reservations = Object.assign(resFilters, {
          explicitSort: Boolean(r.explicitSort),
          viewMode: r.viewMode || 'all',
          radarFilter: r.radarFilter || 'all',
          radarSearch: r.radarSearch || '',
          todayFilter: r.todayFilter || 'all',
          todaySearch: r.todaySearch || '',
          todayTimeFrom: r.todayTimeFrom || '',
          todayTimeTo: r.todayTimeTo || '',
          todayCalendarEventFilter: r.todayCalendarEventFilter || 'all',
          todayCalendarSearch: r.todayCalendarSearch || '',
          todayCalendarAnchorDate: r.todayCalendarAnchorDate || '',
          pullPreset: r.pullPreset || 'all',
          pullFrom: r.pullFrom || '',
          pullTo: r.pullTo || ''
        });
      }
      if (state.problems && typeof state.problems === 'object') {
        payload.filters.problems = {
          status: state.problems.status || '',
          priority: state.problems.priority || '',
          employeeId: state.problems.employeeId || '',
          search: state.problems.search || ''
        };
      }
      if (state.teamFollowUps && typeof state.teamFollowUps === 'object') {
        payload.filters.teamFollowUps = {
          employeeId: state.teamFollowUps.employeeId || '',
          status: state.teamFollowUps.status || '',
          date: state.teamFollowUps.date || ''
        };
      }
      if (state.myFollowUps && typeof state.myFollowUps === 'object') {
        var fuTabSave = state.myFollowUps.tab;
        payload.filters.myFollowUps = {
          tab: (fuTabSave === 'mentions' || fuTabSave === 'created') ? fuTabSave : 'assigned',
          displayMode: state.myFollowUps.displayMode === 'kanban' ? 'kanban' : 'table',
          categoryFilter: state.myFollowUps.categoryFilter || 'all',
          createdFilterMode: state.myFollowUps.createdFilterMode || 'all',
          createdSearch: state.myFollowUps.createdSearch || '',
          createdCompany: state.myFollowUps.createdCompany || '',
          createdBranch: state.myFollowUps.createdBranch || '',
          createdDateField: state.myFollowUps.createdDateField || 'created_at',
          createdDateFrom: state.myFollowUps.createdDateFrom || '',
          createdDateTo: state.myFollowUps.createdDateTo || '',
          createdEmployeeId: state.myFollowUps.createdEmployeeId || '',
          createdSortBy: state.myFollowUps.createdSortBy || '',
          createdSortDir: state.myFollowUps.createdSortDir === 'asc' ? 'asc' : 'desc',
          createdPage: Math.max(1, Number(state.myFollowUps.createdPage || 1))
        };
      }
      if (state.reports && typeof state.reports === 'object') {
        payload.filters.reports = {
          reportType: state.reports.reportType || 'all_reservations',
          dateFrom: state.reports.dateFrom || '',
          dateTo: state.reports.dateTo || '',
          employeeId: state.reports.employeeId || '',
          company: state.reports.company || '',
          branch: state.reports.branch || ''
        };
      }
      if (state.customers && typeof state.customers === 'object') {
        payload.filters.customers = {
          search: state.customers.search || '',
          status: state.customers.status || '',
          company: state.customers.company || '',
          dateFrom: state.customers.dateFrom || '',
          dateTo: state.customers.dateTo || '',
          problemFilter: state.customers.problemFilter || '',
          kpiFilter: state.customers.kpiFilter || 'all',
          sortBy: state.customers.sortBy || 'last_activity',
          page: Math.max(1, Number(state.customers.page || 1)),
          pageSize: Math.max(10, Number(state.customers.pageSize || 50))
        };
      }
      sessionStorage.setItem(ROUTE_FILTERS_STORAGE_KEY, JSON.stringify(payload));
    } catch (_eRf) {}
  }

  function restoreRouteFilters(user) {
    try {
      if (typeof sessionStorage === 'undefined') return;
      var uid = user && user.id ? String(user.id).trim() : '';
      if (!uid) return;
      var raw = sessionStorage.getItem(ROUTE_FILTERS_STORAGE_KEY);
      if (!raw) return;
      var parsed = JSON.parse(raw);
      if (!parsed || parsed.userId !== uid || !parsed.filters || typeof parsed.filters !== 'object') return;
      var f = parsed.filters;
      if (f.dashboard && typeof f.dashboard === 'object' && !state.dashboard) {
        state.dashboard = Object.assign({ range: '30d', dateFrom: '', dateTo: '' }, f.dashboard);
      }
      if (f.reservations && typeof f.reservations === 'object' && !state.reservations) {
        var restoredResFilters = Object.assign({}, f.reservations);
        if (!restoredResFilters.sortBy || (restoredResFilters.sortBy === 'lastUpdatedAt' && !restoredResFilters.explicitSort)) {
          restoredResFilters.sortBy = 'sourceOrder';
          restoredResFilters.sortDir = 'asc';
        }
        if (!restoredResFilters.viewMode || restoredResFilters.viewMode === 'active') {
          restoredResFilters.viewMode = 'all';
        }
        if (!restoredResFilters.dateField) {
          restoredResFilters.dateField = 'auto';
        }
        state.reservations = restoredResFilters;
      }
      if (f.problems && typeof f.problems === 'object' && !state.problems) {
        state.problems = Object.assign({ status: '', priority: '', employeeId: '', search: '' }, f.problems);
      }
      if (f.teamFollowUps && typeof f.teamFollowUps === 'object' && !state.teamFollowUps) {
        state.teamFollowUps = Object.assign({ employeeId: '', status: '', date: '' }, f.teamFollowUps);
      }
      if (f.myFollowUps && typeof f.myFollowUps === 'object' && !state.myFollowUps) {
        state.myFollowUps = Object.assign({
          tab: 'assigned',
          displayMode: 'table',
          categoryFilter: 'all',
          createdFilterMode: 'all',
          createdSearch: '',
          createdCompany: '',
          createdBranch: '',
          createdDateField: 'created_at',
          createdDateFrom: '',
          createdDateTo: '',
          createdEmployeeId: '',
          createdSortBy: '',
          createdSortDir: 'desc',
          createdPage: 1
        }, f.myFollowUps);
      }
      if (f.reports && typeof f.reports === 'object' && !state.reports) {
        state.reports = Object.assign({ reportType: 'all_reservations', rows: [] }, f.reports);
      }
      if (f.customers && typeof f.customers === 'object' && !state.customers) {
        state.customers = Object.assign({
          search: '', status: '', company: '', dateFrom: '', dateTo: '',
          problemFilter: '', kpiFilter: 'all', sortBy: 'last_activity',
          page: 1, pageSize: 50, selectedCustomerId: ''
        }, f.customers);
        delete state.customers.assignedEmployeeId;
      }
    } catch (_eRfLoad) {}
  }

  function clearRouteFiltersStorage() {
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem(ROUTE_FILTERS_STORAGE_KEY);
      }
    } catch (_eRfClr) {}
  }

  var vendorScriptPromises = {};

  function escapeHtml(val) {
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function assetUrl(rel) {
    if (root.RGCrmCore && root.RGCrmCore.resolveAssetUrl) {
      return root.RGCrmCore.resolveAssetUrl(rel, root.__RG_BASE_URL__);
    }
    return './' + String(rel || '').replace(/^\/+/, '');
  }

  function loadVendorScript(rel) {
    var rawUrl = assetUrl(rel);
    var url = (root.RGCrmCore && root.RGCrmCore.buildCacheBustedUrl)
      ? root.RGCrmCore.buildCacheBustedUrl(rawUrl, root.__RG_BUILD_VERSION__)
      : rawUrl;
    if (vendorScriptPromises[url]) return vendorScriptPromises[url];
    vendorScriptPromises[url] = new Promise(function (resolve, reject) {
      var existing = document.querySelector('script[data-rg-vendor="' + rel + '"]');
      if (existing) {
        if (existing.getAttribute('data-loaded') === 'true') {
          resolve();
          return;
        }
        existing.addEventListener('load', function () { resolve(); }, { once: true });
        existing.addEventListener('error', function () {
          delete vendorScriptPromises[url];
          reject(new Error('تعذر تحميل المكتبة: ' + rel));
        }, { once: true });
        return;
      }
      var s = document.createElement('script');
      s.src = url;
      s.async = true;
      s.setAttribute('data-rg-vendor', rel);
      s.onload = function () {
        s.setAttribute('data-loaded', 'true');
        resolve();
      };
      s.onerror = function () {
        delete vendorScriptPromises[url];
        if (s.parentNode) s.parentNode.removeChild(s);
        reject(new Error('تعذر تحميل المكتبة: ' + rel));
      };
      document.head.appendChild(s);
    });
    return vendorScriptPromises[url];
  }

  root.RGLoadVendorScript = loadVendorScript;

  function ensureChartLoaded() {
    if (root.Chart) return Promise.resolve();
    return loadVendorScript('assets/vendor/chart.umd.min.js').then(function () {
      if (!root.Chart) throw new Error('تعذر تحميل مكتبة الرسوم البيانية (Chart.js).');
    });
  }
  root.RGEnsureChartLoaded = ensureChartLoaded;

  function resolveInitialRoute() {
    var redirected = '';
    try {
      redirected = sessionStorage.getItem('rg_crm_redirect_route') || '';
      if (redirected) sessionStorage.removeItem('rg_crm_redirect_route');
    } catch (e) {}
    var rawHash = window.location.hash || (redirected ? '#' + redirected : '');
    if (String(rawHash).toLowerCase().indexOf('inactive-reservations') !== -1) {
      rawHash = '#reservations';
    }
    if (root.RGCrmCore && root.RGCrmCore.resolveRouteFromLocation) {
      return root.RGCrmCore.resolveRouteFromLocation(
        window.location.pathname,
        rawHash,
        window.location.search,
        root.__RG_BASE_URL__ || '/',
        VALID_ROUTES,
        'dashboard'
      );
    }
    return 'dashboard';
  }

  function getDefaultSystemTheme() {
    return 'dark';
  }

  function getUserPrefsStorageKey(user) {
    var uid = user && user.id ? String(user.id).trim() : '';
    return uid ? ('rg_crm_user_prefs_u_' + uid) : PREFS_KEY;
  }

  function loadPerUserPrefs(user) {
    var uid = user && user.id ? String(user.id).trim() : '';
    if (!uid) return {};
    try {
      var raw = localStorage.getItem('rg_crm_user_prefs_u_' + uid);
      return raw ? (JSON.parse(raw) || {}) : {};
    } catch (_e) {
      return {};
    }
  }

  function loadInitialPrefs() {
    var saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {};
    } catch (_e) {
      saved = {};
    }
    var resolvedTheme = (saved.theme === 'dark' || saved.theme === 'light') ? saved.theme : getDefaultSystemTheme();
    var normTimeFmt = (root.RGCrmCore && root.RGCrmCore.normalizeTimeFormat)
      ? root.RGCrmCore.normalizeTimeFormat(saved.timeFormat)
      : (saved.timeFormat === '12h' ? '12h' : '24h');
    var normNavPos = (root.RGCrmCore && root.RGCrmCore.normalizeSidebarPosition)
      ? root.RGCrmCore.normalizeSidebarPosition(saved.sidebarPosition)
      : ((saved.sidebarPosition === 'top' || saved.sidebarPosition === 'bottom') ? saved.sidebarPosition : 'side');
    var normTzMode = (root.RGCrmCore && root.RGCrmCore.normalizeTimezoneMode)
      ? root.RGCrmCore.normalizeTimezoneMode(saved.timezoneMode)
      : ((saved.timezoneMode === 'sa' || saved.timezoneMode === 'eg') ? saved.timezoneMode : 'both');
    var normResView = (root.RGCrmCore && root.RGCrmCore.normalizeReservationsDisplayMode)
      ? root.RGCrmCore.normalizeReservationsDisplayMode(saved.reservationsDisplayMode)
      : (saved.reservationsDisplayMode === 'calendar' ? 'calendar' : 'table');
    var normCalGran = (root.RGCrmCore && root.RGCrmCore.normalizeCalendarGranularity)
      ? root.RGCrmCore.normalizeCalendarGranularity(saved.calendarGranularity)
      : ((saved.calendarGranularity === 'day' || saved.calendarGranularity === 'month') ? saved.calendarGranularity : 'week');
    var normRedMotion = Boolean(
      saved.reduceAnimations === true ||
      (typeof localStorage !== 'undefined' && localStorage.getItem('rg_crm_reduce_motion') === 'true')
    );
    return {
      lang: saved.lang === 'en' ? 'en' : 'ar',
      theme: resolvedTheme,
      sidebarCollapsed: Boolean(saved.sidebarCollapsed),
      timeFormat: normTimeFmt,
      sidebarPosition: normNavPos,
      timezoneMode: normTzMode,
      reservationsDisplayMode: normResView,
      calendarGranularity: normCalGran,
      reduceAnimations: normRedMotion
    };
  }

  function normalizeUiSimpFallback(raw) {
    if (root.RGCrmCore && root.RGCrmCore.normalizeUiSimplificationSettings) {
      return root.RGCrmCore.normalizeUiSimplificationSettings(raw);
    }
    var obj = (raw && typeof raw === 'object') ? raw : {};
    var out = Object.assign({}, obj, {
      preset: obj.preset || 'full',
      hideSecondaryCarMeta: Boolean(obj.hideSecondaryCarMeta),
      hideCustomerContactExtras: Boolean(obj.hideCustomerContactExtras),
      hideFinancialBreakdown: Boolean(obj.hideFinancialBreakdown),
      hideDrawerCharts: Boolean(obj.hideDrawerCharts),
      hideDashboardRadar: Boolean(obj.hideDashboardRadar),
      hideDashboardHeatmap: Boolean(obj.hideDashboardHeatmap)
    });
    return out;
  }

  function loadUiSimplification() {
    try {
      var raw = localStorage.getItem(UI_SIMP_STORAGE_KEY);
      return normalizeUiSimpFallback(raw ? JSON.parse(raw) : {});
    } catch (_e) {
      return normalizeUiSimpFallback({});
    }
  }

  var LAYOUT_PREFS_STORAGE_KEY = 'rg_crm_layout_prefs_v1';

  function getLayoutStorageKey(user) {
    var uid = user && user.id ? String(user.id).trim() : '';
    return uid ? ('rg_crm_layout_prefs_u_' + uid) : LAYOUT_PREFS_STORAGE_KEY;
  }

  function normalizeLayoutPrefsFallback(raw) {
    if (root.RGCrmCore && root.RGCrmCore.normalizeUserLayoutPrefs) {
      return root.RGCrmCore.normalizeUserLayoutPrefs(raw);
    }
    var obj = (raw && typeof raw === 'object') ? raw : {};
    var rt = String(obj.theme || '').trim().toLowerCase();
    var rl = String(obj.lang || '').trim().toLowerCase();
    return {
      navOrder: Array.isArray(obj.navOrder) ? obj.navOrder.slice() : [],
      hiddenRoutes: Array.isArray(obj.hiddenRoutes) ? obj.hiddenRoutes.slice() : [],
      dashOrder: Array.isArray(obj.dashOrder) ? obj.dashOrder.slice() : [],
      dashHidden: Array.isArray(obj.dashHidden) ? obj.dashHidden.slice() : [],
      timeFormat: obj.timeFormat === '12h' ? '12h' : '24h',
      sidebarPosition: (obj.sidebarPosition === 'top' || obj.sidebarPosition === 'bottom') ? obj.sidebarPosition : 'side',
      timezoneMode: (obj.timezoneMode === 'sa' || obj.timezoneMode === 'eg') ? obj.timezoneMode : 'both',
      reservationsDisplayMode: obj.reservationsDisplayMode === 'calendar' ? 'calendar' : 'table',
      calendarGranularity: (obj.calendarGranularity === 'day' || obj.calendarGranularity === 'month') ? obj.calendarGranularity : 'week',
      theme: (rt === 'dark' || rt === 'light') ? rt : '',
      lang: (rl === 'ar' || rl === 'en') ? rl : '',
      sidebarCollapsed: Boolean(obj.sidebarCollapsed === true || obj.sidebarCollapsed === 'true')
    };
  }

  function loadLayoutPrefs(user) {
    try {
      var key = getLayoutStorageKey(user);
      var raw = localStorage.getItem(key);
      if (!raw && (!user || !user.id)) {
        raw = localStorage.getItem(LAYOUT_PREFS_STORAGE_KEY);
      }
      return normalizeLayoutPrefsFallback(raw ? JSON.parse(raw) : {});
    } catch (_e) {
      return normalizeLayoutPrefsFallback({});
    }
  }

  function normalizeHandoverSettingsSafe(raw) {
    if (root.RGCrmCore && root.RGCrmCore.normalizeHandoverSettings) {
      return root.RGCrmCore.normalizeHandoverSettings(raw);
    }
    var obj = (raw && typeof raw === 'object') ? raw : {};
    return {
      defaultPreset: obj.defaultPreset || '8h',
      defaultTimeFrom: obj.defaultTimeFrom || '',
      defaultTimeTo: obj.defaultTimeTo || '',
      includeTodayMovements: obj.includeTodayMovements !== false,
      includePending: obj.includePending !== false,
      includeClosed: obj.includeClosed !== false,
      includeOpenProblems: obj.includeOpenProblems !== false,
      includeExpiring24h: obj.includeExpiring24h !== false,
      autoIncludeNotes: obj.autoIncludeNotes !== false
    };
  }

  var state = {
    route: resolveInitialRoute(),
    prefs: loadInitialPrefs(),
    uiSimplification: loadUiSimplification(),
    roleUiDefaults: {},
    previewSession: null,
    layoutPrefs: loadLayoutPrefs(null),
    notifications: { items: [], unreadCount: 0, total: 0, page: 1, pageSize: 20 },
    announcements: [],
    activeLocks: [],
    handoverSettings: normalizeHandoverSettingsSafe({}),
    callWrapupShortcutsConfig: null,
    customerNotesConfig: null,
    customerNoteStatuses: [],
    lastDeltaSyncAt: '',
    offlineQueue: { count: 0, items: [] },
    deferredInstallPrompt: null,
    dismissedAnnIds: {},
    employees: {
      items: [],
      rolePresets: [],
      customPermissions: [],
      loading: false,
      loaded: false,
      error: '',
      lastUpdatedAt: ''
    }
  };
  var lastOpenCallInfo = null;
  var PREVIEW_SESSION_STORAGE_KEY = 'rg_crm_preview_role_v1';
  var activeUnsavedGuard = null;
  var authPreviewBridgeInstalled = false;
  var routeRenderSeq = 0;
  var activeActionLocks = {};
  var autoRefreshTimer = null;
  var deltaSyncTimer = null;
  var sseSource = null;
  var sseReconnectTimer = null;
  var deltaDebounceTimer = null;
  var autoRefreshListenersBound = false;
  var isAutoRefreshInFlight = false;
  var isDeltaSyncInFlight = false;
  var lastHiddenAt = 0;
  var lastFingerprints = { notifications: '', routes: {}, announcements: '', locks: '' };
  var employeeSubscribers = [];
  var tabInstanceId = 'TAB_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now();
  root.__RG_TAB_ID__ = tabInstanceId;
  var syncDiagnostics = [];
  var sseConnected = false;
  var sseErrorCount = 0;
  var lastSseSeq = 0;
  var consecutiveSyncErrors = 0;
  var networkDegraded = false;
  var lastSyncVersion = 0;
  var lastVersionCheckAt = '';
  var lastCheckedRemoteVersion = '';
  var lastUpdateStatus = 'idle';
  var isVersionCheckInFlight = false;
  var isUpdateReloadInFlight = false;
  var versionCheckTimer = null;
  var pendingUpdateDeferTimer = null;
  var notifiedUnsavedUpdateVer = '';
  var UPDATE_FSM_STORAGE_KEY = 'rg_crm_update_fsm_v1';
  var WORK_RECOVERY_STORAGE_KEY = 'rg_crm_update_recovery_v1';
  var BOOT_WATCHDOG_STORAGE_KEY = 'rg_crm_boot_watchdog_v1';
  var updateFsmState = (root.RGCrmCore && root.RGCrmCore.createUpdateFsmState)
    ? root.RGCrmCore.createUpdateFsmState(String(root.__RG_BUILD_VERSION__ || 'dev'))
    : {
        state: 'IDLE',
        currentVersion: String(root.__RG_BUILD_VERSION__ || 'dev'),
        targetVersion: '',
        downloadPct: 0,
        verifiedAssetsCount: 0,
        totalAssetsCount: 0,
        integrityVerified: false,
        integrityHash: '',
        deferReasons: [],
        rollbackReason: '',
        errorMessage: '',
        bootFailures: 0,
        updatedAt: new Date().toISOString()
      };
  var realtimeFsmState = (root.RGCrmCore && root.RGCrmCore.createRealtimeSyncFsmState)
    ? root.RGCrmCore.createRealtimeSyncFsmState()
    : {
        state: 'DISCONNECTED',
        transport: 'none',
        sseConnected: false,
        lastSeq: 0,
        latestServerSeq: 0,
        receivedEventsCount: 0,
        processedEventsCount: 0,
        failedEventsCount: 0,
        lastLatencyMs: 0,
        avgLatencyMs: 0,
        lastSyncDurationMs: 0,
        consecutiveErrors: 0,
        lastError: '',
        lastSyncedAt: '',
        updatedAt: new Date().toISOString()
      };
  var lastUpdateManifest = null;
  var sseEventDedupState = { ids: {}, order: [] };
  var pendingDeltaTriggerAt = 0;
  var lastDeltaLatencySamples = [];
  var lastDeltaDurationMs = 0;
  var lastSseLatencyMs = 0;
  var avgSseLatencyMs = 0;
  var receivedEventsCount = 0;
  var processedEventsCount = 0;
  var failedEventsCount = 0;
  var lastConflictModalOpenAt = 0;
  var syncBroadcastChannel = null;
  var BC_PING_KEY = 'rg_crm_bc_ping';
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      syncBroadcastChannel = new BroadcastChannel('rg_crm_sync_v1');
    }
  } catch (_bcErr) {
    syncBroadcastChannel = null;
  }

  function broadcastTabSync(detail) {
    try {
      var msg = {
        type: 'rg_crm_sync',
        originTabId: tabInstanceId,
        action: (detail && detail.action) || '',
        reservationId: (detail && detail.reservationId) || '',
        scopes: (detail && Array.isArray(detail.scopes)) ? detail.scopes : [],
        at: Date.now()
      };
      if (syncBroadcastChannel) {
        syncBroadcastChannel.postMessage(msg);
      }
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(BC_PING_KEY, JSON.stringify(msg));
      }
    } catch (_e) {}
  }

  function handleSiblingTabMessage(msg) {
    if (!msg || msg.originTabId === tabInstanceId) return;
    if (Array.isArray(msg.scopes) && msg.scopes.length > 0 && root.RGApi) {
      if (typeof root.RGApi.markScopesStale === 'function') root.RGApi.markScopesStale(msg.scopes);
      else if (typeof root.RGApi.clearCache === 'function') root.RGApi.clearCache(msg.scopes);
    }
    scheduleDebouncedDeltaSync();
  }

  function getEmployeesState() {
    var emp = state.employees || {};
    return {
      items: Array.isArray(emp.items) ? emp.items.slice() : [],
      rolePresets: Array.isArray(emp.rolePresets) ? emp.rolePresets.slice() : [],
      customPermissions: Array.isArray(emp.customPermissions) ? emp.customPermissions.slice() : [],
      loading: Boolean(emp.loading),
      loaded: Boolean(emp.loaded),
      error: String(emp.error || ''),
      lastUpdatedAt: String(emp.lastUpdatedAt || '')
    };
  }

  function notifyEmployeesSubscribers() {
    var snapshot = getEmployeesState();
    employeeSubscribers.slice().forEach(function (listener) {
      try {
        if (typeof listener === 'function') listener(snapshot);
      } catch (e) {}
    });
  }

  function subscribeEmployees(listener) {
    if (typeof listener !== 'function') return function () {};
    employeeSubscribers.push(listener);
    return function unsubscribe() {
      employeeSubscribers = employeeSubscribers.filter(function (fn) { return fn !== listener; });
    };
  }

  function setEmployeesState(patch) {
    if (!patch || typeof patch !== 'object') return getEmployeesState();
    state.employees = Object.assign({}, state.employees, patch);
    notifyEmployeesSubscribers();
    return getEmployeesState();
  }

  function syncEmployeesStateFromPayload(data) {
    if (!data || typeof data !== 'object') return getEmployeesState();
    var nextPatch = {
      loading: false,
      loaded: true,
      error: '',
      lastUpdatedAt: new Date().toISOString()
    };
    if (Array.isArray(data.items)) {
      nextPatch.items = (root.RGCrmCore && typeof root.RGCrmCore.dedupeEmployeesList === 'function')
        ? root.RGCrmCore.dedupeEmployeesList(data.items)
        : data.items.slice();
    }
    if (data.rolePresets !== undefined) {
      nextPatch.rolePresets = (root.RGCrmCore && root.RGCrmCore.normalizeRolePresets)
        ? root.RGCrmCore.normalizeRolePresets(data.rolePresets)
        : (Array.isArray(data.rolePresets) ? data.rolePresets.slice() : []);
    }
    if (Array.isArray(data.customPermissions)) {
      nextPatch.customPermissions = data.customPermissions.slice();
    }
    return setEmployeesState(nextPatch);
  }

  function resetEmployeesState() {
    state.employees = {
      items: [],
      rolePresets: [],
      customPermissions: [],
      loading: false,
      loaded: false,
      error: '',
      lastUpdatedAt: ''
    };
    notifyEmployeesSubscribers();
  }

  async function loadEmployeesState(opts) {
    var reqOpts = opts && typeof opts === 'object' ? opts : {};
    if (!reqOpts.silent) {
      setEmployeesState({ loading: true, error: '' });
    }
    var res = await root.RGApi.callApi('getEmployees', reqOpts.silent ? { silentRefresh: true } : {});
    if (!res || !res.success) {
      var errMsg = (res && res.message) || 'تعذر تحميل قائمة الموظفين.';
      setEmployeesState({ loading: false, error: errMsg });
      return res || { success: false, message: errMsg };
    }
    syncEmployeesStateFromPayload(res.data || {});
    return res;
  }

  async function deleteEmployeeFromState(empId, currentUser) {
    var targetId = String(empId || '').trim();
    if (!targetId) return { success: false, message: 'معرّف الموظف غير صالح.' };

    var prevItems = (state.employees && Array.isArray(state.employees.items)) ? state.employees.items.slice() : [];
    var nextItems = prevItems.filter(function (emp) { return emp && emp.id !== targetId; });

    setEmployeesState({
      items: nextItems,
      lastUpdatedAt: new Date().toISOString()
    });

    if (root.RGApi && root.RGApi.applyOptimisticMutation) {
      root.RGApi.applyOptimisticMutation('deleteEmployee', { employeeId: targetId }, currentUser);
    }

    try {
      var res = await root.RGApi.callApi('deleteEmployee', {
        employeeId: targetId,
        _keepOptimisticCache: true
      });
      if (!res || !res.success) {
        setEmployeesState({ items: prevItems });
        if (root.RGApi && root.RGApi.invalidateScopes) {
          root.RGApi.invalidateScopes(['employees']);
        }
        return res || { success: false, message: 'تعذر حذف الموظف.' };
      }
      if (res.data && Array.isArray(res.data.items)) {
        syncEmployeesStateFromPayload(res.data);
      }
      if (root.RGApi && root.RGApi.invalidateScopes) {
        root.RGApi.invalidateScopes(['employees', 'reservations', 'problems', 'dashboard', 'activity', 'reports']);
      }
      refreshNotifications({ silent: true }).catch(function () {});
      return res;
    } catch (err) {
      setEmployeesState({ items: prevItems });
      return { success: false, message: (err && err.message) || 'تعذر الاتصال بالخادم أثناء حذف الموظف.' };
    }
  }

  async function toggleEmployeeStatusInState(empId, nextStatus, currentUser, opts) {
    var targetId = String(empId || '').trim();
    if (!targetId) return { success: false, message: 'معرّف الموظف غير صالح.' };

    var prevItems = (state.employees && Array.isArray(state.employees.items)) ? state.employees.items.slice() : [];
    var existingEmp = prevItems.find(function (emp) { return emp && emp.id === targetId; }) || null;
    var expectedUpdatedAt = (opts && opts.expectedUpdatedAt) || (existingEmp && existingEmp.updatedAt) || '';

    try {
      var res = await root.RGApi.callApi('disableEmployee', {
        employeeId: targetId,
        status: nextStatus,
        expectedUpdatedAt: expectedUpdatedAt,
        _spamChecked: Boolean(opts && opts._spamChecked)
      });
      if (!res || !res.success) {
        if (res && res.error === 'CONFLICT_STALE_DATA' && res.data && res.data.serverRecord) {
          upsertEmployeeInState(res.data.serverRecord);
        } else {
          setEmployeesState({ items: prevItems });
        }
        return res || { success: false, message: 'تعذر تحديث حالة الموظف.' };
      }
      if (res.data && res.data.id) {
        upsertEmployeeInState(res.data);
      } else {
        var nowIso = new Date().toISOString();
        setEmployeesState({
          items: prevItems.map(function (emp) {
            return (emp && emp.id === targetId) ? Object.assign({}, emp, { status: nextStatus, updatedAt: nowIso }) : emp;
          }),
          lastUpdatedAt: nowIso
        });
      }
      if (root.RGApi && root.RGApi.invalidateScopes) {
        root.RGApi.invalidateScopes(['employees', 'dashboard', 'reports']);
      }
      return res;
    } catch (err) {
      setEmployeesState({ items: prevItems });
      return { success: false, message: (err && err.message) || 'تعذر الاتصال بالخادم أثناء تحديث حالة الموظف.' };
    }
  }

  function upsertEmployeeInState(employeeObj) {
    if (!employeeObj || typeof employeeObj !== 'object' || !employeeObj.id) return getEmployeesState();
    var prevItems = (state.employees && Array.isArray(state.employees.items)) ? state.employees.items.slice() : [];
    var foundIdx = prevItems.findIndex(function (emp) { return emp && emp.id === employeeObj.id; });
    var nextItems = prevItems.slice();
    if (foundIdx >= 0) {
      nextItems[foundIdx] = Object.assign({}, prevItems[foundIdx], employeeObj);
    } else {
      nextItems.push(employeeObj);
    }
    if (root.RGCrmCore && typeof root.RGCrmCore.dedupeEmployeesList === 'function') {
      nextItems = root.RGCrmCore.dedupeEmployeesList(nextItems);
    }
    return setEmployeesState({
      items: nextItems,
      loaded: true,
      error: '',
      lastUpdatedAt: new Date().toISOString()
    });
  }

  function removeEmployeeLocal(empId) {
    var targetId = String(empId || '').trim();
    if (!targetId) return getEmployeesState();
    var prevItems = (state.employees && Array.isArray(state.employees.items)) ? state.employees.items.slice() : [];
    var nextItems = prevItems.filter(function (emp) { return emp && emp.id !== targetId; });
    return setEmployeesState({
      items: nextItems,
      lastUpdatedAt: new Date().toISOString()
    });
  }

  function computeFingerprintSafe(data) {
    if (root.RGCrmCore && root.RGCrmCore.computeDataFingerprint) {
      return root.RGCrmCore.computeDataFingerprint(data);
    }
    return '';
  }

  var uiActionSpamState = { timestamps: [], signatures: {} };

  function checkActionSpam(action, signature, opts) {
    var act = String(action || '').trim();
    if (!act || !root.RGCrmCore || typeof root.RGCrmCore.evaluateSpamGuard !== 'function') {
      return { allowed: true, reason: '', waitMs: 0 };
    }
    var o = opts || {};
    var sig = String(signature || act);
    var res = root.RGCrmCore.evaluateSpamGuard(uiActionSpamState, act, sig, {
      duplicateWindowMs: o.duplicateWindowMs || 1200,
      burstWindowMs: o.burstWindowMs || 10000,
      maxBurst: o.maxBurst || 25
    });
    if (!res.allowed && !o.silentToast) {
      toast(res.message || 'تم إرسال نفس العملية قبل لحظات، تم منع التكرار التلقائي (مانع Spam).', true);
    }
    return res;
  }

  function withActionLock(btnEl, lockKey, fn, opts) {
    var o = opts || {};
    var key = String(lockKey || '');
    if (key && activeActionLocks[key]) {
      if (o.spamAction && !o.silentToast) {
        toast('جاري تنفيذ العملية بالفعل، تم منع التكرار (مانع Spam).', true);
      }
      return activeActionLocks[key];
    }
    if (o.spamAction) {
      var spRes = checkActionSpam(o.spamAction, o.spamSig || key || o.spamAction, o.spamOpts);
      if (!spRes.allowed) {
        return Promise.resolve({
          success: false,
          spamBlocked: true,
          waitMs: spRes.waitMs || 1200,
          message: spRes.message || 'تم منع التكرار التلقائي (مانع Spam).'
        });
      }
    }
    var uiv = root.RGUiverse;
    var canAnimateSend = Boolean(
      uiv &&
      btnEl &&
      btnEl.nodeType === 1 &&
      !btnEl.classList.contains('rg-pull-mini-car-btn') &&
      btnEl.id !== 'res-pull-btn' &&
      btnEl.id !== 'btn-sync-now' &&
      btnEl.id !== 'dev-cc-sync-pull' &&
      typeof uiv.isEligibleSendButton === 'function' &&
      uiv.isEligibleSendButton(btnEl)
    );
    var preMutSeq = (root.RGApi && typeof root.RGApi.getMutationSeq === 'function')
      ? root.RGApi.getMutationSeq()
      : 0;
    var prevDisabled = btnEl ? Boolean(btnEl.disabled) : false;
    if (canAnimateSend) {
      uiv.setSendState(btnEl, 'loading');
    } else if (btnEl) {
      btnEl.disabled = true;
      btnEl.setAttribute('aria-busy', 'true');
    }
    var actionFailed = false;
    var p = Promise.resolve().then(fn).then(function (res) {
      if (canAnimateSend && btnEl && btnEl.isConnected !== false) {
        var mutOutcome = (root.RGApi && typeof root.RGApi.getLastMutationOutcome === 'function')
          ? root.RGApi.getLastMutationOutcome(preMutSeq)
          : null;
        if (res && typeof res === 'object' && res.success === false) {
          uiv.setSendState(btnEl, 'error');
        } else if (res && typeof res === 'object' && res.success === true) {
          uiv.setSendState(btnEl, 'sent');
        } else if (mutOutcome) {
          uiv.setSendState(btnEl, mutOutcome.success ? 'sent' : 'error');
        } else {
          uiv.setSendState(btnEl, 'idle');
        }
      }
      return res;
    }, function (err) {
      actionFailed = true;
      if (canAnimateSend && btnEl && btnEl.isConnected !== false) {
        uiv.setSendState(btnEl, 'error');
      }
      throw err;
    }).finally(function () {
      if (key) delete activeActionLocks[key];
      if (!canAnimateSend && btnEl && btnEl.isConnected !== false) {
        btnEl.disabled = prevDisabled;
        btnEl.removeAttribute('aria-busy');
      } else if (canAnimateSend && !actionFailed && btnEl && btnEl.isConnected !== false && btnEl.dataset.uivState === 'loading') {
        uiv.setSendState(btnEl, 'idle');
      }
    });
    if (key) activeActionLocks[key] = p;
    return p;
  }

  function isActionLocked(lockKey) {
    var key = String(lockKey || '');
    return Boolean(key && activeActionLocks[key]);
  }

  function getRoleUiDefaults() {
    if (root.RGCrmCore && root.RGCrmCore.normalizeRoleUiDefaults) {
      state.roleUiDefaults = root.RGCrmCore.normalizeRoleUiDefaults(state.roleUiDefaults);
    }
    return state.roleUiDefaults || {};
  }

  function setRoleUiDefaults(rawDefaults) {
    state.roleUiDefaults = (root.RGCrmCore && root.RGCrmCore.normalizeRoleUiDefaults)
      ? root.RGCrmCore.normalizeRoleUiDefaults(rawDefaults)
      : (rawDefaults && typeof rawDefaults === 'object' ? rawDefaults : {});
    applyUiSimplification(state.uiSimplification, true);
    return state.roleUiDefaults;
  }

  function getStatsControlConfig() {
    if (root.RGCrmCore && root.RGCrmCore.normalizeStatsControlConfig) {
      state.statsControlConfig = root.RGCrmCore.normalizeStatsControlConfig(state.statsControlConfig);
    }
    return state.statsControlConfig || { excludedFromStatsEmployeeIds: [] };
  }

  function setStatsControlConfig(rawCfg) {
    state.statsControlConfig = (root.RGCrmCore && root.RGCrmCore.normalizeStatsControlConfig)
      ? root.RGCrmCore.normalizeStatsControlConfig(rawCfg)
      : (rawCfg && typeof rawCfg === 'object' ? rawCfg : { excludedFromStatsEmployeeIds: [] });
    return state.statsControlConfig;
  }

  function getCallWrapupShortcutsConfig() {
    if (root.RGCrmCore && root.RGCrmCore.normalizeCallWrapupShortcutsConfig) {
      state.callWrapupShortcutsConfig = root.RGCrmCore.normalizeCallWrapupShortcutsConfig(state.callWrapupShortcutsConfig);
      return state.callWrapupShortcutsConfig;
    }
    return state.callWrapupShortcutsConfig || { items: [], customized: false, updatedAt: '', updatedBy: '' };
  }

  function getActiveCallWrapupShortcuts() {
    var cfg = getCallWrapupShortcutsConfig();
    return Array.isArray(cfg.items) ? cfg.items : [];
  }

  function setCallWrapupShortcutsConfig(rawCfg) {
    state.callWrapupShortcutsConfig = (root.RGCrmCore && root.RGCrmCore.normalizeCallWrapupShortcutsConfig)
      ? root.RGCrmCore.normalizeCallWrapupShortcutsConfig(rawCfg)
      : (rawCfg && typeof rawCfg === 'object' ? rawCfg : { items: [], customized: false, updatedAt: '', updatedBy: '' });
    if (document.getElementById('rg-call-wrapup-bar') && lastOpenCallInfo) {
      openCallWrapUpBar(lastOpenCallInfo);
    }
    return state.callWrapupShortcutsConfig;
  }

  function getCustomerNotesConfig() {
    if (root.RGCrmCore && root.RGCrmCore.normalizeCustomerNotesConfig) {
      state.customerNotesConfig = root.RGCrmCore.normalizeCustomerNotesConfig(state.customerNotesConfig || {});
      return state.customerNotesConfig;
    }
    return state.customerNotesConfig || {};
  }

  function setCustomerNotesConfig(rawCfg) {
    state.customerNotesConfig = (root.RGCrmCore && root.RGCrmCore.normalizeCustomerNotesConfig)
      ? root.RGCrmCore.normalizeCustomerNotesConfig(rawCfg || {})
      : (rawCfg && typeof rawCfg === 'object' ? rawCfg : {});
    try {
      document.dispatchEvent(new CustomEvent('rg:customernoteschange', { detail: { config: state.customerNotesConfig } }));
    } catch (_eCn) {}
    return state.customerNotesConfig;
  }

  function getCustomerNoteStatuses() {
    if (Array.isArray(state.customerNoteStatuses) && state.customerNoteStatuses.length) {
      return state.customerNoteStatuses.slice();
    }
    if (root.RGCrmCore && Array.isArray(root.RGCrmCore.CUSTOMER_NOTE_DEFAULT_STATUSES)) {
      return root.RGCrmCore.CUSTOMER_NOTE_DEFAULT_STATUSES.map(function (st) {
        return root.RGCrmCore.normalizeCustomerNoteStatusRecord ? root.RGCrmCore.normalizeCustomerNoteStatusRecord(st) : Object.assign({}, st);
      });
    }
    return [];
  }

  function setCustomerNoteStatuses(rawList) {
    if (!Array.isArray(rawList)) return getCustomerNoteStatuses();
    state.customerNoteStatuses = rawList.map(function (st) {
      return (root.RGCrmCore && root.RGCrmCore.normalizeCustomerNoteStatusRecord)
        ? root.RGCrmCore.normalizeCustomerNoteStatusRecord(st)
        : Object.assign({}, st);
    });
    try {
      document.dispatchEvent(new CustomEvent('rg:customernoteschange', { detail: { statuses: state.customerNoteStatuses } }));
    } catch (_eCns) {}
    return state.customerNoteStatuses.slice();
  }

  function getActiveUiContext() {
    var activeDefaults = (state.previewSession && state.previewSession.draftRoleUiDefaults)
      ? state.previewSession.draftRoleUiDefaults
      : state.roleUiDefaults;
    return {
      roleUiDefaults: activeDefaults || {},
      uiSimplification: normalizeUiSimpFallback(state.uiSimplification)
    };
  }

  function getEffectiveRoleUiResolution(userOverride) {
    var u = userOverride || (root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null);
    var baseUi = normalizeUiSimpFallback(state.uiSimplification);
    var activeDefaults = (state.previewSession && state.previewSession.draftRoleUiDefaults)
      ? state.previewSession.draftRoleUiDefaults
      : state.roleUiDefaults;
    if (u && root.RGCrmCore && root.RGCrmCore.resolveRoleUiDefaultsForUser) {
      return root.RGCrmCore.resolveRoleUiDefaultsForUser(u, activeDefaults, baseUi);
    }
    return {
      role: (u && u.role) || 'agent',
      hasRoleOverride: false,
      forceForRole: false,
      uiSimplification: baseUi,
      visibleCols: (root.RGCrmCore && root.RGCrmCore.DEFAULT_RESERVATIONS_VISIBLE_COLS)
        ? root.RGCrmCore.DEFAULT_RESERVATIONS_VISIBLE_COLS.slice()
        : ['reservationNumber', 'customerName', 'carName', 'startDate', 'totalAmount', 'originalStatusAr', 'internalStatus']
    };
  }

  function getUiSimplification() {
    var resolved = getEffectiveRoleUiResolution();
    return Object.assign({}, normalizeUiSimpFallback(resolved && resolved.uiSimplification ? resolved.uiSimplification : state.uiSimplification));
  }

  function applyUiSimplification(rawCfg, skipPersist) {
    var cfg = normalizeUiSimpFallback(rawCfg || state.uiSimplification);
    state.uiSimplification = cfg;
    if (!skipPersist) {
      try {
        localStorage.setItem(UI_SIMP_STORAGE_KEY, JSON.stringify(cfg));
      } catch (_e) {}
    }
    var resolved = getEffectiveRoleUiResolution();
    var effectiveCfg = normalizeUiSimpFallback(resolved && resolved.uiSimplification ? resolved.uiSimplification : cfg);
    var html = document.documentElement;
    if (html && html.classList) {
      var opts = (root.RGCrmCore && Array.isArray(root.RGCrmCore.UI_SIMPLIFICATION_OPTIONS))
        ? root.RGCrmCore.UI_SIMPLIFICATION_OPTIONS
        : [
            { key: 'hideSecondaryCarMeta', cssClass: 'rg-ui-hide-car-meta' },
            { key: 'hideCustomerContactExtras', cssClass: 'rg-ui-hide-customer-extra' },
            { key: 'hideFinancialBreakdown', cssClass: 'rg-ui-hide-finance' },
            { key: 'hideDrawerCharts', cssClass: 'rg-ui-hide-drawer-charts' },
            { key: 'hideDashboardRadar', cssClass: 'rg-ui-hide-dash-radar' },
            { key: 'hideDashboardHeatmap', cssClass: 'rg-ui-hide-dash-heatmap' }
          ];
      opts.forEach(function (item) {
        if (item && item.cssClass) {
          html.classList.toggle(item.cssClass, Boolean(effectiveCfg[item.key]));
        }
      });
    }
    return effectiveCfg;
  }

  function getLayoutPrefs(user) {
    var u = user || (root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null);
    if (!state.layoutPrefs || !Array.isArray(state.layoutPrefs.navOrder) || state.layoutPrefs.navOrder.length === 0) {
      state.layoutPrefs = loadLayoutPrefs(u);
    } else {
      state.layoutPrefs = normalizeLayoutPrefsFallback(state.layoutPrefs);
    }
    return Object.assign({}, state.layoutPrefs, {
      navOrder: state.layoutPrefs.navOrder.slice(),
      hiddenRoutes: state.layoutPrefs.hiddenRoutes.slice(),
      dashOrder: state.layoutPrefs.dashOrder.slice(),
      dashHidden: state.layoutPrefs.dashHidden.slice()
    });
  }

  function getTimeFormat() {
    if (root.RGCrmCore && root.RGCrmCore.normalizeTimeFormat) {
      return root.RGCrmCore.normalizeTimeFormat(state.prefs.timeFormat);
    }
    return state.prefs.timeFormat === '12h' ? '12h' : '24h';
  }

  function getSidebarPosition() {
    if (root.RGCrmCore && root.RGCrmCore.normalizeSidebarPosition) {
      return root.RGCrmCore.normalizeSidebarPosition(state.prefs.sidebarPosition);
    }
    return (state.prefs.sidebarPosition === 'top' || state.prefs.sidebarPosition === 'bottom') ? state.prefs.sidebarPosition : 'side';
  }

  function getTimezoneMode() {
    if (root.RGCrmCore && root.RGCrmCore.normalizeTimezoneMode) {
      return root.RGCrmCore.normalizeTimezoneMode(state.prefs.timezoneMode);
    }
    return (state.prefs.timezoneMode === 'sa' || state.prefs.timezoneMode === 'eg') ? state.prefs.timezoneMode : 'both';
  }

  function getReservationsDisplayMode() {
    if (root.RGCrmCore && root.RGCrmCore.normalizeReservationsDisplayMode) {
      return root.RGCrmCore.normalizeReservationsDisplayMode(state.prefs.reservationsDisplayMode);
    }
    return state.prefs.reservationsDisplayMode === 'calendar' ? 'calendar' : 'table';
  }

  function getCalendarGranularity() {
    if (root.RGCrmCore && root.RGCrmCore.normalizeCalendarGranularity) {
      return root.RGCrmCore.normalizeCalendarGranularity(state.prefs.calendarGranularity);
    }
    return (state.prefs.calendarGranularity === 'day' || state.prefs.calendarGranularity === 'month') ? state.prefs.calendarGranularity : 'week';
  }

  function formatTimePref(val, langOverride) {
    if (val === null || val === undefined || val === '') return '';
    var lang = langOverride || state.prefs.lang || 'ar';
    var tf = getTimeFormat();
    if (root.RGCrmCore && root.RGCrmCore.formatTimePreference) {
      return root.RGCrmCore.formatTimePreference(val, tf, lang) || String(val);
    }
    return String(val);
  }

  function formatDateTimePref(val, langOverride) {
    if (val === null || val === undefined || val === '') return '';
    var lang = langOverride || state.prefs.lang || 'ar';
    var tf = getTimeFormat();
    if (root.RGCrmCore && root.RGCrmCore.formatDateTimePreference) {
      return root.RGCrmCore.formatDateTimePreference(val, tf, lang) || String(val);
    }
    if (root.RGCrmCore && root.RGCrmCore.formatDisplayDateTime) {
      return root.RGCrmCore.formatDisplayDateTime(val) || String(val);
    }
    return String(val).replace('T', ' ').substring(0, 16);
  }

  function hydrateLayoutPrefsFromServer(raw, user) {
    var u = user || (root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null);
    var localUserLayout = loadLayoutPrefs(u);
    var localUserPrefs = loadPerUserPrefs(u);
    var norm = normalizeLayoutPrefsFallback(raw || localUserLayout);

    if (u && u.id) {
      var nextTime = (raw && (raw.timeFormat === '12h' || raw.timeFormat === '24h'))
        ? raw.timeFormat
        : ((localUserPrefs.timeFormat === '12h' || localUserPrefs.timeFormat === '24h') ? localUserPrefs.timeFormat : norm.timeFormat);
      var nextPos = (raw && (raw.sidebarPosition === 'side' || raw.sidebarPosition === 'top' || raw.sidebarPosition === 'bottom'))
        ? raw.sidebarPosition
        : ((localUserPrefs.sidebarPosition === 'side' || localUserPrefs.sidebarPosition === 'top' || localUserPrefs.sidebarPosition === 'bottom') ? localUserPrefs.sidebarPosition : norm.sidebarPosition);
      var nextTz = (raw && (raw.timezoneMode === 'both' || raw.timezoneMode === 'sa' || raw.timezoneMode === 'eg'))
        ? raw.timezoneMode
        : ((localUserPrefs.timezoneMode === 'both' || localUserPrefs.timezoneMode === 'sa' || localUserPrefs.timezoneMode === 'eg') ? localUserPrefs.timezoneMode : norm.timezoneMode);
      var nextTheme = (raw && (raw.theme === 'dark' || raw.theme === 'light'))
        ? raw.theme
        : ((localUserPrefs.theme === 'dark' || localUserPrefs.theme === 'light') ? localUserPrefs.theme : getDefaultSystemTheme());
      var nextLang = (raw && (raw.lang === 'ar' || raw.lang === 'en'))
        ? raw.lang
        : ((localUserPrefs.lang === 'ar' || localUserPrefs.lang === 'en') ? localUserPrefs.lang : 'ar');
      var nextCollapsed = (raw && typeof raw === 'object' && raw.sidebarCollapsed !== undefined)
        ? Boolean(raw.sidebarCollapsed)
        : Boolean(localUserPrefs.sidebarCollapsed || localUserLayout.sidebarCollapsed);

      var nextResView = (raw && (raw.reservationsDisplayMode === 'table' || raw.reservationsDisplayMode === 'calendar'))
        ? raw.reservationsDisplayMode
        : ((localUserPrefs.reservationsDisplayMode === 'table' || localUserPrefs.reservationsDisplayMode === 'calendar') ? localUserPrefs.reservationsDisplayMode : norm.reservationsDisplayMode);
      var nextCalGran = (raw && (raw.calendarGranularity === 'week' || raw.calendarGranularity === 'day' || raw.calendarGranularity === 'month'))
        ? raw.calendarGranularity
        : ((localUserPrefs.calendarGranularity === 'week' || localUserPrefs.calendarGranularity === 'day' || localUserPrefs.calendarGranularity === 'month') ? localUserPrefs.calendarGranularity : norm.calendarGranularity);

      state.prefs.timeFormat = nextTime;
      state.prefs.sidebarPosition = nextPos;
      state.prefs.timezoneMode = nextTz;
      state.prefs.reservationsDisplayMode = nextResView;
      state.prefs.calendarGranularity = nextCalGran;
      state.prefs.theme = nextTheme;
      state.prefs.lang = nextLang;
      state.prefs.sidebarCollapsed = nextCollapsed;
      if (raw && raw.reduceAnimations !== undefined) {
        state.prefs.reduceAnimations = Boolean(raw.reduceAnimations);
      } else if (localUserPrefs.reduceAnimations !== undefined) {
        state.prefs.reduceAnimations = Boolean(localUserPrefs.reduceAnimations);
      }
      savePrefs(u);
      applyThemeAndLang();
      syncThemeButtonsUI();
    } else if (raw && typeof raw === 'object') {
      if (raw.timeFormat === '12h' || raw.timeFormat === '24h') state.prefs.timeFormat = raw.timeFormat;
      if (raw.sidebarPosition === 'side' || raw.sidebarPosition === 'top' || raw.sidebarPosition === 'bottom') state.prefs.sidebarPosition = raw.sidebarPosition;
      if (raw.timezoneMode === 'both' || raw.timezoneMode === 'sa' || raw.timezoneMode === 'eg') state.prefs.timezoneMode = raw.timezoneMode;
      if (raw.reservationsDisplayMode === 'table' || raw.reservationsDisplayMode === 'calendar') state.prefs.reservationsDisplayMode = raw.reservationsDisplayMode;
      if (raw.calendarGranularity === 'week' || raw.calendarGranularity === 'day' || raw.calendarGranularity === 'month') state.prefs.calendarGranularity = raw.calendarGranularity;
      if (raw.theme === 'dark' || raw.theme === 'light') state.prefs.theme = raw.theme;
      if (raw.lang === 'ar' || raw.lang === 'en') state.prefs.lang = raw.lang;
      if (raw.sidebarCollapsed !== undefined) state.prefs.sidebarCollapsed = Boolean(raw.sidebarCollapsed);
      if (raw.reduceAnimations !== undefined) state.prefs.reduceAnimations = Boolean(raw.reduceAnimations);
      savePrefs(null);
      applyThemeAndLang();
      syncThemeButtonsUI();
    }

    norm.timeFormat = getTimeFormat();
    norm.sidebarPosition = getSidebarPosition();
    norm.timezoneMode = getTimezoneMode();
    norm.reservationsDisplayMode = getReservationsDisplayMode();
    norm.calendarGranularity = getCalendarGranularity();
    norm.theme = state.prefs.theme === 'dark' ? 'dark' : 'light';
    norm.lang = state.prefs.lang === 'en' ? 'en' : 'ar';
    norm.sidebarCollapsed = Boolean(state.prefs.sidebarCollapsed);
    state.layoutPrefs = norm;
    try {
      localStorage.setItem(getLayoutStorageKey(u), JSON.stringify(norm));
    } catch (_e) {}
    return norm;
  }

  var saveLayoutPrefsTimer = null;
  async function saveLayoutPrefs(patch, opts) {
    var o = opts || {};
    var u = root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null;
    var cur = getLayoutPrefs(u);
    var merged = Object.assign({}, cur, patch || {});
    if (merged.timeFormat === undefined) merged.timeFormat = getTimeFormat();
    if (merged.sidebarPosition === undefined) merged.sidebarPosition = getSidebarPosition();
    if (merged.timezoneMode === undefined) merged.timezoneMode = getTimezoneMode();
    if (merged.reservationsDisplayMode === undefined) merged.reservationsDisplayMode = getReservationsDisplayMode();
    if (merged.calendarGranularity === undefined) merged.calendarGranularity = getCalendarGranularity();
    if (merged.theme === undefined) merged.theme = state.prefs.theme === 'dark' ? 'dark' : 'light';
    if (merged.lang === undefined) merged.lang = state.prefs.lang === 'en' ? 'en' : 'ar';
    if (merged.sidebarCollapsed === undefined) merged.sidebarCollapsed = Boolean(state.prefs.sidebarCollapsed);
    var next = normalizeLayoutPrefsFallback(merged);
    state.layoutPrefs = next;
    try {
      localStorage.setItem(getLayoutStorageKey(u), JSON.stringify(next));
      if (!u || !u.id) {
        localStorage.setItem(LAYOUT_PREFS_STORAGE_KEY, JSON.stringify(next));
      }
    } catch (_e) {}

    if (o.reRenderNav !== false && u) {
      refreshSidebarNavDom(u);
    }
    if (o.persist !== false && root.RGApi && root.RGApi.callApi && u) {
      if (o.immediate) {
        if (saveLayoutPrefsTimer) { clearTimeout(saveLayoutPrefsTimer); saveLayoutPrefsTimer = null; }
        try { await root.RGApi.callApi('saveUserLayoutPrefs', next); } catch (_err) {}
      } else {
        if (saveLayoutPrefsTimer) clearTimeout(saveLayoutPrefsTimer);
        saveLayoutPrefsTimer = setTimeout(function () {
          saveLayoutPrefsTimer = null;
          root.RGApi.callApi('saveUserLayoutPrefs', Object.assign({}, state.layoutPrefs || next, { _spamChecked: true })).catch(function () {});
        }, 200);
      }
    }
    return next;
  }

  async function setPersonalPreferences(patch, opts) {
    var p = patch && typeof patch === 'object' ? patch : {};
    var o = opts || {};
    var prevTime = getTimeFormat();
    var prevPos = getSidebarPosition();
    var prevTz = getTimezoneMode();
    var prevResView = getReservationsDisplayMode();
    var prevCalGran = getCalendarGranularity();
    var prevLang = state.prefs.lang;
    var prevTheme = state.prefs.theme;

    if (p.timeFormat !== undefined) {
      state.prefs.timeFormat = (root.RGCrmCore && root.RGCrmCore.normalizeTimeFormat)
        ? root.RGCrmCore.normalizeTimeFormat(p.timeFormat)
        : (p.timeFormat === '12h' ? '12h' : '24h');
    }
    if (p.sidebarPosition !== undefined) {
      state.prefs.sidebarPosition = (root.RGCrmCore && root.RGCrmCore.normalizeSidebarPosition)
        ? root.RGCrmCore.normalizeSidebarPosition(p.sidebarPosition)
        : ((p.sidebarPosition === 'top' || p.sidebarPosition === 'bottom') ? p.sidebarPosition : 'side');
    }
    if (p.timezoneMode !== undefined) {
      state.prefs.timezoneMode = (root.RGCrmCore && root.RGCrmCore.normalizeTimezoneMode)
        ? root.RGCrmCore.normalizeTimezoneMode(p.timezoneMode)
        : ((p.timezoneMode === 'sa' || p.timezoneMode === 'eg') ? p.timezoneMode : 'both');
    }
    if (p.reservationsDisplayMode !== undefined) {
      state.prefs.reservationsDisplayMode = (root.RGCrmCore && root.RGCrmCore.normalizeReservationsDisplayMode)
        ? root.RGCrmCore.normalizeReservationsDisplayMode(p.reservationsDisplayMode)
        : (p.reservationsDisplayMode === 'calendar' ? 'calendar' : 'table');
    }
    if (p.calendarGranularity !== undefined) {
      state.prefs.calendarGranularity = (root.RGCrmCore && root.RGCrmCore.normalizeCalendarGranularity)
        ? root.RGCrmCore.normalizeCalendarGranularity(p.calendarGranularity)
        : ((p.calendarGranularity === 'day' || p.calendarGranularity === 'month') ? p.calendarGranularity : 'week');
    }
    if (p.theme === 'dark' || p.theme === 'light') {
      state.prefs.theme = p.theme;
    }
    if (p.lang === 'ar' || p.lang === 'en') {
      state.prefs.lang = p.lang;
    }
    if (p.sidebarCollapsed !== undefined) {
      state.prefs.sidebarCollapsed = Boolean(p.sidebarCollapsed);
    }
    if (p.reduceAnimations !== undefined) {
      state.prefs.reduceAnimations = Boolean(p.reduceAnimations);
    }

    var nextTime = getTimeFormat();
    var nextPos = getSidebarPosition();
    var nextTz = getTimezoneMode();
    var nextResView = getReservationsDisplayMode();
    var nextCalGran = getCalendarGranularity();
    var nextTheme = state.prefs.theme === 'dark' ? 'dark' : 'light';
    var nextLang = state.prefs.lang === 'en' ? 'en' : 'ar';

    savePrefs();
    applyThemeAndLang();
    syncThemeButtonsUI();

    if (prevTheme !== nextTheme) {
      var ctxTheme = buildAppCtx();
      if (root.RGDashboard && typeof root.RGDashboard.refreshTheme === 'function') {
        try { root.RGDashboard.refreshTheme(ctxTheme); } catch (_e) {}
      }
      if (root.RGReports && typeof root.RGReports.refreshTheme === 'function') {
        try { root.RGReports.refreshTheme(ctxTheme); } catch (_e2) {}
      }
      try {
        document.dispatchEvent(new CustomEvent('rg:themechange', { detail: { theme: nextTheme } }));
      } catch (_e3) {}
    }

    if (nextPos !== 'side') {
      var sb = document.getElementById('app-sidebar');
      var ov = document.getElementById('sidebar-overlay');
      if (sb) sb.classList.remove('mobile-open');
      if (ov) ov.classList.remove('active');
    }
    if (prevPos !== nextPos) {
      closeProfileMenu();
    }

    try {
      document.dispatchEvent(new CustomEvent('rg:personalprefschange', {
        detail: {
          timeFormat: nextTime,
          sidebarPosition: nextPos,
          timezoneMode: nextTz,
          reservationsDisplayMode: nextResView,
          calendarGranularity: nextCalGran,
          theme: nextTheme,
          lang: nextLang
        }
      }));
    } catch (_evErr) {}

    var curUser = root.RGAuth && root.RGAuth.getUser && root.RGAuth.getUser();
    var wasPersonalModalOpen = Boolean(document.getElementById('personal-settings-modal'));
    if (o.reRender !== false && curUser) {
      if (prevLang !== nextLang) {
        renderAppShell(curUser);
        if (wasPersonalModalOpen) {
          openPersonalAccountSettingsModal();
        }
        renderRoute().catch(function () {});
      } else if (prevTime !== nextTime || prevTz !== nextTz || ((prevResView !== nextResView || prevCalGran !== nextCalGran) && state.route === 'reservations' && !o.skipRouteRerender)) {
        renderRoute().catch(function () {});
      }
    }

    if (o.persist !== false) {
      saveLayoutPrefs({
        timeFormat: nextTime,
        sidebarPosition: nextPos,
        timezoneMode: nextTz,
        reservationsDisplayMode: nextResView,
        calendarGranularity: nextCalGran,
        theme: nextTheme,
        lang: nextLang,
        sidebarCollapsed: Boolean(state.prefs.sidebarCollapsed)
      }, { reRenderNav: false, persist: true }).catch(function () {});
    }
    return {
      timeFormat: nextTime,
      sidebarPosition: nextPos,
      timezoneMode: nextTz,
      reservationsDisplayMode: nextResView,
      calendarGranularity: nextCalGran,
      theme: nextTheme,
      lang: nextLang
    };
  }

  function canManageAnnouncements(user) {
    var u = user || (root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null);
    if (!u) return false;
    if (root.RGCrmCore && root.RGCrmCore.isPrivilegedRole && root.RGCrmCore.isPrivilegedRole(u)) return true;
    return u.role === 'supervisor' || u.role === 'general_manager' || u.role === 'developer';
  }

  function getHandoverSettings() {
    state.handoverSettings = normalizeHandoverSettingsSafe(state.handoverSettings);
    return Object.assign({}, state.handoverSettings);
  }

  function setHandoverSettings(raw) {
    state.handoverSettings = normalizeHandoverSettingsSafe(raw);
    return Object.assign({}, state.handoverSettings);
  }

  function getAnnouncements() {
    return Array.isArray(state.announcements) ? state.announcements.slice() : [];
  }

  function setAnnouncements(items) {
    state.announcements = Array.isArray(items) ? items.slice() : [];
    lastFingerprints.announcements = computeFingerprintSafe(state.announcements);
    renderShiftAnnouncementBanner();
    return state.announcements.slice();
  }

  function getActiveLocks() {
    var nowMs = Date.now();
    state.activeLocks = (Array.isArray(state.activeLocks) ? state.activeLocks : []).filter(function (lk) {
      if (!lk || !lk.reservationId) return false;
      var expMs = lk.expiresAt ? Date.parse(lk.expiresAt) : 0;
      return !expMs || expMs > nowMs;
    });
    return state.activeLocks.slice();
  }

  function setActiveLocks(items) {
    state.activeLocks = Array.isArray(items) ? items.slice() : [];
    lastFingerprints.locks = computeFingerprintSafe(state.activeLocks);
    return getActiveLocks();
  }

  function downloadIcsFile(filename, icsContent) {
    var safeName = String(filename || 'rental-gate-calendar.ics').replace(/[^a-zA-Z0-9._-]+/g, '-');
    if (!/\.ics$/i.test(safeName)) safeName += '.ics';
    var blob = new Blob([String(icsContent || '')], { type: 'text/calendar;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = safeName;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      if (a.parentNode) a.parentNode.removeChild(a);
      URL.revokeObjectURL(url);
    }, 500);
  }

  function isStandalonePwa() {
    try {
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
      if (window.navigator && window.navigator.standalone === true) return true;
    } catch (_e) {}
    return false;
  }

  function isIosDevice() {
    try {
      return /iPhone|iPad|iPod/i.test(navigator.userAgent || '');
    } catch (_e) {
      return false;
    }
  }

  function openPwaInstallGuideModal() {
    var modalRoot = document.getElementById('modal-root');
    if (!modalRoot) return;
    var isEn = state.prefs.lang === 'en';
    var ios = isIosDevice();
    modalRoot.innerHTML =
      '<div class="modal-backdrop" id="rg-pwa-guide-modal" role="dialog" aria-modal="true" aria-labelledby="rg-pwa-guide-title">' +
        '<div class="modal-panel" style="max-width:480px;">' +
          '<div class="modal-header">' +
            '<div><h3 class="modal-title" id="rg-pwa-guide-title">' + (isEn ? 'Install RENTAL GATE CRM App' : 'تثبيت تطبيق RENTAL GATE CRM') + '</h3>' +
            '<p class="section-subtitle">' + (isEn ? 'Use offline caching, fast launch, and home-screen access.' : 'استفد من العمل دون اتصال والوصول السريع من الشاشة الرئيسية.') + '</p></div>' +
            '<button type="button" class="btn btn-sm" data-modal-close id="rg-pwa-guide-close">' + (isEn ? 'Close' : 'إغلاق') + '</button>' +
          '</div>' +
          '<div class="glass-subcard" style="padding:14px;display:flex;flex-direction:column;gap:10px;font-size:13px;line-height:1.65;">' +
            (ios
              ? ('<div><strong>' + (isEn ? 'iPhone / iPad (Safari):' : 'أجهزة iPhone وiPad (Safari):') + '</strong></div>' +
                 '<ol style="margin:0;padding-inline-start:20px;display:flex;flex-direction:column;gap:6px;">' +
                   '<li>' + (isEn ? 'Tap the Share button at the bottom bar of Safari.' : 'اضغط على أيقونة المشاركة (Share) أسفل متصفح Safari.') + '</li>' +
                   '<li>' + (isEn ? 'Select "Add to Home Screen".' : 'اختر "إضافة إلى الصفحة الرئيسية" (Add to Home Screen).') + '</li>' +
                   '<li>' + (isEn ? 'Tap "Add" in the top corner.' : 'اضغط "إضافة" ليظهر التطبيق كبرنامج مستقل.') + '</li>' +
                 '</ol>')
              : ('<div><strong>' + (isEn ? 'Desktop / Android Browser:' : 'المتصفح (سطح المكتب / Android):') + '</strong></div>' +
                 '<p style="margin:0;">' + (isEn
                   ? 'Click the "Install app" icon in your browser address bar, or open the browser menu (⋮) and choose "Install RENTAL GATE CRM".'
                   : 'اضغط على أيقونة التثبيت في شريط العنوان أعلى المتصفح، أو افتح قائمة المتصفح (⋮) واختر "تثبيت التطبيق".') + '</p>')) +
          '</div>' +
        '</div>' +
      '</div>';
    var closeBtn = document.getElementById('rg-pwa-guide-close');
    if (closeBtn) closeBtn.addEventListener('click', function () { modalRoot.innerHTML = ''; });
  }

  async function openPwaInstallFlow() {
    if (state.deferredInstallPrompt && typeof state.deferredInstallPrompt.prompt === 'function') {
      try {
        await state.deferredInstallPrompt.prompt();
        var res = await state.deferredInstallPrompt.userChoice;
        state.deferredInstallPrompt = null;
        if (res && res.outcome === 'accepted') {
          toast(state.prefs.lang === 'en' ? 'App installation started.' : 'تم بدء تثبيت التطبيق بنجاح.');
        }
        return;
      } catch (_e) {}
    }
    openPwaInstallGuideModal();
  }

  function renderShiftAnnouncementBanner() {
    var host = document.getElementById('rg-shift-announcement-banner');
    if (!host) return;
    var user = root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null;
    if (!user) {
      host.innerHTML = '';
      host.classList.add('hidden');
      return;
    }
    var isEn = state.prefs.lang === 'en';
    var nowMs = Date.now();
    var active = (Array.isArray(state.announcements) ? state.announcements : []).filter(function (a) {
      if (!a || a.isActive === false) return false;
      if (state.dismissedAnnIds[a.id]) return false;
      if (a.startsAt) {
        var sMs = Date.parse(a.startsAt);
        if (!isNaN(sMs) && nowMs < sMs) return false;
      }
      if (a.expiresAt) {
        var eMs = Date.parse(a.expiresAt);
        if (!isNaN(eMs) && nowMs > eMs) return false;
      }
      return true;
    });

    if (active.length === 0) {
      host.innerHTML = '';
      host.classList.add('hidden');
      return;
    }

    var canManage = canManageAnnouncements(user);
    host.classList.remove('hidden');
    host.innerHTML = active.map(function (a, idx) {
      var tone = (a.tone === 'danger' || a.tone === 'info' || a.tone === 'warning') ? a.tone : 'warning';
      var toneIcon = tone === 'danger'
        ? renderUiSvgIcon('alert-triangle', 16)
        : (tone === 'info' ? renderUiSvgIcon('info', 16) : renderUiSvgIcon('megaphone', 16));
      return '<div class="rg-shift-banner is-' + escapeHtml(tone) + '" data-ann-id="' + escapeHtml(a.id) + '" role="region" aria-label="' + (isEn ? 'Shift Announcement' : 'تعميم الوردية') + '">' +
        '<div class="rg-shift-banner-main">' +
          '<span class="rg-shift-banner-icon" aria-hidden="true">' + toneIcon + '</span>' +
          '<div class="rg-shift-banner-text">' +
            (a.title ? '<strong class="rg-shift-banner-title">' + escapeHtml(a.title) + ':</strong> ' : '') +
            '<span>' + escapeHtml(a.message) + '</span>' +
            '<span class="rg-shift-banner-meta"> — ' + escapeHtml(a.createdByName || '') + (a.expiresAt ? (' · ' + (isEn ? 'Until ' : 'حتى ') + escapeHtml(formatDateTimePref(a.expiresAt))) : '') + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="rg-shift-banner-actions">' +
          (canManage && idx === 0
            ? '<button type="button" class="btn btn-sm" id="rg-ann-banner-manage-btn">' + (isEn ? 'Manage' : 'إدارة التعميمات') + '</button>'
            : '') +
          '<button type="button" class="btn btn-sm rg-ann-dismiss-btn" data-dismiss-ann="' + escapeHtml(a.id) + '" aria-label="' + (isEn ? 'Dismiss' : 'إخفاء مؤقت') + '">✕</button>' +
        '</div>' +
      '</div>';
    }).join('');

    var mgrBtn = document.getElementById('rg-ann-banner-manage-btn');
    if (mgrBtn) {
      mgrBtn.addEventListener('click', function () {
        openAnnouncementsManager();
      });
    }
    host.querySelectorAll('[data-dismiss-ann]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.getAttribute('data-dismiss-ann');
        if (id) state.dismissedAnnIds[id] = true;
        renderShiftAnnouncementBanner();
      });
    });
  }

  async function openAnnouncementsManager() {
    var user = root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null;
    if (!canManageAnnouncements(user)) {
      toast('إدارة تعميمات وإعلانات الوردية متاحة للمشرف والمدير العام فقط.', true);
      return;
    }
    var modalRoot = document.getElementById('modal-root');
    if (!modalRoot) return;
    var isEn = state.prefs.lang === 'en';
    var res = await root.RGApi.callApi('getAnnouncements', {});
    var allItems = (res && res.success && res.data && Array.isArray(res.data.items)) ? res.data.items : getAnnouncements();
    if (res && res.success && res.data && Array.isArray(res.data.activeItems)) {
      setAnnouncements(res.data.activeItems);
    }

    var editingId = '';
    function renderMgrModal(items) {
      var list = Array.isArray(items) ? items : [];
      var editItem = editingId ? list.find(function (x) { return x.id === editingId; }) : null;
      var expVal = editItem && editItem.expiresAt ? String(editItem.expiresAt).slice(0, 16) : '';
      modalRoot.innerHTML =
        '<div class="modal-backdrop" id="rg-announcements-modal" role="dialog" aria-modal="true" aria-labelledby="rg-ann-mgr-title">' +
          '<div class="modal-panel" style="max-width:720px;max-height:90vh;overflow-y:auto;">' +
            '<div class="modal-header">' +
              '<div>' +
                '<h3 class="modal-title" id="rg-ann-mgr-title">' + (isEn ? 'Shift Announcements & Team Broadcasts' : 'إدارة إعلانات وتعميمات الوردية') + '</h3>' +
                '<p class="section-subtitle">' + (isEn ? 'Pinned at the top of the workspace for all team members.' : 'تظهر مثبتة أعلى النظام لجميع الموظفين في الوردية فوراً.') + '</p>' +
              '</div>' +
              '<button type="button" class="btn btn-sm" data-modal-close id="rg-ann-mgr-close">' + (isEn ? 'Close' : 'إغلاق') + '</button>' +
            '</div>' +
            '<form id="rg-ann-form" class="glass-subcard" style="padding:14px;display:flex;flex-direction:column;gap:10px;">' +
              '<div class="form-grid-2">' +
                '<div class="form-group"><label class="form-label" for="ann-title">' + (isEn ? 'Short Title' : 'عنوان مختصر (اختياري)') + '</label>' +
                '<input class="input" id="ann-title" value="' + escapeHtml(editItem ? editItem.title : '') + '" placeholder="' + (isEn ? 'e.g. Airport Branch Alert' : 'مثال: تنبيه فرع المطار') + '"></div>' +
                '<div class="form-group"><label class="form-label" for="ann-tone">' + (isEn ? 'Priority / Tone' : 'نوع التنبيه') + '</label>' +
                '<select class="select" id="ann-tone">' +
                  '<option value="warning"' + (!editItem || editItem.tone === 'warning' ? ' selected' : '') + '>' + (isEn ? 'Operational Warning' : 'تنبيه تشغيلي (أصفر)') + '</option>' +
                  '<option value="danger"' + (editItem && editItem.tone === 'danger' ? ' selected' : '') + '>' + (isEn ? 'Urgent / Critical' : 'عاجل / إيقاف خدمة (أحمر)') + '</option>' +
                  '<option value="info"' + (editItem && editItem.tone === 'info' ? ' selected' : '') + '>' + (isEn ? 'Information Notice' : 'إشعار عام (أزرق)') + '</option>' +
                '</select></div>' +
              '</div>' +
              '<div class="form-group"><label class="form-label" for="ann-message">' + (isEn ? 'Announcement Text' : 'نص التعميم') + '</label>' +
              '<textarea class="textarea" id="ann-message" rows="2" required placeholder="' + (isEn ? 'Write broadcast message...' : 'مثال: شركة X أوقفت التسليم في فرع المطار اليوم...') + '">' + escapeHtml(editItem ? editItem.message : '') + '</textarea></div>' +
              '<div class="form-grid-2" style="align-items:end;">' +
                '<div class="form-group"><label class="form-label" for="ann-expires">' + (isEn ? 'Auto-Expire At (Optional)' : 'انتهاء تلقائي في (اختياري)') + '</label>' +
                '<input type="datetime-local" class="input mono" dir="ltr" id="ann-expires" value="' + escapeHtml(expVal) + '"></div>' +
                '<div class="toolbar-row" style="margin-bottom:0;justify-content:flex-end;">' +
                  '<label class="checkbox-item"><input type="checkbox" id="ann-pinned"' + (!editItem || editItem.isPinned !== false ? ' checked' : '') + '> ' + (isEn ? 'Pinned' : 'تثبيت أعلى الشاشة') + '</label>' +
                  (editingId ? '<button type="button" class="btn btn-sm" id="ann-reset-edit">' + (isEn ? 'Cancel Edit' : 'إلغاء التعديل') + '</button>' : '') +
                  '<button type="submit" class="btn btn-primary" id="ann-save-btn">' + (editingId ? (isEn ? 'Update Broadcast' : 'حفظ التعديل') : (isEn ? 'Publish Broadcast' : 'نشر التعميم للجميع')) + '</button>' +
                '</div>' +
              '</div>' +
            '</form>' +
            '<div style="display:flex;flex-direction:column;gap:8px;margin-top:6px;">' +
              '<strong style="font-size:13.5px;">' + (isEn ? 'Published Broadcasts' : 'التعميمات المسجلة') + ' (' + list.length + ')</strong>' +
              (list.length === 0
                ? '<div class="empty-state" style="padding:18px;">' + (isEn ? 'No shift announcements yet.' : 'لا توجد تعميمات وردية منشورة حالياً.') + '</div>'
                : list.map(function (a) {
                    var tCls = a.tone === 'danger' ? 'status-danger' : (a.tone === 'info' ? 'status-info' : 'status-warning');
                    return '<div class="glass-subcard" style="padding:11px 13px;display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">' +
                      '<div style="flex:1;min-width:220px;">' +
                        '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:4px;">' +
                          '<span class="status-tag ' + tCls + '">' + escapeHtml(a.tone === 'danger' ? 'عاجل' : (a.tone === 'info' ? 'معلومة' : 'تنبيه')) + '</span>' +
                          '<span class="status-tag ' + (a.isActive !== false ? 'status-success' : 'status-muted') + '">' + (a.isActive !== false ? 'نشط' : 'موقوف') + '</span>' +
                          (a.title ? '<strong>' + escapeHtml(a.title) + '</strong>' : '') +
                        '</div>' +
                        '<div style="font-size:13px;">' + escapeHtml(a.message) + '</div>' +
                        '<div style="font-size:11.5px;color:var(--text-muted);margin-top:4px;">بواسطة: ' + escapeHtml(a.createdByName || '-') + (a.expiresAt ? (' · ينتهي: ' + escapeHtml(formatDateTimePref(a.expiresAt))) : '') + '</div>' +
                      '</div>' +
                      '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
                        '<button type="button" class="btn btn-sm" data-ann-toggle="' + escapeHtml(a.id) + '">' + (a.isActive !== false ? 'إيقاف' : 'تفعيل') + '</button>' +
                        '<button type="button" class="btn btn-sm" data-ann-edit="' + escapeHtml(a.id) + '">تعديل</button>' +
                        '<button type="button" class="btn btn-sm btn-danger" data-ann-del="' + escapeHtml(a.id) + '">حذف</button>' +
                      '</div>' +
                    '</div>';
                  }).join('')) +
            '</div>' +
          '</div>' +
        '</div>';

      document.getElementById('rg-ann-mgr-close').addEventListener('click', function () { modalRoot.innerHTML = ''; });
      var resetEditBtn = document.getElementById('ann-reset-edit');
      if (resetEditBtn) {
        resetEditBtn.addEventListener('click', function () {
          editingId = '';
          renderMgrModal(list);
        });
      }

      var form = document.getElementById('rg-ann-form');
      if (form) {
        form.addEventListener('submit', function (ev) {
          ev.preventDefault();
          var saveBtn = document.getElementById('ann-save-btn');
          var msg = String(document.getElementById('ann-message').value || '').trim();
          if (!msg) {
            toast('نص التعميم مطلوب.', true);
            return;
          }
          var rawExp = String(document.getElementById('ann-expires').value || '').trim();
          var expiresIso = '';
          if (rawExp) {
            var d = new Date(rawExp);
            expiresIso = !isNaN(d.getTime()) ? d.toISOString() : rawExp;
          }
          withActionLock(saveBtn, 'saveAnnouncement', async function () {
            var r = await root.RGApi.callApi('saveAnnouncement', {
              id: editingId || undefined,
              title: String(document.getElementById('ann-title').value || '').trim(),
              message: msg,
              tone: document.getElementById('ann-tone').value,
              isPinned: Boolean(document.getElementById('ann-pinned').checked),
              isActive: true,
              expiresAt: expiresIso
            });
            if (!r || !r.success) {
              toast((r && r.message) || 'تعذر حفظ التعميم.', true);
              return;
            }
            editingId = '';
            state.dismissedAnnIds = {};
            if (r.data && Array.isArray(r.data.activeItems)) setAnnouncements(r.data.activeItems);
            toast('تم حفظ التعميم وتحديثه لجميع الفريق.');
            renderMgrModal((r.data && r.data.items) || []);
          });
        });
      }

      modalRoot.querySelectorAll('[data-ann-edit]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          editingId = btn.getAttribute('data-ann-edit') || '';
          renderMgrModal(list);
        });
      });

      modalRoot.querySelectorAll('[data-ann-toggle]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var id = btn.getAttribute('data-ann-toggle');
          var target = list.find(function (x) { return x.id === id; });
          if (!target) return;
          withActionLock(btn, 'toggleAnn:' + id, async function () {
            var r = await root.RGApi.callApi('saveAnnouncement', {
              id: target.id,
              title: target.title,
              message: target.message,
              tone: target.tone,
              isPinned: target.isPinned !== false,
              isActive: target.isActive === false,
              expiresAt: target.expiresAt || ''
            });
            if (!r || !r.success) {
              toast((r && r.message) || 'تعذر تحديث التعميم.', true);
              return;
            }
            if (r.data && Array.isArray(r.data.activeItems)) setAnnouncements(r.data.activeItems);
            toast(target.isActive === false ? 'تم تفعيل التعميم.' : 'تم إيقاف التعميم.');
            renderMgrModal((r.data && r.data.items) || []);
          });
        });
      });

      modalRoot.querySelectorAll('[data-ann-del]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var id = btn.getAttribute('data-ann-del');
          withActionLock(btn, 'delAnn:' + id, async function () {
            var r = await root.RGApi.callApi('deleteAnnouncement', { id: id });
            if (!r || !r.success) {
              toast((r && r.message) || 'تعذر حذف التعميم.', true);
              return;
            }
            if (r.data && Array.isArray(r.data.activeItems)) setAnnouncements(r.data.activeItems);
            if (editingId === id) editingId = '';
            toast('تم حذف التعميم.');
            renderMgrModal((r.data && r.data.items) || []);
          });
        });
      });
    }

    renderMgrModal(allItems);
  }

  function isAppOfflineNow() {
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
      if (typeof localStorage !== 'undefined' && localStorage.getItem('rg_crm_force_offline') === '1') return true;
    } catch (_e) {}
    return false;
  }

  async function updateOfflineBanner() {
    var host = document.getElementById('rg-offline-banner');
    var qStatus = (root.RGApi && typeof root.RGApi.getOfflineQueueStatus === 'function')
      ? await root.RGApi.getOfflineQueueStatus().catch(function () { return { count: 0, items: [] }; })
      : { count: 0, items: [] };
    state.offlineQueue = qStatus;
    if (!host) return;
    var offline = isAppOfflineNow();
    var count = Number(qStatus.count || 0);
    if (!offline && count === 0) {
      host.innerHTML = '';
      host.classList.add('hidden');
      return;
    }
    var isEn = state.prefs.lang === 'en';
    host.classList.remove('hidden');
    host.innerHTML =
      '<div class="rg-offline-bar ' + (offline ? 'is-offline' : 'is-pending') + '" role="status">' +
        '<div class="rg-offline-bar-main">' +
          '<span aria-hidden="true" style="display:inline-flex;align-items:center;">' + (offline ? renderUiSvgIcon('wifi-off', 16) : renderUiSvgIcon('refresh', 16)) + '</span>' +
          '<span>' + (offline
            ? (isEn ? 'Offline Mode — Cached reservations available; changes are queued automatically.' : 'وضع عدم الاتصال — يمكنك استعراض الحجوزات المخبأة وحفظ التعديلات في طابور المزامنة تلقائياً.')
            : (isEn ? ('Connection restored — ' + count + ' queued change(s) ready to sync.') : ('تمت استعادة الاتصال — لديك ' + count + ' عملية محفوظة بانتظار المزامنة.'))) +
          '</span>' +
          (count > 0 ? ('<span class="status-tag status-warning tabular-nums">' + count + ' ' + (isEn ? 'queued' : 'معلق') + '</span>') : '') +
        '</div>' +
        '<div class="rg-offline-bar-actions">' +
          (count > 0
            ? '<button type="button" class="btn btn-sm btn-primary" id="rg-sync-offline-btn"' + (offline ? ' disabled' : '') + '>' + (isEn ? 'Sync Now' : 'مزامنة الآن') + '</button>'
            : '') +
        '</div>' +
      '</div>';

    var syncBtn = document.getElementById('rg-sync-offline-btn');
    if (syncBtn) {
      syncBtn.addEventListener('click', function () {
        withActionLock(syncBtn, 'syncOfflineQueue', async function () {
          if (!root.RGApi || typeof root.RGApi.syncOfflineQueue !== 'function') return;
          var sRes = await root.RGApi.syncOfflineQueue();
          await updateOfflineBanner();
          if (sRes && sRes.synced > 0) {
            toast(isEn ? ('Synced ' + sRes.synced + ' offline operations.') : ('تمت مزامنة ' + sRes.synced + ' عملية مؤجلة بنجاح.'));
            refreshCurrentRouteAndNotifications({ manual: true }).catch(function () {});
          } else if (sRes && sRes.offline) {
            toast(isEn ? 'Still offline.' : 'ما زال الاتصال غير متاح.', true);
          }
        });
      });
    }
  }

  function closeCallWrapUpBar() {
    lastOpenCallInfo = null;
    var existing = document.getElementById('rg-call-wrapup-bar');
    if (existing) existing.remove();
  }

  function mountCallShortcutsControlPanel(hostEl, ctxArg, opts) {
    if (!hostEl) return;
    var options = opts || {};
    var realU = getRealUser();
    if (!realU || realU.role !== 'developer') {
      hostEl.innerHTML = '<div class="empty-state" style="padding:14px;">التحكم في اختصارات نافذة الاتصال متاح لحساب المبرمج فقط.</div>';
      return;
    }

    var core = root.RGCrmCore;
    var isEn = state.prefs.lang === 'en';
    var editingKey = '';
    var workingCfg = core && core.normalizeCallWrapupShortcutsConfig
      ? core.normalizeCallWrapupShortcutsConfig(getCallWrapupShortcutsConfig())
      : { items: [], customized: false, updatedAt: '', updatedBy: '' };
    var workflowOpts = (core && Array.isArray(core.MANUAL_WORKFLOW_STATUS_OPTIONS))
      ? core.MANUAL_WORKFLOW_STATUS_OPTIONS
      : ((core && typeof core.getWorkflowStatusOptions === 'function')
          ? core.getWorkflowStatusOptions('')
          : ['قيد الانتظار', 'تم الحجز', 'تم التسليم', 'تم الاستلام', 'تم الإنشاء', 'تم التمديد', 'لم يتم الحجز']);

    async function persistShortcutsConfig(nextCfg, triggerBtn, successMsg) {
      return withActionLock(triggerBtn, 'saveCallWrapupShortcuts', async function () {
        var res = await root.RGApi.callApi('updateSettings', {
          call_wrapup_shortcuts: nextCfg
        });
        if (!res || !res.success) {
          toast((res && res.message) || (isEn ? 'Failed to save shortcuts.' : 'تعذر حفظ اختصارات الاتصال.'), true);
          return false;
        }
        var savedCfg = (res.data && res.data.call_wrapup_shortcuts) ? res.data.call_wrapup_shortcuts : nextCfg;
        workingCfg = (core && core.normalizeCallWrapupShortcutsConfig)
          ? core.normalizeCallWrapupShortcutsConfig(savedCfg)
          : savedCfg;
        setCallWrapupShortcutsConfig(workingCfg);
        if (root.RGApi && root.RGApi.invalidateScopes) {
          root.RGApi.invalidateScopes(['settings', 'dashboard']);
        }
        document.dispatchEvent(new CustomEvent('rg:deltasync', {
          detail: { localMutation: true, changedSettings: true, callWrapupShortcuts: workingCfg }
        }));
        document.dispatchEvent(new CustomEvent('rg:mutationcomplete', {
          detail: { action: 'updateSettings', scopes: ['settings'] }
        }));
        toast(successMsg || (isEn ? 'Call shortcuts saved & synced.' : 'تم حفظ اختصارات الاتصال ومزامنتها فوراً.'));
        if (typeof options.onSaved === 'function') {
          options.onSaved(workingCfg);
        }
        renderPanel();
        return true;
      });
    }

    function renderPanel() {
      var list = Array.isArray(workingCfg.items) ? workingCfg.items : [];
      var editItem = editingKey ? list.find(function (x) { return x && x.key === editingKey; }) : null;
      if (editingKey && !editItem) editingKey = '';

      var rowsHtml = list.length === 0
        ? '<div class="rg-dev-shortcuts-empty">' +
            (isEn
              ? 'No shortcuts currently active. Add a custom shortcut below or restore defaults.'
              : 'لا توجد اختصارات مفعّلة حالياً. يمكنك إضافة اختصار جديد أدناه أو استعادة الافتراضية.') +
          '</div>'
        : '<div class="rg-dev-shortcuts-list">' +
            list.map(function (item, idx) {
              var badgeTxt = item.isNoAnswer
                ? (isEn ? 'No Answer Log' : 'تسجيل لم يرد')
                : (item.suggestedStatus
                    ? ((isEn ? 'Status: ' : 'الحالة: ') + item.suggestedStatus)
                    : (isEn ? 'Keep Current Status' : 'إبقاء الحالة الحالية'));
              var toneCls = item.variant === 'danger'
                ? 'status-danger'
                : (item.variant === 'primary' ? 'status-info' : 'status-neutral');
              return '<div class="rg-dev-shortcut-row' + (editingKey === item.key ? ' is-editing' : '') + '" data-sc-key="' + escapeHtml(item.key) + '">' +
                '<div class="rg-dev-shortcut-main">' +
                  '<div class="rg-dev-shortcut-title">' +
                    '<span class="mono rg-dev-shortcut-idx">' + (idx + 1) + '.</span>' +
                    '<strong>' + escapeHtml(item.labelAr) + '</strong>' +
                    (item.labelEn && item.labelEn !== item.labelAr ? '<span class="rg-dev-shortcut-en" dir="ltr">(' + escapeHtml(item.labelEn) + ')</span>' : '') +
                    '<span class="status-tag ' + toneCls + '">' + escapeHtml(badgeTxt) + '</span>' +
                  '</div>' +
                  '<div class="rg-dev-shortcut-sub">' + escapeHtml(item.actionTextAr || '') + '</div>' +
                '</div>' +
                '<div class="rg-dev-shortcut-actions">' +
                  '<button type="button" class="btn btn-sm rg-sc-move-up" data-sc-key="' + escapeHtml(item.key) + '"' + (idx === 0 ? ' disabled' : '') + ' title="' + (isEn ? 'Move Up' : 'تحريك لأعلى') + '">↑</button>' +
                  '<button type="button" class="btn btn-sm rg-sc-move-down" data-sc-key="' + escapeHtml(item.key) + '"' + (idx === list.length - 1 ? ' disabled' : '') + ' title="' + (isEn ? 'Move Down' : 'تحريك لأسفل') + '">↓</button>' +
                  '<button type="button" class="btn btn-sm rg-sc-edit" data-sc-key="' + escapeHtml(item.key) + '">' + (isEn ? 'Edit' : 'تعديل') + '</button>' +
                  '<button type="button" class="btn btn-sm btn-danger rg-sc-delete" data-sc-key="' + escapeHtml(item.key) + '">' + (isEn ? 'Remove' : 'إزالة') + '</button>' +
                '</div>' +
              '</div>';
            }).join('') +
          '</div>';

      hostEl.innerHTML =
        '<div class="rg-dev-shortcuts-panel">' +
          '<div class="rg-dev-shortcuts-top">' +
            '<div class="rg-dev-shortcuts-meta">' +
              '<span class="status-tag ' + (workingCfg.customized ? 'status-info' : 'status-neutral') + '">' +
                (workingCfg.customized
                  ? (isEn ? 'Custom List' : 'قائمة مخصصة')
                  : (isEn ? 'Default List' : 'القائمة الافتراضية')) +
              '</span>' +
              '<span class="rg-dev-shortcuts-count tabular-nums">' +
                (isEn ? (list.length + ' active shortcut(s)') : (list.length + ' اختصار مفعل')) +
              '</span>' +
            '</div>' +
            '<button type="button" class="btn btn-sm rg-sc-reset-defaults">' +
              (isEn ? 'Restore Defaults' : 'استعادة الافتراضية') +
            '</button>' +
          '</div>' +
          rowsHtml +
          '<form class="rg-dev-shortcut-form" autocomplete="off">' +
            '<div class="rg-dev-shortcut-form-head">' +
              '<strong>' + (editItem
                ? (isEn ? 'Edit Shortcut' : 'تعديل الاختصار المحدد')
                : (isEn ? 'Add New Post-Call Shortcut' : 'إضافة اختصار جديد لنافذة الاتصال')) + '</strong>' +
              (editItem
                ? '<button type="button" class="btn btn-sm rg-sc-cancel-edit">' + (isEn ? 'Cancel Edit' : 'إلغاء التعديل') + '</button>'
                : '') +
            '</div>' +
            '<div class="rg-dev-shortcut-form-grid">' +
              '<label class="form-field">' +
                '<span>' + (isEn ? 'Button Label (Arabic) *' : 'اسم الزر (عربي) *') + '</span>' +
                '<input type="text" class="input rg-sc-inp-ar" maxlength="80" required placeholder="' + (isEn ? 'e.g. Sent Payment Link' : 'مثال: تم إرسال رابط الدفع') + '" value="' + escapeHtml(editItem ? editItem.labelAr : '') + '">' +
              '</label>' +
              '<label class="form-field">' +
                '<span>' + (isEn ? 'Button Label (English)' : 'اسم الزر (إنجليزي - اختياري)') + '</span>' +
                '<input type="text" class="input rg-sc-inp-en" dir="ltr" maxlength="80" placeholder="Payment Link Sent" value="' + escapeHtml(editItem && editItem.labelEn !== editItem.labelAr ? editItem.labelEn : '') + '">' +
              '</label>' +
              '<label class="form-field">' +
                '<span>' + (isEn ? 'Target Booking Status' : 'حالة الحجز المرتبطة (اختياري)') + '</span>' +
                '<select class="select rg-sc-inp-status"' + (editItem && editItem.isNoAnswer ? ' disabled' : '') + '>' +
                  '<option value="">' + (isEn ? 'Keep current status' : 'بدون تغيير حالة الحجز') + '</option>' +
                  workflowOpts.map(function (st) {
                    return '<option value="' + escapeHtml(st) + '"' + (editItem && editItem.suggestedStatus === st ? ' selected' : '') + '>' + escapeHtml(st) + '</option>';
                  }).join('') +
                '</select>' +
              '</label>' +
              '<label class="form-field">' +
                '<span>' + (isEn ? 'Button Style' : 'لون / نمط الزر') + '</span>' +
                '<select class="select rg-sc-inp-variant">' +
                  '<option value="neutral"' + (!editItem || editItem.variant === 'neutral' ? ' selected' : '') + '>' + (isEn ? 'Standard' : 'قياسي (محايد)') + '</option>' +
                  '<option value="primary"' + (editItem && editItem.variant === 'primary' ? ' selected' : '') + '>' + (isEn ? 'Primary (Highlighted)' : 'رئيسي (مميز)') + '</option>' +
                  '<option value="danger"' + (editItem && editItem.variant === 'danger' ? ' selected' : '') + '>' + (isEn ? 'Alert / No Answer' : 'تنبيه / لم يرد') + '</option>' +
                '</select>' +
              '</label>' +
              '<label class="form-field rg-dev-shortcut-wide">' +
                '<span>' + (isEn ? 'Logged Follow-up Action Text' : 'نص الإجراء المسجل في سجل المتابعة (اختياري)') + '</span>' +
                '<input type="text" class="input rg-sc-inp-action" maxlength="140" placeholder="' + (isEn ? 'Auto-generated if left blank' : 'يُنشأ تلقائياً إذا تُرك فارغاً') + '" value="' + escapeHtml(editItem ? editItem.actionTextAr : '') + '">' +
              '</label>' +
            '</div>' +
            '<div class="rg-dev-shortcut-form-foot">' +
              '<label class="checkbox-item">' +
                '<input type="checkbox" class="rg-sc-inp-noanswer"' + (editItem && editItem.isNoAnswer ? ' checked' : '') + '> ' +
                (isEn ? 'Treat as "No Answer" attempt counter' : 'احتساب كمحاولة اتصال "لم يرد" في العداد') +
              '</label>' +
              '<button type="submit" class="btn btn-primary rg-sc-submit-btn">' +
                (editItem ? (isEn ? 'Save Shortcut Changes' : 'حفظ التعديلات') : (isEn ? 'Add Shortcut' : '+ إضافة اختصار')) +
              '</button>' +
            '</div>' +
          '</form>' +
        '</div>';

      var statusSel = hostEl.querySelector('.rg-sc-inp-status');
      var noAnsChk = hostEl.querySelector('.rg-sc-inp-noanswer');
      if (noAnsChk && statusSel) {
        noAnsChk.addEventListener('change', function () {
          statusSel.disabled = noAnsChk.checked;
          if (noAnsChk.checked) statusSel.value = '';
        });
      }

      var cancelEditBtn = hostEl.querySelector('.rg-sc-cancel-edit');
      if (cancelEditBtn) {
        cancelEditBtn.addEventListener('click', function () {
          editingKey = '';
          renderPanel();
        });
      }

      hostEl.querySelectorAll('.rg-sc-edit').forEach(function (btn) {
        btn.addEventListener('click', function () {
          editingKey = btn.getAttribute('data-sc-key') || '';
          renderPanel();
          var arInp = hostEl.querySelector('.rg-sc-inp-ar');
          if (arInp) arInp.focus();
        });
      });

      hostEl.querySelectorAll('.rg-sc-delete').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var delKey = btn.getAttribute('data-sc-key') || '';
          if (!delKey || !core || !core.removeCallWrapupShortcut) return;
          var nextCfg = core.removeCallWrapupShortcut(workingCfg, delKey);
          if (editingKey === delKey) editingKey = '';
          persistShortcutsConfig(nextCfg, btn, isEn ? 'Shortcut removed.' : 'تمت إزالة الاختصار وحفظ التغيير.');
        });
      });

      hostEl.querySelectorAll('.rg-sc-move-up, .rg-sc-move-down').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var moveKey = btn.getAttribute('data-sc-key') || '';
          var dir = btn.classList.contains('rg-sc-move-up') ? -1 : 1;
          var curItems = (workingCfg.items || []).slice();
          var curIdx = curItems.findIndex(function (x) { return x && x.key === moveKey; });
          var nextIdx = curIdx + dir;
          if (curIdx === -1 || nextIdx < 0 || nextIdx >= curItems.length) return;
          var tmp = curItems[curIdx];
          curItems[curIdx] = curItems[nextIdx];
          curItems[nextIdx] = tmp;
          var nextCfg = core && core.normalizeCallWrapupShortcutsConfig
            ? core.normalizeCallWrapupShortcutsConfig({ items: curItems, customized: true })
            : { items: curItems, customized: true };
          persistShortcutsConfig(nextCfg, btn, isEn ? 'Shortcut order updated.' : 'تم تحديث ترتيب الاختصارات.');
        });
      });

      var resetBtn = hostEl.querySelector('.rg-sc-reset-defaults');
      if (resetBtn) {
        resetBtn.addEventListener('click', function () {
          if (!core || !core.resetCallWrapupShortcutsConfig) return;
          editingKey = '';
          var nextCfg = core.resetCallWrapupShortcutsConfig();
          persistShortcutsConfig(nextCfg, resetBtn, isEn ? 'Default shortcuts restored.' : 'تمت استعادة الاختصارات الافتراضية.');
        });
      }

      var formEl = hostEl.querySelector('.rg-dev-shortcut-form');
      if (formEl) {
        formEl.addEventListener('submit', function (ev) {
          ev.preventDefault();
          var arVal = String((hostEl.querySelector('.rg-sc-inp-ar') && hostEl.querySelector('.rg-sc-inp-ar').value) || '').trim();
          var enVal = String((hostEl.querySelector('.rg-sc-inp-en') && hostEl.querySelector('.rg-sc-inp-en').value) || '').trim();
          var stVal = String((hostEl.querySelector('.rg-sc-inp-status') && hostEl.querySelector('.rg-sc-inp-status').value) || '').trim();
          var varVal = String((hostEl.querySelector('.rg-sc-inp-variant') && hostEl.querySelector('.rg-sc-inp-variant').value) || 'neutral').trim();
          var actVal = String((hostEl.querySelector('.rg-sc-inp-action') && hostEl.querySelector('.rg-sc-inp-action').value) || '').trim();
          var isNoAns = Boolean(hostEl.querySelector('.rg-sc-inp-noanswer') && hostEl.querySelector('.rg-sc-inp-noanswer').checked);
          if (!arVal) {
            toast(isEn ? 'Arabic button label is required.' : 'يرجى كتابة اسم الاختصار بالعربية.', true);
            return;
          }
          var submitBtn = hostEl.querySelector('.rg-sc-submit-btn');
          try {
            var nextCfg = core.upsertCallWrapupShortcut(workingCfg, {
              key: editingKey || undefined,
              labelAr: arVal,
              labelEn: enVal || arVal,
              suggestedStatus: isNoAns ? '' : stVal,
              variant: varVal,
              actionTextAr: actVal || ('نتيجة المكالمة: ' + arVal),
              isNoAnswer: isNoAns
            });
            var wasEditing = Boolean(editingKey);
            editingKey = '';
            persistShortcutsConfig(
              nextCfg,
              submitBtn,
              wasEditing
                ? (isEn ? 'Shortcut updated.' : 'تم تعديل الاختصار وحفظه.')
                : (isEn ? 'Shortcut added.' : 'تمت إضافة الاختصار الجديد.')
            );
          } catch (err) {
            toast((err && err.message) || 'تعذر حفظ الاختصار.', true);
          }
        });
      }
    }

    renderPanel();
  }

  function openDeveloperCallShortcutsModal(ctxArg, onSaved) {
    var realU = getRealUser();
    if (!realU || realU.role !== 'developer') {
      toast('التحكم في اختصارات نافذة الاتصال متاح للمبرمج فقط.', true);
      return;
    }
    var modalRoot = document.getElementById('modal-root');
    if (!modalRoot) return;
    var isEn = state.prefs.lang === 'en';
    modalRoot.innerHTML =
      '<div class="modal-backdrop" id="sc-mgr-backdrop">' +
        '<div class="modal-panel rg-dev-shortcuts-modal" role="dialog" aria-modal="true" aria-label="' + (isEn ? 'Manage Post-Call Shortcuts' : 'إدارة اختصارات نافذة الاتصال') + '">' +
          '<div class="modal-header">' +
            '<div>' +
              '<h2 class="modal-title">' + (isEn ? 'Post-Call Shortcuts Control (Developer)' : 'إدارة اختصارات نافذة الاتصال (المبرمج)') + '</h2>' +
              '<p class="section-subtitle">' + (isEn ? 'Add, edit, remove, or reorder the quick outcome buttons shown after clicking Call.' : 'إضافة أو تعديل أو إزالة أو ترتيب أزرار الاختصارات السريعة التي تظهر بعد ضغط زر الاتصال لجميع الموظفين.') + '</p>' +
            '</div>' +
            '<button type="button" class="btn btn-sm" id="sc-mgr-close" aria-label="' + (isEn ? 'Close' : 'إغلاق') + '">✕</button>' +
          '</div>' +
          '<div class="modal-body" id="sc-mgr-body"></div>' +
        '</div>' +
      '</div>';

    var closeModal = function () {
      modalRoot.innerHTML = '';
    };
    var scBackdrop = document.getElementById('sc-mgr-backdrop');
    if (scBackdrop) {
      scBackdrop.addEventListener('click', function (ev) {
        if (ev.target === scBackdrop) closeModal();
      });
    }
    var closeBtn = document.getElementById('sc-mgr-close');
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    var host = document.getElementById('sc-mgr-body');
    if (host) {
      mountCallShortcutsControlPanel(host, ctxArg || buildAppCtx(), {
        onSaved: function (cfg) {
          if (typeof onSaved === 'function') onSaved(cfg);
        }
      });
    }
  }

  function openCallWrapUpBar(callInfo) {
    var curUser = root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null;
    if (!curUser || !callInfo || !callInfo.reservationId) return;
    lastOpenCallInfo = Object.assign({}, callInfo);
    var existing = document.getElementById('rg-call-wrapup-bar');
    if (existing) existing.remove();

    var isEn = state.prefs.lang === 'en';
    var isDeveloper = Boolean(getRealUser() && getRealUser().role === 'developer' && curUser.role === 'developer');
    var outcomes = getActiveCallWrapupShortcuts();

    var bar = document.createElement('div');
    bar.id = 'rg-call-wrapup-bar';
    bar.className = 'rg-call-wrapup-bar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', isEn ? 'Call Wrap-Up Bar' : 'نافذة أثناء المكالمة');
    bar.innerHTML =
      '<div class="rg-call-wrapup-head">' +
        '<div class="rg-call-wrapup-meta">' +
          '<span class="rg-call-wrapup-badge" style="display:inline-flex;align-items:center;gap:5px;">' + renderUiSvgIcon('phone', 13) + '<span>' + (isEn ? 'Call Active' : 'أثناء / بعد المكالمة') + '</span></span>' +
          '<strong>' + escapeHtml(callInfo.customerName || '-') + '</strong>' +
          '<span class="mono">#' + escapeHtml(callInfo.reservationNumber || callInfo.reservationId) + '</span>' +
          (callInfo.phone ? ('<span class="mono" dir="ltr">' + escapeHtml(callInfo.phone) + '</span>') : '') +
        '</div>' +
        '<div class="rg-call-wrapup-head-actions">' +
          (isDeveloper
            ? ('<button type="button" class="btn btn-sm rg-wrapup-manage-btn" id="rg-wrapup-manage-btn">' + (isEn ? 'Manage Shortcuts' : 'إدارة الاختصارات') + '</button>')
            : '') +
          '<button type="button" class="btn btn-sm" id="rg-wrapup-close" aria-label="' + (isEn ? 'Close' : 'إغلاق') + '">✕</button>' +
        '</div>' +
      '</div>' +
      '<div class="rg-call-wrapup-note-row">' +
        '<input type="text" class="input" id="rg-wrapup-note" placeholder="' + (isEn ? 'Optional quick call note...' : 'ملاحظة سريعة اختيارية عن المكالمة...') + '">' +
      '</div>' +
      '<div class="rg-call-wrapup-actions">' +
        (outcomes.length > 0
          ? outcomes.map(function (out) {
              var cls = out.variant === 'danger' || out.isNoAnswer
                ? 'btn-danger'
                : (out.variant === 'primary' || out.key === 'confirmed' || out.key === 'extending_24h' ? 'btn-primary' : '');
              return '<button type="button" class="btn btn-sm ' + cls + ' rg-wrapup-outcome-btn" data-outcome-key="' + escapeHtml(out.key) + '">' +
                escapeHtml(isEn ? (out.labelEn || out.labelAr) : out.labelAr) +
              '</button>';
            }).join('')
          : '<div class="rg-call-wrapup-empty">' + (isEn ? 'No quick shortcuts configured.' : 'لا توجد اختصارات سريعة مفعّلة حالياً.') + '</div>') +
      '</div>';

    document.body.appendChild(bar);

    var closeBtn = document.getElementById('rg-wrapup-close');
    if (closeBtn) closeBtn.addEventListener('click', closeCallWrapUpBar);

    var manageBtn = document.getElementById('rg-wrapup-manage-btn');
    if (manageBtn && isDeveloper) {
      manageBtn.addEventListener('click', function () {
        openDeveloperCallShortcutsModal(buildAppCtx(), function () {
          if (lastOpenCallInfo) openCallWrapUpBar(lastOpenCallInfo);
        });
      });
    }

    bar.querySelectorAll('.rg-wrapup-outcome-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var oKey = btn.getAttribute('data-outcome-key');
        var outcome = outcomes.find(function (x) { return x.key === oKey; });
        if (!outcome) return;
        var extraNote = String((document.getElementById('rg-wrapup-note') && document.getElementById('rg-wrapup-note').value) || '').trim();
        withActionLock(btn, 'callWrapUp:' + callInfo.reservationId + ':' + oKey, async function () {
          var res;
          if (outcome.isNoAnswer) {
            res = await root.RGApi.callApi('recordNoAnswerFollowUp', {
              reservationId: callInfo.reservationId,
              notes: extraNote
            });
          } else {
            var nextStatus = outcome.suggestedStatus || callInfo.currentStatus || 'قيد الانتظار';
            if (root.RGCrmCore && ((root.RGCrmCore.isValidWorkflowStatus && !root.RGCrmCore.isValidWorkflowStatus(nextStatus)) ||
                (root.RGCrmCore.isManualBlockedWorkflowStatus && root.RGCrmCore.isManualBlockedWorkflowStatus(nextStatus)))) {
              nextStatus = 'قيد الانتظار';
            }
            res = await root.RGApi.callApi('addFollowUp', {
              reservationId: callInfo.reservationId,
              status: nextStatus,
              action: outcome.actionTextAr,
              notes: extraNote || outcome.labelAr
            });
          }
          if (!res || !res.success) {
            toast((res && res.message) || 'تعذر تسجيل نتيجة المكالمة.', true);
            return;
          }
          if (res.queuedOffline || res.offlineQueued) {
            toast('تم حفظ نتيجة المكالمة في طابور عدم الاتصال للمزامنة تلقائياً.');
          } else {
            toast('تم تسجيل نتيجة المكالمة: ' + outcome.labelAr);
          }
          closeCallWrapUpBar();
          if (root.RGApi && root.RGApi.invalidateScopes) {
            root.RGApi.invalidateScopes(['reservations', 'followUps', 'dashboard', 'activity']);
          }
          document.dispatchEvent(new CustomEvent('rg:deltasync', {
            detail: { localMutation: true, reservationId: callInfo.reservationId }
          }));
          refreshCurrentRouteAndNotifications({ manual: true }).catch(function () {});
        });
      });
    });
  }

  function buildAppCtx() {
    return {
      t: t,
      lang: state.prefs.lang,
      state: state,
      appState: root.RGApp,
      toast: toast,
      refreshNotifications: refreshNotifications,
      getUiSimplification: getUiSimplification,
      applyUiSimplification: applyUiSimplification,
      getRoleUiDefaults: getRoleUiDefaults,
      setRoleUiDefaults: setRoleUiDefaults,
      getStatsControlConfig: getStatsControlConfig,
      setStatsControlConfig: setStatsControlConfig,
      getCallWrapupShortcutsConfig: getCallWrapupShortcutsConfig,
      setCallWrapupShortcutsConfig: setCallWrapupShortcutsConfig,
      getActiveCallWrapupShortcuts: getActiveCallWrapupShortcuts,
      mountCallShortcutsControlPanel: mountCallShortcutsControlPanel,
      openDeveloperCallShortcutsModal: openDeveloperCallShortcutsModal,
      getActiveUiContext: getActiveUiContext,
      getEffectiveRoleUiResolution: getEffectiveRoleUiResolution,
      getRealUser: getRealUser,
      getPreviewState: getPreviewState,
      startPreviewSession: startPreviewSession,
      stopPreviewSession: stopPreviewSession,
      openPreviewRoleModal: openPreviewRoleModal,
      setUnsavedGuard: setUnsavedGuard,
      clearUnsavedGuard: clearUnsavedGuard,
      requestCloseWithGuard: requestCloseWithGuard,
      getLayoutPrefs: getLayoutPrefs,
      saveLayoutPrefs: saveLayoutPrefs,
      getTimeFormat: getTimeFormat,
      getSidebarPosition: getSidebarPosition,
      getTimezoneMode: getTimezoneMode,
      getReservationsDisplayMode: getReservationsDisplayMode,
      getCalendarGranularity: getCalendarGranularity,
      getReduceAnimations: function () { return Boolean(state.prefs.reduceAnimations); },
      setPersonalPreferences: setPersonalPreferences,
      formatTime: formatTimePref,
      formatDateTime: formatDateTimePref,
      getAnnouncements: getAnnouncements,
      setAnnouncements: setAnnouncements,
      openAnnouncementsManager: openAnnouncementsManager,
      canManageAnnouncements: canManageAnnouncements,
      getActiveLocks: getActiveLocks,
      setActiveLocks: setActiveLocks,
      getHandoverSettings: getHandoverSettings,
      setHandoverSettings: setHandoverSettings,
      downloadIcsFile: downloadIcsFile,
      openCallWrapUpBar: openCallWrapUpBar,
      updateOfflineBanner: updateOfflineBanner,
      openPwaInstallFlow: openPwaInstallFlow,
      toggleEmployeeStatusInState: toggleEmployeeStatusInState,
      deleteEmployeeFromState: deleteEmployeeFromState,
      upsertEmployeeInState: upsertEmployeeInState,
      removeEmployeeLocal: removeEmployeeLocal,
      openPersonalAccountSettingsModal: function (onUpdated) {
        openPersonalAccountSettingsModal(onUpdated);
      },
      openScreenOrganizerModal: function () {
        var u = root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null;
        if (u) openScreenOrganizerModal(u);
      },
      withActionLock: withActionLock,
      isActionLocked: isActionLocked,
      saveRouteFilters: function () { saveRouteFilters(); },
      getState: function () { return state; },
      buildAppCtx: buildAppCtx,
      navigateTo: function (routeId, subOpts) {
        return navigateToRoute(routeId, subOpts);
      },
      openCustomerProfile: function (target) {
        if (root.RGCustomers && typeof root.RGCustomers.openCustomerProfile === 'function') {
          return root.RGCustomers.openCustomerProfile(target, buildAppCtx());
        }
      },
      onAuthChanged: bootAuthenticatedApp
    };
  }

  var I18N = {
    ar: {
      brand: 'ZEYAD OPS',
      nav_dashboard: 'لوحة التحكم',
      nav_reservations: 'الحجوزات',
      nav_customers: 'العملاء',
      nav_knowledge_base: 'مركز المعرفة',
      nav_inactive_reservations: 'الحجوزات غير الفعالة',
      nav_my_followups: 'متابعاتي',
      nav_team_followups: 'متابعات الفريق',
      nav_problems: 'المشكلات',
      nav_monitoring: 'شاشة المراقبة',
      nav_drafts: 'مسوداتي',
      nav_ai_assistant: 'المساعد الذكي',
      nav_reports: 'التقارير والإحصائيات',
      nav_employees: 'المستخدمون',
      nav_activity: 'سجل الأنشطة',
      nav_settings: 'الإعدادات',
      nav_group_ops: 'العمليات الرئيسية',
      nav_group_admin: 'التحليلات والإدارة',
      topbar_search_placeholder: 'بحث برقم الحجز...',
      dash_welcome: 'مرحباً بعودتك، ',
      dash_sub_ops: 'ملخص الأداء التشغيلي ومتابعات الحجوزات الفورية',
      recent_activity: 'أحدث النشاطات',
      recent_reservations: 'أحدث الحجوزات',
      active_problems: 'المشكلات النشطة',
      quick_actions: 'مركز الإجراءات السريعة',
      quick_actions_sub: 'انتقل فوراً لإدارة الحجوزات اليومية أو تصدير التقارير التنفيذية.',
      view_all: 'عرض الكل',
      open_reservations: 'إدارة الحجوزات',
      open_reports: 'التقارير والتصدير',
      logout: 'تسجيل الخروج',
      theme_dark: 'الوضع الليلي',
      theme_light: 'الوضع النهاري',
      lang_toggle: 'EN',
      time_filter: 'الفلتر الزمني',
      range_today: 'اليوم',
      range_7d: 'آخر 7 أيام',
      range_30d: 'آخر 30 يومًا',
      range_month: 'هذا الشهر',
      range_custom: 'نطاق مخصص',
      from_date: 'من تاريخ',
      to_date: 'إلى تاريخ',
      apply: 'تطبيق',
      kpi_total: 'إجمالي الحجوزات',
      kpi_today: 'حجوزات اليوم',
      kpi_new: 'الحجوزات الجديدة',
      kpi_open_problems: 'المشكلات المفتوحة',
      kpi_high_problems: 'المشكلات المرتفعة',
      kpi_today_followups: 'المتابعات اليوم',
      chart_status_dist: 'توزيع الحجوزات حسب الحالة',
      chart_emp_perf: 'أداء الموظفين (المتابعات)',
      chart_daily_fu: 'المتابعات اليومية',
      chart_prb_prio: 'المشكلات حسب الأولوية',
      chart_prb_open_closed: 'المشكلات المفتوحة والمغلقة',
      chart_res_company: 'الحجوزات حسب الشركات',
      chart_emp_comp: 'مقارنة نشاط الموظفين',
      followups_count: 'عدد المتابعات',
      daily_followups: 'المتابعات اليومية',
      problems: 'المشكلات',
      open_problems: 'مفتوحة',
      closed_problems: 'مغلقة / تم الحل',
      reservations: 'الحجوزات',
      assigned_reservations: 'الحجوزات المسندة',
      toggle_columns: 'إظهار / إخفاء الأعمدة',
      pull_reservations: 'سحب الحجوزات',
      export_excel: 'تصدير Excel',
      search_placeholder: 'بحث برقم الحجز، الاسم، الهوية، الجوال، الشركة أو السيارة...',
      res_number_search_placeholder: 'بحث برقم الحجز...',
      res_number_search_label: 'بحث برقم الحجز',
      company: 'الشركة',
      branch: 'الفرع',
      status: 'الحالة',
      employee: 'الموظف',
      priority: 'الأولوية',
      all_companies: 'جميع الشركات',
      all_branches: 'جميع الفروع',
      all_statuses: 'جميع الحالات',
      all_employees: 'جميع الموظفين',
      all_priorities: 'جميع الأولويات',
      unfollowed_only: 'الحجوزات غير المتابعة',
      has_problems_only: 'الحجوزات التي تحتوي على مشكلات',
      reset_filters: 'إعادة ضبط',
      reports_subtitle: 'إعداد وتصدير تقارير Excel وPDF الاحترافية بدعم العربية RTL',
      export_settings_btn: 'إعدادات التصدير (Excel / PDF)',
      generate_report: 'تحديث التقرير',
      refresh: 'تحديث',
      refresh_done: 'تم تحديث البيانات'
    },
    en: {
      brand: 'ZEYAD OPS',
      nav_dashboard: 'Dashboard',
      nav_reservations: 'Reservations',
      nav_customers: 'Customers',
      nav_knowledge_base: 'Knowledge Base',
      nav_inactive_reservations: 'Inactive Reservations',
      nav_my_followups: 'My Follow-Ups',
      nav_team_followups: 'Team Follow-Ups',
      nav_problems: 'Problems',
      nav_monitoring: 'Live Monitoring',
      nav_drafts: 'My Drafts',
      nav_ai_assistant: 'AI Assistant',
      nav_reports: 'Reports & Export',
      nav_employees: 'Users',
      nav_activity: 'Activity Log',
      nav_settings: 'Settings & Sync',
      nav_group_ops: 'Core Operations',
      nav_group_admin: 'Analytics & Admin',
      topbar_search_placeholder: 'Search booking #...',
      dash_welcome: 'Welcome back, ',
      dash_sub_ops: 'Real-time CRM operations & reservation pipeline overview',
      recent_activity: 'Recent Activity',
      recent_reservations: 'Recent Reservations',
      active_problems: 'Active Problems',
      quick_actions: 'Command Center',
      quick_actions_sub: 'Jump straight into active reservations or generate formatted CRM reports.',
      view_all: 'View All',
      open_reservations: 'Reservations',
      open_reports: 'Reports & Export',
      logout: 'Sign Out',
      theme_dark: 'Dark Mode',
      theme_light: 'Light Mode',
      lang_toggle: 'عربي',
      time_filter: 'Time Range',
      range_today: 'Today',
      range_7d: 'Last 7 Days',
      range_30d: 'Last 30 Days',
      range_month: 'This Month',
      range_custom: 'Custom',
      from_date: 'From',
      to_date: 'To',
      apply: 'Apply',
      kpi_total: 'Total Reservations',
      kpi_today: "Today's Reservations",
      kpi_new: 'New Reservations',
      kpi_open_problems: 'Open Problems',
      kpi_high_problems: 'High-Priority Problems',
      kpi_today_followups: "Today's Follow-Ups",
      chart_status_dist: 'Reservations by Status',
      chart_emp_perf: 'Employee Performance',
      chart_daily_fu: 'Daily Follow-Ups',
      chart_prb_prio: 'Problems by Priority',
      chart_prb_open_closed: 'Open vs Closed Problems',
      chart_res_company: 'Reservations by Company',
      chart_emp_comp: 'Employee Activity Comparison',
      followups_count: 'Follow-Ups',
      daily_followups: 'Daily Follow-Ups',
      problems: 'Problems',
      open_problems: 'Open',
      closed_problems: 'Closed / Resolved',
      reservations: 'Reservations',
      assigned_reservations: 'Assigned Reservations',
      toggle_columns: 'Columns',
      pull_reservations: 'Pull Reservations',
      export_excel: 'Export Excel',
      search_placeholder: 'Search booking #, name, ID, phone, company, or car...',
      res_number_search_placeholder: 'Search by reservation #...',
      res_number_search_label: 'Search by reservation number',
      company: 'Company',
      branch: 'Branch',
      status: 'Status',
      employee: 'Employee',
      priority: 'Priority',
      all_companies: 'All Companies',
      all_branches: 'All Branches',
      all_statuses: 'All Statuses',
      all_employees: 'All Employees',
      all_priorities: 'All Priorities',
      unfollowed_only: 'Unfollowed Only',
      has_problems_only: 'With Problems Only',
      reset_filters: 'Reset Filters',
      reports_subtitle: 'Configure and export formatted Excel & RTL Arabic PDF reports',
      export_settings_btn: 'Export Settings (Excel / PDF)',
      generate_report: 'Refresh Report',
      refresh: 'Refresh',
      refresh_done: 'Data refreshed'
    }
  };

  function t(key) {
    var dict = I18N[state.prefs.lang] || I18N.ar;
    return dict[key] || key;
  }

  function savePrefs(userOverride) {
    try {
      var serialized = JSON.stringify(state.prefs);
      localStorage.setItem(PREFS_KEY, serialized);
      localStorage.setItem('rg_crm_reduce_motion', state.prefs.reduceAnimations ? 'true' : 'false');
      var u = userOverride || (root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null);
      if (u && u.id) {
        localStorage.setItem(getUserPrefsStorageKey(u), serialized);
      }
    } catch (_e) {}
  }

  function applyThemeAndLang() {
    var html = document.documentElement;
    var redMotion = Boolean(state.prefs.reduceAnimations);
    html.setAttribute('lang', state.prefs.lang === 'en' ? 'en' : 'ar');
    html.setAttribute('dir', state.prefs.lang === 'en' ? 'ltr' : 'rtl');
    html.setAttribute('data-theme', state.prefs.theme === 'dark' ? 'dark' : 'light');
    html.setAttribute('data-nav-pos', getSidebarPosition());
    html.setAttribute('data-time-format', getTimeFormat());
    html.setAttribute('data-timezone-mode', getTimezoneMode());
    html.setAttribute('data-reservations-view', getReservationsDisplayMode());
    html.dataset.reducedMotion = redMotion ? 'true' : 'false';
    if (redMotion) html.setAttribute('data-reduced-motion', 'true');
    else html.removeAttribute('data-reduced-motion');
    if (state.prefs.theme === 'dark') html.classList.add('dark');
    else html.classList.remove('dark');
    applyUiSimplification(state.uiSimplification, true);
  }

  function toast(message, isError) {
    var stack = document.getElementById('toast-stack');
    if (!stack) return;
    while (stack.children.length >= 2) {
      stack.removeChild(stack.firstChild);
    }
    var el = document.createElement('div');
    el.className = 'toast-item ' + (isError ? 'is-error' : 'is-success');
    el.setAttribute('role', isError ? 'alert' : 'status');
    var iconWrap = document.createElement('span');
    iconWrap.className = 'toast-icon';
    iconWrap.setAttribute('aria-hidden', 'true');
    iconWrap.innerHTML = isError ? renderUiSvgIcon('alert-circle', 16) : renderUiSvgIcon('check-circle', 16);
    var msgEl = document.createElement('span');
    msgEl.className = 'toast-msg';
    msgEl.textContent = String(message || '');
    el.appendChild(iconWrap);
    el.appendChild(msgEl);
    stack.appendChild(el);
    setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 2900);
  }

  var notifUiEpoch = 0;

  function getCombinedNotifEpoch() {
    var apiEp = (root.RGApi && typeof root.RGApi.getNotificationMutationEpoch === 'function')
      ? Number(root.RGApi.getNotificationMutationEpoch() || 0)
      : 0;
    return notifUiEpoch + apiEp;
  }

  function sanitizeClientNotifs(data) {
    if (!data || typeof data !== 'object') return data;
    if (root.RGApi && typeof root.RGApi.filterActiveNotifications === 'function') {
      return root.RGApi.filterActiveNotifications(data);
    }
    return data;
  }

  async function refreshNotifications(opts) {
    if (!root.RGAuth.getUser()) return;
    var startEpoch = getCombinedNotifEpoch();
    var payload = {
      page: Number((opts && opts.page) || (state.notifications && state.notifications.page) || 1),
      pageSize: Number((opts && opts.pageSize) || (state.notifications && state.notifications.pageSize) || 20)
    };
    if (opts && opts.silent) payload.silentRefresh = true;
    if (opts && opts.forceRefresh) payload.forceRefresh = true;
    var res = await root.RGApi.callApi('getNotifications', payload);
    if (!root.RGAuth || !root.RGAuth.getUser()) return;
    if (getCombinedNotifEpoch() !== startEpoch) return;
    if (root.RGApi && typeof root.RGApi.isNotificationMutationInFlight === 'function' && root.RGApi.isNotificationMutationInFlight()) return;
    if (res && res.success && res.data) {
      applyNotificationsState(res.data);
      var openPop = document.getElementById('notif-popover');
      if (openPop && typeof openPop._rgRerender === 'function') {
        openPop._rgRerender();
      }
    }
  }

  function buildThemeToggleHtml(theme, compactOnly) {
    var isDark = theme === 'dark';
    var nextLabel = isDark ? t('theme_light') : t('theme_dark');
    var sunIcon = '<svg class="theme-icon-sun" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
    var moonIcon = '<svg class="theme-icon-moon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
    var iconMarkup = '<span class="theme-toggle-icon-wrap" aria-hidden="true">' + sunIcon + moonIcon + '</span>';
    if (compactOnly) {
      return iconMarkup + '<span class="theme-toggle-label">' + nextLabel + '</span>';
    }
    return iconMarkup + '<span class="topbar-desktop-only theme-toggle-label">' + nextLabel + '</span>';
  }

  function syncThemeButtonsUI() {
    var theme = state.prefs.theme === 'dark' ? 'dark' : 'light';
    var nextLabel = theme === 'dark' ? t('theme_light') : t('theme_dark');

    var topBtn = document.getElementById('theme-toggle-btn');
    if (topBtn) {
      topBtn.setAttribute('aria-label', nextLabel);
      topBtn.setAttribute('title', nextLabel);
      topBtn.setAttribute('data-theme-state', theme);
      var lbl = topBtn.querySelector('.theme-toggle-label');
      if (lbl) lbl.textContent = nextLabel;
    }

    var loginBtn = document.getElementById('login-theme-btn');
    if (loginBtn) {
      loginBtn.setAttribute('aria-label', nextLabel);
      loginBtn.setAttribute('title', nextLabel);
      loginBtn.setAttribute('data-theme-state', theme);
      var lLbl = loginBtn.querySelector('.theme-toggle-label');
      if (lLbl) lLbl.textContent = nextLabel;
    }

    var profileThemeLabel = document.querySelector('#profile-theme-btn .rg-profile-theme-label');
    if (profileThemeLabel) {
      profileThemeLabel.textContent = nextLabel;
    }
  }

  function commitThemeChange(nextTheme) {
    state.prefs.theme = nextTheme === 'dark' ? 'dark' : 'light';
    savePrefs();
    applyThemeAndLang();
    syncThemeButtonsUI();

    var ctx = buildAppCtx();
    if (root.RGDashboard && typeof root.RGDashboard.refreshTheme === 'function') {
      try { root.RGDashboard.refreshTheme(ctx); } catch (_e) {}
    }
    if (root.RGReports && typeof root.RGReports.refreshTheme === 'function') {
      try { root.RGReports.refreshTheme(ctx); } catch (_e2) {}
    }
    try {
      document.dispatchEvent(new CustomEvent('rg:themechange', { detail: { theme: state.prefs.theme } }));
    } catch (_e3) {}

    var curU = root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null;
    if (curU && curU.id) {
      saveLayoutPrefs({ theme: state.prefs.theme }, { reRenderNav: false, persist: true }).catch(function () {});
    }
  }

  function toggleThemeWithReveal(triggerEl) {
    var nextTheme = state.prefs.theme === 'dark' ? 'light' : 'dark';
    var reduced = false;
    try {
      reduced = Boolean(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (_e) {}

    if (reduced || typeof document.startViewTransition !== 'function') {
      commitThemeChange(nextTheme);
      return;
    }

    var x = Math.round((window.innerWidth || 1280) / 2);
    var y = 32;
    if (triggerEl && typeof triggerEl.getBoundingClientRect === 'function') {
      var rect = triggerEl.getBoundingClientRect();
      if (rect.width > 0 || rect.height > 0) {
        x = Math.round(rect.left + rect.width / 2);
        y = Math.round(rect.top + rect.height / 2);
      }
    }

    var vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    var vh = window.innerHeight || document.documentElement.clientHeight || 800;
    var endRadius = Math.ceil(Math.hypot(Math.max(x, vw - x), Math.max(y, vh - y)));

    document.documentElement.classList.add('rg-theme-transitioning');

    var transition;
    try {
      transition = document.startViewTransition(function () {
        commitThemeChange(nextTheme);
      });
    } catch (_err) {
      document.documentElement.classList.remove('rg-theme-transitioning');
      commitThemeChange(nextTheme);
      return;
    }

    transition.ready.then(function () {
      document.documentElement.animate(
        {
          clipPath: [
            'circle(0px at ' + x + 'px ' + y + 'px)',
            'circle(' + endRadius + 'px at ' + x + 'px ' + y + 'px)'
          ]
        },
        {
          duration: 220,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          pseudoElement: '::view-transition-new(root)'
        }
      );
    }).catch(function () {});

    transition.finished.finally(function () {
      document.documentElement.classList.remove('rg-theme-transitioning');
    });
  }

  function closeProfileMenu() {
    var existing = document.getElementById('rg-profile-menu');
    var trigger = document.getElementById('user-profile-menu-btn');
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
    if (existing) {
      existing.remove();
      return true;
    }
    return false;
  }

  function toggleProfileMenu() {
    var existing = document.getElementById('rg-profile-menu');
    if (existing) {
      closeProfileMenu();
      return;
    }

    var existingNotif = document.getElementById('notif-popover');
    if (existingNotif) existingNotif.remove();

    var trigger = document.getElementById('user-profile-menu-btn');
    var user = root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null;
    if (!trigger || !user) return;

    var roleLabels = root.RGCrmCore.ROLE_LABELS[state.prefs.lang] || root.RGCrmCore.ROLE_LABELS.ar;
    var isEn = state.prefs.lang === 'en';

    var menu = document.createElement('div');
    menu.id = 'rg-profile-menu';
    menu.className = 'rg-profile-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', isEn ? 'User Menu' : 'قائمة المستخدم');

    var delNoteHtml = user.activeDelegation
      ? ('<div style="margin-top:4px;font-size:11px;font-weight:700;color:var(--brand-primary);">' +
          (isEn ? 'Temp Supervisor until ' : 'تفويض مشرف مؤقت حتى ') +
          escapeHtml(formatDateTimePref(user.activeDelegation.expiresAt)) +
         '</div>')
      : '';
    var showInstallBtn = !isStandalonePwa();

    menu.innerHTML =
      '<div class="rg-profile-menu-head">' +
        '<div class="sidebar-user-avatar" style="width:38px;height:38px;">' + String(user.name || 'U').charAt(0) + '</div>' +
        '<div style="min-width:0;flex:1;">' +
          '<div class="sidebar-user-name">' + escapeHtml(user.name) + '</div>' +
          '<div class="sidebar-user-role" style="font-size:11px;">' + (roleLabels[user.role] || user.role) + (user.username ? ' · <span class="mono" dir="ltr" style="unicode-bidi:isolate;">@' + escapeHtml(user.username) + '</span>' : '') + '</div>' +
          delNoteHtml +
        '</div>' +
      '</div>' +
      '<div class="rg-profile-menu-items">' +
        '<button type="button" class="rg-menu-item rg-ui-profile-personal" role="menuitem" id="profile-personal-settings-btn">' +
          renderIcon('M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z') +
          '<span>' + (isEn ? 'Personal Account Settings' : 'إعدادات الحساب الشخصي') + '</span>' +
        '</button>' +
        (((getRealUser() || user).role === 'developer')
          ? '<button type="button" class="rg-menu-item rg-ui-edit-dev-btn" role="menuitem" id="profile-edit-developer-btn">' +
              renderIcon('M12 20h9M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z') +
              '<span>' + (isEn ? 'Edit Developer Data' : 'تعديل بيانات المبرمج') + '</span>' +
            '</button>'
          : '') +
        (isNavRouteAllowedForUser({ id: 'my-followups' }, user)
          ? '<button type="button" class="rg-menu-item" role="menuitem" data-profile-route="my-followups">' +
              renderIcon('M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11') +
              '<span>' + t('nav_my_followups') + '</span>' +
            '</button>'
          : '') +
        (isNavRouteAllowedForUser({ id: 'settings' }, user)
          ? '<button type="button" class="rg-menu-item" role="menuitem" data-profile-route="settings">' +
              renderIcon('M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z') +
              '<span>' + t('nav_settings') + '</span>' +
            '</button>'
          : '') +
        (showInstallBtn
          ? ('<button type="button" class="rg-menu-item" role="menuitem" id="profile-pwa-install-btn">' +
               renderIcon('M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3') +
               '<span>' + (isEn ? 'Install App (PWA)' : 'تثبيت التطبيق على الجهاز (PWA)') + '</span>' +
             '</button>')
          : '') +
        '<button type="button" class="rg-menu-item" role="menuitem" id="profile-theme-btn">' +
          renderIcon(state.prefs.theme === 'dark'
            ? 'M12 3v1m0 16v1m9-9h-1M4 12H3m15.364-6.364l-.707.707M6.343 17.657l-.707.707m12.728 0l-.707-.707M6.343 6.343l-.707-.707M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z'
            : 'M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z') +
          '<span class="rg-profile-theme-label">' + (state.prefs.theme === 'dark' ? t('theme_light') : t('theme_dark')) + '</span>' +
        '</button>' +
        '<button type="button" class="rg-menu-item" role="menuitem" id="profile-lang-btn">' +
          renderIcon('M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm0 0v20M2 12h20') +
          '<span>' + (isEn ? 'العربية (RTL)' : 'English (LTR)') + '</span>' +
        '</button>' +
      '</div>' +
      '<div class="rg-profile-menu-foot">' +
        '<button type="button" class="rg-menu-item is-danger" role="menuitem" id="profile-logout-btn">' +
          renderIcon('M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9') +
          '<span>' + t('logout') + '</span>' +
        '</button>' +
      '</div>';

    document.body.appendChild(menu);
    trigger.setAttribute('aria-expanded', 'true');

    var rect = trigger.getBoundingClientRect();
    var vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    var vh = window.innerHeight || document.documentElement.clientHeight || 800;
    var menuW = Math.min(268, vw - 20);
    var isRtl = document.documentElement.getAttribute('dir') !== 'ltr';
    var leftPos = isRtl ? (rect.right - menuW) : rect.left;
    if (leftPos + menuW > vw - 10) leftPos = vw - 10 - menuW;
    if (leftPos < 10) leftPos = 10;
    var menuH = menu.offsetHeight || 290;
    var navPos = getSidebarPosition();
    var openBelow = navPos === 'top' || (rect.top < menuH + 22 && (vh - rect.bottom) >= menuH + 22);
    var topPos = openBelow
      ? Math.min(vh - menuH - 12, rect.bottom + 8)
      : Math.max(12, Math.min(vh - menuH - 12, rect.top - menuH - 10));

    menu.style.width = menuW + 'px';
    menu.style.left = Math.round(leftPos) + 'px';
    menu.style.top = Math.round(topPos) + 'px';

    var profPersonalBtn = document.getElementById('profile-personal-settings-btn');
    if (profPersonalBtn) {
      profPersonalBtn.addEventListener('click', function () {
        closeProfileMenu();
        var sb = document.getElementById('app-sidebar');
        var ov = document.getElementById('sidebar-overlay');
        if (sb) sb.classList.remove('mobile-open');
        if (ov) ov.classList.remove('active');
        openPersonalAccountSettingsModal();
      });
    }

    var profEditDevBtn = document.getElementById('profile-edit-developer-btn');
    if (profEditDevBtn) {
      profEditDevBtn.addEventListener('click', function () {
        closeProfileMenu();
        var sb = document.getElementById('app-sidebar');
        var ov = document.getElementById('sidebar-overlay');
        if (sb) sb.classList.remove('mobile-open');
        if (ov) ov.classList.remove('active');
        if (root.RGEmployees && typeof root.RGEmployees.openEditDeveloperModal === 'function') {
          root.RGEmployees.openEditDeveloperModal(buildAppCtx(), function () { renderRoute(); });
        }
      });
    }

    var profPwaBtn = document.getElementById('profile-pwa-install-btn');
    if (profPwaBtn) {
      profPwaBtn.addEventListener('click', function () {
        closeProfileMenu();
        openPwaInstallFlow();
      });
    }

    menu.querySelectorAll('[data-profile-route]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var r = btn.getAttribute('data-profile-route');
        closeProfileMenu();
        var sb = document.getElementById('app-sidebar');
        var ov = document.getElementById('sidebar-overlay');
        if (sb) sb.classList.remove('mobile-open');
        if (ov) ov.classList.remove('active');
        requestCloseWithGuard(function () {
          state.route = r;
          renderRoute();
        });
      });
    });

    var profThemeBtn = document.getElementById('profile-theme-btn');
    if (profThemeBtn) {
      profThemeBtn.addEventListener('click', function () {
        closeProfileMenu();
        toggleThemeWithReveal(document.getElementById('theme-toggle-btn') || trigger);
      });
    }

    var profLangBtn = document.getElementById('profile-lang-btn');
    if (profLangBtn) {
      profLangBtn.addEventListener('click', function () {
        closeProfileMenu();
        var topLang = document.getElementById('lang-toggle-btn');
        if (topLang) topLang.click();
      });
    }

    var profLogoutBtn = document.getElementById('profile-logout-btn');
    if (profLogoutBtn) {
      profLogoutBtn.addEventListener('click', function () {
        closeProfileMenu();
        var topLogout = document.getElementById('logout-btn');
        if (topLogout) topLogout.click();
      });
    }
  }

  function closeNotificationsPopover() {
    var pop = document.getElementById('notif-popover');
    var toggleBtn = document.getElementById('notif-toggle-btn');
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'false');
    if (pop) {
      pop.remove();
      return true;
    }
    return false;
  }

  function toggleNotificationsPopover() {
    var existing = document.getElementById('notif-popover');
    if (existing) {
      closeNotificationsPopover();
      return;
    }
    closeProfileMenu();
    if (root.RGCrmDropdowns && root.RGCrmDropdowns.closeActive) {
      root.RGCrmDropdowns.closeActive();
    }

    var toggleBtn = document.getElementById('notif-toggle-btn');
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'true');

    var pop = document.createElement('div');
    pop.id = 'notif-popover';
    pop.className = 'notif-popover';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', state.prefs.lang === 'en' ? 'Notifications' : 'الإشعارات');
    var escNotif = function (val) {
      return String(val === null || val === undefined ? '' : val)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    };

    function renderNotifPopoverHtml() {
      var isEnNotif = state.prefs.lang === 'en';
      var curItems = (state.notifications && state.notifications.items) || [];
      var curPage = Math.max(1, Number((state.notifications && state.notifications.page) || 1));
      var curPageSize = Math.max(1, Number((state.notifications && state.notifications.pageSize) || 20));
      var curTotal = Number((state.notifications && state.notifications.total != null) ? state.notifications.total : curItems.length);
      var totalNotifPages = Math.max(1, Math.ceil(curTotal / curPageSize));
      return (
        '<div class="notif-popover-head">' +
          '<div style="display:flex;align-items:center;gap:8px;">' +
            '<strong>' + (isEnNotif ? 'Notifications' : 'الإشعارات') + '</strong>' +
            '<span class="status-tag status-danger tabular-nums" id="notif-popover-unread-tag">' + (state.notifications.unreadCount || 0) + '</span>' +
          '</div>' +
          '<div class="notif-head-actions">' +
            '<button type="button" class="btn btn-sm" id="notif-dnd-toggle" title="' + (isEnNotif ? 'Do Not Disturb' : 'عدم الإزعاج') + '">' +
              ((typeof localStorage !== 'undefined' && localStorage.getItem('zeyad_notif_dnd') === '1') ? (isEnNotif ? 'DND On' : 'صامت') : (isEnNotif ? 'Alert On' : 'مفعل')) +
            '</button>' +
            '<button type="button" class="btn btn-sm" id="notif-mark-all">' + (isEnNotif ? 'Mark all read' : 'تحديد الكل كمقروء') + '</button>' +
            (curItems.length > 0
              ? '<button type="button" class="btn btn-sm btn-danger" id="notif-delete-all" data-confirm="0">' + (isEnNotif ? 'Delete all' : 'حذف الكل') + '</button>'
              : '') +
          '</div>' +
        '</div>' +
        (curItems.length === 0
          ? '<div class="empty-state" style="padding:20px;">' + (isEnNotif ? 'No notifications right now.' : 'لا توجد إشعارات حاليًا.') + '</div>'
          : curItems.map(function (n) {
              var target = (root.RGCrmCore && root.RGCrmCore.resolveNotificationTarget)
                ? root.RGCrmCore.resolveNotificationTarget(n)
                : { kind: 'none', entityId: '' };
              var isMention = n.type === 'mention';
              var actionHint = target.kind === 'problem'
                ? ('<span style="font-size:11px;color:var(--brand-primary);font-weight:700;">' + (isEnNotif ? 'View problem →' : 'اضغط لاستعراض المشكلة ←') + '</span>')
                : (target.kind === 'reservation' ? ('<span style="font-size:11px;color:var(--brand-primary);font-weight:700;">' + (isEnNotif ? 'Open booking →' : 'اضغط لفتح الحجز ←') + '</span>') : '');
              return '<div class="notif-item-wrap' + (n.isRead ? '' : ' unread') + (isMention ? ' is-mention' : '') + '" data-nid-wrap="' + escNotif(n.id) + '">' +
                '<button type="button" class="notif-item-main" data-nid="' + escNotif(n.id) + '" style="text-align:start;font-family:inherit;">' +
                  '<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;width:100%;">' +
                    '<strong>' + escNotif(n.title) + '</strong>' +
                    (isMention ? '<span class="rg-mention-badge">@</span>' : '') +
                  '</div>' +
                  '<span style="font-size:12.5px;color:var(--text-secondary);">' + escNotif(n.message) + '</span>' +
                  '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;width:100%;">' +
                    '<span class="mono" style="font-size:11px;color:var(--text-muted);">' + escNotif(formatDateTimePref(n.createdAt)) + '</span>' +
                    actionHint +
                  '</div>' +
                '</button>' +
                '<button type="button" class="btn btn-sm btn-danger notif-delete-btn" data-del-nid="' + escNotif(n.id) + '" title="' + (isEnNotif ? 'Delete notification' : 'حذف الإشعار') + '" aria-label="' + (isEnNotif ? 'Delete notification' : 'حذف الإشعار') + '">✕</button>' +
              '</div>';
            }).join('')) +
        ((root.RGCrmCore && typeof root.RGCrmCore.renderResultsCounterHtml === 'function')
          ? root.RGCrmCore.renderResultsCounterHtml({
              id: 'notif-results-counter',
              total: curTotal,
              displayedCount: curItems.length,
              page: curPage,
              pageSize: curPageSize,
              isFiltered: false,
              lang: state.prefs.lang,
              entityLabelAr: 'إشعار',
              entityLabelEn: 'notifications'
            })
          : '') +
        (totalNotifPages > 1
          ? '<div class="pagination-bar" style="padding:8px 12px;border-top:1px solid var(--border-hairline);">' +
              '<span class="meta-inline">' + (isEnNotif ? 'Page ' : 'صفحة ') + curPage + (isEnNotif ? ' of ' : ' من ') + totalNotifPages + '</span>' +
              '<div style="display:flex;gap:6px;">' +
                '<button type="button" class="btn btn-sm" id="notif-prev-page"' + (curPage <= 1 ? ' disabled' : '') + '>' + (isEnNotif ? 'Previous' : 'السابق') + '</button>' +
                '<button type="button" class="btn btn-sm" id="notif-next-page"' + (curPage >= totalNotifPages ? ' disabled' : '') + '>' + (isEnNotif ? 'Next' : 'التالي') + '</button>' +
              '</div>' +
            '</div>'
          : '')
      );
    }

    function bindNotifPopoverEvents() {
      var isEnNotif = state.prefs.lang === 'en';
      var dndBtn = pop.querySelector('#notif-dnd-toggle');
      if (dndBtn) {
        dndBtn.addEventListener('click', function () {
          var isDnd = false;
          try {
            isDnd = localStorage.getItem('zeyad_notif_dnd') === '1';
            localStorage.setItem('zeyad_notif_dnd', isDnd ? '0' : '1');
          } catch (_e) {}
          dndBtn.textContent = !isDnd ? (isEnNotif ? 'DND On' : 'صامت') : (isEnNotif ? 'Alert On' : 'مفعل');
        });
      }
      var markAllBtn = pop.querySelector('#notif-mark-all');
      if (markAllBtn) {
        markAllBtn.addEventListener('click', function () {
          withActionLock(markAllBtn, 'markNotificationRead:ALL', function () {
            var nextItems = (state.notifications.items || []).map(function (n) {
              return Object.assign({}, n, { isRead: true });
            });
            applyNotificationsState({ items: nextItems, unreadCount: 0 });
            if (root.RGApi.applyOptimisticMutation) {
              root.RGApi.applyOptimisticMutation('markNotificationRead', { markAll: true });
            }
            closeNotificationsPopover();
            return root.RGApi.callApi('markAllNotificationsRead', {}).catch(function () {
              return root.RGApi.callApi('markNotificationRead', { markAll: true, _keepOptimisticCache: true });
            });
          });
        });
      }

      var delAllBtn = pop.querySelector('#notif-delete-all');
      if (delAllBtn) {
        delAllBtn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          if (delAllBtn.getAttribute('data-confirm') !== '1') {
            delAllBtn.setAttribute('data-confirm', '1');
            delAllBtn.textContent = isEnNotif ? 'Confirm delete all?' : 'تأكيد حذف الكل؟';
            setTimeout(function () {
              if (document.body.contains(delAllBtn)) {
                delAllBtn.setAttribute('data-confirm', '0');
                delAllBtn.textContent = isEnNotif ? 'Delete all' : 'حذف الكل';
              }
            }, 4000);
            return;
          }
          withActionLock(delAllBtn, 'deleteNotification:ALL', function () {
            notifUiEpoch += 1;
            var opEpoch = notifUiEpoch;
            applyNotificationsState({ items: [], unreadCount: 0 });
            if (root.RGApi.applyOptimisticMutation) {
              root.RGApi.applyOptimisticMutation('deleteNotification', { deleteAll: true });
            }
            pop._rgRerender();
            toast(isEnNotif ? 'All notifications deleted.' : 'تم حذف جميع الإشعارات.');
            return root.RGApi.callApi('deleteNotification', { deleteAll: true, _keepOptimisticCache: true }).then(function (resp) {
              if (!resp || !resp.success) {
                toast((resp && resp.message) || (isEnNotif ? 'Failed to delete notifications.' : 'تعذر حذف الإشعارات.'), true);
                notifUiEpoch += 1;
                refreshNotifications({ forceRefresh: true });
              } else if (opEpoch === notifUiEpoch && resp.data && Array.isArray(resp.data.items)) {
                applyNotificationsState({ items: resp.data.items, unreadCount: Number(resp.data.unreadCount || 0) });
                if (document.body.contains(pop)) pop._rgRerender();
              }
            }).catch(function () {
              toast(isEnNotif ? 'Network error deleting notifications.' : 'تعذر الاتصال بالخادم أثناء حذف الإشعارات.', true);
              notifUiEpoch += 1;
              refreshNotifications({ forceRefresh: true });
            });
          });
        });
      }

      pop.querySelectorAll('.notif-delete-btn').forEach(function (delBtn) {
        delBtn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          var delId = delBtn.getAttribute('data-del-nid');
          if (!delId) return;
          withActionLock(delBtn, 'deleteNotification:' + delId, function () {
            notifUiEpoch += 1;
            var opEpoch = notifUiEpoch;
            var nextItems = (state.notifications.items || []).filter(function (n) { return n && n.id !== delId; });
            var nextUnread = nextItems.filter(function (n) { return n && !n.isRead; }).length;
            applyNotificationsState({ items: nextItems, unreadCount: nextUnread });
            if (root.RGApi.applyOptimisticMutation) {
              root.RGApi.applyOptimisticMutation('deleteNotification', { notificationId: delId });
            }
            pop._rgRerender();
            toast(isEnNotif ? 'Notification deleted.' : 'تم حذف الإشعار.');
            return root.RGApi.callApi('deleteNotification', { notificationId: delId, _keepOptimisticCache: true }).then(function (resp) {
              if (!resp || !resp.success) {
                toast((resp && resp.message) || (isEnNotif ? 'Failed to delete notification.' : 'تعذر حذف الإشعار.'), true);
                notifUiEpoch += 1;
                refreshNotifications({ forceRefresh: true });
              } else if (opEpoch === notifUiEpoch && resp.data && Array.isArray(resp.data.items)) {
                applyNotificationsState({ items: resp.data.items, unreadCount: Number(resp.data.unreadCount || 0) });
                if (document.body.contains(pop)) pop._rgRerender();
              }
            }).catch(function () {
              toast(isEnNotif ? 'Network error deleting notification.' : 'تعذر الاتصال بالخادم أثناء حذف الإشعار.', true);
              notifUiEpoch += 1;
              refreshNotifications({ forceRefresh: true });
            });
          });
        });
      });

      pop.querySelectorAll('[data-nid]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var nid = btn.getAttribute('data-nid');
          var curItems = (state.notifications && state.notifications.items) || [];
          var notif = curItems.find(function (x) { return x && x.id === nid; }) || null;
          closeNotificationsPopover();

          if (notif && !notif.isRead) {
            var nextItems = (state.notifications.items || []).map(function (n) {
              return n.id === nid ? Object.assign({}, n, { isRead: true }) : n;
            });
            var nextUnread = nextItems.filter(function (n) { return !n.isRead; }).length;
            applyNotificationsState({ items: nextItems, unreadCount: nextUnread });
            if (root.RGApi.applyOptimisticMutation) {
              root.RGApi.applyOptimisticMutation('markNotificationRead', { notificationId: nid });
            }
            root.RGApi.callApi('markNotificationRead', { notificationId: nid, _keepOptimisticCache: true }).catch(function () {});
          }

          if (!notif) return;
          var target = (root.RGCrmCore && root.RGCrmCore.resolveNotificationTarget)
            ? root.RGCrmCore.resolveNotificationTarget(notif)
            : { kind: 'none', entityId: '' };

          var ctx = buildAppCtx();
          if (target.kind === 'problem' && root.RGProblems && root.RGProblems.openProblemById) {
            if (state.route !== 'problems') {
              state.route = 'problems';
              renderRoute();
            }
            root.RGProblems.openProblemById(target.entityId, ctx, function () {
              if (state.route === 'problems') renderRoute();
            });
          } else if (target.kind === 'reservation' && root.RGReservations && root.RGReservations.openReservationDrawer) {
            var empCached = root.RGApi.getCachedData ? root.RGApi.getCachedData('getEmployees', {}, true) : null;
            var emps = (empCached && empCached.items) || [];
            root.RGReservations.openReservationDrawer(target.entityId, ctx, emps, function () {
              renderRoute();
            });
          }
        });
      });

      var notifPrevBtn = pop.querySelector('#notif-prev-page');
      if (notifPrevBtn) {
        notifPrevBtn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          var curP = Math.max(1, Number((state.notifications && state.notifications.page) || 1));
          if (curP > 1) {
            state.notifications.page = curP - 1;
            refreshNotifications({ page: state.notifications.page, pageSize: state.notifications.pageSize || 20, forceRefresh: true });
          }
        });
      }
      var notifNextBtn = pop.querySelector('#notif-next-page');
      if (notifNextBtn) {
        notifNextBtn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          var curP = Math.max(1, Number((state.notifications && state.notifications.page) || 1));
          var pSz = Math.max(1, Number((state.notifications && state.notifications.pageSize) || 20));
          var curT = Number((state.notifications && state.notifications.total) || 0);
          var tP = Math.max(1, Math.ceil(curT / pSz));
          if (curP < tP) {
            state.notifications.page = curP + 1;
            refreshNotifications({ page: state.notifications.page, pageSize: pSz, forceRefresh: true });
          }
        });
      }
    }

    pop._rgRerender = function () {
      pop.innerHTML = renderNotifPopoverHtml();
      bindNotifPopoverEvents();
    };
    pop.innerHTML = renderNotifPopoverHtml();
    document.body.appendChild(pop);
    bindNotifPopoverEvents();
  }

  async function renderActivityLog(container, ctx) {
    var actState = (ctx && ctx.state && ctx.state.activityLog) ? ctx.state.activityLog : { page: 1, pageSize: 20 };
    actState.page = Math.max(1, Number(actState.page || 1));
    actState.pageSize = 20;
    if (ctx && ctx.state) ctx.state.activityLog = actState;
    var isEn = ctx && ctx.lang === 'en';
    var res = await root.RGApi.callApi('getActivityLogs', {
      page: actState.page,
      pageSize: actState.pageSize,
      abortKey: 'act:logs'
    });
    if (res && res.aborted) return;
    if (!res || !res.success) {
      var errMsg = (res && res.message) || 'تعذر تحميل سجل النشاطات.';
      container.innerHTML =
        '<div class="surface-card">' +
          '<div class="section-header"><div><h2 class="section-title">' + ctx.t('nav_activity') + '</h2></div></div>' +
          '<div class="rg-error-banner" role="alert">' +
            '<div class="rg-error-banner-body">' +
              '<div class="rg-error-banner-title">تعذر تحميل البيانات</div>' +
              '<div class="rg-error-banner-msg">' + escapeHtml(errMsg) + '</div>' +
            '</div>' +
            '<button type="button" class="btn btn-sm btn-primary" id="act-retry-btn">إعادة المحاولة</button>' +
          '</div>' +
        '</div>';
      var actRetryBtn = document.getElementById('act-retry-btn');
      if (actRetryBtn) {
        actRetryBtn.addEventListener('click', function () {
          renderActivityLog(container, ctx);
        });
      }
      return;
    }
    var items = (res.data && res.data.items) || [];
    var totalLogs = Number((res.data && res.data.total != null) ? res.data.total : items.length);
    var totalLogPages = Math.max(1, Math.ceil(totalLogs / actState.pageSize));
    var filterQuery = String(actState.query || '').trim();
    var filterAction = String(actState.actionType || '').trim();
    var actionTypes = Array.from(new Set(items.map(function (l) { return String(l.actionType || '').trim(); }).filter(Boolean)));
    var filteredItems = items.filter(function (l) {
      if (filterAction && String(l.actionType || '') !== filterAction) return false;
      if (!filterQuery) return true;
      var qLower = filterQuery.toLowerCase();
      var hay = [l.userName, l.actionType, l.entityType, l.entityId, l.details].join(' ').toLowerCase();
      return hay.indexOf(qLower) !== -1;
    });

    var totalDiffEvents = filteredItems.filter(function (l) { return Array.isArray(l.changes) && l.changes.length > 0; }).length;
    var uniqueUsersCount = Array.from(new Set(filteredItems.map(function (l) { return String(l.userName || '').trim(); }).filter(Boolean))).length;

    container.innerHTML =
      '<div class="surface-card rg-stagger-in" style="display:flex;flex-direction:column;gap:14px;">' +
        '<div class="section-header">' +
          '<div>' +
            '<h2 class="section-title">' + ctx.t('nav_activity') + '</h2>' +
            '<p class="section-subtitle">' + (isEn ? 'Immutable audit trail across all CRM operations with before/after field diffs.' : 'سجل غير قابل للتعديل أو الحذف لجميع عمليات النظام مع مقارنة القيم قبل وبعد التعديل.') + '</p>' +
          '</div>' +
          '<span class="status-tag status-info">' + (isEn ? 'Audit Protected' : 'سجل موثق') + '</span>' +
        '</div>' +
        '<div class="rg-activity-summary-strip">' +
          '<div class="rg-activity-stat-pill"><span class="lbl">' + (isEn ? 'Total Records' : 'إجمالي السجلات') + '</span><strong class="val tabular-nums">' + totalLogs + '</strong></div>' +
          '<div class="rg-activity-stat-pill"><span class="lbl">' + (isEn ? 'Displayed Events' : 'الأحداث المعروضة') + '</span><strong class="val tabular-nums">' + filteredItems.length + '</strong></div>' +
          '<div class="rg-activity-stat-pill"><span class="lbl">' + (isEn ? 'Active Operators' : 'الموظفون النشطون') + '</span><strong class="val tabular-nums">' + uniqueUsersCount + '</strong></div>' +
          '<div class="rg-activity-stat-pill"><span class="lbl">' + (isEn ? 'Field Diff Audits' : 'عمليات مقارنة الحقول') + '</span><strong class="val tabular-nums">' + totalDiffEvents + '</strong></div>' +
        '</div>' +
        '<div class="rg-filter-toolbar-shell">' +
          '<div class="rg-filter-primary-row">' +
            '<div class="rg-res-search-field rg-filter-search-main">' +
              '<span class="rg-res-search-icon" aria-hidden="true">' + renderUiSvgIcon('search', 15) + '</span>' +
              '<input type="search" class="input" id="act-filter-input" value="' + escapeHtml(filterQuery) + '" placeholder="' + (isEn ? 'Filter current page by user, entity, or details...' : 'تصفية الصفحة الحالية بالمستخدم أو العنصر أو التفاصيل...') + '">' +
            '</div>' +
            (actionTypes.length > 0
              ? ('<select class="select rg-filter-inline-select" id="act-action-select" aria-label="' + (isEn ? 'Operation Type' : 'نوع العملية') + '">' +
                  '<option value="">' + (isEn ? 'All Operations' : 'جميع أنواع العمليات') + '</option>' +
                  actionTypes.map(function (at) {
                    return '<option value="' + escapeHtml(at) + '"' + (filterAction === at ? ' selected' : '') + '>' + escapeHtml(at) + '</option>';
                  }).join('') +
                '</select>')
              : '') +
            ((filterQuery || filterAction)
              ? '<button type="button" class="btn btn-sm" id="act-filter-clear">' + (isEn ? 'Reset' : 'إعادة ضبط') + '</button>'
              : '') +
          '</div>' +
        '</div>' +
        (filteredItems.length === 0
          ? ('<div class="rg-empty-state is-compact">' +
               '<div class="rg-empty-icon" aria-hidden="true">' + renderUiSvgIcon('activity', 22) + '</div>' +
               '<h3 class="rg-empty-title">' + (isEn ? 'No matching activity records found' : 'لا توجد نشاطات مطابقة للبحث') + '</h3>' +
               '<p class="rg-empty-desc">' + (isEn ? 'Try clearing the operation filter or searching for another user or reservation ID.' : 'جرّب مسح فلتر نوع العملية أو البحث باسم موظف أو رقم حجز آخر.') + '</p>' +
             '</div>')
          : '<div class="table-wrap"><table class="data-table"><thead><tr>' +
              '<th>' + (isEn ? 'User' : 'المستخدم') + '</th>' +
              '<th>' + (isEn ? 'Operation' : 'نوع العملية') + '</th>' +
              '<th>' + (isEn ? 'Entity' : 'العنصر المرتبط') + '</th>' +
              '<th>' + (isEn ? 'Details & Diffs (Before -> After)' : 'التفاصيل والفروقات (قبل ← بعد)') + '</th>' +
              '<th>' + (isEn ? 'Date' : 'التاريخ') + '</th>' +
              '<th>' + (isEn ? 'Time' : 'الوقت') + '</th>' +
            '</tr></thead><tbody>' +
              filteredItems.map(function (l) {
                var changes = Array.isArray(l.changes) ? l.changes : [];
                var actLower = String(l.actionType || '').toLowerCase();
                var actBadgeCls = actLower.indexOf('حذف') !== -1 || actLower.indexOf('delete') !== -1 || actLower.indexOf('إلغاء') !== -1
                  ? 'status-danger'
                  : (actLower.indexOf('تسجيل') !== -1 || actLower.indexOf('login') !== -1 || actLower.indexOf('إنشاء') !== -1 || actLower.indexOf('create') !== -1
                    ? 'status-ok'
                    : (actLower.indexOf('إسناد') !== -1 || actLower.indexOf('assign') !== -1 || actLower.indexOf('تعديل') !== -1 || actLower.indexOf('update') !== -1
                      ? 'status-warn'
                      : 'status-info'));
                var uInitial = String(l.userName || '؟').trim().charAt(0) || '؟';
                var diffsHtml = changes.length > 0
                  ? ('<div class="rg-audit-diffs">' +
                      changes.map(function (ch) {
                        return '<span class="rg-diff-chip">' +
                          '<span class="rg-diff-label">' + escapeHtml(ch.label || ch.field || '') + ':</span> ' +
                          '<span class="rg-diff-before">' + escapeHtml(ch.before != null ? ch.before : '-') + '</span>' +
                          '<span class="rg-diff-arrow" aria-hidden="true">←</span>' +
                          '<span class="rg-diff-after">' + escapeHtml(ch.after != null ? ch.after : '-') + '</span>' +
                        '</span>';
                      }).join('') +
                    '</div>')
                  : '';
                return '<tr>' +
                  '<td><div style="display:flex;align-items:center;gap:8px;"><span class="rg-avatar-xs" aria-hidden="true">' + escapeHtml(uInitial) + '</span><strong>' + escapeHtml(l.userName) + '</strong></div></td>' +
                  '<td><span class="status-tag ' + actBadgeCls + '">' + escapeHtml(l.actionType) + '</span></td>' +
                  '<td class="mono tabular-nums">' + escapeHtml(l.entityType ? l.entityType + ': ' + l.entityId : '-') + '</td>' +
                  '<td><div>' + escapeHtml(l.details || '-') + '</div>' + diffsHtml + '</td>' +
                  '<td class="mono tabular-nums" style="white-space:nowrap;">' + escapeHtml(root.RGCrmCore && root.RGCrmCore.formatDisplayDate ? root.RGCrmCore.formatDisplayDate(l.logDate) : l.logDate) + '</td>' +
                  '<td class="mono tabular-nums" style="white-space:nowrap;">' + escapeHtml(ctx.formatTime ? ctx.formatTime(l.logTime) : l.logTime) + '</td>' +
                '</tr>';
              }).join('') +
            '</tbody></table></div>') +
        ((root.RGCrmCore && typeof root.RGCrmCore.renderResultsCounterHtml === 'function')
          ? root.RGCrmCore.renderResultsCounterHtml({
              id: 'act-results-counter',
              total: totalLogs,
              displayedCount: filteredItems.length,
              page: actState.page,
              pageSize: actState.pageSize,
              isFiltered: Boolean(filterQuery || filterAction),
              lang: ctx && ctx.lang,
              entityLabelAr: 'سجل',
              entityLabelEn: 'logs'
            })
          : '') +
        (totalLogPages > 1
          ? '<div class="pagination-bar" style="margin-top:8px;">' +
              '<span class="meta-inline tabular-nums">' + (isEn ? 'Page ' : 'صفحة ') + actState.page + (isEn ? ' of ' : ' من ') + totalLogPages + '</span>' +
              '<div style="display:flex;gap:8px;">' +
                '<button type="button" class="btn btn-sm" id="act-prev-page"' + (actState.page <= 1 ? ' disabled' : '') + '>' + (isEn ? 'Previous' : 'السابق') + '</button>' +
                '<button type="button" class="btn btn-sm" id="act-next-page"' + (actState.page >= totalLogPages ? ' disabled' : '') + '>' + (isEn ? 'Next' : 'التالي') + '</button>' +
              '</div>' +
            '</div>'
          : '') +
      '</div>';

    var actFilterInput = container.querySelector('#act-filter-input');
    if (actFilterInput) {
      actFilterInput.addEventListener('input', function () {
        actState.query = actFilterInput.value;
        var pos = actFilterInput.selectionStart;
        renderActivityLog(container, ctx).then(function () {
          var nextIn = container.querySelector('#act-filter-input');
          if (nextIn) {
            nextIn.focus();
            if (typeof pos === 'number' && typeof nextIn.setSelectionRange === 'function') {
              try { nextIn.setSelectionRange(pos, pos); } catch (_eSel) {}
            }
          }
        });
      });
    }
    var actActionSel = container.querySelector('#act-action-select');
    if (actActionSel) {
      actActionSel.addEventListener('change', function () {
        actState.actionType = actActionSel.value;
        renderActivityLog(container, ctx);
      });
    }
    var actClearBtn = container.querySelector('#act-filter-clear');
    if (actClearBtn) {
      actClearBtn.addEventListener('click', function () {
        actState.query = '';
        actState.actionType = '';
        renderActivityLog(container, ctx);
      });
    }
    var actPrev = container.querySelector('#act-prev-page');
    if (actPrev) {
      actPrev.addEventListener('click', function () {
        if (actState.page > 1) {
          actState.page -= 1;
          renderActivityLog(container, ctx);
        }
      });
    }
    var actNext = container.querySelector('#act-next-page');
    if (actNext) {
      actNext.addEventListener('click', function () {
        if (actState.page < totalLogPages) {
          actState.page += 1;
          renderActivityLog(container, ctx);
        }
      });
    }
  }

  function cleanAutoBindQueryFromAddressBar() {
    try {
      if (!window.location.search || !window.history || !window.history.replaceState) return;
      var q = window.location.search.replace(/^\?/, '').split('&').filter(function (part) {
        var k = part.split('=')[0];
        return k && k !== 'gasUrl' && k !== 'gas' && k !== 'api';
      });
      var nextSearch = q.length ? ('?' + q.join('&')) : '';
      var nextUrl = window.location.pathname + nextSearch + (window.location.hash || '');
      window.history.replaceState(null, '', nextUrl);
    } catch (e) {}
  }

  function clearUiSimplificationClasses() {
    var html = document.documentElement;
    if (!html || !html.classList) return;
    Array.from(html.classList).forEach(function (cls) {
      if (cls && cls.indexOf('rg-ui-hide-') === 0) {
        html.classList.remove(cls);
      }
    });
  }

  function renderLoginScreen() {
    clearUiSimplificationClasses();
    var appRoot = document.getElementById('app-root');
    var connInfo = root.RGApi.getConnectionInfo ? root.RGApi.getConnectionInfo() : { url: root.RGApi.getGasUrl(), source: '', defaultUrl: '' };
    var isBackendLive = Boolean(root.RGApi.isBackendConnected && root.RGApi.isBackendConnected());
    var isLive = Boolean(isBackendLive || connInfo.url);
    var isEn = state.prefs.lang === 'en';
    cleanAutoBindQueryFromAddressBar();
    if (isLive && root.RGApi.warmUpGas) {
      root.RGApi.warmUpGas();
    }

    var eyeIconSvg = '<svg class="auth-eye-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';

    appRoot.innerHTML =
      '<main class="auth-screen">' +
        '<section class="auth-shell">' +
          '<div class="auth-form-panel">' +
            '<div class="auth-form-container">' +
              '<header class="auth-panel-topbar">' +
                '<div class="auth-panel-brand">' +
                  '<div class="auth-panel-brand-copy">' +
                    '<span class="auth-panel-brand-name" dir="ltr">ZEYAD OPS</span>' +
                    '<span class="auth-panel-brand-sub" dir="ltr">Personal Operations Center</span>' +
                  '</div>' +
                '</div>' +
                '<div class="auth-toolbar-mini">' +
                  '<button type="button" class="btn btn-sm theme-toggle-btn" id="login-theme-btn" data-theme-state="' + (state.prefs.theme === 'dark' ? 'dark' : 'light') + '" aria-label="' + (state.prefs.theme === 'dark' ? t('theme_light') : t('theme_dark')) + '" title="' + (state.prefs.theme === 'dark' ? t('theme_light') : t('theme_dark')) + '">' + buildThemeToggleHtml(state.prefs.theme, true) + '</button>' +
                  '<button type="button" class="btn btn-sm" id="login-lang-btn">' + t('lang_toggle') + '</button>' +
                '</div>' +
              '</header>' +
              '<div class="auth-form-core">' +
                '<div class="auth-form-header">' +
                  '<h1>' + (isEn ? 'Sign In' : 'تسجيل الدخول') + '</h1>' +
                  '<p>' + (isEn ? 'Enter your work account credentials to continue' : 'أدخل بيانات حسابك الوظيفي للمتابعة') + '</p>' +
                '</div>' +
                '<form id="login-form" novalidate class="auth-login-form">' +
                  '<div class="form-group">' +
                    '<label class="form-label" for="login-username">' + (isEn ? 'Username' : 'اسم المستخدم') + '</label>' +
                    '<input class="input mono auth-input" id="login-username" dir="ltr" lang="en" autocapitalize="none" spellcheck="false" autocomplete="username" placeholder="admin" required>' +
                  '</div>' +
                  '<div class="form-group">' +
                    '<label class="form-label" for="login-password">' + (isEn ? 'Password' : 'كلمة المرور') + '</label>' +
                    '<div class="password-field-wrap">' +
                      '<input class="input auth-input" type="password" id="login-password" dir="ltr" lang="en" autocomplete="current-password" placeholder="••••••••" required>' +
                      '<button type="button" class="password-toggle-btn" id="toggle-login-password" aria-label="' + (isEn ? 'Show password' : 'إظهار كلمة المرور') + '">' + eyeIconSvg + '<span class="auth-pwd-toggle-text">' + (isEn ? 'Show' : 'إظهار') + '</span></button>' +
                    '</div>' +
                  '</div>' +
                  '<div id="login-error" class="form-error hidden" role="alert"></div>' +
                  '<button type="submit" class="btn btn-primary auth-submit-btn" id="login-submit-btn">' + (isEn ? 'Sign In to System' : 'دخول إلى النظام') + '</button>' +
                '</form>' +
                (!isLive ? (
                  '<div class="auth-mode-box">' +
                    '<div class="auth-demo-quick">' +
                      '<button type="button" class="btn btn-sm demo-fill-btn" data-u="developer" data-p="Dev@123">' + (isEn ? 'Developer' : 'المبرمج (developer)') + '</button>' +
                      '<button type="button" class="btn btn-sm demo-fill-btn" data-u="admin" data-p="Admin@123">' + (isEn ? 'Admin' : 'المدير (admin)') + '</button>' +
                      '<button type="button" class="btn btn-sm demo-fill-btn" data-u="supervisor" data-p="Super@123">' + (isEn ? 'Supervisor' : 'المشرف (supervisor)') + '</button>' +
                      '<button type="button" class="btn btn-sm demo-fill-btn" data-u="agent1" data-p="Agent@123">' + (isEn ? 'Agent' : 'موظف (agent1)') + '</button>' +
                    '</div>' +
                  '</div>'
                ) : '') +
              '</div>' +
              '<footer class="auth-panel-footer">' +
                '<div class="rg-powered-by rg-powered-by-auth" dir="ltr">Powered by ZEYAD</div>' +
              '</footer>' +
            '</div>' +
          '</div>' +
          '<div class="auth-brand-panel">' +
            '<img src="' + assetUrl('assets/images/login-bg.png') + '" alt="" class="auth-brand-bg-img" aria-hidden="true">' +
            '<div class="auth-visual-stage">' +
              '<div class="auth-visual-wordmark">' +
                '<div class="auth-visual-brand-title" dir="ltr">ZEYAD OPS</div>' +
                '<div class="auth-visual-brand-rule" aria-hidden="true"></div>' +
                '<p class="auth-visual-brand-sub">' + (isEn ? 'ZEYAD Personal Operations Center' : 'مركز العمليات الشخصي الذكي لإدارة الحجوزات والمتابعات والأنشطة') + '</p>' +
              '</div>' +
            '</div>' +
            '<div class="auth-visual-pillars" aria-label="System Capabilities">' +
              '<span>' + (isEn ? 'Live Monitoring' : 'مراقبة مباشرة') + '</span>' +
              '<span class="auth-pillar-sep" aria-hidden="true"></span>' +
              '<span>' + (isEn ? 'Smart Follow-Ups' : 'متابعات ذكية') + '</span>' +
              '<span class="auth-pillar-sep" aria-hidden="true"></span>' +
              '<span>' + (isEn ? 'AI Assistant' : 'مساعد ذكي') + '</span>' +
            '</div>' +
          '</div>' +
        '</section>' +
      '</main>';

    var brandBgImg = document.querySelector('.auth-brand-bg-img');
    if (brandBgImg) {
      var bgFallbacks = ['assets/images/login-bg.jpg', 'assets/images/login-bg.webp', 'assets/images/login-bg.jpeg'];
      var bgIdx = 0;
      brandBgImg.addEventListener('error', function () {
        if (bgIdx < bgFallbacks.length) {
          brandBgImg.src = assetUrl(bgFallbacks[bgIdx++]);
        }
      });
    }

    var loginThemeBtn = document.getElementById('login-theme-btn');
    if (loginThemeBtn) {
      loginThemeBtn.addEventListener('click', function () {
        toggleThemeWithReveal(loginThemeBtn);
      });
    }

    document.getElementById('login-lang-btn').addEventListener('click', function () {
      state.prefs.lang = state.prefs.lang === 'ar' ? 'en' : 'ar';
      savePrefs();
      applyThemeAndLang();
      renderLoginScreen();
    });

    var pwdInput = document.getElementById('login-password');
    var pwdToggleBtn = document.getElementById('toggle-login-password');
    if (pwdInput && pwdToggleBtn) {
      pwdToggleBtn.addEventListener('click', function () {
        var nextType = pwdInput.type === 'password' ? 'text' : 'password';
        pwdInput.type = nextType;
        var lblEl = pwdToggleBtn.querySelector('.auth-pwd-toggle-text');
        var nextText = nextType === 'text' ? (isEn ? 'Hide' : 'إخفاء') : (isEn ? 'Show' : 'إظهار');
        if (lblEl) {
          lblEl.textContent = nextText;
        } else {
          pwdToggleBtn.textContent = nextText;
        }
        pwdToggleBtn.setAttribute('aria-label', nextType === 'text' ? (isEn ? 'Hide password' : 'إخفاء كلمة المرور') : (isEn ? 'Show password' : 'إظهار كلمة المرور'));
      });
    }

    var loginInFlight = false;
    async function performLoginSubmit() {
      if (loginInFlight) return;
      var errEl = document.getElementById('login-error');
      var submitBtn = document.getElementById('login-submit-btn');
      var uEl = document.getElementById('login-username');
      var pEl = document.getElementById('login-password');
      if (!errEl || !submitBtn || !uEl || !pEl) return;

      errEl.classList.add('hidden');
      errEl.textContent = '';

      var u = (root.RGCrmCore && root.RGCrmCore.normalizeLoginUsername)
        ? root.RGCrmCore.normalizeLoginUsername(uEl.value)
        : String(uEl.value || '').trim();
      var p = String(pEl.value || '');
      if (!u || !p) {
        errEl.textContent = isEn ? 'Please enter your username and password.' : 'يرجى إدخال اسم المستخدم وكلمة المرور.';
        errEl.classList.remove('hidden');
        if (!u) uEl.focus();
        else pEl.focus();
        return;
      }

      loginInFlight = true;
      var loginSucceeded = false;
      var loadingLabel = isEn ? 'Signing in...' : 'جارٍ تسجيل الدخول...';
      if (root.RGUiverse && typeof root.RGUiverse.setSendState === 'function') {
        root.RGUiverse.setSendState(submitBtn, 'loading', loadingLabel);
      } else {
        submitBtn.setAttribute('data-single-spinner', 'true');
        submitBtn.disabled = true;
        submitBtn.textContent = loadingLabel;
      }

      try {
        var dashRange = (state.dashboard && state.dashboard.range) || '30d';
        var res = await root.RGAuth.login(u, p, { range: dashRange });

        if (!res || !res.success) {
          var rawMsg = (res && res.message) || (isEn ? 'Unable to sign in. Please verify your credentials.' : 'تعذر تسجيل الدخول، يرجى التحقق من البيانات.');
          if (isLive && rawMsg.indexOf('اسم المستخدم أو كلمة المرور غير صحيحة') !== -1) {
            errEl.textContent = rawMsg + ' لا يوجد حساب مسجّل بهذه البيانات، يرجى التأكد من صحة بيانات الدخول أو التواصل مع المبرمج للتحقق من المشكلة.';
          } else {
            errEl.textContent = rawMsg;
          }
          errEl.classList.remove('hidden');
          return;
        }
        loginSucceeded = true;
        if (root.RGUiverse && typeof root.RGUiverse.setSendState === 'function') {
          root.RGUiverse.setSendState(submitBtn, 'sent', isEn ? 'Signed In' : 'تم الدخول');
        }
        await bootAuthenticatedApp();
      } catch (_err) {
        loginSucceeded = false;
        errEl.textContent = isEn
          ? 'Connection error while signing in. Please try again.'
          : 'حدث خطأ أثناء الاتصال بالخادم عند تسجيل الدخول، يرجى المحاولة مرة أخرى.';
        errEl.classList.remove('hidden');
      } finally {
        loginInFlight = false;
        if (!loginSucceeded && submitBtn && submitBtn.isConnected !== false) {
          var idleLabel = isEn ? 'Sign In to System' : 'دخول إلى النظام';
          if (root.RGUiverse && typeof root.RGUiverse.setSendState === 'function') {
            root.RGUiverse.setSendState(submitBtn, 'idle', idleLabel);
          } else {
            submitBtn.disabled = false;
            submitBtn.removeAttribute('aria-busy');
            submitBtn.textContent = idleLabel;
          }
        }
      }
    }

    document.querySelectorAll('.demo-fill-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        document.getElementById('login-username').value = btn.getAttribute('data-u');
        document.getElementById('login-password').value = btn.getAttribute('data-p');
        performLoginSubmit();
      });
    });

    document.getElementById('login-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      performLoginSubmit();
    });
  }

  var NAV_ITEMS = [
    { id: 'dashboard', key: 'nav_dashboard', group: 'ops', icon: 'M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z' },
    { id: 'reservations', key: 'nav_reservations', group: 'ops', icon: 'M19 4h-1V2h-2v2H8V2H6v2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm0 16H5V9h14v11z' },
    { id: 'my-followups', key: 'nav_my_followups', group: 'ops', icon: 'M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11' },
    { id: 'monitoring', key: 'nav_monitoring', group: 'ops', icon: 'M3 12h4l3-8 4 16 3-8h4' },
    { id: 'drafts', key: 'nav_drafts', group: 'ops', icon: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M9 15h6M9 11h3' },
    { id: 'knowledge-base', key: 'nav_knowledge_base', group: 'ops', icon: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z' },
    { id: 'ai-assistant', key: 'nav_ai_assistant', group: 'ops', icon: 'M12 2l2.4 7.4H22l-6 4.4 2.3 7.2L12 16.6 5.7 21l2.3-7.2-6-4.4h7.6z' },
    { id: 'reports', key: 'nav_reports', group: 'admin', icon: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M16 13H8M16 17H8M10 9H8' },
    { id: 'employees', key: 'nav_employees', group: 'admin', icon: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z' },
    { id: 'activity', key: 'nav_activity', group: 'admin', icon: 'M12 8v4l3 3m6-3a9 9 0 1 1-18 0 9 9 0 0 1 18 0z' },
    { id: 'settings', key: 'nav_settings', group: 'admin', icon: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z' }
  ];

  function renderIcon(pathData) {
    return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + pathData + '"/></svg>';
  }

  function renderUiSvgIcon(name, size) {
    var s = Number(size || 16);
    var body = '';
    if (name === 'alert-triangle') {
      body = '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>';
    } else if (name === 'info') {
      body = '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>';
    } else if (name === 'megaphone') {
      body = '<path d="M3 11l18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>';
    } else if (name === 'wifi-off') {
      body = '<line x1="2" y1="2" x2="22" y2="22"/><path d="M8.5 16.5a5 5 0 0 1 7 0"/><path d="M2 8.82a15 15 0 0 1 4.17-2.65"/><path d="M10.66 5c4.01-.36 8.14.9 11.34 3.76"/><path d="M16.85 11.25a10 10 0 0 1 2.22 1.68"/><path d="M5 13a10 10 0 0 1 5.24-2.76"/><line x1="12" y1="20" x2="12.01" y2="20"/>';
    } else if (name === 'refresh') {
      body = '<path d="M23 4v6h-6"/><path d="M1 20v-6h6"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10"/><path d="M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>';
    } else if (name === 'phone') {
      body = '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>';
    } else if (name === 'check-circle') {
      body = '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>';
    } else if (name === 'alert-circle') {
      body = '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>';
    } else if (name === 'search') {
      body = '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>';
    } else {
      body = '<circle cx="12" cy="12" r="9"/>';
    }
    return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
  }

  function buildLoadingSkeletonHtml(title, routeId) {
    var rId = String(routeId || '');
    var headerRow =
      '<div class="rg-skeleton-interactive rg-skeleton-toolbar">' +
        '<div style="display:flex;flex-direction:column;gap:8px;min-width:180px;flex:1;">' +
          '<div class="rg-skeleton-line lg"></div>' +
          '<div class="rg-skeleton-line sm"></div>' +
        '</div>' +
        '<div class="rg-skeleton-pills">' +
          '<div class="rg-skeleton-pill"></div>' +
          '<div class="rg-skeleton-pill"></div>' +
          '<div class="rg-skeleton-pill"></div>' +
        '</div>' +
      '</div>';

    var bodyHtml = '';
    if (rId === 'dashboard') {
      bodyHtml =
        '<div class="rg-skeleton-kpis">' +
          '<div class="rg-skeleton-interactive rg-skeleton-kpi"><div class="rg-skeleton-line sm"></div><div class="rg-skeleton-line lg"></div><div class="rg-skeleton-line md"></div></div>' +
          '<div class="rg-skeleton-interactive rg-skeleton-kpi"><div class="rg-skeleton-line sm"></div><div class="rg-skeleton-line lg"></div><div class="rg-skeleton-line md"></div></div>' +
          '<div class="rg-skeleton-interactive rg-skeleton-kpi"><div class="rg-skeleton-line sm"></div><div class="rg-skeleton-line lg"></div><div class="rg-skeleton-line md"></div></div>' +
          '<div class="rg-skeleton-interactive rg-skeleton-kpi"><div class="rg-skeleton-line sm"></div><div class="rg-skeleton-line lg"></div><div class="rg-skeleton-line md"></div></div>' +
        '</div>' +
        '<div class="rg-skeleton-split">' +
          '<div class="rg-skeleton-interactive rg-skeleton-panel"><div class="rg-skeleton-line md"></div><div class="rg-skeleton-box" style="height:175px;"></div></div>' +
          '<div class="rg-skeleton-interactive rg-skeleton-panel"><div class="rg-skeleton-line sm"></div><div class="rg-skeleton-row"></div><div class="rg-skeleton-row"></div><div class="rg-skeleton-row"></div></div>' +
        '</div>';
    } else if (rId === 'reservations' || rId === 'customers' || rId === 'employees' || rId === 'activity' || rId === 'problems') {
      var rows = '';
      for (var i = 0; i < 5; i++) {
        rows +=
          '<div class="rg-skeleton-table-row">' +
            '<div class="rg-skeleton-line md"></div>' +
            '<div class="rg-skeleton-line lg" style="width:78%;"></div>' +
            '<div class="rg-skeleton-line sm" style="width:70%;"></div>' +
            '<div class="rg-skeleton-line sm" style="width:65%;"></div>' +
            '<div class="rg-skeleton-line sm" style="width:55%;"></div>' +
          '</div>';
      }
      bodyHtml =
        '<div class="rg-skeleton-interactive rg-skeleton-table-rows">' +
          rows +
        '</div>';
    } else if (rId === 'reports') {
      bodyHtml =
        '<div class="rg-skeleton-split">' +
          '<div class="rg-skeleton-interactive rg-skeleton-panel"><div class="rg-skeleton-line md"></div><div class="rg-skeleton-box" style="height:160px;"></div></div>' +
          '<div class="rg-skeleton-interactive rg-skeleton-panel"><div class="rg-skeleton-line md"></div><div class="rg-skeleton-box" style="height:160px;"></div></div>' +
        '</div>' +
        '<div class="rg-skeleton-interactive rg-skeleton-table-rows"><div class="rg-skeleton-row"></div><div class="rg-skeleton-row"></div><div class="rg-skeleton-row"></div></div>';
    } else {
      bodyHtml =
        '<div class="rg-skeleton-interactive rg-skeleton-card">' +
          '<div class="rg-skeleton-line lg"></div>' +
          '<div class="rg-skeleton-line sm"></div>' +
          '<div class="rg-skeleton-grid">' +
            '<div class="rg-skeleton-box"></div>' +
            '<div class="rg-skeleton-box"></div>' +
            '<div class="rg-skeleton-box"></div>' +
          '</div>' +
        '</div>';
    }

    return '<div class="rg-skeleton-shell" aria-busy="true" aria-label="جاري تحميل ' + escapeHtml(title || '') + '">' +
      headerRow +
      bodyHtml +
    '</div>';
  }

  function bindSkeletonPointerGlow(containerEl) {
    if (!containerEl) return;
    var shell = containerEl.querySelector('.rg-skeleton-shell');
    if (!shell || shell._rgGlowBound) return;
    shell._rgGlowBound = true;
    shell.addEventListener('pointermove', function (ev) {
      var rect = shell.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      var xPct = Math.max(0, Math.min(100, Math.round(((ev.clientX - rect.left) / rect.width) * 100)));
      var yPct = Math.max(0, Math.min(100, Math.round(((ev.clientY - rect.top) / rect.height) * 100)));
      shell.style.setProperty('--rg-mx', xPct + '%');
      shell.style.setProperty('--rg-my', yPct + '%');
    }, { passive: true });
  }

  function animateProgressiveReveal(rootEl) {
    if (!rootEl || !rootEl.querySelectorAll) return;
    var reduced = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;
    var targets = rootEl.querySelectorAll('.dash-sec-wrap, .kpi-hero-card, .kpi-strip-card, .surface-card, .chart-card, .glass-subcard, .rg-stats-ctrl-row');
    var maxItems = Math.min(targets.length, 14);
    for (var i = 0; i < maxItems; i++) {
      var el = targets[i];
      if (!el || el.classList.contains('hidden')) continue;
      el.style.setProperty('--rg-idx', String(i));
      el.classList.remove('rg-reveal-item');
      void el.offsetWidth;
      el.classList.add('rg-reveal-item');
    }
  }

  function getRoutePrimaryRequest(routeId) {
    var u = root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null;
    switch (routeId) {
      case 'dashboard': {
        var d = state.dashboard || { range: '30d', dateFrom: '', dateTo: '' };
        return {
          action: 'getDashboard',
          payload: { range: d.range || '30d', dateFrom: d.dateFrom || '', dateTo: d.dateTo || '' }
        };
      }
      case 'reservations': {
        var resSt = state.reservations || {};
        var vmPre = resSt.viewMode;
        var lifePre = (vmPre === 'rejected' || vmPre === 'cancelled') ? vmPre : 'all';
        return {
          action: 'getReservations',
          payload: (root.RGCrmCore && root.RGCrmCore.buildReservationQueryPayload)
            ? root.RGCrmCore.buildReservationQueryPayload(Object.assign({}, resSt, { lifecycle: lifePre }))
            : Object.assign({ page: 1, pageSize: 20, lifecycle: lifePre }, resSt)
        };
      }
      case 'customers': {
        var custSt = state.customers || {};
        return {
          action: 'getCustomers',
          payload: {
            search: custSt.search || '',
            status: custSt.status || '',
            company: custSt.company || '',
            dateFrom: custSt.dateFrom || '',
            dateTo: custSt.dateTo || '',
            problemFilter: custSt.problemFilter || '',
            kpiFilter: custSt.kpiFilter || 'all',
            sortBy: custSt.sortBy || 'last_activity',
            page: custSt.page || 1,
            pageSize: custSt.pageSize || 50
          }
        };
      }
      case 'knowledge-base':
        return { action: 'getKnowledgeBaseDashboard', payload: {} };
      case 'my-followups':
        return { action: 'getMyFollowUps', payload: {} };
      case 'monitoring':
        return { action: 'getLiveMonitoringData', payload: {} };
      case 'drafts':
        return { action: 'getDrafts', payload: {} };
      case 'ai-assistant':
        return { action: 'getAiStatus', payload: {} };
      case 'team-followups':
        return {
          action: 'getTeamFollowUps',
          payload: Object.assign({ employeeId: '', status: '', date: '' }, state.teamFollowUps || {})
        };
      case 'problems':
        return {
          action: 'getProblems',
          payload: Object.assign({ status: '', priority: '', employeeId: '', search: '' }, state.problems || {})
        };
      case 'reports': {
        var rep = state.reports || { reportType: 'all_reservations' };
        var rf = document.getElementById('rep-from');
        var rt = document.getElementById('rep-to');
        var re = document.getElementById('rep-emp');
        var rc = document.getElementById('rep-company');
        var rb = document.getElementById('rep-branch');
        return {
          action: 'getReports',
          payload: {
            reportType: rep.reportType || 'all_reservations',
            dateFrom: rep.dateFrom !== undefined ? (rep.dateFrom || '') : (rf ? rf.value : ''),
            dateTo: rep.dateTo !== undefined ? (rep.dateTo || '') : (rt ? rt.value : ''),
            employeeId: rep.employeeId !== undefined ? (rep.employeeId || '') : (re ? re.value : ''),
            company: rep.company !== undefined ? (rep.company || '') : (rc ? rc.value : ''),
            branch: rep.branch !== undefined ? (rep.branch || '') : (rb ? rb.value : ''),
            logExport: false
          }
        };
      }
      case 'employees':
        if (u && root.RGCrmCore && root.RGCrmCore.canUserViewRoute && root.RGCrmCore.canUserViewRoute(u, 'employees')) {
          return { action: 'getEmployees', payload: {} };
        }
        return null;
      case 'activity':
        return { action: 'getActivityLogs', payload: {} };
      default:
        return null;
    }
  }

  async function renderActiveRouteView(slot, ctx, routeOpts) {
    var curUser = root.RGAuth.getUser();
    var rOpts = routeOpts || {};
    if (!state.route) {
      slot.innerHTML =
        '<div class="surface-card">' +
          '<div class="empty-state" style="padding:36px 18px;">' +
            (state.prefs.lang === 'en'
              ? 'No sections are currently enabled for this account. Please contact your manager or developer.'
              : 'لا توجد أقسام مفعلة لهذا الحساب حالياً. يرجى مراجعة المدير أو المبرمج لتفعيل الأقسام المطلوبة.') +
          '</div>' +
        '</div>';
      return;
    }
    switch (state.route) {
      case 'dashboard':
        await root.RGDashboard.render(slot, ctx, { silent: Boolean(rOpts.silent) });
        if (root.RGWorkspaceHub && typeof root.RGWorkspaceHub.mount === 'function') {
          root.RGWorkspaceHub.mount(slot, {
            state: state,
            api: root.RGApi,
            openReservationDetails: function (id) {
              if (root.RGReservations && typeof root.RGReservations.openDetailsModal === 'function') {
                root.RGReservations.openDetailsModal(id, ctx);
              } else {
                navigateToRoute('reservations');
              }
            },
            navigate: function (routeId, opts) {
              if (routeId === 'reservations' && opts && opts.search) {
                state.reservations = Object.assign({}, state.reservations || {}, { search: opts.search, page: 1 });
              }
              navigateToRoute(routeId, opts);
            }
          });
        }
        break;
      case 'reservations':
        await root.RGReservations.render(slot, ctx);
        break;
      case 'customers':
        if (root.RGCustomers && typeof root.RGCustomers.render === 'function') {
          await root.RGCustomers.render(slot, ctx);
        }
        break;
      case 'knowledge-base':
        if (root.RGKnowledgeBase && typeof root.RGKnowledgeBase.render === 'function') {
          await root.RGKnowledgeBase.render(slot, ctx);
        }
        if (root.RGKbHub && typeof root.RGKbHub.mountInto === 'function') {
          root.RGKbHub.mountInto(slot, {
            state: state,
            api: root.RGApi,
            navigate: function (routeId, opts) { navigateToRoute(routeId, opts); }
          });
        }
        break;
      case 'my-followups':
        await root.RGFollowUps.renderMyFollowUps(slot, ctx);
        break;
      case 'monitoring':
        if (root.RGMonitoring && typeof root.RGMonitoring.render === 'function') {
          root.RGMonitoring.render(slot, {
            state: state,
            api: root.RGApi,
            openReservationDetails: function (id) {
              if (root.RGReservations && typeof root.RGReservations.openDetailsModal === 'function') {
                root.RGReservations.openDetailsModal(id, ctx);
              } else {
                state.route = 'reservations';
                renderRoute();
              }
            },
            navigate: function (routeId, opts) {
              if (routeId === 'reservations' && opts && opts.search) {
                state.reservations = Object.assign({}, state.reservations || {}, { search: opts.search, page: 1 });
              }
              state.route = routeId;
              renderRoute();
            }
          });
        }
        break;
      case 'drafts':
        if (root.RGDrafts && typeof root.RGDrafts.render === 'function') {
          root.RGDrafts.render(slot, {
            state: state,
            api: root.RGApi,
            openReservationDetails: function (id, reservationNumber) {
              if (root.RGReservations && typeof root.RGReservations.openDetailsModal === 'function' && id) {
                root.RGReservations.openDetailsModal(id, ctx);
              } else {
                if (reservationNumber) {
                  state.reservations = Object.assign({}, state.reservations || {}, { search: String(reservationNumber), page: 1 });
                }
                navigateToRoute('reservations');
              }
            },
            navigate: function (routeId, opts) { navigateToRoute(routeId, opts); }
          });
        }
        break;
      case 'ai-assistant':
        if (root.RGAiAssistant && typeof root.RGAiAssistant.render === 'function') {
          root.RGAiAssistant.render(slot, { state: state, api: root.RGApi });
        }
        break;
      case 'team-followups':
        await root.RGFollowUps.renderTeamFollowUps(slot, ctx);
        break;
      case 'problems':
        await root.RGProblems.render(slot, ctx);
        break;
      case 'reports':
        await root.RGReports.render(slot, ctx);
        break;
      case 'employees':
        await root.RGEmployees.render(slot, ctx);
        break;
      case 'activity':
        await renderActivityLog(slot, ctx);
        break;
      case 'settings': {
        if (!curUser) {
          renderLoginScreen();
          break;
        }
        await root.RGSettings.render(slot, ctx);
        break;
      }
      default:
        await root.RGDashboard.render(slot, ctx, { silent: Boolean(rOpts.silent) });
    }
    var req = getRoutePrimaryRequest(state.route);
    if (req && root.RGApi && root.RGApi.getCachedData) {
      var cached = root.RGApi.getCachedData(req.action, req.payload, true);
      if (cached) {
        lastFingerprints.routes[state.route] = computeFingerprintSafe(cached);
      }
    }
  }

  function resolveSafeRouteForUser(routeId, user, lp) {
    var rid = String(routeId || '');
    if (rid === 'inactive-reservations') routeId = 'reservations';
    if (rid === 'problems') {
      state.myFollowUps = Object.assign({}, state.myFollowUps || {}, { tab: 'problems' });
      routeId = 'my-followups';
    }
    if (rid === 'team-followups') {
      state.myFollowUps = Object.assign({}, state.myFollowUps || {}, { tab: 'open' });
      routeId = 'my-followups';
    }
    if (!user) return routeId || 'dashboard';
    var navItem = NAV_ITEMS.find(function (n) { return n.id === routeId; });
    var hiddenRoutes = (lp && Array.isArray(lp.hiddenRoutes)) ? lp.hiddenRoutes : [];
    var protectedRoutes = (root.RGCrmCore && root.RGCrmCore.PROTECTED_NAV_ROUTES) || ['dashboard', 'settings'];
    if (navItem && isNavRouteAllowedForUser(navItem, user)) {
      if (protectedRoutes.indexOf(routeId) !== -1 || hiddenRoutes.indexOf(routeId) === -1) {
        return routeId;
      }
    }
    if (root.RGCrmCore && root.RGCrmCore.getFirstAllowedRoute) {
      return root.RGCrmCore.getFirstAllowedRoute(user, lp, undefined, getActiveUiContext());
    }
    return 'reservations';
  }

  async function renderRoute() {
    var container = document.getElementById('page-content');
    var heading = document.getElementById('page-heading');
    if (!container) return;

    var curUser = root.RGAuth.getUser();
    var activeLayoutPrefs = getLayoutPrefs(curUser);
    state.route = resolveSafeRouteForUser(state.route, curUser, activeLayoutPrefs);
    saveRouteFilters(curUser);

    if (window.location.hash !== '#' + state.route) {
      try {
        window.history.replaceState(null, '', '#' + state.route);
      } catch (e) {
        window.location.hash = state.route;
      }
    }

    var seq = ++routeRenderSeq;
    if (root.RGCrmDropdowns && root.RGCrmDropdowns.closeActive) root.RGCrmDropdowns.closeActive();
    closeProfileMenu();
    closeNotificationsPopover();
    root.RGDashboard.destroyCharts();
    if (root.RGReports && typeof root.RGReports.destroyCharts === 'function') {
      root.RGReports.destroyCharts();
    }
    var navItem = NAV_ITEMS.find(function (n) { return n.id === state.route; }) || NAV_ITEMS[0];
    var routeTitle = t(navItem.key);
    if (heading) heading.textContent = routeTitle;
    var breadcrumbEl = document.getElementById('topbar-breadcrumb');
    if (breadcrumbEl) {
      var groupKey = navItem.group === 'admin' ? 'nav_group_admin' : 'nav_group_ops';
      breadcrumbEl.innerHTML =
        '<span>Rental Gate</span>' +
        '<span class="rg-breadcrumb-sep" aria-hidden="true">/</span>' +
        '<span>' + escapeHtml(t(groupKey)) + '</span>' +
        '<span class="rg-breadcrumb-sep" aria-hidden="true">/</span>' +
        '<span class="rg-breadcrumb-current">' + escapeHtml(routeTitle) + '</span>';
    }

    document.querySelectorAll('.nav-item').forEach(function (el) {
      var isCur = el.getAttribute('data-route') === state.route;
      el.classList.toggle('active', isCur);
      if (isCur) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    });
    var curResSubMode = (state.reservations && state.reservations.viewMode) ? state.reservations.viewMode : 'all';
    document.querySelectorAll('.rg-nav-subitem[data-res-submode]').forEach(function (subEl) {
      var subMatch = state.route === 'reservations' && subEl.getAttribute('data-res-submode') === curResSubMode;
      subEl.classList.toggle('is-active', subMatch);
    });

    container.classList.remove('is-entering');
    void container.offsetWidth;
    container.classList.add('is-entering');

    var slot = document.createElement('div');
    slot.className = 'route-view';
    container.innerHTML = '';
    container.appendChild(slot);

    var isInstantlyReady = false;
    var primReq = getRoutePrimaryRequest(state.route);
    if (state.route === 'settings') {
      isInstantlyReady = !curUser || !root.RGCrmCore.canAccessApi(curUser) || Boolean(primReq && root.RGApi && root.RGApi.hasCached && root.RGApi.hasCached(primReq.action, primReq.payload));
    } else if (state.route === 'employees') {
      isInstantlyReady = Boolean(state.employees && state.employees.loaded);
    } else if (primReq && root.RGApi) {
      isInstantlyReady = Boolean(
        (root.RGApi.hasCached && root.RGApi.hasCached(primReq.action, primReq.payload)) ||
        (root.RGApi.getCachedData && root.RGApi.getCachedData(primReq.action, primReq.payload, true))
      );
    }

    if (!isInstantlyReady) {
      slot.innerHTML = buildLoadingSkeletonHtml(routeTitle, state.route);
      bindSkeletonPointerGlow(slot);
    }

    var ctx = buildAppCtx();

    try {
      await renderActiveRouteView(slot, ctx, { silent: false });
      animateProgressiveReveal(slot);
    } catch (err) {
      slot.innerHTML =
        '<div class="surface-card">' +
          '<div class="rg-error-banner" role="alert">' +
            '<div class="rg-error-banner-body">' +
              '<div class="rg-error-banner-title">تعذر عرض الصفحة</div>' +
              '<div class="rg-error-banner-msg">' + escapeHtml((err && err.message) || 'حدث خطأ أثناء عرض الصفحة.') + '</div>' +
            '</div>' +
            '<button type="button" class="btn btn-sm btn-primary" id="route-retry-btn">إعادة المحاولة</button>' +
          '</div>' +
        '</div>';
      var routeRetry = document.getElementById('route-retry-btn');
      if (routeRetry) {
        routeRetry.addEventListener('click', function () { renderRoute(); });
      }
    }
  }

  function isNavRouteAllowedForUser(item, user) {
    if (!item || !user) return false;
    if (item.id === 'monitoring' || item.id === 'ai-assistant' || item.id === 'drafts') return true;
    if (root.RGCrmCore && root.RGCrmCore.canUserViewRoute) {
      return root.RGCrmCore.canUserViewRoute(user, item.id, getActiveUiContext());
    }
    if (item.id === 'dashboard' && !root.RGCrmCore.canUserPerform(user, 'view_dashboard')) {
      return false;
    }
    if (item.id === 'employees' && !root.RGCrmCore.canUserPerform(user, 'view_employees') && !(root.RGCrmCore && root.RGCrmCore.isPrivilegedRole && root.RGCrmCore.isPrivilegedRole(user))) {
      return false;
    }
    return true;
  }

  function getOrderedNavItemsForUser(user, includeHidden) {
    var lp = getLayoutPrefs(user);
    var orderMap = {};
    (lp.navOrder || []).forEach(function (id, idx) { orderMap[id] = idx; });
    var hiddenSet = {};
    (lp.hiddenRoutes || []).forEach(function (id) { hiddenSet[id] = true; });
    var protectedList = (root.RGCrmCore && root.RGCrmCore.PROTECTED_NAV_ROUTES) || ['dashboard', 'settings'];

    return NAV_ITEMS.filter(function (item) {
      if (!isNavRouteAllowedForUser(item, user)) return false;
      if (!includeHidden && hiddenSet[item.id] && protectedList.indexOf(item.id) === -1) return false;
      return true;
    }).sort(function (a, b) {
      var ia = orderMap[a.id] !== undefined ? orderMap[a.id] : 999;
      var ib = orderMap[b.id] !== undefined ? orderMap[b.id] : 999;
      return ia - ib;
    });
  }

  function isResSubmenuExpanded() {
    try {
      var saved = sessionStorage.getItem('rg_res_submenu_open');
      if (saved === '1') return true;
      if (saved === '0') return false;
    } catch (_err) {}
    return state.route === 'reservations';
  }

  function setResSubmenuExpanded(open) {
    try {
      sessionStorage.setItem('rg_res_submenu_open', open ? '1' : '0');
    } catch (_err) {}
  }

  function renderPixelCompanionSvg() {
    return '<svg class="rg-pixel-emblem-svg" width="16" height="16" viewBox="0 0 12 12" fill="none" aria-hidden="true">' +
      '<rect x="1" y="1" width="3" height="3" rx="0.5" fill="#FFFFFF"/>' +
      '<rect x="5" y="1" width="2" height="3" rx="0.5" fill="rgba(255,255,255,0.65)"/>' +
      '<rect x="8" y="1" width="3" height="3" rx="0.5" fill="#FFFFFF"/>' +
      '<rect x="1" y="5" width="3" height="2" rx="0.5" fill="rgba(255,255,255,0.65)"/>' +
      '<rect x="5" y="5" width="2" height="2" rx="0.5" fill="#FFFFFF"/>' +
      '<rect x="8" y="5" width="3" height="2" rx="0.5" fill="rgba(255,255,255,0.85)"/>' +
      '<rect x="1" y="8" width="3" height="3" rx="0.5" fill="#FFFFFF"/>' +
      '<rect x="5" y="8" width="2" height="3" rx="0.5" fill="#FFFFFF"/>' +
      '<rect x="8" y="8" width="3" height="3" rx="0.5" fill="rgba(255,255,255,0.55)"/>' +
    '</svg>';
  }

  function renderPixelMatrixPip() {
    return '<span class="nav-pixel-pip" aria-hidden="true"><i></i><i></i><i></i><i></i></span>';
  }

  function renderPixelDivider() {
    return '<span class="rg-pixel-divider" aria-hidden="true"><span></span><span></span><span></span><span></span></span>';
  }

  function getSidebarIntelSvg(actionType) {
    if (actionType === 'command-palette') {
      return renderIcon('M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z');
    }
    if (actionType === 'expiry-radar') {
      return renderIcon('M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm0 6v4l3 3');
    }
    if (actionType === 'id-lookup') {
      return renderIcon('M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12zm11 17l-4.35-4.35');
    }
    return renderIcon('M12 2l2.4 7.4H22l-6 4.4 2.3 7.2L12 16.6 5.7 21l2.3-7.2-6-4.4h7.6z');
  }

  function buildSidebarNavInnerHtml(user) {
    var ordered = getOrderedNavItemsForUser(user, false);
    var seenAdminGroup = false;
    var isCustomOrder = ordered.some(function (it) {
      if (it.group === 'admin') {
        seenAdminGroup = true;
        return false;
      }
      return seenAdminGroup;
    });
    var isEn = state.prefs.lang === 'en';
    var custLabel = isEn ? 'Organize Screens' : 'ترتيب وإخفاء الشاشات';
    var curResMode = (state.reservations && state.reservations.viewMode) ? state.reservations.viewMode : 'all';
    var canToday = !root.RGCrmCore || !root.RGCrmCore.canUserViewSubSection || root.RGCrmCore.canUserViewSubSection(user, 'sub_view_today_tab');
    var canRadar = !root.RGCrmCore || !root.RGCrmCore.canUserViewSubSection || root.RGCrmCore.canUserViewSubSection(user, 'sub_view_radar_tab');
    var hasSubItems = canToday || canRadar;
    var subOpen = isResSubmenuExpanded();

    function renderNavBtn(item) {
      var lbl = t(item.key);
      var isAct = item.id === state.route;
      if (item.id === 'reservations') {
        var subTitle = isEn ? 'Reservations views' : 'أقسام الحجوزات';
        var allLbl = isEn ? 'All Reservations' : 'جميع الحجوزات';
        var activeLbl = isEn ? 'Active Reservations' : 'الحجوزات النشطة';
        var radarLbl = isEn ? 'Expiring Soon' : 'الحجوزات قريبة الانتهاء';
        var overdueLbl = isEn ? 'Overdue' : 'الحجوزات المتأخرة';
        var inactiveLbl = isEn ? 'Cancelled & Rejected' : 'الحجوزات الملغاة والمرفوضة';
        var createdLbl = isEn ? 'Created' : 'الحجوزات المنشأة';
        return '<div class="rg-nav-item-group">' +
          '<div class="rg-nav-item-row">' +
            '<button type="button" class="nav-item' + (isAct ? ' active' : '') + '" data-route="' + item.id + '" title="' + lbl + '" aria-label="' + lbl + '" data-tooltip="' + lbl + '"' + (isAct ? ' aria-current="page"' : '') + '>' +
              '<span class="nav-icon">' + renderIcon(item.icon) + '</span>' +
              '<span class="nav-label">' + lbl + '</span>' +
              renderPixelMatrixPip() +
            '</button>' +
            '<button type="button" class="rg-nav-submenu-toggle" id="rg-res-submenu-toggle" aria-expanded="' + (subOpen ? 'true' : 'false') + '" aria-controls="rg-res-submenu" title="' + subTitle + '" aria-label="' + subTitle + '">' +
              '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>' +
            '</button>' +
          '</div>' +
          '<div class="rg-nav-submenu' + (subOpen ? ' is-open' : '') + '" id="rg-res-submenu">' +
            '<div class="rg-nav-submenu-inner">' +
              '<button type="button" class="rg-nav-subitem' + (isAct && curResMode === 'all' ? ' is-active' : '') + '" data-res-submode="all"><span>' + allLbl + '</span><span class="rg-nav-subdot" aria-hidden="true"></span></button>' +
              '<button type="button" class="rg-nav-subitem' + (isAct && curResMode === 'active' ? ' is-active' : '') + '" data-res-submode="active"><span>' + activeLbl + '</span><span class="rg-nav-subdot" aria-hidden="true"></span></button>' +
              '<button type="button" class="rg-nav-subitem' + (isAct && curResMode === 'radar' ? ' is-active' : '') + '" data-res-submode="radar"><span>' + radarLbl + '</span><span class="rg-nav-subdot" aria-hidden="true"></span></button>' +
              '<button type="button" class="rg-nav-subitem' + (isAct && curResMode === 'overdue' ? ' is-active' : '') + '" data-res-submode="overdue"><span>' + overdueLbl + '</span><span class="rg-nav-subdot" aria-hidden="true"></span></button>' +
              '<button type="button" class="rg-nav-subitem' + (isAct && (curResMode === 'cancelled' || curResMode === 'rejected') ? ' is-active' : '') + '" data-res-submode="cancelled"><span>' + inactiveLbl + '</span><span class="rg-nav-subdot" aria-hidden="true"></span></button>' +
              '<button type="button" class="rg-nav-subitem' + (isAct && curResMode === 'created' ? ' is-active' : '') + '" data-res-submode="created"><span>' + createdLbl + '</span><span class="rg-nav-subdot" aria-hidden="true"></span></button>' +
            '</div>' +
          '</div>' +
        '</div>';
      }
      return '<button type="button" class="nav-item' + (isAct ? ' active' : '') + '" data-route="' + item.id + '" title="' + lbl + '" aria-label="' + lbl + '" data-tooltip="' + lbl + '"' + (isAct ? ' aria-current="page"' : '') + '>' +
        '<span class="nav-icon">' + renderIcon(item.icon) + '</span>' +
        '<span class="nav-label">' + lbl + '</span>' +
        renderPixelMatrixPip() +
      '</button>';
    }

    var bodyHtml = '';
    if (!isCustomOrder) {
      var opsItems = ordered.filter(function (it) { return it.group !== 'admin'; });
      var adminItems = ordered.filter(function (it) { return it.group === 'admin'; });
      if (opsItems.length > 0) {
        bodyHtml += '<div class="nav-group-label"><span>' + t('nav_group_ops') + '</span>' + renderPixelDivider() + '</div>' + opsItems.map(renderNavBtn).join('');
      }
      if (adminItems.length > 0) {
        bodyHtml += '<div class="nav-group-label"><span>' + t('nav_group_admin') + '</span>' + renderPixelDivider() + '</div>' + adminItems.map(renderNavBtn).join('');
      }
    } else {
      bodyHtml = '<div class="nav-group-label"><span>' + (isEn ? 'Screens' : 'الشاشات') + '</span>' + renderPixelDivider() + '</div>' + ordered.map(renderNavBtn).join('');
    }

    var intelCatalog = (root.RGCrmStudioCore && Array.isArray(root.RGCrmStudioCore.SIDEBAR_INTELLIGENCE_ITEMS))
      ? root.RGCrmStudioCore.SIDEBAR_INTELLIGENCE_ITEMS
      : [];
    var intelHtml = '';
    if (intelCatalog.length > 0) {
      var canViewId = Boolean(root.RGInactive) && (!root.RGCrmCore || ((!root.RGCrmCore.canUserViewCustomerId || root.RGCrmCore.canUserViewCustomerId(user)) && (!root.RGCrmCore.canUserUseActionButton || root.RGCrmCore.canUserUseActionButton(user, 'act_customer_id_lookup'))));
      var intelRows = intelCatalog.filter(function (it) {
        if (it.available === false) return false;
        if (it.actionType === 'expiry-radar' && !canRadar) return false;
        if (it.actionType === 'id-lookup' && !canViewId) return false;
        return true;
      }).map(function (it) {
        var lbl = isEn ? it.labelEn : it.labelAr;
        var badge = isEn ? it.badgeEn : it.badgeAr;
        return '<button type="button" class="rg-pixel-ai-item" data-intel-action="' + escapeHtml(it.actionType) + '" data-intel-id="' + escapeHtml(it.id) + '" data-tooltip="' + escapeHtml(lbl) + '" title="' + escapeHtml(lbl) + '">' +
          '<span class="rg-pixel-ai-item-main">' +
            '<span class="nav-icon" style="width:15px;height:15px;">' + getSidebarIntelSvg(it.actionType) + '</span>' +
            '<span class="rg-pixel-ai-item-label">' + escapeHtml(lbl) + '</span>' +
          '</span>' +
          '<span class="rg-pixel-ai-badge">' + escapeHtml(badge) + '</span>' +
        '</button>';
      }).join('');

      if (intelRows) {
        intelHtml =
          '<div class="rg-pixel-ai-panel" aria-label="' + (isEn ? 'Quick Access' : 'اختصارات العمليات') + '">' +
            '<div class="rg-pixel-ai-head">' +
              '<span class="rg-pixel-emblem-box">' + renderPixelCompanionSvg() + '</span>' +
              '<div class="rg-pixel-ai-head-text">' +
                '<div class="rg-pixel-ai-title">' + (isEn ? 'Quick Access' : 'اختصارات العمليات') + '</div>' +
                '<div class="rg-pixel-ai-sub">' + (isEn ? 'Direct CRM Tools' : 'وصول مباشر للأدوات') + '</div>' +
              '</div>' +
            '</div>' +
            '<div class="rg-pixel-ai-list">' + intelRows + '</div>' +
          '</div>';
      }
    }

    return bodyHtml +
      '<button type="button" class="nav-item nav-customize-btn" id="sidebar-customize-screens-btn" title="' + custLabel + '" aria-label="' + custLabel + '" data-tooltip="' + custLabel + '">' +
        '<span class="nav-icon">' + renderIcon('M4 6h16M4 12h10M4 18h16M19 10v6M16 13h6') + '</span>' +
        '<span class="nav-label">' + custLabel + '</span>' +
        renderPixelMatrixPip() +
      '</button>' +
      intelHtml;
  }

  function bindSidebarNavEvents(user) {
    var overlay = document.getElementById('sidebar-overlay');
    var sidebar = document.getElementById('app-sidebar');
    var isEn = state.prefs.lang === 'en';
    document.querySelectorAll('.sidebar-nav .nav-item[data-route]').forEach(function (btn) {
      btn.addEventListener('pointerenter', function () {
        prefetchRouteData(btn.getAttribute('data-route'));
      }, { passive: true });
      btn.addEventListener('focus', function () {
        prefetchRouteData(btn.getAttribute('data-route'));
      }, { passive: true });
      btn.addEventListener('click', function () {
        var targetRoute = btn.getAttribute('data-route');
        if (sidebar) sidebar.classList.remove('mobile-open');
        if (overlay) overlay.classList.remove('active');
        if (state.route === targetRoute) return;
        requestCloseWithGuard(function () {
          state.route = targetRoute;
          renderRoute();
        });
      });
    });

    var subToggle = document.getElementById('rg-res-submenu-toggle');
    var subDrawer = document.getElementById('rg-res-submenu');
    if (subToggle && subDrawer) {
      subToggle.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        var nextOpen = !subDrawer.classList.contains('is-open');
        subDrawer.classList.toggle('is-open', nextOpen);
        subToggle.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
        setResSubmenuExpanded(nextOpen);
      });
    }

    document.querySelectorAll('.rg-nav-subitem[data-res-submode]').forEach(function (subBtn) {
      subBtn.addEventListener('click', function () {
        var mode = subBtn.getAttribute('data-res-submode') || 'all';
        if (sidebar) sidebar.classList.remove('mobile-open');
        if (overlay) overlay.classList.remove('active');
        requestCloseWithGuard(function () {
          var nextPatch = { viewMode: mode, page: 1 };
          if (mode === 'overdue') {
            nextPatch = { viewMode: 'all', overdueUnpaidOnly: true, lifecycle: 'active', page: 1 };
          } else if (mode === 'active') {
            nextPatch = { viewMode: 'all', overdueUnpaidOnly: false, lifecycle: 'active', page: 1 };
          } else if (mode === 'all') {
            nextPatch = { viewMode: 'all', overdueUnpaidOnly: false, lifecycle: 'all', page: 1 };
          }
          state.reservations = Object.assign({}, state.reservations || {}, nextPatch);
          saveRouteFilters();
          state.route = 'reservations';
          renderRoute();
        });
      });
    });

    document.querySelectorAll('.rg-pixel-ai-item[data-intel-action]').forEach(function (intelBtn) {
      intelBtn.addEventListener('click', function () {
        var act = intelBtn.getAttribute('data-intel-action');
        if (sidebar) sidebar.classList.remove('mobile-open');
        if (overlay) overlay.classList.remove('active');
        if (act === 'command-palette') {
          openCommandPalette();
          return;
        }
        if (act === 'expiry-radar') {
          requestCloseWithGuard(function () {
            state.reservations = Object.assign({}, state.reservations || {}, { viewMode: 'radar', page: 1 });
            saveRouteFilters();
            state.route = 'reservations';
            renderRoute();
          });
          return;
        }
        if (act === 'id-lookup' && root.RGInactive && typeof root.RGInactive.openNationalIdLookupModal === 'function') {
          root.RGInactive.openNationalIdLookupModal(buildAppCtx(), '');
        }
      });
    });

    var customScreensBtn = document.getElementById('sidebar-customize-screens-btn');
    if (customScreensBtn) {
      customScreensBtn.addEventListener('click', function () {
        if (sidebar) sidebar.classList.remove('mobile-open');
        if (overlay) overlay.classList.remove('active');
        openScreenOrganizerModal(user || (root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null));
      });
    }
  }

  function refreshSidebarNavDom(user) {
    var navEl = document.querySelector('#app-sidebar .sidebar-nav');
    if (!navEl) return;
    navEl.innerHTML = buildSidebarNavInnerHtml(user);
    bindSidebarNavEvents(user);
  }

  function openPersonalAccountSettingsModal(onUpdated) {
    var modalRoot = document.getElementById('modal-root');
    if (!modalRoot) return;
    var isEn = state.prefs.lang === 'en';
    var user = (root.RGAuth && root.RGAuth.getUser) ? root.RGAuth.getUser() : null;
    var curTimeFmt = getTimeFormat();
    var curNavPos = getSidebarPosition();
    var curTzMode = getTimezoneMode();
    var curTheme = state.prefs.theme === 'dark' ? 'dark' : 'light';
    var curLang = state.prefs.lang === 'en' ? 'en' : 'ar';

    function formatLiveSample(fmt) {
      var now = new Date();
      var riyadh = new Date(now.getTime() + 3 * 3600000);
      var hhmm = riyadh.toISOString().substring(11, 16);
      if (root.RGCrmCore && root.RGCrmCore.formatTimePreference) {
        return root.RGCrmCore.formatTimePreference(hhmm, fmt, state.prefs.lang);
      }
      return hhmm;
    }

    function formatLiveTzSample(tzM, fmt) {
      var now = new Date();
      var riyadh = new Date(now.getTime() + 3 * 3600000);
      var dStr = riyadh.toISOString().substring(0, 10);
      var tStr = riyadh.toISOString().substring(11, 16);
      if (root.RGCrmCore && root.RGCrmCore.buildBookingTimezoneDisplay) {
        var disp = root.RGCrmCore.buildBookingTimezoneDisplay(dStr, tStr, {
          lang: state.prefs.lang,
          timeFormat: fmt,
          timezoneMode: tzM,
          compact: true,
          timeOnly: true
        });
        if (disp && disp.entries && disp.entries.length) {
          return disp.entries.map(function (e) {
            return e.label + ': ' + e.valueText;
          }).join(' | ');
        }
      }
      return formatLiveSample(fmt);
    }

    modalRoot.innerHTML =
      '<div class="modal-backdrop" id="personal-settings-modal" role="dialog" aria-modal="true" aria-labelledby="personal-settings-title">' +
        '<div class="modal-panel rg-personal-modal" style="max-width:650px;">' +
          '<div class="modal-header">' +
            '<div>' +
              '<h3 class="modal-title" id="personal-settings-title">' + (isEn ? 'Personal Account Settings' : 'إعدادات الحساب الشخصي') + '</h3>' +
              '<p class="section-subtitle">' + (isEn
                ? ('Customize theme, language, booking timezone, time display, and navigation for your account' + (user && user.name ? (' (' + user.name + ')') : '') + '. Saved automatically.')
                : ('خصص المظهر واللغة وتوقيت مواعيد الحجوزات وطريقة عرض الوقت وموضع شريط التنقل لحسابك' + (user && user.name ? (' (' + user.name + ')') : '') + ' مع الحفظ التلقائي.')) + '</p>' +
            '</div>' +
            '<button type="button" class="btn btn-sm" id="personal-settings-close" data-modal-close aria-label="' + (isEn ? 'Close' : 'إغلاق') + '">' + (isEn ? 'Close' : 'إغلاق') + '</button>' +
          '</div>' +

          '<div class="rg-personal-section">' +
            '<div class="rg-personal-sec-head">' +
              '<div>' +
                '<div class="rg-personal-sec-title">' + (isEn ? 'Appearance & Language' : 'المظهر واللغة') + '</div>' +
                '<div class="rg-personal-sec-sub">' + (isEn ? 'Saved per employee account across devices.' : 'تُحفظ تلقائيًا داخل حساب الموظف وتبقى محفوظة عند التحديث أو تسجيل الدخول.') + '</div>' +
              '</div>' +
            '</div>' +
            '<div class="rg-choice-grid rg-choice-grid-2" role="radiogroup" aria-label="' + (isEn ? 'Theme' : 'المظهر') + '" style="margin-bottom:10px;">' +
              '<button type="button" class="rg-choice-card' + (curTheme === 'light' ? ' is-selected' : '') + '" role="radio" aria-checked="' + (curTheme === 'light' ? 'true' : 'false') + '" data-theme-choice="light">' +
                '<div class="rg-choice-card-top"><span class="rg-choice-title">' + (isEn ? 'Light Mode' : 'الوضع النهاري') + '</span></div>' +
              '</button>' +
              '<button type="button" class="rg-choice-card' + (curTheme === 'dark' ? ' is-selected' : '') + '" role="radio" aria-checked="' + (curTheme === 'dark' ? 'true' : 'false') + '" data-theme-choice="dark">' +
                '<div class="rg-choice-card-top"><span class="rg-choice-title">' + (isEn ? 'Dark Mode' : 'الوضع الليلي') + '</span></div>' +
              '</button>' +
            '</div>' +
            '<div class="rg-choice-grid rg-choice-grid-2" role="radiogroup" aria-label="' + (isEn ? 'Language' : 'اللغة') + '">' +
              '<button type="button" class="rg-choice-card' + (curLang === 'ar' ? ' is-selected' : '') + '" role="radio" aria-checked="' + (curLang === 'ar' ? 'true' : 'false') + '" data-lang-choice="ar">' +
                '<div class="rg-choice-card-top"><span class="rg-choice-title">العربية (RTL)</span></div>' +
              '</button>' +
              '<button type="button" class="rg-choice-card' + (curLang === 'en' ? ' is-selected' : '') + '" role="radio" aria-checked="' + (curLang === 'en' ? 'true' : 'false') + '" data-lang-choice="en">' +
                '<div class="rg-choice-card-top"><span class="rg-choice-title">English (LTR)</span></div>' +
              '</button>' +
            '</div>' +
          '</div>' +

          '<div class="rg-personal-section">' +
            '<div class="rg-personal-sec-head">' +
              '<div>' +
                '<div class="rg-personal-sec-title">' + (isEn ? 'Time Display Format' : 'طريقة عرض الوقت') + '</div>' +
                '<div class="rg-personal-sec-sub">' + (isEn ? 'Applied across bookings, follow-ups, radar, activity logs, and reports.' : 'يُطبق فوراً على الحجوزات والمتابعات والرادار وسجل النشاطات والتقارير.') + '</div>' +
              '</div>' +
              '<span class="status-tag status-info mono tabular-nums" id="personal-time-preview" dir="ltr">' + formatLiveSample(curTimeFmt) + '</span>' +
            '</div>' +
            '<div class="rg-choice-grid rg-choice-grid-2" role="radiogroup" aria-label="' + (isEn ? 'Time Display Format' : 'طريقة عرض الوقت') + '">' +
              '<button type="button" class="rg-choice-card' + (curTimeFmt === '12h' ? ' is-selected' : '') + '" role="radio" aria-checked="' + (curTimeFmt === '12h' ? 'true' : 'false') + '" data-time-choice="12h">' +
                '<div class="rg-choice-card-top">' +
                  '<span class="rg-choice-title">' + (isEn ? '12-Hour Format' : 'نظام 12 ساعة') + '</span>' +
                  '<span class="rg-choice-badge mono tabular-nums">2:35 ' + (isEn ? 'PM' : 'م') + '</span>' +
                '</div>' +
                '<div class="rg-choice-desc">' + (isEn ? 'Displays AM / PM (e.g. 9:15 AM · 11:40 PM)' : 'يعرض التوقيت بصيغة صباحاً / مساءً (ص / م)') + '</div>' +
              '</button>' +
              '<button type="button" class="rg-choice-card' + (curTimeFmt === '24h' ? ' is-selected' : '') + '" role="radio" aria-checked="' + (curTimeFmt === '24h' ? 'true' : 'false') + '" data-time-choice="24h">' +
                '<div class="rg-choice-card-top">' +
                  '<span class="rg-choice-title">' + (isEn ? '24-Hour Format' : 'نظام 24 ساعة') + '</span>' +
                  '<span class="rg-choice-badge mono tabular-nums">14:35</span>' +
                '</div>' +
                '<div class="rg-choice-desc">' + (isEn ? 'Standard 24h clock (00:00 – 23:59)' : 'يعرض التوقيت بنظام 24 ساعة القياسي (00:00 – 23:59)') + '</div>' +
              '</button>' +
            '</div>' +
          '</div>' +

          '<div class="rg-personal-section">' +
            '<div class="rg-personal-sec-head">' +
              '<div>' +
                '<div class="rg-personal-sec-title">' + (isEn ? 'Booking Timezone Display' : 'توقيت مواعيد الحجوزات') + '</div>' +
                '<div class="rg-personal-sec-sub">' + (isEn ? 'Choose to show Original Saudi Time, Egypt Time, or Both together under each booking appointment.' : 'اختر إظهار التوقيت الأصلي السعودي أو التوقيت المصري أو كلاهما معاً تحت مواعيد الحجز.') + '</div>' +
              '</div>' +
              '<span class="status-tag status-info tabular-nums" id="personal-tz-preview">' + formatLiveTzSample(curTzMode, curTimeFmt) + '</span>' +
            '</div>' +
            '<div class="rg-choice-grid rg-choice-grid-3" role="radiogroup" aria-label="' + (isEn ? 'Booking Timezone Display' : 'توقيت مواعيد الحجوزات') + '">' +
              '<button type="button" class="rg-choice-card' + (curTzMode === 'both' ? ' is-selected' : '') + '" role="radio" aria-checked="' + (curTzMode === 'both' ? 'true' : 'false') + '" data-tz-choice="both">' +
                '<div class="rg-choice-card-top">' +
                  '<span class="rg-choice-title">' + (isEn ? 'Both Together' : 'كلاهما معاً') + '</span>' +
                  '<span class="rg-choice-badge mono">SA + EG</span>' +
                '</div>' +
                '<div class="rg-choice-desc">' + (isEn ? 'Original Saudi Time with Egypt Time below it' : 'إظهار التوقيت الأصلي السعودي وتحته التوقيت المصري') + '</div>' +
              '</button>' +
              '<button type="button" class="rg-choice-card' + (curTzMode === 'eg' ? ' is-selected' : '') + '" role="radio" aria-checked="' + (curTzMode === 'eg' ? 'true' : 'false') + '" data-tz-choice="eg">' +
                '<div class="rg-choice-card-top">' +
                  '<span class="rg-choice-title">' + (isEn ? 'Egypt Time Only' : 'التوقيت المصري فقط') + '</span>' +
                  '<span class="rg-choice-badge mono">EG</span>' +
                '</div>' +
                '<div class="rg-choice-desc">' + (isEn ? 'Show booking times converted to Egypt time' : 'إظهار مواعيد الحجوزات بالتوقيت المصري فقط') + '</div>' +
              '</button>' +
              '<button type="button" class="rg-choice-card' + (curTzMode === 'sa' ? ' is-selected' : '') + '" role="radio" aria-checked="' + (curTzMode === 'sa' ? 'true' : 'false') + '" data-tz-choice="sa">' +
                '<div class="rg-choice-card-top">' +
                  '<span class="rg-choice-title">' + (isEn ? 'Saudi Time Only' : 'التوقيت السعودي فقط') + '</span>' +
                  '<span class="rg-choice-badge mono">SA</span>' +
                '</div>' +
                '<div class="rg-choice-desc">' + (isEn ? 'Show Original Saudi Time only' : 'إظهار التوقيت الأصلي السعودي فقط') + '</div>' +
              '</button>' +
            '</div>' +
          '</div>' +

          '<div class="rg-personal-section">' +
            '<div class="rg-personal-sec-head">' +
              '<div>' +
                '<div class="rg-personal-sec-title">' + (isEn ? 'Navigation Bar Position' : 'موضع شريط التنقل (السيد بار)') + '</div>' +
                '<div class="rg-personal-sec-sub">' + (isEn ? 'Top and Bottom modes display clean section icons without text labels.' : 'في وضعي الأعلى والأسفل يظهر الشريط كأيقونات فقط للانتقال السريع بين الأقسام بدون كتابة.') + '</div>' +
              '</div>' +
            '</div>' +
            '<div class="rg-choice-grid rg-choice-grid-3" role="radiogroup" aria-label="' + (isEn ? 'Navigation Bar Position' : 'موضع شريط التنقل') + '">' +
              '<button type="button" class="rg-choice-card' + (curNavPos === 'side' ? ' is-selected' : '') + '" role="radio" aria-checked="' + (curNavPos === 'side' ? 'true' : 'false') + '" data-pos-choice="side">' +
                '<div class="rg-pos-wireframe is-side" aria-hidden="true"><span class="wf-bar"></span><span class="wf-body"></span></div>' +
                '<div class="rg-choice-title">' + (isEn ? 'Side Bar' : 'على الجانب') + '</div>' +
                '<div class="rg-choice-desc">' + (isEn ? 'Full sidebar with labels' : 'قائمة جانبية بالأيقونات والأسماء') + '</div>' +
              '</button>' +
              '<button type="button" class="rg-choice-card' + (curNavPos === 'top' ? ' is-selected' : '') + '" role="radio" aria-checked="' + (curNavPos === 'top' ? 'true' : 'false') + '" data-pos-choice="top">' +
                '<div class="rg-pos-wireframe is-top" aria-hidden="true"><span class="wf-bar"><i></i><i></i><i></i><i></i></span><span class="wf-body"></span></div>' +
                '<div class="rg-choice-title">' + (isEn ? 'Top (Icons)' : 'في الأعلى') + '</div>' +
                '<div class="rg-choice-desc">' + (isEn ? 'Icon-only top bar' : 'شريط علوي أيقونات بدون كتابة') + '</div>' +
              '</button>' +
              '<button type="button" class="rg-choice-card' + (curNavPos === 'bottom' ? ' is-selected' : '') + '" role="radio" aria-checked="' + (curNavPos === 'bottom' ? 'true' : 'false') + '" data-pos-choice="bottom">' +
                '<div class="rg-pos-wireframe is-bottom" aria-hidden="true"><span class="wf-body"></span><span class="wf-bar"><i></i><i></i><i></i><i></i></span></div>' +
                '<div class="rg-choice-title">' + (isEn ? 'Bottom (Icons)' : 'في الأسفل') + '</div>' +
                '<div class="rg-choice-desc">' + (isEn ? 'Icon-only bottom dock' : 'شريط سفلي أيقونات بدون كتابة') + '</div>' +
              '</button>' +
            '</div>' +
          '</div>' +

          '<div class="modal-footer" style="justify-content:space-between;">' +
            '<button type="button" class="btn btn-sm" id="personal-settings-reset">' + (isEn ? 'Reset Defaults' : 'استعادة الافتراضي') + '</button>' +
            '<div style="display:flex;gap:8px;">' +
              '<button type="button" class="btn btn-primary" id="personal-settings-done">' + (isEn ? 'Save & Done' : 'حفظ وإغلاق') + '</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';

    var previewEl = document.getElementById('personal-time-preview');
    var tzPreviewEl = document.getElementById('personal-tz-preview');
    function syncModalSelections() {
      var tf = getTimeFormat();
      var np = getSidebarPosition();
      var tz = getTimezoneMode();
      var th = state.prefs.theme === 'dark' ? 'dark' : 'light';
      var lg = state.prefs.lang === 'en' ? 'en' : 'ar';
      if (previewEl) previewEl.textContent = formatLiveSample(tf);
      if (tzPreviewEl) tzPreviewEl.textContent = formatLiveTzSample(tz, tf);
      modalRoot.querySelectorAll('[data-theme-choice]').forEach(function (btn) {
        var active = btn.getAttribute('data-theme-choice') === th;
        btn.classList.toggle('is-selected', active);
        btn.setAttribute('aria-checked', active ? 'true' : 'false');
      });
      modalRoot.querySelectorAll('[data-lang-choice]').forEach(function (btn) {
        var active = btn.getAttribute('data-lang-choice') === lg;
        btn.classList.toggle('is-selected', active);
        btn.setAttribute('aria-checked', active ? 'true' : 'false');
      });
      modalRoot.querySelectorAll('[data-time-choice]').forEach(function (btn) {
        var active = btn.getAttribute('data-time-choice') === tf;
        btn.classList.toggle('is-selected', active);
        btn.setAttribute('aria-checked', active ? 'true' : 'false');
      });
      modalRoot.querySelectorAll('[data-tz-choice]').forEach(function (btn) {
        var active = btn.getAttribute('data-tz-choice') === tz;
        btn.classList.toggle('is-selected', active);
        btn.setAttribute('aria-checked', active ? 'true' : 'false');
      });
      modalRoot.querySelectorAll('[data-pos-choice]').forEach(function (btn) {
        var active = btn.getAttribute('data-pos-choice') === np;
        btn.classList.toggle('is-selected', active);
        btn.setAttribute('aria-checked', active ? 'true' : 'false');
      });
    }

    var pendingSavePromise = null;
    function applyInstantPref(patch) {
      pendingSavePromise = setPersonalPreferences(patch, { reRender: true, persist: true }).then(function () {
        if (typeof onUpdated === 'function') {
          onUpdated({
            timeFormat: getTimeFormat(),
            sidebarPosition: getSidebarPosition(),
            timezoneMode: getTimezoneMode(),
            reservationsDisplayMode: getReservationsDisplayMode(),
            calendarGranularity: getCalendarGranularity(),
            theme: state.prefs.theme,
            lang: state.prefs.lang
          });
        }
      });
      syncModalSelections();
    }

    modalRoot.querySelectorAll('[data-theme-choice]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        applyInstantPref({ theme: btn.getAttribute('data-theme-choice') });
      });
    });

    modalRoot.querySelectorAll('[data-lang-choice]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        applyInstantPref({ lang: btn.getAttribute('data-lang-choice') });
      });
    });

    modalRoot.querySelectorAll('[data-time-choice]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        applyInstantPref({ timeFormat: btn.getAttribute('data-time-choice') });
      });
    });

    modalRoot.querySelectorAll('[data-tz-choice]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        applyInstantPref({ timezoneMode: btn.getAttribute('data-tz-choice') });
      });
    });

    modalRoot.querySelectorAll('[data-pos-choice]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        applyInstantPref({ sidebarPosition: btn.getAttribute('data-pos-choice') });
      });
    });

    var resetBtn = document.getElementById('personal-settings-reset');
    if (resetBtn) {
      resetBtn.addEventListener('click', function () {
        applyInstantPref({ timeFormat: '24h', sidebarPosition: 'side', timezoneMode: 'both', theme: 'light', lang: 'ar', sidebarCollapsed: false });
        toast(isEn ? 'Personal preferences reset to defaults.' : 'تمت استعادة الإعدادات الشخصية للافتراضي.');
      });
    }

    function closeAndAcknowledge() {
      modalRoot.innerHTML = '';
      toast(isEn ? 'Personal account preferences saved.' : 'تم حفظ إعدادات الحساب الشخصي.');
    }

    var closeBtn = document.getElementById('personal-settings-close');
    var doneBtn = document.getElementById('personal-settings-done');
    if (closeBtn) closeBtn.addEventListener('click', function () { modalRoot.innerHTML = ''; });
    if (doneBtn) doneBtn.addEventListener('click', closeAndAcknowledge);
  }

  function openScreenOrganizerModal(user) {
    var modalRoot = document.getElementById('modal-root');
    if (!modalRoot || !user) return;
    var isEn = state.prefs.lang === 'en';
    var lp = getLayoutPrefs(user);
    var protectedList = (root.RGCrmCore && root.RGCrmCore.PROTECTED_NAV_ROUTES) || ['dashboard', 'settings'];
    var allowedIds = {};
    NAV_ITEMS.forEach(function (it) { if (isNavRouteAllowedForUser(it, user)) allowedIds[it.id] = it; });

    var draftOrder = (lp.navOrder || []).filter(function (id) { return Boolean(allowedIds[id]); });
    NAV_ITEMS.forEach(function (it) { if (allowedIds[it.id] && draftOrder.indexOf(it.id) === -1) draftOrder.push(it.id); });
    var draftHidden = {};
    (lp.hiddenRoutes || []).forEach(function (id) { if (protectedList.indexOf(id) === -1) draftHidden[id] = true; });
    var orgDragCtrl = null;

    function destroyOrganizerDrag() {
      if (orgDragCtrl && typeof orgDragCtrl.destroy === 'function') {
        try { orgDragCtrl.destroy(); } catch (_e) {}
      }
      orgDragCtrl = null;
    }

    function renderOrganizer() {
      destroyOrganizerDrag();
      modalRoot.innerHTML =
        '<div class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="nav-org-title">' +
          '<div class="modal-panel" style="max-width:560px;">' +
            '<div class="modal-header">' +
              '<div>' +
                '<h3 class="modal-title" id="nav-org-title">' + (isEn ? 'Customize Sidebar Screens' : 'ترتيب وإخفاء الشاشات الجانبية') + '</h3>' +
                '<p class="section-subtitle">' + (isEn ? 'Drag rows or use arrows to reorder screens, and toggle visibility. Saved to your account.' : 'اسحب أي شاشة لتغيير ترتيبها أو استخدم الأسهم وأزرار الإخفاء والإظهار. يُحفظ الترتيب لحسابك تلقائياً.') + '</p>' +
              '</div>' +
              '<button type="button" class="btn btn-sm" id="nav-org-close">' + (isEn ? 'Close' : 'إغلاق') + '</button>' +
            '</div>' +
            '<div class="rg-org-list" id="nav-org-list">' +
              draftOrder.map(function (id, idx) {
                var item = allowedIds[id];
                if (!item) return '';
                var isProt = protectedList.indexOf(id) !== -1;
                var isHidden = !isProt && Boolean(draftHidden[id]);
                return '<div class="rg-org-row' + (isHidden ? ' is-hidden-item' : '') + '" data-org-id="' + id + '">' +
                  '<div class="rg-org-row-start">' +
                    '<span class="rg-drag-handle" title="' + (isEn ? 'Drag to reorder' : 'اسحب للترتيب') + '" aria-hidden="true">⋮⋮</span>' +
                    '<span class="nav-icon">' + renderIcon(item.icon) + '</span>' +
                    '<div>' +
                      '<div class="rg-org-title">' + t(item.key) + (isProt ? ' <span class="status-tag status-info" style="font-size:10px;">' + (isEn ? 'Required' : 'أساسية') + '</span>' : '') + '</div>' +
                    '</div>' +
                  '</div>' +
                  '<div class="rg-org-row-actions">' +
                    '<button type="button" class="btn btn-sm rg-org-up" data-id="' + id + '" ' + (idx === 0 ? 'disabled' : '') + ' title="' + (isEn ? 'Move Up' : 'لأعلى') + '">▲</button>' +
                    '<button type="button" class="btn btn-sm rg-org-down" data-id="' + id + '" ' + (idx === draftOrder.length - 1 ? 'disabled' : '') + ' title="' + (isEn ? 'Move Down' : 'لأسفل') + '">▼</button>' +
                    '<label class="checkbox-item" style="margin:0;font-size:12px;">' +
                      '<input type="checkbox" class="rg-org-vis" data-id="' + id + '"' + (!isHidden ? ' checked' : '') + (isProt ? ' disabled' : '') + '> ' +
                      '<span>' + (isHidden ? (isEn ? 'Hidden' : 'مخفية') : (isEn ? 'Visible' : 'ظاهرة')) + '</span>' +
                    '</label>' +
                  '</div>' +
                '</div>';
              }).join('') +
            '</div>' +
            '<div class="modal-footer" style="justify-content:space-between;">' +
              '<button type="button" class="btn btn-sm" id="nav-org-reset">' + (isEn ? 'Reset Default Order' : 'استعادة الترتيب الافتراضي') + '</button>' +
              '<div style="display:flex;gap:8px;">' +
                '<button type="button" class="btn" id="nav-org-cancel">' + (isEn ? 'Cancel' : 'إلغاء') + '</button>' +
                '<button type="button" class="btn btn-primary" id="nav-org-save">' + (isEn ? 'Save Layout' : 'حفظ الترتيب') + '</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>';

      document.getElementById('nav-org-close').addEventListener('click', function () { destroyOrganizerDrag(); modalRoot.innerHTML = ''; });
      document.getElementById('nav-org-cancel').addEventListener('click', function () { destroyOrganizerDrag(); modalRoot.innerHTML = ''; });

      modalRoot.querySelectorAll('.rg-org-up').forEach(function (btn) {
        btn.addEventListener('click', function () {
          if (root.RGCrmCore && root.RGCrmCore.moveOrderItem) {
            draftOrder = root.RGCrmCore.moveOrderItem(draftOrder, btn.getAttribute('data-id'), 'up');
            renderOrganizer();
          }
        });
      });

      modalRoot.querySelectorAll('.rg-org-down').forEach(function (btn) {
        btn.addEventListener('click', function () {
          if (root.RGCrmCore && root.RGCrmCore.moveOrderItem) {
            draftOrder = root.RGCrmCore.moveOrderItem(draftOrder, btn.getAttribute('data-id'), 'down');
            renderOrganizer();
          }
        });
      });

      modalRoot.querySelectorAll('.rg-org-vis').forEach(function (cb) {
        cb.addEventListener('change', function () {
          var id = cb.getAttribute('data-id');
          if (cb.checked) delete draftHidden[id];
          else draftHidden[id] = true;
          renderOrganizer();
        });
      });

      var orgListEl = document.getElementById('nav-org-list');
      if (orgListEl && root.RGDragEngine && typeof root.RGDragEngine.attachSortableList === 'function') {
        orgDragCtrl = root.RGDragEngine.attachSortableList({
          listEl: orgListEl,
          rowSelector: '.rg-org-row[data-org-id]',
          idAttr: 'data-org-id',
          handleSelector: '.rg-drag-handle',
          onReorder: function (ev) {
            if (ev && Array.isArray(ev.orderedIds) && ev.orderedIds.length) {
              draftOrder = ev.orderedIds.slice();
              renderOrganizer();
            }
          }
        });
      }

      document.getElementById('nav-org-reset').addEventListener('click', function () {
        draftOrder = NAV_ITEMS.filter(function (it) { return Boolean(allowedIds[it.id]); }).map(function (it) { return it.id; });
        draftHidden = {};
        renderOrganizer();
      });

      var saveBtn = document.getElementById('nav-org-save');
      saveBtn.addEventListener('click', function () {
        withActionLock(saveBtn, 'saveNavOrganizer', async function () {
          var fullOrder = draftOrder.slice();
          NAV_ITEMS.forEach(function (it) { if (fullOrder.indexOf(it.id) === -1) fullOrder.push(it.id); });
          var hiddenList = Object.keys(draftHidden).filter(function (k) { return draftHidden[k]; });
          var saved = await saveLayoutPrefs({ navOrder: fullOrder, hiddenRoutes: hiddenList });
          modalRoot.innerHTML = '';
          toast(isEn ? 'Screen layout saved.' : 'تم حفظ ترتيب وظهور الشاشات.');
          if (protectedList.indexOf(state.route) === -1 && hiddenList.indexOf(state.route) !== -1) {
            state.route = resolveSafeRouteForUser('', user, saved);
            renderRoute();
          }
        });
      });
    }

    renderOrganizer();
  }

  function getConfirmRoot() {
    var el = document.getElementById('rg-confirm-root');
    if (!el && document.body) {
      el = document.createElement('div');
      el.id = 'rg-confirm-root';
      document.body.appendChild(el);
    }
    return el;
  }

  function closeConfirmModal() {
    var el = document.getElementById('rg-confirm-root');
    if (el && el.firstElementChild) {
      el.innerHTML = '';
      return true;
    }
    return false;
  }

  function setUnsavedGuard(guard) {
    if (!guard || typeof guard.isDirty !== 'function') {
      activeUnsavedGuard = null;
      return;
    }
    activeUnsavedGuard = guard;
  }

  function clearUnsavedGuard() {
    activeUnsavedGuard = null;
    closeConfirmModal();
  }

  function requestCloseWithGuard(proceedFn) {
    var nextStep = typeof proceedFn === 'function' ? proceedFn : function () {};
    var guard = activeUnsavedGuard;
    var dirty = false;
    try {
      dirty = Boolean(guard && typeof guard.isDirty === 'function' && guard.isDirty());
    } catch (_e) {
      dirty = false;
    }
    if (!dirty) {
      clearUnsavedGuard();
      nextStep();
      return;
    }

    var cRoot = getConfirmRoot();
    if (!cRoot) {
      clearUnsavedGuard();
      nextStep();
      return;
    }
    var isEn = state.prefs.lang === 'en';
    var hasSave = typeof guard.onSave === 'function';
    var areaLabel = guard.label ? String(guard.label) : '';
    cRoot.innerHTML =
      '<div class="modal-backdrop rg-confirm-backdrop" id="rg-unsaved-confirm-backdrop" role="alertdialog" aria-modal="true" aria-labelledby="rg-unsaved-title">' +
        '<div class="modal-panel rg-confirm-panel" style="max-width:460px;">' +
          '<div class="modal-header">' +
            '<div>' +
              '<h3 class="modal-title" id="rg-unsaved-title">' + (isEn ? 'Unsaved Changes Detected' : 'تنبيه: توجد تعديلات أو ملاحظات غير محفوظة') + '</h3>' +
              (areaLabel ? '<p class="section-subtitle">' + escapeHtml(areaLabel) + '</p>' : '') +
            '</div>' +
            '<button type="button" class="btn btn-sm" id="rg-confirm-stay-x" aria-label="' + (isEn ? 'Stay' : 'متابعة التعديل') + '">✕</button>' +
          '</div>' +
          '<div class="rg-confirm-body">' +
            (isEn
              ? 'You have unsaved notes or edits that have not been submitted yet. Would you like to save them before closing, discard them, or continue editing?'
              : 'هناك نص مكتوب أو تعديلات غير محفوظة لم يتم إرسالها بعد. هل تريد حفظها قبل الإغلاق أم تجاهل التغييرات؟') +
          '</div>' +
          '<div class="modal-footer rg-confirm-actions">' +
            '<button type="button" class="btn" id="rg-confirm-stay-btn">' + (isEn ? 'Continue Editing' : 'متابعة التعديل') + '</button>' +
            '<button type="button" class="btn btn-danger" id="rg-confirm-discard-btn">' + (isEn ? 'Discard & Close' : 'تجاهل التغييرات والمتابعة') + '</button>' +
            (hasSave
              ? '<button type="button" class="btn btn-primary" id="rg-confirm-save-btn">' + (isEn ? 'Save & Continue' : 'حفظ التعديلات والمتابعة') + '</button>'
              : '') +
          '</div>' +
        '</div>' +
      '</div>';

    var stayBtn = document.getElementById('rg-confirm-stay-btn');
    var stayX = document.getElementById('rg-confirm-stay-x');
    var discardBtn = document.getElementById('rg-confirm-discard-btn');
    var saveBtn = document.getElementById('rg-confirm-save-btn');

    if (stayBtn) stayBtn.addEventListener('click', closeConfirmModal);
    if (stayX) stayX.addEventListener('click', closeConfirmModal);
    if (discardBtn) {
      discardBtn.addEventListener('click', function () {
        var onDisc = guard && guard.onDiscard;
        clearUnsavedGuard();
        if (typeof onDisc === 'function') {
          try { onDisc(); } catch (_e) {}
        }
        nextStep();
      });
    }
    if (saveBtn && hasSave) {
      saveBtn.addEventListener('click', async function () {
        saveBtn.disabled = true;
        try {
          var ok = await guard.onSave();
          if (ok === false) {
            saveBtn.disabled = false;
            return;
          }
          clearUnsavedGuard();
          nextStep();
        } catch (err) {
          saveBtn.disabled = false;
          toast((err && err.message) || 'تعذر حفظ التعديلات.', true);
        }
      });
    }
  }

  function installAuthPreviewBridge() {
    if (authPreviewBridgeInstalled || !root.RGAuth) return;
    authPreviewBridgeInstalled = true;
    var origGetUser = root.RGAuth.getUser;
    var origSetUser = root.RGAuth.setUser;
    var origUpdateUser = root.RGAuth.updateCurrentUser;
    var origLogout = root.RGAuth.logout;

    root.RGAuth.getRealUser = function () {
      return state.previewSession && state.previewSession.realUser
        ? state.previewSession.realUser
        : origGetUser();
    };
    root.RGAuth.getUser = function () {
      if (state.previewSession && state.previewSession.previewUser) {
        return state.previewSession.previewUser;
      }
      return origGetUser();
    };
    root.RGAuth.updateCurrentUser = function (patch) {
      var updated = origUpdateUser ? origUpdateUser(patch) : origGetUser();
      if (state.previewSession && updated && state.previewSession.realUser && state.previewSession.realUser.id === updated.id) {
        state.previewSession.realUser = updated;
      }
      return updated;
    };
    root.RGAuth.setUser = function (u) {
      origSetUser(u);
      if (!u) {
        state.previewSession = null;
        try { sessionStorage.removeItem(PREVIEW_SESSION_STORAGE_KEY); } catch (_e) {}
      } else if (state.previewSession) {
        state.previewSession.realUser = u;
        if (root.RGCrmCore && root.RGCrmCore.resolvePreviewUserSession) {
          var refreshed = root.RGCrmCore.resolvePreviewUserSession(
            u,
            state.previewSession.spec,
            (state.employees && state.employees.items) || [],
            (state.employees && state.employees.rolePresets) || []
          );
          if (refreshed) state.previewSession.previewUser = refreshed;
          else state.previewSession = null;
        }
      }
    };
    root.RGAuth.logout = async function () {
      state.previewSession = null;
      try { sessionStorage.removeItem(PREVIEW_SESSION_STORAGE_KEY); } catch (_e) {}
      return origLogout();
    };
  }

  function getRealUser() {
    if (state.previewSession && state.previewSession.realUser) {
      return state.previewSession.realUser;
    }
    if (root.RGAuth && typeof root.RGAuth.getRealUser === 'function') {
      return root.RGAuth.getRealUser();
    }
    return root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null;
  }

  function getPreviewState() {
    if (!state.previewSession || !state.previewSession.previewUser) {
      return { active: false, spec: null, previewUser: null, realUser: getRealUser() };
    }
    return {
      active: true,
      spec: Object.assign({}, state.previewSession.spec),
      previewUser: Object.assign({}, state.previewSession.previewUser),
      realUser: state.previewSession.realUser
    };
  }

  function renderPreviewRoleBanner() {
    var host = document.getElementById('rg-preview-role-banner');
    if (!host) return;
    if (!state.previewSession || !state.previewSession.previewUser) {
      host.innerHTML = '';
      host.classList.add('hidden');
      document.documentElement.classList.remove('rg-preview-mode-active');
      return;
    }
    var pu = state.previewSession.previewUser;
    var isEn = state.prefs.lang === 'en';
    var roleLabels = (root.RGCrmCore && root.RGCrmCore.ROLE_LABELS && (root.RGCrmCore.ROLE_LABELS[state.prefs.lang] || root.RGCrmCore.ROLE_LABELS.ar)) || {};
    var targetDesc = pu.previewMode === 'employee'
      ? (pu.name + ' (' + (roleLabels[pu.role] || pu.role) + ')')
      : (roleLabels[pu.role] || pu.role);
    document.documentElement.classList.add('rg-preview-mode-active');
    host.classList.remove('hidden');
    host.innerHTML =
      '<div class="rg-preview-banner" role="status" aria-live="polite">' +
        '<div class="rg-preview-banner-main">' +
          '<span class="rg-preview-pill">' + (isEn ? 'PREVIEW MODE' : 'وضع المحاكاة') + '</span>' +
          '<span class="rg-preview-banner-text">' +
            (isEn
              ? ('You are previewing the CRM as <strong>' + escapeHtml(targetDesc) + '</strong>. Navigation, widgets, and actions reflect this role.')
              : ('وضع المحاكاة — أنت تعاين النظام الآن بصلاحيات <strong>' + escapeHtml(targetDesc) + '</strong>')) +
          '</span>' +
        '</div>' +
        '<div class="rg-preview-banner-actions">' +
          '<button type="button" class="btn btn-sm" id="rg-change-preview-btn">' + (isEn ? 'Switch Role' : 'تغيير المعاينة') + '</button>' +
          '<button type="button" class="btn btn-sm btn-primary" id="rg-stop-preview-btn">' + (isEn ? 'Exit Preview' : 'إنهاء المحاكاة') + '</button>' +
        '</div>' +
      '</div>';

    var changeBtn = document.getElementById('rg-change-preview-btn');
    if (changeBtn) {
      changeBtn.addEventListener('click', function () { openPreviewRoleModal(); });
    }
    var stopBtn = document.getElementById('rg-stop-preview-btn');
    if (stopBtn) {
      stopBtn.addEventListener('click', function () { stopPreviewSession(); });
    }
  }

  async function startPreviewSession(spec) {
    installAuthPreviewBridge();
    var realUser = getRealUser();
    if (!realUser || !root.RGCrmCore || !root.RGCrmCore.canUserImpersonate || !root.RGCrmCore.canUserImpersonate(realUser)) {
      toast('وضع المحاكاة متاح للمشرف والمدير العام والمبرمج فقط.', true);
      return false;
    }
    if (!state.employees || !state.employees.loaded) {
      await loadEmployeesState({ silent: true }).catch(function () {});
    }
    var previewUser = root.RGCrmCore.resolvePreviewUserSession(
      realUser,
      spec,
      (state.employees && state.employees.items) || [],
      (state.employees && state.employees.rolePresets) || []
    );
    if (!previewUser) {
      toast('تعذر تفعيل وضع المحاكاة للدور أو الحساب المحدد.', true);
      return false;
    }
    var draftRoleUi = (spec && spec.draftRoleUiDefaults && root.RGCrmCore.normalizeRoleUiDefaults)
      ? root.RGCrmCore.normalizeRoleUiDefaults(spec.draftRoleUiDefaults)
      : null;
    clearUnsavedGuard();
    var mRoot = document.getElementById('modal-root');
    if (mRoot) mRoot.innerHTML = '';
    state.previewSession = {
      spec: Object.assign({}, spec),
      realUser: realUser,
      previewUser: previewUser,
      draftRoleUiDefaults: draftRoleUi
    };
    try {
      sessionStorage.setItem(PREVIEW_SESSION_STORAGE_KEY, JSON.stringify(spec));
    } catch (_e) {}
    applyUiSimplification(state.uiSimplification, true);
    var safeRoute = resolveSafeRouteForUser(state.route, previewUser, getLayoutPrefs(previewUser));
    state.route = safeRoute;
    renderAppShell(previewUser);
    await renderRoute();
    toast('تم تفعيل وضع المحاكاة: ' + (previewUser.name || previewUser.role));
    return true;
  }

  async function stopPreviewSession(silent) {
    var realUser = getRealUser();
    state.previewSession = null;
    try {
      sessionStorage.removeItem(PREVIEW_SESSION_STORAGE_KEY);
    } catch (_e) {}
    applyUiSimplification(state.uiSimplification, true);
    if (realUser) {
      renderAppShell(realUser);
      await renderRoute();
    }
    if (!silent) {
      toast('تم إنهاء وضع المحاكاة والعودة إلى حسابك الفعلي.');
    }
  }

  async function openPreviewRoleModal(preselectSpec) {
    var realUser = getRealUser();
    if (!realUser || !root.RGCrmCore || !root.RGCrmCore.canUserImpersonate || !root.RGCrmCore.canUserImpersonate(realUser)) {
      toast('وضع المحاكاة متاح للمشرف والمدير العام والمبرمج فقط.', true);
      return;
    }
    if (!state.employees || !state.employees.loaded) {
      await loadEmployeesState({ silent: true }).catch(function () {});
    }
    var modalRoot = document.getElementById('modal-root');
    if (!modalRoot) return;
    var isEn = state.prefs.lang === 'en';
    var allowedRoles = root.RGCrmCore.getAllowedPreviewRoles ? root.RGCrmCore.getAllowedPreviewRoles(realUser) : ['agent', 'supervisor'];
    var roleLabels = (root.RGCrmCore.ROLE_LABELS && (root.RGCrmCore.ROLE_LABELS[state.prefs.lang] || root.RGCrmCore.ROLE_LABELS.ar)) || {};
    var presets = (state.employees && Array.isArray(state.employees.rolePresets) ? state.employees.rolePresets : []).filter(function (p) {
      return p && allowedRoles.indexOf(p.role) !== -1;
    });
    var emps = (state.employees && Array.isArray(state.employees.items) ? state.employees.items : []).filter(function (e) {
      return e && e.id !== realUser.id && allowedRoles.indexOf(e.role) !== -1;
    });

    var initMode = (preselectSpec && preselectSpec.employeeId) ? 'employee' : ((preselectSpec && preselectSpec.presetId) ? 'preset' : 'role');
    var initRole = (preselectSpec && preselectSpec.role) || (allowedRoles[0] || 'agent');
    var initPresetId = (preselectSpec && preselectSpec.presetId) || (presets[0] ? presets[0].id : '');
    var initEmpId = (preselectSpec && preselectSpec.employeeId) || (emps[0] ? emps[0].id : '');

    modalRoot.innerHTML =
      '<div class="modal-backdrop" id="rg-preview-role-modal" role="dialog" aria-modal="true" aria-labelledby="rg-preview-modal-title">' +
        '<form class="modal-panel" id="rg-preview-role-form" style="max-width:560px;">' +
          '<div class="modal-header">' +
            '<div>' +
              '<h3 class="modal-title" id="rg-preview-modal-title">' + (isEn ? 'Impersonation / Role Preview Mode' : 'وضع المحاكاة (معاينة النظام بصلاحيات أخرى)') + '</h3>' +
              '<p class="section-subtitle">' + (isEn ? 'Preview screens, buttons, and role UI defaults exactly as another employee sees them without changing your login token.' : 'عاين الواجهة والأقسام والأزرار وإعدادات الواجهة الافتراضية تماماً كما يراها الدور أو الموظف المحدد.') + '</p>' +
            '</div>' +
            '<button type="button" class="btn btn-sm" id="rg-preview-modal-close" data-modal-close>' + (isEn ? 'Close' : 'إغلاق') + '</button>' +
          '</div>' +
          '<div class="form-group">' +
            '<label class="form-label">' + (isEn ? 'Preview Source' : 'نطاق المحاكاة') + '</label>' +
            '<div class="segmented-control" id="rg-preview-mode-tabs">' +
              '<button type="button" class="segmented-btn' + (initMode === 'role' ? ' active' : '') + '" data-p-mode="role">' + (isEn ? 'By Role' : 'حسب الدور') + '</button>' +
              '<button type="button" class="segmented-btn' + (initMode === 'preset' ? ' active' : '') + '" data-p-mode="preset"' + (presets.length ? '' : ' disabled') + '>' + (isEn ? 'By Preset' : 'حسب القالب') + '</button>' +
              '<button type="button" class="segmented-btn' + (initMode === 'employee' ? ' active' : '') + '" data-p-mode="employee"' + (emps.length ? '' : ' disabled') + '>' + (isEn ? 'Specific Employee' : 'موظف محدد') + '</button>' +
            '</div>' +
          '</div>' +
          '<div class="form-group' + (initMode === 'role' ? '' : ' hidden') + '" id="rg-preview-role-wrap">' +
            '<label class="form-label" for="rg-preview-role-select">' + (isEn ? 'Target Role' : 'اختر الدور المطلوب معاينته') + '</label>' +
            '<select class="select" id="rg-preview-role-select">' +
              allowedRoles.map(function (r) {
                return '<option value="' + escapeHtml(r) + '"' + (r === initRole ? ' selected' : '') + '>' + escapeHtml(roleLabels[r] || r) + '</option>';
              }).join('') +
            '</select>' +
          '</div>' +
          '<div class="form-group' + (initMode === 'preset' ? '' : ' hidden') + '" id="rg-preview-preset-wrap">' +
            '<label class="form-label" for="rg-preview-preset-select">' + (isEn ? 'Target Role Preset' : 'اختر قالب الصلاحيات') + '</label>' +
            '<select class="select" id="rg-preview-preset-select">' +
              presets.map(function (p) {
                return '<option value="' + escapeHtml(p.id) + '" data-role="' + escapeHtml(p.role) + '"' + (p.id === initPresetId ? ' selected' : '') + '>' + escapeHtml(p.label) + ' (' + escapeHtml(roleLabels[p.role] || p.role) + ')</option>';
              }).join('') +
            '</select>' +
          '</div>' +
          '<div class="form-group' + (initMode === 'employee' ? '' : ' hidden') + '" id="rg-preview-emp-wrap">' +
            '<label class="form-label" for="rg-preview-emp-select">' + (isEn ? 'Target Employee Account' : 'اختر حساب الموظف للمحاكاة') + '</label>' +
            '<select class="select" id="rg-preview-emp-select">' +
              emps.map(function (e) {
                return '<option value="' + escapeHtml(e.id) + '"' + (e.id === initEmpId ? ' selected' : '') + '>' + escapeHtml(e.name) + ' — ' + escapeHtml(roleLabels[e.role] || e.role) + ' (@' + escapeHtml(e.username) + ')</option>';
              }).join('') +
            '</select>' +
          '</div>' +
          '<div class="modal-footer" style="justify-content:space-between;">' +
            (state.previewSession
              ? '<button type="button" class="btn btn-danger" id="rg-preview-exit-modal-btn">' + (isEn ? 'Exit Current Preview' : 'إنهاء المحاكاة الحالية') + '</button>'
              : '<span></span>') +
            '<div style="display:flex;gap:8px;">' +
              '<button type="button" class="btn" id="rg-preview-cancel-btn" data-modal-close>' + (isEn ? 'Cancel' : 'إلغاء') + '</button>' +
              '<button type="submit" class="btn btn-primary" id="rg-preview-start-btn">' + (isEn ? 'Start Preview' : 'بدء المحاكاة الآن') + '</button>' +
            '</div>' +
          '</div>' +
        '</form>' +
      '</div>';

    var currentMode = initMode;
    var roleWrap = document.getElementById('rg-preview-role-wrap');
    var presetWrap = document.getElementById('rg-preview-preset-wrap');
    var empWrap = document.getElementById('rg-preview-emp-wrap');

    modalRoot.querySelectorAll('#rg-preview-mode-tabs [data-p-mode]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (btn.disabled) return;
        currentMode = btn.getAttribute('data-p-mode') || 'role';
        modalRoot.querySelectorAll('#rg-preview-mode-tabs [data-p-mode]').forEach(function (b) {
          b.classList.toggle('active', b === btn);
        });
        if (roleWrap) roleWrap.classList.toggle('hidden', currentMode !== 'role');
        if (presetWrap) presetWrap.classList.toggle('hidden', currentMode !== 'preset');
        if (empWrap) empWrap.classList.toggle('hidden', currentMode !== 'employee');
      });
    });

    var closeModal = function () { modalRoot.innerHTML = ''; };
    document.getElementById('rg-preview-modal-close').addEventListener('click', closeModal);
    document.getElementById('rg-preview-cancel-btn').addEventListener('click', closeModal);
    var exitModalBtn = document.getElementById('rg-preview-exit-modal-btn');
    if (exitModalBtn) {
      exitModalBtn.addEventListener('click', function () {
        closeModal();
        stopPreviewSession();
      });
    }

    document.getElementById('rg-preview-role-form').addEventListener('submit', async function (ev) {
      ev.preventDefault();
      var spec = {};
      if (currentMode === 'employee') {
        spec.employeeId = (document.getElementById('rg-preview-emp-select') || {}).value || '';
      } else if (currentMode === 'preset') {
        var pSel = document.getElementById('rg-preview-preset-select');
        spec.presetId = pSel ? pSel.value : '';
        var opt = pSel && pSel.options && pSel.selectedIndex >= 0 ? pSel.options[pSel.selectedIndex] : null;
        spec.role = opt ? (opt.getAttribute('data-role') || 'agent') : 'agent';
      } else {
        spec.role = (document.getElementById('rg-preview-role-select') || {}).value || 'agent';
      }
      closeModal();
      await startPreviewSession(spec);
    });
  }

  function renderAppShell(user) {
    var appRoot = document.getElementById('app-root');
    var roleLabels = root.RGCrmCore.ROLE_LABELS[state.prefs.lang] || root.RGCrmCore.ROLE_LABELS.ar;
    var collapsedClass = state.prefs.sidebarCollapsed ? ' collapsed' : '';
    var isEn = state.prefs.lang === 'en';
    var realUser = getRealUser();
    var canAnnMgr = canManageAnnouncements(user);
    var canPreview = Boolean(realUser && root.RGCrmCore && root.RGCrmCore.canUserImpersonate && root.RGCrmCore.canUserImpersonate(realUser));
    var isPreviewActive = Boolean(state.previewSession && state.previewSession.previewUser);
    var delBadge = user.activeDelegation
      ? ('<div class="rg-delegation-pill">' + (isEn ? 'Delegated Supervisor' : 'تفويض مشرف مؤقت') + '</div>')
      : '';

    appRoot.innerHTML =
      '<div class="app-shell">' +
        '<div class="sidebar-overlay" id="sidebar-overlay"></div>' +
        '<aside class="sidebar' + collapsedClass + '" id="app-sidebar" aria-label="القائمة الرئيسية">' +
          '<div class="sidebar-brand">' +
            '<a href="#dashboard" class="sidebar-brand-link" id="brand-home-link">' +
              '<img src="' + assetUrl('assets/images/logo.png') + '" alt="Rental Gate">' +
              '<div class="sidebar-brand-text">' +
                '<div class="sidebar-brand-title">RENTAL GATE</div>' +
                '<div class="sidebar-brand-sub">V63 BURGUNDY CRM</div>' +
              '</div>' +
            '</a>' +
            '<button type="button" class="sidebar-collapse-btn rg-ui-sidebar-collapse" id="sidebar-collapse-btn" aria-label="' + (isEn ? 'Toggle sidebar' : 'طي / توسيع القائمة') + '" aria-expanded="' + (!state.prefs.sidebarCollapsed ? 'true' : 'false') + '" title="' + (isEn ? 'Toggle sidebar' : 'طي / توسيع القائمة') + '">' +
              renderIcon('M4 6h16M4 12h16M4 18h16') +
            '</button>' +
          '</div>' +
          '<nav class="sidebar-nav">' +
            buildSidebarNavInnerHtml(user) +
          '</nav>' +
          '<div class="sidebar-footer">' +
            '<button type="button" class="sidebar-footer-card" id="user-profile-menu-btn" aria-haspopup="menu" aria-expanded="false" title="' + escapeHtml(user.name) + '">' +
              '<div class="sidebar-user-avatar">' + escapeHtml(String(user.name || 'U').charAt(0)) + '</div>' +
              '<div class="sidebar-user-meta">' +
                '<div class="sidebar-user-name">' + escapeHtml(user.name) + '</div>' +
                '<div class="sidebar-user-role">' + escapeHtml(roleLabels[user.role] || user.role) + '</div>' +
                delBadge +
              '</div>' +
              '<span class="sidebar-user-chevron" aria-hidden="true">' + renderIcon('M6 9l6 6 6-6') + '</span>' +
            '</button>' +
            '<div class="rg-powered-by rg-powered-by-sidebar" dir="ltr">powerd by zeyad</div>' +
          '</div>' +
        '</aside>' +
        '<div class="main-column">' +
          '<header class="topbar">' +
            '<div class="topbar-start">' +
              '<button type="button" class="btn btn-icon mobile-menu-btn" id="mobile-menu-btn" aria-label="فتح القائمة">' + renderIcon('M4 6h16M4 12h16M4 18h16') + '</button>' +
              '<div class="rg-heading-stack">' +
                '<div class="rg-breadcrumb-trail topbar-desktop-only" id="topbar-breadcrumb" aria-label="' + (isEn ? 'Breadcrumb' : 'مسار التنقل') + '"></div>' +
                '<h1 class="page-heading" id="page-heading">' + t('nav_dashboard') + '</h1>' +
              '</div>' +
              '<form class="topbar-search-form rg-ui-topbar-search" id="topbar-search-form" role="search">' +
                '<span class="topbar-search-icon" aria-hidden="true">' + renderIcon('M21 21l-4.35-4.35M11 19a8 8 0 1 1 0-16 8 8 0 0 1 0 16z') + '</span>' +
                '<input type="search" class="topbar-search-input" id="topbar-quick-search" placeholder="' + t('topbar_search_placeholder') + '" aria-label="' + t('topbar_search_placeholder') + '">' +
                '<button type="button" class="topbar-search-kbd" id="topbar-cmd-open-btn" style="pointer-events:auto;cursor:pointer;" title="' + (isEn ? 'Open Command Palette (Ctrl+K)' : 'فتح لوحة الأوامر السريعة (Ctrl+K)') + '">Ctrl+K</button>' +
              '</form>' +
            '</div>' +
            '<div class="topbar-actions">' +
              '<button type="button" class="btn btn-icon topbar-mobile-only" id="topbar-cmd-mobile-btn" aria-label="' + (isEn ? 'Command Palette' : 'لوحة الأوامر السريعة') + '" title="' + (isEn ? 'Command Palette (Ctrl+K)' : 'لوحة الأوامر السريعة (Ctrl+K)') + '">' +
                renderIcon('M21 21l-4.35-4.35M11 19a8 8 0 1 1 0-16 8 8 0 0 1 0 16z') +
              '</button>' +
              (canPreview
                ? '<button type="button" class="btn btn-sm topbar-desktop-only rg-ui-preview-role-btn' + (isPreviewActive ? ' btn-primary' : '') + '" id="topbar-preview-role-btn" aria-label="' + (isEn ? 'Preview Role' : 'وضع المحاكاة') + '" title="' + (isEn ? 'Preview system as another role or employee' : 'معاينة النظام بصلاحيات دور أو موظف آخر') + '">' +
                    renderIcon('M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z') +
                    '<span>' + (isEn ? 'Preview Role' : 'وضع المحاكاة') + '</span>' +
                  '</button>'
                : '') +
              (canAnnMgr
                ? '<button type="button" class="btn btn-icon topbar-desktop-only rg-ui-topbar-ann-btn" id="announcements-mgr-btn" aria-label="' + (isEn ? 'Shift Announcements' : 'تعميمات وإعلانات الوردية') + '" title="' + (isEn ? 'Shift Announcements' : 'تعميمات وإعلانات الوردية') + '">' +
                    renderIcon('M3 11l18-5v12L3 14v-3zm8 4v5a2 2 0 0 1-4 0v-5') +
                  '</button>'
                : '') +
              '<button type="button" class="btn btn-icon rg-ui-topbar-refresh" id="refresh-view-btn" data-single-spinner="true" aria-label="' + t('refresh') + '" title="' + t('refresh') + '">' +
                renderIcon('M23 4v6h-6M1 20v-6h6M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15') +
              '</button>' +
              '<button type="button" class="btn btn-icon rg-ui-topbar-notif" id="notif-toggle-btn" aria-label="الإشعارات" aria-haspopup="dialog" aria-expanded="false">' +
                renderIcon('M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0') +
                '<span class="notif-count hidden" id="notif-badge">0</span>' +
              '</button>' +
              '<button type="button" class="btn btn-sm theme-toggle-btn rg-ui-topbar-theme" id="theme-toggle-btn" data-theme-state="' + (state.prefs.theme === 'dark' ? 'dark' : 'light') + '" aria-label="' + (state.prefs.theme === 'dark' ? t('theme_light') : t('theme_dark')) + '" title="' + (state.prefs.theme === 'dark' ? t('theme_light') : t('theme_dark')) + '">' +
                buildThemeToggleHtml(state.prefs.theme, false) +
              '</button>' +
              '<button type="button" class="btn btn-sm rg-ui-topbar-lang" id="lang-toggle-btn">' + t('lang_toggle') + '</button>' +
              '<span class="topbar-divider topbar-desktop-only" aria-hidden="true"></span>' +
              '<button type="button" class="btn btn-sm btn-danger rg-ui-logout-btn" id="logout-btn">' +
                '<span class="topbar-mobile-only">' + (isEn ? 'Exit' : 'خروج') + '</span>' +
                '<span class="topbar-desktop-only">' + t('logout') + '</span>' +
              '</button>' +
            '</div>' +
          '</header>' +
          '<div id="rg-preview-role-banner" class="rg-preview-banner-host hidden"></div>' +
          '<div id="rg-shift-announcement-banner" class="rg-shift-banner-host rg-ui-topbar-ann-host hidden"></div>' +
          '<div id="rg-offline-banner" class="rg-offline-banner-host hidden"></div>' +
          '<main class="page-content" id="page-content"></main>' +
          '<footer class="rg-shell-attribution"><span class="rg-powered-by" dir="ltr">powerd by zeyad</span></footer>' +
        '</div>' +
      '</div>';

    renderPreviewRoleBanner();
    renderShiftAnnouncementBanner();
    updateOfflineBanner();

    var previewTopBtn = document.getElementById('topbar-preview-role-btn');
    if (previewTopBtn) {
      previewTopBtn.addEventListener('click', function () {
        openPreviewRoleModal();
      });
    }

    var annMgrTopBtn = document.getElementById('announcements-mgr-btn');
    if (annMgrTopBtn) {
      annMgrTopBtn.addEventListener('click', function () {
        openAnnouncementsManager();
      });
    }

    var quickSearchForm = document.getElementById('topbar-search-form');
    var quickSearchInput = document.getElementById('topbar-quick-search');
    if (quickSearchForm && quickSearchInput) {
      quickSearchForm.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var q = String(quickSearchInput.value || '').trim();
        state.reservations = Object.assign({}, state.reservations || {}, {
          search: q,
          company: '',
          branch: '',
          status: '',
          employeeId: '',
          priority: '',
          dateFrom: '',
          dateTo: '',
          timeField: 'both',
          timeFrom: '',
          timeTo: '',
          unfollowedOnly: false,
          hasProblemsOnly: false,
          overdueUnpaidOnly: false,
          page: 1,
          viewMode: 'all'
        });
        saveRouteFilters();
        state.route = 'reservations';
        quickSearchInput.blur();
        renderRoute();
      });
    }

    ['topbar-cmd-open-btn', 'topbar-cmd-mobile-btn'].forEach(function (cid) {
      var cmdBtn = document.getElementById(cid);
      if (cmdBtn) {
        cmdBtn.addEventListener('click', function (ev) {
          ev.preventDefault();
          ev.stopPropagation();
          openCommandPalette();
        });
      }
    });

    document.getElementById('sidebar-collapse-btn').addEventListener('click', function () {
      state.prefs.sidebarCollapsed = !state.prefs.sidebarCollapsed;
      savePrefs();
      var sb = document.getElementById('app-sidebar');
      sb.classList.toggle('collapsed', state.prefs.sidebarCollapsed);
      this.setAttribute('aria-expanded', !state.prefs.sidebarCollapsed ? 'true' : 'false');
      saveLayoutPrefs({ sidebarCollapsed: Boolean(state.prefs.sidebarCollapsed) }, { reRenderNav: false, persist: true }).catch(function () {});
    });

    var overlay = document.getElementById('sidebar-overlay');
    var sidebar = document.getElementById('app-sidebar');
    document.getElementById('mobile-menu-btn').addEventListener('click', function () {
      sidebar.classList.add('mobile-open');
      overlay.classList.add('active');
    });
    overlay.addEventListener('click', function () {
      sidebar.classList.remove('mobile-open');
      overlay.classList.remove('active');
    });

    var brandHomeLink = document.getElementById('brand-home-link');
    if (brandHomeLink) {
      brandHomeLink.addEventListener('click', function (ev) {
        ev.preventDefault();
        if (sidebar) sidebar.classList.remove('mobile-open');
        if (overlay) overlay.classList.remove('active');
        var curU = root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : user;
        var homeRoute = resolveSafeRouteForUser('dashboard', curU, getLayoutPrefs(curU));
        if (!homeRoute) return;
        if (state.route === homeRoute) {
          var pc = document.getElementById('page-content');
          if (pc && typeof pc.scrollTo === 'function') pc.scrollTo({ top: 0, behavior: 'smooth' });
          if (typeof window.scrollTo === 'function') window.scrollTo({ top: 0, behavior: 'smooth' });
          renderRoute();
          return;
        }
        requestCloseWithGuard(function () {
          state.route = homeRoute;
          renderRoute();
        });
      });
    }

    bindSidebarNavEvents(user);

    var refreshBtn = document.getElementById('refresh-view-btn');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', function () {
        withActionLock(refreshBtn, 'manualRefresh', async function () {
          refreshBtn.disabled = true;
          refreshBtn.classList.add('rg-spinning');
          try {
            await refreshCurrentRouteAndNotifications({ manual: true });
            toast(t('refresh_done'));
          } finally {
            refreshBtn.classList.remove('rg-spinning');
            if (refreshBtn.isConnected !== false) refreshBtn.disabled = false;
          }
        });
      });
    }

    var profileMenuBtn = document.getElementById('user-profile-menu-btn');
    if (profileMenuBtn) {
      profileMenuBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        toggleProfileMenu();
      });
    }

    document.getElementById('notif-toggle-btn').addEventListener('click', toggleNotificationsPopover);

    var themeToggleBtn = document.getElementById('theme-toggle-btn');
    if (themeToggleBtn) {
      themeToggleBtn.addEventListener('click', function () {
        toggleThemeWithReveal(themeToggleBtn);
      });
    }

    document.getElementById('lang-toggle-btn').addEventListener('click', function () {
      state.prefs.lang = state.prefs.lang === 'ar' ? 'en' : 'ar';
      savePrefs();
      applyThemeAndLang();
      saveLayoutPrefs({ lang: state.prefs.lang }, { reRenderNav: false, persist: true }).catch(function () {});
      renderAppShell(user);
      renderRoute();
    });

    document.getElementById('logout-btn').addEventListener('click', function () {
      requestCloseWithGuard(async function () {
        clearUnsavedGuard();
        closeProfileMenu();
        closeNotificationsPopover();
        closeCallWrapUpBar();
        stopAutoRefreshLoop();
        state.route = 'dashboard';
        state.previewSession = null;
        state.layoutPrefs = normalizeLayoutPrefsFallback({});
        state.announcements = [];
        state.activeLocks = [];
        state.lastDeltaSyncAt = '';
        delete state.reservations;
        delete state.reports;
        delete state.problems;
        delete state.followups;
        delete state.teamFollowUps;
        delete state.myFollowUps;
        delete state.dashboard;
        clearRouteFiltersStorage();
        notifUiEpoch += 1;
        state.notifications = { items: [], unreadCount: 0 };
        lastFingerprints.notifications = '';
        resetEmployeesState();
        state.roleUiDefaults = {};
        state.statsControlConfig = { excludedFromStatsEmployeeIds: [] };
        state.customerNotesConfig = null;
        state.customerNoteStatuses = [];
        state.uiSimplification = normalizeUiSimpFallback({});
        clearUiSimplificationClasses();
        if (root.RGApi && typeof root.RGApi.clearCache === 'function') {
          try { await root.RGApi.clearCache(['*']); } catch (_cErr) {}
        }
        await root.RGAuth.logout();
        renderLoginScreen();
      });
    });
  }

  function applyNotificationsState(data) {
    if (!data) return;
    var cleanData = sanitizeClientNotifs(data);
    var prevN = state.notifications || { items: [], unreadCount: 0, total: 0, page: 1, pageSize: 20 };
    var normalizedTotal = Number(cleanData.total != null ? cleanData.total : (Array.isArray(cleanData.items) ? cleanData.items.length : 0));
    state.notifications = Object.assign({}, cleanData, {
      total: normalizedTotal,
      page: Number(cleanData.page || prevN.page || 1),
      pageSize: Number(cleanData.pageSize || prevN.pageSize || 20)
    });
    lastFingerprints.notifications = computeFingerprintSafe(state.notifications);
    var badge = document.getElementById('notif-badge');
    if (badge) {
      var count = state.notifications.unreadCount || 0;
      badge.textContent = String(count);
      badge.classList.toggle('hidden', count === 0);
    }
  }

  function canRunSilentAutoRefreshNow() {
    var activeEl = document.activeElement;
    var isInputFocused = Boolean(activeEl && /^(INPUT|TEXTAREA|SELECT)$/.test(activeEl.tagName));
    var isModalOpen = Boolean(document.querySelector('#modal-root > *, #rg-handover-root > *, #rg-pdf-preview-root > *, #rg-datepicker-portal > *, #notif-popover'));
    var isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    var isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    var hasActiveLocks = Object.keys(activeActionLocks).length > 0;
    if (root.RGCrmCore && root.RGCrmCore.shouldAutoRefreshNow) {
      return root.RGCrmCore.shouldAutoRefreshNow({
        isModalOpen: isModalOpen,
        isInputFocused: isInputFocused,
        isOffline: isOffline,
        isHidden: isHidden,
        hasActiveLocks: hasActiveLocks
      });
    }
    return !isModalOpen && !isInputFocused && !isOffline && !isHidden && !hasActiveLocks;
  }

  async function refreshCurrentRouteAndNotifications(opts) {
    var options = opts || {};
    var curUser = root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null;
    if (!curUser) return;
    if (!options.manual && !canRunSilentAutoRefreshNow()) return;
    if (!options.manual && isAutoRefreshInFlight) return;

    isAutoRefreshInFlight = true;
    var startNotifEpoch = getCombinedNotifEpoch();
    try {
      var activeRoute = state.route;
      var req = getRoutePrimaryRequest(activeRoute);

      var [notifRes, routeRes] = await Promise.all([
        root.RGApi.callApi('getNotifications', { silentRefresh: true }),
        req
          ? root.RGApi.callApi(req.action, Object.assign({}, req.payload, { silentRefresh: true }))
          : Promise.resolve(null)
      ]);

      if (!root.RGAuth || !root.RGAuth.getUser()) return;
      if (!options.manual && !canRunSilentAutoRefreshNow()) return;

      var canApplyNotif = getCombinedNotifEpoch() === startNotifEpoch &&
        !(root.RGApi && typeof root.RGApi.isNotificationMutationInFlight === 'function' && root.RGApi.isNotificationMutationInFlight());
      if (canApplyNotif && notifRes && notifRes.success && notifRes.data) {
        var cleanNotif = sanitizeClientNotifs(notifRes.data);
        var nextNotifFp = computeFingerprintSafe(cleanNotif);
        if (nextNotifFp !== lastFingerprints.notifications) {
          applyNotificationsState(cleanNotif);
        }
      }

      if (state.route !== activeRoute) return;

      if (req && routeRes && routeRes.success && routeRes.data) {
        if (activeRoute === 'employees') {
          syncEmployeesStateFromPayload(routeRes.data);
        }
        var nextRouteFp = computeFingerprintSafe(routeRes.data);
        var prevRouteFp = lastFingerprints.routes[activeRoute];
        if (options.manual || nextRouteFp !== prevRouteFp) {
          lastFingerprints.routes[activeRoute] = nextRouteFp;
          var container = document.getElementById('page-content');
          var slot = container ? container.querySelector('.route-view') : null;
          if (slot && typeof slot._rgRefreshDataOnly === 'function') {
            await slot._rgRefreshDataOnly({
              silent: !options.manual,
              manual: Boolean(options.manual),
              prefetchedData: routeRes.data
            });
          } else if (slot) {
            await renderActiveRouteView(slot, buildAppCtx(), { silent: false });
          } else {
            await renderRoute();
          }
        }
      } else if (options.manual) {
        var manualContainer = document.getElementById('page-content');
        var manualSlot = manualContainer ? manualContainer.querySelector('.route-view') : null;
        if (manualSlot && typeof manualSlot._rgRefreshDataOnly === 'function') {
          await manualSlot._rgRefreshDataOnly({ silent: false, manual: true, forceRefresh: true });
        } else {
          await renderRoute();
        }
      }
    } finally {
      isAutoRefreshInFlight = false;
    }
  }

  function setUpdateFsmState(nextState, meta) {
    var core = root.RGCrmCore;
    if (core && typeof core.transitionUpdateFsm === 'function') {
      updateFsmState = core.transitionUpdateFsm(updateFsmState, nextState, meta || {});
    } else {
      updateFsmState = Object.assign({}, updateFsmState, meta || {}, {
        state: String(nextState || updateFsmState.state || 'IDLE'),
        updatedAt: new Date().toISOString()
      });
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(UPDATE_FSM_STORAGE_KEY, JSON.stringify(updateFsmState));
      }
    } catch (_eLs) {}
    try {
      if (typeof document !== 'undefined' && typeof document.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        document.dispatchEvent(new CustomEvent('rg:updatestatechange', {
          detail: Object.assign({}, updateFsmState)
        }));
      }
    } catch (_eEv) {}
    return updateFsmState;
  }

  function setRealtimeFsmState(nextState, meta) {
    var core = root.RGCrmCore;
    if (core && typeof core.transitionRealtimeSyncState === 'function') {
      realtimeFsmState = core.transitionRealtimeSyncState(realtimeFsmState, nextState, meta || {});
    } else {
      realtimeFsmState = Object.assign({}, realtimeFsmState, meta || {}, {
        state: String(nextState || realtimeFsmState.state || 'DISCONNECTED'),
        updatedAt: new Date().toISOString()
      });
    }
    try {
      if (typeof document !== 'undefined' && typeof document.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        document.dispatchEvent(new CustomEvent('rg:syncstatechange', {
          detail: Object.assign({}, realtimeFsmState)
        }));
      }
    } catch (_eEvS) {}
    return realtimeFsmState;
  }

  function getBootWatchdogState() {
    try {
      if (typeof localStorage === 'undefined') return { bootFailures: 0, lastAttemptVersion: '', rolledBackVersion: '' };
      var raw = localStorage.getItem(BOOT_WATCHDOG_STORAGE_KEY);
      if (!raw) return { bootFailures: 0, lastAttemptVersion: '', rolledBackVersion: '' };
      var parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object')
        ? parsed
        : { bootFailures: 0, lastAttemptVersion: '', rolledBackVersion: '' };
    } catch (_eW) {
      return { bootFailures: 0, lastAttemptVersion: '', rolledBackVersion: '' };
    }
  }

  function writeBootWatchdogState(patch) {
    try {
      if (typeof localStorage === 'undefined') return;
      var cur = getBootWatchdogState();
      localStorage.setItem(BOOT_WATCHDOG_STORAGE_KEY, JSON.stringify(Object.assign({}, cur, patch || {})));
    } catch (_eW2) {}
  }

  function pushSyncDiagnostic(kind, level, message, detail) {
    try {
      var core = root.RGCrmCore;
      var entry = {
        kind: kind || 'sync',
        level: level || 'info',
        message: message || '',
        detail: detail || ''
      };
      if (core && typeof core.appendSyncDiagnosticLog === 'function') {
        syncDiagnostics = core.appendSyncDiagnosticLog(syncDiagnostics, entry, 80);
      } else if (entry.message) {
        syncDiagnostics = [Object.assign({ id: 'LOG_' + Date.now(), time: new Date().toISOString() }, entry)].concat(syncDiagnostics).slice(0, 80);
      }
      if (typeof document !== 'undefined' && typeof document.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        document.dispatchEvent(new CustomEvent('rg:syncdiagupdate', {
          detail: { logs: syncDiagnostics.slice(), entry: syncDiagnostics[0] || null }
        }));
      }
    } catch (_eDiag) {}
  }

  function getSyncDiagnostics() {
    return syncDiagnostics.slice();
  }

  function getRealtimeFsmState() {
    return Object.assign({}, realtimeFsmState);
  }

  function getSyncStatusSummary() {
    var apiDeltaCursor = (root.RGApi && typeof root.RGApi.getDeltaCursor === 'function')
      ? Number(root.RGApi.getDeltaCursor() || 0)
      : 0;
    return {
      currentVersion: String(root.__RG_BUILD_VERSION__ || 'dev'),
      lastCheckedRemoteVersion: lastCheckedRemoteVersion,
      lastVersionCheckAt: lastVersionCheckAt,
      lastUpdateStatus: lastUpdateStatus,
      updateFsm: Object.assign({}, updateFsmState),
      realtimeFsm: Object.assign({}, realtimeFsmState),
      manifest: lastUpdateManifest ? Object.assign({}, lastUpdateManifest) : null,
      sseConnected: sseConnected,
      sseErrorCount: sseErrorCount,
      lastSseSeq: Math.max(Number(lastSseSeq || 0), apiDeltaCursor),
      consecutiveSyncErrors: consecutiveSyncErrors,
      networkDegraded: networkDegraded,
      lastSyncVersion: lastSyncVersion,
      lastDeltaSyncAt: state.lastDeltaSyncAt || '',
      lastDeltaDurationMs: lastDeltaDurationMs,
      lastSseLatencyMs: lastSseLatencyMs,
      avgSseLatencyMs: avgSseLatencyMs,
      receivedEventsCount: receivedEventsCount,
      processedEventsCount: processedEventsCount,
      failedEventsCount: failedEventsCount,
      offline: isAppOfflineNow(),
      offlineQueueCount: Number((state.offlineQueue && state.offlineQueue.count) || 0)
    };
  }

  var AUTO_UPDATE_ATTEMPT_KEY = 'rg_crm_auto_update_attempt';
  var JUST_UPDATED_KEY = 'rg_crm_just_updated_to';

  function purgeAppCachesForReload() {
    var ops = [];
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem('rg_crm_swr_v1');
      }
    } catch (_eS) {}
    try {
      if (typeof caches !== 'undefined' && typeof caches.keys === 'function') {
        ops.push(caches.keys().then(function (names) {
          return Promise.all((names || []).map(function (name) {
            return caches.delete(name).catch(function () {});
          }));
        }).catch(function () {}));
      }
    } catch (_eC) {}
    try {
      if (typeof root.__RG_APPLY_SW_UPDATE__ === 'function') {
        ops.push(Promise.resolve(root.__RG_APPLY_SW_UPDATE__()).catch(function () {}));
      } else if (typeof navigator !== 'undefined' && navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
        ops.push(navigator.serviceWorker.getRegistrations().then(function (regs) {
          (regs || []).forEach(function (reg) {
            if (reg && reg.waiting) {
              try { reg.waiting.postMessage({ type: 'SKIP_WAITING' }); } catch (_eP) {}
            }
          });
        }).catch(function () {}));
      }
    } catch (_eSw) {}
    return Promise.all(ops).catch(function () {});
  }

  async function sha256HexFromBuffer(buf) {
    try {
      if (typeof window !== 'undefined' && window.crypto && window.crypto.subtle && typeof window.crypto.subtle.digest === 'function') {
        var digest = await window.crypto.subtle.digest('SHA-256', buf);
        var bytes = new Uint8Array(digest);
        var hex = '';
        for (var i = 0; i < bytes.length; i++) {
          var b = bytes[i].toString(16);
          hex += (b.length === 1 ? '0' + b : b);
        }
        return hex;
      }
    } catch (_eSha) {}
    return '';
  }

  function collectLiveDraftInputs() {
    var drafts = [];
    try {
      var containers = [document.getElementById('modal-root'), document.getElementById('page-content')];
      var seenKeys = {};
      containers.forEach(function (container) {
        if (!container) return;
        var fields = container.querySelectorAll('input, textarea, select');
        fields.forEach(function (el) {
          if (!el || el.disabled) return;
          var tag = String(el.tagName || '').toLowerCase();
          var type = String(el.type || '').toLowerCase();
          if (type === 'password' || type === 'hidden' || type === 'file' || type === 'submit' || type === 'button') return;
          var fid = String(el.id || '');
          var fname = String(el.name || '');
          if (!fid && !fname) return;
          var k = (fid ? ('#' + fid) : ('name:' + fname));
          if (seenKeys[k]) return;
          var val = (type === 'checkbox' || type === 'radio') ? Boolean(el.checked) : String(el.value || '');
          var defVal = (type === 'checkbox' || type === 'radio') ? Boolean(el.defaultChecked) : String(el.defaultValue || '');
          var isDirtyField = el.dataset && el.dataset.rgDirty === '1';
          if (val !== defVal || (tag === 'textarea' && String(val).trim().length > 0) || isDirtyField) {
            seenKeys[k] = true;
            drafts.push({
              id: fid,
              name: fname,
              tag: tag,
              type: type,
              value: val
            });
          }
        });
      });
    } catch (_eDr) {}
    return drafts.slice(0, 40);
  }

  function evaluateUpdateSafetyNow(opts) {
    var options = opts || {};
    var core = root.RGCrmCore;
    var hasInFlightMut = Boolean(root.RGApi && typeof root.RGApi.hasInFlightMutations === 'function' && root.RGApi.hasInFlightMutations());
    var hasUnsaved = Boolean(activeUnsavedGuard && typeof activeUnsavedGuard.isDirty === 'function' && activeUnsavedGuard.isDirty());
    var hasOpenModal = Boolean(document.querySelector('#modal-root > *, #rg-handover-root > *, #rg-pdf-preview-root > *, #rg-confirm-root > *'));
    var isPullingNow = Boolean(root.RGSyncState && typeof root.RGSyncState.isActive === 'function' && root.RGSyncState.isActive());
    var drafts = collectLiveDraftInputs();
    if (options.ignoreUnsaved) {
      hasUnsaved = false;
      drafts = [];
    }
    var flags = {
      hasInFlightMutations: hasInFlightMut,
      isSyncing: Boolean(isDeltaSyncInFlight),
      isPulling: isPullingNow,
      hasOpenModal: options.ignoreUnsaved ? false : hasOpenModal,
      hasUnsavedChanges: hasUnsaved,
      hasDirtyDrafts: drafts.length > 0,
      isOnline: !isAppOfflineNow()
    };
    if (core && typeof core.evaluateSafeUpdatePoint === 'function') {
      return core.evaluateSafeUpdatePoint(flags);
    }
    var safe = !flags.hasInFlightMutations && !flags.isSyncing && !flags.isPulling && !flags.hasOpenModal && !flags.hasUnsavedChanges && !flags.hasDirtyDrafts && flags.isOnline;
    return { safe: safe, reasons: safe ? [] : ['busy_or_dirty'], deferMs: 3000 };
  }

  function captureZeroWorkLossSnapshot(targetVersion) {
    try {
      var core = root.RGCrmCore;
      var curU = (root.RGAuth && root.RGAuth.getUser) ? root.RGAuth.getUser() : null;
      var pageEl = document.getElementById('page-content');
      var scrollTop = pageEl ? Number(pageEl.scrollTop || 0) : Number(window.scrollY || 0);
      var drafts = collectLiveDraftInputs();
      saveRouteFilters(curU);
      var payload = {
        userId: curU && curU.id ? String(curU.id) : '',
        route: String(state.route || 'dashboard'),
        hash: String((typeof window !== 'undefined' && window.location && window.location.hash) || ''),
        scrollTop: scrollTop,
        selectedCustomerId: (state.customers && state.customers.selectedCustomerId) ? String(state.customers.selectedCustomerId) : '',
        draftFields: drafts,
        offlineQueueCount: Number((state.offlineQueue && state.offlineQueue.count) || 0),
        deltaCursorSeq: (root.RGApi && root.RGApi.getDeltaCursor) ? Number(root.RGApi.getDeltaCursor() || 0) : Number(lastSseSeq || 0),
        fromVersion: String(root.__RG_BUILD_VERSION__ || 'dev'),
        toVersion: String(targetVersion || ''),
        capturedAt: Date.now()
      };
      var serialized = (core && typeof core.serializeWorkRecoveryState === 'function')
        ? core.serializeWorkRecoveryState(payload)
        : JSON.stringify(payload);
      if (serialized) {
        if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(WORK_RECOVERY_STORAGE_KEY, serialized);
        if (typeof localStorage !== 'undefined') localStorage.setItem(WORK_RECOVERY_STORAGE_KEY, serialized);
      }
      return payload;
    } catch (_eSnap) {
      return null;
    }
  }

  function restoreZeroWorkLossRecovery(user) {
    try {
      var raw = '';
      if (typeof sessionStorage !== 'undefined') raw = sessionStorage.getItem(WORK_RECOVERY_STORAGE_KEY) || '';
      if (!raw && typeof localStorage !== 'undefined') raw = localStorage.getItem(WORK_RECOVERY_STORAGE_KEY) || '';
      if (!raw) {
        var wdOk = getBootWatchdogState();
        if (wdOk && (wdOk.bootFailures > 0 || wdOk.lastAttemptVersion)) {
          writeBootWatchdogState({ bootFailures: 0, lastAttemptVersion: '', bootSuccessAt: Date.now() });
        }
        return false;
      }
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(WORK_RECOVERY_STORAGE_KEY);
      if (typeof localStorage !== 'undefined') localStorage.removeItem(WORK_RECOVERY_STORAGE_KEY);

      var uid = user && user.id ? String(user.id) : '';
      var core = root.RGCrmCore;
      var parsed = (core && typeof core.parseWorkRecoveryState === 'function')
        ? core.parseWorkRecoveryState(raw, uid, 1800000)
        : JSON.parse(raw);
      if (!parsed || (parsed.userId && uid && String(parsed.userId) !== uid)) {
        writeBootWatchdogState({ bootFailures: 0, lastAttemptVersion: '', bootSuccessAt: Date.now() });
        return false;
      }

      var needsRouteRerender = false;
      if (parsed.route) {
        var safeRecoveredRoute = resolveSafeRouteForUser(parsed.route, user, getLayoutPrefs(user));
        if (safeRecoveredRoute && safeRecoveredRoute !== state.route) {
          state.route = safeRecoveredRoute;
          needsRouteRerender = true;
        }
      }
      if (parsed.selectedCustomerId) {
        if (!state.customers || typeof state.customers !== 'object') state.customers = {};
        state.customers.selectedCustomerId = String(parsed.selectedCustomerId);
      }

      var applyPostRender = function () {
        try {
          var pageEl = document.getElementById('page-content');
          if (pageEl && Number(parsed.scrollTop || 0) > 0) {
            pageEl.scrollTop = Number(parsed.scrollTop || 0);
          }
          var drafts = Array.isArray(parsed.draftFields) ? parsed.draftFields : [];
          drafts.forEach(function (df) {
            if (!df) return;
            var el = df.id ? document.getElementById(df.id) : (df.name ? document.querySelector('[name="' + String(df.name).replace(/"/g, '') + '"]') : null);
            if (!el) return;
            if (df.type === 'checkbox' || df.type === 'radio') {
              el.checked = Boolean(df.value);
            } else if (typeof df.value === 'string') {
              el.value = df.value;
            }
            try { el.dispatchEvent(new Event('input', { bubbles: true })); } catch (_eIn) {}
          });
        } catch (_eApply) {}
      };

      if (needsRouteRerender) {
        renderRoute().then(function () {
          setTimeout(applyPostRender, 60);
        }).catch(function () {});
      } else {
        setTimeout(applyPostRender, 60);
      }

      writeBootWatchdogState({ bootFailures: 0, lastAttemptVersion: '', bootSuccessAt: Date.now() });
      setUpdateFsmState('COMPLETED', {
        currentVersion: String(root.__RG_BUILD_VERSION__ || parsed.toVersion || 'dev'),
        targetVersion: String(parsed.toVersion || ''),
        downloadPct: 100,
        integrityVerified: true,
        deferReasons: [],
        bootFailures: 0
      });
      lastUpdateStatus = 'completed';
      pushSyncDiagnostic('update', 'info', 'تم تطبيق التحديث الصامت بنجاح واستعادة حالة العمل دون فقدان أي بيانات', String(parsed.toVersion || root.__RG_BUILD_VERSION__ || ''));
      return true;
    } catch (_eRec) {
      return false;
    }
  }

  async function downloadAndVerifyManifestBundle(manifest) {
    var core = root.RGCrmCore;
    var assetsMap = (manifest && manifest.assets && typeof manifest.assets === 'object') ? manifest.assets : {};
    var assetKeys = Object.keys(assetsMap);
    if (assetKeys.length === 0) {
      var hashValid = (core && typeof core.verifyManifestMetadata === 'function')
        ? core.verifyManifestMetadata(manifest, String(root.__RG_BUILD_VERSION__ || 'dev'))
        : { valid: true };
      if (!hashValid.valid) {
        return { ok: false, reason: hashValid.reason || 'invalid_manifest', verifiedCount: 0, totalCount: 0 };
      }
      setUpdateFsmState('DOWNLOADING', { downloadPct: 100, totalAssetsCount: 0 });
      setUpdateFsmState('VERIFYING', { integrityVerified: true, verifiedAssetsCount: 0, totalAssetsCount: 0 });
      return { ok: true, verifiedCount: 0, totalCount: 0 };
    }

    var priorityKeys = assetKeys.filter(function (k) {
      return /(?:^|\/)(?:index\.html|app\.js|core\.js|api\.js|main\.|index-)/i.test(k) || /\.m?js$/i.test(k);
    }).slice(0, 6);
    if (priorityKeys.length === 0) priorityKeys = assetKeys.slice(0, 4);

    setUpdateFsmState('DOWNLOADING', {
      downloadPct: 5,
      verifiedAssetsCount: 0,
      totalAssetsCount: priorityKeys.length,
      integrityHash: String(manifest.integrityHash || '')
    });

    var buffers = [];
    for (var i = 0; i < priorityKeys.length; i++) {
      var aKey = priorityKeys[i];
      var aInfo = assetsMap[aKey] || {};
      var cleanRel = String(aKey || '').replace(/^\.\//, '');
      var reqUrl = (cleanRel.charAt(0) === '/' ? cleanRel : ('/' + cleanRel));
      reqUrl += (reqUrl.indexOf('?') === -1 ? '?_vcheck=' : '&_vcheck=') + encodeURIComponent(String(manifest.latestVersion || manifest.version || Date.now()));
      var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (_e) {} }, 9000) : null;
      try {
        var fetchOpts = { method: 'GET', cache: 'reload' };
        if (ctrl) fetchOpts.signal = ctrl.signal;
        var aResp = await fetch(reqUrl, fetchOpts);
        if (timer) clearTimeout(timer);
        if (!aResp || !aResp.ok) {
          return {
            ok: false,
            reason: 'asset_fetch_failed_' + (aResp ? aResp.status : 'net'),
            failedAsset: aKey,
            verifiedCount: 0,
            totalCount: priorityKeys.length
          };
        }
        var buf = await aResp.arrayBuffer();
        buffers.push({ key: aKey, expectedSha256: String(aInfo.sha256 || '').toLowerCase(), buffer: buf });
        var pct = Math.min(95, Math.round(((i + 1) / priorityKeys.length) * 90));
        setUpdateFsmState('DOWNLOADING', { downloadPct: pct });
      } catch (errFetch) {
        if (timer) clearTimeout(timer);
        return {
          ok: false,
          reason: (errFetch && errFetch.message) || 'asset_fetch_error',
          failedAsset: aKey,
          verifiedCount: 0,
          totalCount: priorityKeys.length
        };
      }
    }

    setUpdateFsmState('DOWNLOADING', { downloadPct: 100 });
    setUpdateFsmState('VERIFYING', { downloadPct: 100, verifiedAssetsCount: 0, totalAssetsCount: buffers.length });

    var verifiedCount = 0;
    for (var j = 0; j < buffers.length; j++) {
      var item = buffers[j];
      if (!item.expectedSha256) {
        verifiedCount += 1;
        continue;
      }
      var computedHex = await sha256HexFromBuffer(item.buffer);
      if (computedHex) {
        var matched = (core && typeof core.verifySha256HexEqual === 'function')
          ? core.verifySha256HexEqual(item.expectedSha256, computedHex)
          : (item.expectedSha256 === computedHex.toLowerCase());
        if (!matched) {
          return {
            ok: false,
            reason: 'sha256_checksum_mismatch',
            failedAsset: item.key,
            verifiedCount: verifiedCount,
            totalCount: buffers.length
          };
        }
      }
      verifiedCount += 1;
    }

    setUpdateFsmState('VERIFYING', {
      integrityVerified: true,
      verifiedAssetsCount: verifiedCount,
      totalAssetsCount: buffers.length,
      integrityHash: String(manifest.integrityHash || '')
    });
    return { ok: true, verifiedCount: verifiedCount, totalCount: buffers.length };
  }

  async function rollbackLastUpdate(reasonText) {
    var msg = String(reasonText || 'verification_or_boot_failure');
    setUpdateFsmState('ROLLBACK', {
      rollbackReason: msg,
      errorMessage: msg,
      integrityVerified: false
    });
    lastUpdateStatus = 'rollback';
    try {
      if (typeof caches !== 'undefined' && typeof caches.keys === 'function') {
        var keys = await caches.keys();
        await Promise.all((keys || []).map(function (k) { return caches.delete(k).catch(function () {}); }));
      }
    } catch (_eRc) {}
    try {
      if (typeof navigator !== 'undefined' && navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
        var regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all((regs || []).map(function (r) { return r.unregister().catch(function () {}); }));
      }
    } catch (_eRw) {}
    var wd = getBootWatchdogState();
    writeBootWatchdogState({
      bootFailures: 0,
      rolledBackVersion: lastCheckedRemoteVersion || wd.lastAttemptVersion || '',
      rollbackAt: Date.now(),
      rollbackReason: msg
    });
    pushSyncDiagnostic('update', 'error', 'تم تفعيل التراجع التلقائي (Auto Rollback) لحماية استقرار التطبيق', msg);
    return { rolledBack: true, reason: msg };
  }

  async function fetchRemoteVersionManifest() {
    if (typeof fetch !== 'function') return null;
    var ts = Date.now();
    var core = root.RGCrmCore;
    var candidates = ['/api/version?_ts=' + ts, assetUrl('version.json') + '?_ts=' + ts];
    for (var i = 0; i < candidates.length; i++) {
      var u = candidates[i];
      var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (_e) {} }, 6000) : null;
      try {
        var opts = { method: 'GET', cache: 'no-store', headers: { 'Cache-Control': 'no-cache' } };
        if (ctrl) opts.signal = ctrl.signal;
        var resp = await fetch(u, opts);
        if (timer) clearTimeout(timer);
        if (!resp || !resp.ok) continue;
        var cType = resp.headers && resp.headers.get ? String(resp.headers.get('content-type') || '').toLowerCase() : '';
        var text = await resp.text();
        var trimmed = String(text || '').trim();
        if (!trimmed || trimmed.charAt(0) === '<' || cType.indexOf('text/html') !== -1) continue;
        var json = JSON.parse(trimmed);
        var norm = (core && typeof core.normalizeVersionManifest === 'function')
          ? core.normalizeVersionManifest(json)
          : {
              version: String((json && (json.version || json.latestVersion || json.buildId)) || '').trim(),
              currentVersion: String((json && (json.currentVersion || json.version || json.buildId)) || '').trim(),
              latestVersion: String((json && (json.latestVersion || json.version || json.buildId)) || '').trim(),
              minSupportedVersion: String((json && json.minSupportedVersion) || '').trim(),
              buildId: String((json && (json.buildId || json.version)) || '').trim(),
              builtAt: String((json && json.builtAt) || ''),
              releaseDate: String((json && (json.releaseDate || json.builtAt)) || ''),
              changelog: Array.isArray(json && json.changelog) ? json.changelog : [],
              bundleSizeBytes: Number((json && json.bundleSizeBytes) || 0),
              integrityHash: String((json && json.integrityHash) || ''),
              assets: (json && json.assets && typeof json.assets === 'object') ? json.assets : {}
            };
        if (norm && norm.version) {
          lastUpdateManifest = norm;
          return norm;
        }
      } catch (_err) {
        if (timer) clearTimeout(timer);
      }
    }
    return null;
  }

  function performSafeAutoReload(targetVersion, trigger) {
    if (isUpdateReloadInFlight) return;
    isUpdateReloadInFlight = true;
    lastUpdateStatus = 'applying';
    if (pendingUpdateDeferTimer) {
      clearTimeout(pendingUpdateDeferTimer);
      pendingUpdateDeferTimer = null;
    }
    captureZeroWorkLossSnapshot(targetVersion);
    var prevWd = getBootWatchdogState();
    writeBootWatchdogState({
      lastAttemptVersion: String(targetVersion || ''),
      previousVersion: String(root.__RG_BUILD_VERSION__ || 'dev'),
      bootFailures: Number(prevWd.bootFailures || 0) + 1,
      attemptedAt: Date.now()
    });
    setUpdateFsmState('APPLYING', {
      targetVersion: String(targetVersion || ''),
      downloadPct: 100
    });
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(AUTO_UPDATE_ATTEMPT_KEY, JSON.stringify({ version: targetVersion, at: Date.now() }));
        sessionStorage.setItem(JUST_UPDATED_KEY, String(targetVersion || ''));
      }
    } catch (_eSess) {}
    try {
      if (typeof localStorage !== 'undefined' && targetVersion) {
        localStorage.setItem('rg_crm_client_build', String(targetVersion));
      }
    } catch (_eLoc) {}
    pushSyncDiagnostic('update', 'info', 'تم التحقق من حزمة الإصدار الجديد (' + targetVersion + ') — جاري التبديل الآمن في الخلفية', 'Trigger: ' + String(trigger || 'auto'));
    stopAutoRefreshLoop();
    toast((state.prefs.lang === 'en') ? 'New verified update ready — applying seamlessly...' : 'تم تجهيز تحديث جديد موثوق — جاري التطبيق التلقائي بدون فقدان عملك...');
    purgeAppCachesForReload().finally(function () {
      setTimeout(function () {
        try {
          window.location.reload();
        } catch (_eRel) {
          window.location.href = window.location.href;
        }
      }, 400);
    });
  }

  async function checkForUpdates(opts) {
    var options = opts || {};
    if (isUpdateReloadInFlight) return { updated: true, status: 'reloading', fsmState: updateFsmState.state };
    if (isAppOfflineNow()) return { updated: false, status: 'offline', fsmState: updateFsmState.state };
    if (isVersionCheckInFlight && !options.manual) return { updated: false, status: 'busy', fsmState: updateFsmState.state };

    isVersionCheckInFlight = true;
    var core = root.RGCrmCore;
    var curVer = String(root.__RG_BUILD_VERSION__ || '').trim();
    setUpdateFsmState('CHECKING', { currentVersion: curVer, errorMessage: '', deferReasons: [] });

    try {
      var wdState = getBootWatchdogState();
      var needRollback = (core && typeof core.shouldTriggerRollback === 'function')
        ? core.shouldTriggerRollback({ bootFailures: Number(wdState.bootFailures || 0), maxFailures: 2, currentVersion: curVer })
        : (Number(wdState.bootFailures || 0) >= 2);
      if (needRollback && wdState.lastAttemptVersion && wdState.lastAttemptVersion === curVer) {
        setUpdateFsmState('FAILED', { errorMessage: 'Repeated boot failure watchdog triggered', bootFailures: Number(wdState.bootFailures || 0) });
        await rollbackLastUpdate('boot_failure_watchdog');
        return { updated: false, status: 'rollback', currentVersion: curVer };
      }

      if (typeof root.__RG_CHECK_SW_UPDATE__ === 'function') {
        root.__RG_CHECK_SW_UPDATE__().catch(function () {});
      }
      var manifest = await fetchRemoteVersionManifest();
      lastVersionCheckAt = new Date().toISOString();
      var remVer = String((manifest && (manifest.latestVersion || manifest.version)) || options.remoteVersionHint || '').trim();
      if (remVer) lastCheckedRemoteVersion = remVer;

      if (!remVer) {
        lastUpdateStatus = 'unavailable';
        setUpdateFsmState('FAILED', { errorMessage: 'Manifest unavailable' });
        if (options.manual) {
          pushSyncDiagnostic('update', 'warn', 'تعذر قراءة ملف بيان الإصدار من الخادم', 'Trigger: ' + String(options.trigger || 'manual'));
        }
        return { updated: false, status: 'unavailable', currentVersion: curVer };
      }

      if (wdState.rolledBackVersion && wdState.rolledBackVersion === remVer && !options.manual) {
        lastUpdateStatus = 'rollback_pinned';
        setUpdateFsmState('ROLLBACK', { targetVersion: remVer, rollbackReason: wdState.rollbackReason || 'pinned_after_rollback' });
        return { updated: false, status: 'rollback_pinned', currentVersion: curVer, remoteVersion: remVer };
      }

      var lastAttempt = { version: '', at: 0 };
      try {
        var rawAtt = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(AUTO_UPDATE_ATTEMPT_KEY) : '';
        if (rawAtt) lastAttempt = JSON.parse(rawAtt) || lastAttempt;
      } catch (_eAtt) {}

      var safetyEval = evaluateUpdateSafetyNow(options);
      var decision = (core && typeof core.shouldTriggerAutoUpdateReload === 'function')
        ? core.shouldTriggerAutoUpdateReload({
            currentVersion: curVer,
            remoteVersion: remVer,
            isUpdating: isUpdateReloadInFlight,
            lastAttemptVer: lastAttempt.version,
            lastAttemptAt: lastAttempt.at,
            cooldownMs: 30000,
            hasInFlightMutations: !safetyEval.safe,
            hasUnsavedChanges: false,
            ignoreUnsaved: Boolean(options.ignoreUnsaved)
          })
        : {
            shouldReload: Boolean(curVer && remVer && curVer !== 'dev' && remVer !== 'dev' && curVer !== remVer && safetyEval.safe),
            reason: (curVer === remVer) ? 'up_to_date' : 'new_version_detected',
            targetVersion: remVer,
            deferMs: 2500
          };

      if (decision.reason === 'up_to_date' || !curVer || curVer === 'dev' || remVer === 'dev' || curVer === remVer) {
        lastUpdateStatus = 'up_to_date';
        setUpdateFsmState('COMPLETED', {
          currentVersion: curVer,
          targetVersion: remVer,
          downloadPct: 100,
          integrityVerified: true,
          integrityHash: String((manifest && manifest.integrityHash) || '')
        });
        if (options.manual) {
          pushSyncDiagnostic('update', 'info', 'التطبيق يعمل على أحدث إصدار متاح (' + curVer + ')', 'Trigger: ' + String(options.trigger || 'manual'));
        }
        return { updated: false, upToDate: true, status: 'up_to_date', currentVersion: curVer, remoteVersion: remVer };
      }

      if (decision.reason === 'cooldown_antiloop') {
        lastUpdateStatus = 'cooldown';
        setUpdateFsmState('READY', { targetVersion: remVer, deferReasons: ['cooldown_antiloop'] });
        pushSyncDiagnostic('update', 'warn', 'تم تأجيل إعادة التحميل التلقائي مؤقتاً لمنع التكرار السريع (' + remVer + ')', 'Wait: ' + Math.round(Number(decision.waitMs || 0) / 1000) + 's');
        return { updated: false, status: 'cooldown', currentVersion: curVer, remoteVersion: remVer };
      }

      // Background asset download & SHA-256 verification before entering READY/APPLYING
      if (manifest) {
        var verResult = await downloadAndVerifyManifestBundle(manifest);
        if (!verResult.ok) {
          setUpdateFsmState('FAILED', {
            targetVersion: remVer,
            errorMessage: verResult.reason || 'integrity_verification_failed',
            integrityVerified: false
          });
          await rollbackLastUpdate(verResult.reason || 'sha256_verification_failed');
          return { updated: false, status: 'verification_failed', reason: verResult.reason, currentVersion: curVer, remoteVersion: remVer };
        }
      }

      // Enter READY after verification, then re-check Safe Update Point
      safetyEval = evaluateUpdateSafetyNow(options);
      setUpdateFsmState('READY', {
        targetVersion: remVer,
        downloadPct: 100,
        integrityVerified: true,
        deferReasons: safetyEval.reasons || []
      });

      if (safetyEval.safe) {
        performSafeAutoReload(remVer, options.trigger || 'verified_safe_update');
        return { updated: true, status: 'applying', currentVersion: curVer, remoteVersion: remVer };
      }

      lastUpdateStatus = 'deferred';
      pushSyncDiagnostic('update', 'warn', 'التحديث (' + remVer + ') جاهز ومؤجل لنقطة آمنة (' + (safetyEval.reasons || []).join(', ') + ')', 'Auto retry');
      if (notifiedUnsavedUpdateVer !== remVer) {
        notifiedUnsavedUpdateVer = remVer;
        toast((state.prefs.lang === 'en') ? 'Verified update ready — will apply automatically at next safe point.' : 'تم تجهيز تحديث جديد والتحقق منه — سيتم التبديل تلقائياً بمجرد انتهاء عملك الحالي.');
      }
      if (pendingUpdateDeferTimer) clearTimeout(pendingUpdateDeferTimer);
      pendingUpdateDeferTimer = setTimeout(function () {
        pendingUpdateDeferTimer = null;
        checkForUpdates({ trigger: 'safe_point_retry', remoteVersionHint: remVer }).catch(function () {});
      }, Number(safetyEval.deferMs || 3000));
      return { updated: false, deferred: true, status: 'deferred_safe_point', reasons: safetyEval.reasons, currentVersion: curVer, remoteVersion: remVer };
    } finally {
      isVersionCheckInFlight = false;
    }
  }

  function applyPendingUpdateNow() {
    var safety = evaluateUpdateSafetyNow({ ignoreUnsaved: false });
    if (!safety.safe) {
      toast((state.prefs.lang === 'en') ? ('Update deferred cleanly due to: ' + safety.reasons.join(', ')) : ('تم تأجيل التحديث لحماية تعديلاتك الجارية (' + safety.reasons.join('، ') + ').'));
      return Promise.resolve({ updated: false, deferred: true, reasons: safety.reasons });
    }
    return checkForUpdates({ manual: true, trigger: 'manual_apply', remoteVersionHint: lastCheckedRemoteVersion || updateFsmState.targetVersion });
  }

  function onSwWaitingNotice(info) {
    var hintVer = lastCheckedRemoteVersion || (lastUpdateManifest && lastUpdateManifest.latestVersion) || '';
    if (updateFsmState.state === 'IDLE' || updateFsmState.state === 'COMPLETED') {
      setUpdateFsmState('READY', {
        targetVersion: hintVer || 'sw_waiting',
        downloadPct: 100
      });
    }
    checkForUpdates({ trigger: 'sw_waiting_' + String((info && info.state) || 'ready'), remoteVersionHint: hintVer }).catch(function () {});
  }

  function handleSwControllerChange() {
    if (isUpdateReloadInFlight) return;
    var safety = evaluateUpdateSafetyNow({ ignoreUnsaved: false });
    if (!safety.safe) {
      setUpdateFsmState('READY', { deferReasons: safety.reasons || ['sw_controller_deferred'] });
      pushSyncDiagnostic('update', 'warn', 'تم تفعيل عامل الخدمة الجديد (Service Worker) — مؤجل لنقطة آمنة', (safety.reasons || []).join(','));
      if (pendingUpdateDeferTimer) clearTimeout(pendingUpdateDeferTimer);
      pendingUpdateDeferTimer = setTimeout(function () {
        pendingUpdateDeferTimer = null;
        handleSwControllerChange();
      }, 2500);
      return;
    }
    pushSyncDiagnostic('update', 'info', 'تم تفعيل إصدار جديد من Service Worker — جاري التبديل الآمن', 'controllerchange');
    performSafeAutoReload(lastCheckedRemoteVersion || String(root.__RG_BUILD_VERSION__ || ''), 'sw_controllerchange');
  }

  root.RGUpdateManager = {
    checkForUpdates: checkForUpdates,
    applyPendingUpdate: applyPendingUpdateNow,
    onSwWaiting: onSwWaitingNotice,
    handleSwControllerChange: handleSwControllerChange,
    rollbackLastUpdate: rollbackLastUpdate,
    getStatus: getSyncStatusSummary,
    getFsmState: function () { return Object.assign({}, updateFsmState); },
    getManifest: function () { return lastUpdateManifest ? Object.assign({}, lastUpdateManifest) : null; }
  };

  function recordSseEventOnce(evData) {
    if (!evData || typeof evData !== 'object') return true;
    var core = root.RGCrmCore;
    var key = String(evData.eventId || (String(evData.seq || evData.version || evData.at || '') + ':' + String(evData.type || '') + ':' + String(evData.entityId || evData.action || '')));
    if (key === '::' || key === '') return true;
    if (core && typeof core.dedupeRealtimeEventWindow === 'function') {
      return core.dedupeRealtimeEventWindow(sseEventDedupState, key, 250);
    }
    if (seenSseEventIds[key]) return false;
    seenSseEventIds[key] = true;
    seenSseEventOrder.push(key);
    if (seenSseEventOrder.length > 250) {
      var oldest = seenSseEventOrder.shift();
      delete seenSseEventIds[oldest];
    }
    return true;
  }

  function scheduleNextDeltaPoll() {
    if (deltaSyncTimer) {
      clearTimeout(deltaSyncTimer);
      deltaSyncTimer = null;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (isAppOfflineNow()) return;
    var curUser = root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null;
    if (!curUser) return;
    var core = root.RGCrmCore;
    var delayMs = (core && typeof core.computeAdaptiveSyncDelay === 'function')
      ? core.computeAdaptiveSyncDelay({
          isOnline: !isAppOfflineNow(),
          isVisible: typeof document === 'undefined' || document.visibilityState !== 'hidden',
          sseConnected: sseConnected,
          consecutiveErrors: consecutiveSyncErrors,
          sseHeartbeatMs: 15000,
          fallbackPollMs: 3000
        })
      : (sseConnected ? 15000 : 3000);
    if (!delayMs || delayMs <= 0) return;
    deltaSyncTimer = setTimeout(function () {
      deltaSyncTimer = null;
      runDeltaSync().catch(function () {});
    }, delayMs);
  }

  async function syncSettingsChangesSilently(curUser) {
    try {
      if (!root.RGApi || !root.RGApi.callApi) return;
      var sRes = await root.RGApi.callApi('getSettings', { forceRefresh: true, silentRefresh: true });
      if (!sRes || !sRes.success || !sRes.data) return;
      var sData = sRes.data;
      if (sData.role_ui_defaults) {
        setRoleUiDefaults(sData.role_ui_defaults);
      }
      if (sData.stats_control_config) {
        setStatsControlConfig(sData.stats_control_config);
      }
      if (sData.call_wrapup_shortcuts) {
        setCallWrapupShortcutsConfig(sData.call_wrapup_shortcuts);
      }
      if (sData.ui_simplification) {
        applyUiSimplification(sData.ui_simplification, true);
      }
      if (sData.handover_settings) {
        setHandoverSettings(sData.handover_settings);
      }
      if (sData.customer_notes_config) {
        setCustomerNotesConfig(sData.customer_notes_config);
      }
      if (curUser) {
        refreshSidebarNavDom(curUser);
      }
    } catch (_eSet) {}
  }

  async function runDeltaSync() {
    var curUser = root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null;
    if (!curUser) return;
    if (isAppOfflineNow()) {
      setRealtimeFsmState('DISCONNECTED', {
        sseConnected: false,
        transport: 'offline',
        lastError: 'offline'
      });
      return;
    }
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (isDeltaSyncInFlight) return;

    isDeltaSyncInFlight = true;
    var deltaStartedAtMs = Date.now();
    var deltaStartNotifEpoch = getCombinedNotifEpoch();
    setRealtimeFsmState('SYNCING', {
      transport: sseConnected ? 'sse' : 'polling',
      sseConnected: sseConnected,
      lastSeq: Math.max(Number(lastSseSeq || 0), Number((root.RGApi && root.RGApi.getDeltaCursor && root.RGApi.getDeltaCursor()) || 0))
    });

    try {
      var storedCursor = (root.RGApi && typeof root.RGApi.getDeltaCursor === 'function') ? Number(root.RGApi.getDeltaCursor() || 0) : 0;
      var cursorSeq = Math.max(Number(lastSseSeq || 0), storedCursor);
      var anyChanges = false;
      var totalProcessedThisRun = 0;
      var wasRecovering = consecutiveSyncErrors > 0 || networkDegraded;
      var lastCombinedDelta = null;

      for (var pageHop = 0; pageHop < 3; pageHop++) {
        var res = await root.RGApi.callApi('getDeltaSync', {
          updatedAfter: state.lastDeltaSyncAt || '',
          afterSeq: cursorSeq,
          limit: 200,
          silentRefresh: true
        });
        if (!res || !res.success || !res.data) {
          consecutiveSyncErrors += 1;
          failedEventsCount += 1;
          setRealtimeFsmState('ERROR', {
            consecutiveErrors: consecutiveSyncErrors,
            failedEventsCount: failedEventsCount,
            lastError: (res && res.message) || (res && res.error) || 'SYNC_RETRY'
          });
          if (consecutiveSyncErrors === 1 || !networkDegraded) {
            networkDegraded = true;
            pushSyncDiagnostic('sync', 'warn', 'تعثر فحص المزامنة اللحظية — ستُعاد المحاولة تلقائياً', (res && res.message) || (res && res.error) || 'SYNC_RETRY');
          }
          return;
        }

        consecutiveSyncErrors = 0;
        networkDegraded = false;
        var d = res.data;
        lastCombinedDelta = d;
        if (d.serverTime) state.lastDeltaSyncAt = d.serverTime;
        if (typeof d.syncVersion === 'number' && d.syncVersion > lastSyncVersion) {
          lastSyncVersion = d.syncVersion;
        }
        if (typeof d.latestSeq === 'number' && d.latestSeq > cursorSeq) {
          cursorSeq = d.latestSeq;
        }
        if (cursorSeq > lastSseSeq) {
          lastSseSeq = cursorSeq;
        }

        var prevRole = curUser.role;
        var prevDelId = curUser.activeDelegation ? curUser.activeDelegation.id : '';
        var prevPermsStr = JSON.stringify((curUser.permissions || []).slice().sort());
        var prevOvStr = JSON.stringify(curUser.uiOverrides || {});

        if (root.RGApi && typeof root.RGApi.applyDeltaSyncToCache === 'function') {
          root.RGApi.applyDeltaSyncToCache(d);
        }

        var hasNotifTombstones = Boolean((Array.isArray(d.deletedNotificationIds) && d.deletedNotificationIds.length > 0) || d.deletedAllNotificationsBefore);
        var canApplyDeltaNotif = !d._staleNotificationsSkipped &&
          !(root.RGApi && typeof root.RGApi.isNotificationMutationInFlight === 'function' && root.RGApi.isNotificationMutationInFlight()) &&
          (getCombinedNotifEpoch() === deltaStartNotifEpoch || hasNotifTombstones);
        if (canApplyDeltaNotif && d.notifications) {
          var cleanDeltaNotifs = sanitizeClientNotifs(d.notifications);
          var nextNotifFp = computeFingerprintSafe(cleanDeltaNotifs);
          if (nextNotifFp !== lastFingerprints.notifications) {
            applyNotificationsState(cleanDeltaNotifs);
            var openPopDelta = document.getElementById('notif-popover');
            if (openPopDelta && typeof openPopDelta._rgRerender === 'function') {
              openPopDelta._rgRerender();
            }
          }
        }
        if (Array.isArray(d.announcements)) {
          var nextAnnFp = computeFingerprintSafe(d.announcements);
          if (nextAnnFp !== lastFingerprints.announcements) {
            setAnnouncements(d.announcements);
          }
        }
        if (Array.isArray(d.locks)) {
          setActiveLocks(d.locks);
        }

        var deltaUiCfg = d.clientUiConfig && typeof d.clientUiConfig === 'object' ? d.clientUiConfig : null;
        var nextRoleDefaults = d.roleUiDefaults || (deltaUiCfg && deltaUiCfg.roleUiDefaults) || null;
        var nextUiSimp = d.uiSimplification || (deltaUiCfg && deltaUiCfg.uiSimplification) || null;
        var uiCfgChanged = false;
        if (nextRoleDefaults) {
          var prevRoleDefFp = computeFingerprintSafe(state.roleUiDefaults || {});
          setRoleUiDefaults(nextRoleDefaults);
          if (computeFingerprintSafe(state.roleUiDefaults || {}) !== prevRoleDefFp) {
            uiCfgChanged = true;
          }
        }
        if (nextUiSimp) {
          var prevUiSimpFp = computeFingerprintSafe(state.uiSimplification || {});
          applyUiSimplification(nextUiSimp, true);
          if (computeFingerprintSafe(state.uiSimplification || {}) !== prevUiSimpFp) {
            uiCfgChanged = true;
          }
        }
        if (deltaUiCfg && deltaUiCfg.statsControlConfig) {
          setStatsControlConfig(deltaUiCfg.statsControlConfig);
        }
        if (deltaUiCfg && deltaUiCfg.handoverSettings) {
          setHandoverSettings(deltaUiCfg.handoverSettings);
        }

        var userShellChanged = false;
        if (d.user && root.RGAuth && typeof root.RGAuth.setUser === 'function') {
          var nextDelId = d.user.activeDelegation ? d.user.activeDelegation.id : '';
          var nextPermsStr = JSON.stringify((d.user.permissions || []).slice().sort());
          var nextOvStr = JSON.stringify(d.user.uiOverrides || {});
          if (d.user.role !== prevRole || prevDelId !== nextDelId || prevPermsStr !== nextPermsStr || prevOvStr !== nextOvStr) {
            userShellChanged = true;
            root.RGAuth.setUser(d.user);
          }
        }
        if (userShellChanged || uiCfgChanged) {
          var effectiveShellUser = d.user || (root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : curUser);
          applyUiSimplification(state.uiSimplification, true);
          var hasOpenModalNow = Boolean(document.getElementById('modal-root') && document.getElementById('modal-root').firstElementChild);
          if (hasOpenModalNow) {
            refreshSidebarNavDom(effectiveShellUser);
          } else {
            renderAppShell(effectiveShellUser);
            renderRoute().catch(function () {});
          }
        }

        if (d.callWrapupShortcuts) {
          setCallWrapupShortcutsConfig(d.callWrapupShortcuts);
        }
        if (d.customerNotesConfig) {
          setCustomerNotesConfig(d.customerNotesConfig);
        }
        if (Array.isArray(d.customerNoteStatuses)) {
          setCustomerNoteStatuses(d.customerNoteStatuses);
        }
        if (d.changedSettings) {
          syncSettingsChangesSilently(d.user || curUser).catch(function () {});
        }

        var hasEmployeeChanges = Boolean(
          (Array.isArray(d.changedEmployees) && d.changedEmployees.length > 0) ||
          (Array.isArray(d.deletedEmployeeIds) && d.deletedEmployeeIds.length > 0) ||
          Boolean(d.changedDelegations) ||
          Boolean(d.changedRoles)
        );
        if (hasEmployeeChanges && state.employees && state.employees.loaded) {
          var prevEmpItems = Array.isArray(state.employees.items) ? state.employees.items.slice() : [];
          var mergedEmps = (root.RGCrmCore && root.RGCrmCore.mergeDeltaRecords && Array.isArray(d.changedEmployees) && d.changedEmployees.length > 0)
            ? root.RGCrmCore.mergeDeltaRecords(prevEmpItems, d.changedEmployees, 'id')
            : prevEmpItems;
          if (Array.isArray(d.deletedEmployeeIds) && d.deletedEmployeeIds.length > 0) {
            var delEmpMap = {};
            d.deletedEmployeeIds.forEach(function (did) { if (did) delEmpMap[String(did)] = true; });
            mergedEmps = mergedEmps.filter(function (emp) { return emp && !delEmpMap[String(emp.id)]; });
          }
          if (root.RGCrmCore && typeof root.RGCrmCore.dedupeEmployeesList === 'function') {
            mergedEmps = root.RGCrmCore.dedupeEmployeesList(mergedEmps);
          }
          setEmployeesState({
            items: mergedEmps,
            lastUpdatedAt: new Date().toISOString()
          });
        }

        var hasCustomerNoteChanges = Boolean(
          (Array.isArray(d.changedCustomerNotes) && d.changedCustomerNotes.length > 0) ||
          (Array.isArray(d.changedCustomers) && d.changedCustomers.length > 0) ||
          Boolean(d.customerNotesConfig) ||
          Boolean(Array.isArray(d.customerNoteStatuses) && d.customerNoteStatuses.length > 0)
        );
        var hasExtraModuleChanges = Boolean(
          (Array.isArray(d.changedFollowUpHistory) && d.changedFollowUpHistory.length > 0) ||
          (Array.isArray(d.changedProblemUpdates) && d.changedProblemUpdates.length > 0) ||
          (Array.isArray(d.changedExtensions) && d.changedExtensions.length > 0) ||
          (Array.isArray(d.changedActivityLogs) && d.changedActivityLogs.length > 0)
        );

        var prevDeltaMeta = {
          todayRadarCounts: lastDeltaRadarCountsSnap,
          announcementsFp: lastFingerprints.announcements
        };
        var pageHasChanges = ((root.RGCrmCore && typeof root.RGCrmCore.hasMeaningfulDeltaChanges === 'function')
          ? root.RGCrmCore.hasMeaningfulDeltaChanges(d, prevDeltaMeta)
          : Boolean(
              (Array.isArray(d.changedReservations) && d.changedReservations.length > 0) ||
              (Array.isArray(d.deletedReservationIds) && d.deletedReservationIds.length > 0) ||
              (Array.isArray(d.changedFollowUps) && d.changedFollowUps.length > 0) ||
              (Array.isArray(d.deletedFollowUpIds) && d.deletedFollowUpIds.length > 0) ||
              (Array.isArray(d.changedProblems) && d.changedProblems.length > 0) ||
              (Array.isArray(d.deletedProblemIds) && d.deletedProblemIds.length > 0) ||
              hasEmployeeChanges ||
              Boolean(d.changedSettings) ||
              Boolean(d.deletedAllReservationsBefore) ||
              (Array.isArray(d.deletedAnnouncementIds) && d.deletedAnnouncementIds.length > 0)
            )) || hasCustomerNoteChanges || hasExtraModuleChanges;
        if (d.todayRadarCounts && typeof d.todayRadarCounts === 'object') {
          lastDeltaRadarCountsSnap = Object.assign({}, d.todayRadarCounts);
        }

        if (d.syncStatusChanged && root.RGApi) {
          if (typeof root.RGApi.markScopesStale === 'function') root.RGApi.markScopesStale(['sync']);
          else if (root.RGApi.invalidateScopes) root.RGApi.invalidateScopes(['sync']);
        }

        if (pageHasChanges && root.RGApi) {
          anyChanges = true;
          var scopesToInvalidate = ['dashboard', 'activity', 'reports', 'todayRadar', 'followUps', 'sync'];
          if ((Array.isArray(d.changedReservations) && d.changedReservations.length > 0) || (Array.isArray(d.deletedReservationIds) && d.deletedReservationIds.length > 0) || d.deletedAllReservationsBefore) {
            scopesToInvalidate.push('employees', 'reservations', 'followUps', 'problems', 'customers');
          }
          if ((Array.isArray(d.deletedProblemIds) && d.deletedProblemIds.length > 0)) {
            scopesToInvalidate.push('problems', 'reservations', 'notifications', 'customers');
          }
          if (hasCustomerNoteChanges) {
            scopesToInvalidate.push('customers', 'reservations', 'problems');
            try { document.dispatchEvent(new CustomEvent('rg:customernoteschange', { detail: { notes: d.changedCustomerNotes || [], customers: d.changedCustomers || [] } })); } catch (_eNc) {}
          }
          if ((Array.isArray(d.deletedEmployeeIds) && d.deletedEmployeeIds.length > 0) || d.changedDelegations || d.changedRoles) {
            scopesToInvalidate.push('employees');
          }
          if (d.changedSettings) {
            scopesToInvalidate.push('settings', 'employees', 'sync', 'customers');
          }
          if (d.deletedAllReservationsBefore && root.RGApi.clearCache) {
            root.RGApi.clearCache(scopesToInvalidate);
          } else if (typeof root.RGApi.markScopesStale === 'function') {
            root.RGApi.markScopesStale(scopesToInvalidate);
          } else if (root.RGApi.invalidateScopes) {
            root.RGApi.invalidateScopes(scopesToInvalidate);
          }
        }

        var evCount = Array.isArray(d.events) ? d.events.length : 0;
        totalProcessedThisRun += evCount;

        if (!d.hasMoreEvents || evCount === 0) break;
      }

      lastDeltaDurationMs = Math.max(1, Date.now() - deltaStartedAtMs);
      processedEventsCount += totalProcessedThisRun;
      if (pendingDeltaTriggerAt > 0) {
        var triggerLat = Math.max(1, Date.now() - pendingDeltaTriggerAt);
        pendingDeltaTriggerAt = 0;
        lastSseLatencyMs = triggerLat;
        lastDeltaLatencySamples.push(triggerLat);
        if (lastDeltaLatencySamples.length > 20) lastDeltaLatencySamples.shift();
        avgSseLatencyMs = Math.round(lastDeltaLatencySamples.reduce(function (a, b) { return a + b; }, 0) / lastDeltaLatencySamples.length);
      }

      setRealtimeFsmState('SYNCED', {
        transport: sseConnected ? 'sse' : 'polling',
        sseConnected: sseConnected,
        lastSeq: lastSseSeq,
        latestServerSeq: Number((lastCombinedDelta && lastCombinedDelta.latestSeq) || lastSseSeq),
        receivedEventsCount: receivedEventsCount,
        processedEventsCount: processedEventsCount,
        failedEventsCount: failedEventsCount,
        lastLatencyMs: lastSseLatencyMs,
        avgLatencyMs: avgSseLatencyMs,
        lastSyncDurationMs: lastDeltaDurationMs,
        consecutiveErrors: 0,
        lastError: '',
        lastSyncedAt: new Date().toISOString()
      });

      if (anyChanges && lastCombinedDelta) {
        pushSyncDiagnostic(
          'delta',
          'info',
          'تمت مزامنة تحديثات لحظية من الخادم',
          'Seq:' + lastSseSeq +
          ' · Res:' + ((lastCombinedDelta.changedReservations && lastCombinedDelta.changedReservations.length) || 0) +
          ' · FU:' + ((lastCombinedDelta.changedFollowUps && lastCombinedDelta.changedFollowUps.length) || 0) +
          ' · Prb:' + ((lastCombinedDelta.changedProblems && lastCombinedDelta.changedProblems.length) || 0) +
          ' · Cust:' + ((lastCombinedDelta.changedCustomers && lastCombinedDelta.changedCustomers.length) || 0)
        );
      }

      if (lastCombinedDelta) {
        document.dispatchEvent(new CustomEvent('rg:deltasync', { detail: lastCombinedDelta }));
      }

      if (wasRecovering) {
        pushSyncDiagnostic('sync', 'info', 'تمت استعادة المزامنة مع الخادم وتحديث البيانات', '');
        if (root.RGApi && typeof root.RGApi.syncOfflineQueue === 'function') {
          root.RGApi.syncOfflineQueue().then(function () { updateOfflineBanner().catch(function () {}); }).catch(function () {});
        }
        refreshCurrentRouteAndNotifications({ manual: false }).catch(function () {});
      } else if (anyChanges && canRunSilentAutoRefreshNow()) {
        if (state.route === 'activity' || state.route === 'reports' || state.route === 'customers') {
          refreshCurrentRouteAndNotifications({ manual: false }).catch(function () {});
        }
      }
    } catch (err) {
      consecutiveSyncErrors += 1;
      failedEventsCount += 1;
      setRealtimeFsmState('ERROR', {
        consecutiveErrors: consecutiveSyncErrors,
        failedEventsCount: failedEventsCount,
        lastError: (err && err.message) || 'NETWORK_ERROR'
      });
      if (!networkDegraded) {
        networkDegraded = true;
        pushSyncDiagnostic('sync', 'warn', 'انقطاع مؤقت في الاتصال أثناء المزامنة', (err && err.message) || 'NETWORK_ERROR');
      }
    } finally {
      isDeltaSyncInFlight = false;
      scheduleNextDeltaPoll();
    }
  }

  function scheduleDebouncedDeltaSync() {
    if (deltaDebounceTimer) clearTimeout(deltaDebounceTimer);
    deltaDebounceTimer = setTimeout(function () {
      deltaDebounceTimer = null;
      runDeltaSync().catch(function () {});
    }, 180);
  }

  function stopSseConnection() {
    sseConnected = false;
    if (sseReconnectTimer) {
      clearTimeout(sseReconnectTimer);
      sseReconnectTimer = null;
    }
    if (sseSource) {
      try { sseSource.close(); } catch (_e) {}
      sseSource = null;
    }
  }

  function handleIncomingSseEvent(ev) {
    var evData = null;
    if (ev && ev.data) {
      try { evData = JSON.parse(ev.data); } catch (_e) { evData = null; }
    }
    if (ev && ev.lastEventId) {
      var parsedLastId = Number(ev.lastEventId);
      if (isFinite(parsedLastId) && parsedLastId > lastSseSeq) lastSseSeq = parsedLastId;
    }
    if (evData && typeof evData.seq === 'number' && evData.seq > lastSseSeq) {
      lastSseSeq = evData.seq;
    }
    if (evData && typeof evData.lastSeq === 'number' && evData.lastSeq > lastSseSeq) {
      lastSseSeq = evData.lastSeq;
    }
    if (ev && ev.type === 'ready' && evData) {
      if (typeof evData.lastSeq === 'number' && evData.lastSeq > lastSseSeq && root.RGApi && typeof root.RGApi.getDeltaCursor === 'function') {
        if (root.RGApi.getDeltaCursor() > 0 && evData.lastSeq > root.RGApi.getDeltaCursor()) {
          scheduleDebouncedDeltaSync();
        }
      }
      if (evData.appVersion) {
        checkForUpdates({ trigger: 'sse_ready', remoteVersionHint: evData.appVersion }).catch(function () {});
      }
      setRealtimeFsmState('CONNECTED', {
        transport: 'sse',
        sseConnected: true,
        lastSeq: lastSseSeq
      });
      return;
    }
    if (ev && ev.type === 'rotate') {
      stopSseConnection();
      sseConnected = true;
      sseErrorCount = 0;
      if (root.RGAuth && root.RGAuth.getUser && root.RGAuth.getUser() && !isAppOfflineNow() && (!document || document.visibilityState !== 'hidden')) {
        sseReconnectTimer = setTimeout(startSseConnection, 120);
      }
      return;
    }
    if (evData) {
      if (!evData.eventId && ev && ev.lastEventId) {
        evData.eventId = String(ev.lastEventId);
      }
      if (!recordSseEventOnce(evData)) return;
    }

    receivedEventsCount += 1;
    pendingDeltaTriggerAt = (evData && Number(evData.emittedAtMs || 0) > 0) ? Number(evData.emittedAtMs) : Date.now();
    if (evData && Number(evData.emittedAtMs || 0) > 0) {
      var directSseLat = Math.max(1, Date.now() - Number(evData.emittedAtMs));
      if (directSseLat < 120000) {
        lastSseLatencyMs = directSseLat;
        lastDeltaLatencySamples.push(directSseLat);
        if (lastDeltaLatencySamples.length > 20) lastDeltaLatencySamples.shift();
        avgSseLatencyMs = Math.round(lastDeltaLatencySamples.reduce(function (a, b) { return a + b; }, 0) / lastDeltaLatencySamples.length);
      }
    }

    var curUser = root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null;
    if (evData && curUser && evData.actorId && String(evData.actorId) === String(curUser.id)) {
      if (Array.isArray(evData.scopes) && evData.scopes.length && root.RGApi) {
        if (typeof root.RGApi.markScopesStale === 'function') root.RGApi.markScopesStale(evData.scopes);
        else if (root.RGApi.clearCache) root.RGApi.clearCache(evData.scopes);
      }
      if (evData.originTabId && evData.originTabId === tabInstanceId) {
        if (root.RGApi && typeof root.RGApi.setDeltaCursor === 'function' && lastSseSeq > 0) {
          root.RGApi.setDeltaCursor(lastSseSeq);
        }
        return;
      }
    }

    setRealtimeFsmState('CONNECTED', {
      transport: 'sse',
      sseConnected: true,
      lastSeq: lastSseSeq,
      receivedEventsCount: receivedEventsCount,
      lastLatencyMs: lastSseLatencyMs,
      avgLatencyMs: avgSseLatencyMs
    });

    scheduleDebouncedDeltaSync();
  }

  function startSseConnection() {
    stopSseConnection();
    if (typeof EventSource === 'undefined') {
      setRealtimeFsmState('RECONNECTING', { transport: 'polling', sseConnected: false });
      return;
    }
    if (!root.RGApi || !root.RGApi.isBackendConnected || !root.RGApi.isBackendConnected()) return;
    var token = root.RGApi.getToken ? root.RGApi.getToken() : '';
    if (!token || isAppOfflineNow()) return;

    var cursorSeq = Math.max(Number(lastSseSeq || 0), Number((root.RGApi && root.RGApi.getDeltaCursor && root.RGApi.getDeltaCursor()) || 0));
    try {
      var sseUrl = '/api/events?token=' + encodeURIComponent(token) + (cursorSeq > 0 ? '&since=' + encodeURIComponent(String(cursorSeq)) : '');
      var src = new EventSource(sseUrl);
      sseSource = src;
      src.addEventListener('open', function () {
        var wasDisconnected = sseErrorCount > 0;
        sseConnected = true;
        sseErrorCount = 0;
        setRealtimeFsmState('CONNECTED', { transport: 'sse', sseConnected: true, lastSeq: cursorSeq });
        scheduleNextDeltaPoll();
        if (wasDisconnected) {
          pushSyncDiagnostic('sse', 'info', 'تمت استعادة قناة البث اللحظي (SSE)', '');
          runDeltaSync().catch(function () {});
        }
      });
      src.addEventListener('ready', handleIncomingSseEvent);
      src.addEventListener('rotate', handleIncomingSseEvent);
      src.addEventListener('crm', handleIncomingSseEvent);
      src.addEventListener('delta', handleIncomingSseEvent);
      src.addEventListener('announcement', handleIncomingSseEvent);
      src.addEventListener('lock', handleIncomingSseEvent);
      src.addEventListener('settings', handleIncomingSseEvent);
      src.onerror = function () {
        stopSseConnection();
        sseErrorCount += 1;
        setRealtimeFsmState('RECONNECTING', { transport: 'polling', sseConnected: false, lastError: 'SSE fallback to polling' });
        if (sseErrorCount === 1) {
          pushSyncDiagnostic('sse', 'info', 'تم تفعيل وضع المزامنة السريعة التلقائي (Polling 3s)', 'SSE fallback');
        }
        scheduleNextDeltaPoll();
        if (root.RGAuth && root.RGAuth.getUser && root.RGAuth.getUser() && !isAppOfflineNow() && (!document || document.visibilityState !== 'hidden')) {
          var backoffMs = Math.min(30000, 3000 * Math.pow(2, Math.min(3, sseErrorCount - 1)));
          sseReconnectTimer = setTimeout(startSseConnection, backoffMs);
        }
      };
    } catch (_e) {}
  }

  function openConflictResolutionModal(det, localDraftArg) {
    var cRoot = getConfirmRoot();
    if (!cRoot) return false;
    var nowMs = Date.now();
    if (nowMs - lastConflictModalOpenAt < 400) return false;
    lastConflictModalOpenAt = nowMs;

    var draftObj = (det && det.localDraft) || localDraftArg || {};
    var core = root.RGCrmCore;
    var model = (core && typeof core.buildConflictResolutionModel === 'function')
      ? core.buildConflictResolutionModel(det, draftObj)
      : {
          action: (det && det.action) || '',
          entityType: (det && det.entityType) || 'Reservation',
          entityId: (det && det.entityId) || '',
          serverRowVersion: (det && det.serverRowVersion) || null,
          serverUpdatedAt: (det && det.serverUpdatedAt) || '',
          localDraft: draftObj,
          serverRecord: (det && det.serverRecord) || null,
          fields: [],
          message: (det && det.message) || ''
        };

    var isEn = state.prefs.lang === 'en';
    var rows = Array.isArray(model.fields) && model.fields.length > 0
      ? model.fields
      : (Array.isArray(model.conflictingFields) ? model.conflictingFields : []);
    var canMergeRetry = Boolean(model.action && root.RGApi && typeof root.RGApi.callApi === 'function');

    var tableHtml = rows.length > 0
      ? '<div class="table-wrap" style="margin-top:10px;max-height:240px;overflow:auto;"><table class="data-table" style="width:100%;table-layout:fixed;font-size:12.5px;"><thead><tr>' +
          '<th style="width:26%;">' + (isEn ? 'Field' : 'الحقل') + '</th>' +
          '<th style="width:37%;">' + (isEn ? 'Your Local Draft' : 'نسختك المحلية') + '</th>' +
          '<th style="width:37%;">' + (isEn ? 'Latest Server Value' : 'نسخة الخادم') + '</th>' +
        '</tr></thead><tbody>' +
        rows.map(function (r) {
          var fLabel = (isEn ? r.field : (r.labelAr || r.field)) || '-';
          return '<tr>' +
            '<td style="overflow-wrap:anywhere;"><strong>' + escapeHtml(String(fLabel)) + '</strong></td>' +
            '<td style="color:var(--primary);overflow-wrap:anywhere;">' + escapeHtml(String(r.localValue === null || r.localValue === undefined || r.localValue === '' ? '-' : r.localValue)) + '</td>' +
            '<td style="color:var(--text-secondary);overflow-wrap:anywhere;">' + escapeHtml(String(r.serverValue === null || r.serverValue === undefined || r.serverValue === '' ? '-' : r.serverValue)) + '</td>' +
          '</tr>';
        }).join('') +
        '</tbody></table></div>'
      : '<p style="font-size:12.5px;color:var(--text-secondary);margin:8px 0 0;">' +
          escapeHtml(model.message || (isEn ? 'Another user modified this record concurrently (row version mismatch).' : 'قام مستخدم آخر بتحديث هذا السجل للتو (تعارض رقم الإصدار Row Version).')) +
        '</p>';

    cRoot.innerHTML =
      '<div class="modal-backdrop rg-confirm-backdrop" id="rg-conflict-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="rg-conflict-modal-title">' +
        '<div class="modal-panel rg-confirm-panel" style="max-width:620px;">' +
          '<div class="modal-header">' +
            '<div>' +
              '<h3 class="modal-title" id="rg-conflict-modal-title">' + (isEn ? 'Concurrent Edit Conflict Detected' : 'تعارض تعديل متزامن — حماية بياناتك') + '</h3>' +
              '<p class="section-subtitle">' +
                escapeHtml(String(model.entityType || 'Record')) +
                (model.entityId ? (' · #' + escapeHtml(String(model.entityId))) : '') +
                (model.serverRowVersion ? (' · Server v' + escapeHtml(String(model.serverRowVersion))) : '') +
              '</p>' +
            '</div>' +
            '<button type="button" class="btn btn-sm" id="rg-conflict-close-x" data-conflict-choice="close" aria-label="' + (isEn ? 'Close' : 'إغلاق') + '">✕</button>' +
          '</div>' +
          '<div class="rg-confirm-body">' +
            '<div>' +
              (isEn
                ? 'Your changes are still preserved in memory. Choose whether to merge and re-save over the latest version, adopt the server version, or keep your draft open to edit.'
                : 'لم يتم مسح تعديلاتك. يمكنك اختيار دمج وإعادة حفظ تعديلاتك فوق النسخة الأحدث، أو اعتماد نسخة الخادم، أو إبقاء المسودة مفتوحة للمراجعة.') +
            '</div>' +
            tableHtml +
          '</div>' +
          '<div class="modal-footer rg-confirm-actions">' +
            '<button type="button" class="btn" id="rg-conflict-keep-draft-btn" data-conflict-choice="keep_draft">' + (isEn ? 'Keep Draft Open' : 'إبقاء المسودة للمراجعة') + '</button>' +
            '<button type="button" class="btn" id="rg-conflict-accept-server-btn" data-conflict-choice="accept_server">' + (isEn ? 'Accept Server Version' : 'اعتماد نسخة الخادم') + '</button>' +
            (canMergeRetry
              ? '<button type="button" class="btn btn-primary" id="rg-conflict-merge-retry-btn" data-conflict-choice="merge_retry">' + (isEn ? 'Merge & Re-Save My Edits' : 'دمج وإعادة حفظ تعديلاتي') + '</button>'
              : '') +
          '</div>' +
        '</div>' +
      '</div>';

    var closeBtn = document.getElementById('rg-conflict-close-x');
    var keepBtn = document.getElementById('rg-conflict-keep-draft-btn');
    var acceptBtn = document.getElementById('rg-conflict-accept-server-btn');
    var mergeBtn = document.getElementById('rg-conflict-merge-retry-btn');

    if (closeBtn) closeBtn.addEventListener('click', closeConfirmModal);
    if (keepBtn) keepBtn.addEventListener('click', closeConfirmModal);
    if (acceptBtn) {
      acceptBtn.addEventListener('click', function () {
        closeConfirmModal();
        runDeltaSync().catch(function () {});
        refreshCurrentRouteAndNotifications({ manual: true }).catch(function () {});
        toast(isEn ? 'Synchronized latest server version.' : 'تم اعتماد أحدث نسخة من الخادم ومزامنتها.');
      });
    }
    if (mergeBtn && canMergeRetry) {
      mergeBtn.addEventListener('click', async function () {
        mergeBtn.disabled = true;
        try {
          var retryPayload = Object.assign({}, model.localDraft || {}, {
            expectedRowVersion: model.serverRowVersion !== null ? model.serverRowVersion : undefined,
            expectedUpdatedAt: model.serverUpdatedAt || undefined,
            clientRequestId: undefined,
            _spamChecked: true
          });
          var retryRes = await root.RGApi.callApi(model.action, retryPayload);
          if (retryRes && retryRes.success) {
            closeConfirmModal();
            toast(isEn ? 'Merged edits saved successfully.' : 'تم دمج وحفظ تعديلاتك على أحدث إصدار بنجاح.');
            runDeltaSync().catch(function () {});
            refreshCurrentRouteAndNotifications({ manual: true }).catch(function () {});
          } else {
            mergeBtn.disabled = false;
            toast((retryRes && retryRes.message) || (isEn ? 'Re-save failed.' : 'تعذر إعادة الحفظ — يرجى مراجعة الحقول.'), true);
          }
        } catch (errMerge) {
          mergeBtn.disabled = false;
          toast((errMerge && errMerge.message) || 'تعذر إعادة الحفظ.', true);
        }
      });
    }
    return true;
  }

  function stopAutoRefreshLoop() {
    if (autoRefreshTimer) {
      clearInterval(autoRefreshTimer);
      autoRefreshTimer = null;
    }
    if (deltaSyncTimer) {
      clearTimeout(deltaSyncTimer);
      deltaSyncTimer = null;
    }
    if (versionCheckTimer) {
      clearInterval(versionCheckTimer);
      versionCheckTimer = null;
    }
    stopSseConnection();
  }

  function scheduleRefreshInterval() {
    stopAutoRefreshLoop();
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    autoRefreshTimer = setInterval(function () {
      refreshCurrentRouteAndNotifications({ manual: false }).catch(function () {});
    }, 60000);
    versionCheckTimer = setInterval(function () {
      checkForUpdates({ trigger: 'periodic' }).catch(function () {});
    }, 45000);
    startSseConnection();
    scheduleNextDeltaPoll();
  }

  function startAutoRefreshLoop() {
    scheduleRefreshInterval();
    checkForUpdates({ trigger: 'boot' }).catch(function () {});

    if (!autoRefreshListenersBound) {
      autoRefreshListenersBound = true;
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') {
          lastHiddenAt = Date.now();
          stopAutoRefreshLoop();
          return;
        }
        if (document.visibilityState === 'visible') {
          scheduleRefreshInterval();
          checkForUpdates({ trigger: 'visibility' }).catch(function () {});
          runDeltaSync().catch(function () {});
          if (lastHiddenAt && (Date.now() - lastHiddenAt >= 5000)) {
            lastHiddenAt = 0;
            refreshCurrentRouteAndNotifications({ manual: false }).catch(function () {});
          }
        }
      });
      window.addEventListener('focus', function () {
        if (document && document.visibilityState === 'hidden') return;
        checkForUpdates({ trigger: 'focus' }).catch(function () {});
      });
      document.addEventListener('rg:versionmismatch', function (ev) {
        var det = (ev && ev.detail) || {};
        checkForUpdates({ trigger: 'header_mismatch', remoteVersionHint: det.remoteVersion || '' }).catch(function () {});
      });
      document.addEventListener('rg:swupdatefound', function () {
        checkForUpdates({ trigger: 'sw_updatefound' }).catch(function () {});
      });
      document.addEventListener('rg:swcontrollerchange', function () {
        handleSwControllerChange();
      });
      document.addEventListener('rg:optimisticrollback', function (ev) {
        var det = (ev && ev.detail) || {};
        var cleanConflictMsg = String(det.message || '').replace(/^CONFLICT_STALE_DATA:\s*/i, '').trim();
        var fallbackRollbackMsg = (state.prefs.lang === 'en')
          ? 'Change was not confirmed on server — synchronized latest database state.'
          : 'تعذر اعتماد التعديل أو تم تغييره من مستخدم آخر — تمت مزامنة أحدث بيانات من الخادم.';
        pushSyncDiagnostic('conflict', 'warn', cleanConflictMsg || 'تم التراجع عن تعديل محلي لعدم حفظه على الخادم ومزامنة الحالة الصحيحة', String(det.action || ''));
        if (det.error === 'CONFLICT_STALE_DATA' && (det.serverRecord || (Array.isArray(det.conflictingFields) && det.conflictingFields.length > 0))) {
          openConflictResolutionModal(det);
        } else {
          toast((det.error === 'CONFLICT_STALE_DATA' && cleanConflictMsg) ? cleanConflictMsg : fallbackRollbackMsg, true);
          runDeltaSync().catch(function () {});
          refreshCurrentRouteAndNotifications({ manual: true }).catch(function () {});
        }
      });
      document.addEventListener('rg:networkstate', function (ev) {
        var det = (ev && ev.detail) || {};
        updateOfflineBanner().catch(function () {});
        if (det.online === false) {
          setRealtimeFsmState('DISCONNECTED', { sseConnected: false, transport: 'offline', lastError: String(det.reason || 'offline') });
          pushSyncDiagnostic('network', 'warn', 'انقطاع الاتصال بالخادم — تفعيل الوضع المؤقت وإعادة المحاولة التلقائية', String(det.reason || ''));
        } else if (det.online === true) {
          setRealtimeFsmState('RECONNECTING', { transport: sseConnected ? 'sse' : 'polling', lastError: '' });
          pushSyncDiagnostic('network', 'info', 'استعادة الاتصال بالخادم — جاري مزامنة التغييرات وفحص التحديثات', String(det.reason || ''));
          if (root.RGApi && typeof root.RGApi.syncOfflineQueue === 'function') {
            root.RGApi.syncOfflineQueue().then(function () { updateOfflineBanner().catch(function () {}); }).catch(function () {});
          }
          runDeltaSync().catch(function () {});
          checkForUpdates({ trigger: 'network_recovered' }).catch(function () {});
        }
      });
      window.addEventListener('online', function () {
        updateOfflineBanner().catch(function () {});
        setRealtimeFsmState('RECONNECTING', { transport: 'polling', lastError: '' });
        pushSyncDiagnostic('network', 'info', 'عودة اتصال الإنترنت — مزامنة الطابور المحلي وفحص الإصدار', '');
        if (root.RGApi && typeof root.RGApi.syncOfflineQueue === 'function') {
          root.RGApi.syncOfflineQueue().then(function (sRes) {
            updateOfflineBanner().catch(function () {});
            if (sRes && sRes.synced > 0) {
              toast('تمت استعادة الاتصال ومزامنة ' + sRes.synced + ' عملية مؤجلة.');
            }
          }).catch(function () {});
        }
        scheduleRefreshInterval();
        checkForUpdates({ trigger: 'online' }).catch(function () {});
        runDeltaSync().catch(function () {});
        refreshCurrentRouteAndNotifications({ manual: false }).catch(function () {});
      });
      window.addEventListener('offline', function () {
        updateOfflineBanner().catch(function () {});
        setRealtimeFsmState('DISCONNECTED', { sseConnected: false, transport: 'offline', lastError: 'offline' });
        pushSyncDiagnostic('network', 'warn', 'تم فقدان الاتصال بالإنترنت (Offline Mode)', '');
        stopSseConnection();
      });
      window.addEventListener('rg:offlinequeuechange', function () {
        updateOfflineBanner().catch(function () {});
      });
      if (syncBroadcastChannel) {
        syncBroadcastChannel.onmessage = function (ev) {
          handleSiblingTabMessage(ev && ev.data);
        };
      }
      document.addEventListener('rg:mutationcomplete', function (ev) {
        broadcastTabSync((ev && ev.detail) || {});
      });
      window.addEventListener('storage', function (ev) {
        if (!ev || !ev.key) return;
        if (ev.key === BC_PING_KEY && ev.newValue) {
          try { handleSiblingTabMessage(JSON.parse(ev.newValue)); } catch (_eBc) {}
          return;
        }
        if (String(ev.key).indexOf('rg_crm_sandbox') !== -1) {
          scheduleDebouncedDeltaSync();
        }
      });
    }
  }

  function prefetchRouteData(routeId) {
    if (!root.RGApi || !root.RGApi.hasCached || !root.RGAuth) return;
    var u = root.RGAuth.getUser();
    if (!u) return;

    var action = '';
    var payload = {};
    switch (routeId) {
      case 'reservations':
        action = 'getReservations';
        payload = { page: 1, pageSize: 20, lifecycle: 'active' };
        break;
      case 'my-followups':
        action = 'getMyFollowUps';
        break;
      case 'team-followups':
        action = 'getTeamFollowUps';
        break;
      case 'problems':
        action = 'getProblems';
        break;
      case 'reports':
        action = 'getReports';
        payload = {
          reportType: 'all_reservations',
          dateFrom: '',
          dateTo: '',
          employeeId: '',
          company: '',
          branch: '',
          logExport: false
        };
        break;
      case 'employees':
        if (root.RGCrmCore && root.RGCrmCore.canUserPerform(u, 'view_employees')) {
          action = 'getEmployees';
        }
        break;
      case 'activity':
        action = 'getActivityLogs';
        payload = {};
        break;
      case 'settings':
        if (root.RGCrmCore && (root.RGCrmCore.canAccessApi(u) || root.RGCrmCore.canUserPerform(u, 'manage_settings'))) {
          action = 'getSettings';
        }
        break;
    }
    if (!action || root.RGApi.hasCached(action, payload)) return;
    root.RGApi.callApi(action, payload).catch(function () {});
  }

  function scheduleBackgroundPrefetch() {
    // Disabled eager 2,500-row warmLocalReservationsCache on boot to reduce bandwidth & DB load.
  }

  function hydrateRealtimeBootstrapState(bData) {
    if (!bData || typeof bData !== 'object') return;
    if (bData.roleUiDefaults || (bData.settings && bData.settings.role_ui_defaults)) {
      state.roleUiDefaults = (root.RGCrmCore && root.RGCrmCore.normalizeRoleUiDefaults)
        ? root.RGCrmCore.normalizeRoleUiDefaults(bData.roleUiDefaults || (bData.settings && bData.settings.role_ui_defaults))
        : (bData.roleUiDefaults || (bData.settings && bData.settings.role_ui_defaults) || {});
    }
    if (bData.statsControlConfig || (bData.settings && bData.settings.stats_control_config)) {
      setStatsControlConfig(bData.statsControlConfig || (bData.settings && bData.settings.stats_control_config));
    }
    if (bData.callWrapupShortcuts || (bData.settings && bData.settings.call_wrapup_shortcuts)) {
      setCallWrapupShortcutsConfig(bData.callWrapupShortcuts || (bData.settings && bData.settings.call_wrapup_shortcuts));
    }
    if (bData.uiSimplification) {
      applyUiSimplification(bData.uiSimplification);
    } else {
      applyUiSimplification(state.uiSimplification, true);
    }
    if (bData.handoverSettings) {
      setHandoverSettings(bData.handoverSettings);
    } else if (bData.settings && bData.settings.handover_settings) {
      setHandoverSettings(bData.settings.handover_settings);
    }
    if (bData.customerNotesConfig) {
      setCustomerNotesConfig(bData.customerNotesConfig);
    } else if (bData.settings && bData.settings.customer_notes_config) {
      setCustomerNotesConfig(bData.settings.customer_notes_config);
    }
    if (Array.isArray(bData.customerNoteStatuses)) {
      setCustomerNoteStatuses(bData.customerNoteStatuses);
    }
    if (Array.isArray(bData.announcements)) {
      setAnnouncements(bData.announcements);
    }
    if (Array.isArray(bData.activeLocks)) {
      setActiveLocks(bData.activeLocks);
    }
    state.lastDeltaSyncAt = bData.serverTime || new Date().toISOString();
  }

  function restorePersistedPreviewIfAllowed(realUser) {
    if (!realUser || !root.RGCrmCore || !root.RGCrmCore.canUserImpersonate || !root.RGCrmCore.canUserImpersonate(realUser)) {
      state.previewSession = null;
      return realUser;
    }
    try {
      var rawSpec = sessionStorage.getItem(PREVIEW_SESSION_STORAGE_KEY);
      if (rawSpec) {
        var parsedSpec = JSON.parse(rawSpec);
        if (parsedSpec && root.RGCrmCore.resolvePreviewUserSession) {
          var pu = root.RGCrmCore.resolvePreviewUserSession(
            realUser,
            parsedSpec,
            (state.employees && state.employees.items) || [],
            (state.employees && state.employees.rolePresets) || []
          );
          if (pu) {
            state.previewSession = { spec: parsedSpec, realUser: realUser, previewUser: pu };
            applyUiSimplification(state.uiSimplification, true);
            return pu;
          }
        }
      }
    } catch (_e) {}
    return realUser;
  }

  var bootInFlightPromise = null;

  function renderSessionTransientErrorScreen(errMsg) {
    var appRoot = document.getElementById('app-root');
    if (!appRoot) return;
    var isEn = state.prefs.lang === 'en';
    appRoot.innerHTML =
      '<main class="auth-screen" style="display:flex;align-items:center;justify-content:center;padding:24px;">' +
        '<div class="surface-card" style="max-width:440px;width:100%;text-align:center;padding:28px;">' +
          '<h2 style="margin:0 0 8px;">' + (isEn ? 'Connection Interrupted' : 'تعذر الاتصال بالخادم مؤقتاً') + '</h2>' +
          '<p style="color:var(--text-secondary);font-size:13.5px;line-height:1.6;margin:0 0 18px;">' + escapeHtml(errMsg || (isEn ? 'Unable to verify your active session right now. Your login session is still preserved.' : 'تعذر التحقق من الجلسة الحالية بسبب انقطاع مؤقت، وتم الاحتفاظ بجلسة دخولك دون حذفها.')) + '</p>' +
          '<div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">' +
            '<button type="button" class="btn btn-primary" id="btn-retry-session-boot" data-single-spinner="true">' + (isEn ? 'Retry' : 'إعادة المحاولة') + '</button>' +
            '<button type="button" class="btn" id="btn-force-login-screen">' + (isEn ? 'Sign In Again' : 'صفحة تسجيل الدخول') + '</button>' +
          '</div>' +
        '</div>' +
      '</main>';
    var retryBtn = document.getElementById('btn-retry-session-boot');
    if (retryBtn) {
      retryBtn.addEventListener('click', function () {
        bootAuthenticatedApp();
      });
    }
    var backLoginBtn = document.getElementById('btn-force-login-screen');
    if (backLoginBtn) {
      backLoginBtn.addEventListener('click', function () {
        renderLoginScreen();
      });
    }
  }

  async function bootAuthenticatedApp() {
    if (bootInFlightPromise) {
      return bootInFlightPromise;
    }
    bootInFlightPromise = (async function () {
      try {
        installAuthPreviewBridge();
        if (root.RGApi && root.RGApi.ready) {
          await root.RGApi.ready();
        }
        var dashRange = (state.dashboard && state.dashboard.range) || '30d';
        var consumed = root.RGAuth.consumeBootstrap ? root.RGAuth.consumeBootstrap() : null;
        var user = getRealUser();

        if (user && consumed && consumed.data) {
          if (root.RGAuth.primeBootstrapCaches) {
            root.RGAuth.primeBootstrapCaches(consumed.data, consumed.range || dashRange);
          }
          if (consumed.data.employees) syncEmployeesStateFromPayload(consumed.data.employees);
          hydrateRealtimeBootstrapState(consumed.data);
          user = restorePersistedPreviewIfAllowed(user);
          restoreRouteFilters(user);
          hydrateLayoutPrefsFromServer(consumed.data.layoutPrefs, user);
          renderAppShell(user);
          if (root.RGAiAssistant && typeof root.RGAiAssistant.mountFloatingWidget === 'function') {
            root.RGAiAssistant.mountFloatingWidget({ state: state, api: root.RGApi });
          }
          if (root.RGMonitoring && typeof root.RGMonitoring.mountMiniLauncher === 'function') {
            root.RGMonitoring.mountMiniLauncher({
              state: state,
              api: root.RGApi,
              openReservationDetails: function (id) {
                if (root.RGReservations && typeof root.RGReservations.openDetailsModal === 'function') {
                  root.RGReservations.openDetailsModal(id, {});
                } else {
                  state.route = 'reservations';
                  renderRoute();
                }
              },
              navigate: function (routeId, opts) {
                if (routeId === 'reservations' && opts && opts.search) {
                  state.reservations = Object.assign({}, state.reservations || {}, { search: opts.search, page: 1 });
                }
                state.route = routeId;
                renderRoute();
              }
            });
          }
          if (consumed.data.notifications) applyNotificationsState(consumed.data.notifications);
          await renderRoute();
          restoreZeroWorkLossRecovery(user);
          startAutoRefreshLoop();
          if (root.RGApi && root.RGApi.hasCached && !root.RGApi.hasCached('getTodayAndRadar', {})) {
            root.RGApi.callApi('getTodayAndRadar', {
              todayDate: (root.RGCrmCore && root.RGCrmCore.getRiyadhDateString) ? root.RGCrmCore.getRiyadhDateString() : '',
              nowMs: Date.now(),
              silentRefresh: true
            }).catch(function () {});
          }
          return;
        }

        if (!user && root.RGApi.getToken && root.RGApi.getToken()) {
          var bootRes = null;
          try {
            bootRes = await root.RGApi.callApi('getAppBootstrap', { range: dashRange });
          } catch (bootErr) {
            bootRes = {
              success: false,
              error: bootErr && (bootErr.error || bootErr.code) ? String(bootErr.error || bootErr.code) : 'NETWORK_ERROR',
              message: bootErr && bootErr.message ? bootErr.message : ''
            };
          }
          var bootUser = (bootRes && bootRes.success && bootRes.data)
            ? (bootRes.data.user || (bootRes.data.me && bootRes.data.me.user) || null)
            : null;
          if (bootUser) {
            user = bootUser;
            if (root.RGAuth.setUser) root.RGAuth.setUser(user);
            if (root.RGAuth.primeBootstrapCaches) {
              root.RGAuth.primeBootstrapCaches(Object.assign({ user: bootUser }, bootRes.data), dashRange);
            }
            if (bootRes.data.employees) syncEmployeesStateFromPayload(bootRes.data.employees);
            hydrateRealtimeBootstrapState(bootRes.data);
            user = restorePersistedPreviewIfAllowed(user);
            restoreRouteFilters(user);
            hydrateLayoutPrefsFromServer(bootRes.data.layoutPrefs, user);
            renderAppShell(user);
            if (root.RGAiAssistant && typeof root.RGAiAssistant.mountFloatingWidget === 'function') {
              root.RGAiAssistant.mountFloatingWidget({ state: state, api: root.RGApi });
            }
            if (root.RGMonitoring && typeof root.RGMonitoring.mountMiniLauncher === 'function') {
              root.RGMonitoring.mountMiniLauncher({
                state: state,
                api: root.RGApi,
                openReservationDetails: function (id) {
                  if (root.RGReservations && typeof root.RGReservations.openDetailsModal === 'function') {
                    root.RGReservations.openDetailsModal(id, {});
                  } else {
                    state.route = 'reservations';
                    renderRoute();
                  }
                },
                navigate: function (routeId, opts) {
                  if (routeId === 'reservations' && opts && opts.search) {
                    state.reservations = Object.assign({}, state.reservations || {}, { search: opts.search, page: 1 });
                  }
                  state.route = routeId;
                  renderRoute();
                }
              });
            }
            if (bootRes.data.notifications) applyNotificationsState(bootRes.data.notifications);
            await renderRoute();
            restoreZeroWorkLossRecovery(user);
            startAutoRefreshLoop();
            if (root.RGApi && root.RGApi.hasCached && !root.RGApi.hasCached('getTodayAndRadar', {})) {
              root.RGApi.callApi('getTodayAndRadar', {
                todayDate: (root.RGCrmCore && root.RGCrmCore.getRiyadhDateString) ? root.RGCrmCore.getRiyadhDateString() : '',
                nowMs: Date.now(),
                silentRefresh: true
              }).catch(function () {});
            }
            return;
          }
          if (root.RGAuth.isExplicitUnauthorizedResult && root.RGAuth.isExplicitUnauthorizedResult(bootRes)) {
            root.RGApi.setToken('');
            if (root.RGAuth.setUser) root.RGAuth.setUser(null);
            stopAutoRefreshLoop();
            renderLoginScreen();
            return;
          }
        }

        if (!user) {
          user = await root.RGAuth.restoreSession();
        }
        if (!user) {
          stopAutoRefreshLoop();
          var transientErr = root.RGAuth.getLastRestoreError ? root.RGAuth.getLastRestoreError() : '';
          var stillHasToken = Boolean(root.RGApi && root.RGApi.getToken && root.RGApi.getToken());
          if (transientErr && stillHasToken) {
            renderSessionTransientErrorScreen(transientErr);
            return;
          }
          renderLoginScreen();
          return;
        }

        var restoredUiCfg = (root.RGAuth && root.RGAuth.consumeRestoredUiConfig)
          ? root.RGAuth.consumeRestoredUiConfig()
          : null;
        if (restoredUiCfg && restoredUiCfg.roleUiDefaults) {
          setRoleUiDefaults(restoredUiCfg.roleUiDefaults);
        }
        if (restoredUiCfg && restoredUiCfg.uiSimplification) {
          applyUiSimplification(restoredUiCfg.uiSimplification, true);
        } else {
          applyUiSimplification(state.uiSimplification, true);
        }
        restoreRouteFilters(user);
        hydrateLayoutPrefsFromServer(
          (root.RGAuth && root.RGAuth.consumeRestoredLayoutPrefs) ? root.RGAuth.consumeRestoredLayoutPrefs() : null,
          user
        );
        renderAppShell(user);
        if (root.RGAiAssistant && typeof root.RGAiAssistant.mountFloatingWidget === 'function') {
          root.RGAiAssistant.mountFloatingWidget({ state: state, api: root.RGApi });
        }
        if (root.RGMonitoring && typeof root.RGMonitoring.mountMiniLauncher === 'function') {
          root.RGMonitoring.mountMiniLauncher({
            state: state,
            api: root.RGApi,
            openReservationDetails: function (id) {
              if (root.RGReservations && typeof root.RGReservations.openDetailsModal === 'function') {
                root.RGReservations.openDetailsModal(id, {});
              } else {
                state.route = 'reservations';
                renderRoute();
              }
            },
            navigate: function (routeId, opts) {
              if (routeId === 'reservations' && opts && opts.search) {
                state.reservations = Object.assign({}, state.reservations || {}, { search: opts.search, page: 1 });
              }
              state.route = routeId;
              renderRoute();
            }
          });
        }
        await Promise.all([
          renderRoute(),
          refreshNotifications(),
          root.RGApi.callApi('getAnnouncements', { silentRefresh: true }).then(function (r) {
            if (r && r.success && r.data && Array.isArray(r.data.activeItems)) setAnnouncements(r.data.activeItems);
          }).catch(function () {}),
          root.RGApi.callApi('getReservationLocks', { silentRefresh: true }).then(function (r) {
            if (r && r.success && r.data && Array.isArray(r.data.items)) setActiveLocks(r.data.items);
          }).catch(function () {})
        ]);
        state.lastDeltaSyncAt = new Date().toISOString();
        restoreZeroWorkLossRecovery(user);
        startAutoRefreshLoop();
        if (root.RGApi && root.RGApi.hasCached && !root.RGApi.hasCached('getTodayAndRadar', {})) {
          root.RGApi.callApi('getTodayAndRadar', {
            todayDate: (root.RGCrmCore && root.RGCrmCore.getRiyadhDateString) ? root.RGCrmCore.getRiyadhDateString() : '',
            nowMs: Date.now(),
            silentRefresh: true
          }).catch(function () {});
        }
      } finally {
        bootInFlightPromise = null;
      }
    })();
    return bootInFlightPromise;
  }

  root.RGApp = {
    withActionLock: withActionLock,
    isActionLocked: isActionLocked,
    checkActionSpam: checkActionSpam,
    applyNotificationsState: applyNotificationsState,
    refreshNotifications: refreshNotifications,
    refreshSidebarNavDom: refreshSidebarNavDom,
    renderAppShell: renderAppShell,
    syncCurrentUserShell: function (updatedUser) {
      if (!updatedUser) return;
      var activeUser = (root.RGAuth && root.RGAuth.getUser) ? root.RGAuth.getUser() : updatedUser;
      var isSelfUpdate = Boolean(activeUser && activeUser.id === updatedUser.id && !activeUser.isPreviewSession);
      var resolvedActive = isSelfUpdate ? updatedUser : activeUser;
      if (isSelfUpdate && root.RGAuth && typeof root.RGAuth.setUser === 'function') {
        root.RGAuth.setUser(updatedUser);
      }
      var nameEls = document.querySelectorAll('#user-profile-menu-btn .sidebar-user-name');
      nameEls.forEach(function (el) { el.textContent = resolvedActive.name || ''; });
      var avatarEls = document.querySelectorAll('#user-profile-menu-btn .sidebar-user-avatar');
      avatarEls.forEach(function (el) { el.textContent = String(resolvedActive.name || 'U').charAt(0); });
      refreshSidebarNavDom(resolvedActive);
      var nextSafeRoute = resolveSafeRouteForUser(state.route, resolvedActive, getLayoutPrefs(resolvedActive));
      if (nextSafeRoute !== state.route) {
        state.route = nextSafeRoute;
        renderRoute().catch(function () {});
      }
    },
    getUiSimplification: getUiSimplification,
    applyUiSimplification: applyUiSimplification,
    getRoleUiDefaults: getRoleUiDefaults,
    setRoleUiDefaults: setRoleUiDefaults,
    getStatsControlConfig: getStatsControlConfig,
    setStatsControlConfig: setStatsControlConfig,
    animateProgressiveReveal: animateProgressiveReveal,
    getActiveUiContext: getActiveUiContext,
    getEffectiveRoleUiResolution: getEffectiveRoleUiResolution,
    getRealUser: getRealUser,
    getPreviewState: getPreviewState,
    startPreviewSession: startPreviewSession,
    stopPreviewSession: stopPreviewSession,
    openPreviewRoleModal: openPreviewRoleModal,
    setUnsavedGuard: setUnsavedGuard,
    clearUnsavedGuard: clearUnsavedGuard,
    requestCloseWithGuard: requestCloseWithGuard,
    getLayoutPrefs: getLayoutPrefs,
    saveLayoutPrefs: saveLayoutPrefs,
    getTimeFormat: getTimeFormat,
    getSidebarPosition: getSidebarPosition,
    getTimezoneMode: getTimezoneMode,
    getReservationsDisplayMode: getReservationsDisplayMode,
    getCalendarGranularity: getCalendarGranularity,
    getReduceAnimations: function () { return Boolean(state.prefs.reduceAnimations); },
    setPersonalPreferences: setPersonalPreferences,
    formatTime: formatTimePref,
    formatDateTime: formatDateTimePref,
    getAnnouncements: getAnnouncements,
    setAnnouncements: setAnnouncements,
    openAnnouncementsManager: openAnnouncementsManager,
    canManageAnnouncements: canManageAnnouncements,
    getActiveLocks: getActiveLocks,
    setActiveLocks: setActiveLocks,
    getHandoverSettings: getHandoverSettings,
    setHandoverSettings: setHandoverSettings,
    downloadIcsFile: downloadIcsFile,
    openCallWrapUpBar: openCallWrapUpBar,
    updateOfflineBanner: updateOfflineBanner,
    openPwaInstallFlow: openPwaInstallFlow,
    runDeltaSync: runDeltaSync,
    checkForUpdates: checkForUpdates,
    getSyncDiagnostics: getSyncDiagnostics,
    getSyncStatusSummary: getSyncStatusSummary,
    getRealtimeFsmState: getRealtimeFsmState,
    openConflictResolutionModal: openConflictResolutionModal,
    pushSyncDiagnostic: pushSyncDiagnostic,
    openPersonalAccountSettingsModal: openPersonalAccountSettingsModal,
    openScreenOrganizerModal: openScreenOrganizerModal,
    getEmployeesState: getEmployeesState,
    setEmployeesState: setEmployeesState,
    subscribeEmployees: subscribeEmployees,
    syncEmployeesStateFromPayload: syncEmployeesStateFromPayload,
    loadEmployeesState: loadEmployeesState,
    deleteEmployeeFromState: deleteEmployeeFromState,
    toggleEmployeeStatusInState: toggleEmployeeStatusInState,
    upsertEmployeeInState: upsertEmployeeInState,
    getCallWrapupShortcutsConfig: getCallWrapupShortcutsConfig,
    setCallWrapupShortcutsConfig: setCallWrapupShortcutsConfig,
    getActiveCallWrapupShortcuts: getActiveCallWrapupShortcuts,
    getCustomerNotesConfig: getCustomerNotesConfig,
    setCustomerNotesConfig: setCustomerNotesConfig,
    getCustomerNoteStatuses: getCustomerNoteStatuses,
    setCustomerNoteStatuses: setCustomerNoteStatuses,
    mountCallShortcutsControlPanel: mountCallShortcutsControlPanel,
    openDeveloperCallShortcutsModal: openDeveloperCallShortcutsModal,
    getState: function () { return state; },
    buildAppCtx: buildAppCtx,
    navigateTo: navigateToRoute,
    openCustomerProfile: function (target) {
      if (root.RGCustomers && typeof root.RGCustomers.openCustomerProfile === 'function') {
        return root.RGCustomers.openCustomerProfile(target, buildAppCtx());
      }
    }
  };

  async function navigateToRoute(routeId, subOpts) {
    var curU = root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null;
    var safeRoute = resolveSafeRouteForUser(routeId || 'dashboard', curU, getLayoutPrefs(curU));
    if (safeRoute === 'customers' && subOpts && subOpts.customerId) {
      if (!state.customers || typeof state.customers !== 'object') state.customers = {};
      state.customers.selectedCustomerId = String(subOpts.customerId);
    }
    state.route = safeRoute;
    try {
      var targetHash = '#' + safeRoute;
      if (window.location.hash !== targetHash) {
        window.history.replaceState(null, '', targetHash);
      }
    } catch (_eNav) {}
    return renderRoute();
  }

  document.addEventListener('rg:unauthorized', function () {
    stopAutoRefreshLoop();
    clearRouteFiltersStorage();
    resetEmployeesState();
    renderLoginScreen();
  });

  window.addEventListener('hashchange', function () {
    var curU = root.RGAuth.getUser();
    if (!curU) return;
    var hashRaw = String(window.location.hash || '');
    if (hashRaw.toLowerCase().indexOf('inactive-reservations') !== -1) hashRaw = '#reservations';
    var nextRoute = root.RGCrmCore && root.RGCrmCore.resolveRouteFromLocation
      ? root.RGCrmCore.resolveRouteFromLocation(window.location.pathname, hashRaw, window.location.search, root.__RG_BASE_URL__ || '/', VALID_ROUTES, 'dashboard')
      : 'dashboard';
    nextRoute = resolveSafeRouteForUser(nextRoute, curU, getLayoutPrefs(curU));
    if (nextRoute !== state.route) {
      requestCloseWithGuard(function () {
        state.route = nextRoute;
        renderRoute();
      });
    }
  });

  window.addEventListener('beforeunload', function (ev) {
    if (activeUnsavedGuard && typeof activeUnsavedGuard.isDirty === 'function') {
      try {
        if (activeUnsavedGuard.isDirty()) {
          ev.preventDefault();
          ev.returnValue = '';
        }
      } catch (_e) {}
    }
  });

  var rgCmdPaletteRestoreEl = null;

  function closeCommandPalette() {
    var existing = document.getElementById('rg-cmd-palette-backdrop');
    if (!existing) return false;
    if (existing.parentNode) existing.parentNode.removeChild(existing);
    if (rgCmdPaletteRestoreEl && rgCmdPaletteRestoreEl.isConnected && typeof rgCmdPaletteRestoreEl.focus === 'function') {
      try { rgCmdPaletteRestoreEl.focus({ preventScroll: true }); } catch (_eCmdF) {}
    }
    rgCmdPaletteRestoreEl = null;
    return true;
  }

  function buildCommandPaletteCatalog() {
    var user = root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null;
    if (!user) return [];
    var isEn = state.prefs.lang === 'en';
    var items = [];
    var routesGroup = isEn ? 'Navigation' : 'التنقل السريع';
    var actionsGroup = isEn ? 'Quick Actions' : 'إجراءات سريعة';

    getOrderedNavItemsForUser(user, true).forEach(function (nav) {
      items.push({
        id: 'route_' + nav.id,
        group: routesGroup,
        title: t(nav.key),
        subtitle: isEn ? ('Open ' + nav.id + ' workspace') : ('الانتقال إلى شاشة ' + t(nav.key)),
        keywords: nav.id + ' ' + t(nav.key),
        shortcut: nav.id === state.route ? (isEn ? 'Active' : 'الحالي') : '',
        actionType: 'route',
        payload: nav.id,
        iconPath: nav.icon
      });
    });

    items.push({
      id: 'act_hub_myday',
      group: actionsGroup,
      title: isEn ? 'My Day — Today Plan' : 'يومي — خطة عمل اليوم',
      subtitle: isEn ? 'Open personal tasks, urgent bookings and follow-ups' : 'فتح مهام اليوم والحجوزات والمتابعات العاجلة',
      keywords: 'my day today tasks يومي مهام اليوم خطة',
      shortcut: 'Hub',
      actionType: 'hub-tab',
      payload: 'my-day',
      iconPath: 'M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11'
    });

    items.push({
      id: 'act_hub_action_center',
      group: actionsGroup,
      title: isEn ? 'Action Center' : 'مركز الإجراءات العاجلة',
      subtitle: isEn ? 'Overdue returns, open problems and due follow-ups' : 'المتأخرات والمشكلات المفتوحة والمتابعات المستحقة',
      keywords: 'action center urgent overdue اجراءات عاجل متأخر',
      shortcut: 'Urgent',
      actionType: 'hub-tab',
      payload: 'action-center',
      iconPath: 'M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z'
    });

    items.push({
      id: 'act_hub_analytics',
      group: actionsGroup,
      title: isEn ? 'Personal Analytics' : 'التحليلات الشخصية',
      subtitle: isEn ? 'Compare performance periods and completion rates' : 'مقارنة الفترات ونسب إنجاز المتابعات والمشكلات',
      keywords: 'analytics stats تحليلات احصائيات اداء',
      shortcut: 'Stats',
      actionType: 'hub-tab',
      payload: 'analytics',
      iconPath: 'M18 20V10M12 20V4M6 20v-6'
    });

    items.push({
      id: 'act_hub_health',
      group: actionsGroup,
      title: isEn ? 'System Health Summary' : 'صحة النظام والمزامنة',
      subtitle: isEn ? 'Check database, sync lag, outbox and AI status' : 'فحص حالة القاعدة والمزامنة وصندوق الإرسال والذكاء',
      keywords: 'health system sync صحة النظام مزامنة',
      shortcut: 'Health',
      actionType: 'hub-tab',
      payload: 'health',
      iconPath: 'M22 12h-4l-3 9L9 3l-3 9H2'
    });

    items.push({
      id: 'act_new_draft',
      group: actionsGroup,
      title: isEn ? 'New Draft / Quick Note' : 'مسودة جديدة / ملاحظة سريعة',
      subtitle: isEn ? 'Create a draft ready to convert into KB, follow-up or problem' : 'إنشاء مسودة قابلة للتحويل إلى معرفة أو متابعة أو مشكلة',
      keywords: 'draft note مسودة ملاحظة جديدة',
      shortcut: 'Draft',
      actionType: 'route',
      payload: 'drafts',
      iconPath: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z'
    });

    items.push({
      id: 'act_mon_pip',
      group: actionsGroup,
      title: isEn ? 'Mini Monitoring Pop-out' : 'نافذة المراقبة المصغّرة',
      subtitle: isEn ? 'Toggle compact floating monitoring window' : 'إظهار أو إخفاء نافذة المراقبة العائمة المصغّرة',
      keywords: 'monitoring pip popout مراقبة مصغرة عائمة',
      shortcut: 'PiP',
      actionType: 'mon-pip',
      iconPath: 'M3 12h4l3-8 4 16 3-8h4'
    });

    items.push({
      id: 'act_toggle_theme',
      group: actionsGroup,
      title: state.prefs.theme === 'dark' ? t('theme_light') : t('theme_dark'),
      subtitle: isEn ? 'Switch between Light & Dark Liquid Glass theme' : 'التبديل الفوري بين الوضع الفاتح والداكن',
      keywords: 'theme dark light مظهر داكن فاتح',
      shortcut: 'Theme',
      actionType: 'toggle-theme',
      iconPath: 'M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z'
    });

    items.push({
      id: 'act_toggle_lang',
      group: actionsGroup,
      title: isEn ? 'Switch Language to Arabic (العربية)' : 'تبديل اللغة إلى الإنجليزية (English)',
      subtitle: isEn ? 'Instant RTL / LTR interface switch' : 'تبديل اتجاه ولغة الواجهة بالكامل',
      keywords: 'language arabic english لغة عربي انجليزي',
      shortcut: isEn ? 'AR' : 'EN',
      actionType: 'toggle-lang',
      iconPath: 'M5 8l6 6M4 14l6-6 2-3M2 5h12M7 2h1M22 22l-5-10-5 10M14 18h6'
    });

    items.push({
      id: 'act_refresh_view',
      group: actionsGroup,
      title: t('refresh'),
      subtitle: isEn ? 'Sync and reload active screen data' : 'تحديث ومزامنة بيانات الشاشة الحالية',
      keywords: 'refresh sync تحديث مزامنة',
      shortcut: 'Sync',
      actionType: 'refresh',
      iconPath: 'M23 4v6h-6M1 20v-6h6M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15'
    });

    if (root.RGHandover && typeof root.RGHandover.openHandoverModal === 'function') {
      items.push({
        id: 'act_shift_handover',
        group: actionsGroup,
        title: isEn ? 'Shift Handover Center' : 'تسليم الوردية والتقرير',
        subtitle: isEn ? 'Open shift movements & handover report' : 'فتح شاشة حركات وتقرير تسليم الوردية',
        keywords: 'handover shift تسليم وردية',
        shortcut: 'Shift',
        actionType: 'handover',
        iconPath: 'M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2'
      });
    }

    if (root.RGInactive && typeof root.RGInactive.openNationalIdLookupModal === 'function' && (!root.RGCrmCore || !root.RGCrmCore.canUserViewCustomerId || root.RGCrmCore.canUserViewCustomerId(user))) {
      items.push({
        id: 'act_id_lookup',
        group: actionsGroup,
        title: isEn ? 'National ID Customer Lookup' : 'استعلام عميل برقم الهوية',
        subtitle: isEn ? 'Search reservations and customer profile by ID' : 'البحث الفوري عن العميل وحجوزاته برقم الهوية',
        keywords: 'id lookup customer هوية عميل بحث',
        shortcut: 'ID',
        actionType: 'id-lookup',
        payload: '',
        iconPath: 'M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12zm11 17l-4.35-4.35'
      });
    }

    var realUser = getRealUser();
    if (realUser && root.RGCrmCore && root.RGCrmCore.canUserImpersonate && root.RGCrmCore.canUserImpersonate(realUser)) {
      items.push({
        id: 'act_preview_role',
        group: actionsGroup,
        title: isEn ? 'Preview Role / Simulate User' : 'معاينة الصلاحيات (وضع المحاكاة)',
        subtitle: isEn ? 'Test interface visibility under any CRM role' : 'تجربة النظام بصلاحيات أي دور أو موظف',
        keywords: 'preview role impersonate محاكاة صلاحيات',
        shortcut: 'Role',
        actionType: 'preview-role',
        iconPath: 'M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z'
      });
    }

    return items;
  }

  function executeCommandPaletteItem(item) {
    if (!item) return;
    closeCommandPalette();
    var act = item.actionType;
    if (act === 'route' && item.payload) {
      navigateToRoute(item.payload);
    } else if (act === 'search-res') {
      state.reservations = Object.assign({}, state.reservations || {}, {
        search: String(item.payload || ''),
        company: '',
        branch: '',
        status: '',
        employeeId: '',
        priority: '',
        dateFrom: '',
        dateTo: '',
        timeField: 'both',
        timeFrom: '',
        timeTo: '',
        unfollowedOnly: false,
        hasProblemsOnly: false,
        overdueUnpaidOnly: false,
        page: 1,
        viewMode: 'all'
      });
      saveRouteFilters();
      state.route = 'reservations';
      renderRoute();
    } else if (act === 'id-lookup') {
      if (root.RGInactive && typeof root.RGInactive.openNationalIdLookupModal === 'function') {
        root.RGInactive.openNationalIdLookupModal(buildAppCtx(), String(item.payload || ''));
      }
    } else if (act === 'toggle-theme') {
      var thBtn = document.getElementById('theme-toggle-btn');
      if (thBtn) thBtn.click();
    } else if (act === 'toggle-lang') {
      var lgBtn = document.getElementById('lang-toggle-btn');
      if (lgBtn) lgBtn.click();
    } else if (act === 'refresh') {
      var rfBtn = document.getElementById('refresh-view-btn');
      if (rfBtn) rfBtn.click();
    } else if (act === 'handover') {
      if (root.RGHandover && typeof root.RGHandover.openHandoverModal === 'function') {
        root.RGHandover.openHandoverModal(buildAppCtx());
      }
    } else if (act === 'preview-role') {
      openPreviewRoleModal();
    } else if (act === 'hub-tab' && item.payload) {
      var targetTab = String(item.payload);
      if (state.route !== 'dashboard') {
        navigateToRoute('dashboard').then(function () {
          setTimeout(function () {
            if (root.RGWorkspaceHub && typeof root.RGWorkspaceHub.switchTab === 'function') {
              root.RGWorkspaceHub.switchTab(targetTab);
            }
          }, 120);
        });
      } else if (root.RGWorkspaceHub && typeof root.RGWorkspaceHub.switchTab === 'function') {
        root.RGWorkspaceHub.switchTab(targetTab);
      }
    } else if (act === 'mon-pip') {
      if (root.RGMonitoring && typeof root.RGMonitoring.toggleMiniPip === 'function') {
        root.RGMonitoring.toggleMiniPip();
      } else {
        var fab = document.getElementById('zeyad-mon-fab');
        if (fab) fab.click();
      }
    }
  }

  function openCommandPalette() {
    var curUser = root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null;
    if (!curUser) return;
    if (document.getElementById('rg-cmd-palette-backdrop')) {
      closeCommandPalette();
      return;
    }
    rgCmdPaletteRestoreEl = document.activeElement;
    var isEn = state.prefs.lang === 'en';
    var catalog = buildCommandPaletteCatalog();
    var selectedIdx = 0;
    var filtered = catalog.slice();

    var backdrop = document.createElement('div');
    backdrop.id = 'rg-cmd-palette-backdrop';
    backdrop.className = 'rg-cmd-palette-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', isEn ? 'Command Palette' : 'لوحة الأوامر السريعة');

    backdrop.innerHTML =
      '<div class="rg-cmd-palette-panel">' +
        '<div class="rg-cmd-input-row">' +
          '<span class="rg-cmd-search-icon" aria-hidden="true">' + renderIcon('M21 21l-4.35-4.35M11 19a8 8 0 1 1 0-16 8 8 0 0 1 0 16z') + '</span>' +
          '<input type="search" class="rg-cmd-input" id="rg-cmd-input" autocomplete="off" placeholder="' + escapeHtml(isEn ? 'Jump to screen, search reservation #, or run action...' : 'ابحث عن شاشة، رقم حجز، هوية عميل، أو إجراء سريع...') + '">' +
          '<button type="button" class="btn btn-sm" id="rg-cmd-palette-close">' + (isEn ? 'Esc' : 'إغلاق') + '</button>' +
        '</div>' +
        '<div class="rg-cmd-results" id="rg-cmd-results" role="listbox"></div>' +
        '<div class="rg-cmd-footer">' +
          '<span>' + (isEn ? 'Navigate with ↑ ↓ · Run with Enter · Close with Esc' : 'تنقل بـ ↑ ↓ · تنفيذ بـ Enter · إغلاق بـ Esc') + '</span>' +
          '<span class="mono" dir="ltr">ZEYAD OPS</span>' +
        '</div>' +
      '</div>';

    document.body.appendChild(backdrop);

    var inputEl = document.getElementById('rg-cmd-input');
    var resultsEl = document.getElementById('rg-cmd-results');
    var closeBtn = document.getElementById('rg-cmd-palette-close');

    function renderResults() {
      var q = inputEl ? inputEl.value : '';
      filtered = (root.RGCrmStudioCore && root.RGCrmStudioCore.filterCommandItems)
        ? root.RGCrmStudioCore.filterCommandItems(catalog, q, state.prefs.lang)
        : catalog;
      if (selectedIdx >= filtered.length) selectedIdx = Math.max(0, filtered.length - 1);

      if (!filtered.length) {
        resultsEl.innerHTML = '<div style="padding:24px;text-align:center;color:var(--text-muted);font-size:13px;">' + escapeHtml(isEn ? 'No matching screens or actions found.' : 'لا توجد نتائج مطابقة للبحث.') + '</div>';
        return;
      }

      var html = '';
      var lastGroup = '';
      filtered.forEach(function (it, idx) {
        if (it.group && it.group !== lastGroup) {
          lastGroup = it.group;
          html += '<div class="rg-cmd-group-label">' + escapeHtml(it.group) + '</div>';
        }
        var isSel = idx === selectedIdx;
        html +=
          '<button type="button" class="rg-cmd-item' + (isSel ? ' is-selected' : '') + '" data-cmd-idx="' + idx + '" role="option" aria-selected="' + String(isSel) + '">' +
            '<span class="rg-cmd-item-main">' +
              '<span class="rg-cmd-item-ico" aria-hidden="true">' + renderIcon(it.iconPath || 'M21 21l-4.35-4.35M11 19a8 8 0 1 1 0-16 8 8 0 0 1 0 16z') + '</span>' +
              '<span class="rg-cmd-item-text">' +
                '<span class="rg-cmd-item-title">' + escapeHtml(it.title) + '</span>' +
                (it.subtitle ? ('<span class="rg-cmd-item-sub">' + escapeHtml(it.subtitle) + '</span>') : '') +
              '</span>' +
            '</span>' +
            (it.shortcut ? ('<span class="rg-cmd-kbd" dir="ltr">' + escapeHtml(it.shortcut) + '</span>') : '') +
          '</button>';
      });
      resultsEl.innerHTML = html;

      resultsEl.querySelectorAll('.rg-cmd-item').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var idx = Number(btn.getAttribute('data-cmd-idx'));
          if (filtered[idx]) executeCommandPaletteItem(filtered[idx]);
        });
      });

      var activeBtn = resultsEl.querySelector('.rg-cmd-item.is-selected');
      if (activeBtn && typeof activeBtn.scrollIntoView === 'function') {
        activeBtn.scrollIntoView({ block: 'nearest' });
      }
    }

    backdrop.addEventListener('click', function (ev) {
      if (ev.target === backdrop) closeCommandPalette();
    });
    if (closeBtn) {
      closeBtn.addEventListener('click', closeCommandPalette);
    }
    if (inputEl) {
      inputEl.addEventListener('input', function () {
        selectedIdx = 0;
        renderResults();
      });
      inputEl.addEventListener('keydown', function (ev) {
        if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          if (filtered.length) selectedIdx = (selectedIdx + 1) % filtered.length;
          renderResults();
        } else if (ev.key === 'ArrowUp') {
          ev.preventDefault();
          if (filtered.length) selectedIdx = (selectedIdx - 1 + filtered.length) % filtered.length;
          renderResults();
        } else if (ev.key === 'Enter') {
          ev.preventDefault();
          if (filtered[selectedIdx]) executeCommandPaletteItem(filtered[selectedIdx]);
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          closeCommandPalette();
        }
      });
    }

    renderResults();
    setTimeout(function () {
      if (inputEl && inputEl.isConnected) {
        try { inputEl.focus({ preventScroll: true }); } catch (_eF) {}
      }
    }, 20);
  }

  function closeTopmostOverlay() {
    if (closeConfirmModal()) {
      return true;
    }
    if (closeCommandPalette()) {
      return true;
    }
    if (root.RGExcelDesigner && root.RGExcelDesigner.isStudioOpen && root.RGExcelDesigner.isStudioOpen()) {
      root.RGExcelDesigner.closeStudio();
      return true;
    }
    if (root.RGCrmDatePicker && root.RGCrmDatePicker.closeActive && root.RGCrmDatePicker.closeActive()) {
      return true;
    }
    if (root.RGCrmDropdowns && root.RGCrmDropdowns.closeActive && root.RGCrmDropdowns.closeActive()) {
      return true;
    }
    if (closeProfileMenu()) {
      return true;
    }
    if (closeNotificationsPopover()) {
      return true;
    }
    if (root.RGPdfPreview && root.RGPdfPreview.isOpen && root.RGPdfPreview.isOpen()) {
      root.RGPdfPreview.close();
      return true;
    }
    var modalRoot = document.getElementById('modal-root');
    if (modalRoot && modalRoot.firstElementChild) {
      var closeBtn = modalRoot.querySelector('#drawer-close-btn, #res-drawer-close, #emp-drawer-close, #prb-upd-close, #res-edit-cancel, #fu-edit-cancel, #prb-loading-cancel, #emp-cancel, #preset-modal-cancel, #personal-settings-close, #del-all-res-close, #perms-cat-close, #ann-mgr-close, #rg-preview-modal-close, #exp-close, #sc-mgr-close, [data-modal-close]');
      if (closeBtn && typeof closeBtn.click === 'function') {
        closeBtn.click();
      } else {
        requestCloseWithGuard(function () {
          modalRoot.innerHTML = '';
        });
      }
      return true;
    }
    var hoRoot = document.getElementById('rg-handover-root');
    if (hoRoot && hoRoot.firstElementChild) {
      var hoCloseBtn = hoRoot.querySelector('#handover-close-btn');
      if (hoCloseBtn && typeof hoCloseBtn.click === 'function') {
        hoCloseBtn.click();
      } else if (root.RGHandover && typeof root.RGHandover.closeModal === 'function') {
        root.RGHandover.closeModal();
      }
      return true;
    }
    return false;
  }

  var rgLastFocusedBeforeDialog = null;

  function getActiveDialogPanel() {
    var roots = ['rg-confirm-root', 'rg-handover-root', 'modal-root'];
    for (var i = 0; i < roots.length; i += 1) {
      var r = document.getElementById(roots[i]);
      if (r && r.firstElementChild) {
        return r.querySelector('.modal-panel, .drawer-panel') || r.firstElementChild;
      }
    }
    return null;
  }

  function getFocusableInContainer(container) {
    if (!container) return [];
    var selector = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.prototype.slice.call(container.querySelectorAll(selector)).filter(function (el) {
      return Boolean(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    });
  }

  function syncDialogFocusState() {
    var activePanel = getActiveDialogPanel();
    if (activePanel) {
      if (!activePanel.contains(document.activeElement)) {
        var focusables = getFocusableInContainer(activePanel);
        var preferred = focusables.find(function (el) {
          return el.matches('input:not([type="search"]), select, textarea') || el.hasAttribute('autofocus');
        }) || focusables[0] || activePanel;
        if (preferred === activePanel && !activePanel.hasAttribute('tabindex')) {
          activePanel.setAttribute('tabindex', '-1');
        }
        try { preferred.focus({ preventScroll: true }); } catch (_eFoc) {}
      }
    } else if (rgLastFocusedBeforeDialog) {
      var restoreEl = rgLastFocusedBeforeDialog;
      rgLastFocusedBeforeDialog = null;
      if (restoreEl && document.contains(restoreEl) && typeof restoreEl.focus === 'function') {
        try { restoreEl.focus({ preventScroll: true }); } catch (_eRest) {}
      }
    }
  }

  (function setupModalFocusObserver() {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    var lastHadDialog = false;
    var mo = new MutationObserver(function () {
      var panel = getActiveDialogPanel();
      if (panel && !lastHadDialog) {
        var curActive = document.activeElement;
        if (curActive && curActive !== document.body && !panel.contains(curActive)) {
          rgLastFocusedBeforeDialog = curActive;
        }
        lastHadDialog = true;
        setTimeout(syncDialogFocusState, 24);
      } else if (!panel && lastHadDialog) {
        lastHadDialog = false;
        setTimeout(syncDialogFocusState, 16);
      }
    });
    document.addEventListener('DOMContentLoaded', function () {
      ['modal-root', 'rg-handover-root', 'rg-confirm-root'].forEach(function (id) {
        var node = document.getElementById(id);
        if (node) mo.observe(node, { childList: true });
      });
    });
  })();

  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') {
      closeTopmostOverlay();
      return;
    }
    if (ev.key === 'Tab') {
      var panel = getActiveDialogPanel();
      if (panel) {
        var focusables = getFocusableInContainer(panel);
        if (focusables.length > 0) {
          var first = focusables[0];
          var last = focusables[focusables.length - 1];
          if (ev.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement))) {
            ev.preventDefault();
            last.focus();
          } else if (!ev.shiftKey && (document.activeElement === last || !panel.contains(document.activeElement))) {
            ev.preventDefault();
            first.focus();
          }
        } else {
          ev.preventDefault();
        }
        return;
      }
    }
    if ((ev.ctrlKey || ev.metaKey) && String(ev.key || '').toLowerCase() === 'k') {
      ev.preventDefault();
      openCommandPalette();
    }
  });

  document.addEventListener('click', function (ev) {
    var custLinkEl = ev.target && ev.target.closest ? ev.target.closest('.rg-customer-link') : null;
    if (custLinkEl && !custLinkEl.classList.contains('cust-open-profile')) {
      var curLinkU = root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null;
      var canViewCust = curLinkU && root.RGCrmCore && root.RGCrmCore.canUserViewRoute
        ? root.RGCrmCore.canUserViewRoute(curLinkU, 'customers')
        : true;
      if (canViewCust && root.RGCustomers && typeof root.RGCustomers.openCustomerProfile === 'function') {
        ev.preventDefault();
        ev.stopPropagation();
        var modalRootClose = document.getElementById('modal-root');
        if (modalRootClose) modalRootClose.innerHTML = '';
        root.RGCustomers.openCustomerProfile({
          customerId: custLinkEl.getAttribute('data-cust-id') || '',
          reservationId: custLinkEl.getAttribute('data-res-id') || '',
          phone: custLinkEl.getAttribute('data-phone') || ''
        }, buildAppCtx());
        return;
      }
    }
    var telEl = ev.target && ev.target.closest ? ev.target.closest('a.rg-tel-btn') : null;
    if (telEl) {
      var callResId = telEl.getAttribute('data-call-res-id') || '';
      if (callResId) {
        openCallWrapUpBar({
          reservationId: callResId,
          reservationNumber: telEl.getAttribute('data-call-res-num') || '',
          customerName: telEl.getAttribute('data-call-customer') || '',
          phone: telEl.getAttribute('data-call-phone') || '',
          currentStatus: telEl.getAttribute('data-call-status') || ''
        });
      }
    }
    var pop = document.getElementById('notif-popover');
    var toggleBtn = document.getElementById('notif-toggle-btn');
    if (pop && !pop.contains(ev.target) && (!toggleBtn || !toggleBtn.contains(ev.target))) {
      closeNotificationsPopover();
    }
    var profMenu = document.getElementById('rg-profile-menu');
    var profBtn = document.getElementById('user-profile-menu-btn');
    if (profMenu && !profMenu.contains(ev.target) && (!profBtn || !profBtn.contains(ev.target))) {
      closeProfileMenu();
    }
    var target = ev.target;
    if (target && target.id === 'rg-unsaved-confirm-backdrop') {
      closeConfirmModal();
      return;
    }
    if (target && target.classList && (target.classList.contains('drawer-backdrop') || target.classList.contains('modal-backdrop'))) {
      if (ev.target === target) {
        closeTopmostOverlay();
      }
    }
  });

  window.addEventListener('beforeinstallprompt', function (ev) {
    ev.preventDefault();
    state.deferredInstallPrompt = ev;
  });

  // Frontend runtime JS error capture -> Dev Control Center Error Logs
  (function installClientErrorTelemetry() {
    root.__RG_CLIENT_ERRORS__ = root.__RG_CLIENT_ERRORS__ || [];
    var lastSentByMsg = {};
    function recordClientErr(msg, stack, source, lineno, colno) {
      var cleanMsg = String(msg || 'Runtime error').trim().slice(0, 360);
      if (!cleanMsg || cleanMsg === 'Script error.') return;
      var entry = {
        message: cleanMsg,
        stack: String(stack || '').slice(0, 900),
        source: String(source || '').slice(0, 180),
        lineno: Number(lineno || 0),
        colno: Number(colno || 0),
        view: state && state.route ? state.route : '',
        at: new Date().toISOString()
      };
      root.__RG_CLIENT_ERRORS__.unshift(entry);
      if (root.__RG_CLIENT_ERRORS__.length > 25) root.__RG_CLIENT_ERRORS__.length = 25;
      var nowMs = Date.now();
      if (lastSentByMsg[cleanMsg] && nowMs - lastSentByMsg[cleanMsg] < 30000) return;
      lastSentByMsg[cleanMsg] = nowMs;
      if (root.RGApi && typeof root.RGApi.callApi === 'function' && root.RGAuth && root.RGAuth.isAuthenticated && root.RGAuth.isAuthenticated()) {
        root.RGApi.callApi('reportClientError', Object.assign({}, entry, {
          silentRefresh: true,
          backgroundSync: true,
          userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : ''
        })).catch(function () {});
      }
    }
    window.addEventListener('error', function (ev) {
      if (!ev) return;
      recordClientErr(ev.message || (ev.error && ev.error.message), ev.error && ev.error.stack, ev.filename, ev.lineno, ev.colno);
    });
    window.addEventListener('unhandledrejection', function (ev) {
      var reason = ev && ev.reason;
      if (!reason) return;
      if (reason && reason.aborted) return;
      recordClientErr(reason.message || String(reason), reason.stack || '', 'unhandledrejection', 0, 0);
    });
  })();

  document.addEventListener('DOMContentLoaded', function () {
    applyThemeAndLang();
    try {
      var justUpdatedVer = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(JUST_UPDATED_KEY) : '';
      if (justUpdatedVer) {
        sessionStorage.removeItem(JUST_UPDATED_KEY);
        pushSyncDiagnostic('update', 'info', 'اكتمل التحديث التلقائي إلى الإصدار ' + justUpdatedVer, '');
        setTimeout(function () {
          toast((state.prefs.lang === 'en') ? ('Updated automatically to version ' + justUpdatedVer) : ('تم تحديث النظام تلقائياً إلى أحدث إصدار (' + justUpdatedVer + ')'));
        }, 650);
      }
    } catch (_eBootUpd) {}
    bootAuthenticatedApp().catch(function (err) {
      toast((err && err.message) || 'تعذر تهيئة التطبيق.', true);
    });
  });
})(window);
