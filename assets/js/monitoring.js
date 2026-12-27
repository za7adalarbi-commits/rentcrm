/* ZEYAD Personal Operations Center — Live Monitoring Screen */
(function (root) {
  'use strict';

  var activeTimer = null;
  var clockTimer = null;
  var currentRefreshSec = 30;
  var currentTab = 'overdue';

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

  root.RGMonitoring = {
    render: render,
    stop: stopTimers
  };
})(typeof window !== 'undefined' ? window : globalThis);
