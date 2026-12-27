(function (root) {
  'use strict';

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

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
    return Promise.reject(new Error('API client unavailable'));
  }

  function greetingText(isAr, userName) {
    var hr = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Riyadh', hour: '2-digit', hour12: false }).format(new Date()));
    var hi = isAr
      ? (hr < 12 ? 'صباح الخير' : (hr < 18 ? 'طاب يومك' : 'مساء الخير'))
      : (hr < 12 ? 'Good morning' : (hr < 18 ? 'Good afternoon' : 'Good evening'));
    return hi + (userName ? (isAr ? '، ' : ', ') + userName : '');
  }

  function fmtDateShort(iso, isAr) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    try {
      return d.toLocaleString(isAr ? 'ar-SA' : 'en-GB', {
        timeZone: 'Asia/Riyadh',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch (_e) {
      return String(iso).slice(0, 16);
    }
  }

  var activeTab = 'overview';
  var analyticsRange = '30d';
  var cachedPrefs = null;
  var customizerOpen = false;

  function loadDashPrefs(api, cb) {
    if (cachedPrefs) return cb(cachedPrefs);
    invokeApi(api, 'getUserWorkspacePrefs', {}).then(function (r) {
      var d = (r && r.data && r.data.dashboard) || (r && r.dashboard) || {};
      cachedPrefs = { hiddenCards: Array.isArray(d.hiddenCards) ? d.hiddenCards : [] };
      cb(cachedPrefs);
    }).catch(function () {
      cachedPrefs = { hiddenCards: [] };
      cb(cachedPrefs);
    });
  }

  function renderPanelLoading(isAr) {
    return '<div class="zeyad-hub-loading">' + (isAr ? 'جاري تحميل البيانات الحية...' : 'Loading live data...') + '</div>';
  }

  function renderMyDayView(panel, ctx, isAr) {
    panel.innerHTML = renderPanelLoading(isAr);
    invokeApi(ctx.api, 'getMyDayData', {}).then(function (resp) {
      var d = (resp && resp.data) || resp || {};
      var st = d.stats || {};
      var tasks = Array.isArray(d.tasks) ? d.tasks : [];
      var fus = Array.isArray(d.dueFollowUps) ? d.dueFollowUps.concat(d.overdueFollowUps || []) : [];
      var bks = Array.isArray(d.bookingsNeedingAction) ? d.bookingsNeedingAction : [];

      panel.innerHTML =
        '<div class="zeyad-hub-section">' +
          '<div class="zeyad-hub-row-head">' +
            '<div><h3>' + (isAr ? 'يومي — خطة العمل الحالية' : 'My Day — Active Plan') + '</h3><p class="zeyad-muted">' + esc(d.todayDate || '') + '</p></div>' +
            '<div class="zeyad-hub-progress-wrap">' +
              '<span>' + (isAr ? 'الإنجاز:' : 'Done:') + ' <strong>' + Number(st.completionPct || 0) + '%</strong></span>' +
              '<div class="zeyad-hub-progress"><div class="zeyad-hub-progress-bar" style="width:' + Math.min(100, Number(st.completionPct || 0)) + '%"></div></div>' +
            '</div>' +
          '</div>' +
          '<form id="zeyad-myday-form" class="zeyad-myday-form">' +
            '<input id="zeyad-myday-title" class="input" type="text" placeholder="' + (isAr ? 'أضف مهمة لليوم...' : 'Add a task for today...') + '" required />' +
            '<input id="zeyad-myday-res" class="input zeyad-myday-res" type="text" placeholder="' + (isAr ? 'رقم حجز (اختياري)' : 'Booking # (opt)') + '" />' +
            '<select id="zeyad-myday-prio" class="select zeyad-myday-prio">' +
              '<option value="normal">' + (isAr ? 'عادية' : 'Normal') + '</option>' +
              '<option value="high">' + (isAr ? 'عالية' : 'High') + '</option>' +
              '<option value="low">' + (isAr ? 'منخفضة' : 'Low') + '</option>' +
            '</select>' +
            '<button type="submit" class="btn btn-primary btn-sm">' + (isAr ? '+ إضافة' : '+ Add') + '</button>' +
          '</form>' +
          '<div class="zeyad-hub-grid-2">' +
            '<div class="zeyad-hub-card">' +
              '<h4>' + (isAr ? 'مهام اليوم (' + tasks.length + ')' : 'Today Tasks (' + tasks.length + ')') + '</h4>' +
              (tasks.length
                ? tasks.map(function (t, idx) {
                    var done = t.status === 'done';
                    return '<div class="zeyad-myday-item' + (done ? ' is-done' : '') + '" data-task-id="' + esc(t.id) + '">' +
                      '<button type="button" class="zeyad-myday-check" data-toggle-task="' + esc(t.id) + '">' + (done ? '✓' : '') + '</button>' +
                      '<div class="zeyad-myday-body">' +
                        '<div class="zeyad-myday-title">' + esc(t.title) + (t.linkedReservationNumber ? ' <span class="zeyad-mon-tag is-info">#' + esc(t.linkedReservationNumber) + '</span>' : '') + '</div>' +
                        '<div class="zeyad-muted">' + esc(t.priority === 'high' ? (isAr ? 'أولوية عالية' : 'High') : (t.priority === 'low' ? (isAr ? 'منخفضة' : 'Low') : (isAr ? 'عادية' : 'Normal'))) + '</div>' +
                      '</div>' +
                      '<div class="zeyad-myday-actions">' +
                        (idx > 0 ? '<button type="button" class="btn btn-xs" data-move-up="' + idx + '" title="' + (isAr ? 'رفع الأولوية' : 'Move up') + '">↑</button>' : '') +
                        '<button type="button" class="btn btn-xs" data-del-task="' + esc(t.id) + '" title="' + (isAr ? 'حذف' : 'Delete') + '">×</button>' +
                      '</div>' +
                    '</div>';
                  }).join('')
                : '<div class="zeyad-hub-empty">' + (isAr ? 'لا توجد مهام مضافة لليوم بعد.' : 'No tasks added for today yet.') + '</div>') +
            '</div>' +
            '<div class="zeyad-hub-card">' +
              '<h4>' + (isAr ? 'حجوزات ومتابعات تحتاج تدخل (' + (bks.length + fus.length) + ')' : 'Bookings & Follow-ups Needing Action') + '</h4>' +
              bks.slice(0, 6).map(function (b) {
                return '<button type="button" class="zeyad-action-row" data-open-res="' + esc(b.id) + '" data-res-num="' + esc(b.reservationNumber) + '">' +
                  '<strong class="zeyad-pip-num">#' + esc(b.reservationNumber || b.id) + '</strong>' +
                  '<span>' + esc(b.customerName || '—') + '</span>' +
                  '<span class="zeyad-mon-tag ' + (b.overdueLabel ? 'is-danger' : 'is-warning') + '">' + esc(b.overdueLabel || (isAr ? 'اليوم' : 'Today')) + '</span>' +
                '</button>';
              }).join('') +
              fus.slice(0, 6).map(function (f) {
                return '<button type="button" class="zeyad-action-row" data-go-route="my-followups">' +
                  '<span>' + esc(f.customerName || (isAr ? 'متابعة' : 'Follow-up')) + '</span>' +
                  '<span class="zeyad-muted">' + esc(f.date || '') + '</span>' +
                  '<span class="zeyad-mon-tag is-info">' + esc(f.status || (isAr ? 'مستحقة' : 'Due')) + '</span>' +
                '</button>';
              }).join('') +
              (!bks.length && !fus.length ? '<div class="zeyad-hub-empty">' + (isAr ? 'لا توجد حجوزات أو متابعات عاجلة حالياً.' : 'Nothing urgent right now.') + '</div>' : '') +
            '</div>' +
          '</div>' +
        '</div>';

      var form = panel.querySelector('#zeyad-myday-form');
      if (form) {
        form.addEventListener('submit', function (e) {
          e.preventDefault();
          var titleEl = panel.querySelector('#zeyad-myday-title');
          var resEl = panel.querySelector('#zeyad-myday-res');
          var prioEl = panel.querySelector('#zeyad-myday-prio');
          var title = titleEl ? titleEl.value.trim() : '';
          if (!title) return;
          invokeApi(ctx.api, 'saveMyDayTask', {
            title: title,
            linkedReservationNumber: resEl ? resEl.value.trim() : '',
            priority: prioEl ? prioEl.value : 'normal'
          }).then(function () {
            renderMyDayView(panel, ctx, isAr);
          });
        });
      }
      panel.querySelectorAll('[data-toggle-task]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          invokeApi(ctx.api, 'toggleMyDayTask', { id: btn.getAttribute('data-toggle-task') }).then(function () {
            renderMyDayView(panel, ctx, isAr);
          });
        });
      });
      panel.querySelectorAll('[data-del-task]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          invokeApi(ctx.api, 'deleteMyDayTask', { id: btn.getAttribute('data-del-task') }).then(function () {
            renderMyDayView(panel, ctx, isAr);
          });
        });
      });
      panel.querySelectorAll('[data-move-up]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var i = Number(btn.getAttribute('data-move-up'));
          if (i <= 0 || i >= tasks.length) return;
          var ids = tasks.map(function (x) { return x.id; });
          var tmp = ids[i - 1];
          ids[i - 1] = ids[i];
          ids[i] = tmp;
          invokeApi(ctx.api, 'reorderMyDayTasks', { orderedIds: ids }).then(function () {
            renderMyDayView(panel, ctx, isAr);
          });
        });
      });
      bindActionLinks(panel, ctx);
    }).catch(function () {
      panel.innerHTML = '<div class="zeyad-hub-empty">' + (isAr ? 'تعذر تحميل بيانات يومي.' : 'Failed to load My Day.') + '</div>';
    });
  }

  function renderActionCenterView(panel, ctx, isAr) {
    panel.innerHTML = renderPanelLoading(isAr);
    invokeApi(ctx.api, 'getActionCenterData', {}).then(function (resp) {
      var d = (resp && resp.data) || resp || {};
      var sum = d.summary || {};
      var items = Array.isArray(d.items) ? d.items : [];
      panel.innerHTML =
        '<div class="zeyad-hub-section">' +
          '<div class="zeyad-hub-kpis-4">' +
            '<div class="zeyad-hub-kpi tone-info"><strong>' + Number(sum.total || 0) + '</strong><span>' + (isAr ? 'إجمالي الإجراءات' : 'Total') + '</span></div>' +
            '<div class="zeyad-hub-kpi tone-danger"><strong>' + Number(sum.critical || 0) + '</strong><span>' + (isAr ? 'حرج وعاجل' : 'Critical') + '</span></div>' +
            '<div class="zeyad-hub-kpi tone-warning"><strong>' + Number(sum.high || 0) + '</strong><span>' + (isAr ? 'أولوية عالية' : 'High') + '</span></div>' +
            '<div class="zeyad-hub-kpi tone-neutral"><strong>' + Number(sum.medium || 0) + '</strong><span>' + (isAr ? 'تنتهي اليوم' : 'Due Today') + '</span></div>' +
          '</div>' +
          '<div class="zeyad-hub-card">' +
            (items.length
              ? items.map(function (it) {
                  var cls = it.severity === 'critical' ? 'is-danger' : (it.severity === 'high' ? 'is-warning' : 'is-info');
                  return '<div class="zeyad-ac-item">' +
                    '<span class="zeyad-mon-tag ' + cls + '">' + esc(it.severity === 'critical' ? (isAr ? 'حرج' : 'Critical') : (it.severity === 'high' ? (isAr ? 'عالٍ' : 'High') : (isAr ? 'اليوم' : 'Today'))) + '</span>' +
                    '<div class="zeyad-ac-main">' +
                      '<strong>' + esc(it.title) + '</strong>' +
                      '<div class="zeyad-muted">' + esc(it.subtitle) + (it.dueAt ? ' · ' + esc(it.dueAt) : '') + '</div>' +
                    '</div>' +
                    '<div class="zeyad-ac-btns">' +
                      (it.reservationId || it.reservationNumber
                        ? '<button type="button" class="btn btn-xs btn-primary" data-open-res="' + esc(it.reservationId) + '" data-res-num="' + esc(it.reservationNumber) + '">' + (isAr ? 'فتح الحجز' : 'Open') + '</button>'
                        : '<button type="button" class="btn btn-xs btn-primary" data-go-route="' + esc(it.route || 'monitoring') + '">' + (isAr ? 'عرض' : 'View') + '</button>') +
                      '<button type="button" class="btn btn-xs" data-draft-from="' + esc(it.title) + '" data-draft-res="' + esc(it.reservationNumber || '') + '">' + (isAr ? 'مسودة' : 'Draft') + '</button>' +
                    '</div>' +
                  '</div>';
                }).join('')
              : '<div class="zeyad-hub-empty">' + (isAr ? 'ممتاز! لا توجد إجراءات معلّقة حالياً.' : 'All clear! No pending actions.') + '</div>') +
          '</div>' +
        '</div>';
      bindActionLinks(panel, ctx);
      panel.querySelectorAll('[data-draft-from]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var t = btn.getAttribute('data-draft-from') || '';
          var rn = btn.getAttribute('data-draft-res') || '';
          invokeApi(ctx.api, 'saveDraft', { draftType: 'problem_doc', title: t, content: t, linkedReservationNumber: rn }).then(function () {
            if (typeof ctx.navigate === 'function') ctx.navigate('drafts');
          });
        });
      });
    }).catch(function () {
      panel.innerHTML = '<div class="zeyad-hub-empty">' + (isAr ? 'تعذر تحميل مركز الإجراءات.' : 'Failed to load Action Center.') + '</div>';
    });
  }

  function renderAnalyticsView(panel, ctx, isAr) {
    panel.innerHTML = renderPanelLoading(isAr);
    invokeApi(ctx.api, 'getPersonalAnalyticsData', { range: analyticsRange }).then(function (resp) {
      var d = (resp && resp.data) || resp || {};
      var k = d.kpis || {};
      var comps = Array.isArray(d.companies) ? d.companies : [];
      var maxComp = comps.reduce(function (m, c) { return Math.max(m, Number(c.count || 0)); }, 1);
      var trend = Array.isArray(d.dailyTrend) ? d.dailyTrend : [];
      var maxTrend = trend.reduce(function (m, c) { return Math.max(m, Number(c.count || 0)); }, 1);

      panel.innerHTML =
        '<div class="zeyad-hub-section">' +
          '<div class="zeyad-hub-row-head">' +
            '<h3>' + (isAr ? 'التحليلات ومؤشرات الأداء' : 'Analytics & Performance') + '</h3>' +
            '<div class="zeyad-hub-range-btns">' +
              ['7d', '30d', '90d', 'all'].map(function (rg) {
                var lbl = rg === '7d' ? (isAr ? '7 أيام' : '7d') : (rg === '30d' ? (isAr ? '30 يوماً' : '30d') : (rg === '90d' ? (isAr ? '90 يوماً' : '90d') : (isAr ? 'الكل' : 'All')));
                return '<button type="button" class="btn btn-xs' + (analyticsRange === rg ? ' btn-primary' : '') + '" data-an-range="' + rg + '">' + lbl + '</button>';
              }).join('') +
            '</div>' +
          '</div>' +
          '<div class="zeyad-hub-kpis-4">' +
            '<div class="zeyad-hub-kpi tone-info"><strong>' + Number(k.bookingsCurrent || 0) + '</strong><span>' + (isAr ? 'الحجوزات' : 'Bookings') + ' (' + (k.bookingsDeltaPct >= 0 ? '+' : '') + Number(k.bookingsDeltaPct || 0) + '%)</span></div>' +
            '<div class="zeyad-hub-kpi tone-ok"><strong>' + Number(k.followUpCompletionPct || 0) + '%</strong><span>' + (isAr ? 'إنجاز المتابعات' : 'Follow-up Rate') + ' (' + Number(k.followUpsCompleted || 0) + '/' + Number(k.followUpsTotal || 0) + ')</span></div>' +
            '<div class="zeyad-hub-kpi tone-warning"><strong>' + Number(k.problemResolutionPct || 0) + '%</strong><span>' + (isAr ? 'حل المشكلات' : 'Problems Solved') + ' (' + Number(k.problemsResolved || 0) + '/' + Number(k.problemsTotal || 0) + ')</span></div>' +
            '<div class="zeyad-hub-kpi tone-neutral"><strong>' + Number(k.bookingsPrevious || 0) + '</strong><span>' + (isAr ? 'الفترة السابقة' : 'Previous Period') + '</span></div>' +
          '</div>' +
          '<div class="zeyad-hub-grid-2">' +
            '<div class="zeyad-hub-card">' +
              '<h4>' + (isAr ? 'اتجاه الحجوزات اليومي' : 'Daily Bookings Trend') + '</h4>' +
              (trend.length
                ? '<div class="zeyad-bar-chart">' + trend.slice(-20).map(function (pt) {
                    var h = Math.max(8, Math.round((Number(pt.count || 0) / maxTrend) * 100));
                    return '<div class="zeyad-bar-col" title="' + esc(pt.day + ': ' + pt.count) + '"><div class="zeyad-bar-fill" style="height:' + h + '%"></div><span>' + esc(String(pt.day || '').slice(5)) + '</span></div>';
                  }).join('') + '</div>'
                : '<div class="zeyad-hub-empty">' + (isAr ? 'لا توجد بيانات كافية لهذه الفترة.' : 'No trend data for this range.') + '</div>') +
            '</div>' +
            '<div class="zeyad-hub-card">' +
              '<h4>' + (isAr ? 'أكثر الشركات حجوزات' : 'Top Rental Companies') + '</h4>' +
              (comps.length
                ? comps.map(function (c) {
                    var w = Math.max(6, Math.round((Number(c.count || 0) / maxComp) * 100));
                    return '<div class="zeyad-hbar-row"><span>' + esc(c.company) + '</span><div class="zeyad-hbar-track"><div class="zeyad-hbar-fill" style="width:' + w + '%"></div></div><strong>' + Number(c.count || 0) + '</strong></div>';
                  }).join('')
                : '<div class="zeyad-hub-empty">' + (isAr ? 'لا توجد شركات مسجلة.' : 'No company data.') + '</div>') +
            '</div>' +
          '</div>' +
        '</div>';

      panel.querySelectorAll('[data-an-range]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          analyticsRange = btn.getAttribute('data-an-range') || '30d';
          renderAnalyticsView(panel, ctx, isAr);
        });
      });
    }).catch(function () {
      panel.innerHTML = '<div class="zeyad-hub-empty">' + (isAr ? 'تعذر تحميل التحليلات.' : 'Failed to load analytics.') + '</div>';
    });
  }

  function renderSystemHealthView(panel, ctx, isAr) {
    panel.innerHTML = renderPanelLoading(isAr);
    invokeApi(ctx.api, 'getSystemHealthSummary', {}).then(function (resp) {
      var d = (resp && resp.data) || resp || {};
      var be = d.backend || {};
      var db = d.database || {};
      var api = d.api || {};
      var sy = d.sync || {};
      var ob = d.outbox || {};
      var ig = d.integrity || {};
      var errs = Array.isArray(d.recentErrors) ? d.recentErrors : [];

      panel.innerHTML =
        '<div class="zeyad-hub-section">' +
          '<div class="zeyad-hub-kpis-4">' +
            '<div class="zeyad-hub-kpi ' + (be.healthy ? 'tone-ok' : 'tone-danger') + '"><strong>' + (be.healthy ? (isAr ? 'يعمل' : 'Healthy') : (isAr ? 'متوقف' : 'Down')) + '</strong><span>' + (isAr ? 'حالة Backend' : 'Backend') + '</span></div>' +
            '<div class="zeyad-hub-kpi ' + (db.healthy ? 'tone-ok' : 'tone-danger') + '"><strong>' + (db.healthy ? (Number(db.latencyMs || 1) + 'ms') : (isAr ? 'خطأ' : 'Error')) + '</strong><span>' + (isAr ? 'قاعدة البيانات' : 'Database') + '</span></div>' +
            '<div class="zeyad-hub-kpi ' + (api.configured ? 'tone-ok' : 'tone-warning') + '"><strong>' + (api.configured ? (isAr ? 'متصل' : 'Ready') : (isAr ? 'ناقص' : 'Missing')) + '</strong><span>Rental Gate API</span></div>' +
            '<div class="zeyad-hub-kpi ' + (sy.lastError ? 'tone-warning' : 'tone-ok') + '"><strong>' + esc(sy.workerStatus || 'Idle') + '</strong><span>' + (isAr ? 'المزامنة' : 'Sync Worker') + '</span></div>' +
          '</div>' +
          '<div class="zeyad-hub-grid-2">' +
            '<div class="zeyad-hub-card">' +
              '<h4>' + (isAr ? 'سلامة البيانات والأحجام' : 'Data Integrity Counts') + '</h4>' +
              '<div class="zeyad-health-list">' +
                '<div><span>' + (isAr ? 'الحجوزات النشطة' : 'Reservations') + '</span><strong>' + Number(ig.reservations || 0) + '</strong></div>' +
                '<div><span>' + (isAr ? 'المتابعات' : 'Follow-ups') + '</span><strong>' + Number(ig.followUps || 0) + '</strong></div>' +
                '<div><span>' + (isAr ? 'المشكلات' : 'Problems') + '</span><strong>' + Number(ig.problems || 0) + '</strong></div>' +
                '<div><span>' + (isAr ? 'المسودات' : 'Drafts') + '</span><strong>' + Number(ig.drafts || 0) + '</strong></div>' +
                '<div><span>' + (isAr ? 'مقالات المعرفة' : 'KB Articles') + '</span><strong>' + Number(ig.kbArticles || 0) + '</strong></div>' +
                '<div><span>' + (isAr ? 'الحسابات النشطة' : 'Active Accounts') + '</span><strong>' + Number(ig.activeUsers || 0) + ' / 5</strong></div>' +
              '</div>' +
            '</div>' +
            '<div class="zeyad-hub-card">' +
              '<h4>' + (isAr ? 'حالة المزامنة وOutbox' : 'Sync & Outbox Queue') + '</h4>' +
              '<div class="zeyad-health-list">' +
                '<div><span>' + (isAr ? 'آخر مزامنة ناجحة' : 'Last Sync') + '</span><strong>' + esc(fmtDateShort(sy.lastSyncAt, isAr)) + '</strong></div>' +
                '<div><span>' + (isAr ? 'معلق (Pending)' : 'Pending') + '</span><strong>' + Number(ob.pending || 0) + '</strong></div>' +
                '<div><span>' + (isAr ? 'إعادة محاولة (Retry)' : 'Retry') + '</span><strong>' + Number(ob.retry || 0) + '</strong></div>' +
                '<div><span>' + (isAr ? 'متعثر (Failed)' : 'Failed') + '</span><strong class="' + (ob.failed ? 'text-danger' : '') + '">' + Number(ob.failed || 0) + '</strong></div>' +
              '</div>' +
              (errs.length
                ? '<div class="zeyad-hub-errors">' + errs.slice(0, 4).map(function (e) {
                    return '<div class="zeyad-pip-err">• ' + esc(e.message.slice(0, 140)) + '</div>';
                  }).join('') + '</div>'
                : '<div class="zeyad-muted" style="margin-top:8px;">' + (isAr ? 'لا توجد أخطاء مزامنة مسجلة مؤخراً.' : 'No recent sync errors.') + '</div>') +
            '</div>' +
          '</div>' +
        '</div>';
    }).catch(function () {
      panel.innerHTML = '<div class="zeyad-hub-empty">' + (isAr ? 'تعذر فحص صحة النظام.' : 'Failed to load system health.') + '</div>';
    });
  }

  function bindActionLinks(container, ctx) {
    container.querySelectorAll('[data-open-res]').forEach(function (el) {
      el.addEventListener('click', function () {
        var id = el.getAttribute('data-open-res') || '';
        var num = el.getAttribute('data-res-num') || '';
        if (typeof ctx.openReservationDetails === 'function' && id) {
          ctx.openReservationDetails(id, num);
        } else if (typeof ctx.navigate === 'function') {
          ctx.navigate('reservations');
        }
      });
    });
    container.querySelectorAll('[data-go-route]').forEach(function (el) {
      el.addEventListener('click', function () {
        if (typeof ctx.navigate === 'function') ctx.navigate(el.getAttribute('data-go-route'));
      });
    });
  }

  function applyHiddenCards(dashRoot, prefs) {
    var hidden = (prefs && Array.isArray(prefs.hiddenCards)) ? prefs.hiddenCards : [];
    var selectors = {
      hero: '.dash-hero-kpis, .rg-dash-hero',
      strip: '.dash-strip-kpis, .kpi-strip',
      charts: '.dash-charts-grid, .charts-grid',
      activity: '.dash-recent-activity, .activity-card'
    };
    Object.keys(selectors).forEach(function (k) {
      dashRoot.querySelectorAll(selectors[k]).forEach(function (el) {
        if (hidden.indexOf(k) !== -1) el.classList.add('zeyad-card-hidden');
        else el.classList.remove('zeyad-card-hidden');
      });
    });
  }

  function mount(dashContainer, ctx) {
    if (!dashContainer || !ctx) return;
    if (dashContainer.querySelector('#zeyad-workspace-hub')) return;
    var isAr = !(ctx.state && ctx.state.lang === 'en');
    var userName = (ctx.state && ctx.state.user && ctx.state.user.name) || '';

    var hub = document.createElement('div');
    hub.id = 'zeyad-workspace-hub';
    hub.className = 'zeyad-workspace-hub';
    hub.innerHTML =
      '<div class="zeyad-hub-bar">' +
        '<div class="zeyad-hub-greet">' +
          '<strong>' + esc(greetingText(isAr, userName)) + '</strong>' +
          '<span class="zeyad-muted" id="zeyad-hub-clock"></span>' +
        '</div>' +
        '<div class="zeyad-hub-tabs">' +
          '<button type="button" class="zeyad-hub-tab is-active" data-hub-tab="overview">' + (isAr ? 'نظرة عامة' : 'Overview') + '</button>' +
          '<button type="button" class="zeyad-hub-tab" data-hub-tab="my-day">' + (isAr ? 'يومي' : 'My Day') + '</button>' +
          '<button type="button" class="zeyad-hub-tab" data-hub-tab="actions">' + (isAr ? 'مركز الإجراءات' : 'Action Center') + '</button>' +
          '<button type="button" class="zeyad-hub-tab" data-hub-tab="analytics">' + (isAr ? 'التحليلات' : 'Analytics') + '</button>' +
          '<button type="button" class="zeyad-hub-tab" data-hub-tab="health">' + (isAr ? 'صحة النظام' : 'System Health') + '</button>' +
        '</div>' +
        '<div class="zeyad-hub-quick">' +
          '<button type="button" class="btn btn-xs" id="zeyad-hub-new-draft">' + (isAr ? '+ مسودة' : '+ Draft') + '</button>' +
          '<button type="button" class="btn btn-xs" id="zeyad-hub-mon-pip">' + (isAr ? 'مراقبة مصغّرة' : 'Mini Monitor') + '</button>' +
          '<button type="button" class="btn btn-xs" id="zeyad-hub-custom-btn" title="' + (isAr ? 'تخصيص البطاقات' : 'Customize') + '">⚙</button>' +
        '</div>' +
      '</div>' +
      '<div id="zeyad-hub-customizer" class="zeyad-hub-customizer" hidden></div>' +
      '<div id="zeyad-hub-panel" class="zeyad-hub-panel" hidden></div>';

    dashContainer.insertBefore(hub, dashContainer.firstChild);

    function updateClock() {
      var el = hub.querySelector('#zeyad-hub-clock');
      if (!el) return;
      try {
        el.textContent = new Date().toLocaleString(isAr ? 'ar-SA' : 'en-GB', {
          timeZone: 'Asia/Riyadh',
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit'
        });
      } catch (_e) {}
    }
    updateClock();

    var overviewSiblings = [];
    for (var i = 0; i < dashContainer.children.length; i += 1) {
      if (dashContainer.children[i] !== hub) overviewSiblings.push(dashContainer.children[i]);
    }

    function setTab(tab) {
      activeTab = tab;
      hub.querySelectorAll('[data-hub-tab]').forEach(function (b) {
        b.classList.toggle('is-active', b.getAttribute('data-hub-tab') === tab);
      });
      var panel = hub.querySelector('#zeyad-hub-panel');
      var isOverview = tab === 'overview';
      overviewSiblings.forEach(function (el) { el.style.display = isOverview ? '' : 'none'; });
      panel.hidden = isOverview;
      if (tab === 'my-day') renderMyDayView(panel, ctx, isAr);
      else if (tab === 'actions') renderActionCenterView(panel, ctx, isAr);
      else if (tab === 'analytics') renderAnalyticsView(panel, ctx, isAr);
      else if (tab === 'health') renderSystemHealthView(panel, ctx, isAr);
    }

    hub.querySelectorAll('[data-hub-tab]').forEach(function (b) {
      b.addEventListener('click', function () {
        setTab(b.getAttribute('data-hub-tab'));
      });
    });

    var newDraftBtn = hub.querySelector('#zeyad-hub-new-draft');
    if (newDraftBtn) {
      newDraftBtn.addEventListener('click', function () {
        if (typeof ctx.navigate === 'function') ctx.navigate('drafts');
      });
    }
    var monPipBtn = hub.querySelector('#zeyad-hub-mon-pip');
    if (monPipBtn) {
      monPipBtn.addEventListener('click', function () {
        if (root.RGMonitoring && typeof root.RGMonitoring.openMiniPopout === 'function') {
          root.RGMonitoring.openMiniPopout();
        }
      });
    }

    var customBtn = hub.querySelector('#zeyad-hub-custom-btn');
    var customBox = hub.querySelector('#zeyad-hub-customizer');
    if (customBtn && customBox) {
      customBtn.addEventListener('click', function () {
        customizerOpen = !customizerOpen;
        customBox.hidden = !customizerOpen;
        if (!customizerOpen) return;
        loadDashPrefs(ctx.api, function (prefs) {
          var cards = [
            { key: 'hero', label: isAr ? 'بطاقات المؤشرات الرئيسية' : 'Hero KPIs' },
            { key: 'strip', label: isAr ? 'شريط الإحصائيات السريعة' : 'Strip KPIs' },
            { key: 'charts', label: isAr ? 'الرسوم البيانية' : 'Charts Grid' },
            { key: 'activity', label: isAr ? 'آخر الأنشطة' : 'Recent Activity' }
          ];
          customBox.innerHTML =
            '<div class="zeyad-custom-row">' +
              cards.map(function (c) {
                var checked = prefs.hiddenCards.indexOf(c.key) === -1 ? ' checked' : '';
                return '<label class="zeyad-custom-chk"><input type="checkbox" data-card-key="' + c.key + '"' + checked + ' /> ' + esc(c.label) + '</label>';
              }).join('') +
              '<button type="button" class="btn btn-xs btn-primary" id="zeyad-save-dash-prefs">' + (isAr ? 'حفظ التخصيص' : 'Save Layout') + '</button>' +
            '</div>';
          var saveBtn = customBox.querySelector('#zeyad-save-dash-prefs');
          if (saveBtn) {
            saveBtn.addEventListener('click', function () {
              var nextHidden = [];
              customBox.querySelectorAll('[data-card-key]').forEach(function (inp) {
                if (!inp.checked) nextHidden.push(inp.getAttribute('data-card-key'));
              });
              cachedPrefs = { hiddenCards: nextHidden };
              applyHiddenCards(dashContainer, cachedPrefs);
              invokeApi(ctx.api, 'saveUserWorkspacePrefs', { dashboard: cachedPrefs }).catch(function () {});
              customizerOpen = false;
              customBox.hidden = true;
            });
          }
        });
      });
    }

    loadDashPrefs(ctx.api, function (prefs) {
      applyHiddenCards(dashContainer, prefs);
    });
    if (activeTab !== 'overview') {
      setTab(activeTab);
    }
  }

  function switchTab(tab) {
    activeTab = tab || 'overview';
    var btn = document.querySelector('#zeyad-workspace-hub [data-hub-tab="' + activeTab + '"]');
    if (btn) btn.click();
  }

  root.RGWorkspaceHub = {
    mount: mount,
    switchTab: switchTab,
    greetingText: greetingText
  };
})(typeof window !== 'undefined' ? window : globalThis);
