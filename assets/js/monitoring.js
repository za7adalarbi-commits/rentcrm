/* ZEYAD Personal Operations Center — Live Monitoring Screen */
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
  var pipStateKey = 'zeyad_mon_pip_state';
  var pipState = {
    open: false,
    minimized: false,
    tab: 'overdue',
    refreshSec: 30,
    left: null,
    top: null
  };
  var currentRefreshSec = 30;
  var currentTab = 'overdue';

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
      }
    } catch (_e) {}
  }

  function savePipState() {
    try {
      localStorage.setItem(pipStateKey, JSON.stringify(pipState));
    } catch (_e) {}
  }

  function clampPipPosition(left, top, el) {
    var vw = (typeof window !== 'undefined' && window.innerWidth) || 1280;
    var vh = (typeof window !== 'undefined' && window.innerHeight) || 800;
    var w = (el && el.offsetWidth) || 360;
    var h = (el && el.offsetHeight) || 120;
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
      var num = esc(item.reservationNumber || item.id || '—');
      var customer = esc(item.customerName || '—');
      var company = esc(item.companyName || '—');
      var dateLabel = esc([item.endDate || item.startDate || '', item.endTime || ''].filter(Boolean).join(' ') || '—');
      var badgeText = esc(item.overdueLabel || item.status || '—');
      var sevClass = item.overdueLabel ? 'is-danger' : 'is-warning';
      return (
        '<tr>' +
          '<td><button type="button" class="zeyad-mon-res-link" data-open-res="' + esc(item.id || '') + '" data-res-num="' + num + '">#' + num + '</button></td>' +
          '<td>' + customer + '</td>' +
          '<td>' + company + '</td>' +
          '<td dir="ltr" style="text-align:right">' + dateLabel + '</td>' +
          '<td><span class="zeyad-mon-tag ' + sevClass + '">' + badgeText + '</span></td>' +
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
            '<th>' + (isAr ? 'الحالة' : 'Status') + '</th>' +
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
      var sev = (pr.includes('عاجل') || pr.includes('high') || pr.includes('urgent') || pr.includes('مرتفع')) ? 'is-danger' : 'is-warning';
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

  function renderSyncPanel(sync, isAr) {
    sync = sync || {};
    var statusText = String(sync.workerStatus || sync.status || 'Idle');
    var apiOk = Boolean(sync.apiConfigured || sync.hasRgToken);
    var healthy = Boolean(sync.dbHealthy !== false && apiOk);
    var logs = Array.isArray(sync.recentLogs) ? sync.recentLogs : [];
    var logsHtml = logs.length
      ? logs.slice(0, 8).map(function (lg) {
          var lSt = String(lg.status || '').toLowerCase();
          var cls = lSt.includes('fail') || lSt.includes('err') ? 'is-danger' : 'is-success';
          return (
            '<div class="zeyad-sync-log-row">' +
              '<span class="zeyad-mon-tag ' + cls + '">' + esc(lg.status || '—') + '</span>' +
              '<span>' + esc(lg.triggerType || 'manual') + '</span>' +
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
          '<strong class="zeyad-mon-sync-val ' + (healthy ? 'is-ok' : 'is-warn') + '">' + esc(statusText) + '</strong>' +
          '<small>' + (apiOk ? (isAr ? 'التوكن مضبوط على الخادم' : 'Server token configured') : (isAr ? 'التوكن غير مضبوط' : 'Token missing')) + '</small>' +
        '</div>' +
        '<div class="zeyad-mon-sync-card">' +
          '<span class="zeyad-mon-sync-label">' + (isAr ? 'آخر مزامنة ناجحة' : 'Last Sync') + '</span>' +
          '<strong class="zeyad-mon-sync-val">' + esc(formatTs(sync.lastSyncAt)) + '</strong>' +
          '<small>' + (isAr ? 'مستورد: ' : 'Imported: ') + Number(sync.lastImportedCount || 0) + ' • ' + (isAr ? 'محدث: ' : 'Updated: ') + Number(sync.lastUpdatedCount || 0) + '</small>' +
        '</div>' +
        '<div class="zeyad-mon-sync-card">' +
          '<span class="zeyad-mon-sync-label">' + (isAr ? 'آخر فحص تلقائي قادم' : 'Next Scheduled Run') + '</span>' +
          '<strong class="zeyad-mon-sync-val">' + esc(formatTs(sync.nextRunAt)) + '</strong>' +
          '<small>' + (isAr ? 'فشل آخر دورة: ' : 'Failed: ') + Number(sync.lastFailedCount || 0) + '</small>' +
        '</div>' +
      '</div>' +
      (sync.lastError ? '<div class="zeyad-mon-alert-danger">' + esc(sync.lastError) + '</div>' : '') +
      '<div class="zeyad-sync-logs-list">' + logsHtml + '</div>'
    );
  }

  function render(container, ctx) {
    if (!container) return;
    stopTimers();
    ctx = ctx || {};
    var lang = (ctx.state && ctx.state.lang === 'en') ? 'en' : 'ar';
    var isAr = lang === 'ar';
    var api = ctx.api || root.RGApi;

    var latestData = ctx.data || null;
    var isLoading = !latestData;

    function buildHtml() {
      var d = latestData || {};
      var c = d.counts || {};
      var lists = d.lists || {};
      var sync = d.sync || {};
      var clk = formatRiyadhClock(new Date());

      var kpis = [
        { key: 'overdue', label: isAr ? 'متأخرة عن الإرجاع' : 'Overdue Return', val: Number(c.overdueReturn || 0), tone: 'danger' },
        { key: 'today', label: isAr ? 'تنتهي اليوم' : 'Expiring Today', val: Number(c.expiringToday || 0), tone: 'danger' },
        { key: 'h24', label: isAr ? 'خلال 24 ساعة' : 'Next 24h', val: Number(c.expiring24h || 0), tone: 'warning' },
        { key: 'h48', label: isAr ? 'خلال 48 ساعة' : 'Next 48h', val: Number(c.expiring48h || 0), tone: 'warning' },
        { key: 'd7', label: isAr ? 'خلال 7 أيام' : 'Next 7 Days', val: Number(c.expiring7d || 0), tone: 'info' },
        { key: 'pickup', label: isAr ? 'متأخرة عن الاستلام' : 'Overdue Pickup', val: Number(c.overduePickup || 0), tone: 'danger' },
        { key: 'stale', label: isAr ? 'غير محدثة (+48س)' : 'Stale 48h+', val: Number(c.staleBookings || 0), tone: 'muted' },
        { key: 'followups', label: isAr ? 'متابعات مستحقة/متأخرة' : 'Due Follow-ups', val: Number((c.dueFollowUps || 0) + (c.overdueFollowUps || 0) + (c.urgentFollowUps || 0)), tone: 'warning' },
        { key: 'problems', label: isAr ? 'مشكلات مفتوحة' : 'Open Problems', val: Number(c.openProblems || 0), tone: 'danger' }
      ];

      var kpiHtml = kpis.map(function (k) {
        var activeCls = (currentTab === k.key) ? ' is-active' : '';
        return (
          '<button type="button" class="zeyad-mon-kpi tone-' + k.tone + activeCls + '" data-mon-tab="' + k.key + '">' +
            '<span class="zeyad-mon-kpi-val">' + k.val + '</span>' +
            '<span class="zeyad-mon-kpi-label">' + esc(k.label) + '</span>' +
          '</button>'
        );
      }).join('');

      var tabs = [
        { key: 'overdue', label: isAr ? 'متأخرة الإرجاع' : 'Overdue Return', count: Number(c.overdueReturn || 0) },
        { key: 'today', label: isAr ? 'تنتهي اليوم' : 'Today', count: Number(c.expiringToday || 0) },
        { key: 'h24', label: isAr ? 'خلال 24 ساعة' : '24h', count: Number(c.expiring24h || 0) },
        { key: 'h48', label: isAr ? 'خلال 48 ساعة' : '48h', count: Number(c.expiring48h || 0) },
        { key: 'd7', label: isAr ? 'خلال 7 أيام' : '7 Days', count: Number(c.expiring7d || 0) },
        { key: 'pickup', label: isAr ? 'تأخر الاستلام' : 'Overdue Pickup', count: Number(c.overduePickup || 0) },
        { key: 'stale', label: isAr ? 'غير محدثة' : 'Stale', count: Number(c.staleBookings || 0) },
        { key: 'followups', label: isAr ? 'المتابعات' : 'Follow-ups', count: Number((c.overdueFollowUps || 0) + (c.dueFollowUps || 0) + (c.urgentFollowUps || 0)) },
        { key: 'problems', label: isAr ? 'المشكلات' : 'Problems', count: Number(c.openProblems || 0) },
        { key: 'sync', label: isAr ? 'صحة المزامنة' : 'Sync Health', count: null }
      ];

      var tabsHtml = tabs.map(function (t) {
        return (
          '<button type="button" class="zeyad-mon-tab' + (currentTab === t.key ? ' is-active' : '') + '" data-mon-tab="' + t.key + '">' +
            esc(t.label) +
            (t.count !== null ? ' <span class="zeyad-tab-count">' + t.count + '</span>' : '') +
          '</button>'
        );
      }).join('');

      var bodyHtml = '';
      if (isLoading) {
        bodyHtml = '<div class="zeyad-mon-loading">' + (isAr ? 'جاري تحميل بيانات المراقبة المباشرة...' : 'Loading live monitoring snapshot...') + '</div>';
      } else if (currentTab === 'overdue') {
        bodyHtml = renderReservationsTable(lists.overdueReturn, isAr ? 'لا توجد حجوزات متأخرة عن الإرجاع حالياً.' : 'No overdue returns.', isAr);
      } else if (currentTab === 'today') {
        bodyHtml = renderReservationsTable(lists.expiringToday, isAr ? 'لا توجد حجوزات تنتهي اليوم.' : 'No bookings expiring today.', isAr);
      } else if (currentTab === 'h24') {
        bodyHtml = renderReservationsTable(lists.expiring24h, isAr ? 'لا توجد حجوزات تنتهي خلال 24 ساعة.' : 'None in next 24h.', isAr);
      } else if (currentTab === 'h48') {
        bodyHtml = renderReservationsTable(lists.expiring48h, isAr ? 'لا توجد حجوزات تنتهي خلال 48 ساعة.' : 'None in next 48h.', isAr);
      } else if (currentTab === 'd7') {
        bodyHtml = renderReservationsTable(lists.expiring7d, isAr ? 'لا توجد حجوزات تنتهي خلال 7 أيام.' : 'None in next 7 days.', isAr);
      } else if (currentTab === 'pickup') {
        bodyHtml = renderReservationsTable(lists.overduePickup, isAr ? 'لا توجد حجوزات متأخرة عن الاستلام.' : 'No overdue pickups.', isAr);
      } else if (currentTab === 'stale') {
        bodyHtml = renderReservationsTable(lists.staleBookings, isAr ? 'لا توجد حجوزات غير محدثة منذ أكثر من 48 ساعة.' : 'No stale bookings.', isAr);
      } else if (currentTab === 'followups') {
        var fuAll = [].concat(
          lists.overdueFollowUps || [],
          lists.urgentFollowUps || [],
          lists.dueFollowUps || [],
          lists.waitingReplyFollowUps || []
        );
        bodyHtml = renderFollowUpsTable(fuAll, isAr);
      } else if (currentTab === 'problems') {
        bodyHtml = renderProblemsTable(lists.openProblems, isAr);
      } else {
        bodyHtml = renderSyncPanel(sync, isAr);
      }

      return (
        '<section class="zeyad-monitoring-root" id="zeyad-monitoring-screen">' +
          '<header class="zeyad-mon-header">' +
            '<div class="zeyad-mon-title-wrap">' +
              '<h2 class="zeyad-mon-title">' + (isAr ? 'شاشة المراقبة المباشرة' : 'Live Monitoring Screen') + '</h2>' +
              '<div class="zeyad-mon-meta">' +
                '<span id="zeyad-mon-clock" class="zeyad-mon-clock">' + esc(clk.time) + '</span>' +
                '<span id="zeyad-mon-date" class="zeyad-mon-date">' + esc(clk.date) + '</span>' +
                (d.serverTime ? '<span class="zeyad-mon-updated">' + (isAr ? 'آخر تحديث: ' : 'Updated: ') + esc(formatTs(d.serverTime)) + '</span>' : '') +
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
              '<button type="button" class="btn btn-sm" id="zeyad-mon-popout-btn" title="' + (isAr ? 'تحويل إلى نافذة مراقبة عائمة مصغّرة' : 'Pop out mini monitoring window') + '">' + (isAr ? 'نافذة مصغّرة' : 'Pop-out') + '</button>' +
              '<button type="button" class="btn btn-sm btn-primary" id="zeyad-mon-fs-btn">' + (isAr ? 'ملء الشاشة' : 'Full Screen') + '</button>' +
            '</div>' +
          '</header>' +
          '<div class="zeyad-mon-kpi-strip">' + kpiHtml + '</div>' +
          '<div class="zeyad-mon-tabs-bar">' + tabsHtml + '</div>' +
          '<div class="zeyad-mon-panel">' + bodyHtml + '</div>' +
        '</section>'
      );
    }

    function bindEvents() {
      container.querySelectorAll('[data-mon-tab]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          currentTab = btn.getAttribute('data-mon-tab') || 'overdue';
          container.innerHTML = buildHtml();
          bindEvents();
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
          loadSnapshot();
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

    function loadSnapshot() {
      if (!api || typeof api.call !== 'function') {
        isLoading = false;
        container.innerHTML = buildHtml();
        bindEvents();
        return;
      }
      isLoading = !latestData;
      api.call('getLiveMonitoringData', {}).then(function (resp) {
        if (!container.isConnected) {
          stopTimers();
          return;
        }
        latestData = (resp && resp.data) ? resp.data : resp;
        isLoading = false;
        container.innerHTML = buildHtml();
        bindEvents();
      }).catch(function () {
        if (!container.isConnected) {
          stopTimers();
          return;
        }
        isLoading = false;
        container.innerHTML = buildHtml();
        bindEvents();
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
          loadSnapshot();
        }, currentRefreshSec * 1000);
      }
    }

    container.innerHTML = buildHtml();
    bindEvents();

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
    if (!latestData) {
      loadSnapshot();
    }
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
      overdue: Number(c.overdueReturn || 0),
      today: Number(c.expiringToday || 0),
      followups: Number((c.dueFollowUps || 0) + (c.overdueFollowUps || 0) + (c.urgentFollowUps || 0)),
      problems: Number(c.openProblems || 0)
    };
  }

  function buildPipBodyHtml(data, tab, isAr) {
    var d = data || {};
    var lists = d.lists || {};
    var sync = d.sync || {};
    if (pipLoading && !data) {
      return '<div class="zeyad-pip-empty">' + (isAr ? 'جاري تحميل البيانات...' : 'Loading live data...') + '</div>';
    }
    if (tab === 'sync') {
      var st = String(sync.workerStatus || sync.status || 'Idle');
      var apiOk = Boolean(sync.apiConfigured || sync.hasRgToken);
      var logs = Array.isArray(sync.recentLogs) ? sync.recentLogs.slice(0, 4) : [];
      return (
        '<div class="zeyad-pip-sync-box">' +
          '<div class="zeyad-pip-sync-row"><span>' + (isAr ? 'الحالة:' : 'Status:') + '</span><strong class="' + (apiOk ? 'is-ok' : 'is-warn') + '">' + esc(st) + '</strong></div>' +
          '<div class="zeyad-pip-sync-row"><span>' + (isAr ? 'التوكن:' : 'Token:') + '</span><span>' + (apiOk ? (isAr ? 'مضبوط' : 'Configured') : (isAr ? 'مفقود' : 'Missing')) + '</span></div>' +
          '<div class="zeyad-pip-sync-row"><span>' + (isAr ? 'آخر مزامنة:' : 'Last sync:') + '</span><span>' + esc(formatTs(sync.lastSyncAt)) + '</span></div>' +
          '<div class="zeyad-pip-sync-row"><span>' + (isAr ? 'مستورد / محدث:' : 'Imported / Updated:') + '</span><span>+' + Number(sync.lastImportedCount || 0) + ' / ~' + Number(sync.lastUpdatedCount || 0) + '</span></div>' +
          (sync.lastError ? '<div class="zeyad-pip-err">' + esc(sync.lastError) + '</div>' : '') +
        '</div>' +
        logs.map(function (lg) {
          return '<div class="zeyad-pip-log">' +
            '<span class="zeyad-mon-tag ' + (String(lg.status || '').toLowerCase().includes('err') ? 'is-danger' : 'is-success') + '">' + esc(lg.status || 'ok') + '</span>' +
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

    pipEl.hidden = !pipState.open;
    pipEl.classList.toggle('is-open', pipState.open);
    pipEl.classList.toggle('is-minimized', pipState.minimized);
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
            '<strong>' + (isAr ? 'المراقبة المباشرة' : 'Live Monitor') + '</strong>' +
            '<span class="zeyad-pip-clock" id="zeyad-pip-clock">' + esc(clk.time) + '</span>' +
          '</div>' +
          '<div class="zeyad-pip-actions">' +
            '<button type="button" class="zeyad-pip-icon-btn" id="zeyad-pip-refresh" title="' + (isAr ? 'تحديث الآن' : 'Refresh') + '">↻</button>' +
            '<button type="button" class="zeyad-pip-icon-btn" id="zeyad-pip-ai" title="' + (isAr ? 'اسأل المساعد الذكي' : 'Ask AI') + '">✦</button>' +
            (hasDocPip ? '<button type="button" class="zeyad-pip-icon-btn" id="zeyad-pip-docpip" title="' + (isAr ? 'نافذة عائمة خارج المتصفح' : 'External PiP window') + '">⧉</button>' : '') +
            '<button type="button" class="zeyad-pip-icon-btn" id="zeyad-pip-expand" title="' + (isAr ? 'فتح الشاشة الكاملة' : 'Open full screen') + '">⤢</button>' +
            '<button type="button" class="zeyad-pip-icon-btn" id="zeyad-pip-minimize" title="' + (isAr ? 'تصغير لشريط' : 'Minimize') + '">–</button>' +
            '<button type="button" class="zeyad-pip-icon-btn" id="zeyad-pip-close" title="' + (isAr ? 'إغلاق' : 'Close') + '">×</button>' +
          '</div>' +
        '</header>' +
        '<div class="zeyad-pip-kpis">' +
          '<button type="button" class="zeyad-pip-kpi tone-danger' + (pipState.tab === 'overdue' ? ' is-active' : '') + '" data-pip-tab="overdue"><strong>' + counts.overdue + '</strong><span>' + (isAr ? 'متأخرة' : 'Overdue') + '</span></button>' +
          '<button type="button" class="zeyad-pip-kpi tone-warning' + (pipState.tab === 'today' ? ' is-active' : '') + '" data-pip-tab="today"><strong>' + counts.today + '</strong><span>' + (isAr ? 'اليوم' : 'Today') + '</span></button>' +
          '<button type="button" class="zeyad-pip-kpi tone-info" data-pip-tab="overdue"><strong>' + counts.followups + '</strong><span>' + (isAr ? 'متابعات' : 'Follow-ups') + '</span></button>' +
          '<button type="button" class="zeyad-pip-kpi tone-danger' + (pipState.tab === 'problems' ? ' is-active' : '') + '" data-pip-tab="problems"><strong>' + counts.problems + '</strong><span>' + (isAr ? 'مشكلات' : 'Issues') + '</span></button>' +
        '</div>' +
        '<div class="zeyad-pip-tabs">' +
          '<button type="button" class="zeyad-pip-tab' + (pipState.tab === 'overdue' ? ' is-active' : '') + '" data-pip-tab="overdue">' + (isAr ? 'متأخرة' : 'Overdue') + '</button>' +
          '<button type="button" class="zeyad-pip-tab' + (pipState.tab === 'today' ? ' is-active' : '') + '" data-pip-tab="today">' + (isAr ? 'اليوم' : 'Today') + '</button>' +
          '<button type="button" class="zeyad-pip-tab' + (pipState.tab === 'problems' ? ' is-active' : '') + '" data-pip-tab="problems">' + (isAr ? 'المشكلات' : 'Issues') + '</button>' +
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

  function loadPipSnapshot() {
    var api = pipCtx && (pipCtx.api || root.RGApi);
    if (!api || typeof api.call !== 'function') {
      pipLoading = false;
      renderMiniPopout();
      return;
    }
    pipLoading = !pipData;
    api.call('getLiveMonitoringData', {}).then(function (resp) {
      pipData = (resp && resp.data) ? resp.data : resp;
      pipLoading = false;
      if (pipState.open) renderMiniPopout();
      else updateFabBadge(pipData);
    }).catch(function () {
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
      var cEl = pipEl.querySelector('#zeyad-pip-clock');
      if (cEl) cEl.textContent = formatRiyadhClock(new Date()).time;
    }, 1000);
    if (pipState.refreshSec > 0) {
      pipTimer = setInterval(function () {
        if (!pipState.open) {
          stopPipTimers();
          return;
        }
        loadPipSnapshot();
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
          savePipState();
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
        savePipState();
        renderMiniPopout();
      });
    }

    var restoreBtn = pipEl.querySelector('#zeyad-pip-restore');
    if (restoreBtn) {
      restoreBtn.addEventListener('click', function () {
        pipState.minimized = false;
        savePipState();
        renderMiniPopout();
      });
    }

    var refreshBtn = pipEl.querySelector('#zeyad-pip-refresh');
    if (refreshBtn) refreshBtn.addEventListener('click', loadPipSnapshot);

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
        if (pipCtx && typeof pipCtx.navigate === 'function') {
          pipCtx.navigate('monitoring');
        } else if (typeof window !== 'undefined') {
          window.location.hash = 'monitoring';
        }
      });
    }

    pipEl.querySelectorAll('[data-pip-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        pipState.tab = btn.getAttribute('data-pip-tab') || 'overdue';
        savePipState();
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

    var sel = pipEl.querySelector('#zeyad-pip-refresh-sel');
    if (sel) {
      sel.addEventListener('change', function () {
        pipState.refreshSec = Number(sel.value) || 0;
        savePipState();
        schedulePipTimers();
      });
    }
  }

  function openMiniPopout(ctx) {
    if (ctx && typeof ctx === 'object') {
      pipCtx = Object.assign({}, pipCtx, ctx);
      if (ctx.data) pipData = ctx.data;
    }
    pipState.open = true;
    pipState.minimized = false;
    savePipState();
    renderMiniPopout();
    schedulePipTimers();
    if (!pipData) loadPipSnapshot();
  }

  function closeMiniPopout() {
    pipState.open = false;
    savePipState();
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
    if (!document.getElementById('zeyad-mon-fab')) {
      var fab = document.createElement('button');
      fab.type = 'button';
      fab.id = 'zeyad-mon-fab';
      fab.className = 'zeyad-mon-fab';
      fab.setAttribute('aria-label', 'Live Monitoring Pop-out');
      fab.title = 'شاشة المراقبة المصغّرة — ZEYAD';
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
    if (pipState.open) {
      renderMiniPopout();
      schedulePipTimers();
      if (!pipData) loadPipSnapshot();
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
    getPipState: function () { return Object.assign({}, pipState); }
  };
})(typeof window !== 'undefined' ? window : globalThis);
