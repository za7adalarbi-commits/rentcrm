/**
 * RENTAL GATE CRM — Problems, Priorities, Supervisor Ticket Editing & ProblemUpdates Audit Trail
 */
(function (root) {
  'use strict';

  function esc(val) {
    return String(val === null || val === undefined ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtMention(text, employees) {
    if (root.RGCrmMentions && root.RGCrmMentions.renderHighlightedText) {
      return root.RGCrmMentions.renderHighlightedText(text, employees, esc);
    }
    return esc(text);
  }

  function fmtDateTime(val, ctx) {
    if (!val) return '-';
    if (ctx && typeof ctx.formatDateTime === 'function') return ctx.formatDateTime(val) || '-';
    if (root.RGApp && typeof root.RGApp.formatDateTime === 'function') return root.RGApp.formatDateTime(val) || '-';
    if (root.RGCrmCore && root.RGCrmCore.formatDateTimePreference) {
      var tf = (root.RGApp && root.RGApp.getTimeFormat) ? root.RGApp.getTimeFormat() : '24h';
      return root.RGCrmCore.formatDateTimePreference(val, tf, (ctx && ctx.lang) || 'ar') || '-';
    }
    return String(val).replace('T', ' ').substring(0, 16);
  }

  function prioBadge(p) {
    if (p === 'مرتفع') return '<span class="status-tag status-danger">مرتفع</span>';
    if (p === 'متوسط') return '<span class="status-tag status-warning">متوسط</span>';
    return '<span class="status-tag status-neutral">عادي</span>';
  }

  function statusBadge(s) {
    if (s === 'تم الحل' || s === 'مغلقة') return '<span class="status-tag status-success">' + esc(s) + '</span>';
    if (s === 'جديدة') return '<span class="status-tag status-danger">' + esc(s) + '</span>';
    return '<span class="status-tag status-warning">' + esc(s) + '</span>';
  }

  function isClosedStatus(s) {
    return root.RGCrmCore && root.RGCrmCore.isProblemClosedStatus
      ? root.RGCrmCore.isProblemClosedStatus(s)
      : (s === 'مغلقة' || s === 'تم الحل');
  }

  function runWithLock(btnEl, lockKey, fn, opts) {
    if (root.RGApp && root.RGApp.withActionLock) {
      return root.RGApp.withActionLock(btnEl, lockKey, fn, opts);
    }
    return Promise.resolve().then(fn);
  }

  function syncProblemUpdateInBackground(payload, ctx, onErrorRefresh, onSuccessSync) {
    var reqPayload = Object.assign({ _keepOptimisticCache: true, _spamChecked: true }, payload);
    return root.RGApi.callApi('updateProblem', reqPayload).then(function (res) {
      if (res && res.success) {
        if (onSuccessSync && res.data && res.data.id) onSuccessSync(res.data);
        if (ctx && ctx.refreshNotifications) ctx.refreshNotifications();
      } else {
        if (ctx && ctx.toast) ctx.toast((res && res.message) || 'تعذر مزامنة تحديث المشكلة.', true);
        if (onErrorRefresh) onErrorRefresh();
      }
      return res;
    }).catch(function () {
      if (ctx && ctx.toast) ctx.toast('تعذر الاتصال بالخادم أثناء حفظ المشكلة.', true);
      if (onErrorRefresh) onErrorRefresh();
    });
  }

  function syncProblemDeleteInBackground(payload, ctx, onErrorRefresh) {
    var reqPayload = Object.assign({ _keepOptimisticCache: true, _spamChecked: true }, payload);
    return root.RGApi.callApi('deleteProblem', reqPayload).then(function (res) {
      if (res && res.success) {
        if (ctx && ctx.refreshNotifications) ctx.refreshNotifications();
      } else {
        if (ctx && ctx.toast) ctx.toast((res && res.message) || 'تعذر حذف المشكلة.', true);
        if (onErrorRefresh) onErrorRefresh();
      }
      return res;
    }).catch(function () {
      if (ctx && ctx.toast) ctx.toast('تعذر الاتصال بالخادم أثناء حذف المشكلة.', true);
      if (onErrorRefresh) onErrorRefresh();
    });
  }

  async function render(container, ctx) {
    var t = ctx.t;
    var state = ctx.state.problems || { status: '', priority: '', employeeId: '', search: '', page: 1, displayMode: 'table' };
    if (!state.displayMode) state.displayMode = 'table';
    state.page = Math.max(1, Number(state.page || 1));
    var prbPageSize = 20;
    ctx.state.problems = state;
    if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();

    var isEn = ctx.lang === 'en';
    var core = root.RGCrmCore || {};
    var currentUser = (root.RGAuth && root.RGAuth.getUser) ? root.RGAuth.getUser() : null;
    var canViewPrbRates = !core.canUserViewSubSection || core.canUserViewSubSection(currentUser, 'sub_view_prb_rates');
    var canCloseTicketBtn = !core.canUserUseActionButton || core.canUserUseActionButton(currentUser, 'act_close_delete_ticket');
    var canExportPdf = !core.canUserUseActionButton || core.canUserUseActionButton(currentUser, 'act_export_pdf');
    var canExportExcel = !core.canUserUseActionButton || core.canUserUseActionButton(currentUser, 'act_export_excel');
    var RATES_VISIBLE_STORAGE_KEY = core.PROBLEM_RATE_VISIBILITY_STORAGE_KEY || 'rg_crm_problems_rate_visible_v1';
    var isRatesVisible = canViewPrbRates && (function () {
      if (typeof ctx.state.problemsRateVisible === 'boolean') return ctx.state.problemsRateVisible;
      try {
        var rawSaved = localStorage.getItem(RATES_VISIBLE_STORAGE_KEY);
        return rawSaved === 'true';
      } catch (_e) {
        return false;
      }
    })();
    ctx.state.problemsRateVisible = isRatesVisible;

    var empState = (root.RGApp && root.RGApp.getEmployeesState) ? root.RGApp.getEmployeesState() : null;
    var hasPreloadedEmps = Boolean(empState && empState.loaded && Array.isArray(empState.items) && empState.items.length > 0);
    var hasPrbFilter = Boolean(state.status || state.priority || state.employeeId || state.search);

    var [prbRes, empRes, resListRes, allPrbRes] = await Promise.all([
      root.RGApi.callApi('getProblems', Object.assign({}, state, { page: state.page, pageSize: prbPageSize, abortKey: 'prb:list' })),
      hasPreloadedEmps ? Promise.resolve({ success: true, data: { items: empState.items } }) : root.RGApi.callApi('getEmployees', {}),
      (canViewPrbRates && isRatesVisible) ? root.RGApi.callApi('getReservations', { page: 1, pageSize: 200, silentRefresh: true }) : Promise.resolve(null),
      (canViewPrbRates && isRatesVisible)
        ? root.RGApi.callApi('getProblems', { page: 1, pageSize: 500, silentRefresh: true })
        : Promise.resolve(null)
    ]);
    if (prbRes && prbRes.aborted) return;
    var prbLoadError = (!prbRes || !prbRes.success) ? ((prbRes && prbRes.message) || 'تعذر تحميل المشكلات.') : '';
    var items = (prbRes && prbRes.success && prbRes.data && prbRes.data.items) || [];
    var totalItems = Number((prbRes && prbRes.success && prbRes.data && prbRes.data.total != null) ? prbRes.data.total : items.length);
    var employees = (empRes.success && empRes.data && empRes.data.items) || [];
    var resItems = (resListRes && resListRes.success && resListRes.data && Array.isArray(resListRes.data.items)) ? resListRes.data.items : [];
    var allProblemsForRate = (allPrbRes && allPrbRes.success && allPrbRes.data && Array.isArray(allPrbRes.data.items)) ? allPrbRes.data.items : items;
    var ratesLoaded = Boolean(canViewPrbRates && isRatesVisible);

    function getToggleBtnHtml(visible) {
      var lbl = core.formatProblemRateToggleLabel
        ? core.formatProblemRateToggleLabel(visible, ctx.lang)
        : (isEn ? (visible ? 'Hide Problems / 100 Rate' : 'Show Problems / 100 Rate') : (visible ? 'إخفاء مؤشر نسبة المشكلات' : 'إظهار مؤشر نسبة المشكلات'));
      return '<span class="rg-rate-toggle-icon" aria-hidden="true">' + (visible ? '▾' : '▸') + '</span> ' +
        '<span class="rg-rate-toggle-text">' + esc(lbl) + '</span>';
    }

    var prbOpenNow = items.filter(function (p) { return !isClosedStatus(p.status); }).length;
    var prbHighNow = items.filter(function (p) { return p.priority === 'مرتفع' || p.priority === 'مرتفعة' || p.priority === 'عاجلة'; }).length;
    var prbClosedNow = items.length - prbOpenNow;

    container.innerHTML =
      (canViewPrbRates ? '<div class="surface-card rg-problem-rate-card' + (isRatesVisible ? '' : ' hidden') + '" id="prb-rates-card"></div>' : '') +
      '<div class="surface-card rg-stagger-in">' +
        '<div class="section-header">' +
          '<div>' +
            '<h2 class="section-title">' + t('nav_problems') + '</h2>' +
            '<p class="section-subtitle">' + (isEn ? 'Matching problems total: ' : 'إجمالي المشكلات المطابقة: ') + '<strong class="tabular-nums" id="prb-total-count">' + items.length + '</strong></p>' +
          '</div>' +
          '<div class="toolbar-row" style="margin-bottom:0;flex-wrap:wrap;">' +
            '<div class="rg-view-mode-switch" id="prb-view-mode" role="group" aria-label="طريقة العرض">' +
              '<button type="button" class="rg-view-mode-btn' + (state.displayMode !== 'kanban' ? ' active' : '') + '" data-prb-view="table">' +
                '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>' +
                '<span>' + (isEn ? 'Table' : 'جدول') + '</span>' +
              '</button>' +
              '<button type="button" class="rg-view-mode-btn' + (state.displayMode === 'kanban' ? ' active' : '') + '" data-prb-view="kanban">' +
                '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="18" rx="1"/><rect x="14" y="3" width="7" height="12" rx="1"/></svg>' +
                '<span>' + (isEn ? 'Kanban Board' : 'لوحة كانبان') + '</span>' +
              '</button>' +
            '</div>' +
            (canViewPrbRates ? (
              '<button type="button" class="btn btn-sm rg-rate-toggle-btn' + (isRatesVisible ? ' is-visible' : '') + '" id="prb-toggle-rates-btn" aria-expanded="' + (isRatesVisible ? 'true' : 'false') + '" aria-controls="prb-rates-card">' +
                getToggleBtnHtml(isRatesVisible) +
              '</button>'
            ) : '') +
            ((root.RGExportMenu && (canExportPdf || canExportExcel))
              ? root.RGExportMenu.renderHtml({
                  wrapId: 'prb-export-wrap',
                  btnId: 'prb-export-btn',
                  small: true,
                  canPdf: canExportPdf,
                  canExcel: canExportExcel,
                  lang: ctx.lang
                })
              : (canExportPdf ? '<button type="button" class="btn btn-sm btn-charcoal" id="prb-export-pdf">' + (isEn ? 'Export PDF' : 'تصدير PDF') + '</button>' : '')) +
          '</div>' +
        '</div>' +
        '<div class="rg-emp-summary-strip" id="prb-summary-strip" style="margin-bottom:12px;">' +
          '<div class="rg-emp-summary-card"><span class="text-xs font-semibold" style="color:var(--text-muted);">' + (isEn ? 'Total Tickets' : 'إجمالي المشكلات') + '</span><strong class="text-lg font-extrabold tabular-nums" id="prb-sum-total">' + totalItems + '</strong></div>' +
          '<div class="rg-emp-summary-card"><span class="text-xs font-semibold" style="color:var(--status-warning-text);">' + (isEn ? 'Open / Active' : 'المفتوحة حالياً') + '</span><strong class="text-lg font-extrabold tabular-nums" id="prb-sum-open" style="color:var(--status-warning-text);">' + prbOpenNow + '</strong></div>' +
          '<div class="rg-emp-summary-card"><span class="text-xs font-semibold" style="color:var(--status-danger-text);">' + (isEn ? 'High Priority' : 'أولوية مرتفعة') + '</span><strong class="text-lg font-extrabold tabular-nums" id="prb-sum-high" style="color:var(--status-danger-text);">' + prbHighNow + '</strong></div>' +
          '<div class="rg-emp-summary-card"><span class="text-xs font-semibold" style="color:var(--status-success-text);">' + (isEn ? 'Resolved' : 'تم الحل / مغلقة') + '</span><strong class="text-lg font-extrabold tabular-nums" id="prb-sum-closed" style="color:var(--status-success-text);">' + prbClosedNow + '</strong></div>' +
        '</div>' +
        '<div class="filter-grid" style="margin-bottom:14px;">' +
          '<input type="search" class="input" id="prb-search" placeholder="بحث برقم المشكلة أو الحجز أو العميل..." value="' + esc(state.search || '') + '">' +
          '<select class="select" id="prb-status" aria-label="حالة المشكلة"><option value="">جميع الحالات</option>' +
            root.RGCrmCore.PROBLEM_STATUSES.map(function (s) { return '<option value="' + esc(s) + '"' + (state.status === s ? ' selected' : '') + '>' + esc(s) + '</option>'; }).join('') +
          '</select>' +
          '<select class="select" id="prb-prio" aria-label="الأولوية"><option value="">جميع الأولويات</option>' +
            root.RGCrmCore.PROBLEM_PRIORITIES.map(function (p) { return '<option value="' + esc(p) + '"' + (state.priority === p ? ' selected' : '') + '>' + esc(p) + '</option>'; }).join('') +
          '</select>' +
          '<select class="select" id="prb-emp" aria-label="المسؤول"><option value="">جميع الموظفين</option>' +
            employees.map(function (e) { return '<option value="' + esc(e.id) + '"' + (state.employeeId === e.id ? ' selected' : '') + '>' + esc(e.name) + '</option>'; }).join('') +
          '</select>' +
          '<button type="button" class="btn btn-sm" id="prb-reset">إعادة ضبط</button>' +
        '</div>' +
        '<div id="prb-table-region"></div>' +
      '</div>';

    var activePrbSeq = 0;
    var lastPaintedPrbSearch = String(state.search || '');

    function preFilterVisibleProblemsForSearch(queryStr) {
      var trimmed = String(queryStr || '').trim();
      var region = container.querySelector('#prb-table-region');
      if (!trimmed) return;
      if (core && core.filterProblemsList && items.length > 0) {
        var matching = core.filterProblemsList(items, Object.assign({}, state, { search: trimmed }));
        if (matching.length > 0) {
          paintProblemsRegion(matching, { keepPaintedSearch: true });
          return;
        }
      }
      if (region) {
        region.innerHTML = '<div class="rg-skeleton-table"><div class="rg-skeleton-row"></div><div class="rg-skeleton-row"></div><div class="rg-skeleton-row"></div></div>';
      }
    }

    async function ensureRatesLoadedAndPaint() {
      if (ratesLoaded) {
        paintProblemRatesCard(allProblemsForRate);
        return;
      }
      var [rRes, pAllRes] = await Promise.all([
        root.RGApi.callApi('getReservations', { page: 1, pageSize: 200, silentRefresh: true }),
        root.RGApi.callApi('getProblems', { page: 1, pageSize: 500, silentRefresh: true })
      ]);
      if (!container.isConnected) return;
      resItems = (rRes && rRes.success && rRes.data && Array.isArray(rRes.data.items)) ? rRes.data.items : [];
      allProblemsForRate = (pAllRes && pAllRes.success && pAllRes.data && Array.isArray(pAllRes.data.items)) ? pAllRes.data.items : items;
      ratesLoaded = true;
      paintProblemRatesCard(allProblemsForRate);
    }

    function setRatesVisible(nextVisible) {
      isRatesVisible = Boolean(nextVisible);
      ctx.state.problemsRateVisible = isRatesVisible;
      try {
        localStorage.setItem(RATES_VISIBLE_STORAGE_KEY, isRatesVisible ? 'true' : 'false');
      } catch (_e) {}
      var rateCardEl = container.querySelector('#prb-rates-card');
      if (rateCardEl) {
        rateCardEl.classList.toggle('hidden', !isRatesVisible);
      }
      var toggleBtnEl = container.querySelector('#prb-toggle-rates-btn');
      if (toggleBtnEl) {
        toggleBtnEl.setAttribute('aria-expanded', isRatesVisible ? 'true' : 'false');
        toggleBtnEl.classList.toggle('is-visible', isRatesVisible);
        toggleBtnEl.innerHTML = getToggleBtnHtml(isRatesVisible);
      }
      if (isRatesVisible && !ratesLoaded) {
        ensureRatesLoadedAndPaint().catch(function () {});
      }
    }

    var toggleRatesBtn = container.querySelector('#prb-toggle-rates-btn');
    if (toggleRatesBtn) {
      toggleRatesBtn.addEventListener('click', function () {
        setRatesVisible(!isRatesVisible);
      });
    }

    function paintProblemRatesCard(prbSourceList) {
      var rateHost = container.querySelector('#prb-rates-card');
      if (!rateHost) return;
      rateHost.classList.toggle('hidden', !isRatesVisible);
      var metrics = (root.RGCrmCore && root.RGCrmCore.computeProblemsPer100Bookings)
        ? root.RGCrmCore.computeProblemsPer100Bookings(resItems, prbSourceList || allProblemsForRate)
        : { overall: { totalBookings: 0, problemsCount: 0, openProblemsCount: 0, resolvedProblemsCount: 0, ratePer100: 0, severity: 'normal' }, byCompany: [], byBranch: [] };
      var ov = metrics.overall;
      rateHost.innerHTML =
        '<div class="section-header" style="margin-bottom:12px;">' +
          '<div>' +
            '<h3 class="section-title">' + (isEn ? 'Problems per 100 Bookings Indicator' : 'مؤشر نسبة المشكلات لكل 100 حجز (حسب الشركة والفرع)') + '</h3>' +
            '<p class="section-subtitle">' + (isEn ? 'Overall rate: ' : 'المعدل العام: ') + '<strong class="tabular-nums">' + ov.ratePer100 + '</strong> ' + (isEn ? 'problems / 100 bookings' : 'مشكلة / 100 حجز') + ' (<span class="tabular-nums">' + ov.problemsCount + ' / ' + ov.totalBookings + '</span>)</p>' +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
            '<span class="rg-rate-badge is-' + esc(ov.severity) + ' tabular-nums" dir="ltr">' + ov.ratePer100 + ' / 100</span>' +
            '<button type="button" class="btn btn-sm rg-rate-hide-inline-btn" id="prb-hide-rates-inline-btn" title="' + (isEn ? 'Hide indicator' : 'إخفاء مؤشر نسبة المشكلات') + '">' +
              (isEn ? 'Hide' : 'إخفاء') +
            '</button>' +
          '</div>' +
        '</div>' +
        '<div class="rg-rate-split-grid">' +
          '<div class="rg-rate-panel">' +
            '<h4 class="rg-rate-panel-title">' + (isEn ? 'By Company' : 'أعلى الشركات نسبةً للمشكلات') + '</h4>' +
            (metrics.byCompany.length === 0
              ? '<div class="empty-state" style="padding:12px;">' + (isEn ? 'Insufficient data.' : 'لا توجد بيانات كافية.') + '</div>'
              : '<div class="rg-rate-list">' + metrics.byCompany.slice(0, 5).map(function (c) {
                  return '<div class="rg-rate-row">' +
                    '<div><strong>' + esc(c.companyName) + '</strong><div class="cell-sub tabular-nums">' +
                      (isEn ? (c.problemsCount + ' problems / ' + c.totalBookings + ' bookings') : (c.problemsCount + ' مشكلة من ' + c.totalBookings + ' حجز')) +
                    '</div></div>' +
                    '<span class="rg-rate-badge is-' + esc(c.severity) + ' tabular-nums" dir="ltr">' + c.ratePer100 + ' / 100</span>' +
                  '</div>';
                }).join('') + '</div>') +
          '</div>' +
          '<div class="rg-rate-panel">' +
            '<h4 class="rg-rate-panel-title">' + (isEn ? 'By Branch' : 'أعلى الفروع نسبةً للمشكلات') + '</h4>' +
            (metrics.byBranch.length === 0
              ? '<div class="empty-state" style="padding:12px;">' + (isEn ? 'Insufficient data.' : 'لا توجد بيانات كافية.') + '</div>'
              : '<div class="rg-rate-list">' + metrics.byBranch.slice(0, 5).map(function (b) {
                  return '<div class="rg-rate-row">' +
                    '<div><strong>' + esc(b.branchName) + '</strong><div class="cell-sub">' + esc(b.companyName) + ' · <span class="tabular-nums">' + b.problemsCount + ' / ' + b.totalBookings + '</span></div></div>' +
                    '<span class="rg-rate-badge is-' + esc(b.severity) + ' tabular-nums" dir="ltr">' + b.ratePer100 + ' / 100</span>' +
                  '</div>';
                }).join('') + '</div>') +
          '</div>' +
        '</div>';

      var inlineHideBtn = rateHost.querySelector('#prb-hide-rates-inline-btn');
      if (inlineHideBtn) {
        inlineHideBtn.addEventListener('click', function () {
          setRatesVisible(false);
        });
      }
    }

    function filterAndApplyLocalProblem(updatedPrb) {
      if (!updatedPrb) return;
      var existsInAll = allProblemsForRate.some(function (x) { return x && x.id === updatedPrb.id; });
      allProblemsForRate = existsInAll
        ? allProblemsForRate.map(function (x) { return (x && x.id === updatedPrb.id) ? updatedPrb : x; })
        : [updatedPrb].concat(allProblemsForRate);
      if (core && core.reapplyProblemDeltaToFilteredList) {
        items = core.reapplyProblemDeltaToFilteredList(items, [updatedPrb], [], state);
      } else {
        var existsInItems = items.some(function (x) { return x && x.id === updatedPrb.id; });
        items = existsInItems
          ? items.map(function (x) { return (x && x.id === updatedPrb.id) ? updatedPrb : x; })
          : [updatedPrb].concat(items);
        if (state.status) {
          items = items.filter(function (x) { return x.status === state.status; });
        }
        if (state.priority) {
          items = items.filter(function (x) { return x.priority === state.priority; });
        }
        if (state.employeeId) {
          items = items.filter(function (x) { return Array.isArray(x.assignedEmployeeIds) && x.assignedEmployeeIds.indexOf(state.employeeId) !== -1; });
        }
        if (state.search) {
          var qLow = String(state.search).trim().toLowerCase();
          items = items.filter(function (x) {
            return (String(x.problemNumber || '') + ' ' + String(x.reservationNumber || '') + ' ' + String(x.customerName || '') + ' ' + String(x.description || '')).toLowerCase().indexOf(qLow) !== -1;
          });
        }
      }
      if (isRatesVisible) paintProblemRatesCard(allProblemsForRate);
      paintProblemsRegion(items);
    }

    function filterAndRemoveLocalProblem(problemId) {
      var targetId = String(problemId || '').trim();
      if (!targetId) return;
      allProblemsForRate = allProblemsForRate.filter(function (x) { return x && String(x.id) !== targetId; });
      if (core && core.reapplyProblemDeltaToFilteredList) {
        items = core.reapplyProblemDeltaToFilteredList(items, [], [], state, [targetId]);
      } else {
        items = items.filter(function (x) { return x && String(x.id) !== targetId; });
      }
      if (isRatesVisible) paintProblemRatesCard(allProblemsForRate);
      paintProblemsRegion(items);
    }

    function paintProblemsError(msg) {
      var region = container.querySelector('#prb-table-region');
      if (!region) return;
      region.innerHTML =
        '<div class="rg-error-banner" role="alert">' +
          '<div class="rg-error-banner-body">' +
            '<div class="rg-error-banner-title">' + (isEn ? 'Failed to load problems' : 'تعذر تحميل قائمة المشكلات') + '</div>' +
            '<div class="rg-error-banner-msg">' + esc(msg || 'تعذر تحميل المشكلات.') + '</div>' +
          '</div>' +
          '<button type="button" class="btn btn-sm btn-primary" id="prb-retry-btn">' + (isEn ? 'Retry' : 'إعادة المحاولة') + '</button>' +
        '</div>';
      var pRetry = document.getElementById('prb-retry-btn');
      if (pRetry) pRetry.addEventListener('click', function () { refreshProblemsRegion({ forceRefresh: true }); });
    }

    function buildProblemsKanbanHtml(list) {
      var lanes = [
        { key: 'new', targetStatus: 'جديدة', shortLabel: isEn ? 'New' : 'جديدة', title: isEn ? 'New' : 'جديدة', tone: 'status-danger', match: function (s) { return s === 'جديدة' || s === 'مفتوحة'; } },
        { key: 'in_progress', targetStatus: 'قيد المعالجة', shortLabel: isEn ? 'Working' : 'قيد المعالجة', title: isEn ? 'In Progress' : 'قيد المعالجة', tone: 'status-warning', match: function (s) { return s === 'قيد المعالجة' || s === 'قيد المتابعة'; } },
        { key: 'escalated', targetStatus: 'بانتظار العميل', shortLabel: isEn ? 'Waiting' : 'بانتظار العميل', title: isEn ? 'Waiting / Escalated' : 'بانتظار رد / مصعّدة', tone: 'status-danger', match: function (s) { return s === 'بانتظار العميل' || s === 'بانتظار الشركة' || s === 'مصعّدة' || s === 'مصعدة'; } },
        { key: 'resolved', targetStatus: 'تم الحل', shortLabel: isEn ? 'Resolved' : 'تم الحل', title: isEn ? 'Resolved / Closed' : 'تم الحل / مغلقة', tone: 'status-success', match: function (s) { return isClosedStatus(s); } }
      ];
      var grouped = { new: [], in_progress: [], escalated: [], resolved: [] };
      (list || []).forEach(function (p) {
        var s = String(p.status || '').trim();
        if (lanes[3].match(s)) grouped.resolved.push(p);
        else if (lanes[2].match(s)) grouped.escalated.push(p);
        else if (lanes[1].match(s)) grouped.in_progress.push(p);
        else grouped.new.push(p);
      });
      return '<div class="rg-kanban-board rg-stagger-in" data-kanban-board="problems">' +
        lanes.map(function (lane) {
          var cards = grouped[lane.key] || [];
          return '<section class="rg-kanban-col" data-lane-key="' + esc(lane.key) + '" data-target-status="' + esc(lane.targetStatus) + '">' +
            '<header class="rg-kanban-col-head">' +
              '<span class="rg-kanban-col-title"><span class="status-tag ' + lane.tone + '">' + esc(lane.title) + '</span></span>' +
              '<span class="rg-kanban-col-count">' + cards.length + '</span>' +
            '</header>' +
            '<div class="rg-kanban-list">' +
              (cards.length === 0
                ? '<div class="rg-empty-state is-compact"><p class="rg-empty-desc">' + (isEn ? 'Drop ticket here or use card controls' : 'اسحب التذكرة هنا أو استخدم أزرار النقل') + '</p></div>'
                : cards.map(function (p) {
                    var closed = isClosedStatus(p.status);
                    var assigneeName = (p.assignedEmployeeNames && p.assignedEmployeeNames[0]) || p.createdByName || 'فريق الدعم';
                    var initials = String(assigneeName || 'د').trim().charAt(0) || 'د';
                    var movePills = lanes.filter(function (l) { return l.key !== lane.key; }).map(function (l) {
                      return '<button type="button" class="rg-kanban-move-btn prb-kanban-move" data-id="' + esc(p.id) + '" data-target-status="' + esc(l.targetStatus) + '" title="' + esc((isEn ? 'Move to ' : 'نقل إلى ') + l.title) + '">' + esc(l.shortLabel) + '</button>';
                    }).join('');
                    return '<article class="rg-kanban-card" data-prb-row="' + esc(p.id) + '" data-kanban-id="' + esc(p.id) + '" data-kanban-status="' + esc(p.status || 'جديدة') + '" draggable="true">' +
                      '<div class="rg-kanban-card-top">' +
                        '<span class="rg-kanban-card-id" dir="ltr">' + esc(p.problemNumber) + '</span>' +
                        prioBadge(p.priority) +
                      '</div>' +
                      '<div class="rg-kanban-card-title">' +
                        '<button type="button" class="rg-customer-link" data-cust-id="' + esc(p.customerId || '') + '" data-res-id="' + esc(p.reservationId || '') + '">' + esc(p.customerName || '-') + '</button>' +
                        ' · <button type="button" class="btn-link-inline mono prb-open-res" dir="ltr" data-res-id="' + esc(p.reservationId) + '" style="font-size:11.5px;">' + esc(p.reservationNumber) + '</button>' +
                      '</div>' +
                      '<p class="rg-kanban-card-desc">' + fmtMention(p.description, employees) + '</p>' +
                      '<div style="display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--text-secondary);">' +
                        '<span class="rg-avatar-xs">' + esc(initials) + '</span>' +
                        '<span>' + esc(assigneeName) + '</span>' +
                      '</div>' +
                      '<div class="rg-kanban-move-row"><span style="font-size:10.5px;color:var(--text-muted);">' + (isEn ? 'Move:' : 'نقل:') + '</span><div class="rg-kanban-move-pills">' + movePills + '</div></div>' +
                      '<div class="rg-kanban-card-foot">' +
                        '<button type="button" class="btn btn-sm btn-primary btn-manage-prb" data-id="' + esc(p.id) + '">متابعة</button>' +
                        ((!closed && canCloseTicketBtn) ? '<button type="button" class="btn btn-sm btn-danger btn-close-prb" data-id="' + esc(p.id) + '">إغلاق</button>' : '') +
                      '</div>' +
                    '</article>';
                  }).join('')) +
            '</div>' +
          '</section>';
        }).join('') +
      '</div>';
    }

    function paintProblemsRegion(list, paintOpts) {
      var pOpts = paintOpts || {};
      items = list || [];
      var effectiveTotal = Number(pOpts.total != null ? pOpts.total : Math.max(totalItems, items.length));
      totalItems = effectiveTotal;
      if (!pOpts.keepPaintedSearch) {
        lastPaintedPrbSearch = String(state.search || '');
      }
      var countEl = container.querySelector('#prb-total-count');
      if (countEl) countEl.textContent = String(effectiveTotal);
      var sumTot = container.querySelector('#prb-sum-total');
      var sumOpen = container.querySelector('#prb-sum-open');
      var sumHigh = container.querySelector('#prb-sum-high');
      var sumClosed = container.querySelector('#prb-sum-closed');
      var openC = items.filter(function (p) { return !isClosedStatus(p.status); }).length;
      if (sumTot) sumTot.textContent = String(effectiveTotal);
      if (sumOpen) sumOpen.textContent = String(openC);
      if (sumHigh) sumHigh.textContent = String(items.filter(function (p) { return p.priority === 'مرتفع' || p.priority === 'مرتفعة' || p.priority === 'عاجلة'; }).length);
      if (sumClosed) sumClosed.textContent = String(Math.max(0, items.length - openC));

      var region = container.querySelector('#prb-table-region');
      if (!region) return;
      var activeSearchTrim = String(state.search || '').trim();
      var totalPages = Math.max(1, Math.ceil(effectiveTotal / prbPageSize));
      region.innerHTML = (items.length === 0
        ? '<div class="rg-empty-state">' +
            '<div class="rg-empty-icon"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/></svg></div>' +
            '<h4 class="rg-empty-title">' + (activeSearchTrim ? 'لا توجد مشكلات مطابقة للبحث' : 'لا توجد مشكلات مطابقة للفلاتر الحالية') + '</h4>' +
            '<p class="rg-empty-desc">' + (activeSearchTrim ? ('لم نعثر على تذاكر مطابقة للعبارة "' + esc(activeSearchTrim) + '"') : 'القائمة نظيفة تماماً أو لا توجد تذاكر ضمن التصنيف المحدد.') + '</p>' +
            (activeSearchTrim ? '<button type="button" class="btn btn-sm btn-primary" id="prb-empty-clear-search">مسح البحث</button>' : '') +
          '</div>'
        : (state.displayMode === 'kanban'
            ? buildProblemsKanbanHtml(items)
            : '<div class="table-wrap"><table class="data-table"><thead><tr>' +
                '<th>رقم المشكلة</th><th>رقم الحجز</th><th>العميل</th><th>الوصف</th><th>الأولوية</th><th>الحالة</th><th>المنشئ</th><th>المسؤولون</th><th>آخر تحديث</th><th>إدارة</th>' +
              '</tr></thead><tbody>' +
                items.map(function (p) {
                  var closed = isClosedStatus(p.status);
                  return '<tr data-prb-row="' + esc(p.id) + '">' +
                    '<td class="mono" style="white-space:nowrap;" dir="ltr"><strong>' + esc(p.problemNumber) + '</strong></td>' +
                    '<td class="mono" style="white-space:nowrap;"><button type="button" class="btn-link-inline prb-open-res" dir="ltr" data-res-id="' + esc(p.reservationId) + '">' + esc(p.reservationNumber) + '</button></td>' +
                    '<td><button type="button" class="rg-customer-link" data-cust-id="' + esc(p.customerId || '') + '" data-res-id="' + esc(p.reservationId || '') + '">' + esc(p.customerName || '-') + '</button></td>' +
                    '<td style="max-width:260px;">' + fmtMention(p.description, employees) + '</td>' +
                    '<td>' + prioBadge(p.priority) + '</td>' +
                    '<td>' + statusBadge(p.status) + '</td>' +
                    '<td>' + esc(p.createdByName) + '</td>' +
                    '<td>' + esc((p.assignedEmployeeNames || []).join('، ') || '-') + '</td>' +
                    '<td class="mono tabular-nums" dir="ltr" style="white-space:nowrap;">' + esc(fmtDateTime(p.updatedAt, ctx)) + '</td>' +
                    '<td><div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">' +
                      '<button type="button" class="btn btn-sm btn-primary btn-manage-prb" data-id="' + esc(p.id) + '">متابعة / تحديث</button>' +
                      ((!closed && canCloseTicketBtn) ? '<button type="button" class="btn btn-sm btn-danger btn-close-prb" data-id="' + esc(p.id) + '">إغلاق المشكلة</button>' : '') +
                      (canCloseTicketBtn ? '<button type="button" class="btn btn-sm btn-danger btn-delete-prb" data-id="' + esc(p.id) + '" data-num="' + esc(p.problemNumber) + '" data-confirm="0" aria-label="' + (isEn ? ('Delete problem ' + esc(p.problemNumber)) : ('حذف المشكلة ' + esc(p.problemNumber))) + '">' + (isEn ? 'Delete' : 'حذف') + '</button>' : '') +
                    '</div></td>' +
                  '</tr>';
                }).join('') +
              '</tbody></table></div>')) +
        (core && typeof core.renderResultsCounterHtml === 'function'
          ? core.renderResultsCounterHtml({
              id: 'prb-results-counter',
              total: effectiveTotal,
              displayedCount: items.length,
              page: state.page,
              pageSize: prbPageSize,
              isFiltered: Boolean(state.status || state.priority || state.employeeId || state.search),
              lang: ctx && ctx.lang,
              entityLabelAr: 'مشكلة',
              entityLabelEn: 'problems'
            })
          : '') +
        (totalPages > 1
          ? '<div class="pagination-bar" style="margin-top:8px;">' +
              '<span class="meta-inline">' + (isEn ? 'Page ' : 'صفحة ') + state.page + (isEn ? ' of ' : ' من ') + totalPages + '</span>' +
              '<div style="display:flex;gap:8px;">' +
                '<button type="button" class="btn btn-sm" id="prb-prev-page"' + (state.page <= 1 ? ' disabled' : '') + '>' + (isEn ? 'Previous' : 'السابق') + '</button>' +
                '<button type="button" class="btn btn-sm" id="prb-next-page"' + (state.page >= totalPages ? ' disabled' : '') + '>' + (isEn ? 'Next' : 'التالي') + '</button>' +
              '</div>' +
            '</div>'
          : '');

      var prbPrevBtn = region.querySelector('#prb-prev-page');
      if (prbPrevBtn) {
        prbPrevBtn.addEventListener('click', function () {
          if (state.page > 1) {
            state.page -= 1;
            if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
            refreshProblemsRegion({ forceRefresh: true });
          }
        });
      }
      var prbNextBtn = region.querySelector('#prb-next-page');
      if (prbNextBtn) {
        prbNextBtn.addEventListener('click', function () {
          if (state.page < totalPages) {
            state.page += 1;
            if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
            refreshProblemsRegion({ forceRefresh: true });
          }
        });
      }

      var clearEmptySearchBtn = region.querySelector('#prb-empty-clear-search');
      if (clearEmptySearchBtn) {
        clearEmptySearchBtn.addEventListener('click', function () {
          state.search = '';
          state.page = 1;
          var searchInp = document.getElementById('prb-search');
          if (searchInp) searchInp.value = '';
          if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
          refreshProblemsRegion({ forceRefresh: true });
        });
      }

      region.querySelectorAll('.prb-open-res').forEach(function (btn) {
        btn.addEventListener('click', function () {
          root.RGReservations.openReservationDrawer(btn.getAttribute('data-res-id'), ctx, employees, function () {
            refreshProblemsRegion();
          });
        });
      });

      region.querySelectorAll('.btn-manage-prb').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var p = items.find(function (x) { return x.id === btn.getAttribute('data-id'); });
          if (p) {
            openProblemUpdateModal(p, employees, ctx, function (optUpdated) {
              if (optUpdated && optUpdated._deletedProblemId) filterAndRemoveLocalProblem(optUpdated._deletedProblemId);
              else if (optUpdated) filterAndApplyLocalProblem(optUpdated);
              else refreshProblemsRegion();
            });
          }
        });
      });

      region.querySelectorAll('.btn-close-prb').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var pid = btn.getAttribute('data-id');
          var p = items.find(function (x) { return x.id === pid; });
          if (!p) return;
          runWithLock(btn, 'updateProblem:' + pid, function () {
            var prevItems = items.slice();
            var prevAllProblems = allProblemsForRate.slice();
            var closePayload = {
              problemId: pid,
              expectedUpdatedAt: p.updatedAt || '',
              baseSnapshot: {
                status: p.status || '',
                priority: p.priority || '',
                description: p.description || '',
                customerName: p.customerName || '',
                assignedEmployeeIds: Array.isArray(p.assignedEmployeeIds) ? p.assignedEmployeeIds.slice() : []
              },
              status: 'مغلقة',
              priority: p.priority || 'متوسط',
              note: 'تم إغلاق المشكلة'
            };
            var user = root.RGAuth.getUser();
            if (root.RGApi.applyOptimisticMutation) {
              root.RGApi.applyOptimisticMutation('updateProblem', closePayload, user);
            }
            var optUpdated = root.RGCrmCore && root.RGCrmCore.applyOptimisticProblemPatch
              ? root.RGCrmCore.applyOptimisticProblemPatch(p, closePayload, user, employees)
              : Object.assign({}, p, { status: 'مغلقة' });
            filterAndApplyLocalProblem(optUpdated);
            ctx.toast('تم إغلاق المشكلة ' + p.problemNumber + ' بنجاح.');
            return syncProblemUpdateInBackground(closePayload, ctx, function () {
              items = prevItems;
              allProblemsForRate = prevAllProblems;
              paintProblemsRegion(items);
              if (isRatesVisible) paintProblemRatesCard(allProblemsForRate);
              refreshProblemsRegion({ forceRefresh: true, silentRefresh: true });
            }, function (srvPrb) {
              filterAndApplyLocalProblem(srvPrb);
            });
          }, { spamAction: 'updateProblem', spamSig: pid + ':مغلقة' });
        });
      });

      region.querySelectorAll('.btn-delete-prb').forEach(function (btn) {
        btn.addEventListener('click', function () {
          if (btn.getAttribute('data-confirm') !== '1') {
            btn.setAttribute('data-confirm', '1');
            btn.textContent = isEn ? 'Confirm Delete?' : 'تأكيد الحذف؟';
            setTimeout(function () {
              if (document.body.contains(btn)) {
                btn.setAttribute('data-confirm', '0');
                btn.textContent = isEn ? 'Delete' : 'حذف';
              }
            }, 4000);
            return;
          }
          var pid = btn.getAttribute('data-id');
          var p = items.find(function (x) { return x.id === pid; });
          if (!p) return;
          runWithLock(btn, 'deleteProblem:' + pid, function () {
            var prevItems = items.slice();
            var prevAllProblems = allProblemsForRate.slice();
            var delPayload = {
              problemId: pid,
              expectedUpdatedAt: p.updatedAt || '',
              reservationId: p.reservationId || ''
            };
            var user = root.RGAuth.getUser();
            if (root.RGApi.applyOptimisticMutation) {
              root.RGApi.applyOptimisticMutation('deleteProblem', delPayload, user);
            }
            filterAndRemoveLocalProblem(pid);
            ctx.toast((isEn ? 'Deleted problem ' : 'تم حذف المشكلة ') + (p.problemNumber || '') + (isEn ? '.' : ' بنجاح.'));
            return syncProblemDeleteInBackground(delPayload, ctx, function () {
              items = prevItems;
              allProblemsForRate = prevAllProblems;
              paintProblemsRegion(items);
              if (isRatesVisible) paintProblemRatesCard(allProblemsForRate);
              refreshProblemsRegion({ forceRefresh: true, silentRefresh: true });
            });
          }, { spamAction: 'deleteProblem', spamSig: 'deleteProblem:' + pid });
        });
      });

      function applyProblemKanbanTransition(pid, targetStatus, triggerEl) {
        var p = items.find(function (x) { return x && x.id === pid; });
        if (!p || !targetStatus) return;
        var studioCore = root.RGCrmStudioCore;
        var validStatuses = (core && core.PROBLEM_STATUSES) || ['جديدة', 'قيد المعالجة', 'بانتظار العميل', 'بانتظار الشركة', 'تم الحل', 'مغلقة'];
        var dropCheck = studioCore && studioCore.computeKanbanDropUpdate
          ? studioCore.computeKanbanDropUpdate(p.status || 'جديدة', targetStatus, validStatuses)
          : { valid: true, changed: p.status !== targetStatus, nextStatus: targetStatus };
        if (!dropCheck.valid || !dropCheck.changed) return;

        runWithLock(triggerEl || null, 'updateProblem:' + pid, function () {
          var prevItems = items.slice();
          var prevAllProblems = allProblemsForRate.slice();
          var payload = {
            problemId: pid,
            expectedUpdatedAt: p.updatedAt || '',
            baseSnapshot: {
              status: p.status || '',
              priority: p.priority || '',
              description: p.description || '',
              customerName: p.customerName || '',
              assignedEmployeeIds: Array.isArray(p.assignedEmployeeIds) ? p.assignedEmployeeIds.slice() : []
            },
            status: dropCheck.nextStatus,
            priority: p.priority || 'متوسط',
            note: (isEn ? 'Moved to ' : 'تحديث الحالة إلى ') + dropCheck.nextStatus
          };
          var user = root.RGAuth.getUser();
          if (root.RGApi.applyOptimisticMutation) {
            root.RGApi.applyOptimisticMutation('updateProblem', payload, user);
          }
          var optUpdated = (core && core.applyOptimisticProblemPatch)
            ? core.applyOptimisticProblemPatch(p, payload, user, employees)
            : Object.assign({}, p, { status: dropCheck.nextStatus });
          filterAndApplyLocalProblem(optUpdated);
          ctx.toast((isEn ? 'Ticket moved to: ' : 'تم نقل التذكرة إلى: ') + dropCheck.nextStatus);
          return syncProblemUpdateInBackground(payload, ctx, function () {
            items = prevItems;
            allProblemsForRate = prevAllProblems;
            paintProblemsRegion(items);
            if (isRatesVisible) paintProblemRatesCard(allProblemsForRate);
            refreshProblemsRegion({ forceRefresh: true, silentRefresh: true });
          }, function (srvPrb) {
            filterAndApplyLocalProblem(srvPrb);
          });
        }, { spamAction: 'updateProblem', spamSig: pid + ':' + dropCheck.nextStatus });
      }

      region.querySelectorAll('.prb-kanban-move').forEach(function (mvBtn) {
        mvBtn.addEventListener('click', function () {
          applyProblemKanbanTransition(mvBtn.getAttribute('data-id'), mvBtn.getAttribute('data-target-status'), mvBtn);
        });
      });

      var draggedPrbId = '';
      region.querySelectorAll('[data-kanban-board="problems"] .rg-kanban-card[draggable="true"]').forEach(function (card) {
        card.addEventListener('dragstart', function (ev) {
          draggedPrbId = card.getAttribute('data-kanban-id') || '';
          card.classList.add('is-dragging');
          if (ev.dataTransfer) {
            ev.dataTransfer.effectAllowed = 'move';
            try { ev.dataTransfer.setData('text/plain', draggedPrbId); } catch (_e) {}
          }
        });
        card.addEventListener('dragend', function () {
          draggedPrbId = '';
          card.classList.remove('is-dragging');
          region.querySelectorAll('.rg-kanban-col.is-drop-target').forEach(function (colEl) {
            colEl.classList.remove('is-drop-target');
          });
        });
      });

      region.querySelectorAll('[data-kanban-board="problems"] .rg-kanban-col[data-target-status]').forEach(function (colEl) {
        colEl.addEventListener('dragover', function (ev) {
          if (!draggedPrbId) return;
          ev.preventDefault();
          if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
          colEl.classList.add('is-drop-target');
        });
        colEl.addEventListener('dragleave', function (ev) {
          if (ev.relatedTarget && colEl.contains(ev.relatedTarget)) return;
          colEl.classList.remove('is-drop-target');
        });
        colEl.addEventListener('drop', function (ev) {
          ev.preventDefault();
          colEl.classList.remove('is-drop-target');
          var dropId = draggedPrbId;
          if (!dropId && ev.dataTransfer) {
            try { dropId = ev.dataTransfer.getData('text/plain') || ''; } catch (_e) {}
          }
          draggedPrbId = '';
          if (dropId) {
            applyProblemKanbanTransition(dropId, colEl.getAttribute('data-target-status'), colEl);
          }
        });
      });
    }

    async function refreshProblemsRegion(opts) {
      var seq = ++activePrbSeq;
      var region = container.querySelector('#prb-table-region');
      var curSearch = String(state.search || '');
      var searchChanged = curSearch !== lastPaintedPrbSearch;
      if (searchChanged) {
        if (curSearch.trim() && core && core.filterProblemsList && items.length > 0) {
          items = core.filterProblemsList(items, state);
          if (items.length > 0) {
            paintProblemsRegion(items, { keepPaintedSearch: true });
          }
        } else {
          items = [];
        }
      }
      if (region && (!(opts && opts.silentRefresh) || searchChanged) && items.length === 0) {
        region.innerHTML = '<div class="rg-skeleton-table"><div class="rg-skeleton-row"></div><div class="rg-skeleton-row"></div><div class="rg-skeleton-row"></div></div>';
      }
      var resp = await root.RGApi.callApi('getProblems', Object.assign({}, state, {
        page: state.page,
        pageSize: prbPageSize,
        forceRefresh: Boolean((opts && opts.forceRefresh) || searchChanged),
        silentRefresh: Boolean(opts && opts.silentRefresh),
        abortKey: 'prb:list'
      }));
      if (seq !== activePrbSeq || !container.isConnected) return;
      if (resp && resp.aborted) return;
      if (resp && resp.success && resp.data) {
        var nextTotal = Number(resp.data.total != null ? resp.data.total : (resp.data.items || []).length);
        paintProblemsRegion(resp.data.items || [], { total: nextTotal });
        if (!state.status && !state.priority && !state.employeeId && !state.search && nextTotal <= prbPageSize) {
          allProblemsForRate = resp.data.items || [];
          if (isRatesVisible) paintProblemRatesCard(allProblemsForRate);
        }
      } else if (!(opts && opts.silentRefresh)) {
        if (searchChanged || items.length === 0) {
          items = [];
          paintProblemsError((resp && resp.message) || 'تعذر تحميل المشكلات.');
        } else if (ctx && ctx.toast) {
          ctx.toast((resp && resp.message) || 'تعذر تحديث قائمة المشكلات.', true);
        }
      }
    }

    if (isRatesVisible) paintProblemRatesCard(allProblemsForRate);
    if (prbLoadError) {
      paintProblemsError(prbLoadError);
    } else {
      paintProblemsRegion(items, { total: totalItems });
    }

    container.querySelectorAll('[data-prb-view]').forEach(function (vBtn) {
      vBtn.addEventListener('click', function () {
        var nextMode = vBtn.getAttribute('data-prb-view') === 'kanban' ? 'kanban' : 'table';
        state.displayMode = nextMode;
        container.querySelectorAll('[data-prb-view]').forEach(function (b) {
          b.classList.toggle('active', b.getAttribute('data-prb-view') === nextMode);
        });
        if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
        paintProblemsRegion(items, { total: totalItems });
      });
    });

    var searchTimer = null;
    var prbSearchInput = document.getElementById('prb-search');
    if (prbSearchInput) {
      var triggerPrbSearch = function (immediate) {
        state.search = prbSearchInput.value;
        state.page = 1;
        if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
        clearTimeout(searchTimer);
        preFilterVisibleProblemsForSearch(state.search);
        if (immediate) {
          refreshProblemsRegion({ forceRefresh: true });
          return;
        }
        searchTimer = setTimeout(function () {
          refreshProblemsRegion({ forceRefresh: true });
        }, 200);
      };
      prbSearchInput.addEventListener('input', function () {
        triggerPrbSearch(false);
      });
      prbSearchInput.addEventListener('search', function () {
        triggerPrbSearch(true);
      });
      prbSearchInput.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          triggerPrbSearch(true);
        }
      });
    }

    ['prb-status', 'prb-prio', 'prb-emp'].forEach(function (id) {
      document.getElementById(id).addEventListener('change', function () {
        state.status = document.getElementById('prb-status').value;
        state.priority = document.getElementById('prb-prio').value;
        state.employeeId = document.getElementById('prb-emp').value;
        state.page = 1;
        if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
        refreshProblemsRegion();
      });
    });

    document.getElementById('prb-reset').addEventListener('click', function () {
      state.status = ''; state.priority = ''; state.employeeId = ''; state.search = ''; state.page = 1;
      document.getElementById('prb-search').value = '';
      document.getElementById('prb-status').value = '';
      document.getElementById('prb-prio').value = '';
      document.getElementById('prb-emp').value = '';
      if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
      refreshProblemsRegion();
    });

    function buildProblemsExportPayload() {
      var openCnt = items.filter(function (p) { return !isClosedStatus(p.status); }).length;
      var resolvedCnt = items.length - openCnt;
      var highCnt = items.filter(function (p) { return p.priority === 'مرتفع' || p.priority === 'مرتفعة' || p.priority === 'عاجلة'; }).length;
      var prbCols = [
        { key: 'problemNumber', label: isEn ? 'Ticket #' : 'رقم المشكلة', formatType: 'ltr', widthWeight: 0.9 },
        { key: 'reservationNumber', label: isEn ? 'Booking #' : 'رقم الحجز', formatType: 'ltr', widthWeight: 0.95 },
        { key: 'customerName', label: isEn ? 'Customer' : 'العميل', widthWeight: 1.2 },
        { key: 'priority', label: isEn ? 'Priority' : 'الأولوية', widthWeight: 0.7 },
        { key: 'status', label: isEn ? 'Status' : 'الحالة', widthWeight: 0.8 },
        { key: 'employeeName', label: isEn ? 'Assigned To' : 'المسؤول', widthWeight: 1.0 },
        { key: 'description', label: isEn ? 'Description & Notes' : 'وصف المشكلة والملاحظات', widthWeight: 2.0 },
        { key: 'createdAtText', label: isEn ? 'Created At' : 'تاريخ التسجيل', formatType: 'ltr', widthWeight: 1.0 }
      ];
      var prbRows = items.map(function (p) {
        return {
          problemNumber: p.problemNumber || p.id || '-',
          reservationNumber: p.reservationNumber || '-',
          customerName: p.customerName || '-',
          priority: p.priority || '-',
          status: p.status || '-',
          employeeName: p.employeeName || '-',
          description: p.description || '-',
          createdAtText: fmtDateTime(p.createdAt || p.updatedAt, ctx)
        };
      });
      var filterParts = [
        state.status ? ((isEn ? 'Status: ' : 'الحالة: ') + state.status) : '',
        state.priority ? ((isEn ? 'Priority: ' : 'الأولوية: ') + state.priority) : '',
        state.employeeId ? ((isEn ? 'Employee: ' : 'الموظف: ') + ((employees.find(function (e) { return e.id === state.employeeId; }) || {}).name || state.employeeId)) : '',
        state.search ? ((isEn ? 'Search: ' : 'البحث: ') + state.search) : ''
      ].filter(Boolean).join(' · ');
      return {
        openCnt: openCnt,
        resolvedCnt: resolvedCnt,
        highCnt: highCnt,
        prbCols: prbCols,
        prbRows: prbRows,
        filterParts: filterParts
      };
    }

    function triggerPrbPdf() {
      if (!root.RGReports || typeof root.RGReports.openPdfStudio !== 'function') {
        if (ctx && ctx.toast) ctx.toast(isEn ? 'PDF Studio is unavailable.' : 'وحدة تصدير PDF غير متاحة.', true);
        return;
      }
      var dataExp = buildProblemsExportPayload();
      var fullNotes = items.filter(function (p) { return Boolean(String(p.description || '').trim()); }).map(function (p) {
        return (p.problemNumber || '-') + ' [' + (p.reservationNumber || '-') + ' · ' + (p.priority || '-') + ']:\n' + String(p.description || '').trim();
      });
      root.RGReports.openPdfStudio({
        ctx: ctx,
        title: isEn ? 'Problems & Tickets Report' : 'تقرير المشكلات والتذاكر',
        filename: 'rental-gate-problems.pdf',
        scopeKey: 'problems',
        availableColumns: dataExp.prbCols,
        columns: dataExp.prbCols,
        rows: dataExp.prbRows,
        summaryItems: [
          { label: isEn ? 'Matching Problems' : 'إجمالي المشكلات', value: String(items.length) },
          { label: isEn ? 'Open / Active' : 'المشكلات المفتوحة', value: String(dataExp.openCnt) },
          { label: isEn ? 'Resolved / Closed' : 'المغلقة / تم الحل', value: String(dataExp.resolvedCnt) },
          { label: isEn ? 'High Priority' : 'أولوية مرتفعة', value: String(dataExp.highCnt) }
        ],
        extraSections: fullNotes.length ? [{
          title: isEn ? ('Full Problem Descriptions & Notes (' + fullNotes.length + ')') : ('تفاصيل وملاحظات المشكلات الكاملة (' + fullNotes.length + ')'),
          isNotes: true,
          lines: fullNotes
        }] : [],
        initialSettings: { orientation: 'landscape', paperSize: 'a4' }
      });
    }

    async function triggerPrbExcel() {
      if (!root.RGReports || typeof root.RGReports.exportExcelWorkbook !== 'function') {
        if (ctx && ctx.toast) ctx.toast(isEn ? 'Excel export module is unavailable.' : 'وحدة تصدير Excel غير متاحة.', true);
        return;
      }
      var dataExp = buildProblemsExportPayload();
      var repTitle = isEn ? 'Problems & Tickets Report' : 'تقرير المشكلات والتذاكر';
      var xlRes = await root.RGReports.exportExcelWorkbook([{
        name: isEn ? 'Problems' : 'سجل المشكلات',
        title: repTitle,
        filtersText: dataExp.filterParts,
        summaryItems: [
          { label: isEn ? 'Matching Problems' : 'إجمالي المشكلات', value: items.length },
          { label: isEn ? 'Open / Active' : 'المفتوحة', value: dataExp.openCnt },
          { label: isEn ? 'Resolved / Closed' : 'المغلقة / تم الحل', value: dataExp.resolvedCnt },
          { label: isEn ? 'High Priority' : 'أولوية مرتفعة', value: dataExp.highCnt }
        ],
        headers: dataExp.prbCols,
        rows: dataExp.prbRows
      }], 'rental-gate-problems.xlsx', {
        lang: ctx.lang,
        title: repTitle,
        filtersText: dataExp.filterParts
      });
      if (xlRes && xlRes.studioOpened) return;
      if (ctx && ctx.toast) ctx.toast(isEn ? 'Problems exported to Excel successfully.' : 'تم تصدير سجل المشكلات إلى Excel بنجاح.');
    }

    var prbExportWrap = document.getElementById('prb-export-wrap');
    if (prbExportWrap && root.RGExportMenu) {
      root.RGExportMenu.bind(prbExportWrap, {
        onPdf: triggerPrbPdf,
        onExcel: triggerPrbExcel,
        onError: function (err) {
          if (ctx && ctx.toast) ctx.toast((err && err.message) || 'تعذر تنفيذ التصدير.', true);
        }
      });
    }
    var prbPdfBtn = document.getElementById('prb-export-pdf');
    if (prbPdfBtn) {
      prbPdfBtn.addEventListener('click', triggerPrbPdf);
    }

    function schedulePrbRefreshWhenIdle(opts) {
      var activeEl = document.activeElement;
      if (activeEl && container.contains(activeEl) && /^(INPUT|TEXTAREA|SELECT)$/.test(activeEl.tagName)) {
        if (!container._rgPendingPrbDelta) {
          container._rgPendingPrbDelta = true;
          container.addEventListener('focusout', function onBlurPrbDelta() {
            setTimeout(function () {
              if (!container || !container.isConnected) return;
              var curAct = document.activeElement;
              if (curAct && container.contains(curAct) && /^(INPUT|TEXTAREA|SELECT)$/.test(curAct.tagName)) {
                container.addEventListener('focusout', onBlurPrbDelta, { once: true });
                return;
              }
              container._rgPendingPrbDelta = false;
              refreshProblemsRegion(opts || { silentRefresh: true, forceRefresh: true }).catch(function () {});
            }, 120);
          }, { once: true });
        }
        return Promise.resolve();
      }
      return refreshProblemsRegion(opts || { silentRefresh: true, forceRefresh: true });
    }

    container._rgRefreshDataOnly = function (refreshOpts) {
      var rOpts = refreshOpts || {};
      if (!rOpts.manual) {
        var activeEl = document.activeElement;
        if (activeEl && container.contains(activeEl) && /^(INPUT|TEXTAREA|SELECT)$/.test(activeEl.tagName)) {
          return schedulePrbRefreshWhenIdle({ silentRefresh: true, forceRefresh: true });
        }
      }
      if (rOpts.prefetchedData && Array.isArray(rOpts.prefetchedData.items) && !rOpts.forceRefresh) {
        var nextItems = (core && core.filterProblemsList)
          ? core.filterProblemsList(rOpts.prefetchedData.items, state)
          : rOpts.prefetchedData.items;
        paintProblemsRegion(nextItems);
        if (!state.status && !state.priority && !state.employeeId && !state.search) {
          allProblemsForRate = rOpts.prefetchedData.items || [];
          if (isRatesVisible) paintProblemRatesCard(allProblemsForRate);
        }
        return Promise.resolve();
      }
      return refreshProblemsRegion({
        silentRefresh: rOpts.silent !== false,
        forceRefresh: rOpts.forceRefresh !== false
      });
    };

    if (!container._rgPrbDeltaBound) {
      container._rgPrbDeltaBound = true;
      var onPrbDelta = function (ev) {
        if (!container || !container.isConnected) {
          document.removeEventListener('rg:deltasync', onPrbDelta);
          return;
        }
        var d = (ev && ev.detail) || {};
        var changedProblems = Array.isArray(d.changedProblems) ? d.changedProblems : [];
        var deletedPrbIds = Array.isArray(d.deletedProblemIds) ? d.deletedProblemIds : [];
        var deletedResIds = Array.isArray(d.deletedReservationIds) ? d.deletedReservationIds : [];
        var relevant = Boolean(
          changedProblems.length > 0 ||
          deletedPrbIds.length > 0 ||
          (Array.isArray(d.changedReservations) && d.changedReservations.length > 0) ||
          deletedResIds.length > 0 ||
          (Array.isArray(d.changedEmployees) && d.changedEmployees.length > 0) ||
          (Array.isArray(d.deletedEmployeeIds) && d.deletedEmployeeIds.length > 0) ||
          Boolean(d.deletedAllReservationsBefore) ||
          Boolean(d.changedSettings)
        );
        if (!relevant) return;
        if ((changedProblems.length > 0 || deletedPrbIds.length > 0) && core && core.reapplyProblemDeltaToFilteredList) {
          if (deletedPrbIds.length > 0) {
            var delPrbSet = {};
            deletedPrbIds.forEach(function (did) { if (did) delPrbSet[String(did)] = true; });
            allProblemsForRate = allProblemsForRate.filter(function (x) { return x && !delPrbSet[String(x.id)]; });
          }
          if (changedProblems.length > 0 && core.mergeDeltaRecords) {
            allProblemsForRate = core.mergeDeltaRecords(allProblemsForRate, changedProblems, 'id');
          }
          items = core.reapplyProblemDeltaToFilteredList(items, changedProblems, deletedResIds, state, deletedPrbIds);
          if (isRatesVisible) paintProblemRatesCard(allProblemsForRate);
          paintProblemsRegion(items);
        } else if (changedProblems.length > 0 || deletedPrbIds.length > 0) {
          deletedPrbIds.forEach(function (did) { filterAndRemoveLocalProblem(did); });
          changedProblems.forEach(function (cp) { filterAndApplyLocalProblem(cp); });
        }
        schedulePrbRefreshWhenIdle({ silentRefresh: true, forceRefresh: true }).catch(function () {});
      };
      document.addEventListener('rg:deltasync', onPrbDelta);
    }
  }

  function openProblemUpdateModal(problem, employees, ctx, onSaved, onCancel) {
    var user = root.RGAuth.getUser();
    var canEditTicket = Boolean(user && root.RGCrmCore.canUserPerform(user, 'edit_ticket_details'));
    var canCloseTicketModalBtn = !root.RGCrmCore || !root.RGCrmCore.canUserUseActionButton || root.RGCrmCore.canUserUseActionButton(user, 'act_close_delete_ticket');
    var modalRoot = document.getElementById('modal-root');
    var empList = Array.isArray(employees) && employees.length ? employees.slice() : [];
    if (!empList.length && root.RGApp && root.RGApp.getEmployeesState) {
      var empSt = root.RGApp.getEmployeesState();
      if (empSt && Array.isArray(empSt.items) && empSt.items.length) empList = empSt.items.slice();
    }
    if (!empList.length && root.RGApi && root.RGApi.getCachedData) {
      var empCached = root.RGApi.getCachedData('getEmployees', {}, true);
      if (empCached && Array.isArray(empCached.items) && empCached.items.length) empList = empCached.items.slice();
    }
    var isAlreadyClosed = isClosedStatus(problem.status);

    modalRoot.innerHTML =
      '<div class="modal-backdrop" id="prb-upd-backdrop" role="dialog" aria-modal="true" aria-labelledby="prb-upd-title">' +
        '<form class="modal-panel" id="prb-upd-form">' +
          '<div class="modal-header">' +
            '<div><h3 class="modal-title mono" id="prb-upd-title">' + esc(problem.problemNumber) + ' — حجز ' + esc(problem.reservationNumber) + '</h3>' +
            '<div class="meta-inline"><button type="button" class="rg-customer-link" data-cust-id="' + esc(problem.customerId || '') + '" data-res-id="' + esc(problem.reservationId || '') + '">' + esc(problem.customerName || '-') + '</button><span>·</span><span>أنشئت بواسطة: ' + esc(problem.createdByName || '-') + '</span><span>·</span>' + statusBadge(problem.status) + ' ' + prioBadge(problem.priority) + '</div></div>' +
            '<button type="button" class="btn btn-sm" id="prb-upd-close">إغلاق النافذة</button>' +
          '</div>' +
          (canEditTicket
            ? '<div class="form-grid-2">' +
                '<div class="form-group"><label class="form-label" for="pu-customer">اسم العميل في التذكرة</label><input class="input" id="pu-customer" value="' + esc(problem.customerName) + '" required></div>' +
                '<div class="form-group"><label class="form-label" for="pu-status">الحالة</label><select class="select" id="pu-status">' +
                  root.RGCrmCore.PROBLEM_STATUSES.map(function (s) {
                    return '<option value="' + esc(s) + '"' + (problem.status === s ? ' selected' : '') + '>' + esc(s) + '</option>';
                  }).join('') +
                '</select></div>' +
              '</div>' +
              '<div class="form-group"><label class="form-label" for="pu-desc">بيانات ووصف التذكرة</label><textarea class="textarea" id="pu-desc" required>' + esc(problem.description) + '</textarea></div>' +
              '<div class="form-group"><label class="form-label" for="pu-prio">الأولوية</label><select class="select" id="pu-prio">' +
                root.RGCrmCore.PROBLEM_PRIORITIES.map(function (p) {
                  return '<option value="' + esc(p) + '"' + (problem.priority === p ? ' selected' : '') + '>' + esc(p) + '</option>';
                }).join('') +
              '</select></div>'
            : '<p style="margin:0;padding:12px;background:var(--bg-surface-subtle);border:1px solid var(--border-hairline);border-radius:var(--radius-sm);">' + fmtMention(problem.description, empList) + '</p>' +
              '<div class="form-grid-2">' +
                '<div class="form-group"><label class="form-label" for="pu-status">الحالة</label><select class="select" id="pu-status">' +
                  root.RGCrmCore.PROBLEM_STATUSES.map(function (s) {
                    return '<option value="' + esc(s) + '"' + (problem.status === s ? ' selected' : '') + '>' + esc(s) + '</option>';
                  }).join('') +
                '</select></div>' +
                '<div class="form-group"><label class="form-label" for="pu-prio">الأولوية</label><select class="select" id="pu-prio">' +
                  root.RGCrmCore.PROBLEM_PRIORITIES.map(function (p) {
                    return '<option value="' + esc(p) + '"' + (problem.priority === p ? ' selected' : '') + '>' + esc(p) + '</option>';
                  }).join('') +
                '</select></div>' +
              '</div>') +
          (empList.length ? (
            '<div class="form-group"><span class="form-label">الموظفون المشاركون في المعالجة</span><div class="checkbox-grid">' +
              empList.filter(function (e) { return e.status === 'active'; }).map(function (emp) {
                var chk = (problem.assignedEmployeeIds || []).indexOf(emp.id) !== -1 ? 'checked' : '';
                return '<label class="checkbox-item"><input type="checkbox" class="pu-emp-chk" value="' + esc(emp.id) + '" ' + chk + '> ' + esc(emp.name) + '</label>';
              }).join('') +
            '</div></div>'
          ) : '') +
          '<div class="form-group"><label class="form-label" for="pu-note">ملاحظة التحديث (اختيارية)</label>' +
            '<textarea class="textarea" id="pu-note" placeholder="سجّل تفاصيل الإجراء المتخذ (اختياري)..."></textarea></div>' +
          '<div><h4 style="margin:0 0 8px;font-size:13.5px;">سجل التعديلات (ProblemUpdates)</h4>' +
            '<div class="timeline-list">' +
              ((problem.updates || []).map(function (u) {
                return '<div class="timeline-item">' +
                  '<div style="display:flex;justify-content:space-between;gap:8px;"><strong>' + esc(u.employeeName) + '</strong><span class="mono" dir="ltr" style="font-size:11.5px;color:var(--text-muted);">' + esc(fmtDateTime(u.createdAt, ctx)) + '</span></div>' +
                  '<div style="font-size:12.5px;">الحالة: ' + esc(u.previousStatus || '-') + ' ← <strong>' + esc(u.newStatus) + '</strong> | الأولوية: ' + esc(u.previousPriority || '-') + ' ← <strong>' + esc(u.newPriority) + '</strong></div>' +
                  '<div>' + fmtMention(u.note, empList) + '</div>' +
                '</div>';
              }).join('') || '<div class="empty-state" style="padding:12px;">لا توجد تحديثات إضافية.</div>') +
            '</div>' +
          '</div>' +
          '<div id="prb-customer-notes-host"></div>' +
          '<div class="modal-footer" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">' +
            '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
              ((!isAlreadyClosed && canCloseTicketModalBtn) ? '<button type="button" class="btn btn-danger" id="prb-close-ticket-btn">إغلاق المشكلة</button>' : '') +
              (canCloseTicketModalBtn ? '<button type="button" class="btn btn-danger" id="prb-delete-ticket-btn" data-confirm="0">حذف المشكلة</button>' : '') +
              '<button type="button" class="btn" id="prb-open-res-btn">فتح الحجز المرتبط</button>' +
            '</div>' +
            '<button type="submit" class="btn btn-primary" id="prb-save-ticket-btn">' + (canEditTicket ? 'حفظ التذكرة والتحديث' : 'حفظ التحديث') + '</button>' +
          '</div>' +
        '</form>' +
      '</div>';

    if (root.RGCrmMentions && root.RGCrmMentions.attach) {
      var getPool = function () { return empList; };
      if (canEditTicket) root.RGCrmMentions.attach(document.getElementById('pu-desc'), getPool);
      root.RGCrmMentions.attach(document.getElementById('pu-note'), getPool);
    }

    var prbNotesHost = document.getElementById('prb-customer-notes-host');
    if (prbNotesHost && root.RGCustomers && typeof root.RGCustomers.mountCustomerNotesPanel === 'function') {
      root.RGCustomers.mountCustomerNotesPanel(prbNotesHost, {
        sourceSection: 'problems',
        problemId: problem.id,
        problemNumber: problem.problemNumber,
        reservationId: problem.reservationId || '',
        reservationNumber: problem.reservationNumber || '',
        customerId: problem.customerId || '',
        employees: empList,
        initialNotes: Array.isArray(problem.customerNotes) ? problem.customerNotes : null,
        noteStatuses: problem.noteStatuses,
        notesConfig: problem.notesConfig,
        ctx: ctx,
        onChanged: function () { if (onSaved) onSaved(null); }
      });
    }
    if (root.RGCrmDropdowns && typeof root.RGCrmDropdowns.enhanceAll === 'function') {
      root.RGCrmDropdowns.enhanceAll(modalRoot);
    }

    var handledSubmit = false;

    function snapshotPrbForm() {
      var stEl = document.getElementById('pu-status');
      var prEl = document.getElementById('pu-prio');
      var custEl = document.getElementById('pu-customer');
      var descEl = document.getElementById('pu-desc');
      var emps = Array.from(modalRoot.querySelectorAll('.pu-emp-chk:checked')).map(function (c) { return c.value; }).sort();
      return JSON.stringify({
        status: stEl ? stEl.value : '',
        priority: prEl ? prEl.value : '',
        customer: custEl ? String(custEl.value || '').trim() : '',
        description: descEl ? String(descEl.value || '').trim() : '',
        emps: emps
      });
    }
    var initialPrbSnapshot = snapshotPrbForm();

    function closeModalNow() {
      if (root.RGApp && typeof root.RGApp.clearUnsavedGuard === 'function') {
        root.RGApp.clearUnsavedGuard();
      } else if (root.RGApp && typeof root.RGApp.setUnsavedGuard === 'function') {
        root.RGApp.setUnsavedGuard(null);
      }
      modalRoot.innerHTML = '';
    }

    function requestPrbClose() {
      var proceed = function () {
        if (onCancel) {
          closeModalNow();
          onCancel();
        } else {
          closeModalNow();
        }
      };
      if (root.RGApp && typeof root.RGApp.requestCloseWithGuard === 'function') {
        root.RGApp.requestCloseWithGuard(proceed);
      } else {
        proceed();
      }
    }

    document.getElementById('prb-upd-close').addEventListener('click', requestPrbClose);

    var openResBtn = document.getElementById('prb-open-res-btn');
    if (openResBtn && problem.reservationId && root.RGReservations && root.RGReservations.openReservationDrawer) {
      openResBtn.addEventListener('click', function () {
        var proceedRes = function () {
          closeModalNow();
          root.RGReservations.openReservationDrawer(problem.reservationId, ctx, empList, onSaved);
        };
        if (root.RGApp && typeof root.RGApp.requestCloseWithGuard === 'function') {
          root.RGApp.requestCloseWithGuard(proceedRes);
        } else {
          proceedRes();
        }
      });
    }

    function submitProblemUpdate(forceCloseStatus, triggerBtn) {
      if (handledSubmit) return false;

      var selectedEmpIds = empList.length
        ? Array.from(modalRoot.querySelectorAll('.pu-emp-chk:checked')).map(function (c) { return c.value; })
        : (Array.isArray(problem.assignedEmployeeIds) ? problem.assignedEmployeeIds.slice() : []);

      var nextStatus = forceCloseStatus || document.getElementById('pu-status').value;
      var nextPrio = document.getElementById('pu-prio').value;
      var rawNote = String(document.getElementById('pu-note').value || '').trim();
      var noteVal = rawNote || (nextStatus === 'مغلقة' ? 'تم إغلاق المشكلة' : '');

      var payload = {
        problemId: problem.id,
        expectedUpdatedAt: problem.updatedAt || '',
        baseSnapshot: {
          status: problem.status || '',
          priority: problem.priority || '',
          description: problem.description || '',
          customerName: problem.customerName || '',
          assignedEmployeeIds: Array.isArray(problem.assignedEmployeeIds) ? problem.assignedEmployeeIds.slice() : []
        },
        status: nextStatus,
        priority: nextPrio,
        assignedEmployeeIds: selectedEmpIds,
        note: noteVal
      };
      if (canEditTicket) {
        payload.customerName = document.getElementById('pu-customer').value;
        payload.description = document.getElementById('pu-desc').value;
      }

      runWithLock(triggerBtn, 'updateProblem:' + problem.id, function () {
        handledSubmit = true;
        // Close immediately after save/close action
        closeModalNow();

        if (root.RGApi.applyOptimisticMutation) {
          root.RGApi.applyOptimisticMutation('updateProblem', payload, user);
        }
        var optUpdated = root.RGCrmCore && root.RGCrmCore.applyOptimisticProblemPatch
          ? root.RGCrmCore.applyOptimisticProblemPatch(problem, payload, user, empList)
          : Object.assign({}, problem, payload);
        if (optUpdated && optUpdated.baseSnapshot) delete optUpdated.baseSnapshot;

        if (onSaved) onSaved(optUpdated);
        if (ctx && ctx.toast) {
          ctx.toast(nextStatus === 'مغلقة' ? 'تم إغلاق المشكلة بنجاح.' : 'تم تحديث التذكرة وتسجيل التعديل بنجاح.');
        }

        return syncProblemUpdateInBackground(payload, ctx, function () {
          if (onSaved) onSaved(null);
        }, function (srvPrb) {
          if (onSaved) onSaved(srvPrb);
        });
      }, { spamAction: 'updateProblem', spamSig: problem.id + ':' + nextStatus + ':' + nextPrio + ':' + noteVal });
      return true;
    }

    if (root.RGApp && typeof root.RGApp.setUnsavedGuard === 'function') {
      root.RGApp.setUnsavedGuard({
        label: 'تحديث المشكلة ' + (problem.problemNumber || ''),
        isDirty: function () {
          if (handledSubmit) return false;
          var formEl = document.getElementById('prb-upd-form');
          if (!formEl) return false;
          var noteEl = document.getElementById('pu-note');
          if (noteEl && String(noteEl.value || '').trim().length > 0) return true;
          return snapshotPrbForm() !== initialPrbSnapshot;
        },
        onSave: function () {
          return submitProblemUpdate('', document.getElementById('prb-save-ticket-btn'));
        },
        onDiscard: function () {
          if (onCancel) {
            closeModalNow();
            onCancel();
          } else {
            closeModalNow();
          }
        }
      });
    }

    var closeTicketBtn = document.getElementById('prb-close-ticket-btn');
    if (closeTicketBtn) {
      closeTicketBtn.addEventListener('click', function () {
        submitProblemUpdate('مغلقة', closeTicketBtn);
      });
    }

    var deleteTicketBtn = document.getElementById('prb-delete-ticket-btn');
    if (deleteTicketBtn) {
      deleteTicketBtn.addEventListener('click', function () {
        if (handledSubmit) return;
        if (deleteTicketBtn.getAttribute('data-confirm') !== '1') {
          deleteTicketBtn.setAttribute('data-confirm', '1');
          deleteTicketBtn.textContent = 'تأكيد حذف المشكلة؟';
          setTimeout(function () {
            if (document.body.contains(deleteTicketBtn)) {
              deleteTicketBtn.setAttribute('data-confirm', '0');
              deleteTicketBtn.textContent = 'حذف المشكلة';
            }
          }, 4000);
          return;
        }
        var delPayload = {
          problemId: problem.id,
          expectedUpdatedAt: problem.updatedAt || '',
          reservationId: problem.reservationId || ''
        };
        runWithLock(deleteTicketBtn, 'deleteProblem:' + problem.id, function () {
          handledSubmit = true;
          closeModalNow();
          if (root.RGApi.applyOptimisticMutation) {
            root.RGApi.applyOptimisticMutation('deleteProblem', delPayload, user);
          }
          if (onSaved) onSaved({ _deletedProblemId: problem.id });
          if (ctx && ctx.toast) {
            ctx.toast('تم حذف المشكلة ' + (problem.problemNumber || '') + ' بنجاح.');
          }
          return syncProblemDeleteInBackground(delPayload, ctx, function () {
            if (onSaved) onSaved(null);
          });
        }, { spamAction: 'deleteProblem', spamSig: 'deleteProblem:' + problem.id });
      });
    }

    document.getElementById('prb-upd-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      submitProblemUpdate('', document.getElementById('prb-save-ticket-btn'));
    });
  }

  async function openProblemById(problemId, ctx, onSaved) {
    var targetId = String(problemId || '').trim();
    if (!targetId) return;

    var cachedEmp = root.RGApi.getCachedData ? root.RGApi.getCachedData('getEmployees', {}, true) : null;
    var cachedPrb = root.RGApi.findCachedProblem ? root.RGApi.findCachedProblem(targetId) : null;

    if (cachedPrb) {
      var cachedEmployees = (cachedEmp && Array.isArray(cachedEmp.items)) ? cachedEmp.items : [];
      openProblemUpdateModal(cachedPrb, cachedEmployees, ctx, onSaved);
      if (!cachedEmployees.length) {
        root.RGApi.callApi('getEmployees', {}).catch(function () {});
      }
      return;
    }

    var modalRoot = document.getElementById('modal-root');
    if (modalRoot) {
      modalRoot.innerHTML =
        '<div class="modal-backdrop" role="dialog" aria-modal="true">' +
          '<div class="modal-panel" style="max-width:420px;text-align:center;padding:28px;">' +
            '<div style="font-weight:700;margin-bottom:8px;">جاري فتح تفاصيل المشكلة...</div>' +
            '<div style="font-size:12.5px;color:var(--text-muted);margin-bottom:14px;">يتم جلب بيانات التذكرة من الخادم</div>' +
            '<button type="button" class="btn btn-sm" id="prb-loading-cancel">إلغاء</button>' +
          '</div>' +
        '</div>';
      var cancelBtn = document.getElementById('prb-loading-cancel');
      if (cancelBtn) cancelBtn.addEventListener('click', function () { modalRoot.innerHTML = ''; });
    }

    var [detailRes, empRes] = await Promise.all([
      root.RGApi.callApi('getProblemDetails', { problemId: targetId }),
      cachedEmp ? Promise.resolve({ success: true, data: cachedEmp }) : root.RGApi.callApi('getEmployees', {})
    ]);

    var employees = (empRes && empRes.success && empRes.data && empRes.data.items) || [];
    var foundProblem = (detailRes && detailRes.success && detailRes.data && detailRes.data.problem) || null;

    if (!foundProblem) {
      var listRes = await root.RGApi.callApi('getProblems', {});
      if (listRes && listRes.success && listRes.data && Array.isArray(listRes.data.items)) {
        foundProblem = listRes.data.items.find(function (p) { return p.id === targetId || p.problemNumber === targetId; }) || null;
      }
    }

    if (!foundProblem) {
      if (modalRoot) modalRoot.innerHTML = '';
      if (ctx && ctx.toast) ctx.toast('تعذر العثور على تفاصيل المشكلة المطلوبة.', true);
      return;
    }

    openProblemUpdateModal(foundProblem, employees, ctx, onSaved);
  }

  root.RGProblems = {
    render: render,
    openProblemUpdateModal: openProblemUpdateModal,
    openProblemById: openProblemById
  };
})(window);
