/**
 * RENTAL GATE CRM — End-of-Shift Handover Summary & PDF Generator
 * Aggregates Closed Contracts, Pending/Follow-up Bookings, Open Problems,
 * and 24-Hour Expiring Contracts with integrated Smart PDF Compression & Preview.
 */
(function (root) {
  'use strict';

  var ROOT_ID = 'rg-handover-root';
  var activeInstance = null;

  function esc(val) {
    return String(val === null || val === undefined ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function ensureRoot() {
    var el = document.getElementById(ROOT_ID);
    if (!el) {
      el = document.createElement('div');
      el.id = ROOT_ID;
      document.body.appendChild(el);
    }
    return el;
  }

  function statusTagClass(status) {
    var s = String(status || '');
    if (['تم الاستلام', 'تم الإرجاع', 'منتهي', 'مكتمل', 'تم التسليم', 'تم التمديد', 'مغلق', 'مغلقة', 'تم الحل'].indexOf(s) !== -1) {
      return 'status-success';
    }
    if (['تم الإلغاء', 'ملغي', 'مرتفع', 'جديدة'].indexOf(s) !== -1) {
      return 'status-danger';
    }
    if (['قيد الانتظار', 'معلق', 'بانتظار الدفع', 'بانتظار الشركة', 'قيد المعالجة', 'متوسط'].indexOf(s) !== -1) {
      return 'status-warning';
    }
    return 'status-info';
  }

  function priorityTagClass(prio) {
    if (prio === 'مرتفع') return 'status-danger';
    if (prio === 'متوسط') return 'status-warning';
    return 'status-neutral';
  }

  function activeTimeFormat() {
    return (root.RGApp && typeof root.RGApp.getTimeFormat === 'function') ? root.RGApp.getTimeFormat() : '24h';
  }

  function formatTimestamp(iso, lang) {
    if (!iso) return '-';
    if (root.RGApp && typeof root.RGApp.formatDateTime === 'function') {
      return root.RGApp.formatDateTime(iso, lang) || '-';
    }
    if (root.RGCrmCore && root.RGCrmCore.formatDateTimePreference) {
      return root.RGCrmCore.formatDateTimePreference(iso, activeTimeFormat(), lang || 'ar') || '-';
    }
    if (root.RGCrmCore && root.RGCrmCore.formatDisplayDateTime) {
      return root.RGCrmCore.formatDisplayDateTime(iso) || '-';
    }
    return String(iso).replace('T', ' ').substring(0, 16);
  }

  function formatTimeOnly(val, lang) {
    if (!val) return '';
    if (root.RGApp && typeof root.RGApp.formatTime === 'function') {
      return root.RGApp.formatTime(val, lang);
    }
    if (root.RGCrmCore && root.RGCrmCore.formatTimePreference) {
      return root.RGCrmCore.formatTimePreference(val, activeTimeFormat(), lang || 'ar');
    }
    return String(val);
  }

  function activeTimezoneMode() {
    return (root.RGApp && typeof root.RGApp.getTimezoneMode === 'function') ? root.RGApp.getTimezoneMode() : 'both';
  }

  function renderBookingTimezoneHtml(dateStr, timeStr, lang, options) {
    var opts = (options && typeof options === 'object') ? options : {};
    var core = root.RGCrmCore;
    if (core && typeof core.buildBookingTimezoneDisplay === 'function') {
      var info = core.buildBookingTimezoneDisplay(dateStr, timeStr, {
        lang: lang === 'en' ? 'en' : 'ar',
        timeFormat: activeTimeFormat(),
        timezoneMode: activeTimezoneMode(),
        compact: Boolean(opts.compact),
        timeOnly: Boolean(opts.timeOnly)
      });
      if (!info.hasTime) {
        if (opts.timeOnly) return '';
        return info.saDate ? '<span class="mono tabular-nums" dir="ltr">' + esc(info.saDate) + '</span>' : '-';
      }
      return '<span class="rg-tz-stack' + (opts.compact ? ' is-compact' : '') + '">' +
        info.entries.map(function (entry) {
          return '<span class="rg-tz-line is-' + esc(entry.zone) + '">' +
            '<span class="rg-tz-val mono tabular-nums" dir="ltr">' + esc(entry.valueText) + '</span>' +
            '<span class="rg-tz-tag">' + esc(entry.label) + '</span>' +
          '</span>';
        }).join('') +
      '</span>';
    }
    var dTxt = dateStr ? formatDateOnly(dateStr) : '';
    var tTxt = timeStr ? formatTimeOnly(timeStr, lang) : '';
    if (opts.timeOnly) return tTxt ? '<span class="mono tabular-nums" dir="ltr">' + esc(tTxt) + '</span>' : '';
    return '<span class="mono tabular-nums" dir="ltr">' + esc([dTxt, tTxt].filter(Boolean).join(' · ') || '-') + '</span>';
  }

  function formatDateOnly(val) {
    if (!val) return '-';
    if (root.RGCrmCore && root.RGCrmCore.formatDisplayDate) {
      return root.RGCrmCore.formatDisplayDate(val) || '-';
    }
    return String(val).substring(0, 10);
  }

  function closeModal(force) {
    var performClose = function () {
      if (root.RGApp && typeof root.RGApp.clearUnsavedGuard === 'function') {
        root.RGApp.clearUnsavedGuard();
      } else if (root.RGApp && typeof root.RGApp.setUnsavedGuard === 'function') {
        root.RGApp.setUnsavedGuard(null);
      }
      var el = document.getElementById(ROOT_ID);
      if (el) el.innerHTML = '';
      if (activeInstance && activeInstance.restoreFocusEl && activeInstance.restoreFocusEl.isConnected) {
        try { activeInstance.restoreFocusEl.focus({ preventScroll: true }); } catch (_e) {}
      }
      activeInstance = null;
    };
    if (!force && activeInstance && root.RGApp && typeof root.RGApp.requestCloseWithGuard === 'function') {
      root.RGApp.requestCloseWithGuard(performClose);
      return;
    }
    performClose();
  }

  async function openHandoverModal(ctx, initialOpts) {
    var appCtx = ctx || (root.RGApp && root.RGApp.buildCtx ? root.RGApp.buildCtx() : { lang: 'ar', toast: function () {} });
    var isEn = (appCtx.lang || document.documentElement.getAttribute('lang')) === 'en';
    var opts = initialOpts || {};
    var core = root.RGCrmCore;
    var user = (root.RGAuth && root.RGAuth.getUser) ? root.RGAuth.getUser() : null;

    var savedHo = (core && core.normalizeHandoverSettings)
      ? core.normalizeHandoverSettings(
          (appCtx.getHandoverSettings && appCtx.getHandoverSettings()) ||
          (root.RGApp && root.RGApp.getHandoverSettings && root.RGApp.getHandoverSettings())
        )
      : {
          defaultPreset: '8h',
          defaultTimeFrom: '',
          defaultTimeTo: '',
          includeTodayMovements: true,
          includePending: true,
          includeClosed: true,
          includeOpenProblems: true,
          includeExpiring24h: true,
          autoIncludeNotes: true
        };

    var HANDOVER_PDF_VIS_STORAGE_KEY = 'rg_crm_handover_pdf_vis_v1';

    function loadSavedPdfVisibility() {
      var stored = null;
      try {
        var raw = localStorage.getItem(HANDOVER_PDF_VIS_STORAGE_KEY);
        if (raw) stored = JSON.parse(raw);
      } catch (_e) {}
      if (core && core.normalizeHandoverPdfVisibility) {
        return core.normalizeHandoverPdfVisibility(stored, savedHo);
      }
      return Object.assign({
        includeSummaryKpis: true,
        includeCustomerPhone: true,
        colCategory: true,
        colReservationNumber: true,
        colCustomerName: true,
        colCarName: true,
        colStatus: true,
        colPriority: true,
        colLastUpdate: true
      }, savedHo, stored || {});
    }

    function persistPdfVisibility(vis) {
      try {
        localStorage.setItem(HANDOVER_PDF_VIS_STORAGE_KEY, JSON.stringify(vis));
      } catch (_e) {}
    }

    var isDevTools = Boolean(user && user.role === 'developer' && core && core.canUserPerform && core.canUserPerform(user, 'manage_developer_tools'));
    var rootEl = ensureRoot();
    var state = {
      preset: opts.preset || savedHo.defaultPreset || '8h',
      dateFrom: opts.dateFrom || '',
      dateTo: opts.dateTo || '',
      timeFrom: opts.timeFrom !== undefined ? opts.timeFrom : (savedHo.defaultTimeFrom || ''),
      timeTo: opts.timeTo !== undefined ? opts.timeTo : (savedHo.defaultTimeTo || ''),
      handoverSettings: savedHo,
      pdfVisibility: loadSavedPdfVisibility(),
      staffName: (user && user.name) || (isEn ? 'Shift Supervisor' : 'مشرف الوردية'),
      initialStaffName: (user && user.name) || (isEn ? 'Shift Supervisor' : 'مشرف الوردية'),
      notes: '',
      activeTab: opts.activeTab || 'today',
      loading: true,
      dataset: {
        reservations: [],
        problems: [],
        followUps: [],
        employees: []
      },
      baselineStats: null,
      diagnosticsFilter: 'all',
      diagnosticsSearch: '',
      diagnosticsReport: null,
      summary: null,
      pdfCtrl: null,
      pdfSettings: (root.RGPdfControls && root.RGPdfControls.createDefaultState)
        ? root.RGPdfControls.createDefaultState({ paperSize: 'a4', orientation: 'landscape', targetPages: 2 }, 'handover')
        : { targetPages: 2, preset: 'balanced', optimizeFileSize: true, quality: 'balanced', paperSize: 'a4', orientation: 'landscape' },
      restoreFocusEl: document.activeElement
    };
    if (state.activeTab === 'diagnostics' && !isDevTools) state.activeTab = 'today';
    activeInstance = state;

    if (root.RGApp && typeof root.RGApp.setUnsavedGuard === 'function') {
      root.RGApp.setUnsavedGuard({
        label: isEn ? 'Shift Handover Summary' : 'ملخص تسليم الوردية',
        isDirty: function () {
          if (activeInstance !== state) return false;
          if (String(state.notes || '').trim().length > 0) return true;
          if (String(state.staffName || '').trim() !== String(state.initialStaffName || '').trim()) return true;
          return false;
        },
        onSave: null,
        onDiscard: function () {
          closeModal(true);
        }
      });
    }

    var presets = (core && core.SHIFT_HANDOVER_PRESETS) || [
      { key: '8h', labelAr: 'آخر 8 ساعات', labelEn: 'Last 8 Hours' },
      { key: '12h', labelAr: 'آخر 12 ساعة', labelEn: 'Last 12 Hours' },
      { key: 'today', labelAr: 'وردية اليوم', labelEn: "Today's Shift" },
      { key: 'yesterday', labelAr: 'وردية الأمس', labelEn: "Yesterday's Shift" },
      { key: 'custom', labelAr: 'نطاق مخصص', labelEn: 'Custom Range' }
    ];

    function recomputeSummary() {
      if (core && core.computeShiftHandoverSummary) {
        state.summary = core.computeShiftHandoverSummary({
          reservations: state.dataset.reservations,
          problems: state.dataset.problems,
          followUps: state.dataset.followUps,
          preset: state.preset,
          dateFrom: state.dateFrom,
          dateTo: state.dateTo,
          timeFrom: state.timeFrom,
          timeTo: state.timeTo,
          handoverSettings: state.handoverSettings,
          staffName: state.staffName,
          notes: state.notes
        });
      } else {
        state.summary = {
          shiftWindow: { labelAr: 'آخر 8 ساعات', labelEn: 'Last 8 Hours' },
          handoverSettings: state.handoverSettings,
          closedReservations: [],
          pendingReservations: [],
          openProblems: [],
          expiring24h: [],
          todayMovements: [],
          shiftFollowUps: [],
          counts: {
            closedCount: 0,
            pendingCount: 0,
            openProblemsCount: 0,
            highPriorityProblemsCount: 0,
            expiring24hCount: 0,
            followUpsCount: 0,
            todayMovementsCount: 0
          }
        };
      }
      if (isDevTools && core && typeof core.diagnoseShiftHandoverExclusions === 'function') {
        state.diagnosticsReport = core.diagnoseShiftHandoverExclusions({
          reservations: state.dataset.reservations,
          followUps: state.dataset.followUps,
          employees: state.dataset.employees || [],
          shiftWindow: state.summary ? state.summary.shiftWindow : null,
          preset: state.preset,
          dateFrom: state.dateFrom,
          dateTo: state.dateTo,
          timeFrom: state.timeFrom,
          timeTo: state.timeTo,
          handoverSettings: state.handoverSettings,
          baselineStats: state.baselineStats
        });
      } else {
        state.diagnosticsReport = null;
      }
      if (state.pdfCtrl) {
        state.pdfCtrl.setContentStats(getContentStatsForSummary(state.summary));
      }
    }

    function getContentStatsForSummary(summary) {
      var s = summary || state.summary || {};
      var c = s.counts || {};
      var vis = state.pdfVisibility || {};
      var showTable = Boolean(vis.includePending || vis.includeClosed);
      var colKeys = ['colCategory', 'colReservationNumber', 'colCustomerName', 'colCarName', 'colStatus', 'colPriority', 'colLastUpdate'];
      var visibleColsCount = showTable ? colKeys.filter(function (k) { return vis[k] !== false; }).length : 0;
      var rowsCount = (visibleColsCount > 0)
        ? ((vis.includePending ? (c.pendingCount || 0) : 0) + (vis.includeClosed ? (c.closedCount || 0) : 0))
        : 0;
      var todayMvs = Array.isArray(s.todayMovements) ? s.todayMovements : [];
      var todayLen = vis.includeTodayMovements ? todayMvs.length : 0;
      var splitToday = Boolean(vis.includeTodayMovements && vis.splitPickupsAndReturns && todayLen > 0);
      var prbLen = vis.includeOpenProblems ? ((s.openProblems && s.openProblems.length) || 0) : 0;
      var expLen = vis.includeExpiring24h ? ((s.expiring24h && s.expiring24h.length) || 0) : 0;
      var extraCount = (todayLen && !splitToday ? 1 : 0) + (prbLen ? 1 : 0) + (expLen ? 1 : 0);
      var extraLines = (splitToday ? 0 : todayLen) + prbLen + expLen;
      var splitRowsCount = splitToday ? todayLen : 0;
      var splitColsCount = splitToday ? 6 : 0;
      return {
        rowCount: rowsCount + splitRowsCount,
        columnCount: Math.max(visibleColsCount, splitColsCount),
        kpiCount: vis.includeSummaryKpis ? 7 : 0,
        wideSummaryCount: (vis.autoIncludeNotes && state.notes && state.notes.trim().length > 26) ? 1 : 0,
        extraSectionsCount: extraCount + (splitToday ? 2 : 0),
        extraLinesCount: extraLines,
        chartCount: 0
      };
    }

    var PDF_SECTION_TOGGLES = [
      { key: 'includeSummaryKpis', ar: 'بطاقة الملخص والأرقام', en: 'Summary KPIs' },
      { key: 'includeTodayMovements', ar: 'التسليم والاستلام اليوم', en: "Today's Movements" },
      { key: 'splitPickupsAndReturns', ar: 'تقسيم الاستلام عن التسليم في PDF', en: 'Split Pickups & Returns' },
      { key: 'includePending', ar: 'قيد الانتظار / المتابعة', en: 'Pending Bookings' },
      { key: 'includeClosed', ar: 'الحجوزات المغلقة', en: 'Closed Bookings' },
      { key: 'includeOpenProblems', ar: 'المشكلات المفتوحة', en: 'Open Problems' },
      { key: 'includeExpiring24h', ar: 'تنبيهات الانتهاء 24س', en: 'Expiring ≤ 24h' },
      { key: 'autoIncludeNotes', ar: 'ملاحظات التسليم', en: 'Handover Notes' }
    ];

    var PDF_DETAIL_TOGGLES = [
      { key: 'colCategory', ar: 'عمود التصنيف', en: 'Category Col' },
      { key: 'colReservationNumber', ar: 'رقم الحجز', en: 'Booking # Col' },
      { key: 'colCustomerName', ar: 'اسم العميل', en: 'Customer Col' },
      { key: 'includeCustomerPhone', ar: 'جوال العميل', en: 'Customer Phone' },
      { key: 'colCarName', ar: 'السيارة', en: 'Vehicle Col' },
      { key: 'colStatus', ar: 'الحالة', en: 'Status Col' },
      { key: 'colPriority', ar: 'الأولوية', en: 'Priority Col' },
      { key: 'colLastUpdate', ar: 'آخر تحديث / إجراء', en: 'Last Update Col' }
    ];

    function hasAnyVisiblePdfSection() {
      var vis = state.pdfVisibility || {};
      return PDF_SECTION_TOGGLES.some(function (t) { return Boolean(vis[t.key]); });
    }

    function syncVisibilityUi() {
      var vis = state.pdfVisibility || {};
      var secCount = 0;
      var detCount = 0;
      PDF_SECTION_TOGGLES.forEach(function (t) {
        if (vis[t.key]) secCount += 1;
      });
      PDF_DETAIL_TOGGLES.forEach(function (t) {
        if (vis[t.key]) detCount += 1;
      });

      rootEl.querySelectorAll('.ho-vis-btn[data-vis-key]').forEach(function (btn) {
        var k = btn.getAttribute('data-vis-key');
        var isOn = Boolean(vis[k]);
        btn.classList.toggle('is-on', isOn);
        btn.classList.toggle('is-off', !isOn);
        btn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
        var mark = btn.querySelector('.ho-vis-mark');
        if (mark) mark.textContent = isOn ? '✓' : '✕';
      });

      var counterEl = rootEl.querySelector('#ho-pdf-vis-counter');
      if (counterEl) {
        var tableHidden = !vis.includePending && !vis.includeClosed;
        if (secCount === 0) {
          counterEl.textContent = isEn ? 'All sections hidden — choose at least 1 section' : 'جميع الأقسام مخفية — اختر قسماً واحداً على الأقل';
          counterEl.className = 'ho-pdf-vis-counter is-warn';
        } else {
          counterEl.textContent = isEn
            ? ('Visible: ' + secCount + '/' + PDF_SECTION_TOGGLES.length + ' sections · ' + detCount + '/' + PDF_DETAIL_TOGGLES.length + ' details' + (tableHidden ? ' (table off)' : ''))
            : ('المحتوى المحدد للتصدير: ' + secCount + ' من ' + PDF_SECTION_TOGGLES.length + ' أقسام · ' + detCount + ' من ' + PDF_DETAIL_TOGGLES.length + ' تفاصيل' + (tableHidden ? ' (الجدول مخفي)' : ''));
          counterEl.className = 'ho-pdf-vis-counter';
        }
      }

      var footerSplitBtn = rootEl.querySelector('#handover-pdf-split-btn');
      if (footerSplitBtn) {
        var splitActive = Boolean(vis.includeTodayMovements && vis.splitPickupsAndReturns);
        footerSplitBtn.classList.toggle('btn-primary', splitActive);
        footerSplitBtn.classList.toggle('is-split-active', splitActive);
        footerSplitBtn.setAttribute('aria-pressed', splitActive ? 'true' : 'false');
        footerSplitBtn.textContent = splitActive
          ? (isEn ? '✓ Split Pickups & Returns in PDF: ON' : '✓ تقسيم الاستلام عن التسليم في PDF: مفعّل')
          : (isEn ? '⇄ Split Pickups & Returns in PDF' : '⇄ تقسيم الاستلام عن التسليم في PDF');
      }

      if (state.pdfCtrl) {
        state.pdfCtrl.setContentStats(getContentStatsForSummary(state.summary));
      }
    }

    function renderBaselineStripHtml() {
      var b = state.baselineStats;
      if (!b || typeof b !== 'object') return '';
      var totalDb = Number(b.total || 0);
      var activeDb = Number(b.active || 0);
      var canDb = Number(b.cancelled || 0);
      var rejDb = Number(b.rejected || 0);
      var lastSyncTxt = b.lastPulledAt ? formatTimestamp(b.lastPulledAt, appCtx.lang) : '-';
      return '<div class="rg-ho-baseline-strip" id="handover-baseline-strip">' +
        '<span>' + (isEn ? 'Neon DB Baseline:' : 'قاعدة بيانات Neon:') + ' <strong class="tabular-nums">' + totalDb + '</strong> ' + (isEn ? 'total' : 'إجمالي') + '</span>' +
        '<span aria-hidden="true">·</span>' +
        '<span>' + (isEn ? 'Active:' : 'نشطة:') + ' <strong class="tabular-nums">' + activeDb + '</strong></span>' +
        '<span aria-hidden="true">·</span>' +
        '<span>' + (isEn ? 'Cancelled:' : 'ملغاة:') + ' <strong class="tabular-nums">' + canDb + '</strong></span>' +
        '<span aria-hidden="true">·</span>' +
        '<span>' + (isEn ? 'Rejected:' : 'مرفوضة:') + ' <strong class="tabular-nums">' + rejDb + '</strong></span>' +
        '<span aria-hidden="true">·</span>' +
        '<span>' + (isEn ? 'Last sync:' : 'آخر سحب:') + ' <strong class="mono tabular-nums" dir="ltr">' + esc(lastSyncTxt) + '</strong></span>' +
      '</div>';
    }

    function wrapTabWithCounter(bodyHtml, totalCount, entityAr, entityEn, isFilteredFlag) {
      var counterHtml = (core && typeof core.renderResultsCounterHtml === 'function')
        ? core.renderResultsCounterHtml({
            id: 'ho-results-counter',
            total: totalCount,
            displayedCount: totalCount,
            isFiltered: Boolean(isFilteredFlag),
            lang: appCtx.lang || 'ar',
            entityLabelAr: entityAr,
            entityLabelEn: entityEn
          })
        : '';
      return bodyHtml + counterHtml;
    }

    function renderActiveTabListHtml() {
      if (state.loading) {
        return '<div class="rg-skeleton-card"><div class="rg-skeleton-line lg"></div><div class="rg-skeleton-line sm"></div><div class="rg-skeleton-line lg"></div></div>';
      }
      var s = state.summary;
      if (!s) return '';

      if (state.activeTab === 'diagnostics' && isDevTools) {
        var diag = state.diagnosticsReport || {
          summary: { totalEvaluated: 0, includedCount: 0, excludedCount: 0, byReason: {} },
          excluded: []
        };
        var ds = diag.summary || {};
        var br = ds.byReason || {};
        var allExcl = Array.isArray(diag.excluded) ? diag.excluded : [];
        var q = String(state.diagnosticsSearch || '').trim().toLowerCase();
        var fCode = state.diagnosticsFilter || 'all';
        var filteredExcl = allExcl.filter(function (row) {
          if (fCode !== 'all' && row.exclusionReasonCode !== fCode) return false;
          if (q) {
            var hay = (
              String(row.reservationNumber || '') + ' ' +
              String(row.customerName || '') + ' ' +
              String(row.employeeNamesLabel || '') + ' ' +
              String(row.internalStatus || '') + ' ' +
              String(row.startDate || '') + ' ' +
              String(row.extendedUntilDate || row.endDate || '') + ' ' +
              String(row.exclusionReasonAr || '')
            ).toLowerCase();
            if (hay.indexOf(q) === -1) return false;
          }
          return true;
        });

        var reasonOpts = [
          { code: 'all', label: (isEn ? 'All Reasons' : 'جميع أسباب الاستبعاد') + ' (' + allExcl.length + ')' },
          { code: 'already_followed_healthy', label: (isEn ? 'Active Followed & Healthy' : 'نشط مستقر ومتابع') + ' (' + Number(br.already_followed_healthy || 0) + ')' },
          { code: 'closed_outside_window', label: (isEn ? 'Closed Outside Window' : 'مغلق خارج نطاق الوردية') + ' (' + Number(br.closed_outside_window || 0) + ')' },
          { code: 'cancelled_or_rejected_outside_window', label: (isEn ? 'Cancelled / Rejected' : 'ملغي أو مرفوض خارج الوردية') + ' (' + Number(br.cancelled_or_rejected_outside_window || 0) + ')' },
          { code: 'deleted', label: (isEn ? 'Soft Deleted' : 'محذوف منطقياً') + ' (' + Number(br.deleted || 0) + ')' },
          { code: 'outside_filters', label: (isEn ? 'Other Outside Window' : 'أخرى خارج المعايير') + ' (' + Number(br.outside_filters || 0) + ')' }
        ];

        var diagHtml =
          '<div class="rg-ho-diag-card" id="ho-diagnostics-panel">' +
            (state.baselineStats && state.baselineStats.truncated
              ? '<div class="rg-hc-alert-box is-warning" style="margin-bottom:10px;"><div>' + (isEn ? 'Warning: Dataset reached the DB batch safety ceiling; check date filters or indexes.' : 'تنبيه: تم الوصول إلى الحد الأقصى لحجم الدفعة المقروءة من قاعدة البيانات — يُنصح بتضييق النطاق.') + '</div></div>'
              : '') +
            '<div class="rg-ho-diag-grid">' +
              '<div class="rg-ho-diag-stat"><span>' + (isEn ? 'Evaluated from DB' : 'إجمالي المقيّمة من Neon') + '</span><strong class="tabular-nums">' + Number(ds.totalEvaluated || 0) + '</strong></div>' +
              '<div class="rg-ho-diag-stat is-ok"><span>' + (isEn ? 'Included in Shift' : 'مشمولة في تسليم الوردية') + '</span><strong class="tabular-nums">' + Number(ds.includedCount || 0) + '</strong></div>' +
              '<div class="rg-ho-diag-stat is-warn"><span>' + (isEn ? 'Excluded' : 'المستبعدة من التقرير') + '</span><strong class="tabular-nums">' + Number(ds.excludedCount || 0) + '</strong></div>' +
              '<div class="rg-ho-diag-stat"><span>' + (isEn ? 'Active Healthy' : 'نشطة مستقرة') + '</span><strong class="tabular-nums">' + Number(br.already_followed_healthy || 0) + '</strong></div>' +
              '<div class="rg-ho-diag-stat"><span>' + (isEn ? 'Closed Outside' : 'مغلقة خارج النطاق') + '</span><strong class="tabular-nums">' + Number(br.closed_outside_window || 0) + '</strong></div>' +
              '<div class="rg-ho-diag-stat"><span>' + (isEn ? 'Cancelled / Rejected' : 'ملغاة / مرفوضة') + '</span><strong class="tabular-nums">' + Number(br.cancelled_or_rejected_outside_window || 0) + '</strong></div>' +
            '</div>' +
            '<div class="rg-ho-diag-filters">' +
              '<select class="select" id="ho-diag-reason-filter" aria-label="' + (isEn ? 'Filter by exclusion reason' : 'تصفية حسب سبب الاستبعاد') + '">' +
                reasonOpts.map(function (ro) {
                  return '<option value="' + esc(ro.code) + '"' + (fCode === ro.code ? ' selected' : '') + '>' + esc(ro.label) + '</option>';
                }).join('') +
              '</select>' +
              '<input type="search" class="input" id="ho-diag-search" value="' + esc(state.diagnosticsSearch || '') + '" placeholder="' + (isEn ? 'Search booking #, customer, employee, or date...' : 'ابحث برقم الحجز أو العميل أو الموظف أو التاريخ...') + '">' +
            '</div>' +
            (filteredExcl.length === 0
              ? '<div class="empty-state" style="padding:18px;">' + (isEn ? 'No excluded reservations match this filter.' : 'لا توجد حجوزات مستبعدة مطابقة للفلتر الحالي.') + '</div>'
              : '<div class="table-wrap"><table class="data-table"><thead><tr>' +
                  '<th>' + (isEn ? 'Booking #' : 'رقم الحجز') + '</th>' +
                  '<th>' + (isEn ? 'Customer' : 'العميل') + '</th>' +
                  '<th>' + (isEn ? 'Employee' : 'الموظف') + '</th>' +
                  '<th>' + (isEn ? 'Status' : 'الحالة') + '</th>' +
                  '<th>' + (isEn ? 'Dates (Start → End)' : 'التواريخ (الاستلام ← الانتهاء)') + '</th>' +
                  '<th>' + (isEn ? 'Exclusion Reason' : 'سبب الاستبعاد الدقيق') + '</th>' +
                '</tr></thead><tbody>' +
                  filteredExcl.slice(0, 200).map(function (row) {
                    var startStr = formatDateOnly(row.startDate) || '-';
                    var endStr = formatDateOnly(row.extendedUntilDate || row.endDate) || '-';
                    var empStr = row.employeeNamesLabel || (isEn ? 'Unassigned' : 'غير مسند');
                    return '<tr>' +
                      '<td class="mono" style="white-space:nowrap;"><button type="button" class="btn-link-inline handover-open-res" style="white-space:nowrap;" dir="ltr" data-res-id="' + esc(row.id) + '">' + esc(row.reservationNumber || row.id) + '</button></td>' +
                      '<td>' + esc(row.customerName || '-') + '</td>' +
                      '<td>' + esc(empStr) + '</td>' +
                      '<td><span class="status-tag ' + statusTagClass(row.internalStatus || row.originalStatusAr) + '">' + esc(row.internalStatus || row.originalStatusAr || '-') + '</span></td>' +
                      '<td class="mono tabular-nums" dir="ltr" style="white-space:nowrap;">' + esc(startStr + ' → ' + endStr) + '</td>' +
                      '<td>' + esc(isEn ? row.exclusionReasonEn : row.exclusionReasonAr) + '</td>' +
                    '</tr>';
                  }).join('') +
                '</tbody></table></div>') +
          '</div>';

        return wrapTabWithCounter(
          diagHtml,
          filteredExcl.length,
          'حجز مستبعد',
          'excluded bookings',
          Boolean(fCode !== 'all' || q)
        );
      }

      if (state.activeTab === 'today') {
        var mvs = s.todayMovements || [];
        var isSplitView = Boolean(state.pdfVisibility && state.pdfVisibility.splitPickupsAndReturns);
        var renderMovementRow = function (it) {
          var r = it.reservation || {};
          var isPickup = it.movementType === 'pickup';
          var kindLabel = isPickup ? (isEn ? 'Pickup' : 'تسليم') : (isEn ? 'Return' : 'استلام');
          var kindCls = isPickup ? 'status-info' : 'status-warning';
          var stateBadge = it.isCompleted
            ? '<span class="status-tag status-success">' + (isEn ? 'Done' : 'مكتمل') + '</span>'
            : (it.isOverdue
              ? '<span class="status-tag status-danger">' + (isEn ? 'Overdue' : 'متأخر') + '</span>'
              : '<span class="status-tag status-neutral">' + (isEn ? 'Scheduled' : 'مجدول') + '</span>');
          var telHref = (core && core.formatDirectCallTelHref) ? core.formatDirectCallTelHref(r.customerPhone, '9') : '';
          var schedTzHtml = it.scheduledTime
            ? renderBookingTimezoneHtml(s.todayDate || '', it.scheduledTime, appCtx.lang, { timeOnly: true, compact: true })
            : '<span class="mono" dir="ltr">-</span>';
          return '<div class="handover-row">' +
            '<button type="button" class="handover-row-main handover-open-res" data-res-id="' + esc(r.id) + '" style="background:transparent;border:0;padding:0;text-align:start;cursor:pointer;">' +
              '<div class="handover-row-top">' +
                '<span class="status-tag ' + kindCls + '">' + esc(kindLabel) + '</span>' +
                '<span class="today-time-slot has-tz-stack">' + schedTzHtml + '</span>' +
                '<strong class="mono" dir="ltr">' + esc(r.reservationNumber || r.id) + '</strong>' +
                '<span class="handover-row-customer">' + esc(r.customerName || '-') + '</span>' +
              '</div>' +
              '<div class="handover-row-sub">' +
                esc(r.carName || '-') + ' · ' + esc(r.companyName || '-') + ' — ' + esc(isPickup ? (r.branchName || '-') : (r.deliverBranchName || r.branchName || '-')) +
                (r.customerPhone ? ' · <span class="mono" dir="ltr">' + esc(r.customerPhone) + '</span>' : '') +
              '</div>' +
            '</button>' +
            '<div class="handover-row-end">' +
              stateBadge +
              (telHref ? '<a class="btn btn-sm rg-tel-btn" href="' + esc(telHref) + '" data-call-res-id="' + esc(r.id) + '" data-call-res-num="' + esc(r.reservationNumber || '') + '" data-call-customer="' + esc(r.customerName || '') + '" data-call-phone="' + esc(r.customerPhone || '') + '" data-call-status="' + esc(r.internalStatus || '') + '"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg> ' + (isEn ? 'Call 9' : 'اتصال 9') + '</a>' : '') +
            '</div>' +
          '</div>';
        };

        var splitToolbarHtml = '<div class="ho-today-split-toolbar">' +
          '<button type="button" class="btn btn-sm' + (isSplitView ? ' btn-primary' : '') + '" id="ho-btn-split-movements" aria-pressed="' + (isSplitView ? 'true' : 'false') + '">' +
            (isSplitView
              ? (isEn ? '✓ Split Active: Pickups vs Returns' : '✓ مقسّم: التسليم مفصول عن الاستلام (في العرض والـ PDF)')
              : (isEn ? '⇄ Split Pickups & Returns' : '⇄ تقسيم الاستلام عن التسليم (في العرض والـ PDF)')) +
          '</button>' +
        '</div>';

        if (!mvs.length) {
          return wrapTabWithCounter(
            splitToolbarHtml + '<div class="empty-state" style="padding:20px;">' + (isEn ? 'No pickups or returns scheduled for today in this time range.' : 'لا توجد حركات تسليم أو استلام اليوم ضمن نطاق الوقت المحدد.') + '</div>',
            0,
            'حركة',
            'movements',
            Boolean(state.timeFrom || state.timeTo)
          );
        }
        if (isSplitView) {
          var pickups = mvs.filter(function (it) { return it.movementType !== 'return'; });
          var returns = mvs.filter(function (it) { return it.movementType === 'return'; });
          return wrapTabWithCounter(
            splitToolbarHtml +
            '<div class="ho-split-movements-grid">' +
              '<div class="ho-split-col">' +
                '<div class="ho-split-col-head is-pickup"><strong>' + (isEn ? 'Today\'s Pickups (Out)' : 'التسليم اليوم (تسليم السيارة للعميل)') + '</strong><span class="status-tag status-info tabular-nums">' + pickups.length + '</span></div>' +
                (pickups.length ? '<div class="handover-list">' + pickups.map(renderMovementRow).join('') + '</div>' : '<div class="empty-state" style="padding:14px;">' + (isEn ? 'No pickups scheduled.' : 'لا توجد عمليات تسليم في هذا النطاق.') + '</div>') +
              '</div>' +
              '<div class="ho-split-col">' +
                '<div class="ho-split-col-head is-return"><strong>' + (isEn ? 'Today\'s Returns (In)' : 'الاستلام / الإرجاع اليوم (استلام من العميل)') + '</strong><span class="status-tag status-warning tabular-nums">' + returns.length + '</span></div>' +
                (returns.length ? '<div class="handover-list">' + returns.map(renderMovementRow).join('') + '</div>' : '<div class="empty-state" style="padding:14px;">' + (isEn ? 'No returns scheduled.' : 'لا توجد عمليات استلام في هذا النطاق.') + '</div>') +
              '</div>' +
            '</div>',
            mvs.length,
            'حركة',
            'movements',
            Boolean(state.timeFrom || state.timeTo)
          );
        }
        return wrapTabWithCounter(
          splitToolbarHtml + '<div class="handover-list">' + mvs.map(renderMovementRow).join('') + '</div>',
          mvs.length,
          'حركة',
          'movements',
          Boolean(state.timeFrom || state.timeTo)
        );
      }

      if (state.activeTab === 'pending') {
        var pend = s.pendingReservations || [];
        var pendHtml = !pend.length
          ? '<div class="empty-state" style="padding:20px;">' + (isEn ? 'No pending reservations requiring follow-up.' : 'لا توجد حجوزات قيد الانتظار أو تحتاج متابعة حالياً.') + '</div>'
          : '<div class="handover-list">' + pend.map(function (r) {
              var assigned = Array.isArray(r.assignedEmployeeNames) && r.assignedEmployeeNames.length
                ? r.assignedEmployeeNames.join('، ')
                : (isEn ? 'Unassigned' : 'غير مسند');
              return '<button type="button" class="handover-row handover-open-res" data-res-id="' + esc(r.id) + '">' +
                '<div class="handover-row-main">' +
                  '<div class="handover-row-top">' +
                    '<strong class="mono" dir="ltr">' + esc(r.reservationNumber || r.id) + '</strong>' +
                    '<span class="handover-row-customer">' + esc(r.customerName || '-') + '</span>' +
                    (r.hasProblem ? '<span class="status-tag status-danger">' + (isEn ? 'Problem' : 'مشكلة') + '</span>' : '') +
                  '</div>' +
                  '<div class="handover-row-sub">' +
                    esc(r.carName || '-') + ' · ' + esc(assigned) + (r.lastUpdateText ? ' · ' + esc(r.lastUpdateText) : '') +
                  '</div>' +
                '</div>' +
                '<div class="handover-row-end">' +
                  '<span class="status-tag ' + statusTagClass(r.internalStatus) + '">' + esc(r.internalStatus || r.originalStatusAr || '-') + '</span>' +
                  '<span class="status-tag ' + priorityTagClass(r.priority) + '">' + esc(r.priority || 'عادي') + '</span>' +
                '</div>' +
              '</button>';
            }).join('') + '</div>';
        return wrapTabWithCounter(pendHtml, pend.length, 'حجز', 'bookings', false);
      }

      if (state.activeTab === 'problems') {
        var prbs = s.openProblems || [];
        var prbHtml = !prbs.length
          ? '<div class="empty-state" style="padding:20px;">' + (isEn ? 'No open problems to hand over.' : 'لا توجد مشكلات مفتوحة لتسليمها للوردية التالية.') + '</div>'
          : '<div class="handover-list">' + prbs.map(function (p) {
              return '<button type="button" class="handover-row handover-open-prb" data-prb-id="' + esc(p.id) + '">' +
                '<div class="handover-row-main">' +
                  '<div class="handover-row-top">' +
                    '<strong class="mono" dir="ltr">' + esc(p.problemNumber || p.id) + '</strong>' +
                    '<span class="mono" dir="ltr" style="color:var(--text-muted);font-size:12px;">' + esc(p.reservationNumber || '') + '</span>' +
                    '<span class="handover-row-customer">' + esc(p.customerName || '-') + '</span>' +
                  '</div>' +
                  '<div class="handover-row-sub">' + esc(p.description || '-') + '</div>' +
                '</div>' +
                '<div class="handover-row-end">' +
                  '<span class="status-tag ' + statusTagClass(p.status) + '">' + esc(p.status || '-') + '</span>' +
                  '<span class="status-tag ' + priorityTagClass(p.priority) + '">' + esc(p.priority || 'عادي') + '</span>' +
                '</div>' +
              '</button>';
            }).join('') + '</div>';
        return wrapTabWithCounter(prbHtml, prbs.length, 'مشكلة', 'problems', false);
      }

      if (state.activeTab === 'closed') {
        var closed = s.closedReservations || [];
        var closedHtml = !closed.length
          ? '<div class="empty-state" style="padding:20px;">' + (isEn ? 'No reservations closed inside this shift window.' : 'لا توجد حجوزات مغلقة ضمن نطاق الوردية المحدد.') + '</div>'
          : '<div class="handover-list">' + closed.map(function (r) {
              return '<button type="button" class="handover-row handover-open-res" data-res-id="' + esc(r.id) + '">' +
                '<div class="handover-row-main">' +
                  '<div class="handover-row-top">' +
                    '<strong class="mono" dir="ltr">' + esc(r.reservationNumber || r.id) + '</strong>' +
                    '<span class="handover-row-customer">' + esc(r.customerName || '-') + '</span>' +
                  '</div>' +
                  '<div class="handover-row-sub">' +
                    esc(r.carName || '-') + ' · ' + esc(r.lastUpdatedByName || '-') + ' · ' +
                    '<span class="mono tabular-nums" dir="ltr">' + esc(formatTimestamp(r.lastUpdatedAt || r.updatedAt, appCtx.lang)) + '</span>' +
                  '</div>' +
                '</div>' +
                '<div class="handover-row-end">' +
                  '<span class="status-tag ' + statusTagClass(r.internalStatus || r.originalStatusAr) + '">' + esc(r.internalStatus || r.originalStatusAr || '-') + '</span>' +
                '</div>' +
              '</button>';
            }).join('') + '</div>';
        return wrapTabWithCounter(closedHtml, closed.length, 'حجز', 'bookings', true);
      }

      var exp = s.expiring24h || [];
      var expHtml = !exp.length
        ? '<div class="empty-state" style="padding:20px;">' + (isEn ? 'No reservations expiring within the next 24 hours.' : 'لا توجد حجوزات تقترب من الانتهاء خلال 24 ساعة.') + '</div>'
        : '<div class="handover-list">' + exp.map(function (entry) {
            var r = entry.reservation || {};
            var remLabel = isEn ? entry.remainingLabelEn : entry.remainingLabelAr;
            var toneCls = entry.bucket === 'expired_unclosed' ? 'status-danger' : (entry.bucket === 'critical_6h' ? 'status-warning' : 'status-info');
            return '<button type="button" class="handover-row handover-open-res" data-res-id="' + esc(r.id) + '">' +
              '<div class="handover-row-main">' +
                '<div class="handover-row-top">' +
                  '<strong class="mono" dir="ltr">' + esc(r.reservationNumber || r.id) + '</strong>' +
                  '<span class="handover-row-customer">' + esc(r.customerName || '-') + '</span>' +
                  (entry.isExtended ? '<span class="status-tag status-info">' + (isEn ? 'Extended' : 'ممدد') + '</span>' : '') +
                '</div>' +
                '<div class="handover-row-sub">' +
                  esc(r.carName || '-') + ' · ' +
                  (entry.effectiveEndTime
                    ? renderBookingTimezoneHtml(entry.effectiveEndDate, entry.effectiveEndTime, appCtx.lang, { compact: true })
                    : '<span class="mono tabular-nums" dir="ltr">' + esc(formatDateOnly(entry.effectiveEndDate)) + '</span>') +
                '</div>' +
              '</div>' +
              '<div class="handover-row-end">' +
                '<span class="status-tag ' + toneCls + ' tabular-nums">' + esc(remLabel) + '</span>' +
              '</div>' +
            '</button>';
          }).join('') + '</div>';
      return wrapTabWithCounter(expHtml, exp.length, 'حجز', 'bookings', false);
    }

    function updateDynamicSections() {
      if (activeInstance !== state) return;
      recomputeSummary();
      var s = state.summary;
      var counts = s.counts || {};
      var winLabel = isEn ? (s.shiftWindow.labelEn || '') : (s.shiftWindow.labelAr || '');

      var subEl = rootEl.querySelector('#handover-window-sub');
      if (subEl) subEl.textContent = winLabel;

      var baseHost = rootEl.querySelector('#handover-baseline-host');
      if (baseHost) baseHost.innerHTML = renderBaselineStripHtml();

      var setTxt = function (id, val) {
        var el = rootEl.querySelector('#' + id);
        if (el) el.textContent = String(val);
      };
      setTxt('ho-kpi-today', counts.todayMovementsCount || 0);
      setTxt('ho-kpi-closed', counts.closedCount || 0);
      setTxt('ho-kpi-pending', counts.pendingCount || 0);
      setTxt('ho-kpi-problems', counts.openProblemsCount || 0);
      setTxt('ho-kpi-expiring', counts.expiring24hCount || 0);
      setTxt('ho-meta-fu', counts.followUpsCount || 0);
      setTxt('ho-meta-active', counts.activeHealthyCount || 0);

      setTxt('ho-tab-cnt-today', counts.todayMovementsCount || 0);
      setTxt('ho-tab-cnt-pending', counts.pendingCount || 0);
      setTxt('ho-tab-cnt-problems', counts.openProblemsCount || 0);
      setTxt('ho-tab-cnt-closed', counts.closedCount || 0);
      setTxt('ho-tab-cnt-expiring', counts.expiring24hCount || 0);
      if (isDevTools && state.diagnosticsReport && state.diagnosticsReport.summary) {
        setTxt('ho-tab-cnt-diag', state.diagnosticsReport.summary.excludedCount || 0);
      }

      var listWrap = rootEl.querySelector('#handover-tab-body');
      if (listWrap) {
        listWrap.innerHTML = renderActiveTabListHtml();
        bindRowHandlers(listWrap);
      }
    }

    function bindRowHandlers(scopeEl) {
      if (!scopeEl) return;
      var splitBtn = scopeEl.querySelector('#ho-btn-split-movements');
      if (splitBtn) {
        splitBtn.addEventListener('click', function () {
          state.pdfVisibility.splitPickupsAndReturns = !state.pdfVisibility.splitPickupsAndReturns;
          if (state.pdfVisibility.splitPickupsAndReturns && !state.pdfVisibility.includeTodayMovements) {
            state.pdfVisibility.includeTodayMovements = true;
          }
          persistPdfVisibility(state.pdfVisibility);
          syncVisibilityUi();
          updateDynamicSections();
        });
      }
      var diagFilterSel = scopeEl.querySelector('#ho-diag-reason-filter');
      if (diagFilterSel) {
        diagFilterSel.addEventListener('change', function () {
          state.diagnosticsFilter = diagFilterSel.value || 'all';
          scopeEl.innerHTML = renderActiveTabListHtml();
          bindRowHandlers(scopeEl);
        });
      }
      var diagSearchInp = scopeEl.querySelector('#ho-diag-search');
      if (diagSearchInp) {
        diagSearchInp.addEventListener('input', function () {
          state.diagnosticsSearch = diagSearchInp.value || '';
          var caretPos = diagSearchInp.selectionStart || 0;
          scopeEl.innerHTML = renderActiveTabListHtml();
          bindRowHandlers(scopeEl);
          var nextInp = scopeEl.querySelector('#ho-diag-search');
          if (nextInp) {
            try { nextInp.focus(); nextInp.setSelectionRange(caretPos, caretPos); } catch (_e) {}
          }
        });
      }
      scopeEl.querySelectorAll('.handover-open-res').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var rid = btn.getAttribute('data-res-id');
          if (root.RGReservations && root.RGReservations.openReservationDrawer) {
            root.RGReservations.openReservationDrawer(rid, appCtx, state.dataset.employees, function () {
              reloadData();
            });
          }
        });
      });
      scopeEl.querySelectorAll('.handover-open-prb').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var pid = btn.getAttribute('data-prb-id');
          if (root.RGProblems && root.RGProblems.openProblemById) {
            root.RGProblems.openProblemById(pid, appCtx, function () {
              reloadData();
            });
          }
        });
      });
    }

    function getHandoverAvailableColumns(payloadCols) {
      var cols = Array.isArray(payloadCols) && payloadCols.length ? payloadCols : [
        { key: 'category', label: isEn ? 'Category' : 'التصنيف', widthWeight: 1.0 },
        { key: 'reservationNumber', label: isEn ? 'Booking #' : 'رقم الحجز', formatType: 'ltr', widthWeight: 1.05 },
        { key: 'customerName', label: isEn ? 'Customer' : 'العميل', widthWeight: 1.25 },
        { key: 'carName', label: isEn ? 'Vehicle' : 'السيارة', widthWeight: 1.15 },
        { key: 'internalStatus', label: isEn ? 'Status' : 'الحالة', widthWeight: 1.0 },
        { key: 'priority', label: isEn ? 'Priority' : 'الأولوية', widthWeight: 0.75 },
        { key: 'lastUpdateText', label: isEn ? 'Last Update / Next Action' : 'آخر تحديث / إجراء مطلوب', widthWeight: 1.75 }
      ];
      return cols.map(function (c) {
        return {
          key: c.key,
          label: isEn ? (c.labelEn || c.label || c.key) : (c.label || c.key),
          widthWeight: c.widthWeight || 1,
          formatType: c.formatType
        };
      });
    }

    function buildHandoverPdfConfig(liveSettings) {
      recomputeSummary();
      var payload = (core && core.buildShiftHandoverPdfPayload)
        ? core.buildShiftHandoverPdfPayload(state.summary, appCtx.lang || 'ar', {
            timeFormat: activeTimeFormat(),
            handoverSettings: state.handoverSettings,
            pdfVisibility: state.pdfVisibility
          })
        : { title: 'Shift Handover', filename: 'shift-handover.pdf', summaryItems: [], columns: [], rows: [], extraSections: [] };
      var summaryWithNotes = (Array.isArray(payload.summaryItems) ? payload.summaryItems : []).map(function (item) {
        if (!item) return item;
        var lbl = String(item.label || '');
        if (/ملاحظ|note/i.test(lbl)) {
          return Object.assign({}, item, { isNote: true });
        }
        return item;
      });
      var s = Object.assign({}, state.pdfSettings, liveSettings || {});
      return Object.assign({}, s, payload, {
        summaryItems: summaryWithNotes,
        scopeKey: 'handover',
        lang: appCtx.lang || 'ar',
        dir: isEn ? 'ltr' : 'rtl',
        exporterName: state.staffName || (user ? user.name : '')
      });
    }

    function renderShell() {
      recomputeSummary();
      var s = state.summary;
      var counts = s.counts || {};
      var winLabel = isEn ? (s.shiftWindow.labelEn || '') : (s.shiftWindow.labelAr || '');

      var pdfPanelHtml = (root.RGPdfControls && root.RGPdfControls.renderPanelHtml)
        ? root.RGPdfControls.renderPanelHtml({
            mode: 'modal',
            idPrefix: 'rg-handover-pdfc',
            lang: appCtx.lang || 'ar',
            scopeKey: 'handover',
            availableColumns: getHandoverAvailableColumns(),
            settings: state.pdfSettings,
            contentStats: getContentStatsForSummary(s)
          })
        : '';

      rootEl.innerHTML =
        '<div class="modal-backdrop rg-handover-backdrop" id="rg-handover-backdrop" role="dialog" aria-modal="true" aria-labelledby="handover-modal-title">' +
          '<div class="modal-panel modal-panel-wide">' +
            '<div class="modal-header">' +
              '<div>' +
                '<h3 class="modal-title" id="handover-modal-title">' + (isEn ? 'Shift Handover Summary' : 'ملخص تسليم الوردية') + '</h3>' +
                '<div class="meta-inline">' +
                  '<span id="handover-window-sub">' + esc(winLabel) + '</span>' +
                  '<span>·</span>' +
                  '<span>' + (isEn ? 'Follow-ups:' : 'متابعات الوردية:') + ' <strong class="tabular-nums" id="ho-meta-fu">' + (counts.followUpsCount || 0) + '</strong></span>' +
                  '<span>·</span>' +
                  '<span>' + (isEn ? 'Active OK:' : 'نشطة مستقرة:') + ' <strong class="tabular-nums" id="ho-meta-active">' + (counts.activeHealthyCount || 0) + '</strong></span>' +
                '</div>' +
              '</div>' +
              '<div style="display:flex;align-items:center;gap:8px;">' +
                '<button type="button" class="btn btn-sm" id="handover-refresh-btn">' + (isEn ? 'Refresh' : 'تحديث البيانات') + '</button>' +
                '<button type="button" class="btn btn-sm" id="handover-close-btn">' + (isEn ? 'Close' : 'إغلاق') + '</button>' +
              '</div>' +
            '</div>' +

            '<div class="handover-controls-grid">' +
              '<div class="form-group">' +
                '<label class="form-label" for="handover-preset">' + (isEn ? 'Shift Window' : 'نطاق الوردية') + '</label>' +
                '<select class="select" id="handover-preset">' +
                  presets.map(function (p) {
                    var lbl = isEn ? p.labelEn : p.labelAr;
                    return '<option value="' + esc(p.key) + '"' + (state.preset === p.key ? ' selected' : '') + '>' + esc(lbl) + '</option>';
                  }).join('') +
                '</select>' +
              '</div>' +
              '<div class="form-group">' +
                '<label class="form-label" for="handover-staff">' + (isEn ? 'Outgoing Supervisor' : 'مسؤول تسليم الوردية') + '</label>' +
                '<input type="text" class="input" id="handover-staff" value="' + esc(state.staffName) + '">' +
              '</div>' +
            '</div>' +

            '<div class="handover-custom-dates' + (state.preset === 'custom' ? '' : ' hidden') + '" id="handover-custom-dates">' +
              '<div class="form-group"><label class="form-label" for="handover-from">' + (isEn ? 'From Date' : 'من تاريخ') + '</label><input type="date" class="input" id="handover-from" data-rg-range-pair="handover-range" data-rg-range-role="start" value="' + esc(state.dateFrom) + '"></div>' +
              '<div class="form-group"><label class="form-label" for="handover-to">' + (isEn ? 'To Date' : 'إلى تاريخ') + '</label><input type="date" class="input" id="handover-to" data-rg-range-pair="handover-range" data-rg-range-role="end" value="' + esc(state.dateTo) + '"></div>' +
            '</div>' +

            '<div class="handover-time-range" id="handover-time-range-row">' +
              '<div class="form-group"><label class="form-label" for="handover-time-from">' + (isEn ? 'From Hour' : 'من الساعة') + '</label><input type="time" class="input mono" id="handover-time-from" dir="ltr" value="' + esc(state.timeFrom) + '"></div>' +
              '<div class="form-group"><label class="form-label" for="handover-time-to">' + (isEn ? 'To Hour' : 'إلى الساعة') + '</label><input type="time" class="input mono" id="handover-time-to" dir="ltr" value="' + esc(state.timeTo) + '"></div>' +
              '<div class="form-group handover-time-clear-wrap"><button type="button" class="btn btn-sm" id="handover-clear-time-btn">' + (isEn ? 'Reset Hours' : 'مسح الساعات') + '</button></div>' +
            '</div>' +

            '<div class="handover-kpi-grid handover-kpi-grid-5">' +
              '<button type="button" class="handover-kpi-box is-today" data-ho-jump="today">' +
                '<span class="handover-kpi-lbl">' + (isEn ? "Today's Pickups & Returns" : 'التسليم والاستلام اليوم') + '</span>' +
                '<strong class="handover-kpi-val tabular-nums" id="ho-kpi-today">' + (counts.todayMovementsCount || 0) + '</strong>' +
              '</button>' +
              '<button type="button" class="handover-kpi-box is-success" data-ho-jump="closed">' +
                '<span class="handover-kpi-lbl">' + (isEn ? 'Closed in Shift' : 'الحجوزات المغلقة') + '</span>' +
                '<strong class="handover-kpi-val tabular-nums" id="ho-kpi-closed">' + (counts.closedCount || 0) + '</strong>' +
              '</button>' +
              '<button type="button" class="handover-kpi-box is-warning" data-ho-jump="pending">' +
                '<span class="handover-kpi-lbl">' + (isEn ? 'Pending / Action' : 'قيد الانتظار / المتابعة') + '</span>' +
                '<strong class="handover-kpi-val tabular-nums" id="ho-kpi-pending">' + (counts.pendingCount || 0) + '</strong>' +
              '</button>' +
              '<button type="button" class="handover-kpi-box is-danger" data-ho-jump="problems">' +
                '<span class="handover-kpi-lbl">' + (isEn ? 'Open Problems' : 'المشكلات المفتوحة') + '</span>' +
                '<strong class="handover-kpi-val tabular-nums" id="ho-kpi-problems">' + (counts.openProblemsCount || 0) + '</strong>' +
              '</button>' +
              '<button type="button" class="handover-kpi-box is-info" data-ho-jump="expiring">' +
                '<span class="handover-kpi-lbl">' + (isEn ? 'Expiring ≤ 24h' : 'تنتهي خلال 24 ساعة') + '</span>' +
                '<strong class="handover-kpi-val tabular-nums" id="ho-kpi-expiring">' + (counts.expiring24hCount || 0) + '</strong>' +
              '</button>' +
            '</div>' +

            '<div id="handover-baseline-host">' + renderBaselineStripHtml() + '</div>' +
            '<div class="handover-tabs" role="tablist">' +
              '<button type="button" class="handover-tab-btn' + (state.activeTab === 'today' ? ' is-active' : '') + '" data-ho-tab="today">' +
                (isEn ? "Today's Pickups & Returns" : 'التسليم والاستلام اليوم') + ' (<span class="tabular-nums" id="ho-tab-cnt-today">' + (counts.todayMovementsCount || 0) + '</span>)' +
              '</button>' +
              '<button type="button" class="handover-tab-btn' + (state.activeTab === 'pending' ? ' is-active' : '') + '" data-ho-tab="pending">' +
                (isEn ? 'Pending' : 'قيد الانتظار') + ' (<span class="tabular-nums" id="ho-tab-cnt-pending">' + (counts.pendingCount || 0) + '</span>)' +
              '</button>' +
              '<button type="button" class="handover-tab-btn' + (state.activeTab === 'problems' ? ' is-active' : '') + '" data-ho-tab="problems">' +
                (isEn ? 'Open Problems' : 'المشكلات المفتوحة') + ' (<span class="tabular-nums" id="ho-tab-cnt-problems">' + (counts.openProblemsCount || 0) + '</span>)' +
              '</button>' +
              '<button type="button" class="handover-tab-btn' + (state.activeTab === 'closed' ? ' is-active' : '') + '" data-ho-tab="closed">' +
                (isEn ? 'Closed' : 'المغلقة في الوردية') + ' (<span class="tabular-nums" id="ho-tab-cnt-closed">' + (counts.closedCount || 0) + '</span>)' +
              '</button>' +
              '<button type="button" class="handover-tab-btn' + (state.activeTab === 'expiring' ? ' is-active' : '') + '" data-ho-tab="expiring">' +
                (isEn ? 'Expiring 24h' : 'تنبيهات الانتهاء 24س') + ' (<span class="tabular-nums" id="ho-tab-cnt-expiring">' + (counts.expiring24hCount || 0) + '</span>)' +
              '</button>' +
              (isDevTools
                ? '<button type="button" class="handover-tab-btn' + (state.activeTab === 'diagnostics' ? ' is-active' : '') + '" data-ho-tab="diagnostics">' +
                    (isEn ? 'Exclusion Diagnostics' : 'تشخيص استبعاد الحجوزات') + ' (<span class="tabular-nums" id="ho-tab-cnt-diag">' + ((state.diagnosticsReport && state.diagnosticsReport.summary && state.diagnosticsReport.summary.excludedCount) || 0) + '</span>)' +
                  '</button>'
                : '') +
            '</div>' +

            '<div id="handover-tab-body">' + renderActiveTabListHtml() + '</div>' +

            '<div class="form-group">' +
              '<label class="form-label" for="handover-notes">' + (isEn ? 'Handover Notes for Incoming Shift (included in PDF)' : 'ملاحظات التسليم للوردية التالية (تُدرج في ملف PDF)') + '</label>' +
              '<textarea class="textarea" id="handover-notes" rows="2" placeholder="' + (isEn ? 'Key follow-ups, pending vehicle deliveries, or escalations for next shift...' : 'اكتب أبرز التوجيهات أو الحالات العاجلة لتنبيه موظف الوردية التالية...') + '">' + esc(state.notes) + '</textarea>' +
            '</div>' +

            '<div class="ho-pdf-vis-card" id="handover-pdf-visibility-card">' +
              '<div class="ho-pdf-vis-head">' +
                '<div>' +
                  '<strong class="ho-pdf-vis-title">' + (isEn ? 'Customize PDF Content (Show / Hide)' : 'تخصيص محتوى PDF (ماذا يظهر وماذا لا يظهر)') + '</strong>' +
                  '<div class="ho-pdf-vis-counter" id="ho-pdf-vis-counter"></div>' +
                '</div>' +
                '<div class="ho-pdf-vis-presets">' +
                  '<button type="button" class="btn btn-sm" id="ho-vis-preset-all">' + (isEn ? 'Show All' : 'إظهار الكل') + '</button>' +
                  '<button type="button" class="btn btn-sm" id="ho-vis-preset-essential">' + (isEn ? 'Essential Only' : 'الأساسيات فقط') + '</button>' +
                  '<button type="button" class="btn btn-sm" id="ho-vis-preset-default">' + (isEn ? 'Saved Defaults' : 'الافتراضي') + '</button>' +
                '</div>' +
              '</div>' +
              '<div class="ho-pdf-vis-group">' +
                '<span class="ho-pdf-vis-group-lbl">' + (isEn ? 'Report Sections:' : 'أقسام التقرير:') + '</span>' +
                '<div class="ho-pdf-vis-grid">' +
                  PDF_SECTION_TOGGLES.map(function (t) {
                    var on = Boolean(state.pdfVisibility[t.key]);
                    return '<button type="button" class="ho-vis-btn ' + (on ? 'is-on' : 'is-off') + '" data-vis-key="' + esc(t.key) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
                      '<span class="ho-vis-mark" aria-hidden="true">' + (on ? '✓' : '✕') + '</span>' +
                      '<span>' + esc(isEn ? t.en : t.ar) + '</span>' +
                    '</button>';
                  }).join('') +
                '</div>' +
              '</div>' +
              '<div class="ho-pdf-vis-group">' +
                '<span class="ho-pdf-vis-group-lbl">' + (isEn ? 'Table Columns & Phone Details:' : 'الأعمدة والتفاصيل في الجدول:') + '</span>' +
                '<div class="ho-pdf-vis-grid">' +
                  PDF_DETAIL_TOGGLES.map(function (t) {
                    var on = Boolean(state.pdfVisibility[t.key]);
                    return '<button type="button" class="ho-vis-btn ' + (on ? 'is-on' : 'is-off') + '" data-vis-key="' + esc(t.key) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
                      '<span class="ho-vis-mark" aria-hidden="true">' + (on ? '✓' : '✕') + '</span>' +
                      '<span>' + esc(isEn ? t.en : t.ar) + '</span>' +
                    '</button>';
                  }).join('') +
                '</div>' +
              '</div>' +
            '</div>' +

            pdfPanelHtml +

            '<div class="modal-footer ho-modal-footer-split">' +
              '<button type="button" class="btn ho-footer-split-btn" id="handover-pdf-split-btn" aria-pressed="' + ((state.pdfVisibility.includeTodayMovements && state.pdfVisibility.splitPickupsAndReturns) ? 'true' : 'false') + '">' +
                ((state.pdfVisibility.includeTodayMovements && state.pdfVisibility.splitPickupsAndReturns)
                  ? (isEn ? '✓ Split Pickups & Returns in PDF: ON' : '✓ تقسيم الاستلام عن التسليم في PDF: مفعّل')
                  : (isEn ? '⇄ Split Pickups & Returns in PDF' : '⇄ تقسيم الاستلام عن التسليم في PDF')) +
              '</button>' +
              '<div class="ho-modal-footer-actions">' +
                '<button type="button" class="btn" id="handover-pdf-download-btn">' + (isEn ? 'Download Handover PDF' : 'تحميل PDF مباشرة') + '</button>' +
                '<button type="button" class="btn btn-primary" id="handover-pdf-preview-btn">' + (isEn ? 'Preview & Export PDF' : 'معاينة وتصدير PDF') + '</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>';

      var backdrop = document.getElementById('rg-handover-backdrop');
      if (backdrop) {
        backdrop.addEventListener('click', function (ev) {
          if (ev.target === backdrop) {
            ev.stopPropagation();
            closeModal(false);
          }
        });
      }
      var closeBtn = document.getElementById('handover-close-btn');
      if (closeBtn) closeBtn.addEventListener('click', function () { closeModal(false); });

      var footerSplitBtnEl = document.getElementById('handover-pdf-split-btn');
      if (footerSplitBtnEl) {
        footerSplitBtnEl.addEventListener('click', function () {
          state.pdfVisibility.splitPickupsAndReturns = !state.pdfVisibility.splitPickupsAndReturns;
          if (state.pdfVisibility.splitPickupsAndReturns && !state.pdfVisibility.includeTodayMovements) {
            state.pdfVisibility.includeTodayMovements = true;
          }
          persistPdfVisibility(state.pdfVisibility);
          syncVisibilityUi();
          if (state.activeTab === 'today') {
            updateDynamicSections();
          }
        });
      }

      var refreshBtn = document.getElementById('handover-refresh-btn');
      if (refreshBtn) {
        refreshBtn.addEventListener('click', function () {
          reloadData(true);
        });
      }

      var presetEl = document.getElementById('handover-preset');
      var customDatesEl = document.getElementById('handover-custom-dates');
      var fromEl = document.getElementById('handover-from');
      var toEl = document.getElementById('handover-to');

      if (presetEl) {
        presetEl.addEventListener('change', function () {
          state.preset = presetEl.value || '8h';
          if (customDatesEl) customDatesEl.classList.toggle('hidden', state.preset !== 'custom');
          updateDynamicSections();
        });
      }
      if (fromEl) {
        fromEl.addEventListener('change', function () {
          state.dateFrom = fromEl.value;
          if (state.preset === 'custom') updateDynamicSections();
        });
      }
      if (toEl) {
        toEl.addEventListener('change', function () {
          state.dateTo = toEl.value;
          if (state.preset === 'custom') updateDynamicSections();
        });
      }

      var timeFromEl = document.getElementById('handover-time-from');
      var timeToEl = document.getElementById('handover-time-to');
      var clearTimeBtn = document.getElementById('handover-clear-time-btn');
      if (timeFromEl) {
        timeFromEl.addEventListener('change', function () {
          state.timeFrom = timeFromEl.value || '';
          updateDynamicSections();
        });
      }
      if (timeToEl) {
        timeToEl.addEventListener('change', function () {
          state.timeTo = timeToEl.value || '';
          updateDynamicSections();
        });
      }
      if (clearTimeBtn) {
        clearTimeBtn.addEventListener('click', function () {
          state.timeFrom = '';
          state.timeTo = '';
          if (timeFromEl) timeFromEl.value = '';
          if (timeToEl) timeToEl.value = '';
          updateDynamicSections();
        });
      }

      var staffEl = document.getElementById('handover-staff');
      if (staffEl) {
        staffEl.addEventListener('input', function () {
          state.staffName = staffEl.value;
        });
      }

      var notesEl = document.getElementById('handover-notes');
      if (notesEl) {
        notesEl.addEventListener('input', function () {
          state.notes = notesEl.value;
          recomputeSummary();
        });
      }

      function setActiveTab(tabKey) {
        state.activeTab = tabKey;
        rootEl.querySelectorAll('[data-ho-tab]').forEach(function (b) {
          b.classList.toggle('is-active', b.getAttribute('data-ho-tab') === tabKey);
        });
        var bodyEl = rootEl.querySelector('#handover-tab-body');
        if (bodyEl) {
          bodyEl.innerHTML = renderActiveTabListHtml();
          bindRowHandlers(bodyEl);
        }
      }

      rootEl.querySelectorAll('[data-ho-tab]').forEach(function (b) {
        b.addEventListener('click', function () {
          setActiveTab(b.getAttribute('data-ho-tab'));
        });
      });

      rootEl.querySelectorAll('[data-ho-jump]').forEach(function (b) {
        b.addEventListener('click', function () {
          setActiveTab(b.getAttribute('data-ho-jump'));
        });
      });

      var pdfPanelEl = document.getElementById('rg-handover-pdfc');
      if (root.RGPdfControls && pdfPanelEl) {
        state.pdfCtrl = root.RGPdfControls.mount(pdfPanelEl, {
          lang: appCtx.lang || 'ar',
          scopeKey: 'handover',
          availableColumns: getHandoverAvailableColumns(),
          initialSettings: state.pdfSettings,
          contentStats: getContentStatsForSummary(s),
          onChange: function (nextSettings) {
            state.pdfSettings = nextSettings;
          }
        });
      }

      rootEl.querySelectorAll('.ho-vis-btn[data-vis-key]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var key = btn.getAttribute('data-vis-key');
          if (!key) return;
          state.pdfVisibility[key] = !state.pdfVisibility[key];
          if (key === 'splitPickupsAndReturns' && state.pdfVisibility.splitPickupsAndReturns && !state.pdfVisibility.includeTodayMovements) {
            state.pdfVisibility.includeTodayMovements = true;
          }
          persistPdfVisibility(state.pdfVisibility);
          syncVisibilityUi();
          if (key === 'splitPickupsAndReturns' && state.activeTab === 'today') {
            updateDynamicSections();
          }
        });
      });

      var presetAllBtn = document.getElementById('ho-vis-preset-all');
      if (presetAllBtn) {
        presetAllBtn.addEventListener('click', function () {
          var allVis = {};
          PDF_SECTION_TOGGLES.concat(PDF_DETAIL_TOGGLES).forEach(function (t) { allVis[t.key] = true; });
          state.pdfVisibility = (core && core.normalizeHandoverPdfVisibility)
            ? core.normalizeHandoverPdfVisibility(allVis, savedHo)
            : allVis;
          persistPdfVisibility(state.pdfVisibility);
          syncVisibilityUi();
        });
      }

      var presetEssentialBtn = document.getElementById('ho-vis-preset-essential');
      if (presetEssentialBtn) {
        presetEssentialBtn.addEventListener('click', function () {
          var ess = {
            includeSummaryKpis: true,
            includeTodayMovements: true,
            includePending: true,
            includeClosed: false,
            includeOpenProblems: true,
            includeExpiring24h: true,
            autoIncludeNotes: true,
            includeCustomerPhone: true,
            colCategory: true,
            colReservationNumber: true,
            colCustomerName: true,
            colCarName: false,
            colStatus: true,
            colPriority: true,
            colLastUpdate: true
          };
          state.pdfVisibility = (core && core.normalizeHandoverPdfVisibility)
            ? core.normalizeHandoverPdfVisibility(ess, savedHo)
            : ess;
          persistPdfVisibility(state.pdfVisibility);
          syncVisibilityUi();
        });
      }

      var presetDefaultBtn = document.getElementById('ho-vis-preset-default');
      if (presetDefaultBtn) {
        presetDefaultBtn.addEventListener('click', function () {
          try { localStorage.removeItem(HANDOVER_PDF_VIS_STORAGE_KEY); } catch (_e) {}
          state.pdfVisibility = (core && core.normalizeHandoverPdfVisibility)
            ? core.normalizeHandoverPdfVisibility({}, savedHo)
            : loadSavedPdfVisibility();
          syncVisibilityUi();
        });
      }

      syncVisibilityUi();
      bindRowHandlers(rootEl.querySelector('#handover-tab-body'));

      var previewBtn = document.getElementById('handover-pdf-preview-btn');
      if (previewBtn) {
        previewBtn.addEventListener('click', function () {
          if (!hasAnyVisiblePdfSection()) {
            if (appCtx.toast) appCtx.toast(isEn ? 'Select at least one section to include in PDF.' : 'يرجى تحديد قسم واحد على الأقل لإظهاره في ملف PDF.', true);
            return;
          }
          if (!root.RGReports || !root.RGReports.exportArabicPdfDocument) {
            if (appCtx.toast) appCtx.toast(isEn ? 'PDF generator is unavailable.' : 'وحدة تصدير PDF غير متاحة.', true);
            return;
          }
          var runPreview = async function () {
            try {
              var snapSettings = state.pdfCtrl ? state.pdfCtrl.getSettings() : state.pdfSettings;
              var previewInitCfg = buildHandoverPdfConfig(snapSettings);
              if (root.RGPdfPreview && typeof root.RGPdfPreview.open === 'function') {
                await root.RGPdfPreview.open({
                  title: isEn ? 'Shift Handover Report' : 'ملخص تسليم الوردية',
                  filename: previewInitCfg.filename,
                  scopeKey: 'handover',
                  availableColumns: getHandoverAvailableColumns(previewInitCfg.columns),
                  initialSettings: snapSettings,
                  getContentStats: function () {
                    recomputeSummary();
                    return getContentStatsForSummary(state.summary);
                  },
                  generatePdf: function (liveSettings, signal) {
                    var cfg = buildHandoverPdfConfig(liveSettings);
                    cfg.signal = signal;
                    cfg.previewOnly = true;
                    return root.RGReports.exportArabicPdfDocument(cfg);
                  },
                  onSettingsChange: function (nextSettings) {
                    state.pdfSettings = nextSettings;
                    if (state.pdfCtrl) state.pdfCtrl.setSettings(nextSettings, true);
                  },
                  onDownloadToast: function (meta) {
                    var kb = Math.max(1, Math.round((meta.sizeBytes || 0) / 1024));
                    if (appCtx.toast) {
                      appCtx.toast(isEn
                        ? ('Downloaded Handover PDF (' + meta.pages + ' pages · ' + kb + ' KB).')
                        : ('تم تحميل ملخص تسليم الوردية (' + meta.pages + ' صفحة · ' + kb + ' KB).'));
                    }
                  }
                });
              } else {
                var cfg = buildHandoverPdfConfig(snapSettings);
                var meta = await root.RGReports.exportArabicPdfDocument(cfg);
                var kb = Math.max(1, Math.round((meta.sizeBytes || 0) / 1024));
                if (appCtx.toast) appCtx.toast('تم تصدير ملخص تسليم الوردية (' + meta.pages + ' صفحة · ' + kb + ' KB).');
              }
            } catch (err) {
              if (err && err.name === 'AbortError') return;
              if (appCtx.toast) appCtx.toast((err && err.message) || (isEn ? 'Failed to generate Handover PDF.' : 'تعذر إنشاء ملف PDF لتسليم الوردية.'), true);
            }
          };
          if (appCtx.withActionLock) {
            appCtx.withActionLock(previewBtn, 'handover:previewPdf', runPreview);
          } else {
            runPreview();
          }
        });
      }

      var dlBtn = document.getElementById('handover-pdf-download-btn');
      if (dlBtn) {
        dlBtn.addEventListener('click', function () {
          if (!hasAnyVisiblePdfSection()) {
            if (appCtx.toast) appCtx.toast(isEn ? 'Select at least one section to include in PDF.' : 'يرجى تحديد قسم واحد على الأقل لإظهاره في ملف PDF.', true);
            return;
          }
          if (!root.RGReports || !root.RGReports.exportArabicPdfDocument) return;
          var runDl = async function () {
            try {
              var snapSettings = state.pdfCtrl ? state.pdfCtrl.getSettings() : state.pdfSettings;
              var cfg = buildHandoverPdfConfig(snapSettings);
              var meta = await root.RGReports.exportArabicPdfDocument(cfg);
              var kb = Math.max(1, Math.round((meta.sizeBytes || 0) / 1024));
              if (appCtx.toast) {
                appCtx.toast(isEn
                  ? ('Downloaded Handover PDF (' + meta.pages + ' pages · ' + kb + ' KB).')
                  : ('تم تحميل ملخص تسليم الوردية (' + meta.pages + ' صفحة · ' + kb + ' KB).'));
              }
            } catch (err) {
              if (appCtx.toast) appCtx.toast((err && err.message) || (isEn ? 'Failed to export Handover PDF.' : 'تعذر تصدير ملف PDF.'), true);
            }
          };
          if (appCtx.withActionLock) {
            appCtx.withActionLock(dlBtn, 'handover:downloadPdf', runDl);
          } else {
            runDl();
          }
        });
      }
    }

    async function reloadData(showToast) {
      try {
        var dsResp = await root.RGApi.callApi('getShiftHandoverDataset', {
          forceRefresh: Boolean(showToast),
          silentRefresh: true
        }).catch(function () { return null; });
        if (activeInstance !== state) return;
        if (dsResp && dsResp.success && dsResp.data && Array.isArray(dsResp.data.reservations)) {
          state.loading = false;
          state.dataset = {
            reservations: dsResp.data.reservations || [],
            problems: dsResp.data.problems || [],
            followUps: dsResp.data.followUps || [],
            employees: dsResp.data.employees || []
          };
          state.baselineStats = dsResp.data.baselineStats || null;
          updateDynamicSections();
          if (showToast && appCtx.toast) {
            appCtx.toast(isEn ? 'Shift handover data refreshed.' : 'تم تحديث بيانات تسليم الوردية.');
          }
          return;
        }
        var [resResp, prbResp, fuResp, empResp] = await Promise.all([
          root.RGApi.callApi('getReservations', { handoverMode: true, page: 1, pageSize: 2500, silentRefresh: true }),
          root.RGApi.callApi('getProblems', { silentRefresh: true }),
          root.RGApi.callApi('getTeamFollowUps', { silentRefresh: true }),
          root.RGApi.callApi('getEmployees', { silentRefresh: true })
        ]);
        if (activeInstance !== state) return;
        state.loading = false;
        state.dataset = {
          reservations: (resResp && resResp.success && resResp.data && resResp.data.items) || [],
          problems: (prbResp && prbResp.success && prbResp.data && prbResp.data.items) || [],
          followUps: (fuResp && fuResp.success && fuResp.data && fuResp.data.items) || [],
          employees: (empResp && empResp.success && empResp.data && empResp.data.items) || []
        };
        state.baselineStats = null;
        updateDynamicSections();
        if (showToast && appCtx.toast) {
          appCtx.toast(isEn ? 'Shift handover data refreshed.' : 'تم تحديث بيانات تسليم الوردية.');
        }
      } catch (_err) {
        if (activeInstance !== state) return;
        state.loading = false;
        updateDynamicSections();
      }
    }

    renderShell();
    await reloadData(false);
  }

  document.addEventListener('keydown', function (ev) {
    if (!activeInstance || ev.key !== 'Escape') return;
    if (root.RGApp) return; // app.js closeTopmostOverlay handles Escape cleanly for #rg-handover-root
    if (root.RGPdfPreview && root.RGPdfPreview.isOpen && root.RGPdfPreview.isOpen()) return;
    var modalRoot = document.getElementById('modal-root');
    if (modalRoot && modalRoot.children.length > 0) return;
    ev.preventDefault();
    closeModal(false);
  });

  root.RGHandover = {
    openHandoverModal: openHandoverModal,
    closeModal: closeModal
  };
})(window);
