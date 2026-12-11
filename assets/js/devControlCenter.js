/**
 * RENTAL GATE CRM — Advanced Developer Control Center
 * 7-section developer cockpit: Overview Health, API Request Monitor, Database Diagnostics,
 * Sync Diagnostics, Error Center, Audit Log, and System Diagnostics Runner (incl. Live UI Check).
 * Restricted strictly to `developer` role. Never displays secrets or raw tokens.
 */
(function (root) {
  'use strict';

  var SECRET_MASK_RE = /(?:bearer\s+[a-z0-9\-._~+/]+=*|token\s*[:=]\s*[^\s&;]+|postgres(?:ql)?:\/\/[^\s]+|rg_token\s*[:=]\s*[^\s&;]+)/gi;

  function esc(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function redactDisplayText(val) {
    var raw = String(val === null || val === undefined ? '' : val);
    return raw.replace(SECRET_MASK_RE, '[REDACTED]');
  }

  function fmtDateTime(val, ctx) {
    if (!val) return '-';
    if (ctx && typeof ctx.formatDateTime === 'function') {
      return ctx.formatDateTime(val) || '-';
    }
    return String(val).replace('T', ' ').substring(0, 16);
  }

  function statusTagClass(tone) {
    if (tone === 'healthy' || tone === 'pass' || tone === 'running' || tone === 'resolved' || tone === 'completed') {
      return 'status-success';
    }
    if (tone === 'degraded' || tone === 'warn' || tone === 'syncing' || tone === 'stopped' || tone === 'paused' || tone === 'unconfigured') {
      return 'status-warning';
    }
    if (tone === 'critical' || tone === 'fail' || tone === 'error' || tone === 'high' || tone === 'open') {
      return 'status-danger';
    }
    return 'status-info';
  }

  function runClientUiFunctionalityCheck(isEn) {
    var t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    var failures = [];
    var warnings = [];

    if (document.getElementById('set-ttl')) {
      failures.push(isEn ? 'Legacy #set-ttl input still present in Settings DOM' : 'لا يزال حقل مدة الجلسة (#set-ttl) موجوداً');
    }
    if (document.getElementById('topbar-id-lookup-btn')) {
      failures.push(isEn ? 'Removed #topbar-id-lookup-btn still present in topbar' : 'لا يزال زر البحث بالهوية (#topbar-id-lookup-btn) موجوداً بالشريط العلوي');
    }
    if (!root.RGDragEngine || typeof root.RGDragEngine.attachKanban !== 'function' || typeof root.RGDragEngine.attachSortableList !== 'function') {
      failures.push(isEn ? 'RGDragEngine unified drag controller not loaded' : 'محرك السحب الموحد RGDragEngine غير محمّل');
    }
    if (!root.RGCrmCore || typeof root.RGCrmCore.classifyFollowUpCard !== 'function') {
      failures.push(isEn ? 'Real follow-up classifier missing from RGCrmCore' : 'نظام تصنيف بطاقات المتابعة غير متاح في RGCrmCore');
    } else {
      var sampleCat = root.RGCrmCore.classifyFollowUpCard({ cardType: 'أساسي', hasOpenProblem: true });
      if (!sampleCat || sampleCat.labelAr === 'أساسي' || sampleCat.key !== 'problem_followup') {
        failures.push(isEn ? 'Category classifier fell back to generic label' : 'المصنف أعاد تصنيفاً عاماً بدلاً من التصنيف الحقيقي');
      }
    }
    var orphanGhosts = document.querySelectorAll('.rg-dnd-ghost');
    if (orphanGhosts && orphanGhosts.length > 0) {
      warnings.push((isEn ? 'Orphan drag ghost elements detected: ' : 'عناصر شبح سحب عالقة: ') + orphanGhosts.length);
    }
    var appRoot = document.getElementById('app-root');
    if (!appRoot || !appRoot.innerHTML.trim()) {
      failures.push(isEn ? '#app-root shell is empty' : 'حاوية التطبيق الرئيسية #app-root فارغة');
    }

    var t1 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    var status = failures.length > 0 ? 'fail' : (warnings.length > 0 ? 'warn' : 'pass');
    return {
      key: 'ui_dom',
      title: isEn ? 'Live UI Functionality & DOM Check' : 'اختبار وظائف الواجهة الحية وDOM',
      status: status,
      latencyMs: Math.max(1, Math.round(t1 - t0)),
      summary: status === 'pass'
        ? (isEn
            ? 'Topbar ID lookup & Session TTL removed cleanly; Unified Drag Engine and 8-category card classifier active.'
            : 'الواجهة مطابقة 100%: تمت إزالة البحث بالهوية ومدة الجلسة، ومحرك السحب الموحد وتصنيف الـ 8 فئات فعالان.')
        : failures.concat(warnings).join(' · '),
      details: {
        hasDragEngine: Boolean(root.RGDragEngine),
        hasClassifier: Boolean(root.RGCrmCore && root.RGCrmCore.classifyFollowUpCard),
        legacyTtlRemoved: !document.getElementById('set-ttl'),
        topbarIdBtnRemoved: !document.getElementById('topbar-id-lookup-btn'),
        reducedMotionActive: document.documentElement.dataset.reducedMotion === 'true'
      }
    };
  }

  function mount(hostEl, ctx, opts) {
    if (!hostEl) return;
    var o = opts || {};
    var user = o.user || (root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null);
    if (!user || user.role !== 'developer') {
      hostEl.innerHTML = '';
      return;
    }

    var isEn = ctx && ctx.lang === 'en';
    var state = {
      activeTab: 'overview',
      loading: true,
      errorMsg: '',
      overviewData: null,
      requestItems: null,
      requestFilters: { direction: '', statusGroup: '', search: '' },
      errorItems: null,
      errorCounts: { total: 0, open: 0, resolved: 0, criticalOpen: 0 },
      errorFilters: { status: 'open', category: '', severity: '', search: '' },
      errorNoteTargetId: '',
      errorNoteMode: 'resolve',
      errorNoteValue: '',
      auditItems: null,
      auditFilters: { operationSource: '', search: '' },
      diagnosticsResult: null,
      diagnosticsRunning: false,
      updateSyncTelemetry: null,
      busyAction: ''
    };

    var TABS = [
      { key: 'overview', ar: 'نظرة عامة وصحة النظام', en: 'Overview Health' },
      { key: 'update_sync', ar: 'مراقب التحديثات والمزامنة', en: 'Update & Realtime Sync' },
      { key: 'requests', ar: 'مراقب طلبات API', en: 'API Request Monitor' },
      { key: 'database', ar: 'تشخيص قاعدة البيانات', en: 'Database Diagnostics' },
      { key: 'sync', ar: 'تشخيص المزامنة وOutbox', en: 'Sync Diagnostics' },
      { key: 'errors', ar: 'مركز الأخطاء', en: 'Error Center' },
      { key: 'audit', ar: 'سجل التدقيق', en: 'Audit Log' },
      { key: 'diagnostics', ar: 'مُشغّل الفحوصات', en: 'Diagnostics Runner' }
    ];

    async function loadControlCenter() {
      state.loading = true;
      state.errorMsg = '';
      renderUi();
      try {
        var res = await root.RGApi.callApi('getDeveloperControlCenter', {
          direction: state.requestFilters.direction,
          statusGroup: state.requestFilters.statusGroup,
          requestSearch: state.requestFilters.search,
          errorStatus: state.errorFilters.status,
          errorCategory: state.errorFilters.category,
          errorSeverity: state.errorFilters.severity,
          errorSearch: state.errorFilters.search,
          operationSource: state.auditFilters.operationSource,
          auditSearch: state.auditFilters.search
        });
        if (!hostEl.isConnected) return;
        if (!res || !res.success || !res.data) {
          state.errorMsg = (res && res.message) || (isEn ? 'Failed to load Developer Control Center.' : 'تعذر تحميل بيانات مركز تحكم المطور.');
        } else {
          state.overviewData = res.data;
          state.requestItems = (res.data.requestMonitor && res.data.requestMonitor.items) || [];
          state.errorItems = (res.data.errorCenter && res.data.errorCenter.items) || [];
          state.errorCounts = (res.data.errorCenter && res.data.errorCenter.counts) || state.errorCounts;
          state.auditItems = (res.data.auditLog && res.data.auditLog.items) || [];
          if (res.data.updateSyncTelemetry) {
            state.updateSyncTelemetry = res.data.updateSyncTelemetry;
          }
        }
        if (state.activeTab === 'update_sync' && !state.updateSyncTelemetry) {
          var tRes = await root.RGApi.callApi('getUpdateSyncTelemetry', {}).catch(function () { return null; });
          if (hostEl.isConnected && tRes && tRes.success && tRes.data) {
            state.updateSyncTelemetry = tRes.data;
          }
        }
      } catch (err) {
        if (!hostEl.isConnected) return;
        state.errorMsg = (err && err.message) || (isEn ? 'Failed to load Developer Control Center.' : 'تعذر تحميل بيانات مركز تحكم المطور.');
      } finally {
        state.loading = false;
        if (hostEl.isConnected) renderUi();
      }
    }

    async function refreshUpdateSyncTelemetry() {
      if (state.busyAction) return;
      state.busyAction = 'update_sync';
      renderUi();
      try {
        var res = await root.RGApi.callApi('getUpdateSyncTelemetry', {});
        if (hostEl.isConnected && res && res.success && res.data) {
          state.updateSyncTelemetry = res.data;
        }
      } finally {
        state.busyAction = '';
        if (hostEl.isConnected) renderUi();
      }
    }

    async function refreshRequestsOnly() {
      state.busyAction = 'requests';
      renderUi();
      try {
        var res = await root.RGApi.callApi('getApiRequestMonitor', {
          direction: state.requestFilters.direction,
          statusGroup: state.requestFilters.statusGroup,
          search: state.requestFilters.search,
          limit: 80
        });
        if (res && res.success && res.data) {
          state.requestItems = res.data.items || [];
          if (state.overviewData) state.overviewData.requestMonitor = res.data;
        }
      } finally {
        state.busyAction = '';
        if (hostEl.isConnected) renderUi();
      }
    }

    async function refreshErrorsOnly() {
      state.busyAction = 'errors';
      renderUi();
      try {
        var res = await root.RGApi.callApi('getErrorCenter', {
          status: state.errorFilters.status,
          category: state.errorFilters.category,
          severity: state.errorFilters.severity,
          search: state.errorFilters.search,
          limit: 80
        });
        if (res && res.success && res.data) {
          state.errorItems = res.data.items || [];
          state.errorCounts = res.data.counts || state.errorCounts;
          if (state.overviewData) {
            state.overviewData.errorCenter = res.data;
            if (state.overviewData.overview) {
              state.overviewData.overview.openErrorsCount = state.errorCounts.open || 0;
              state.overviewData.overview.criticalOpenErrorsCount = state.errorCounts.criticalOpen || 0;
            }
          }
        }
      } finally {
        state.busyAction = '';
        if (hostEl.isConnected) renderUi();
      }
    }

    async function refreshAuditOnly() {
      state.busyAction = 'audit';
      renderUi();
      try {
        var res = await root.RGApi.callApi('getActivityLogs', {
          operationSource: state.auditFilters.operationSource,
          search: state.auditFilters.search,
          page: 1,
          pageSize: 50
        });
        if (res && res.success && res.data) {
          state.auditItems = res.data.items || [];
        }
      } finally {
        state.busyAction = '';
        if (hostEl.isConnected) renderUi();
      }
    }

    async function runDiagnostics(scope) {
      if (state.diagnosticsRunning) return;
      state.diagnosticsRunning = true;
      renderUi();
      try {
        var res = await root.RGApi.callApi('runSystemDiagnosticsSuite', { scope: scope || 'all' });
        if (!hostEl.isConnected) return;
        if (res && res.success && res.data) {
          var checks = Array.isArray(res.data.checks) ? res.data.checks.slice() : [];
          if (!scope || scope === 'all' || scope === 'ui' || scope === 'health') {
            checks.push(runClientUiFunctionalityCheck(isEn));
          }
          var failCnt = checks.filter(function (c) { return c.status === 'fail'; }).length;
          var warnCnt = checks.filter(function (c) { return c.status === 'warn'; }).length;
          var passCnt = checks.filter(function (c) { return c.status === 'pass'; }).length;
          state.diagnosticsResult = Object.assign({}, res.data, {
            checks: checks,
            overallStatus: failCnt > 0 ? 'fail' : (warnCnt > 0 ? 'warn' : 'pass'),
            summary: { total: checks.length, passed: passCnt, warnings: warnCnt, failed: failCnt }
          });
          if (ctx && ctx.toast) {
            ctx.toast(
              failCnt > 0
                ? (isEn ? 'Diagnostics completed with failures.' : 'اكتمل الفحص مع وجود ملاحظات تتطلب المراجعة.')
                : (isEn ? 'All diagnostic checks passed.' : 'اكتملت الفحوصات بنجاح.')
            , failCnt > 0);
          }
        } else if (ctx && ctx.toast) {
          ctx.toast((res && res.message) || (isEn ? 'Diagnostics failed.' : 'تعذر تنفيذ الفحص التشخيصي.'), true);
        }
      } finally {
        state.diagnosticsRunning = false;
        if (hostEl.isConnected) renderUi();
      }
    }

    async function executeSyncControl(action) {
      if (action === 'syncRentalGate' && root.RGSyncState && typeof root.RGSyncState.shouldInterceptPullClick === 'function') {
        if (root.RGSyncState.shouldInterceptPullClick()) return;
      }
      if (state.busyAction) return;
      state.busyAction = action;
      renderUi();
      try {
        var res = await root.RGApi.callApi(action, { _spamChecked: true });
        if (ctx && ctx.toast) {
          ctx.toast((res && res.message) || (res && res.success ? 'تم التنفيذ بنجاح.' : 'تعذر تنفيذ الإجراء.'), !(res && res.success));
        }
        await loadControlCenter();
      } finally {
        state.busyAction = '';
        if (hostEl.isConnected) renderUi();
      }
    }

    async function submitErrorResolution() {
      var errId = state.errorNoteTargetId;
      if (!errId || state.busyAction) return;
      var action = state.errorNoteMode === 'reopen' ? 'reopenSystemError' : 'resolveSystemError';
      state.busyAction = action;
      renderUi();
      try {
        var res = await root.RGApi.callApi(action, {
          errorId: errId,
          note: state.errorNoteValue
        });
        if (res && res.success) {
          state.errorNoteTargetId = '';
          state.errorNoteValue = '';
          if (ctx && ctx.toast) {
            ctx.toast(state.errorNoteMode === 'reopen'
              ? (isEn ? 'Error reopened.' : 'تمت إعادة فتح الخطأ للمراجعة.')
              : (isEn ? 'Error marked as resolved.' : 'تم تحديد الخطأ كمحلول.'));
          }
          await refreshErrorsOnly();
        } else if (ctx && ctx.toast) {
          ctx.toast((res && res.message) || (isEn ? 'Update failed.' : 'تعذر تحديث حالة الخطأ.'), true);
        }
      } finally {
        state.busyAction = '';
        if (hostEl.isConnected) renderUi();
      }
    }

    function renderOverviewTab(data) {
      var ov = (data && data.overview) || {};
      var ver = ov.version || {};
      var srvMem = ov.memory || {};
      var jsMem = (typeof performance !== 'undefined' && performance.memory && performance.memory.usedJSHeapSize)
        ? Math.round((performance.memory.usedJSHeapSize / (1024 * 1024)) * 10) / 10
        : null;
      var clientErrCnt = Array.isArray(root.__RG_CLIENT_ERRORS__) ? root.__RG_CLIENT_ERRORS__.length : 0;
      return '<div class="rg-dev-cc-grid">' +
        '<div class="rg-dev-cc-card">' +
          '<span class="rg-dev-cc-k">' + (isEn ? 'Overall System Health' : 'الصحة العامة للنظام') + '</span>' +
          '<div><span class="status-tag ' + statusTagClass(ov.overallHealth) + '">' + esc(String(ov.overallHealth || 'healthy').toUpperCase()) + '</span></div>' +
          '<span class="rg-dev-cc-sub">' + (isEn ? 'Open Errors: ' : 'أخطاء مفتوحة: ') + Number(ov.openErrorsCount || 0) + ' (' + (isEn ? 'Critical: ' : 'حرجة: ') + Number(ov.criticalOpenErrorsCount || 0) + ') · JS: ' + clientErrCnt + '</span>' +
        '</div>' +
        '<div class="rg-dev-cc-card">' +
          '<span class="rg-dev-cc-k">' + (isEn ? 'Database (Neon PostgreSQL)' : 'قاعدة البيانات (Neon PostgreSQL)') + '</span>' +
          '<div><span class="status-tag ' + statusTagClass(ov.dbStatus) + '">' + esc(String(ov.dbStatus || 'healthy').toUpperCase()) + '</span> · <span class="mono">' + Number(ov.dbLatencyMs || 0) + ' ms</span></div>' +
          '<span class="rg-dev-cc-sub">' + esc(ov.dbProviderLabel || 'Neon PostgreSQL') + ' (' + esc(ov.dbName || 'postgres') + ')</span>' +
        '</div>' +
        '<div class="rg-dev-cc-card">' +
          '<span class="rg-dev-cc-k">Rental Gate API</span>' +
          '<div><span class="status-tag ' + statusTagClass(ov.apiStatus) + '">' + esc(String(ov.apiStatus || 'healthy').toUpperCase()) + '</span></div>' +
          '<span class="rg-dev-cc-sub">' + (ov.hasDirectToken ? (isEn ? 'RG_TOKEN configured (masked)' : 'توكن RG_TOKEN مضبوط ومحمي') : (isEn ? 'RG_TOKEN missing' : 'توكن RG_TOKEN غير مضبوط')) + '</span>' +
        '</div>' +
        '<div class="rg-dev-cc-card">' +
          '<span class="rg-dev-cc-k">' + (isEn ? 'Google Sheets Mirror' : 'مرآة Google Sheets') + '</span>' +
          '<div><span class="status-tag ' + (ov.gasConfigured ? 'status-info' : 'status-warning') + '">' + (ov.gasConfigured ? (isEn ? 'SECONDARY MIRROR' : 'نسخة ثانوية مفعلة') : (isEn ? 'DISABLED' : 'غير مضبوط')) + '</span></div>' +
          '<span class="rg-dev-cc-sub">' + (isEn ? 'Outbox Backlog: ' : 'طابور Outbox المنتظر: ') + Number(ov.outboxBacklogCount || 0) + '</span>' +
        '</div>' +
        '<div class="rg-dev-cc-card">' +
          '<span class="rg-dev-cc-k">' + (isEn ? 'AutoSync Worker' : 'عامل المزامنة التلقائية') + '</span>' +
          '<div><span class="status-tag ' + statusTagClass(ov.workerStatus) + '">' + esc(String(ov.workerStatus || 'stopped').toUpperCase()) + '</span></div>' +
          '<span class="rg-dev-cc-sub">' + (isEn ? 'Last Success: ' : 'آخر سحب ناجح: ') + esc(fmtDateTime(ov.lastSuccessAt, ctx)) + '</span>' +
        '</div>' +
        '<div class="rg-dev-cc-card">' +
          '<span class="rg-dev-cc-k">' + (isEn ? 'Build & Memory Telemetry' : 'الإصدار واستهلاك الذاكرة') + '</span>' +
          '<div class="rg-dev-cc-v mono" dir="ltr">' + esc(ver.version || '1.0.0') + ' · ' + (Number(srvMem.heapUsedMb || 0) > 0 ? (Number(srvMem.heapUsedMb) + 'MB') : (jsMem !== null ? ('JS ' + jsMem + 'MB') : 'Client')) + '</div>' +
          '<span class="rg-dev-cc-sub">' + (isEn ? 'Slow: ' : 'بطيء: ') + Number(ov.slowQueriesCount || 0) + (Number(srvMem.rssMb || 0) > 0 ? (' · RSS ' + Number(srvMem.rssMb) + 'MB') : '') + (jsMem !== null && Number(srvMem.heapUsedMb || 0) > 0 ? (' · JS ' + jsMem + 'MB') : '') + '</span>' +
        '</div>' +
      '</div>';
    }

    function renderRequestsTab(data) {
      var list = Array.isArray(state.requestItems) ? state.requestItems : ((data && data.requestMonitor && data.requestMonitor.items) || []);
      var sum = (data && data.requestMonitor && data.requestMonitor.summary) || {};
      return '<div class="rg-dev-cc-toolbar">' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">' +
            '<select class="select" id="dev-cc-req-dir" style="width:auto;">' +
              '<option value="">' + (isEn ? 'All Directions' : 'كل الاتجاهات') + '</option>' +
              '<option value="inbound"' + (state.requestFilters.direction === 'inbound' ? ' selected' : '') + '>Inbound (/api/*)</option>' +
              '<option value="outbound"' + (state.requestFilters.direction === 'outbound' ? ' selected' : '') + '>Outbound (RG / GAS)</option>' +
            '</select>' +
            '<select class="select" id="dev-cc-req-status" style="width:auto;">' +
              '<option value="">' + (isEn ? 'All Statuses' : 'كل الحالات') + '</option>' +
              '<option value="2xx"' + (state.requestFilters.statusGroup === '2xx' ? ' selected' : '') + '>2xx (Success)</option>' +
              '<option value="4xx"' + (state.requestFilters.statusGroup === '4xx' ? ' selected' : '') + '>4xx (Auth / Client)</option>' +
              '<option value="5xx"' + (state.requestFilters.statusGroup === '5xx' ? ' selected' : '') + '>5xx (Server)</option>' +
              '<option value="network"' + (state.requestFilters.statusGroup === 'network' ? ' selected' : '') + '>Network / Timeout</option>' +
            '</select>' +
            '<input type="search" class="input" id="dev-cc-req-search" placeholder="' + (isEn ? 'Filter endpoint or requestId...' : 'بحث بالمسار أو رقم الطلب...') + '" value="' + esc(state.requestFilters.search) + '" style="min-width:210px;">' +
            '<button type="button" class="btn btn-sm btn-primary" id="dev-cc-req-refresh">' + (state.busyAction === 'requests' ? (isEn ? 'Loading...' : 'جاري التحديث...') : (isEn ? 'Filter / Refresh' : 'تطبيق وتحديث')) + '</button>' +
          '</div>' +
          '<div class="meta-inline tabular-nums">' +
            (isEn ? 'Avg: ' : 'المتوسط: ') + '<strong>' + Number(sum.avgLatencyMs || 0) + ' ms</strong> · ' +
            '2xx: <strong>' + Number(sum.status2xxCount || 0) + '</strong> · ' +
            '4xx: <strong>' + Number(sum.status4xxCount || 0) + '</strong> · ' +
            '5xx: <strong>' + Number(sum.status5xxCount || 0) + '</strong> · ' +
            '429: <strong>' + Number(sum.rateLimit429Count || 0) + '</strong> · ' +
            (isEn ? 'Errors: ' : 'أخطاء: ') + '<strong>' + Number(sum.errorCount || 0) + '</strong>' +
          '</div>' +
        '</div>' +
        (list.length === 0
          ? '<div class="empty-state" style="padding:18px;">' + (isEn ? 'No API requests captured for the selected filter.' : 'لا توجد طلبات مسجلة تطابق الفلتر الحالي.') + '</div>'
          : '<div class="table-wrap"><table class="data-table"><thead><tr>' +
              '<th>' + (isEn ? 'Time' : 'الوقت') + '</th>' +
              '<th>' + (isEn ? 'Dir' : 'الاتجاه') + '</th>' +
              '<th>' + (isEn ? 'Method & Endpoint' : 'الطريقة والمسار') + '</th>' +
              '<th>' + (isEn ? 'Status' : 'الحالة') + '</th>' +
              '<th>' + (isEn ? 'Latency' : 'الزمن') + '</th>' +
              '<th>Request / Correlation</th>' +
              '<th>' + (isEn ? 'Notes / Error' : 'ملاحظات / خطأ') + '</th>' +
            '</tr></thead><tbody>' +
            list.slice(0, 60).map(function (it) {
              var st = Number(it.statusCode || 0);
              var stCls = st >= 500 || st === 0 ? 'status-danger' : (st >= 400 ? 'status-warning' : 'status-success');
              var reqLat = Number(it.durationMs !== undefined ? it.durationMs : (it.latencyMs || 0));
              return '<tr>' +
                '<td class="mono" dir="ltr" style="white-space:nowrap;">' + esc(fmtDateTime(it.createdAt, ctx)) + '</td>' +
                '<td><span class="status-tag ' + (it.direction === 'outbound' ? 'status-info' : 'status-warning') + '">' + esc(it.direction || 'inbound') + '</span></td>' +
                '<td class="mono" dir="ltr" style="max-width:260px;overflow-wrap:anywhere;"><strong>' + esc(it.method || 'GET') + '</strong> ' + esc(redactDisplayText(it.endpoint || '')) + '</td>' +
                '<td><span class="status-tag ' + stCls + ' tabular-nums">' + (st || 'NET') + '</span></td>' +
                '<td class="mono tabular-nums">' + reqLat + ' ms</td>' +
                '<td class="mono" dir="ltr" style="font-size:11px;">' + esc(it.requestId || '-') + (it.correlationId ? ('<br>' + esc(it.correlationId)) : '') + '</td>' +
                '<td style="max-width:240px;overflow-wrap:anywhere;font-size:11.5px;">' + esc(redactDisplayText(it.errorMessage || it.action || '-')) + '</td>' +
              '</tr>';
            }).join('') +
            '</tbody></table></div>');
    }

    function renderDatabaseTab(data) {
      var db = (data && data.database) || {};
      var pool = db.pool || {};
      var activeConn = Number(pool.activeConnections !== undefined ? pool.activeConnections : (Number(pool.totalCount || 0) - Number(pool.idleCount || 0)));
      var idleConn = Number(pool.idleConnections !== undefined ? pool.idleConnections : (pool.idleCount || 0));
      var totalConn = Number(pool.totalConnections !== undefined ? pool.totalConnections : (pool.totalCount || 0));
      var waitReqs = Number(pool.waitingRequests !== undefined ? pool.waitingRequests : (pool.waitingCount || 0));
      var avgQMs = Number(pool.avgQueryMs !== undefined ? pool.avgQueryMs : (pool.avgQueryTimeMs || 0));
      var maxQMs = Number(pool.maxQueryMs !== undefined ? pool.maxQueryMs : (pool.maxQueryTimeMs || 0));
      var totalQ = Number(pool.totalQueries !== undefined ? pool.totalQueries : (pool.totalQueriesExecuted || 0));
      var recCnt = Number(pool.recoveryCount !== undefined ? pool.recoveryCount : (pool.poolRecoveryCount || 0));
      var slow = Array.isArray(db.recentSlowQueries) ? db.recentSlowQueries : [];
      var pgSlow = Array.isArray(db.pgStatSlowQueries) ? db.pgStatSlowQueries : [];
      return '<div class="rg-dev-cc-grid">' +
        '<div class="rg-dev-cc-card"><span class="rg-dev-cc-k">' + (isEn ? 'DB Ping' : 'حالة الاتصال وزمن الاستجابة') + '</span><div class="rg-dev-cc-v">' + (db.connected ? 'CONNECTED' : 'ERROR') + ' · ' + Number(db.latencyMs || 0) + ' ms</div><span class="rg-dev-cc-sub">' + esc(db.error || (isEn ? 'Pool operational' : 'تجمع الاتصالات يعمل بشكل سليم')) + '</span></div>' +
        '<div class="rg-dev-cc-card"><span class="rg-dev-cc-k">' + (isEn ? 'Pool Active / Idle / Total' : 'التجمع (نشط / خامل / إجمالي)') + '</span><div class="rg-dev-cc-v tabular-nums">' + Math.max(0, activeConn) + ' / ' + idleConn + ' / ' + totalConn + '</div><span class="rg-dev-cc-sub">' + (isEn ? 'Utilization: ' : 'الاستهلاك: ') + Number(pool.poolUtilizationPct || 0) + '% · ' + (isEn ? 'Waiting: ' : 'الانتظار: ') + waitReqs + '</span></div>' +
        '<div class="rg-dev-cc-card"><span class="rg-dev-cc-k">' + (isEn ? 'Query Latency (Avg / Max)' : 'سرعة الاستعلام (متوسط / أقصى)') + '</span><div class="rg-dev-cc-v tabular-nums">' + avgQMs + ' ms / ' + maxQMs + ' ms</div><span class="rg-dev-cc-sub">' + (isEn ? 'Executed: ' : 'إجمالي الاستعلامات: ') + totalQ + '</span></div>' +
        '<div class="rg-dev-cc-card"><span class="rg-dev-cc-k">' + (isEn ? 'SQL & Transaction Failures' : 'أخطاء SQL وفشل المعاملات') + '</span><div class="rg-dev-cc-v tabular-nums">' + Number(pool.sqlErrorsCount || 0) + ' / ' + Number(pool.transactionFailures || 0) + '</div><span class="rg-dev-cc-sub">' + (isEn ? 'Slow queries: ' : 'استعلامات بطيئة: ') + Number(pool.slowQueriesCount || 0) + ' · ' + (isEn ? 'Recoveries: ' : 'تعافي تلقائي: ') + recCnt + '</span></div>' +
      '</div>' +
      '<div style="margin-top:6px;">' +
        '<h4 style="margin:0 0 8px;font-size:13.5px;">' + (isEn ? 'Recent Slow Queries & pg_stat_statements' : 'أبطأ الاستعلامات المرصودة') + '</h4>' +
        (slow.length === 0 && pgSlow.length === 0
          ? '<div class="empty-state" style="padding:16px;">' + (isEn ? 'No slow queries detected (>650ms).' : 'لا توجد استعلامات بطيئة حالياً (الحد: 650 مللي ثانية).') + '</div>'
          : '<div class="table-wrap"><table class="data-table"><thead><tr><th>' + (isEn ? 'Time' : 'الوقت') + '</th><th>' + (isEn ? 'Duration' : 'المدة') + '</th><th>' + (isEn ? 'Query Snippet' : 'مقتطف الاستعلام') + '</th></tr></thead><tbody>' +
            slow.map(function (q) {
              return '<tr><td class="mono" dir="ltr">' + esc(fmtDateTime(q.timestamp || q.at, ctx)) + '</td><td class="mono tabular-nums">' + Number(q.durationMs || 0) + ' ms</td><td class="mono" dir="ltr" style="font-size:11px;overflow-wrap:anywhere;">' + esc(redactDisplayText(q.snippet || q.query || '')) + '</td></tr>';
            }).join('') +
            pgSlow.map(function (q) {
              return '<tr><td class="mono" dir="ltr">pg_stat (' + Number(q.calls || 0) + ' calls)</td><td class="mono tabular-nums">' + Number(q.meanExecMs || 0) + ' ms</td><td class="mono" dir="ltr" style="font-size:11px;overflow-wrap:anywhere;">' + esc(redactDisplayText(q.query || '')) + '</td></tr>';
            }).join('') +
            '</tbody></table></div>') +
      '</div>';
    }

    function renderSyncTab(data) {
      var s = (data && data.sync) || {};
      var ob = s.outbox || {};
      var cp = s.checkpoint || {};
      var activeRun = s.activeRun || null;
      var lastSync = s.lastSync || null;
      var syncRunId = s.currentRunId || (activeRun && activeRun.runId) || (lastSync && lastSync.runId) || '-';
      var syncLifecycle = s.lifecycleStatus || ((s.worker && s.worker.lifecycleStatus) || '') || (s.isSyncing ? 'Running' : 'Idle');
      var syncMode = s.syncMode || (activeRun && activeRun.mode) || 'hybrid';
      var syncBatchInfo = 'B#' + Number(s.batchNumber || (activeRun && activeRun.batchNumber) || 0) + ' (' + Number(s.batchSize || (activeRun && activeRun.batchSize) || 500) + ')';
      return '<div class="rg-dev-cc-toolbar">' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
            '<button type="button" class="btn btn-sm btn-primary" id="dev-cc-sync-pull">' + (state.busyAction === 'syncRentalGate' ? (isEn ? 'Syncing...' : 'جاري السحب...') : (isEn ? 'Manual Sync Now' : 'تشغيل سحب يدوي الآن')) + '</button>' +
            '<button type="button" class="btn btn-sm" id="dev-cc-sync-reconcile">' + (state.busyAction === 'reconcileSync' ? (isEn ? 'Reconciling...' : 'جارٍ المطابقة...') : (isEn ? 'Reconcile Now' : 'فحص ومطابقة')) + '</button>' +
            '<button type="button" class="btn btn-sm" id="dev-cc-sync-pause">' + (isEn ? 'Pause AutoSync' : 'إيقاف التلقائي مؤقتاً') + '</button>' +
            '<button type="button" class="btn btn-sm" id="dev-cc-sync-resume">' + (isEn ? 'Resume AutoSync' : 'استئناف التلقائي') + '</button>' +
            '<button type="button" class="btn btn-sm btn-danger" id="dev-cc-sync-stop">' + (isEn ? 'Stop Running Sync' : 'إيقاف السحب الحالي') + '</button>' +
          '</div>' +
          '<span class="status-tag ' + statusTagClass(s.workerStatus) + '">' + (isEn ? 'State: ' : 'الحالة: ') + esc(syncLifecycle) + '</span>' +
        '</div>' +
        '<div class="rg-dev-cc-grid">' +
          '<div class="rg-dev-cc-card"><span class="rg-dev-cc-k">' + (isEn ? 'Checkpoint & Mode' : 'نقطة الاستئناف والنمط') + '</span><div class="rg-dev-cc-v">' + esc(String(cp.last_status || s.lastCheckpointStatus || 'idle').toUpperCase()) + ' · ' + esc(syncMode) + '</div><span class="rg-dev-cc-sub">' + (isEn ? 'Run: ' : 'التشغيل: ') + esc(syncRunId) + ' · ' + esc(syncBatchInfo) + '</span></div>' +
          '<div class="rg-dev-cc-card"><span class="rg-dev-cc-k">' + (isEn ? 'Last / Active Run' : 'آخر / تشغيل حالي') + '</span><div class="rg-dev-cc-v">' + esc((activeRun && activeRun.phase) || (lastSync && lastSync.status) || 'idle') + '</div><span class="rg-sync-sub rg-dev-cc-sub">' + (lastSync ? ('+' + Number(lastSync.importedCount || 0) + ' · ~' + Number(lastSync.updatedCount || 0) + ' · ' + (isEn ? 'Skipped: ' : 'متجاهل: ') + Number(s.skippedCount || 0) + ' · ' + (isEn ? 'Dup: ' : 'مكرر: ') + Number(s.duplicateSourceRowsSkipped || 0)) : '-') + '</span></div>' +
          '<div class="rg-dev-cc-card"><span class="rg-dev-cc-k">' + (isEn ? 'Sheets Outbox Queue' : 'طابور Google Sheets Outbox') + '</span><div class="rg-dev-cc-v tabular-nums">P:' + Number(ob.pending || 0) + ' R:' + Number(ob.retry || 0) + ' DL:' + Number(ob.deadLetter || 0) + '</div><span class="rg-dev-cc-sub">' + (isEn ? 'Completed: ' : 'مكتمل: ') + Number(ob.completed || 0) + ' · ' + (isEn ? 'Stale Locked: ' : 'أقفال عالقة: ') + Number(ob.staleLocked || 0) + '</span></div>' +
          '<div class="rg-dev-cc-card"><span class="rg-dev-cc-k">' + (isEn ? 'Consecutive Errors & Missing' : 'الأخطاء والمفقودات') + '</span><div class="rg-dev-cc-v tabular-nums">' + Number(s.consecutiveErrors || 0) + ' / ' + Number(s.missingLocalCount || 0) + '</div><span class="rg-dev-cc-sub">' + esc(redactDisplayText(s.lastError || (s.lockState && s.lockState.locked ? ('Locked by ' + s.lockState.holder) : (isEn ? 'No active lock' : 'لا يوجد قفل متعارض')))) + '</span></div>' +
        '</div>' +
        (Array.isArray(s.failedLogs) && s.failedLogs.length > 0
          ? '<div style="margin-top:6px;"><h4 style="margin:0 0 8px;font-size:13.5px;">' + (isEn ? 'Recent Failed Sync Runs' : 'أحدث عمليات السحب الفاشلة') + '</h4>' +
              '<div class="table-wrap"><table class="data-table"><thead><tr><th>Run ID</th><th>' + (isEn ? 'Time' : 'الوقت') + '</th><th>' + (isEn ? 'Status' : 'الحالة') + '</th><th>' + (isEn ? 'Message' : 'التفاصيل') + '</th></tr></thead><tbody>' +
              s.failedLogs.slice(0, 10).map(function (fl) {
                return '<tr><td class="mono">' + esc(fl.runId || fl.id || '-') + '</td><td class="mono" dir="ltr">' + esc(fmtDateTime(fl.finishedAt || fl.startedAt, ctx)) + '</td><td><span class="status-tag status-danger">' + esc(fl.status || 'failed') + '</span></td><td style="font-size:12px;">' + esc(redactDisplayText(fl.errorSummary || fl.note || '-')) + '</td></tr>';
              }).join('') +
              '</tbody></table></div></div>'
          : '');
    }

    function renderErrorsTab() {
      var list = Array.isArray(state.errorItems) ? state.errorItems : [];
      var cnt = state.errorCounts || {};
      return '<div class="rg-dev-cc-toolbar">' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">' +
            '<select class="select" id="dev-cc-err-status" style="width:auto;">' +
              '<option value="open"' + (state.errorFilters.status === 'open' ? ' selected' : '') + '>' + (isEn ? 'Open' : 'مفتوح') + ' (' + Number(cnt.open || 0) + ')</option>' +
              '<option value="resolved"' + (state.errorFilters.status === 'resolved' ? ' selected' : '') + '>' + (isEn ? 'Resolved' : 'تم الحل') + ' (' + Number(cnt.resolved || 0) + ')</option>' +
              '<option value="all"' + (state.errorFilters.status === 'all' ? ' selected' : '') + '>' + (isEn ? 'All' : 'الكل') + ' (' + Number(cnt.total || 0) + ')</option>' +
            '</select>' +
            '<select class="select" id="dev-cc-err-sev" style="width:auto;">' +
              '<option value="">' + (isEn ? 'All Severities' : 'كل المستويات') + '</option>' +
              '<option value="critical"' + (state.errorFilters.severity === 'critical' ? ' selected' : '') + '>Critical</option>' +
              '<option value="high"' + (state.errorFilters.severity === 'high' ? ' selected' : '') + '>High</option>' +
              '<option value="medium"' + (state.errorFilters.severity === 'medium' ? ' selected' : '') + '>Medium</option>' +
              '<option value="low"' + (state.errorFilters.severity === 'low' ? ' selected' : '') + '>Low</option>' +
            '</select>' +
            '<input type="search" class="input" id="dev-cc-err-search" placeholder="' + (isEn ? 'Search code, module, or message...' : 'بحث بالكود أو الوحدة أو الرسالة...') + '" value="' + esc(state.errorFilters.search) + '" style="min-width:200px;">' +
            '<button type="button" class="btn btn-sm btn-primary" id="dev-cc-err-refresh">' + (state.busyAction === 'errors' ? (isEn ? 'Loading...' : 'جاري التحديث...') : (isEn ? 'Apply' : 'تطبيق')) + '</button>' +
          '</div>' +
          '<span class="meta-inline tabular-nums">' + (isEn ? 'Critical Open: ' : 'أخطاء حرجة مفتوحة: ') + '<strong>' + Number(cnt.criticalOpen || 0) + '</strong></span>' +
        '</div>' +
        (list.length === 0
          ? '<div class="empty-state" style="padding:18px;">' + (isEn ? 'No errors matching the selected filter.' : 'لا توجد أخطاء مسجلة تطابق الفلتر الحالي — النظام مستقر.') + '</div>'
          : '<div class="rg-dev-cc-err-list">' + list.map(function (er) {
              var isRes = er.resolutionStatus === 'resolved';
              var isEditingThis = state.errorNoteTargetId === er.id;
              return '<article class="rg-dev-cc-err-card' + (er.severity === 'critical' ? ' is-critical' : '') + '">' +
                '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
                  '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
                    '<span class="status-tag ' + statusTagClass(er.severity) + '">' + esc(String(er.severity || 'medium').toUpperCase()) + '</span>' +
                    '<span class="status-tag status-info">' + esc(er.category || 'system') + '</span>' +
                    '<span class="mono" dir="ltr" style="font-size:12px;font-weight:700;">' + esc(er.errorCode || er.id) + '</span>' +
                    '<span class="rg-attempt-badge tabular-nums">×' + Number(er.occurrences || 1) + '</span>' +
                    (isRes ? '<span class="status-tag status-success">' + (isEn ? 'RESOLVED' : 'محلول') + '</span>' : '<span class="status-tag status-danger">' + (isEn ? 'OPEN' : 'مفتوح') + '</span>') +
                  '</div>' +
                  '<div style="display:flex;align-items:center;gap:8px;">' +
                    '<span class="meta-inline mono" dir="ltr" style="font-size:11px;">' + (isEn ? 'Last: ' : 'آخر ظهور: ') + esc(fmtDateTime(er.lastSeenAt || er.createdAt, ctx)) + '</span>' +
                    '<button type="button" class="btn btn-sm ' + (isRes ? '' : 'btn-primary') + ' dev-cc-err-toggle-btn" data-err-id="' + esc(er.id) + '" data-mode="' + (isRes ? 'reopen' : 'resolve') + '">' +
                      (isRes ? (isEn ? 'Reopen' : 'إعادة فتح') : (isEn ? 'Resolve' : 'تحديد كمحلول')) +
                    '</button>' +
                  '</div>' +
                '</div>' +
                '<div style="font-size:13px;font-weight:700;">' + esc(er.module || '-') + ' · <span class="mono" dir="ltr" style="font-weight:600;font-size:12px;">' + esc(er.action || '-') + '</span></div>' +
                '<div style="font-size:12.5px;color:var(--text-secondary);overflow-wrap:anywhere;">' + esc(redactDisplayText(er.message || '')) + '</div>' +
                '<div class="rg-dev-cc-err-hint">' +
                  '<div><strong>' + (isEn ? 'Root Cause: ' : 'السبب الجذري: ') + '</strong>' + esc(er.rootCause || '-') + '</div>' +
                  '<div><strong>' + (isEn ? 'Suggested Fix: ' : 'الحل المقترح: ') + '</strong>' + esc(er.suggestedFix || '-') + '</div>' +
                '</div>' +
                (er.resolutionNote ? '<div class="meta-inline">' + (isEn ? 'Note: ' : 'ملاحظة: ') + esc(er.resolutionNote) + (er.resolvedByName ? (' (' + esc(er.resolvedByName) + ')') : '') + '</div>' : '') +
                (isEditingThis
                  ? '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding-top:6px;border-top:1px dashed var(--border-hairline);">' +
                      '<input type="text" class="input" id="dev-cc-err-note-input" placeholder="' + (isEn ? 'Resolution / reopen note (optional)...' : 'ملاحظة الإصلاح أو سبب إعادة الفتح (اختياري)...') + '" value="' + esc(state.errorNoteValue) + '" style="flex:1;min-width:220px;">' +
                      '<button type="button" class="btn btn-sm btn-primary" id="dev-cc-err-note-submit">' + (isEn ? 'Confirm' : 'تأكيد') + '</button>' +
                      '<button type="button" class="btn btn-sm" id="dev-cc-err-note-cancel">' + (isEn ? 'Cancel' : 'إلغاء') + '</button>' +
                    '</div>'
                  : '') +
              '</article>';
            }).join('') + '</div>');
    }

    function renderAuditTab() {
      var list = Array.isArray(state.auditItems) ? state.auditItems : [];
      return '<div class="rg-dev-cc-toolbar">' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">' +
            '<select class="select" id="dev-cc-audit-src" style="width:auto;">' +
              '<option value="">' + (isEn ? 'All Sources' : 'كل المصادر') + '</option>' +
              '<option value="ui"' + (state.auditFilters.operationSource === 'ui' ? ' selected' : '') + '>UI</option>' +
              '<option value="ui_kanban"' + (state.auditFilters.operationSource === 'ui_kanban' ? ' selected' : '') + '>Kanban DnD</option>' +
              '<option value="sync"' + (state.auditFilters.operationSource === 'sync' ? ' selected' : '') + '>Sync</option>' +
              '<option value="dev_control"' + (state.auditFilters.operationSource === 'dev_control' ? ' selected' : '') + '>Dev Control</option>' +
            '</select>' +
            '<input type="search" class="input" id="dev-cc-audit-search" placeholder="' + (isEn ? 'Search user, action, or record...' : 'بحث بالمستخدم أو العملية أو السجل...') + '" value="' + esc(state.auditFilters.search) + '" style="min-width:220px;">' +
            '<button type="button" class="btn btn-sm btn-primary" id="dev-cc-audit-refresh">' + (state.busyAction === 'audit' ? (isEn ? 'Loading...' : 'جاري التحديث...') : (isEn ? 'Apply' : 'تطبيق')) + '</button>' +
          '</div>' +
        '</div>' +
        (list.length === 0
          ? '<div class="empty-state" style="padding:18px;">' + (isEn ? 'No audit entries found.' : 'لا توجد سجلات تدقيق مطابقة.') + '</div>'
          : '<div class="table-wrap"><table class="data-table"><thead><tr>' +
              '<th>' + (isEn ? 'Time' : 'الوقت') + '</th>' +
              '<th>' + (isEn ? 'Actor' : 'المستخدم') + '</th>' +
              '<th>' + (isEn ? 'Action & Target' : 'الإجراء والهدف') + '</th>' +
              '<th>' + (isEn ? 'Changes (Before → After)' : 'التغييرات (قبل ← بعد)') + '</th>' +
              '<th>' + (isEn ? 'Source' : 'المصدر') + '</th>' +
            '</tr></thead><tbody>' +
            list.slice(0, 40).map(function (a) {
              var changesTxt = Array.isArray(a.changes) && a.changes.length
                ? a.changes.map(function (c) {
                    return (c.label || c.field || '') + ': ' + String(c.before ?? '-') + ' ← ' + String(c.after ?? '-');
                  }).join(' | ')
                : (a.details || '-');
              return '<tr>' +
                '<td class="mono" dir="ltr" style="white-space:nowrap;">' + esc(fmtDateTime(a.createdAt, ctx)) + '</td>' +
                '<td><strong>' + esc(a.actorName || '-') + '</strong><div class="meta-inline">' + esc(a.actorRole || '') + '</div></td>' +
                '<td><strong>' + esc(a.action || '') + '</strong><div class="meta-inline mono" dir="ltr">' + esc(a.entityLabel || a.entityType || '') + (a.entityId ? (' · #' + esc(a.entityId)) : '') + '</div></td>' +
                '<td style="max-width:300px;overflow-wrap:anywhere;font-size:12px;">' + esc(redactDisplayText(changesTxt)) + '</td>' +
                '<td><span class="status-tag status-info">' + esc(a.operationSource || 'ui') + '</span></td>' +
              '</tr>';
            }).join('') +
            '</tbody></table></div>');
    }

    function renderDiagnosticsTab() {
      var res = state.diagnosticsResult;
      var checks = (res && Array.isArray(res.checks)) ? res.checks : [];
      return '<div class="rg-dev-cc-toolbar">' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
            '<button type="button" class="btn btn-sm btn-primary dev-cc-diag-run" data-scope="all"' + (state.diagnosticsRunning ? ' disabled' : '') + '>' + (state.diagnosticsRunning ? (isEn ? 'Running...' : 'جاري التشغيل...') : (isEn ? 'Run Full System Check (7 Checks)' : 'تشغيل الفحص الشامل (7 اختبارات)')) + '</button>' +
            '<button type="button" class="btn btn-sm dev-cc-diag-run" data-scope="database"' + (state.diagnosticsRunning ? ' disabled' : '') + '>' + (isEn ? 'DB Test' : 'فحص القاعدة') + '</button>' +
            '<button type="button" class="btn btn-sm dev-cc-diag-run" data-scope="api"' + (state.diagnosticsRunning ? ' disabled' : '') + '>' + (isEn ? 'API Test' : 'فحص API') + '</button>' +
            '<button type="button" class="btn btn-sm dev-cc-diag-run" data-scope="sync"' + (state.diagnosticsRunning ? ' disabled' : '') + '>' + (isEn ? 'Sync Test' : 'فحص المزامنة') + '</button>' +
            '<button type="button" class="btn btn-sm dev-cc-diag-run" data-scope="integrity"' + (state.diagnosticsRunning ? ' disabled' : '') + '>' + (isEn ? 'Integrity Test' : 'فحص التكامل') + '</button>' +
            '<button type="button" class="btn btn-sm dev-cc-diag-run" data-scope="permissions"' + (state.diagnosticsRunning ? ' disabled' : '') + '>' + (isEn ? 'RBAC Test' : 'فحص الصلاحيات') + '</button>' +
            '<button type="button" class="btn btn-sm dev-cc-diag-run" data-scope="ui"' + (state.diagnosticsRunning ? ' disabled' : '') + '>' + (isEn ? 'UI Functionality Test' : 'اختبار الواجهة') + '</button>' +
          '</div>' +
          (res ? '<span class="status-tag ' + statusTagClass(res.overallStatus) + '">' + esc(String(res.overallStatus || 'pass').toUpperCase()) + ' · ' + Number((res.summary && res.summary.passed) || 0) + '/' + Number((res.summary && res.summary.total) || checks.length) + '</span>' : '') +
        '</div>' +
        (checks.length === 0
          ? '<div class="empty-state" style="padding:18px;">' + (isEn ? 'Click "Run Full System Check" to verify Database, API, Sync, Integrity, Permissions, and live UI DOM.' : 'اضغط «تشغيل الفحص الشامل» لاختبار قاعدة البيانات، Rental Gate API، المزامنة، سلامة السجلات، الصلاحيات، ووظائف الواجهة الحية.') + '</div>'
          : '<div class="rg-dev-cc-diag-grid">' + checks.map(function (c) {
              return '<article class="rg-dev-cc-diag-item is-' + esc(c.status || 'pass') + '">' +
                '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">' +
                  '<strong style="font-size:13px;">' + esc(c.title || c.key) + '</strong>' +
                  '<span class="status-tag ' + statusTagClass(c.status) + '">' + esc(String(c.status || 'pass').toUpperCase()) + '</span>' +
                '</div>' +
                '<div style="font-size:12px;color:var(--text-secondary);line-height:1.5;">' + esc(c.summary || '') + '</div>' +
                '<div class="meta-inline mono" dir="ltr">' + Number(c.latencyMs || 0) + ' ms</div>' +
              '</article>';
            }).join('') + '</div>');
    }

    function fmtBytesSize(bytes) {
      var n = Number(bytes || 0);
      if (!isFinite(n) || n <= 0) return '-';
      if (n >= 1024 * 1024) return (Math.round((n / (1024 * 1024)) * 100) / 100) + ' MB';
      return (Math.round((n / 1024) * 10) / 10) + ' KB';
    }

    function updateFsmTone(st) {
      var s = String(st || 'IDLE').toUpperCase();
      if (s === 'COMPLETED' || s === 'CONNECTED' || s === 'SYNCED' || s === 'READY') return 'healthy';
      if (s === 'CHECKING' || s === 'DOWNLOADING' || s === 'VERIFYING' || s === 'APPLYING' || s === 'SYNCING' || s === 'RECONNECTING') return 'syncing';
      if (s === 'FAILED' || s === 'ROLLBACK' || s === 'ERROR' || s === 'DISCONNECTED') return 'critical';
      return 'info';
    }

    function renderUpdateSyncTab(data) {
      var srv = state.updateSyncTelemetry || (data && data.updateSyncTelemetry) || {};
      var ov = (data && data.overview) || {};
      var srvVer = srv.version || ov.version || {};
      var srvCe = srv.changeEvents || {};
      var mgr = root.RGUpdateManager || null;
      var appApi = root.RGApp || null;
      var apiMod = root.RGApi || null;
      var clientSummary = (appApi && typeof appApi.getSyncStatusSummary === 'function')
        ? appApi.getSyncStatusSummary()
        : ((mgr && typeof mgr.getStatus === 'function') ? mgr.getStatus() : {});
      var uFsm = (mgr && typeof mgr.getFsmState === 'function')
        ? mgr.getFsmState()
        : (clientSummary.updateFsm || { state: 'IDLE', downloadPct: 0 });
      var rFsm = (appApi && typeof appApi.getRealtimeFsmState === 'function')
        ? appApi.getRealtimeFsmState()
        : (clientSummary.realtimeFsm || { state: clientSummary.sseConnected ? 'CONNECTED' : 'RECONNECTING' });
      var manifest = (mgr && typeof mgr.getManifest === 'function' && mgr.getManifest()) || clientSummary.manifest || srvVer || {};
      var curVer = String(clientSummary.currentVersion || root.__RG_BUILD_VERSION__ || srvVer.currentVersion || 'dev');
      var latestVer = String(manifest.latestVersion || manifest.version || clientSummary.lastCheckedRemoteVersion || srvVer.latestVersion || curVer);
      var minSupVer = String(manifest.minSupportedVersion || srvVer.minSupportedVersion || '-');
      var bundleSizeLabel = fmtBytesSize(manifest.bundleSizeBytes || srvVer.bundleSizeBytes || 0);
      var hashStr = String(manifest.integrityHash || srvVer.integrityHash || uFsm.integrityHash || '');
      var hashPreview = hashStr ? (hashStr.slice(0, 16) + '...') : (isEn ? 'N/A (dev mode)' : 'غير متاح (وضع التطوير)');
      var dlPct = Math.max(0, Math.min(100, Number(uFsm.downloadPct || 0)));
      var deferList = Array.isArray(uFsm.deferReasons) ? uFsm.deferReasons : [];
      var clientSeq = Math.max(Number(rFsm.lastSeq || 0), Number(clientSummary.lastSseSeq || 0), (apiMod && apiMod.getDeltaCursor ? Number(apiMod.getDeltaCursor() || 0) : 0));
      var serverLatestSeq = Number(srvCe.latestSeq || rFsm.latestServerSeq || 0);
      var seqLag = Math.max(0, serverLatestSeq - clientSeq);
      var deltaCounts = (apiMod && typeof apiMod.getLastDeltaSyncCounts === 'function') ? apiMod.getLastDeltaSyncCounts() : null;
      var recentDiag = (appApi && typeof appApi.getSyncDiagnostics === 'function') ? appApi.getSyncDiagnostics().slice(0, 8) : [];
      var recentFailures = Array.isArray(srvCe.recentFailures) ? srvCe.recentFailures : [];

      return '<div class="rg-dev-cc-toolbar">' +
          '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
            '<button type="button" class="btn btn-sm btn-primary" id="dev-cc-us-check"' + (state.busyAction === 'us_check' ? ' disabled' : '') + '>' + (state.busyAction === 'us_check' ? (isEn ? 'Checking...' : 'جارٍ الفحص...') : (isEn ? 'Check Update Now' : 'فحص التحديث الآن')) + '</button>' +
            '<button type="button" class="btn btn-sm" id="dev-cc-us-apply"' + (state.busyAction === 'us_apply' ? ' disabled' : '') + '>' + (isEn ? 'Apply Safe Update' : 'تطبيق التحديث الآمن') + '</button>' +
            '<button type="button" class="btn btn-sm" id="dev-cc-us-delta"' + (state.busyAction === 'us_delta' ? ' disabled' : '') + '>' + (isEn ? 'Run Delta Sync Now' : 'مزامنة دلتا فورية') + '</button>' +
            '<button type="button" class="btn btn-sm" id="dev-cc-us-refresh"' + (state.busyAction === 'update_sync' ? ' disabled' : '') + '>' + (state.busyAction === 'update_sync' ? (isEn ? 'Refreshing...' : 'جاري التحديث...') : (isEn ? 'Refresh Telemetry' : 'تحديث القياسات')) + '</button>' +
          '</div>' +
          '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
            '<span class="status-tag ' + statusTagClass(updateFsmTone(uFsm.state)) + '">' + (isEn ? 'Update: ' : 'التحديث: ') + esc(String(uFsm.state || 'IDLE')) + '</span>' +
            '<span class="status-tag ' + statusTagClass(updateFsmTone(rFsm.state)) + '">' + (isEn ? 'Sync: ' : 'المزامنة: ') + esc(String(rFsm.state || 'CONNECTED')) + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="rg-dev-cc-grid">' +
          '<div class="rg-dev-cc-card">' +
            '<span class="rg-dev-cc-k">' + (isEn ? 'Version Manifest & SHA-256' : 'بيان الإصدار والتحقق الرقمي') + '</span>' +
            '<div class="rg-dev-cc-v mono" dir="ltr">' + esc(curVer) + ' → ' + esc(latestVer) + '</div>' +
            '<span class="rg-dev-cc-sub">' + (isEn ? 'Min Supported: ' : 'أقل إصدار مدعوم: ') + '<span class="mono">' + esc(minSupVer) + '</span> · ' + (isEn ? 'Size: ' : 'الحجم: ') + esc(bundleSizeLabel) + '</span>' +
            '<span class="rg-dev-cc-sub mono" dir="ltr">SHA-256: ' + esc(hashPreview) + '</span>' +
          '</div>' +
          '<div class="rg-dev-cc-card">' +
            '<span class="rg-dev-cc-k">' + (isEn ? 'Silent Update Lifecycle (9-State)' : 'دورة التحديث الصامت (9 حالات)') + '</span>' +
            '<div><span class="status-tag ' + statusTagClass(updateFsmTone(uFsm.state)) + '">' + esc(String(uFsm.state || 'IDLE')) + '</span> · <span class="mono tabular-nums">' + dlPct + '%</span></div>' +
            '<div style="height:6px;background:var(--surface-muted,#e2e8f0);border-radius:999px;overflow:hidden;margin:6px 0;">' +
              '<div style="height:100%;width:' + dlPct + '%;background:var(--primary,#7c1d3d);transition:width .25s ease;"></div>' +
            '</div>' +
            '<span class="rg-dev-cc-sub">' +
              (uFsm.integrityVerified ? (isEn ? 'Checksum Verified' : 'تم التحقق من السلامة') : (isEn ? 'Awaiting Verification' : 'بانتظار التحقق')) +
              (deferList.length ? (' · ' + (isEn ? 'Deferred: ' : 'مؤجل: ') + esc(deferList.join(', '))) : '') +
              (uFsm.rollbackReason ? (' · Rollback: ' + esc(uFsm.rollbackReason)) : '') +
            '</span>' +
          '</div>' +
          '<div class="rg-dev-cc-card">' +
            '<span class="rg-dev-cc-k">' + (isEn ? 'Realtime Transport & Latency' : 'قناة البث اللحظي وزمن الاستجابة') + '</span>' +
            '<div><span class="status-tag ' + statusTagClass(updateFsmTone(rFsm.state)) + '">' + esc(String(rFsm.state || 'CONNECTED')) + '</span> · <span class="mono">' + (clientSummary.sseConnected ? 'SSE' : 'Polling') + '</span></div>' +
            '<span class="rg-dev-cc-sub tabular-nums">' +
              (isEn ? 'SSE Latency: ' : 'زمن البث: ') + Number(clientSummary.lastSseLatencyMs || rFsm.lastLatencyMs || 0) + ' ms (avg ' + Number(clientSummary.avgSseLatencyMs || rFsm.avgLatencyMs || 0) + ' ms)' +
              ' · Delta: ' + Number(clientSummary.lastDeltaDurationMs || rFsm.lastSyncDurationMs || 0) + ' ms' +
              ' · DB: ' + Number(srv.dbLatencyMs || ov.dbLatencyMs || 0) + ' ms' +
            '</span>' +
          '</div>' +
          '<div class="rg-dev-cc-card">' +
            '<span class="rg-dev-cc-k">' + (isEn ? 'Delta Cursor & Event Ledger' : 'مؤشر دلتا وسجل الأحداث') + '</span>' +
            '<div class="rg-dev-cc-v tabular-nums">Seq #' + clientSeq + ' / #' + serverLatestSeq + (seqLag > 0 ? (' (Lag ' + seqLag + ')') : '') + '</div>' +
            '<span class="rg-dev-cc-sub tabular-nums">' +
              (isEn ? 'Pending: ' : 'قيد التسليم: ') + Number(srvCe.pendingEvents || 0) +
              ' · ' + (isEn ? 'Failed: ' : 'فاشل: ') + Number(srvCe.failedEvents || clientSummary.failedEventsCount || 0) +
              ' · ' + (isEn ? 'Processed: ' : 'معالج: ') + Number(clientSummary.processedEventsCount || 0) +
              ' · ' + (isEn ? 'Queue: ' : 'طابور الأوفلاين: ') + Number(clientSummary.offlineQueueCount || 0) +
            '</span>' +
          '</div>' +
        '</div>' +
        (deltaCounts
          ? '<div style="margin-top:8px;">' +
              '<h4 style="margin:0 0 8px;font-size:13.5px;">' + (isEn ? 'Last 13-Module Delta Sync Summary' : 'ملخص آخر مزامنة دلتا للوحدات (13 وحدة)') + '</h4>' +
              '<div class="meta-inline tabular-nums" style="padding:10px 12px;border:1px solid var(--border-hairline);border-radius:10px;">' +
                'Reservations: <strong>' + Number(deltaCounts.reservations || 0) + '</strong> · ' +
                'FollowUps: <strong>' + Number(deltaCounts.followUps || 0) + '</strong> · ' +
                'Problems: <strong>' + Number(deltaCounts.problems || 0) + '</strong> · ' +
                'Customers: <strong>' + Number(deltaCounts.customers || 0) + '</strong> · ' +
                'CustomerNotes: <strong>' + Number(deltaCounts.customerNotes || 0) + '</strong> · ' +
                'FollowUpHistory: <strong>' + Number(deltaCounts.followUpHistory || 0) + '</strong> · ' +
                'ProblemUpdates: <strong>' + Number(deltaCounts.problemUpdates || 0) + '</strong> · ' +
                'Extensions: <strong>' + Number(deltaCounts.extensions || 0) + '</strong> · ' +
                'ActivityLogs: <strong>' + Number(deltaCounts.activityLogs || 0) + '</strong> · ' +
                'ChangeEvents: <strong>' + Number(deltaCounts.events || 0) + '</strong>' +
              '</div>' +
            '</div>'
          : '') +
        (recentFailures.length > 0
          ? '<div style="margin-top:10px;"><h4 style="margin:0 0 8px;font-size:13.5px;">' + (isEn ? 'Failed Change Events (Server)' : 'أحداث التغيير الفاشلة على الخادم') + '</h4>' +
              '<div class="table-wrap"><table class="data-table"><thead><tr><th>Seq</th><th>Entity</th><th>Status</th><th>Error</th><th>Time</th></tr></thead><tbody>' +
              recentFailures.map(function (fe) {
                return '<tr><td class="mono">#' + Number(fe.seq || 0) + '</td><td class="mono">' + esc(fe.entityType || '-') + ' (' + esc(fe.entityId || '-') + ')</td><td><span class="status-tag status-danger">' + esc(fe.deliveryStatus || 'failed') + '</span></td><td style="font-size:12px;">' + esc(redactDisplayText(fe.errorMessage || '-')) + '</td><td class="mono" dir="ltr">' + esc(fmtDateTime(fe.createdAt, ctx)) + '</td></tr>';
              }).join('') +
              '</tbody></table></div></div>'
          : '') +
        (recentDiag.length > 0
          ? '<div style="margin-top:10px;"><h4 style="margin:0 0 8px;font-size:13.5px;">' + (isEn ? 'Live Client Update & Sync Stream' : 'السجل اللحظي لأحداث التحديث والمزامنة') + '</h4>' +
              '<div class="table-wrap"><table class="data-table"><thead><tr><th>' + (isEn ? 'Time' : 'الوقت') + '</th><th>Kind</th><th>Level</th><th>' + (isEn ? 'Event' : 'الحدث') + '</th></tr></thead><tbody>' +
              recentDiag.map(function (lg) {
                return '<tr><td class="mono" dir="ltr" style="white-space:nowrap;">' + esc(fmtDateTime(lg.time, ctx)) + '</td><td class="mono">' + esc(lg.kind || 'sync') + '</td><td><span class="status-tag ' + statusTagClass(lg.level === 'error' ? 'critical' : (lg.level === 'warn' ? 'warn' : 'healthy')) + '">' + esc(lg.level || 'info') + '</span></td><td style="font-size:12px;">' + esc(lg.message || '') + (lg.detail ? (' <span class="mono" style="opacity:0.75;">(' + esc(redactDisplayText(lg.detail)) + ')</span>') : '') + '</td></tr>';
              }).join('') +
              '</tbody></table></div></div>'
          : '');
    }

    function renderUi() {
      var tabBody = '';
      if (state.loading && !state.overviewData) {
        tabBody = '<div class="rg-skeleton-table-rows"><div class="rg-skeleton-row"></div><div class="rg-skeleton-row"></div><div class="rg-skeleton-row"></div></div>';
      } else if (state.errorMsg && !state.overviewData) {
        tabBody = '<div class="rg-error-banner" role="alert"><div class="rg-error-banner-body"><div class="rg-error-banner-title">' + (isEn ? 'Control Center Load Failed' : 'تعذر تحميل مركز تحكم المطور') + '</div><div class="rg-error-banner-msg">' + esc(state.errorMsg) + '</div></div><button type="button" class="btn btn-sm btn-primary" id="dev-cc-retry-load">' + (isEn ? 'Retry' : 'إعادة المحاولة') + '</button></div>';
      } else {
        switch (state.activeTab) {
          case 'update_sync':
            tabBody = renderUpdateSyncTab(state.overviewData);
            break;
          case 'requests':
            tabBody = renderRequestsTab(state.overviewData);
            break;
          case 'database':
            tabBody = renderDatabaseTab(state.overviewData);
            break;
          case 'sync':
            tabBody = renderSyncTab(state.overviewData);
            break;
          case 'errors':
            tabBody = renderErrorsTab();
            break;
          case 'audit':
            tabBody = renderAuditTab();
            break;
          case 'diagnostics':
            tabBody = renderDiagnosticsTab();
            break;
          case 'overview':
          default:
            tabBody = renderOverviewTab(state.overviewData);
            break;
        }
      }

      hostEl.innerHTML =
        '<div class="rg-dev-cc-shell">' +
          '<div class="rg-dev-cc-head">' +
            '<div class="rg-dev-cc-tabs" role="tablist">' +
              TABS.map(function (tb) {
                var badge = '';
                if (tb.key === 'errors' && Number(state.errorCounts.open || 0) > 0) {
                  badge = ' <span class="rg-attempt-badge tabular-nums">' + Number(state.errorCounts.open) + '</span>';
                }
                return '<button type="button" role="tab" class="rg-dev-cc-tab' + (state.activeTab === tb.key ? ' active' : '') + '" data-dev-cc-tab="' + tb.key + '" aria-selected="' + (state.activeTab === tb.key ? 'true' : 'false') + '">' +
                  esc(isEn ? tb.en : tb.ar) + badge +
                '</button>';
              }).join('') +
            '</div>' +
            '<button type="button" class="btn btn-sm" id="dev-cc-refresh-all"' + (state.loading ? ' disabled' : '') + '>' +
              (state.loading ? (isEn ? 'Refreshing...' : 'جاري التحديث...') : (isEn ? 'Refresh All' : 'تحديث الكل')) +
            '</button>' +
          '</div>' +
          '<div class="rg-dev-cc-body">' + tabBody + '</div>' +
        '</div>';

      bindHandlers();
    }

    function bindHandlers() {
      hostEl.querySelectorAll('[data-dev-cc-tab]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          state.activeTab = btn.getAttribute('data-dev-cc-tab') || 'overview';
          renderUi();
          if (state.activeTab === 'update_sync' && !state.updateSyncTelemetry) {
            refreshUpdateSyncTelemetry();
          }
        });
      });

      var usCheckBtn = document.getElementById('dev-cc-us-check');
      var usApplyBtn = document.getElementById('dev-cc-us-apply');
      var usDeltaBtn = document.getElementById('dev-cc-us-delta');
      var usRefreshBtn = document.getElementById('dev-cc-us-refresh');
      if (usCheckBtn) {
        usCheckBtn.addEventListener('click', async function () {
          state.busyAction = 'us_check';
          renderUi();
          try {
            if (root.RGUpdateManager && typeof root.RGUpdateManager.checkForUpdates === 'function') {
              await root.RGUpdateManager.checkForUpdates({ manual: true, trigger: 'dev_control_center' });
            }
          } finally {
            state.busyAction = '';
            if (hostEl.isConnected) renderUi();
          }
        });
      }
      if (usApplyBtn) {
        usApplyBtn.addEventListener('click', async function () {
          state.busyAction = 'us_apply';
          renderUi();
          try {
            if (root.RGUpdateManager && typeof root.RGUpdateManager.applyPendingUpdate === 'function') {
              await root.RGUpdateManager.applyPendingUpdate();
            }
          } finally {
            state.busyAction = '';
            if (hostEl.isConnected) renderUi();
          }
        });
      }
      if (usDeltaBtn) {
        usDeltaBtn.addEventListener('click', async function () {
          state.busyAction = 'us_delta';
          renderUi();
          try {
            if (root.RGApp && typeof root.RGApp.runDeltaSync === 'function') {
              await root.RGApp.runDeltaSync();
            }
          } finally {
            state.busyAction = '';
            if (hostEl.isConnected) renderUi();
          }
        });
      }
      if (usRefreshBtn) usRefreshBtn.addEventListener('click', refreshUpdateSyncTelemetry);

      var refreshAllBtn = document.getElementById('dev-cc-refresh-all');
      if (refreshAllBtn) refreshAllBtn.addEventListener('click', loadControlCenter);

      var retryLoadBtn = document.getElementById('dev-cc-retry-load');
      if (retryLoadBtn) retryLoadBtn.addEventListener('click', loadControlCenter);

      var reqDir = document.getElementById('dev-cc-req-dir');
      var reqStatus = document.getElementById('dev-cc-req-status');
      var reqSearch = document.getElementById('dev-cc-req-search');
      var reqRefresh = document.getElementById('dev-cc-req-refresh');
      if (reqDir) reqDir.addEventListener('change', function () { state.requestFilters.direction = reqDir.value; refreshRequestsOnly(); });
      if (reqStatus) reqStatus.addEventListener('change', function () { state.requestFilters.statusGroup = reqStatus.value; refreshRequestsOnly(); });
      if (reqSearch) reqSearch.addEventListener('input', function () { state.requestFilters.search = reqSearch.value; });
      if (reqRefresh) reqRefresh.addEventListener('click', refreshRequestsOnly);

      var syncPullBtn = document.getElementById('dev-cc-sync-pull');
      var syncReconcileBtn = document.getElementById('dev-cc-sync-reconcile');
      var syncPauseBtn = document.getElementById('dev-cc-sync-pause');
      var syncResumeBtn = document.getElementById('dev-cc-sync-resume');
      var syncStopBtn = document.getElementById('dev-cc-sync-stop');
      if (syncPullBtn) {
        if (root.RGSyncState && typeof root.RGSyncState.updateAllPullButtons === 'function') {
          root.RGSyncState.updateAllPullButtons();
        }
        syncPullBtn.addEventListener('click', function () { executeSyncControl('syncRentalGate'); });
      }
      if (syncReconcileBtn) syncReconcileBtn.addEventListener('click', function () { executeSyncControl('reconcileSync'); });
      if (syncPauseBtn) syncPauseBtn.addEventListener('click', function () { executeSyncControl('pauseAutoSync'); });
      if (syncResumeBtn) syncResumeBtn.addEventListener('click', function () { executeSyncControl('resumeAutoSync'); });
      if (syncStopBtn) syncStopBtn.addEventListener('click', function () { executeSyncControl('stopCurrentSync'); });

      var errSt = document.getElementById('dev-cc-err-status');
      var errSev = document.getElementById('dev-cc-err-sev');
      var errSearch = document.getElementById('dev-cc-err-search');
      var errRefresh = document.getElementById('dev-cc-err-refresh');
      if (errSt) errSt.addEventListener('change', function () { state.errorFilters.status = errSt.value; refreshErrorsOnly(); });
      if (errSev) errSev.addEventListener('change', function () { state.errorFilters.severity = errSev.value; refreshErrorsOnly(); });
      if (errSearch) errSearch.addEventListener('input', function () { state.errorFilters.search = errSearch.value; });
      if (errRefresh) errRefresh.addEventListener('click', refreshErrorsOnly);

      hostEl.querySelectorAll('.dev-cc-err-toggle-btn').forEach(function (btn) {
        btn.addEventListener('click', function () {
          state.errorNoteTargetId = btn.getAttribute('data-err-id') || '';
          state.errorNoteMode = btn.getAttribute('data-mode') || 'resolve';
          state.errorNoteValue = '';
          renderUi();
        });
      });

      var errNoteInput = document.getElementById('dev-cc-err-note-input');
      var errNoteSubmit = document.getElementById('dev-cc-err-note-submit');
      var errNoteCancel = document.getElementById('dev-cc-err-note-cancel');
      if (errNoteInput) errNoteInput.addEventListener('input', function () { state.errorNoteValue = errNoteInput.value; });
      if (errNoteSubmit) errNoteSubmit.addEventListener('click', submitErrorResolution);
      if (errNoteCancel) errNoteCancel.addEventListener('click', function () {
        state.errorNoteTargetId = '';
        state.errorNoteValue = '';
        renderUi();
      });

      var auditSrc = document.getElementById('dev-cc-audit-src');
      var auditSearch = document.getElementById('dev-cc-audit-search');
      var auditRefresh = document.getElementById('dev-cc-audit-refresh');
      if (auditSrc) auditSrc.addEventListener('change', function () { state.auditFilters.operationSource = auditSrc.value; refreshAuditOnly(); });
      if (auditSearch) auditSearch.addEventListener('input', function () { state.auditFilters.search = auditSearch.value; });
      if (auditRefresh) auditRefresh.addEventListener('click', refreshAuditOnly);

      hostEl.querySelectorAll('.dev-cc-diag-run').forEach(function (btn) {
        btn.addEventListener('click', function () {
          runDiagnostics(btn.getAttribute('data-scope') || 'all');
        });
      });
    }

    var onLiveEvent = function () {
      if (!hostEl.isConnected) {
        document.removeEventListener('rg:updatestatechange', onLiveEvent);
        document.removeEventListener('rg:syncstatechange', onLiveEvent);
        document.removeEventListener('rg:deltasync', onLiveEvent);
        return;
      }
      if (state.activeTab === 'update_sync' && !state.busyAction) {
        renderUi();
      }
    };
    document.addEventListener('rg:updatestatechange', onLiveEvent);
    document.addEventListener('rg:syncstatechange', onLiveEvent);
    document.addEventListener('rg:deltasync', onLiveEvent);

    renderUi();
    loadControlCenter();
  }

  root.RGDevControlCenter = {
    mount: mount,
    runClientUiFunctionalityCheck: runClientUiFunctionalityCheck
  };
}(window));
