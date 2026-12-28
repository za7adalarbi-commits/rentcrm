/* ZEYAD Personal Operations Center — Live Monitoring Screen & Customizable Mini Screen */
(function (root) {
  'use strict';

  var activeTimer = null;
  var clockTimer = null;
  var pipTimer = null;
  var pipClockTimer = null;
  var pipEl = null;
  var pipCtx = {};
  var pipData = null;
  var pipLoading = false;
  var pipError = '';
  var pipSettingsOpen = false;
  var pipPrefsLoadedFromServer = false;
  var pipStateKey = 'zeyad_mon_pip_state';
  var pipCacheKey = 'zeyad_mon_latest_snapshot_v2';
  var currentRefreshSec = 30;
  var currentTab = 'overdue';

  var WIDGET_DEFS = [
    { id: 'clock', labelAr: 'الساعة والتاريخ', labelEn: 'Clock & Date', defaultVisible: true, defaultSize: 'compact' },
    { id: 'overdue', labelAr: 'المتأخرة عن الإرجاع', labelEn: 'Overdue Returns', defaultVisible: true, defaultSize: 'expanded' },
    { id: 'expiring', labelAr: 'تنتهي اليوم', labelEn: 'Expiring Today', defaultVisible: true, defaultSize: 'compact' },
    { id: 'active_count', labelAr: 'الحجوزات النشطة', labelEn: 'Active Bookings', defaultVisible: true, defaultSize: 'compact' },
    { id: 'followups', labelAr: 'المتابعات المستحقة', labelEn: 'Due Follow-ups', defaultVisible: true, defaultSize: 'compact' },
    { id: 'problems', labelAr: 'المشكلات المفتوحة', labelEn: 'Open Problems', defaultVisible: true, defaultSize: 'compact' },
    { id: 'sync', labelAr: 'حالة المزامنة', labelEn: 'Sync Status', defaultVisible: true, defaultSize: 'compact' },
    { id: 'api', labelAr: 'حالة Rental Gate API', labelEn: 'API Status', defaultVisible: true, defaultSize: 'compact' },
    { id: 'myday', labelAr: 'مهام يومي', labelEn: 'My Day Tasks', defaultVisible: false, defaultSize: 'expanded' },
    { id: 'notifications', labelAr: 'آخر الإشعارات', labelEn: 'Notifications', defaultVisible: false, defaultSize: 'expanded' },
    { id: 'shortcuts', labelAr: 'اختصارات سريعة', labelEn: 'Quick Shortcuts', defaultVisible: true, defaultSize: 'compact' },
    { id: 'ai', labelAr: 'اختصار المساعد الذكي', labelEn: 'AI Shortcut', defaultVisible: false, defaultSize: 'compact' }
  ];

  var DEFAULT_WIDGET_IDS = WIDGET_DEFS.map(function (w) { return w.id; });

  function getDefaultMiniConfig() {
    var hidden = {};
    var sizes = {};
    WIDGET_DEFS.forEach(function (w) {
      if (!w.defaultVisible) hidden[w.id] = true;
      sizes[w.id] = w.defaultSize;
    });
    return {
      order: DEFAULT_WIDGET_IDS.slice(),
      hidden: hidden,
      sizes: sizes,
      fontSize: 'md', // sm | md | lg
      density: 'comfortable', // compact | comfortable
      surface: 'glass', // glass | solid
      dock: 'bottom-start', // bottom-start | bottom-end | top-start | top-end
      refreshSec: 30
    };
  }

  function normalizeMiniConfig(raw) {
    var def = getDefaultMiniConfig();
    if (!raw || typeof raw !== 'object') return def;

    var seen = {};
    var order = [];
    if (Array.isArray(raw.order)) {
      raw.order.forEach(function (id) {
        if (typeof id === 'string' && DEFAULT_WIDGET_IDS.indexOf(id) !== -1 && !seen[id]) {
          seen[id] = true;
          order.push(id);
        }
      });
    }
    DEFAULT_WIDGET_IDS.forEach(function (id) {
      if (!seen[id]) order.push(id);
    });

    var hidden = {};
    if (raw.hidden && typeof raw.hidden === 'object') {
      DEFAULT_WIDGET_IDS.forEach(function (id) {
        if (raw.hidden[id] === true) hidden[id] = true;
      });
    } else {
      hidden = def.hidden;
    }

    var sizes = {};
    DEFAULT_WIDGET_IDS.forEach(function (id) {
      var candidate = raw.sizes && raw.sizes[id];
      if (candidate === 'compact' || candidate === 'expanded') sizes[id] = candidate;
      else sizes[id] = def.sizes[id];
    });

    var fontSize = (raw.fontSize === 'sm' || raw.fontSize === 'md' || raw.fontSize === 'lg') ? raw.fontSize : 'md';
    var density = (raw.density === 'compact' || raw.density === 'comfortable') ? raw.density : 'comfortable';
    var surface = (raw.surface === 'glass' || raw.surface === 'solid') ? raw.surface : 'glass';
    var validDocks = ['bottom-start', 'bottom-end', 'top-start', 'top-end'];
    var dock = validDocks.indexOf(raw.dock) !== -1 ? raw.dock : 'bottom-start';
    var refreshSec = (typeof raw.refreshSec === 'number' && isFinite(raw.refreshSec) && raw.refreshSec >= 0) ? Math.min(600, Math.round(raw.refreshSec)) : 30;

    return {
      order: order,
      hidden: hidden,
      sizes: sizes,
      fontSize: fontSize,
      density: density,
      surface: surface,
      dock: dock,
      refreshSec: refreshSec
    };
  }

  var pipState = {
    open: false,
    minimized: false,
    tab: 'board', // board | overdue | today | problems | sync
    refreshSec: 30,
    left: null,
    top: null,
    miniScreen: getDefaultMiniConfig()
  };

  function invokeApi(apiObj, action, payload) {
    var target = apiObj || root.RGApi;
    if (target && typeof target.call === 'function') {
      return Promise.resolve().then(function () { return target.call(action, payload || {}); });
    }
    if (target && typeof target.callApi === 'function') {
      return Promise.resolve().then(function () { return target.callApi(action, payload || {}); });
    }
    if (root.RGApi && typeof root.RGApi.callApi === 'function') {
      return Promise.resolve().then(function () { return root.RGApi.callApi(action, payload || {}); });
    }
    return Promise.reject(new Error('واجهة الاتصال بالخادم غير متاحة حالياً.'));
  }

  function loadSnapshotCache() {
    try {
      var raw = localStorage.getItem(pipCacheKey);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object' && parsed.counts) ? parsed : null;
    } catch (_e) {
      return null;
    }
  }

  function saveSnapshotCache(data) {
    try {
      if (data && typeof data === 'object' && data.counts) {
        localStorage.setItem(pipCacheKey, JSON.stringify(data));
      }
    } catch (_e) {}
  }

  function loadPipState() {
    try {
      var raw = localStorage.getItem(pipStateKey);
      if (!raw) return;
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.open === 'boolean') pipState.open = parsed.open;
        if (typeof parsed.minimized === 'boolean') pipState.minimized = parsed.minimized;
        if (typeof parsed.tab === 'string' && parsed.tab) pipState.tab = parsed.tab;
        if (typeof parsed.refreshSec === 'number' && parsed.refreshSec >= 0) pipState.refreshSec = parsed.refreshSec;
        if (typeof parsed.left === 'number' && isFinite(parsed.left)) pipState.left = parsed.left;
        if (typeof parsed.top === 'number' && isFinite(parsed.top)) pipState.top = parsed.top;
        if (parsed.miniScreen) {
          pipState.miniScreen = normalizeMiniConfig(parsed.miniScreen);
          pipState.refreshSec = pipState.miniScreen.refreshSec;
        }
      }
    } catch (_e) {}
  }

  function savePipState(syncServer) {
    try {
      pipState.miniScreen.refreshSec = pipState.refreshSec;
      localStorage.setItem(pipStateKey, JSON.stringify(pipState));
    } catch (_e) {}
    if (syncServer) {
      invokeApi(pipCtx && pipCtx.api, 'saveUserWorkspacePrefs', {
        monitoring: { miniScreen: pipState.miniScreen }
      }).catch(function () {});
    }
  }

  function loadServerMiniPrefs() {
    if (pipPrefsLoadedFromServer) return;
    pipPrefsLoadedFromServer = true;
    invokeApi(pipCtx && pipCtx.api, 'getUserWorkspacePrefs', {}).then(function (resp) {
      var payload = (resp && resp.data) || resp || {};
      var ms = payload && payload.monitoring && payload.monitoring.miniScreen;
      if (ms && typeof ms === 'object') {
        pipState.miniScreen = normalizeMiniConfig(ms);
        pipState.refreshSec = pipState.miniScreen.refreshSec;
        savePipState(false);
        if (pipState.open) {
          renderMiniPopout();
          schedulePipTimers();
        }
      }
    }).catch(function () {});
  }

  function clampPipPosition(left, top, el) {
    var vw = (typeof window !== 'undefined' && window.innerWidth) || 1280;
    var vh = (typeof window !== 'undefined' && window.innerHeight) || 800;
    var w = (el && el.offsetWidth) || 380;
    var h = (el && el.offsetHeight) || 140;
    var maxL = Math.max(8, vw - w - 8);
    var maxT = Math.max(8, vh - Math.min(h, 64) - 8);
    return {
      left: Math.min(maxL, Math.max(8, Math.round(left))),
      top: Math.min(maxT, Math.max(8, Math.round(top)))
    };
  }

  function stopPipTimers() {
    if (pipTimer) {
      clearInterval(pipTimer);
      pipTimer = null;
    }
    if (pipClockTimer) {
      clearInterval(pipClockTimer);
      pipClockTimer = null;
    }
  }

  function esc(val) {
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatRiyadhClock(nowDate) {
    try {
      var timeStr = new Intl.DateTimeFormat('ar-SA', {
        timeZone: 'Asia/Riyadh',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true
      }).format(nowDate);
      var dateStr = new Intl.DateTimeFormat('ar-SA', {
        timeZone: 'Asia/Riyadh',
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      }).format(nowDate);
      return { time: timeStr, date: dateStr };
    } catch (_err) {
      return { time: nowDate.toLocaleTimeString(), date: nowDate.toLocaleDateString() };
    }
  }

  function formatTs(ts) {
    if (!ts) return '—';
    try {
      var d = new Date(ts);
      if (isNaN(d.getTime())) return String(ts);
      return new Intl.DateTimeFormat('ar-SA', {
        timeZone: 'Asia/Riyadh',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      }).format(d);
    } catch (_e) {
      return String(ts);
    }
  }

  function apiStatusLabel(sync, isAr) {
    sync = sync || {};
    var st = sync.apiStatus || (sync.apiConfigured ? 'configured' : 'missing_token');
    if (st === 'configured') return { text: isAr ? 'متصل' : 'Connected', cls: 'is-success' };
    if (st === 'token_expired') return { text: isAr ? 'انتهت صلاحية التوكن' : 'Token Expired', cls: 'is-danger' };
    if (st === 'invalid_token') return { text: isAr ? 'صيغة التوكن غير صالحة' : 'Invalid Token', cls: 'is-danger' };
    if (st === 'auth_error') return { text: isAr ? 'توكن منتهي (401)' : 'Auth Error (401)', cls: 'is-danger' };
    if (st === 'degraded') return { text: isAr ? 'أخطاء متكررة' : 'Degraded', cls: 'is-warning' };
    return { text: isAr ? 'التوكن غير مضبوط' : 'Token Missing', cls: 'is-danger' };
  }

  function stopTimers() {
    if (activeTimer) {
      clearInterval(activeTimer);
      activeTimer = null;
    }
    if (clockTimer) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
  }

  function renderReservationsTable(items, emptyText, isAr) {
    var list = Array.isArray(items) ? items : [];
    if (!list.length) {
      return '<div class="zeyad-mon-empty">' + esc(emptyText) + '</div>';
    }
    var rowsHtml = list.map(function (item) {
      var numRaw = String(item.reservationNumber || item.id || '—');
      var num = esc(numRaw);
      var customer = esc(item.customerName || '—');
      var company = esc(item.companyName || '—');
      var dateLabel = esc([item.endDate || item.startDate || '', item.endTime || ''].filter(Boolean).join(' ') || '—');
      var badgeText = esc(item.interventionReason || item.overdueLabel || item.status || '—');
      var sevClass = (item.overdueLabel || item.hasProblem) ? 'is-danger' : (item.missingFields ? 'is-warning' : 'is-info');
      return (
        '<tr>' +
          '<td><button type="button" class="zeyad-mon-res-link" data-open-res="' + esc(item.id || '') + '" data-res-num="' + num + '">#' + num + '</button></td>' +
          '<td>' + customer + '</td>' +
          '<td>' + company + '</td>' +
          '<td dir="ltr" style="text-align:right">' + dateLabel + '</td>' +
          '<td><span class="zeyad-mon-tag ' + sevClass + '">' + badgeText + '</span></td>' +
          '<td><button type="button" class="btn btn-xs zeyad-mon-quick-fu" data-quick-draft-res="' + num + '" data-quick-draft-cust="' + customer + '">' + (isAr ? 'متابعة' : 'Follow-up') + '</button></td>' +
        '</tr>'
      );
    }).join('');
    return (
      '<div class="table-wrap zeyad-mon-table-wrap">' +
        '<table class="data-table zeyad-mon-table">' +
          '<thead><tr>' +
            '<th>' + (isAr ? 'رقم الحجز' : 'Booking #') + '</th>' +
            '<th>' + (isAr ? 'العميل' : 'Customer') + '</th>' +
            '<th>' + (isAr ? 'الشركة' : 'Company') + '</th>' +
            '<th>' + (isAr ? 'الموعد' : 'Due Date') + '</th>' +
            '<th>' + (isAr ? 'الحالة / السبب' : 'Status') + '</th>' +
            '<th>' + (isAr ? 'إجراء' : 'Action') + '</th>' +
          '</tr></thead>' +
          '<tbody>' + rowsHtml + '</tbody>' +
        '</table>' +
      '</div>'
    );
  }

  function renderFollowUpsTable(items, isAr) {
    var list = Array.isArray(items) ? items : [];
    if (!list.length) {
      return '<div class="zeyad-mon-empty">' + (isAr ? 'لا توجد متابعات ضمن هذه الفئة حالياً.' : 'No follow-ups in this category.') + '</div>';
    }
    var rows = list.map(function (fu) {
      return (
        '<tr>' +
          '<td>#' + esc(fu.reservationNumber || '—') + '</td>' +
          '<td>' + esc(fu.customerName || '—') + '</td>' +
          '<td>' + esc(fu.status || '—') + '</td>' +
          '<td dir="ltr" style="text-align:right">' + esc([fu.date || '', fu.time || ''].filter(Boolean).join(' ') || '—') + '</td>' +
          '<td>' + esc(fu.notes || '—') + '</td>' +
        '</tr>'
      );
    }).join('');
    return (
      '<div class="table-wrap zeyad-mon-table-wrap">' +
        '<table class="data-table zeyad-mon-table">' +
          '<thead><tr>' +
            '<th>' + (isAr ? 'رقم الحجز' : 'Booking #') + '</th>' +
            '<th>' + (isAr ? 'العميل' : 'Customer') + '</th>' +
            '<th>' + (isAr ? 'الحالة' : 'Status') + '</th>' +
            '<th>' + (isAr ? 'الموعد' : 'Date') + '</th>' +
            '<th>' + (isAr ? 'ملاحظات' : 'Notes') + '</th>' +
          '</tr></thead>' +
          '<tbody>' + rows + '</tbody>' +
        '</table>' +
      '</div>'
    );
  }

  function renderProblemsTable(items, isAr) {
    var list = Array.isArray(items) ? items : [];
    if (!list.length) {
      return '<div class="zeyad-mon-empty">' + (isAr ? 'لا توجد مشكلات مفتوحة حالياً.' : 'No open problems right now.') + '</div>';
    }
    var rows = list.map(function (p) {
      var pr = String(p.priority || '').toLowerCase();
      var sev = (pr.indexOf('عاجل') !== -1 || pr.indexOf('high') !== -1 || pr.indexOf('urgent') !== -1 || pr.indexOf('مرتفع') !== -1) ? 'is-danger' : 'is-warning';
      return (
        '<tr>' +
          '<td>' + esc(p.problemNumber || '—') + '</td>' +
          '<td>#' + esc(p.reservationNumber || '—') + '</td>' +
          '<td>' + esc(p.customerName || '—') + '</td>' +
          '<td><span class="zeyad-mon-tag ' + sev + '">' + esc(p.priority || 'عادية') + '</span></td>' +
          '<td>' + esc(p.description || '—') + '</td>' +
        '</tr>'
      );
    }).join('');
    return (
      '<div class="table-wrap zeyad-mon-table-wrap">' +
        '<table class="data-table zeyad-mon-table">' +
          '<thead><tr>' +
            '<th>' + (isAr ? 'رقم المشكلة' : 'Issue #') + '</th>' +
            '<th>' + (isAr ? 'رقم الحجز' : 'Booking #') + '</th>' +
            '<th>' + (isAr ? 'العميل' : 'Customer') + '</th>' +
            '<th>' + (isAr ? 'الأولوية' : 'Priority') + '</th>' +
            '<th>' + (isAr ? 'الوصف' : 'Description') + '</th>' +
          '</tr></thead>' +
          '<tbody>' + rows + '</tbody>' +
        '</table>' +
      '</div>'
    );
  }

  function renderSyncPanel(sync, syncSection, isAr) {
    sync = sync || {};
    syncSection = syncSection || {};
    var statusText = String(syncSection.workerStatus || sync.workerStatus || sync.status || 'stopped');
    var apiInfo = apiStatusLabel(sync, isAr);
    var healthy = Boolean(sync.dbHealthy !== false && sync.apiStatus === 'configured');
    var jobs = Array.isArray(syncSection.jobs) ? syncSection.jobs : [];
    var errors = Array.isArray(syncSection.errors) ? syncSection.errors : [];
    var checkpoints = Array.isArray(syncSection.checkpoints) ? syncSection.checkpoints : [];
    var logs = Array.isArray(sync.recentLogs) ? sync.recentLogs : [];

    var jobsHtml = jobs.length
      ? '<div class="table-wrap zeyad-mon-table-wrap"><table class="data-table zeyad-mon-table"><thead><tr>' +
          '<th>' + (isAr ? 'النوع' : 'Type') + '</th>' +
          '<th>' + (isAr ? 'الحالة' : 'Status') + '</th>' +
          '<th>' + (isAr ? 'مستلم' : 'Recv') + '</th>' +
          '<th>' + (isAr ? 'جديد / محدث / بدون تغيير' : '+ / ~ / =') + '</th>' +
          '<th>' + (isAr ? 'فشل' : 'Fail') + '</th>' +
          '<th>' + (isAr ? 'الوقت' : 'Started') + '</th>' +
        '</tr></thead><tbody>' +
        jobs.slice(0, 12).map(function (j) {
          var jSt = String(j.status || '').toLowerCase();
          var cls = (jSt === 'failed') ? 'is-danger' : (jSt === 'partial' ? 'is-warning' : 'is-success');
          return '<tr>' +
            '<td>' + esc(j.jobType || '—') + '</td>' +
            '<td><span class="zeyad-mon-tag ' + cls + '">' + esc(j.status || '—') + '</span></td>' +
            '<td>' + Number(j.recordsReceived || 0) + '</td>' +
            '<td>+' + Number(j.recordsInserted || 0) + ' / ~' + Number(j.recordsUpdated || 0) + ' / =' + Number(j.recordsUnchanged || 0) + '</td>' +
            '<td>' + Number(j.recordsFailed || 0) + '</td>' +
            '<td>' + esc(formatTs(j.startedAt)) + '</td>' +
          '</tr>' +
          (j.errorSummary ? '<tr><td colspan="6"><details class="zeyad-mon-details"><summary>' + (isAr ? 'تفاصيل الخطأ' : 'Error details') + '</summary><pre>' + esc(j.errorSummary) + '</pre></details></td></tr>' : '');
        }).join('') +
        '</tbody></table></div>'
      : '';

    var errorsHtml = errors.length
      ? '<div class="zeyad-mon-sec-title">' + (isAr ? 'أخطاء المزامنة المسجلة' : 'Recorded Sync Errors') + '</div>' +
        errors.slice(0, 12).map(function (er) {
          return '<details class="zeyad-mon-details is-err"><summary>' +
            '<span class="zeyad-mon-tag is-danger">' + esc(er.errorType || 'ERROR') + '</span> ' +
            esc(er.externalId ? ('#' + er.externalId + ' — ') : '') +
            '<span class="zeyad-muted">' + esc(formatTs(er.createdAt)) + '</span>' +
          '</summary><pre>' + esc(er.errorMessage || '') + '</pre></details>';
        }).join('')
      : '';

    var cpHtml = checkpoints.length
      ? '<div class="zeyad-mon-sec-title">' + (isAr ? 'نقاط الاستئناف (Checkpoints)' : 'Checkpoints') + '</div>' +
        checkpoints.map(function (cp) {
          return '<div class="zeyad-sync-log-row">' +
            '<strong>' + esc(cp.resource || cp.provider || '—') + '</strong>' +
            '<span>' + (isAr ? 'آخر صفحة: ' : 'Page: ') + Number(cp.lastPage || 0) + '</span>' +
            '<span class="zeyad-muted">' + esc(formatTs(cp.lastSyncedAt || cp.updatedAt)) + '</span>' +
          '</div>';
        }).join('')
      : '';

    var logsHtml = logs.length
      ? logs.slice(0, 8).map(function (lg) {
          var lSt = String(lg.status || '').toLowerCase();
          var cls = (lSt.indexOf('fail') !== -1 || lSt.indexOf('err') !== -1) ? 'is-danger' : 'is-success';
          return (
            '<div class="zeyad-sync-log-row">' +
              '<span class="zeyad-mon-tag ' + cls + '">' + esc(lg.status || '—') + '</span>' +
              '<span>' + esc(lg.pagesFetched ? (lg.pagesFetched + ' ' + (isAr ? 'صفحة' : 'pg')) : '—') + '</span>' +
              '<span>+' + Number(lg.importedCount || 0) + ' / ~' + Number(lg.updatedCount || 0) + '</span>' +
              '<span class="zeyad-muted">' + esc(formatTs(lg.startedAt)) + '</span>' +
              (lg.errorMessage ? '<span class="zeyad-sync-err">' + esc(lg.errorMessage) + '</span>' : '') +
            '</div>'
          );
        }).join('')
      : '<div class="zeyad-mon-empty">' + (isAr ? 'لا توجد سجلات مزامنة حديثة بعد.' : 'No recent sync logs yet.') + '</div>';

    return (
      '<div class="zeyad-mon-sync-grid">' +
        '<div class="zeyad-mon-sync-card">' +
          '<span class="zeyad-mon-sync-label">' + (isAr ? 'حالة المزامنة المباشرة' : 'Direct Sync State') + '</span>' +
          '<strong class="zeyad-mon-sync-val ' + (healthy ? 'is-ok' : 'is-warn') + '">' + esc(statusText) + (sync.isSyncing ? ' • ' + (isAr ? 'جارية' : 'Running') : '') + '</strong>' +
          '<small>' + esc(apiInfo.text) + (sync.consecutiveErrors ? (' • ' + (isAr ? 'أخطاء متتالية: ' : 'Errors: ') + sync.consecutiveErrors) : '') + '</small>' +
        '</div>' +
        '<div class="zeyad-mon-sync-card">' +
          '<span class="zeyad-mon-sync-label">' + (isAr ? 'آخر مزامنة ناجحة' : 'Last Sync') + '</span>' +
          '<strong class="zeyad-mon-sync-val">' + esc(formatTs(sync.lastSyncAt)) + '</strong>' +
          '<small>' + (isAr ? 'مستورد: ' : 'Imported: ') + Number(sync.lastImportedCount || 0) + ' • ' + (isAr ? 'محدث: ' : 'Updated: ') + Number(sync.lastUpdatedCount || 0) + '</small>' +
        '</div>' +
        '<div class="zeyad-mon-sync-card">' +
          '<span class="zeyad-mon-sync-label">' + (isAr ? 'الفحص القادم وزمن الاستجابة' : 'Next Run & Latency') + '</span>' +
          '<strong class="zeyad-mon-sync-val">' + esc(formatTs(sync.nextRunAt)) + '</strong>' +
          '<small>DB: ' + (sync.dbHealthy ? (Number(sync.dbLatencyMs || 0) + 'ms') : (isAr ? 'خطأ' : 'ERR')) + (sync.apiResponseMs ? (' • API: ' + sync.apiResponseMs + 'ms') : '') + '</small>' +
        '</div>' +
      '</div>' +
      (sync.lastError ? '<div class="zeyad-mon-alert-danger">' + esc(sync.lastError) + '</div>' : '') +
      cpHtml +
      jobsHtml +
      errorsHtml +
      '<div class="zeyad-mon-sec-title">' + (isAr ? 'سجل المزامنة التاريخي' : 'Historical Sync Logs') + '</div>' +
      '<div class="zeyad-sync-logs-list">' + logsHtml + '</div>'
    );
  }

  function renderDatabasePanel(dbSec, isAr) {
    dbSec = dbSec || {};
    var rc = dbSec.rowCounts || {};
    var connected = Boolean(dbSec.connected);
    var supa = dbSec.supabase || {};
    var qErrs = Array.isArray(dbSec.queryErrors) ? dbSec.queryErrors : [];
    var cards = [
      { label: isAr ? 'الحجوزات' : 'Reservations', val: Number(rc.reservations || 0) },
      { label: isAr ? 'المتابعات' : 'Follow-ups', val: Number(rc.followUps || 0) },
      { label: isAr ? 'المشكلات' : 'Problems', val: Number(rc.problems || 0) },
      { label: isAr ? 'المسودات' : 'Drafts', val: Number(rc.drafts || 0) },
      { label: isAr ? 'مقالات المعرفة' : 'KB Articles', val: Number(rc.kbArticles || 0) },
      { label: isAr ? 'الإشعارات' : 'Notifications', val: Number(rc.notifications || 0) },
      { label: isAr ? 'مهام المزامنة' : 'Sync Jobs', val: Number(rc.syncJobs || 0) }
    ];
    var provLabel = dbSec.providerLabel || 'Neon PostgreSQL';
    var poolInfo = dbSec.pool || {};
    return (
      '<div class="zeyad-mon-sync-grid">' +
        '<div class="zeyad-mon-sync-card">' +
          '<span class="zeyad-mon-sync-label">' + (isAr ? 'اتصال قاعدة البيانات' : 'Database Connection') + '</span>' +
          '<strong class="zeyad-mon-sync-val ' + (connected ? 'is-ok' : 'is-warn') + '">' + (connected ? (isAr ? 'متصل — ' + provLabel : 'Connected — ' + provLabel) : (isAr ? 'غير متصل' : 'Disconnected')) + '</strong>' +
          '<small>' + (isAr ? 'زمن الاستجابة: ' : 'Latency: ') + Number(dbSec.latencyMs || 0) + 'ms · ' + esc(formatTs(dbSec.checkedAt)) + '</small>' +
        '</div>' +
        '<div class="zeyad-mon-sync-card">' +
          '<span class="zeyad-mon-sync-label">' + (isAr ? 'مزود البيانات وحالة الاتصالات' : 'Database Provider & Pool') + '</span>' +
          '<strong class="zeyad-mon-sync-val">' + esc(provLabel) + '</strong>' +
          '<small>' + (isAr ? 'الحد الأقصى للاتصالات: ' : 'Max pool: ') + Number(poolInfo.maxPoolSize || 4) + ' · ' + (isAr ? 'خامل: ' : 'Idle: ') + Number(poolInfo.idleCount || 0) + (poolInfo.waitingCount ? (' · ' + (isAr ? 'منتظر: ' : 'Waiting: ') + poolInfo.waitingCount) : '') + '</small>' +
        '</div>' +
      '</div>' +
      '<div class="zeyad-mon-mini-grid">' +
        cards.map(function (c) {
          return '<div class="zeyad-mon-mini-stat"><span>' + esc(c.label) + '</span><strong>' + c.val + '</strong></div>';
        }).join('') +
      '</div>' +
      (qErrs.length
        ? '<div class="zeyad-mon-sec-title">' + (isAr ? 'أخطاء الاستعلامات المرصودة' : 'Detected Query Errors') + '</div>' +
          qErrs.map(function (err) {
            return '<div class="zeyad-mon-alert-danger">' + esc(err) + '</div>';
          }).join('')
        : '<div class="zeyad-mon-empty">' + (isAr ? 'لا توجد أخطاء استعلام في آخر فحص لقاعدة البيانات.' : 'No query errors on last database check.') + '</div>')
    );
  }

  function renderApiPanel(apiSec, sync, isAr) {
    apiSec = apiSec || {};
    var info = apiStatusLabel(sync, isAr);
    var reqs = Array.isArray(apiSec.recentRequests) ? apiSec.recentRequests : [];
    var rowsHtml = reqs.length
      ? '<div class="table-wrap zeyad-mon-table-wrap"><table class="data-table zeyad-mon-table"><thead><tr>' +
          '<th>Endpoint</th><th>HTTP</th><th>ms</th><th>' + (isAr ? 'الوقت' : 'Time') + '</th><th>' + (isAr ? 'تفاصيل' : 'Detail') + '</th>' +
        '</tr></thead><tbody>' +
        reqs.slice(0, 15).map(function (r) {
          var cls = r.statusCode >= 400 ? 'is-danger' : 'is-success';
          return '<tr><td dir="ltr" style="text-align:left">' + esc(r.endpoint || '—') + '</td>' +
            '<td><span class="zeyad-mon-tag ' + cls + '">' + Number(r.statusCode || 0) + '</span></td>' +
            '<td>' + Number(r.durationMs || 0) + '</td>' +
            '<td>' + esc(formatTs(r.createdAt)) + '</td>' +
            '<td>' + esc(r.errorMessage || '—') + '</td></tr>';
        }).join('') +
        '</tbody></table></div>'
      : '<div class="zeyad-mon-empty">' + (isAr ? 'لا توجد طلبات API مسجلة بعد.' : 'No API requests recorded yet.') + '</div>';

    return (
      '<div class="zeyad-mon-sync-grid">' +
        '<div class="zeyad-mon-sync-card">' +
          '<span class="zeyad-mon-sync-label">Rental Gate API</span>' +
          '<strong class="zeyad-mon-sync-val ' + (info.cls === 'is-success' ? 'is-ok' : 'is-warn') + '">' + esc(info.text) + '</strong>' +
          '<small dir="ltr">' + esc(apiSec.baseUrl || 'https://api.rentalgate.net/api') + '</small>' +
        '</div>' +
        '<div class="zeyad-mon-sync-card">' +
          '<span class="zeyad-mon-sync-label">' + (isAr ? 'صلاحية التوكن' : 'Token Status') + '</span>' +
          '<strong class="zeyad-mon-sync-val">' + (apiSec.tokenConfigured ? (apiSec.tokenExpired ? (isAr ? 'منتهي الصلاحية' : 'Expired') : (isAr ? 'مهيّأ' : 'Configured')) : (isAr ? 'مفقود' : 'Missing')) + '</strong>' +
          '<small>' + (apiSec.tokenExpiresAt ? ((isAr ? 'ينتهي: ' : 'Expires: ') + esc(formatTs(apiSec.tokenExpiresAt))) : (isAr ? 'لا يتم عرض التوكن أبداً لأسباب أمنية' : 'Token value is never exposed')) + '</small>' +
        '</div>' +
        '<div class="zeyad-mon-sync-card">' +
          '<span class="zeyad-mon-sync-label">' + (isAr ? 'أخطاء API الأخيرة' : 'Recent API Errors') + '</span>' +
          '<strong class="zeyad-mon-sync-val">' + Number((apiSec.authErrorsCount || 0) + (apiSec.rateLimitCount || 0) + (apiSec.serverErrorsCount || 0)) + '</strong>' +
          '<small>401/403: ' + Number(apiSec.authErrorsCount || 0) + ' · 429: ' + Number(apiSec.rateLimitCount || 0) + ' · 5xx: ' + Number(apiSec.serverErrorsCount || 0) + '</small>' +
        '</div>' +
      '</div>' + rowsHtml
    );
  }

  function renderIntegrityPanel(intSec, isAr) {
    intSec = intSec || {};
    var dups = Array.isArray(intSec.duplicateReservations) ? intSec.duplicateReservations : [];
    var issues = Array.isArray(intSec.openIssues) ? intSec.openIssues : [];
    return (
      '<div class="zeyad-mon-mini-grid">' +
        '<div class="zeyad-mon-mini-stat"><span>' + (isAr ? 'حقول ناقصة' : 'Missing Required') + '</span><strong>' + Number(intSec.missingRequiredCount || 0) + '</strong></div>' +
        '<div class="zeyad-mon-mini-stat"><span>' + (isAr ? 'سجلات مكررة' : 'Duplicates') + '</span><strong>' + dups.length + '</strong></div>' +
        '<div class="zeyad-mon-mini-stat"><span>' + (isAr ? 'تواريخ غير صالحة' : 'Invalid Dates') + '</span><strong>' + Number(intSec.invalidDatesCount || 0) + '</strong></div>' +
        '<div class="zeyad-mon-mini-stat"><span>' + (isAr ? 'غير محدثة +48س' : 'Stale 48h+') + '</span><strong>' + Number(intSec.staleCount || 0) + '</strong></div>' +
        '<div class="zeyad-mon-mini-stat"><span>' + (isAr ? 'متابعات يتيمة' : 'Orphan Follow-ups') + '</span><strong>' + Number(intSec.orphanFollowUpsCount || 0) + '</strong></div>' +
        '<div class="zeyad-mon-mini-stat"><span>' + (isAr ? 'مشكلات يتيمة' : 'Orphan Problems') + '</span><strong>' + Number(intSec.orphanProblemsCount || 0) + '</strong></div>' +
      '</div>' +
      (dups.length
        ? '<div class="zeyad-mon-sec-title">' + (isAr ? 'أرقام الحجوزات المكررة' : 'Duplicate Booking Numbers') + '</div>' +
          dups.map(function (d) {
            return '<div class="zeyad-sync-log-row"><strong>#' + esc(d.reservationNumber) + '</strong><span class="zeyad-mon-tag is-danger">' + Number(d.count || 0) + 'x</span></div>';
          }).join('')
        : '') +
      (issues.length
        ? '<div class="zeyad-mon-sec-title">' + (isAr ? 'مشكلات دقة البيانات المفتوحة' : 'Open Integrity Issues') + '</div>' +
          issues.map(function (i) {
            return '<details class="zeyad-mon-details is-err"><summary><span class="zeyad-mon-tag is-warning">' + esc(i.issueType || 'ISSUE') + '</span> ' + esc(i.entityId || '') + ' · ' + esc(formatTs(i.createdAt)) + '</summary><pre>' + esc(i.description || '') + '</pre></details>';
          }).join('')
        : (!dups.length ? '<div class="zeyad-mon-empty">' + (isAr ? 'لا توجد مشكلات تكامل أو تكرار مفتوحة حالياً.' : 'No open integrity issues or duplicates.') + '</div>' : ''))
    );
  }

  function renderActivityPanel(actSec, isAr) {
    actSec = actSec || {};
    var acts = Array.isArray(actSec.recentActivity) ? actSec.recentActivity : [];
    var errs = Array.isArray(actSec.recentErrors) ? actSec.recentErrors : [];
    var actsHtml = acts.length
      ? '<div class="table-wrap zeyad-mon-table-wrap"><table class="data-table zeyad-mon-table"><thead><tr>' +
          '<th>' + (isAr ? 'المستخدم' : 'User') + '</th>' +
          '<th>' + (isAr ? 'العملية' : 'Action') + '</th>' +
          '<th>' + (isAr ? 'الكيان' : 'Entity') + '</th>' +
          '<th>' + (isAr ? 'التفاصيل' : 'Details') + '</th>' +
          '<th>' + (isAr ? 'الوقت' : 'Time') + '</th>' +
        '</tr></thead><tbody>' +
        acts.slice(0, 20).map(function (a) {
          return '<tr><td>' + esc(a.employeeName || '—') + '</td>' +
            '<td><span class="zeyad-mon-tag is-info">' + esc(a.actionType || '—') + '</span></td>' +
            '<td>' + esc(a.entityType || '—') + '</td>' +
            '<td>' + esc(a.details || '—') + '</td>' +
            '<td>' + esc(formatTs(a.createdAt)) + '</td></tr>';
        }).join('') +
        '</tbody></table></div>'
      : '<div class="zeyad-mon-empty">' + (isAr ? 'لا توجد أنشطة حديثة مسجلة.' : 'No recent activity recorded.') + '</div>';

    var errsHtml = errs.length
      ? '<div class="zeyad-mon-sec-title">' + (isAr ? 'أخطاء النظام الأخيرة' : 'Recent System Errors') + '</div>' +
        errs.slice(0, 10).map(function (e) {
          return '<details class="zeyad-mon-details is-err"><summary><span class="zeyad-mon-tag is-danger">' + esc(e.context || 'SYS') + '</span> ' + esc(e.action || '') + ' · ' + esc(formatTs(e.createdAt)) + '</summary><pre>' + esc(e.message || '') + '</pre></details>';
        }).join('')
      : '';
    return actsHtml + errsHtml;
  }

  function render(container, ctx) {
    if (!container) return;
    stopTimers();
    ctx = ctx || {};
    var lang = (ctx.state && ctx.state.lang === 'en') ? 'en' : 'ar';
    var isAr = lang === 'ar';
    var api = ctx.api || root.RGApi;

    var latestData = ctx.data || loadSnapshotCache() || null;
    var isLoading = !latestData;
    var lastError = '';
    var quickToast = '';

    function buildMetaBadgesHtml() {
      var d = latestData || {};
      var sync = d.sync || {};
      var apiInfo = apiStatusLabel(sync, isAr);
      var parts = [];
      if (d.serverTime) {
        parts.push('<span class="zeyad-mon-updated">' + (isAr ? 'آخر تحديث: ' : 'Updated: ') + esc(formatTs(d.serverTime)) + '</span>');
      }
      if (d.dataSource) {
        parts.push('<span class="zeyad-mon-tag is-info">' + (isAr ? 'المصدر: ' : 'Source: ') + esc(String(d.dataSource).toUpperCase()) + (sync.dbLatencyMs ? ' · ' + sync.dbLatencyMs + 'ms' : '') + '</span>');
      }
      if (latestData) {
        parts.push('<span class="zeyad-mon-tag ' + apiInfo.cls + '">API: ' + esc(apiInfo.text) + '</span>');
      }
      return parts.join('');
    }

    function buildErrorBannerHtml() {
      var qErrs = (latestData && Array.isArray(latestData.queryErrors) && latestData.queryErrors.length)
        ? latestData.queryErrors
        : [];
      var out = '';
      if (lastError) {
        out += '<div class="zeyad-mon-error-banner" role="alert">' +
          '<span>' + esc(lastError) + (latestData ? (isAr ? ' — يتم عرض آخر لقطة محفوظة.' : ' — showing last cached snapshot.') : '') + '</span>' +
          '<button type="button" class="btn btn-xs" id="zeyad-mon-retry-btn">' + (isAr ? 'إعادة المحاولة' : 'Retry') + '</button>' +
        '</div>';
      } else if (qErrs.length) {
        out += '<div class="zeyad-mon-error-banner is-warn" role="status">' +
          '<span>' + (isAr ? 'تحذير جزئي في قراءة بعض الجداول: ' : 'Partial query warning: ') + esc(qErrs[0]) + '</span>' +
        '</div>';
      }
      if (quickToast) {
        out += '<div class="zeyad-mon-error-banner is-ok" role="status"><span>' + esc(quickToast) + '</span></div>';
      }
      return out;
    }

    function buildKpisHtml() {
      var c = (latestData && latestData.counts) || {};
      var kpis = [
        { key: 'overdue', label: isAr ? 'متأخرة الإرجاع' : 'Overdue Return', val: Number(c.overdueReturn || 0), tone: 'danger' },
        { key: 'intervention', label: isAr ? 'تحتاج تدخل' : 'Needs Action', val: Number(c.needsIntervention || 0), tone: 'danger' },
        { key: 'today', label: isAr ? 'تنتهي اليوم' : 'Expiring Today', val: Number(c.expiringToday || 0), tone: 'warning' },
        { key: 'h24', label: isAr ? 'خلال 24 ساعة' : 'Next 24h', val: Number(c.expiring24h || 0), tone: 'warning' },
        { key: 'h48', label: isAr ? 'خلال 48 ساعة' : 'Next 48h', val: Number(c.expiring48h || 0), tone: 'info' },
        { key: 'd7', label: isAr ? 'خلال 7 أيام' : 'Next 7 Days', val: Number(c.expiring7d || 0), tone: 'info' },
        { key: 'pickup', label: isAr ? 'تأخر الاستلام' : 'Overdue Pickup', val: Number(c.overduePickup || 0), tone: 'danger' },
        { key: 'missing', label: isAr ? 'بيانات ناقصة' : 'Missing Data', val: Number(c.missingData || 0), tone: 'warning' },
        { key: 'stale', label: isAr ? 'غير محدثة (+48س)' : 'Stale 48h+', val: Number(c.staleBookings || 0), tone: 'muted' },
        { key: 'followups', label: isAr ? 'متابعات مستحقة' : 'Due Follow-ups', val: Number((c.dueFollowUps || 0) + (c.overdueFollowUps || 0) + (c.urgentFollowUps || 0)), tone: 'warning' },
        { key: 'problems', label: isAr ? 'مشكلات مفتوحة' : 'Open Problems', val: Number(c.openProblems || 0), tone: 'danger' }
      ];
      return kpis.map(function (k) {
        var activeCls = (currentTab === k.key) ? ' is-active' : '';
        return (
          '<button type="button" class="zeyad-mon-kpi tone-' + k.tone + activeCls + '" data-mon-tab="' + k.key + '">' +
            '<span class="zeyad-mon-kpi-val">' + k.val + '</span>' +
            '<span class="zeyad-mon-kpi-label">' + esc(k.label) + '</span>' +
          '</button>'
        );
      }).join('');
    }

    function buildTabsHtml() {
      var c = (latestData && latestData.counts) || {};
      var tabs = [
        { key: 'overdue', label: isAr ? 'متأخرة الإرجاع' : 'Overdue', count: Number(c.overdueReturn || 0) },
        { key: 'intervention', label: isAr ? 'تحتاج تدخل' : 'Intervention', count: Number(c.needsIntervention || 0) },
        { key: 'today', label: isAr ? 'اليوم' : 'Today', count: Number(c.expiringToday || 0) },
        { key: 'h24', label: isAr ? '24 ساعة' : '24h', count: Number(c.expiring24h || 0) },
        { key: 'h48', label: isAr ? '48 ساعة' : '48h', count: Number(c.expiring48h || 0) },
        { key: 'd7', label: isAr ? '7 أيام' : '7d', count: Number(c.expiring7d || 0) },
        { key: 'pickup', label: isAr ? 'تأخر الاستلام' : 'Pickup', count: Number(c.overduePickup || 0) },
        { key: 'missing', label: isAr ? 'بيانات ناقصة' : 'Missing', count: Number(c.missingData || 0) },
        { key: 'stale', label: isAr ? 'غير محدثة' : 'Stale', count: Number(c.staleBookings || 0) },
        { key: 'followups', label: isAr ? 'المتابعات' : 'Follow-ups', count: Number((c.overdueFollowUps || 0) + (c.dueFollowUps || 0) + (c.urgentFollowUps || 0)) },
        { key: 'problems', label: isAr ? 'المشكلات' : 'Problems', count: Number(c.openProblems || 0) },
        { key: 'database', label: isAr ? 'قاعدة البيانات' : 'Database', count: null },
        { key: 'api', label: 'API', count: null },
        { key: 'sync', label: isAr ? 'المزامنة' : 'Sync Health', count: Number(c.openSyncErrors || 0) || null },
        { key: 'integrity', label: isAr ? 'دقة البيانات' : 'Data Integrity', count: Number(c.integrityIssues || 0) || null },
        { key: 'activity', label: isAr ? 'النشاط' : 'Activity', count: null }
      ];
      return tabs.map(function (t) {
        return (
          '<button type="button" class="zeyad-mon-tab' + (currentTab === t.key ? ' is-active' : '') + '" data-mon-tab="' + t.key + '">' +
            esc(t.label) +
            (t.count !== null ? ' <span class="zeyad-tab-count">' + t.count + '</span>' : '') +
          '</button>'
        );
      }).join('');
    }

    function buildBodyHtml() {
      var d = latestData || {};
      var lists = d.lists || {};
      var sync = d.sync || {};
      var sections = d.sections || {};
      if (isLoading) {
        return '<div class="zeyad-mon-loading">' + (isAr ? 'جاري تحميل بيانات المراقبة المباشرة...' : 'Loading live monitoring snapshot...') + '</div>';
      }
      if (!latestData && lastError) {
        return '<div class="zeyad-mon-empty">' + (isAr ? 'تعذر جلب البيانات الحية. اضغط «إعادة المحاولة».' : 'Could not fetch live data. Click Retry.') + '</div>';
      }
      if (currentTab === 'overdue') {
        return renderReservationsTable(lists.overdueReturn, isAr ? 'لا توجد حجوزات متأخرة عن الإرجاع حالياً.' : 'No overdue returns.', isAr);
      }
      if (currentTab === 'intervention') {
        return renderReservationsTable(lists.needsIntervention, isAr ? 'لا توجد حجوزات تتطلب تدخلاً عاجلاً حالياً.' : 'No bookings need intervention.', isAr);
      }
      if (currentTab === 'today') {
        return renderReservationsTable(lists.expiringToday, isAr ? 'لا توجد حجوزات تنتهي اليوم.' : 'No bookings expiring today.', isAr);
      }
      if (currentTab === 'h24') {
        return renderReservationsTable(lists.expiring24h, isAr ? 'لا توجد حجوزات تنتهي خلال 24 ساعة.' : 'None in next 24h.', isAr);
      }
      if (currentTab === 'h48') {
        return renderReservationsTable(lists.expiring48h, isAr ? 'لا توجد حجوزات تنتهي خلال 48 ساعة.' : 'None in next 48h.', isAr);
      }
      if (currentTab === 'd7') {
        return renderReservationsTable(lists.expiring7d, isAr ? 'لا توجد حجوزات تنتهي خلال 7 أيام.' : 'None in next 7 days.', isAr);
      }
      if (currentTab === 'pickup') {
        return renderReservationsTable(lists.overduePickup, isAr ? 'لا توجد حجوزات متأخرة عن الاستلام.' : 'No overdue pickups.', isAr);
      }
      if (currentTab === 'missing') {
        return renderReservationsTable(lists.missingData, isAr ? 'جميع الحجوزات النشطة مكتملة البيانات الأساسية.' : 'No missing data detected.', isAr);
      }
      if (currentTab === 'stale') {
        return renderReservationsTable(lists.staleBookings, isAr ? 'لا توجد حجوزات غير محدثة منذ أكثر من 48 ساعة.' : 'No stale bookings.', isAr);
      }
      if (currentTab === 'followups') {
        var fuAll = [].concat(
          lists.overdueFollowUps || [],
          lists.urgentFollowUps || [],
          lists.dueFollowUps || [],
          lists.waitingReplyFollowUps || []
        );
        return renderFollowUpsTable(fuAll, isAr);
      }
      if (currentTab === 'problems') {
        return renderProblemsTable(lists.openProblems, isAr);
      }
      if (currentTab === 'database') {
        return renderDatabasePanel(sections.database, isAr);
      }
      if (currentTab === 'api') {
        return renderApiPanel(sections.api, sync, isAr);
      }
      if (currentTab === 'integrity') {
        return renderIntegrityPanel(sections.integrity, isAr);
      }
      if (currentTab === 'activity') {
        return renderActivityPanel(sections.activity, isAr);
      }
      return renderSyncPanel(sync, sections.sync, isAr);
    }

    function mountShell() {
      var clk = formatRiyadhClock(new Date());
      var totalActive = Number((latestData && latestData.counts && latestData.counts.totalActive) || 0);
      container.innerHTML =
        '<section class="zeyad-monitoring-root" id="zeyad-monitoring-screen">' +
          '<header class="zeyad-mon-header">' +
            '<div class="zeyad-mon-title-wrap">' +
              '<h2 class="zeyad-mon-title">' + (isAr ? 'شاشة المراقبة المباشرة' : 'Live Monitoring Screen') +
                ' <span class="zeyad-mon-tag is-info" id="zeyad-mon-active-pill">' + (isAr ? 'نشطة: ' : 'Active: ') + totalActive + '</span>' +
              '</h2>' +
              '<div class="zeyad-mon-meta">' +
                '<span id="zeyad-mon-clock" class="zeyad-mon-clock">' + esc(clk.time) + '</span>' +
                '<span id="zeyad-mon-date" class="zeyad-mon-date">' + esc(clk.date) + '</span>' +
                '<span id="zeyad-mon-meta-badges" class="zeyad-mon-meta-badges">' + buildMetaBadgesHtml() + '</span>' +
              '</div>' +
            '</div>' +
            '<div class="zeyad-mon-controls">' +
              '<select id="zeyad-mon-refresh-select" class="select zeyad-mon-select" aria-label="' + (isAr ? 'معدل التحديث' : 'Refresh interval') + '">' +
                '<option value="15"' + (currentRefreshSec === 15 ? ' selected' : '') + '>' + (isAr ? 'كل 15 ثانية' : 'Every 15s') + '</option>' +
                '<option value="30"' + (currentRefreshSec === 30 ? ' selected' : '') + '>' + (isAr ? 'كل 30 ثانية' : 'Every 30s') + '</option>' +
                '<option value="60"' + (currentRefreshSec === 60 ? ' selected' : '') + '>' + (isAr ? 'كل دقيقة' : 'Every 1m') + '</option>' +
                '<option value="120"' + (currentRefreshSec === 120 ? ' selected' : '') + '>' + (isAr ? 'كل دقيقتين' : 'Every 2m') + '</option>' +
                '<option value="0"' + (currentRefreshSec === 0 ? ' selected' : '') + '>' + (isAr ? 'إيقاف التحديث' : 'Paused') + '</option>' +
              '</select>' +
              '<button type="button" class="btn btn-sm" id="zeyad-mon-refresh-btn">' + (isAr ? 'تحديث الآن' : 'Refresh') + '</button>' +
              '<button type="button" class="btn btn-sm" id="zeyad-mon-popout-btn" title="' + (isAr ? 'تحويل إلى نافذة مراقبة عائمة مصغّرة قابلة للتخصيص' : 'Pop out customizable mini monitor') + '">' + (isAr ? 'الشاشة المصغّرة' : 'Mini Screen') + '</button>' +
              '<button type="button" class="btn btn-sm btn-primary" id="zeyad-mon-fs-btn">' + (isAr ? 'ملء الشاشة' : 'Full Screen') + '</button>' +
            '</div>' +
          '</header>' +
          '<div id="zeyad-mon-banner-slot">' + buildErrorBannerHtml() + '</div>' +
          '<div class="zeyad-mon-kpi-strip" id="zeyad-mon-kpi-strip">' + buildKpisHtml() + '</div>' +
          '<div class="zeyad-mon-tabs-bar" id="zeyad-mon-tabs-bar">' + buildTabsHtml() + '</div>' +
          '<div class="zeyad-mon-panel" id="zeyad-mon-panel">' + buildBodyHtml() + '</div>' +
        '</section>';
      bindStaticControls();
      bindDynamicEvents();
    }

    function patchDynamicRegions() {
      var screen = container.querySelector('#zeyad-monitoring-screen');
      if (!screen) {
        mountShell();
        return;
      }
      var panelWrap = screen.querySelector('#zeyad-mon-panel');
      var prevScrollTop = panelWrap ? panelWrap.scrollTop : 0;
      var tableWrap = panelWrap ? panelWrap.querySelector('.zeyad-mon-table-wrap') : null;
      var prevTableScrollLeft = tableWrap ? tableWrap.scrollLeft : 0;

      var activePill = screen.querySelector('#zeyad-mon-active-pill');
      if (activePill) {
        activePill.textContent = (isAr ? 'نشطة: ' : 'Active: ') + Number((latestData && latestData.counts && latestData.counts.totalActive) || 0);
      }
      var metaBadges = screen.querySelector('#zeyad-mon-meta-badges');
      if (metaBadges) metaBadges.innerHTML = buildMetaBadgesHtml();
      var bannerSlot = screen.querySelector('#zeyad-mon-banner-slot');
      if (bannerSlot) bannerSlot.innerHTML = buildErrorBannerHtml();
      var kpiStrip = screen.querySelector('#zeyad-mon-kpi-strip');
      if (kpiStrip) kpiStrip.innerHTML = buildKpisHtml();
      var tabsBar = screen.querySelector('#zeyad-mon-tabs-bar');
      if (tabsBar) tabsBar.innerHTML = buildTabsHtml();
      if (panelWrap) {
        panelWrap.innerHTML = buildBodyHtml();
        panelWrap.scrollTop = prevScrollTop;
        var nextTableWrap = panelWrap.querySelector('.zeyad-mon-table-wrap');
        if (nextTableWrap) nextTableWrap.scrollLeft = prevTableScrollLeft;
      }
      bindDynamicEvents();
    }

    function bindStaticControls() {
      var refreshSel = container.querySelector('#zeyad-mon-refresh-select');
      if (refreshSel) {
        refreshSel.addEventListener('change', function () {
          currentRefreshSec = Number(refreshSel.value) || 0;
          scheduleAutoRefresh();
        });
      }
      var refreshBtn = container.querySelector('#zeyad-mon-refresh-btn');
      if (refreshBtn) {
        refreshBtn.addEventListener('click', function () {
          loadSnapshot(true);
        });
      }
      var popoutBtn = container.querySelector('#zeyad-mon-popout-btn');
      if (popoutBtn) {
        popoutBtn.addEventListener('click', function () {
          if (latestData) pipData = latestData;
          openMiniPopout(Object.assign({}, ctx, { data: latestData }));
        });
      }
      var fsBtn = container.querySelector('#zeyad-mon-fs-btn');
      if (fsBtn) {
        fsBtn.addEventListener('click', function () {
          var screen = container.querySelector('#zeyad-monitoring-screen') || container;
          if (!document.fullscreenElement) {
            if (screen.requestFullscreen) screen.requestFullscreen().catch(function () {});
          } else if (document.exitFullscreen) {
            document.exitFullscreen().catch(function () {});
          }
        });
      }
    }

    function bindDynamicEvents() {
      container.querySelectorAll('[data-mon-tab]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          currentTab = btn.getAttribute('data-mon-tab') || 'overdue';
          patchDynamicRegions();
        });
      });

      container.querySelectorAll('[data-open-res]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var id = btn.getAttribute('data-open-res') || '';
          var num = btn.getAttribute('data-res-num') || '';
          if (typeof ctx.openReservationDetails === 'function' && id) {
            ctx.openReservationDetails(id);
          } else if (typeof ctx.navigate === 'function') {
            ctx.navigate('reservations', { search: num });
          }
        });
      });

      container.querySelectorAll('[data-quick-draft-res]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var resNum = btn.getAttribute('data-quick-draft-res') || '';
          var cust = btn.getAttribute('data-quick-draft-cust') || '';
          btn.disabled = true;
          invokeApi(api, 'saveDraft', {
            draftType: 'follow_up',
            title: (isAr ? 'متابعة حجز #' : 'Follow-up #') + resNum + (cust ? ' — ' + cust : ''),
            content: (isAr ? 'تم إنشاء مسودة المتابعة من شاشة المراقبة المباشرة للحجز #' : 'Created from Live Monitoring for booking #') + resNum,
            linkedReservationNumber: resNum,
            priority: 'high'
          }).then(function (resp) {
            btn.disabled = false;
            if (resp && resp.success === false) {
              var rawSaveErr = String(resp.error || resp.message || '');
              lastError = /UNKNOWN_ACTION/i.test(rawSaveErr)
                ? (isAr ? 'حفظ المسودات يتطلب اتصال قاعدة البيانات PostgreSQL (غير متصلة في وضع المحاكاة).' : 'Saving drafts requires a live PostgreSQL connection.')
                : (rawSaveErr || (isAr ? 'تعذر إنشاء مسودة المتابعة.' : 'Could not create draft.'));
            } else {
              quickToast = isAr ? ('تم إنشاء مسودة متابعة للحجز #' + resNum + ' بنجاح.') : ('Follow-up draft created for #' + resNum);
              setTimeout(function () {
                quickToast = '';
                if (container.isConnected) patchDynamicRegions();
              }, 3500);
            }
            if (container.isConnected) patchDynamicRegions();
          }).catch(function (err) {
            btn.disabled = false;
            lastError = String((err && err.message) || (isAr ? 'تعذر إنشاء مسودة المتابعة.' : 'Could not create draft.'));
            if (container.isConnected) patchDynamicRegions();
          });
        });
      });

      var retryBtn = container.querySelector('#zeyad-mon-retry-btn');
      if (retryBtn) {
        retryBtn.addEventListener('click', function () {
          loadSnapshot(true);
        });
      }
    }

    function loadSnapshot(forceRefresh) {
      if (!latestData) isLoading = true;
      var payload = forceRefresh ? { _bypassCache: true } : {};
      invokeApi(api, 'getLiveMonitoringData', payload).then(function (resp) {
        if (!container.isConnected) {
          stopTimers();
          return;
        }
        if (resp && resp.success === false) {
          var rawErr = String(resp.error || resp.message || '');
          lastError = /UNKNOWN_ACTION/i.test(rawErr)
            ? (isAr ? 'شاشة المراقبة المباشرة تتطلب اتصال قاعدة البيانات PostgreSQL (غير متصلة في وضع المحاكاة المحلي).' : 'Live Monitoring requires a live PostgreSQL connection (unavailable in local sandbox mode).')
            : (rawErr || (isAr ? 'فشل تحديث بيانات المراقبة.' : 'Monitoring refresh failed.'));
          isLoading = false;
          patchDynamicRegions();
          return;
        }
        var data = (resp && resp.data) ? resp.data : resp;
        if (!data || typeof data !== 'object' || !data.counts) {
          lastError = isAr ? 'استجابة غير متوقعة من خدمة المراقبة.' : 'Unexpected response from monitoring service.';
        } else {
          latestData = data;
          pipData = data;
          lastError = '';
          saveSnapshotCache(data);
          updateFabBadge(data);
        }
        isLoading = false;
        patchDynamicRegions();
      }).catch(function (err) {
        if (!container.isConnected) {
          stopTimers();
          return;
        }
        lastError = String((err && err.message) || (isAr ? 'تعذر الاتصال بخدمة المراقبة المباشرة.' : 'Unable to reach live monitoring service.'));
        isLoading = false;
        patchDynamicRegions();
      });
    }

    function scheduleAutoRefresh() {
      if (activeTimer) {
        clearInterval(activeTimer);
        activeTimer = null;
      }
      if (currentRefreshSec > 0) {
        activeTimer = setInterval(function () {
          if (!container.isConnected) {
            stopTimers();
            return;
          }
          loadSnapshot(false);
        }, currentRefreshSec * 1000);
      }
    }

    mountShell();

    clockTimer = setInterval(function () {
      if (!container.isConnected) {
        stopTimers();
        return;
      }
      var clk = formatRiyadhClock(new Date());
      var cEl = container.querySelector('#zeyad-mon-clock');
      var dEl = container.querySelector('#zeyad-mon-date');
      if (cEl) cEl.textContent = clk.time;
      if (dEl) dEl.textContent = clk.date;
    }, 1000);

    scheduleAutoRefresh();
    loadSnapshot(false);
  }

  function updateFabBadge(data) {
    if (typeof document === 'undefined') return;
    var badge = document.getElementById('zeyad-mon-fab-badge');
    if (!badge) return;
    var c = (data && data.counts) || {};
    var urgentTotal = Number(c.overdueReturn || 0) + Number(c.openProblems || 0);
    if (urgentTotal > 0) {
      badge.textContent = urgentTotal > 99 ? '99+' : String(urgentTotal);
      badge.hidden = false;
    } else {
      badge.textContent = '';
      badge.hidden = true;
    }
  }

  function getPipAlertCount(data) {
    var c = (data && data.counts) || {};
    return {
      active: Number(c.totalActive || 0),
      overdue: Number(c.overdueReturn || 0),
      today: Number(c.expiringToday || 0),
      followups: Number((c.dueFollowUps || 0) + (c.overdueFollowUps || 0) + (c.urgentFollowUps || 0)),
      problems: Number(c.openProblems || 0),
      intervention: Number(c.needsIntervention || 0)
    };
  }

  function buildWidgetHtml(id, cfg, data, isAr) {
    var d = data || {};
    var c = d.counts || {};
    var lists = d.lists || {};
    var sync = d.sync || {};
    var size = (cfg.sizes && cfg.sizes[id]) || 'compact';
    var sizeCls = size === 'expanded' ? ' is-expanded' : ' is-compact';
    var headCls = 'zeyad-pip-w-card zeyad-pip-w-' + id + sizeCls;
    var inner = '';

    if (id === 'clock') {
      var clk = formatRiyadhClock(new Date());
      inner = '<div class="zeyad-pip-w-label">' + (isAr ? 'الوقت — الرياض' : 'Riyadh Time') + '</div>' +
        '<div class="zeyad-pip-w-clock" id="zeyad-pip-w-clock">' + esc(clk.time) + '</div>' +
        '<div class="zeyad-pip-w-sub">' + esc(clk.date) + '</div>';
    } else if (id === 'overdue') {
      var ovItems = Array.isArray(lists.overdueReturn) ? lists.overdueReturn : [];
      inner = '<div class="zeyad-pip-w-top"><span>' + (isAr ? 'متأخرة الإرجاع' : 'Overdue Return') + '</span><strong class="is-danger">' + Number(c.overdueReturn || 0) + '</strong></div>';
      if (size === 'expanded') {
        inner += ovItems.length
          ? '<div class="zeyad-pip-w-list">' + ovItems.slice(0, 4).map(function (it) {
              return '<button type="button" class="zeyad-pip-w-row" data-pip-res-id="' + esc(it.id || '') + '" data-pip-res-num="' + esc(it.reservationNumber || '') + '"><span>#' + esc(it.reservationNumber || '—') + ' ' + esc(it.customerName || '') + '</span><small>' + esc(it.overdueLabel || '') + '</small></button>';
            }).join('') + '</div>'
          : '<div class="zeyad-pip-w-sub">' + (isAr ? 'لا توجد حجوزات متأخرة' : 'None overdue') + '</div>';
      }
    } else if (id === 'expiring') {
      inner = '<div class="zeyad-pip-w-top"><span>' + (isAr ? 'تنتهي اليوم' : 'Expiring Today') + '</span><strong class="is-warning">' + Number(c.expiringToday || 0) + '</strong></div>' +
        (size === 'expanded' ? '<div class="zeyad-pip-w-sub">' + (isAr ? 'خلال 24س: ' : '24h: ') + Number(c.expiring24h || 0) + ' · ' + (isAr ? '48س: ' : '48h: ') + Number(c.expiring48h || 0) + '</div>' : '');
    } else if (id === 'active_count') {
      inner = '<div class="zeyad-pip-w-top"><span>' + (isAr ? 'الحجوزات النشطة' : 'Active Bookings') + '</span><strong class="is-info">' + Number(c.totalActive || 0) + '</strong></div>' +
        (size === 'expanded' ? '<div class="zeyad-pip-w-sub">' + (isAr ? 'بيانات ناقصة: ' : 'Missing: ') + Number(c.missingData || 0) + '</div>' : '');
    } else if (id === 'followups') {
      var fuCount = Number((c.dueFollowUps || 0) + (c.overdueFollowUps || 0) + (c.urgentFollowUps || 0));
      inner = '<div class="zeyad-pip-w-top"><span>' + (isAr ? 'متابعات مستحقة' : 'Follow-ups') + '</span><strong class="is-warning">' + fuCount + '</strong></div>' +
        (size === 'expanded' ? '<div class="zeyad-pip-w-sub">' + (isAr ? 'متأخرة: ' : 'Overdue: ') + Number(c.overdueFollowUps || 0) + ' · ' + (isAr ? 'اليوم: ' : 'Today: ') + Number(c.dueFollowUps || 0) + '</div>' : '');
    } else if (id === 'problems') {
      inner = '<div class="zeyad-pip-w-top"><span>' + (isAr ? 'مشكلات مفتوحة' : 'Open Problems') + '</span><strong class="is-danger">' + Number(c.openProblems || 0) + '</strong></div>' +
        (size === 'expanded' && Array.isArray(lists.openProblems) && lists.openProblems.length
          ? '<div class="zeyad-pip-w-sub">' + esc(lists.openProblems[0].description || lists.openProblems[0].problemNumber || '') + '</div>'
          : '');
    } else if (id === 'sync') {
      inner = '<div class="zeyad-pip-w-top"><span>' + (isAr ? 'المزامنة' : 'Sync') + '</span><span class="zeyad-mon-tag ' + (sync.lastError ? 'is-danger' : 'is-success') + '">' + esc(sync.workerStatus || 'stopped') + '</span></div>' +
        '<div class="zeyad-pip-w-sub">' + (isAr ? 'آخر تحديث: ' : 'Last: ') + esc(formatTs(sync.lastSyncAt)) + '</div>';
    } else if (id === 'api') {
      var apiInfo = apiStatusLabel(sync, isAr);
      inner = '<div class="zeyad-pip-w-top"><span>Rental Gate API</span><span class="zeyad-mon-tag ' + apiInfo.cls + '">' + esc(apiInfo.text) + '</span></div>' +
        '<div class="zeyad-pip-w-sub">DB: ' + (sync.dbHealthy ? (Number(sync.dbLatencyMs || 0) + 'ms') : (isAr ? 'خطأ' : 'ERR')) + '</div>';
    } else if (id === 'myday') {
      var tasks = Array.isArray(lists.myDayTasks) ? lists.myDayTasks : [];
      inner = '<div class="zeyad-pip-w-top"><span>' + (isAr ? 'مهام يومي' : 'My Day Tasks') + '</span><strong>' + tasks.length + '</strong></div>' +
        (tasks.length
          ? '<div class="zeyad-pip-w-list">' + tasks.slice(0, size === 'expanded' ? 4 : 2).map(function (t) {
              return '<div class="zeyad-pip-w-sub">• ' + esc(t.title) + '</div>';
            }).join('') + '</div>'
          : '<div class="zeyad-pip-w-sub">' + (isAr ? 'لا توجد مهام مفتوحة' : 'No open tasks') + '</div>');
    } else if (id === 'notifications') {
      var notifs = Array.isArray(lists.notifications) ? lists.notifications : [];
      inner = '<div class="zeyad-pip-w-top"><span>' + (isAr ? 'الإشعارات' : 'Notifications') + '</span><strong>' + notifs.length + '</strong></div>' +
        (notifs.length
          ? '<div class="zeyad-pip-w-list">' + notifs.slice(0, size === 'expanded' ? 3 : 1).map(function (n) {
              return '<div class="zeyad-pip-w-sub">• ' + esc(n.title || n.message || '') + '</div>';
            }).join('') + '</div>'
          : '<div class="zeyad-pip-w-sub">' + (isAr ? 'لا إشعارات جديدة' : 'All caught up') + '</div>');
    } else if (id === 'shortcuts') {
      inner = '<div class="zeyad-pip-w-label">' + (isAr ? 'اختصارات سريعة' : 'Quick Shortcuts') + '</div>' +
        '<div class="zeyad-pip-w-shortcuts">' +
          '<button type="button" class="btn btn-xs" data-pip-go="reservations">' + (isAr ? 'الحجوزات' : 'Bookings') + '</button>' +
          '<button type="button" class="btn btn-xs" data-pip-go="drafts">' + (isAr ? 'مسوداتي' : 'Drafts') + '</button>' +
          '<button type="button" class="btn btn-xs" data-pip-go="knowledge">' + (isAr ? 'المعرفة' : 'KB') + '</button>' +
        '</div>';
    } else if (id === 'ai') {
      inner = '<button type="button" class="btn btn-xs btn-primary zeyad-pip-ai-btn" data-pip-open-ai="1">✦ ' + (isAr ? 'اسأل المساعد الذكي الآن' : 'Ask AI Assistant') + '</button>';
    }

    return '<div class="' + headCls + '" data-pip-widget="' + esc(id) + '">' + inner + '</div>';
  }

  function buildPipBoardHtml(data, cfg, isAr) {
    if (pipLoading && !data) {
      return '<div class="zeyad-pip-empty">' + (isAr ? 'جاري تحميل البيانات...' : 'Loading live data...') + '</div>';
    }
    var visibleIds = cfg.order.filter(function (id) { return !cfg.hidden[id]; });
    if (!visibleIds.length) {
      return '<div class="zeyad-pip-empty">' + (isAr ? 'كل العناصر مخفية — افتح ⚙ لتفعيل ما تريد عرضه.' : 'All widgets hidden — open ⚙ to customize.') + '</div>';
    }
    return '<div class="zeyad-pip-board">' + visibleIds.map(function (id) {
      return buildWidgetHtml(id, cfg, data, isAr);
    }).join('') + '</div>';
  }

  function buildPipSettingsHtml(cfg, isAr) {
    var rows = cfg.order.map(function (id, idx) {
      var def = WIDGET_DEFS.find(function (w) { return w.id === id; });
      if (!def) return '';
      var vis = !cfg.hidden[id];
      var sz = (cfg.sizes && cfg.sizes[id]) || 'compact';
      return (
        '<div class="zeyad-pip-set-row" draggable="true" data-set-drag-id="' + esc(id) + '">' +
          '<span class="zeyad-pip-drag-dots" title="' + (isAr ? 'اسحب لإعادة الترتيب' : 'Drag to reorder') + '">⋮⋮</span>' +
          '<label class="zeyad-pip-set-chk">' +
            '<input type="checkbox" data-set-vis="' + esc(id) + '"' + (vis ? ' checked' : '') + ' /> ' +
            '<span>' + esc(isAr ? def.labelAr : def.labelEn) + '</span>' +
          '</label>' +
          '<div class="zeyad-pip-set-btns">' +
            '<button type="button" class="zeyad-pip-mini-btn" data-set-size="' + esc(id) + '" title="' + (isAr ? 'تبديل الحجم' : 'Toggle size') + '">' + (sz === 'expanded' ? (isAr ? 'كبير' : 'L') : (isAr ? 'صغير' : 'S')) + '</button>' +
            '<button type="button" class="zeyad-pip-mini-btn" data-set-move="' + esc(id) + '" data-dir="-1"' + (idx === 0 ? ' disabled' : '') + '>↑</button>' +
            '<button type="button" class="zeyad-pip-mini-btn" data-set-move="' + esc(id) + '" data-dir="1"' + (idx === cfg.order.length - 1 ? ' disabled' : '') + '>↓</button>' +
          '</div>' +
        '</div>'
      );
    }).join('');

    return (
      '<div class="zeyad-pip-settings-panel" id="zeyad-pip-settings-panel">' +
        '<div class="zeyad-pip-set-head">' +
          '<strong>' + (isAr ? 'تخصيص الشاشة المصغّرة' : 'Customize Mini Screen') + '</strong>' +
          '<button type="button" class="btn btn-xs" id="zeyad-pip-reset-cfg">' + (isAr ? 'إعادة الضبط' : 'Reset') + '</button>' +
        '</div>' +
        '<div class="zeyad-pip-set-controls">' +
          '<label><span>' + (isAr ? 'الخط' : 'Font') + '</span>' +
            '<select id="zeyad-pip-font-sel" class="select zeyad-pip-select">' +
              '<option value="sm"' + (cfg.fontSize === 'sm' ? ' selected' : '') + '>' + (isAr ? 'صغير' : 'Small') + '</option>' +
              '<option value="md"' + (cfg.fontSize === 'md' ? ' selected' : '') + '>' + (isAr ? 'متوسط' : 'Medium') + '</option>' +
              '<option value="lg"' + (cfg.fontSize === 'lg' ? ' selected' : '') + '>' + (isAr ? 'كبير' : 'Large') + '</option>' +
            '</select>' +
          '</label>' +
          '<label><span>' + (isAr ? 'الكثافة' : 'Density') + '</span>' +
            '<select id="zeyad-pip-density-sel" class="select zeyad-pip-select">' +
              '<option value="compact"' + (cfg.density === 'compact' ? ' selected' : '') + '>' + (isAr ? 'مضغوط' : 'Compact') + '</option>' +
              '<option value="comfortable"' + (cfg.density === 'comfortable' ? ' selected' : '') + '>' + (isAr ? 'مريح' : 'Comfortable') + '</option>' +
            '</select>' +
          '</label>' +
          '<label><span>' + (isAr ? 'المظهر' : 'Surface') + '</span>' +
            '<select id="zeyad-pip-surface-sel" class="select zeyad-pip-select">' +
              '<option value="glass"' + (cfg.surface === 'glass' ? ' selected' : '') + '>' + (isAr ? 'زجاجي' : 'Glass') + '</option>' +
              '<option value="solid"' + (cfg.surface === 'solid' ? ' selected' : '') + '>' + (isAr ? 'داكن ثابت' : 'Solid') + '</option>' +
            '</select>' +
          '</label>' +
          '<label><span>' + (isAr ? 'الموضع' : 'Dock') + '</span>' +
            '<select id="zeyad-pip-dock-sel" class="select zeyad-pip-select">' +
              '<option value="bottom-start"' + (cfg.dock === 'bottom-start' ? ' selected' : '') + '>' + (isAr ? 'أسفل يسار/يمين' : 'Bottom Start') + '</option>' +
              '<option value="bottom-end"' + (cfg.dock === 'bottom-end' ? ' selected' : '') + '>' + (isAr ? 'أسفل معاكس' : 'Bottom End') + '</option>' +
              '<option value="top-start"' + (cfg.dock === 'top-start' ? ' selected' : '') + '>' + (isAr ? 'أعلى' : 'Top Start') + '</option>' +
              '<option value="top-end"' + (cfg.dock === 'top-end' ? ' selected' : '') + '>' + (isAr ? 'أعلى معاكس' : 'Top End') + '</option>' +
            '</select>' +
          '</label>' +
        '</div>' +
        '<div class="zeyad-pip-set-list">' + rows + '</div>' +
      '</div>'
    );
  }

  function buildPipBodyHtml(data, tab, isAr) {
    if (tab === 'board') {
      return buildPipBoardHtml(data, pipState.miniScreen, isAr);
    }
    var d = data || {};
    var lists = d.lists || {};
    var sync = d.sync || {};
    if (pipLoading && !data) {
      return '<div class="zeyad-pip-empty">' + (isAr ? 'جاري تحميل البيانات...' : 'Loading live data...') + '</div>';
    }
    if (tab === 'sync') {
      var st = String(sync.workerStatus || sync.status || 'stopped');
      var apiInfo = apiStatusLabel(sync, isAr);
      var logs = Array.isArray(sync.recentLogs) ? sync.recentLogs.slice(0, 4) : [];
      return (
        '<div class="zeyad-pip-sync-box">' +
          '<div class="zeyad-pip-sync-row"><span>' + (isAr ? 'الحالة:' : 'Status:') + '</span><strong>' + esc(st) + '</strong></div>' +
          '<div class="zeyad-pip-sync-row"><span>API:</span><span class="zeyad-mon-tag ' + apiInfo.cls + '">' + esc(apiInfo.text) + '</span></div>' +
          '<div class="zeyad-pip-sync-row"><span>' + (isAr ? 'آخر مزامنة:' : 'Last sync:') + '</span><span>' + esc(formatTs(sync.lastSyncAt)) + '</span></div>' +
          '<div class="zeyad-pip-sync-row"><span>' + (isAr ? 'مستورد / محدث:' : 'Imported / Updated:') + '</span><span>+' + Number(sync.lastImportedCount || 0) + ' / ~' + Number(sync.lastUpdatedCount || 0) + '</span></div>' +
          (sync.lastError ? '<div class="zeyad-pip-err">' + esc(sync.lastError) + '</div>' : '') +
        '</div>' +
        logs.map(function (lg) {
          return '<div class="zeyad-pip-log">' +
            '<span class="zeyad-mon-tag ' + (String(lg.status || '').toLowerCase().indexOf('err') !== -1 ? 'is-danger' : 'is-success') + '">' + esc(lg.status || 'ok') + '</span>' +
            '<span>+' + Number(lg.importedCount || 0) + ' / ~' + Number(lg.updatedCount || 0) + '</span>' +
            '<span class="zeyad-muted">' + esc(formatTs(lg.startedAt)) + '</span>' +
          '</div>';
        }).join('')
      );
    }
    if (tab === 'problems') {
      var prbs = Array.isArray(lists.openProblems) ? lists.openProblems.slice(0, 12) : [];
      if (!prbs.length) return '<div class="zeyad-pip-empty">' + (isAr ? 'لا توجد مشكلات مفتوحة.' : 'No open problems.') + '</div>';
      return prbs.map(function (p) {
        return '<div class="zeyad-pip-item" data-pip-res-num="' + esc(p.reservationNumber || '') + '" data-pip-res-id="' + esc(p.reservationId || '') + '">' +
          '<div class="zeyad-pip-item-top">' +
            '<strong class="zeyad-pip-num">' + esc(p.problemNumber || '—') + '</strong>' +
            '<span class="zeyad-mon-tag is-danger">' + esc(p.priority || (isAr ? 'عاجل' : 'High')) + '</span>' +
          '</div>' +
          '<div class="zeyad-pip-item-main">' + esc(p.customerName || '—') + (p.reservationNumber ? ' · #' + esc(p.reservationNumber) : '') + '</div>' +
          (p.description ? '<div class="zeyad-pip-item-sub">' + esc(p.description) + '</div>' : '') +
        '</div>';
      }).join('');
    }
    var arr = tab === 'today' ? lists.expiringToday : lists.overdueReturn;
    arr = Array.isArray(arr) ? arr.slice(0, 15) : [];
    if (!arr.length) {
      return '<div class="zeyad-pip-empty">' + (tab === 'today'
        ? (isAr ? 'لا توجد حجوزات تنتهي اليوم.' : 'No bookings expiring today.')
        : (isAr ? 'لا توجد حجوزات متأخرة عن الإرجاع.' : 'No overdue returns.')) + '</div>';
    }
    return arr.map(function (it) {
      var dueTxt = [it.endDate || it.startDate || '', it.endTime || ''].filter(Boolean).join(' ');
      return '<button type="button" class="zeyad-pip-item" data-pip-res-id="' + esc(it.id || '') + '" data-pip-res-num="' + esc(it.reservationNumber || '') + '">' +
        '<div class="zeyad-pip-item-top">' +
          '<strong class="zeyad-pip-num">#' + esc(it.reservationNumber || it.id || '—') + '</strong>' +
          '<span class="zeyad-mon-tag ' + (tab === 'today' ? 'is-warning' : 'is-danger') + '">' + esc(it.overdueLabel || it.status || (isAr ? 'اليوم' : 'Today')) + '</span>' +
        '</div>' +
        '<div class="zeyad-pip-item-main">' + esc(it.customerName || '—') + '</div>' +
        '<div class="zeyad-pip-item-sub">' + esc(it.companyName || '—') + (dueTxt ? ' · ' + esc(dueTxt) : '') + '</div>' +
      '</button>';
    }).join('');
  }

  function applyPipSurfaceClasses(el, cfg) {
    if (!el) return;
    el.classList.remove('zeyad-pip-font-sm', 'zeyad-pip-font-md', 'zeyad-pip-font-lg');
    el.classList.add('zeyad-pip-font-' + cfg.fontSize);
    el.classList.toggle('zeyad-pip-density-compact', cfg.density === 'compact');
    el.classList.toggle('zeyad-pip-surface-solid', cfg.surface === 'solid');
    el.classList.remove('dock-bottom-start', 'dock-bottom-end', 'dock-top-start', 'dock-top-end');
    el.classList.add('dock-' + cfg.dock);
  }

  function renderMiniPopout() {
    if (typeof document === 'undefined') return;
    if (!pipEl) {
      pipEl = document.createElement('aside');
      pipEl.id = 'zeyad-mon-pip';
      pipEl.className = 'zeyad-mon-pip';
      pipEl.setAttribute('aria-label', 'Live Monitoring Pop-out');
      document.body.appendChild(pipEl);
    }
    var isAr = !(pipCtx && pipCtx.state && pipCtx.state.lang === 'en');
    var counts = getPipAlertCount(pipData);
    var clk = formatRiyadhClock(new Date());
    var hasDocPip = typeof window !== 'undefined' && Boolean(window.documentPictureInPicture && window.documentPictureInPicture.requestWindow);
    var cfg = pipState.miniScreen;

    pipEl.hidden = !pipState.open;
    pipEl.classList.toggle('is-open', pipState.open);
    pipEl.classList.toggle('is-minimized', pipState.minimized);
    applyPipSurfaceClasses(pipEl, cfg);
    if (!pipState.open) {
      stopPipTimers();
      return;
    }

    if (pipState.minimized) {
      pipEl.innerHTML =
        '<div class="zeyad-pip-minibar" id="zeyad-mon-pip-drag">' +
          '<span class="zeyad-pip-live-dot" aria-hidden="true"></span>' +
          '<span class="zeyad-pip-min-title">' + (isAr ? 'المراقبة' : 'Monitor') + '</span>' +
          '<span class="zeyad-pip-min-pill is-danger" title="' + (isAr ? 'متأخرة الإرجاع' : 'Overdue') + '">' + counts.overdue + '</span>' +
          '<span class="zeyad-pip-min-pill is-warning" title="' + (isAr ? 'تنتهي اليوم' : 'Today') + '">' + counts.today + '</span>' +
          '<span class="zeyad-pip-min-pill is-info" title="' + (isAr ? 'مشكلات مفتوحة' : 'Problems') + '">' + counts.problems + '</span>' +
          '<span class="zeyad-pip-clock" id="zeyad-pip-clock">' + esc(clk.time) + '</span>' +
          '<button type="button" class="zeyad-pip-icon-btn" id="zeyad-pip-restore" title="' + (isAr ? 'توسيع' : 'Restore') + '">□</button>' +
          '<button type="button" class="zeyad-pip-icon-btn" id="zeyad-pip-close" title="' + (isAr ? 'إغلاق' : 'Close') + '">×</button>' +
        '</div>';
    } else {
      pipEl.innerHTML =
        '<header class="zeyad-pip-head" id="zeyad-mon-pip-drag">' +
          '<div class="zeyad-pip-title-row">' +
            '<span class="zeyad-pip-live-dot" aria-hidden="true"></span>' +
            '<strong>' + (isAr ? 'الشاشة المصغّرة' : 'Mini Monitor') + '</strong>' +
            '<span class="zeyad-pip-clock" id="zeyad-pip-clock">' + esc(clk.time) + '</span>' +
          '</div>' +
          '<div class="zeyad-pip-actions">' +
            '<button type="button" class="zeyad-pip-icon-btn' + (pipSettingsOpen ? ' is-active' : '') + '" id="zeyad-pip-settings-btn" title="' + (isAr ? 'تخصيص العناصر' : 'Customize') + '">⚙</button>' +
            '<button type="button" class="zeyad-pip-icon-btn" id="zeyad-pip-refresh" title="' + (isAr ? 'تحديث الآن' : 'Refresh') + '">↻</button>' +
            '<button type="button" class="zeyad-pip-icon-btn" id="zeyad-pip-ai" title="' + (isAr ? 'اسأل المساعد الذكي' : 'Ask AI') + '">✦</button>' +
            (hasDocPip ? '<button type="button" class="zeyad-pip-icon-btn" id="zeyad-pip-docpip" title="' + (isAr ? 'نافذة عائمة خارج المتصفح' : 'External PiP window') + '">⧉</button>' : '') +
            '<button type="button" class="zeyad-pip-icon-btn" id="zeyad-pip-expand" title="' + (isAr ? 'فتح الشاشة الكاملة' : 'Open full screen') + '">⤢</button>' +
            '<button type="button" class="zeyad-pip-icon-btn" id="zeyad-pip-minimize" title="' + (isAr ? 'تصغير لشريط' : 'Minimize') + '">–</button>' +
            '<button type="button" class="zeyad-pip-icon-btn" id="zeyad-pip-close" title="' + (isAr ? 'إغلاق' : 'Close') + '">×</button>' +
          '</div>' +
        '</header>' +
        (pipError ? '<div class="zeyad-pip-err-bar"><span>' + esc(pipError) + '</span><button type="button" class="zeyad-pip-mini-btn" id="zeyad-pip-retry">' + (isAr ? 'إعادة' : 'Retry') + '</button></div>' : '') +
        (pipSettingsOpen ? buildPipSettingsHtml(cfg, isAr) : '') +
        '<div class="zeyad-pip-tabs">' +
          '<button type="button" class="zeyad-pip-tab' + (pipState.tab === 'board' ? ' is-active' : '') + '" data-pip-tab="board">' + (isAr ? 'لوحتي' : 'Board') + '</button>' +
          '<button type="button" class="zeyad-pip-tab' + (pipState.tab === 'overdue' ? ' is-active' : '') + '" data-pip-tab="overdue">' + (isAr ? 'متأخرة' : 'Overdue') + ' (' + counts.overdue + ')</button>' +
          '<button type="button" class="zeyad-pip-tab' + (pipState.tab === 'today' ? ' is-active' : '') + '" data-pip-tab="today">' + (isAr ? 'اليوم' : 'Today') + ' (' + counts.today + ')</button>' +
          '<button type="button" class="zeyad-pip-tab' + (pipState.tab === 'problems' ? ' is-active' : '') + '" data-pip-tab="problems">' + (isAr ? 'مشكلات' : 'Issues') + ' (' + counts.problems + ')</button>' +
          '<button type="button" class="zeyad-pip-tab' + (pipState.tab === 'sync' ? ' is-active' : '') + '" data-pip-tab="sync">' + (isAr ? 'المزامنة' : 'Sync') + '</button>' +
        '</div>' +
        '<div class="zeyad-pip-body">' + buildPipBodyHtml(pipData, pipState.tab, isAr) + '</div>' +
        '<footer class="zeyad-pip-footer">' +
          '<span class="zeyad-pip-updated">' + (pipData && pipData.serverTime ? ((isAr ? 'تحديث: ' : 'Updated: ') + esc(formatTs(pipData.serverTime))) : (isAr ? 'مراقبة حية' : 'Live feed')) + '</span>' +
          '<select id="zeyad-pip-refresh-sel" class="select zeyad-pip-select" aria-label="' + (isAr ? 'معدل تحديث النافذة المصغرة' : 'Pop-out refresh') + '">' +
            '<option value="15"' + (pipState.refreshSec === 15 ? ' selected' : '') + '>15s</option>' +
            '<option value="30"' + (pipState.refreshSec === 30 ? ' selected' : '') + '>30s</option>' +
            '<option value="60"' + (pipState.refreshSec === 60 ? ' selected' : '') + '>1m</option>' +
            '<option value="120"' + (pipState.refreshSec === 120 ? ' selected' : '') + '>2m</option>' +
            '<option value="0"' + (pipState.refreshSec === 0 ? ' selected' : '') + '>' + (isAr ? 'إيقاف' : 'Off') + '</option>' +
          '</select>' +
        '</footer>';
    }

    if (pipState.left !== null && pipState.top !== null) {
      var clamped = clampPipPosition(pipState.left, pipState.top, pipEl);
      pipEl.style.left = clamped.left + 'px';
      pipEl.style.top = clamped.top + 'px';
      pipEl.style.right = 'auto';
      pipEl.style.bottom = 'auto';
      pipEl.style.insetInlineStart = 'auto';
    } else {
      pipEl.style.left = '';
      pipEl.style.top = '';
      pipEl.style.right = '';
      pipEl.style.bottom = '';
      pipEl.style.insetInlineStart = '';
    }

    bindPipEvents();
    updateFabBadge(pipData);
  }

  function loadPipSnapshot(force) {
    pipLoading = !pipData;
    invokeApi(pipCtx && pipCtx.api, 'getLiveMonitoringData', force ? { _bypassCache: true } : {}).then(function (resp) {
      if (resp && resp.success === false) {
        pipError = resp.error || resp.message || 'تعذر تحديث البيانات';
        pipLoading = false;
        if (pipState.open) renderMiniPopout();
        return;
      }
      var data = (resp && resp.data) ? resp.data : resp;
      if (data && typeof data === 'object' && data.counts) {
        pipData = data;
        pipError = '';
        saveSnapshotCache(data);
      }
      pipLoading = false;
      if (pipState.open) renderMiniPopout();
      else updateFabBadge(pipData);
    }).catch(function (err) {
      pipError = String((err && err.message) || 'تعذر الاتصال بالخادم');
      pipLoading = false;
      if (pipState.open) renderMiniPopout();
    });
  }

  function schedulePipTimers() {
    stopPipTimers();
    if (!pipState.open) return;
    pipClockTimer = setInterval(function () {
      if (!pipState.open || !pipEl) {
        stopPipTimers();
        return;
      }
      var t = formatRiyadhClock(new Date()).time;
      var cEl = pipEl.querySelector('#zeyad-pip-clock');
      if (cEl) cEl.textContent = t;
      var wEl = pipEl.querySelector('#zeyad-pip-w-clock');
      if (wEl) wEl.textContent = t;
    }, 1000);
    if (pipState.refreshSec > 0) {
      pipTimer = setInterval(function () {
        if (!pipState.open) {
          stopPipTimers();
          return;
        }
        loadPipSnapshot(false);
      }, pipState.refreshSec * 1000);
    }
  }

  function openDocumentPipWindow() {
    if (typeof window === 'undefined' || !window.documentPictureInPicture || !window.documentPictureInPicture.requestWindow) {
      return;
    }
    var isAr = !(pipCtx && pipCtx.state && pipCtx.state.lang === 'en');
    window.documentPictureInPicture.requestWindow({ width: 390, height: 480 }).then(function (win) {
      var doc = win.document;
      doc.documentElement.setAttribute('dir', isAr ? 'rtl' : 'ltr');
      doc.documentElement.setAttribute('lang', isAr ? 'ar' : 'en');
      doc.title = isAr ? 'المراقبة المباشرة — ZEYAD OPS' : 'Live Monitor — ZEYAD OPS';
      doc.body.style.cssText = 'margin:0;padding:12px;background:#0e0b0d;color:#f8fafc;font-family:system-ui,-apple-system,sans-serif;';
      var box = doc.createElement('div');
      box.innerHTML =
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;border-bottom:1px solid rgba(255,255,255,0.12);padding-bottom:8px;">' +
          '<strong style="color:#fb7185;">' + (isAr ? 'المراقبة المباشرة' : 'Live Monitor') + '</strong>' +
          '<span style="font-size:12px;color:#cbd5e1;">' + esc(formatRiyadhClock(new Date()).time) + '</span>' +
        '</div>' +
        '<div style="display:flex;flex-direction:column;gap:8px;font-size:13px;">' + buildPipBodyHtml(pipData, pipState.tab, isAr) + '</div>';
      doc.body.appendChild(box);
      closeMiniPopout();
    }).catch(function () {});
  }

  function bindPipEvents() {
    if (!pipEl) return;
    var dragHandle = pipEl.querySelector('#zeyad-mon-pip-drag');
    if (dragHandle) {
      dragHandle.addEventListener('pointerdown', function (ev) {
        if (ev.target && ev.target.closest('button, select, option')) return;
        var rect = pipEl.getBoundingClientRect();
        var startX = ev.clientX;
        var startY = ev.clientY;
        var origL = rect.left;
        var origT = rect.top;
        dragHandle.setPointerCapture && dragHandle.setPointerCapture(ev.pointerId);
        function onMove(mv) {
          var pos = clampPipPosition(origL + (mv.clientX - startX), origT + (mv.clientY - startY), pipEl);
          pipState.left = pos.left;
          pipState.top = pos.top;
          pipEl.style.left = pos.left + 'px';
          pipEl.style.top = pos.top + 'px';
          pipEl.style.right = 'auto';
          pipEl.style.bottom = 'auto';
          pipEl.style.insetInlineStart = 'auto';
        }
        function onUp() {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          savePipState(false);
        }
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
    }

    var closeBtn = pipEl.querySelector('#zeyad-pip-close');
    if (closeBtn) closeBtn.addEventListener('click', closeMiniPopout);

    var minBtn = pipEl.querySelector('#zeyad-pip-minimize');
    if (minBtn) {
      minBtn.addEventListener('click', function () {
        pipState.minimized = true;
        savePipState(false);
        renderMiniPopout();
      });
    }

    var restoreBtn = pipEl.querySelector('#zeyad-pip-restore');
    if (restoreBtn) {
      restoreBtn.addEventListener('click', function () {
        pipState.minimized = false;
        savePipState(false);
        renderMiniPopout();
      });
    }

    var setBtn = pipEl.querySelector('#zeyad-pip-settings-btn');
    if (setBtn) {
      setBtn.addEventListener('click', function () {
        pipSettingsOpen = !pipSettingsOpen;
        renderMiniPopout();
      });
    }

    var refreshBtn = pipEl.querySelector('#zeyad-pip-refresh');
    if (refreshBtn) refreshBtn.addEventListener('click', function () { loadPipSnapshot(true); });

    var retryBtn = pipEl.querySelector('#zeyad-pip-retry');
    if (retryBtn) retryBtn.addEventListener('click', function () { loadPipSnapshot(true); });

    var aiBtn = pipEl.querySelector('#zeyad-pip-ai');
    if (aiBtn) {
      aiBtn.addEventListener('click', function () {
        if (root.RGAiAssistant && typeof root.RGAiAssistant.toggleDrawer === 'function') {
          root.RGAiAssistant.toggleDrawer(true, { state: pipCtx.state, api: pipCtx.api || root.RGApi });
        }
      });
    }

    var docPipBtn = pipEl.querySelector('#zeyad-pip-docpip');
    if (docPipBtn) docPipBtn.addEventListener('click', openDocumentPipWindow);

    var expandBtn = pipEl.querySelector('#zeyad-pip-expand');
    if (expandBtn) {
      expandBtn.addEventListener('click', function () {
        if (pipCtx && typeof pipCtx.navigate === 'function') pipCtx.navigate('monitoring');
        else if (typeof window !== 'undefined') window.location.hash = 'monitoring';
      });
    }

    pipEl.querySelectorAll('[data-pip-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        pipState.tab = btn.getAttribute('data-pip-tab') || 'board';
        savePipState(false);
        renderMiniPopout();
      });
    });

    pipEl.querySelectorAll('[data-pip-res-id], [data-pip-res-num]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.getAttribute('data-pip-res-id') || '';
        var num = btn.getAttribute('data-pip-res-num') || '';
        if (pipCtx && typeof pipCtx.openReservationDetails === 'function' && id) {
          pipCtx.openReservationDetails(id);
        } else if (pipCtx && typeof pipCtx.navigate === 'function') {
          pipCtx.navigate('reservations', { search: num });
        }
      });
    });

    pipEl.querySelectorAll('[data-pip-go]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var route = btn.getAttribute('data-pip-go');
        if (pipCtx && typeof pipCtx.navigate === 'function' && route) pipCtx.navigate(route);
      });
    });

    pipEl.querySelectorAll('[data-pip-open-ai]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (root.RGAiAssistant && typeof root.RGAiAssistant.toggleDrawer === 'function') {
          root.RGAiAssistant.toggleDrawer(true, { state: pipCtx.state, api: pipCtx.api || root.RGApi });
        }
      });
    });

    var sel = pipEl.querySelector('#zeyad-pip-refresh-sel');
    if (sel) {
      sel.addEventListener('change', function () {
        pipState.refreshSec = Number(sel.value) || 0;
        savePipState(true);
        schedulePipTimers();
      });
    }

    // Settings panel bindings
    var resetBtn = pipEl.querySelector('#zeyad-pip-reset-cfg');
    if (resetBtn) {
      resetBtn.addEventListener('click', function () {
        pipState.miniScreen = getDefaultMiniConfig();
        pipState.refreshSec = pipState.miniScreen.refreshSec;
        pipState.left = null;
        pipState.top = null;
        savePipState(true);
        schedulePipTimers();
        renderMiniPopout();
      });
    }

    var bindSel = function (selector, key) {
      var el = pipEl.querySelector(selector);
      if (!el) return;
      el.addEventListener('change', function () {
        pipState.miniScreen[key] = el.value;
        if (key === 'dock') {
          pipState.left = null;
          pipState.top = null;
        }
        pipState.miniScreen = normalizeMiniConfig(pipState.miniScreen);
        savePipState(true);
        renderMiniPopout();
      });
    };
    bindSel('#zeyad-pip-font-sel', 'fontSize');
    bindSel('#zeyad-pip-density-sel', 'density');
    bindSel('#zeyad-pip-surface-sel', 'surface');
    bindSel('#zeyad-pip-dock-sel', 'dock');

    pipEl.querySelectorAll('[data-set-vis]').forEach(function (chk) {
      chk.addEventListener('change', function () {
        var id = chk.getAttribute('data-set-vis');
        if (chk.checked) delete pipState.miniScreen.hidden[id];
        else pipState.miniScreen.hidden[id] = true;
        savePipState(true);
        renderMiniPopout();
      });
    });

    pipEl.querySelectorAll('[data-set-size]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.getAttribute('data-set-size');
        pipState.miniScreen.sizes[id] = pipState.miniScreen.sizes[id] === 'expanded' ? 'compact' : 'expanded';
        savePipState(true);
        renderMiniPopout();
      });
    });

    pipEl.querySelectorAll('[data-set-move]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.getAttribute('data-set-move');
        var dir = Number(btn.getAttribute('data-dir') || 0);
        var arr = pipState.miniScreen.order;
        var idx = arr.indexOf(id);
        var nextIdx = idx + dir;
        if (idx === -1 || nextIdx < 0 || nextIdx >= arr.length) return;
        arr.splice(idx, 1);
        arr.splice(nextIdx, 0, id);
        savePipState(true);
        renderMiniPopout();
      });
    });

    // HTML5 drag-and-drop reorder inside settings panel
    var draggingId = '';
    pipEl.querySelectorAll('[data-set-drag-id]').forEach(function (row) {
      row.addEventListener('dragstart', function () {
        draggingId = row.getAttribute('data-set-drag-id') || '';
        row.classList.add('is-dragging');
      });
      row.addEventListener('dragend', function () {
        draggingId = '';
        row.classList.remove('is-dragging');
      });
      row.addEventListener('dragover', function (e) {
        e.preventDefault();
      });
      row.addEventListener('drop', function (e) {
        e.preventDefault();
        var targetId = row.getAttribute('data-set-drag-id') || '';
        if (!draggingId || !targetId || draggingId === targetId) return;
        var arr = pipState.miniScreen.order;
        var fromIdx = arr.indexOf(draggingId);
        var toIdx = arr.indexOf(targetId);
        if (fromIdx === -1 || toIdx === -1) return;
        arr.splice(fromIdx, 1);
        arr.splice(toIdx, 0, draggingId);
        savePipState(true);
        renderMiniPopout();
      });
    });
  }

  function openMiniPopout(ctx) {
    if (ctx && typeof ctx === 'object') {
      pipCtx = Object.assign({}, pipCtx, ctx);
      if (ctx.data) pipData = ctx.data;
    }
    if (!pipData) pipData = loadSnapshotCache();
    pipState.open = true;
    pipState.minimized = false;
    savePipState(false);
    loadServerMiniPrefs();
    renderMiniPopout();
    schedulePipTimers();
    loadPipSnapshot(false);
  }

  function closeMiniPopout() {
    pipState.open = false;
    pipSettingsOpen = false;
    savePipState(false);
    stopPipTimers();
    if (pipEl) {
      pipEl.hidden = true;
      pipEl.classList.remove('is-open');
    }
  }

  function toggleMiniPopout(ctx) {
    if (pipState.open) closeMiniPopout();
    else openMiniPopout(ctx);
  }

  function mountMiniLauncher(ctx) {
    if (typeof document === 'undefined') return;
    loadPipState();
    pipCtx = Object.assign({}, pipCtx, ctx || {});
    if (ctx && ctx.data) pipData = ctx.data;
    else if (!pipData) pipData = loadSnapshotCache();
    if (!document.getElementById('zeyad-mon-fab')) {
      var fab = document.createElement('button');
      fab.type = 'button';
      fab.id = 'zeyad-mon-fab';
      fab.className = 'zeyad-mon-fab';
      fab.setAttribute('aria-label', 'Live Monitoring Pop-out');
      fab.title = 'شاشة المراقبة المصغّرة القابلة للتخصيص — ZEYAD';
      fab.innerHTML =
        '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
          '<path d="M3 12h4l3-8 4 16 3-8h4"/>' +
        '</svg>' +
        '<span class="zeyad-mon-fab-badge" id="zeyad-mon-fab-badge" hidden></span>';
      fab.addEventListener('click', function () {
        toggleMiniPopout(pipCtx);
      });
      document.body.appendChild(fab);
    }
    loadServerMiniPrefs();
    if (pipState.open) {
      renderMiniPopout();
      schedulePipTimers();
      loadPipSnapshot(false);
    } else if (pipData) {
      updateFabBadge(pipData);
    }
  }

  root.RGMonitoring = {
    render: render,
    stop: stopTimers,
    openMiniPopout: openMiniPopout,
    closeMiniPopout: closeMiniPopout,
    toggleMiniPopout: toggleMiniPopout,
    mountMiniLauncher: mountMiniLauncher,
    clampPipPosition: clampPipPosition,
    getDefaultMiniConfig: getDefaultMiniConfig,
    normalizeMiniConfig: normalizeMiniConfig,
    getWidgetDefinitions: function () { return WIDGET_DEFS.slice(); },
    invokeApi: invokeApi,
    getPipState: function () { return Object.assign({}, pipState, { miniScreen: Object.assign({}, pipState.miniScreen) }); }
  };
})(typeof window !== 'undefined' ? window : globalThis);
