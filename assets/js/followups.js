/**
 * RENTAL GATE CRM — My Follow-Ups (with Self-Unclaim & Quick Status) & Team Follow-Ups Views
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

  function fmtTime(val, ctx) {
    if (!val) return '';
    if (ctx && typeof ctx.formatTime === 'function') return ctx.formatTime(val);
    if (root.RGApp && typeof root.RGApp.formatTime === 'function') return root.RGApp.formatTime(val);
    if (root.RGCrmCore && root.RGCrmCore.formatTimePreference) {
      var tf = (root.RGApp && root.RGApp.getTimeFormat) ? root.RGApp.getTimeFormat() : '24h';
      return root.RGCrmCore.formatTimePreference(val, tf, (ctx && ctx.lang) || 'ar');
    }
    return String(val);
  }

  function statusClass(status) {
    if (['مؤكد', 'مقبول', 'تم الحجز', 'تم التسليم', 'تم الاستلام', 'تم التسليم من قبل السائق', 'تم الإرجاع', 'مدفوع', 'مدفوع عن طريق المحفظة', 'مدفوع بالمحفظة', 'معتمد إداريًا'].indexOf(status) !== -1) return 'status-success';
    if (['نشط الآن', 'قيد الانتظار', 'في الطريق', 'جديد', 'تم التمديد', 'تم التمديد تلقائيًا', 'تم تغيير الموقع', 'تم الإنشاء', 'ناشط', 'نشط', 'بدأ التنفيذ', 'قيد التنفيذ', 'جاهز للاستلام'].indexOf(status) !== -1) return 'status-info';
    if (['معلق', 'بانتظار الدفع', 'لم يتم الحجز'].indexOf(status) !== -1) return 'status-warning';
    if (['ملغي', 'تم الإلغاء', 'مرفوض', 'غير مدفوع'].indexOf(status) !== -1) return 'status-danger';
    return 'status-neutral';
  }

  function formatCarNameDisplay(name) {
    var s = String(name || '').trim();
    if (!s) return '-';
    return s.replace(/\s*[-–—]+\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();
  }

  function formatDateOnly(val) {
    if (!val) return '-';
    if (root.RGCrmCore && root.RGCrmCore.formatDisplayDate) {
      return root.RGCrmCore.formatDisplayDate(val) || '-';
    }
    return String(val).substring(0, 10);
  }

  function activeTimeFormat() {
    return (root.RGApp && typeof root.RGApp.getTimeFormat === 'function') ? root.RGApp.getTimeFormat() : '24h';
  }

  function activeTimezoneMode() {
    return (root.RGApp && typeof root.RGApp.getTimezoneMode === 'function') ? root.RGApp.getTimezoneMode() : 'both';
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

  function renderBookingTimezoneHtml(dateStr, timeStr, options) {
    var opts = (options && typeof options === 'object') ? options : {};
    var lang = document.documentElement.getAttribute('lang') === 'en' ? 'en' : 'ar';
    var coreMod = root.RGCrmCore;
    if (coreMod && typeof coreMod.buildBookingTimezoneDisplay === 'function') {
      var info = coreMod.buildBookingTimezoneDisplay(dateStr, timeStr, {
        lang: lang,
        timeFormat: activeTimeFormat(),
        timezoneMode: opts.timezoneMode || activeTimezoneMode(),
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
    var tTxt = timeStr ? String(timeStr) : '';
    if (opts.timeOnly) return tTxt ? '<span class="mono tabular-nums" dir="ltr">' + esc(tTxt) + '</span>' : '';
    return '<span class="mono tabular-nums" dir="ltr">' + esc([dTxt, tTxt].filter(Boolean).join(' · ') || '-') + '</span>';
  }

  async function renderMyFollowUps(container, ctx) {
    var t = ctx.t;
    var isEn = ctx.lang === 'en';
    var fuState = ctx.state.myFollowUps || {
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
    };
    if (!fuState.displayMode) fuState.displayMode = 'table';
    if (!fuState.categoryFilter) fuState.categoryFilter = 'all';
    if (!fuState.createdFilterMode) fuState.createdFilterMode = 'all';
    if (fuState.createdSearch === undefined) fuState.createdSearch = '';
    if (fuState.createdCompany === undefined) fuState.createdCompany = '';
    if (fuState.createdBranch === undefined) fuState.createdBranch = '';
    if (!fuState.createdDateField) fuState.createdDateField = 'created_at';
    if (fuState.createdDateFrom === undefined) fuState.createdDateFrom = '';
    if (fuState.createdDateTo === undefined) fuState.createdDateTo = '';
    if (fuState.createdEmployeeId === undefined) fuState.createdEmployeeId = '';
    if (fuState.createdSortBy === undefined) fuState.createdSortBy = '';
    if (!fuState.createdSortDir) fuState.createdSortDir = 'desc';
    fuState.createdPage = Math.max(1, Number(fuState.createdPage || 1));
    ctx.state.myFollowUps = fuState;
    if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();

    var empState = (root.RGApp && root.RGApp.getEmployeesState) ? root.RGApp.getEmployeesState() : null;
    var hasPreloadedEmps = Boolean(empState && empState.loaded && Array.isArray(empState.items) && empState.items.length > 0);
    var [res, empRes] = await Promise.all([
      root.RGApi.callApi('getMyFollowUps', { abortKey: 'fu:my' }),
      hasPreloadedEmps ? Promise.resolve({ success: true, data: { items: empState.items } }) : root.RGApi.callApi('getEmployees', {})
    ]);
    if (res && res.aborted) return;
    if (!res || !res.success) {
      container.innerHTML =
        '<div class="surface-card">' +
          '<div class="section-header"><div><h2 class="section-title">' + t('nav_my_followups') + '</h2></div></div>' +
          '<div class="rg-error-banner" role="alert">' +
            '<div class="rg-error-banner-body">' +
              '<div class="rg-error-banner-title">' + (isEn ? 'Failed to load My Follow-Ups' : 'تعذر تحميل متابعاتي') + '</div>' +
              '<div class="rg-error-banner-msg">' + esc((res && res.message) || 'تعذر تحميل البيانات.') + '</div>' +
            '</div>' +
            '<button type="button" class="btn btn-sm btn-primary" id="myfu-retry-btn">' + (isEn ? 'Retry' : 'إعادة المحاولة') + '</button>' +
          '</div>' +
        '</div>';
      var myfuRetry = document.getElementById('myfu-retry-btn');
      if (myfuRetry) myfuRetry.addEventListener('click', function () { renderMyFollowUps(container, ctx); });
      return;
    }

    var core = root.RGCrmCore || {};
    var currentUser = root.RGAuth.getUser() || {};
    var currentEmpId = currentUser.id || '';
    var canEditAnyFollowUp = Boolean(core.canUserPerform && core.canUserPerform(currentUser, 'edit_any_followup'));
    var canViewCreatedPickupTab = !core.canUserViewSubSection || core.canUserViewSubSection(currentUser, 'sub_view_myfu_created');
    var canViewMentionsTab = !core.canUserViewSubSection || core.canUserViewSubSection(currentUser, 'sub_view_myfu_mentions');
    var canViewFuHistory = !core.canUserViewSubSection || core.canUserViewSubSection(currentUser, 'sub_view_myfu_history');
    var canExportPdf = !core.canUserUseActionButton || core.canUserUseActionButton(currentUser, 'act_export_pdf');
    var canExportExcel = !core.canUserUseActionButton || core.canUserUseActionButton(currentUser, 'act_export_excel');
    var canClaimCreatedBtn = !core.canUserUseActionButton || core.canUserUseActionButton(currentUser, 'act_claim_reservation');
    var canSyncCreatedBtn = Boolean(
      currentUser &&
      core &&
      (!core.canUserPerform || core.canUserPerform(currentUser, 'pull_reservations') || core.canUserPerform(currentUser, 'sync_data')) &&
      (!core.canUserUseActionButton || core.canUserUseActionButton(currentUser, 'act_pull_reservations'))
    );
    if (['assigned', 'created', 'mentions'].indexOf(fuState.tab) === -1) {
      fuState.tab = 'assigned';
    }
    if (!canViewMentionsTab && fuState.tab === 'mentions') {
      fuState.tab = 'assigned';
      if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
    }
    if (!canViewCreatedPickupTab && fuState.tab === 'created') {
      fuState.tab = 'assigned';
      if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
    }
    var employees = (empRes.success && empRes.data && empRes.data.items) || [];
    var assigned = [];
    var followUps = [];
    var mentionFollowUps = [];
    var maxPins = core.MAX_PINNED_CRITICAL_RESERVATIONS || 3;
    var pinnedIds = [];
    var assignedById = {};
    var pinnedReservations = [];
    var activeMyFuSeq = 0;
    var myfuKanbanHandle = null;
    var createdQueueCount = 0;
    var createdQueuePayload = null;
    var createdQueueLoading = false;
    var createdQueueError = '';
    var createdQueueSeq = 0;
    var createdQueueDebounceTimer = null;
    var createdAdvOpen = false;
    var createdSyncing = false;
    var expandedCreatedNoteResId = '';

    function resolveCardCategory(r) {
      if (r && r.cardCategory && r.cardCategory.key && r.cardCategory.labelAr) {
        return r.cardCategory;
      }
      if (core && typeof core.classifyFollowUpCard === 'function') {
        return core.classifyFollowUpCard(r, {});
      }
      return {
        key: 'reservation_followup',
        labelAr: 'متابعة حجز',
        labelEn: 'Booking Follow-up',
        tone: 'cat-reservation',
        reason: 'source_default'
      };
    }

    function renderCategoryBadgeHtml(r) {
      var cat = resolveCardCategory(r);
      var lbl = isEn ? (cat.labelEn || cat.labelAr) : cat.labelAr;
      return '<span class="rg-cat-badge ' + esc(cat.tone || 'cat-reservation') + '" data-card-category="' + esc(cat.key) + '">' + esc(lbl) + '</span>';
    }

    function renderPriorityBadgeHtml(r) {
      var p = String((r && r.priority) || '').trim();
      if (!p || p === 'عادي') return '';
      var cls = (p === 'عاجل' || p === 'مرتفع') ? 'status-danger' : 'status-warning';
      return '<span class="status-tag ' + cls + '">' + esc(p) + '</span>';
    }

    var assignedTotal = 0;
    var followUpsTotal = 0;
    var mentionsTotal = 0;
    var myFuPageSize = 20;
    fuState.assignedPage = Math.max(1, Number(fuState.assignedPage || 1));
    fuState.mentionsPage = Math.max(1, Number(fuState.mentionsPage || 1));
    fuState.historyPage = Math.max(1, Number(fuState.historyPage || 1));

    function syncMyFuData(data) {
      var d = data || {};
      assigned = (d.assignedReservations || []).map(function (r) {
        if (!r || typeof r !== 'object') return r;
        var cat = resolveCardCategory(r);
        return Object.assign({}, r, { cardCategory: cat });
      });
      followUps = d.followUps || [];
      mentionFollowUps = canViewMentionsTab
        ? (Array.isArray(d.mentionFollowUps)
          ? d.mentionFollowUps
          : (core.filterMentionFollowUps ? core.filterMentionFollowUps(followUps, currentUser, employees) : []))
        : [];
      assignedTotal = Number(d.assignedTotal != null ? d.assignedTotal : assigned.length);
      followUpsTotal = Number(d.followUpsTotal != null ? d.followUpsTotal : followUps.length);
      mentionsTotal = Number(d.mentionsTotal != null ? d.mentionsTotal : mentionFollowUps.length);
      if (d.createdQueueCount != null) {
        createdQueueCount = Number(d.createdQueueCount || 0);
      }
      pinnedIds = Array.isArray(d.pinnedCriticalIds) ? d.pinnedCriticalIds.slice(0, maxPins) : [];
      assignedById = {};
      assigned.forEach(function (r) {
        if (r && r.id) assignedById[r.id] = r;
      });
      pinnedReservations = pinnedIds.map(function (id) { return assignedById[id]; }).filter(Boolean);
    }

    function renderSimplePaginationHtml(targetKey, curPage, totalCount, pageSize) {
      var tp = Math.max(1, Math.ceil(totalCount / pageSize));
      if (tp <= 1) return '';
      return '<div class="pagination-bar" style="margin-top:8px;">' +
        '<span class="meta-inline">' + (isEn ? 'Page ' : 'صفحة ') + curPage + (isEn ? ' of ' : ' من ') + tp + '</span>' +
        '<div style="display:flex;gap:8px;">' +
          '<button type="button" class="btn btn-sm" data-myfu-page-target="' + esc(targetKey) + '" data-myfu-page-dir="prev"' + (curPage <= 1 ? ' disabled' : '') + '>' + (isEn ? 'Previous' : 'السابق') + '</button>' +
          '<button type="button" class="btn btn-sm" data-myfu-page-target="' + esc(targetKey) + '" data-myfu-page-dir="next"' + (curPage >= tp ? ' disabled' : '') + '>' + (isEn ? 'Next' : 'التالي') + '</button>' +
        '</div>' +
      '</div>';
    }

    syncMyFuData(res.data);

    function renderDirectCallBtn(r) {
      if (!r || typeof r !== 'object') return '';
      var phone = r.customerPhone;
      var href = core.formatDirectCallTelHref ? core.formatDirectCallTelHref(phone, '9') : '';
      if (!href) return '';
      var disp = core.formatDirectCallDisplayNumber ? core.formatDirectCallDisplayNumber(phone, '9') : href.replace(/^tel:/, '');
      return '<a class="btn btn-sm rg-tel-btn" href="' + esc(href) + '" title="' + esc(disp) + '"' +
        ' data-call-res-id="' + esc(r.id || '') + '"' +
        ' data-call-res-num="' + esc(r.reservationNumber || '') + '"' +
        ' data-call-customer="' + esc(r.customerName || '') + '"' +
        ' data-call-phone="' + esc(phone || '') + '"' +
        ' data-call-status="' + esc(r.internalStatus || '') + '">' +
        '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg> ' + (isEn ? 'Call 9' : 'اتصال 9') +
      '</a>';
    }

    function renderSharedBadge(r) {
      if (!core.computeSharedAssignmentInfo) return '';
      var info = core.computeSharedAssignmentInfo(r.assignedEmployeeIds, r.assignedEmployeeNames, currentEmpId, ctx.lang);
      return '<span class="rg-shared-badge is-' + esc(info.status) + '" title="' + esc((r.assignedEmployeeNames || []).join('، ')) + '">' + esc(info.badge) + '</span>';
    }

    function renderPinnedStripHtml() {
      return '<div class="rg-pinned-critical-strip" id="myfu-pinned-strip">' +
        '<div class="rg-pinned-critical-head">' +
          '<div>' +
            '<strong>' + (isEn ? 'Pinned Critical Bookings' : 'الحجوزات الحرجة المثبتة أعلى القائمة') + '</strong>' +
            '<span class="rg-attempt-badge tabular-nums" style="margin-inline-start:8px;">' + pinnedReservations.length + ' / ' + maxPins + '</span>' +
          '</div>' +
          '<span style="font-size:12px;color:var(--text-muted);">' +
            (isEn ? 'Pin up to 3 urgent bookings for immediate follow-up' : 'يمكنك تثبيت حتى 3 حجوزات حرجة لسرعة الوصول والمتابعة') +
          '</span>' +
        '</div>' +
        (pinnedReservations.length === 0
          ? '<div class="rg-empty-state is-compact">' +
              '<p class="rg-empty-desc">' + (isEn ? 'No pinned critical bookings yet — click the Pin button on any booking row below.' : 'لا توجد حجوزات حرجة مثبتة حاليًا — اضغط زر «تثبيت حرج» في أي صف أدناه.') + '</p>' +
            '</div>'
          : '<div class="rg-pinned-critical-grid">' + pinnedReservations.map(function (r) {
              var noAnsCount = Number(r.noAnswerCount || 0);
              return '<article class="rg-pinned-critical-card" data-res-id="' + esc(r.id) + '">' +
                '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
                  '<button type="button" class="btn-link-inline mono myfu-open" dir="ltr" data-id="' + esc(r.id) + '">' + esc(r.reservationNumber) + '</button>' +
                  '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
                    '<span class="status-tag ' + statusClass(r.internalStatus) + '">' + esc(r.internalStatus) + '</span>' +
                    '<button type="button" class="btn btn-sm rg-pin-btn is-pinned myfu-pin-toggle" data-id="' + esc(r.id) + '" title="' + (isEn ? 'Unpin' : 'إلغاء التثبيت') + '"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/></svg> ' + (isEn ? 'Unpin' : 'إلغاء التثبيت') + '</button>' +
                  '</div>' +
                '</div>' +
                '<div style="font-weight:700;font-size:13.5px;"><button type="button" class="rg-customer-link" data-cust-id="' + esc(r.customerId || '') + '" data-res-id="' + esc(r.id) + '" data-phone="' + esc(r.customerPhone || '') + '">' + esc(r.customerName) + '</button> · <span class="mono cell-phone" dir="ltr" style="font-size:12px;">' + esc(r.customerPhone) + '</span></div>' +
                '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--text-muted);">' +
                  '<span>' + esc(r.carName) + ' (' + esc(r.companyName) + ')</span>' +
                  renderSharedBadge(r) +
                '</div>' +
                '<div class="cell-clamp-2" style="font-size:12px;color:var(--text-secondary);">' + esc(r.lastUpdateText || '-') + '</div>' +
                '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:auto;">' +
                  '<button type="button" class="btn btn-sm btn-primary myfu-open" data-id="' + esc(r.id) + '">' + (isEn ? 'Details' : 'التفاصيل') + '</button>' +
                  renderDirectCallBtn(r) +
                  '<button type="button" class="btn btn-sm rg-no-answer-btn myfu-no-answer" data-id="' + esc(r.id) + '">' +
                    (isEn ? 'No Answer' : 'لم يرد') + ' <span class="rg-attempt-badge tabular-nums">' + noAnsCount + '</span>' +
                  '</button>' +
                '</div>' +
              '</article>';
            }).join('') + '</div>') +
      '</div>';
    }

    function renderCategoryFilterBarHtml() {
      var cats = Array.isArray(core.FOLLOWUP_CARD_CATEGORIES) ? core.FOLLOWUP_CARD_CATEGORIES : [];
      if (!cats.length || assigned.length === 0) return '';
      var counts = { all: assigned.length };
      assigned.forEach(function (r) {
        var k = resolveCardCategory(r).key;
        counts[k] = (counts[k] || 0) + 1;
      });
      return '<div class="rg-fu-cat-filter-bar" id="myfu-cat-filter-bar" role="region" aria-label="' + (isEn ? 'Card Category Filter' : 'تصفية حسب نوع المتابعة') + '">' +
        '<div class="rg-fu-cat-filter-label">' + (isEn ? 'Category:' : 'تصنيف البطاقة:') + '</div>' +
        '<div class="rg-fu-cat-filter-items">' +
          '<button type="button" class="rg-fu-cat-filter-btn' + (fuState.categoryFilter === 'all' ? ' active' : '') + '" data-fu-cat="all">' +
            (isEn ? 'All' : 'الكل') + ' <span class="tabular-nums">(' + counts.all + ')</span>' +
          '</button>' +
          cats.map(function (cat) {
            var c = counts[cat.key] || 0;
            var label = isEn ? cat.labelEn : cat.labelAr;
            return '<button type="button" class="rg-fu-cat-filter-btn ' + esc(cat.tone) + (fuState.categoryFilter === cat.key ? ' active' : '') + (c === 0 ? ' is-empty' : '') + '" data-fu-cat="' + esc(cat.key) + '">' +
              esc(label) + ' <span class="tabular-nums">(' + c + ')</span>' +
            '</button>';
          }).join('') +
        '</div>' +
      '</div>';
    }

    function renderAssignedKanbanHtml(list) {
      var cols = [
        { key: 'new', targetStatus: 'جديد', shortLabel: isEn ? 'New' : 'جديد', title: isEn ? 'New / Pending' : 'جديد / قيد الانتظار', tone: 'status-info', match: function (st) { return !st || st === 'جديد' || st === 'قيد الانتظار' || st === 'معلق' || st === 'تم الإنشاء'; } },
        { key: 'no_answer', targetStatus: 'لم يتم الحجز', shortLabel: isEn ? 'Follow-up' : 'متابعة', title: isEn ? 'Follow-up / Pending Booking' : 'متابعة / لم يتم الحجز', tone: 'status-warning', match: function (st) { return st === 'تم التواصل' || st === 'لم يرد' || st === 'بانتظار رد العميل' || st === 'لم يتم الحجز' || st === 'بانتظار الدفع'; } },
        { key: 'active', targetStatus: 'تم الحجز', shortLabel: isEn ? 'Booked' : 'تم الحجز', title: isEn ? 'Booked / Active' : 'تم الحجز / جاري التشغيل', tone: 'status-success', match: function (st) { return st === 'مؤكد' || st === 'مقبول' || st === 'تم الحجز' || st === 'تم التسليم' || st === 'نشط الآن' || st === 'تم التمديد'; } },
        { key: 'other', targetStatus: 'تم الاستلام', shortLabel: isEn ? 'Closed' : 'تم الاستلام', title: isEn ? 'Received / Closed' : 'تم الاستلام / منتهي', tone: 'status-neutral', match: function () { return true; } }
      ];
      var buckets = { new: [], no_answer: [], active: [], other: [] };
      (list || []).forEach(function (r) {
        var key = core.resolveFollowUpKanbanBucketKey
          ? core.resolveFollowUpKanbanBucketKey(r)
          : (function () {
              var st = String(r.internalStatus || r.originalStatusAr || '').trim();
              if (cols[0].match(st)) return 'new';
              if (cols[1].match(st)) return 'no_answer';
              if (cols[2].match(st)) return 'active';
              return 'other';
            }());
        (buckets[key] || buckets.other).push(r);
      });
      return '<div class="rg-kanban-board rg-stagger-in" data-kanban-board="myfu">' +
        cols.map(function (col) {
          var rawCards = buckets[col.key] || [];
          var cards = core && typeof core.sortKanbanCardsBySavedOrder === 'function'
            ? core.sortKanbanCardsBySavedOrder(rawCards, {})
            : rawCards.slice().sort(function (a, b) {
                var pa = Number(a && a.kanbanPosition ? a.kanbanPosition : 1000000);
                var pb = Number(b && b.kanbanPosition ? b.kanbanPosition : 1000000);
                return pa - pb;
              });
          return '<section class="rg-kanban-col" data-col-key="' + esc(col.key) + '" data-target-status="' + esc(col.targetStatus) + '">' +
            '<header class="rg-kanban-col-head">' +
              '<span class="rg-kanban-col-title"><span class="status-tag ' + col.tone + '">' + esc(col.title) + '</span></span>' +
              '<span class="rg-kanban-col-count" data-col-count="' + esc(col.key) + '">' + cards.length + '</span>' +
            '</header>' +
            '<div class="rg-kanban-list">' +
              (cards.length === 0
                ? '<div class="rg-empty-state is-compact"><p class="rg-empty-desc">' + (isEn ? 'Drop booking here or use card controls' : 'اسحب الحجز هنا أو استخدم أزرار النقل') + '</p></div>'
                : cards.map(function (r) {
                    var noAnsCount = Number(r.noAnswerCount || 0);
                    var initials = String(r.customerName || 'ع').trim().charAt(0) || 'ع';
                    var isInactiveCard = Boolean(core.isInactiveReservation && core.isInactiveReservation(r));
                    var curStatus = String(r.internalStatus || 'جديد');
                    var catObj = resolveCardCategory(r);
                    var movePills = isInactiveCard ? '' : cols.filter(function (c) { return c.key !== col.key; }).map(function (c) {
                      return '<button type="button" class="rg-kanban-move-btn myfu-kanban-move" data-id="' + esc(r.id) + '" data-target-status="' + esc(c.targetStatus) + '" title="' + esc((isEn ? 'Move to ' : 'نقل إلى ') + c.title) + '">' + esc(c.shortLabel) + '</button>';
                    }).join('');
                    return '<article class="rg-kanban-card" data-myfu-row="' + esc(r.id) + '" data-kanban-id="' + esc(r.id) + '" data-kanban-status="' + esc(curStatus) + '" data-card-type="' + esc(catObj.key) + '" data-dnd-disabled="' + (isInactiveCard ? 'true' : 'false') + '">' +
                      '<div class="rg-kanban-card-top">' +
                        '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
                          (!isInactiveCard ? '<span class="rg-drag-handle" title="' + (isEn ? 'Drag card' : 'سحب البطاقة') + '" aria-hidden="true">⋮⋮</span>' : '') +
                          '<button type="button" class="rg-kanban-card-id btn-link-inline myfu-open" dir="ltr" data-id="' + esc(r.id) + '">' + esc(r.reservationNumber) + '</button>' +
                          renderCategoryBadgeHtml(r) +
                        '</div>' +
                        '<div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;">' +
                          renderPriorityBadgeHtml(r) +
                          '<span class="status-tag ' + statusClass(r.internalStatus) + '">' + esc(r.internalStatus || 'جديد') + '</span>' +
                        '</div>' +
                      '</div>' +
                      '<div style="display:flex;align-items:center;gap:8px;">' +
                        '<span class="rg-avatar-xs">' + esc(initials) + '</span>' +
                        '<div style="min-width:0;">' +
                          '<div class="rg-kanban-card-title"><button type="button" class="rg-customer-link" data-cust-id="' + esc(r.customerId || '') + '" data-res-id="' + esc(r.id) + '" data-phone="' + esc(r.customerPhone || '') + '">' + esc(r.customerName) + '</button></div>' +
                          '<div class="mono text-[11px]" style="color:var(--text-muted);" dir="ltr">' + esc(r.customerPhone || '-') + '</div>' +
                        '</div>' +
                      '</div>' +
                      '<p class="rg-kanban-card-desc">' + esc(r.companyName || '') + ' · ' + esc(r.carName || '') + (r.lastUpdateText ? (' — ' + esc(r.lastUpdateText)) : '') + '</p>' +
                      (movePills ? ('<div class="rg-kanban-move-row"><span style="font-size:10.5px;color:var(--text-muted);">' + (isEn ? 'Move:' : 'نقل:') + '</span><div class="rg-kanban-move-pills">' + movePills + '</div></div>') : '') +
                      '<div class="rg-kanban-card-foot">' +
                        '<button type="button" class="btn btn-sm btn-primary myfu-open" data-id="' + esc(r.id) + '">' + (isEn ? 'Open' : 'تفاصيل') + '</button>' +
                        '<div style="display:flex;align-items:center;gap:5px;">' +
                          renderDirectCallBtn(r) +
                          '<button type="button" class="btn btn-sm rg-no-answer-btn myfu-no-answer" data-id="' + esc(r.id) + '">' +
                            (isEn ? 'No Ans' : 'لم يرد') + ' <span class="rg-attempt-badge tabular-nums">' + noAnsCount + '</span>' +
                          '</button>' +
                        '</div>' +
                      '</div>' +
                    '</article>';
                  }).join('')) +
            '</div>' +
          '</section>';
        }).join('') +
      '</div>';
    }

    function renderAssignedTabHtml() {
      var filteredAssigned = (fuState.categoryFilter && fuState.categoryFilter !== 'all')
        ? assigned.filter(function (r) { return resolveCardCategory(r).key === fuState.categoryFilter; })
        : assigned;
      var kanbanPageSize = fuState.displayMode === 'kanban' ? Math.max(myFuPageSize, 60) : myFuPageSize;
      var aTotalPages = Math.max(1, Math.ceil(filteredAssigned.length / kanbanPageSize));
      fuState.assignedPage = Math.min(aTotalPages, Math.max(1, fuState.assignedPage));
      var aStart = (fuState.assignedPage - 1) * kanbanPageSize;
      var assignedPageItems = filteredAssigned.slice(aStart, aStart + kanbanPageSize);
      return renderPinnedStripHtml() +
        renderCategoryFilterBarHtml() +
        (filteredAssigned.length === 0
          ? '<div class="rg-empty-state">' +
              '<div class="rg-empty-icon"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg></div>' +
              '<h4 class="rg-empty-title">' + (assigned.length === 0 ? 'لا توجد حجوزات مستلمة في قائمتك حاليًا' : 'لا توجد بطاقات مطابقة للتصنيف المحدد') + '</h4>' +
              '<p class="rg-empty-desc">' + (assigned.length === 0 ? 'يمكنك استلام أي حجز مباشرة من جدول الحجوزات لمتابعته والتواصل مع العميل من هنا.' : 'جرّب اختيار «الكل» لعرض جميع الحجوزات المستلمة بتصنيفاتها.') + '</p>' +
            '</div>'
          : (fuState.displayMode === 'kanban'
              ? renderAssignedKanbanHtml(assignedPageItems)
              : '<div class="table-wrap"><table class="data-table"><thead><tr>' +
                  '<th>رقم الحجز والتصنيف</th><th>العميل والمشاركة</th><th>الجوال والاتصال</th><th>الشركة والسيارة</th><th>الحالة الداخلية</th><th>آخر تحديث</th><th>إجراءات</th>' +
                '</tr></thead><tbody>' +
                  assignedPageItems.map(function (r) {
                    var isPinned = pinnedIds.indexOf(r.id) !== -1;
                    var noAnsCount = Number(r.noAnswerCount || 0);
                    var atPinCap = !isPinned && pinnedIds.length >= maxPins;
                    return '<tr data-myfu-row="' + esc(r.id) + '">' +
                      '<td class="mono" style="white-space:nowrap;">' +
                        '<div><strong dir="ltr">' + esc(r.reservationNumber) + '</strong></div>' +
                        '<div style="margin-top:4px;display:flex;gap:4px;flex-wrap:wrap;">' + renderCategoryBadgeHtml(r) + renderPriorityBadgeHtml(r) + '</div>' +
                        (r.pinnedNote ? '<div class="cell-sub" style="color:var(--brand-primary);font-weight:700;display:inline-flex;align-items:center;gap:4px;margin-top:3px;"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/></svg> ملاحظة مثبتة</div>' : '') +
                      '</td>' +
                      '<td>' +
                        '<div class="cell-primary"><button type="button" class="rg-customer-link" data-cust-id="' + esc(r.customerId || '') + '" data-res-id="' + esc(r.id) + '" data-phone="' + esc(r.customerPhone || '') + '">' + esc(r.customerName) + '</button></div>' +
                        '<div class="cell-badges">' + renderSharedBadge(r) + '</div>' +
                      '</td>' +
                      '<td class="mono">' +
                        '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
                          '<span class="cell-phone" dir="ltr">' + esc(r.customerPhone) + '</span>' +
                          renderDirectCallBtn(r) +
                        '</div>' +
                      '</td>' +
                      '<td>' +
                        '<div class="cell-primary">' + esc(r.companyName) + '</div>' +
                        '<div class="cell-sub">' + esc(r.carName) + '</div>' +
                      '</td>' +
                      '<td>' +
                        ((core.isInactiveReservation && core.isInactiveReservation(r))
                          ? ('<span class="status-tag status-danger">' + esc(r.internalStatus || r.originalStatusAr || '-') + '</span>')
                          : ('<select class="quick-status-select myfu-quick-status" data-id="' + esc(r.id) + '" aria-label="تحديث حالة ' + esc(r.reservationNumber) + '">' +
                              (core.getWorkflowStatusOptions ? core.getWorkflowStatusOptions(r.internalStatus) : (core.MANUAL_WORKFLOW_STATUS_OPTIONS || core.FOLLOWUP_STATUSES)).map(function (s) {
                                return '<option value="' + esc(s) + '"' + (r.internalStatus === s ? ' selected' : '') + '>' + esc(s) + '</option>';
                              }).join('') +
                            '</select>')) +
                      '</td>' +
                      '<td class="myfu-last-update-cell"><div class="cell-clamp-2" title="' + esc(r.lastUpdateText || '') + '">' + esc(r.lastUpdateText || '-') + '</div></td>' +
                      '<td class="table-actions-cell"><div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
                        '<button type="button" class="btn btn-sm btn-primary myfu-open" data-id="' + esc(r.id) + '">متابعة / تفاصيل</button>' +
                        '<button type="button" class="btn btn-sm rg-no-answer-btn myfu-no-answer" data-id="' + esc(r.id) + '" title="' + (isEn ? 'Log No Answer & increment counter' : 'تسجيل لم يرد ورفع العداد') + '">' +
                          (isEn ? 'No Answer' : 'لم يرد') + ' <span class="rg-attempt-badge tabular-nums">' + noAnsCount + '</span>' +
                        '</button>' +
                        '<button type="button" class="btn btn-sm rg-pin-btn myfu-pin-toggle' + (isPinned ? ' is-pinned' : '') + '" data-id="' + esc(r.id) + '"' + (atPinCap ? ' data-cap-reached="true"' : '') + '>' +
                          '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/></svg> ' +
                          (isPinned ? (isEn ? 'Pinned' : 'مثبت') : (isEn ? 'Pin' : 'تثبيت حرج')) +
                        '</button>' +
                        '<button type="button" class="btn btn-sm btn-danger myfu-unclaim" data-id="' + esc(r.id) + '">إلغاء الاستلام</button>' +
                      '</div></td>' +
                    '</tr>';
                  }).join('') +
                '</tbody></table></div>')) +
        (core && typeof core.renderResultsCounterHtml === 'function'
          ? core.renderResultsCounterHtml({
              id: 'myfu-assigned-counter',
              total: filteredAssigned.length,
              displayedCount: assignedPageItems.length,
              page: fuState.assignedPage,
              pageSize: kanbanPageSize,
              isFiltered: fuState.categoryFilter !== 'all',
              lang: ctx && ctx.lang,
              entityLabelAr: 'حجز',
              entityLabelEn: 'bookings'
            })
          : '') +
        renderSimplePaginationHtml('assigned', fuState.assignedPage, filteredAssigned.length, kanbanPageSize);
    }

    function renderMentionsTabHtml() {
      if (mentionFollowUps.length === 0) {
        return '<div class="rg-empty-state" id="myfu-mentions-empty">' +
          '<div class="rg-empty-icon"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94"/></svg></div>' +
          '<h4 class="rg-empty-title">' + (isEn ? 'No @mentions yet' : 'لا توجد إشارات @mention موجهة إليك حاليًا') + '</h4>' +
          '<p class="rg-empty-desc">' + (isEn ? 'Follow-ups mentioning you via @mention will appear here.' : 'عندما يشير إليك أحد الزملاء باستخدام @ داخل أي متابعة ستظهر هنا فوراً.') + '</p>' +
        '</div>';
      }
      var mTotalPages = Math.max(1, Math.ceil(mentionFollowUps.length / myFuPageSize));
      fuState.mentionsPage = Math.min(mTotalPages, Math.max(1, fuState.mentionsPage));
      var mStart = (fuState.mentionsPage - 1) * myFuPageSize;
      var mentionsPageItems = mentionFollowUps.slice(mStart, mStart + myFuPageSize);
      return '<div class="timeline-list" id="myfu-mentions-list">' + mentionsPageItems.map(function (f) {
        var canDeleteThisFu = Boolean(canEditAnyFollowUp || (f.employeeId && f.employeeId === currentEmpId));
        return '<div class="timeline-item rg-mention-fu-item">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">' +
            '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
              '<button type="button" class="btn-link-inline mono myfu-open" data-id="' + esc(f.reservationId) + '"><span dir="ltr">' + esc(f.reservationNumber || f.reservationId) + '</span> — ' + esc(f.customerName || '-') + '</button>' +
              '<span class="status-tag status-info">@Mention</span>' +
              '<span style="font-size:12px;color:var(--text-muted);">' + (isEn ? 'By: ' : 'بواسطة: ') + '<strong>' + esc(f.employeeName || '-') + '</strong></span>' +
            '</div>' +
            '<span class="status-tag ' + statusClass(f.status) + '">' + esc(f.status) + '</span>' +
          '</div>' +
          '<div>' + fmtMention(f.action, employees) + '</div>' +
          (f.notes ? '<div style="color:var(--text-secondary);font-size:12.5px;">' + fmtMention(f.notes, employees) + '</div>' : '') +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">' +
            '<div class="meta-inline mono" style="white-space:nowrap;"><span>' + esc((core.formatDisplayDate ? core.formatDisplayDate(f.followUpDate) : f.followUpDate) || '-') + '</span><span>·</span><span dir="ltr">' + esc(fmtTime(f.followUpTime, ctx)) + '</span></div>' +
            '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
              (canDeleteThisFu ? '<button type="button" class="btn btn-sm btn-danger myfu-delete-fu" data-fu-id="' + esc(f.id) + '" data-res-id="' + esc(f.reservationId) + '" data-confirm="0" aria-label="' + (isEn ? 'Delete follow-up' : 'حذف المتابعة') + '">' + (isEn ? 'Delete' : 'حذف') + '</button>' : '') +
              '<button type="button" class="btn btn-sm btn-primary myfu-open" data-id="' + esc(f.reservationId) + '">' + (isEn ? 'Open Booking' : 'فتح الحجز') + '</button>' +
            '</div>' +
          '</div>' +
        '</div>';
      }).join('') + '</div>' +
      (core && typeof core.renderResultsCounterHtml === 'function'
        ? core.renderResultsCounterHtml({
            id: 'myfu-mentions-counter',
            total: mentionsTotal || mentionFollowUps.length,
            displayedCount: mentionsPageItems.length,
            page: fuState.mentionsPage,
            pageSize: myFuPageSize,
            isFiltered: false,
            lang: ctx && ctx.lang,
            entityLabelAr: 'إشارة',
            entityLabelEn: 'mentions'
          })
        : '') +
      renderSimplePaginationHtml('mentions', fuState.mentionsPage, mentionFollowUps.length, myFuPageSize);
    }

    function renderCreatedNoteFormHtml(r, variant) {
      var v = variant || 'table';
      var formHtml =
        '<form class="rg-created-note-form' + (v === 'card' ? ' rg-created-note-card-form' : '') + '" data-id="' + esc(r.id) + '">' +
          '<div class="rg-created-note-form-grid">' +
            '<input type="text" class="input myfu-created-note-action" aria-label="' + (isEn ? 'Action summary' : 'ملخص الإجراء') + '" placeholder="' + (isEn ? 'Action summary (e.g. Contacted customer)' : 'ملخص الإجراء (مثلاً: تم التواصل مع العميل)') + '" value="' + esc(isEn ? 'Contacted customer - CREATED booking' : 'تم التواصل مع العميل — متابعة حجز تم الإنشاء') + '">' +
            '<input type="text" class="input myfu-created-note-text" aria-label="' + (isEn ? 'Follow-up notes' : 'ملاحظات المتابعة') + '" placeholder="' + (isEn ? 'Follow-up notes (stays in Created until API confirms)...' : 'اكتب ملاحظات المتابعة هنا (يبقى الحجز هنا حتى تأكيد Rental Gate API)...') + '" required>' +
            '<div class="rg-created-note-form-btns">' +
              '<button type="submit" class="btn btn-sm btn-primary myfu-created-save-note" data-id="' + esc(r.id) + '">' + (isEn ? 'Save' : 'حفظ المتابعة') + '</button>' +
              '<button type="button" class="btn btn-sm myfu-created-cancel-note" data-id="' + esc(r.id) + '">' + (isEn ? 'Cancel' : 'إلغاء') + '</button>' +
            '</div>' +
          '</div>' +
        '</form>';
      return formHtml;
    }

    function renderCreatedKanbanHtml(items, permCtx) {
      var cols = [
        { key: 'unclaimed', title: isEn ? 'Available to Claim' : 'متاح للاستلام', tone: 'status-warning' },
        { key: 'mine', title: isEn ? 'Claimed by Me · Pending API' : 'مستلم بواسطتي · بانتظار API', tone: 'status-success' }
      ];
      var teamItems = [];
      var buckets = { unclaimed: [], mine: [], team: [] };
      (items || []).forEach(function (r) {
        var cId = String(r.createdClaimedById || '').trim();
        var isUncl = !cId && String(r.createdWorkflowState || 'created') === 'created';
        if (isUncl) buckets.unclaimed.push(r);
        else if (currentEmpId && cId === currentEmpId) buckets.mine.push(r);
        else {
          buckets.team.push(r);
          teamItems.push(r);
        }
      });
      if (permCtx.isPrivilegedViewer || teamItems.length > 0) {
        cols.push({ key: 'team', title: isEn ? 'Claimed by Staff' : 'مستلم بواسطة الفريق', tone: 'status-neutral' });
      }
      return '<div class="rg-kanban-board rg-created-kanban rg-stagger-in" data-kanban-board="created">' +
        cols.map(function (col) {
          var cards = buckets[col.key] || [];
          return '<section class="rg-kanban-col" data-created-col="' + esc(col.key) + '">' +
            '<header class="rg-kanban-col-head">' +
              '<span class="rg-kanban-col-title"><span class="status-tag ' + col.tone + '">' + esc(col.title) + '</span></span>' +
              '<span class="rg-kanban-col-count tabular-nums">' + cards.length + '</span>' +
            '</header>' +
            '<div class="rg-kanban-list">' +
              (cards.length === 0
                ? '<div class="rg-empty-state is-compact"><p class="rg-empty-desc">' + (isEn ? 'No bookings in this column' : 'لا توجد حجوزات في هذا العمود') + '</p></div>'
                : cards.map(function (r) {
                    var claimerId = String(r.createdClaimedById || '').trim();
                    var claimerName = String(r.createdClaimedByName || '').trim();
                    var isUnclaimed = !claimerId && String(r.createdWorkflowState || 'created') === 'created';
                    var isMine = Boolean(currentEmpId && claimerId === currentEmpId);
                    var canUpdateNotes = Boolean(!isUnclaimed && (isMine || canEditAnyFollowUp) && permCtx.canAddFollowUpPerm);
                    var recentNotes = Array.isArray(r.recentFollowUps) ? r.recentFollowUps : [];
                    var isNoteOpen = expandedCreatedNoteResId === r.id;
                    var isClaimLocked = Boolean(root.RGApp && root.RGApp.isActionLocked && root.RGApp.isActionLocked('claimCreatedReservation:' + r.id));
                    var isUnclaimLocked = Boolean(root.RGApp && root.RGApp.isActionLocked && root.RGApp.isActionLocked('unclaimCreatedReservation:' + r.id));
                    var canUnclaimRow = Boolean(!isUnclaimed && (isMine || permCtx.isPrivilegedViewer) && permCtx.canUnclaimPerm && canClaimCreatedBtn);
                    var srcCode = String(r.createdSourceStatus || r.originalStatusCode || 'CREATED').toUpperCase();
                    var initials = String(r.customerName || 'ع').trim().charAt(0) || 'ع';
                    return '<article class="rg-kanban-card" data-created-pickup-id="' + esc(r.id) + '">' +
                      '<div class="rg-kanban-card-top">' +
                        '<div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">' +
                          '<button type="button" class="rg-kanban-card-id btn-link-inline myfu-open" dir="ltr" data-id="' + esc(r.id) + '">' + esc(r.reservationNumber || r.id) + '</button>' +
                          '<span class="status-tag status-info mono" dir="ltr">' + esc(srcCode) + '</span>' +
                          (r.sourceReservationId ? '<span class="status-tag status-neutral mono" dir="ltr">RG #' + esc(r.sourceReservationId) + '</span>' : '') +
                        '</div>' +
                        '<div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;">' +
                          renderPriorityBadgeHtml(r) +
                          '<span class="status-tag ' + (isUnclaimed ? 'status-warning' : (isMine ? 'status-success' : 'status-neutral')) + '">' +
                            (isUnclaimed
                              ? (isEn ? 'Available' : 'متاح')
                              : (isMine ? (isEn ? 'Mine' : 'مستلم لك') : esc(claimerName || claimerId))) +
                          '</span>' +
                        '</div>' +
                      '</div>' +
                      '<div style="display:flex;align-items:center;gap:8px;">' +
                        '<span class="rg-avatar-xs">' + esc(initials) + '</span>' +
                        '<div style="min-width:0;flex:1;">' +
                          '<div class="rg-kanban-card-title"><button type="button" class="rg-customer-link" data-cust-id="' + esc(r.customerId || '') + '" data-res-id="' + esc(r.id) + '" data-phone="' + esc(r.customerPhone || '') + '">' + esc(r.customerName || '-') + '</button></div>' +
                          '<div class="mono cell-phone text-[11px]" style="color:var(--text-muted);text-align:start;width:fit-content;" dir="ltr">' + esc(r.customerPhone || '-') + '</div>' +
                        '</div>' +
                      '</div>' +
                      '<p class="rg-kanban-card-desc">' +
                        esc(r.companyName || '-') + (r.branchName ? (' / ' + esc(r.branchName)) : '') + ' · ' + esc(formatCarNameDisplay(r.carName)) +
                        ' · <strong class="tabular-nums">' + Number(r.totalAmount || 0) + ' ' + (isEn ? 'SAR' : 'ر.س') + '</strong>' +
                      '</p>' +
                      '<div class="rg-created-card-meta-sub">' +
                        (r.startTime
                          ? renderBookingTimezoneHtml(r.startDate, r.startTime, { compact: true })
                          : ('<span class="mono" dir="ltr">' + esc(formatDateOnly(r.startDate)) + ' → ' + esc(formatDateOnly(r.endDate)) + '</span>')) +
                      '</div>' +
                      '<p class="rg-kanban-card-desc" style="margin-top:0;">' +
                        esc(r.lastUpdateText || (isEn ? 'Awaiting claim' : 'بانتظار الاستلام')) +
                        (recentNotes.length > 0 ? (' · <strong>' + (isEn ? (recentNotes.length + ' notes') : (recentNotes.length + ' متابعة')) + '</strong>') : '') +
                      '</p>' +
                      (isNoteOpen && canUpdateNotes ? renderCreatedNoteFormHtml(r, 'card') : '') +
                      '<div class="rg-kanban-card-foot">' +
                        '<div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">' +
                          (isUnclaimed && permCtx.canClaimPerm && canClaimCreatedBtn
                            ? '<button type="button" class="btn btn-sm btn-primary myfu-created-claim" data-id="' + esc(r.id) + '"' + (isClaimLocked ? ' disabled aria-busy="true"' : '') + '>' + (isEn ? 'Claim' : 'استلام الحجز') + '</button>'
                            : '') +
                          (canUpdateNotes
                            ? '<button type="button" class="btn btn-sm btn-charcoal myfu-created-toggle-note" data-id="' + esc(r.id) + '">' + (isNoteOpen ? (isEn ? 'Close' : 'إغلاق') : (isEn ? 'Note' : 'متابعة')) + '</button>'
                            : '') +
                          (canUnclaimRow
                            ? '<button type="button" class="btn btn-sm btn-danger myfu-created-unclaim" data-id="' + esc(r.id) + '"' + (isUnclaimLocked ? ' disabled aria-busy="true"' : '') + '>' + (isEn ? 'Unclaim' : 'إلغاء الاستلام') + '</button>'
                            : '') +
                          '<button type="button" class="btn btn-sm btn-primary myfu-open" data-id="' + esc(r.id) + '">' + (isEn ? 'Details' : 'التفاصيل') + '</button>' +
                        '</div>' +
                        renderDirectCallBtn(r) +
                      '</div>' +
                    '</article>';
                  }).join('')) +
            '</div>' +
          '</section>';
        }).join('') +
      '</div>';
    }

    function renderCreatedPickupTabHtml() {
      if (!canViewCreatedPickupTab) return '';
      var data = createdQueuePayload || {
        items: [],
        total: 0,
        page: 1,
        pageSize: 50,
        totalPages: 1,
        isPrivilegedViewer: false,
        facets: { companies: [], branches: [] },
        counts: {
          total: createdQueueCount,
          unclaimedCount: 0,
          myClaimedCount: 0,
          teamClaimedCount: 0
        }
      };
      var items = Array.isArray(data.items) ? data.items : [];
      var counts = data.counts || { total: items.length, unclaimedCount: 0, myClaimedCount: 0, teamClaimedCount: 0 };
      var curFilter = fuState.createdFilterMode || 'all';
      var canClaimPerm = !core.canUserPerform || core.canUserPerform(currentUser, 'claim_reservation');
      var canUnclaimPerm = !core.canUserPerform || core.canUserPerform(currentUser, 'unclaim_reservation');
      var canAddFollowUpPerm = !core.canUserPerform || core.canUserPerform(currentUser, 'add_followup');
      var isPrivilegedViewer = Boolean(data.isPrivilegedViewer || (currentUser && (currentUser.role === 'developer' || currentUser.role === 'general_manager' || currentUser.role === 'supervisor')));
      var facetsCreated = data.facets || { companies: [], branches: [] };
      var companiesList = (fuState.createdCompany && (facetsCreated.companies || []).indexOf(fuState.createdCompany) === -1)
        ? [fuState.createdCompany].concat(facetsCreated.companies || [])
        : (facetsCreated.companies || []);
      var branchesList = (fuState.createdBranch && (facetsCreated.branches || []).indexOf(fuState.createdBranch) === -1)
        ? [fuState.createdBranch].concat(facetsCreated.branches || [])
        : (facetsCreated.branches || []);

      var curSortBy = String(fuState.createdSortBy || 'queueDefault');
      var curSortDir = fuState.createdSortDir === 'asc' ? 'asc' : 'desc';
      var curSortVal = curSortBy === 'queueDefault' ? 'queueDefault:desc' : (curSortBy + ':' + curSortDir);
      var curCreatedDateField = String(fuState.createdDateField || 'created_at');
      var createdDateFieldLabels = isEn
        ? {
            created_at: 'Pulled at (CRM)',
            source_created_at: 'Created at Source',
            start_date: 'Pickup Date',
            end_date: 'Return Date',
            updated_at: 'Last Updated'
          }
        : {
            created_at: 'تاريخ السحب للنظام',
            source_created_at: 'تاريخ الإنشاء بالمصدر',
            start_date: 'تاريخ الاستلام',
            end_date: 'تاريخ الإرجاع',
            updated_at: 'تاريخ آخر تحديث'
          };
      var advFilterCount =
        (curCreatedDateField !== 'created_at' ? 1 : 0) +
        (fuState.createdDateFrom ? 1 : 0) +
        (fuState.createdDateTo ? 1 : 0) +
        (isPrivilegedViewer && fuState.createdEmployeeId ? 1 : 0) +
        (curSortVal !== 'queueDefault:desc' ? 1 : 0);
      var showAdvPanel = createdAdvOpen || advFilterCount > 0;
      var isCreatedFiltered = Boolean(
        fuState.createdSearch ||
        (curFilter && curFilter !== 'all') ||
        fuState.createdCompany ||
        fuState.createdBranch ||
        (curCreatedDateField !== 'created_at' && (fuState.createdDateFrom || fuState.createdDateTo)) ||
        fuState.createdDateFrom ||
        fuState.createdDateTo ||
        (isPrivilegedViewer && fuState.createdEmployeeId)
      );

      var createdChips = [];
      if (fuState.createdSearch) createdChips.push({ key: 'createdSearch', label: (isEn ? 'Search: ' : 'بحث: ') + fuState.createdSearch });
      if (curFilter && curFilter !== 'all') {
        var cLblMap = {
          unclaimed: isEn ? 'Available' : 'متاح للاستلام فقط',
          mine: isEn ? 'Claimed by Me' : 'المستلمة بواسطتي',
          claimed: isEn ? 'Claimed by Staff' : 'المستلمة من الموظفين'
        };
        createdChips.push({ key: 'createdFilterMode', label: (isEn ? 'Claim: ' : 'الاستلام: ') + (cLblMap[curFilter] || curFilter) });
      }
      if (fuState.createdCompany) createdChips.push({ key: 'createdCompany', label: t('company') + ': ' + fuState.createdCompany });
      if (fuState.createdBranch) createdChips.push({ key: 'createdBranch', label: t('branch') + ': ' + fuState.createdBranch });
      if (curCreatedDateField !== 'created_at') {
        createdChips.push({ key: 'createdDateField', label: (isEn ? 'Date Field: ' : 'حقل التاريخ: ') + (createdDateFieldLabels[curCreatedDateField] || curCreatedDateField) });
      }
      if (fuState.createdDateFrom) createdChips.push({ key: 'createdDateFrom', label: (isEn ? 'From: ' : 'من: ') + fuState.createdDateFrom });
      if (fuState.createdDateTo) createdChips.push({ key: 'createdDateTo', label: (isEn ? 'To: ' : 'إلى: ') + fuState.createdDateTo });
      if (isPrivilegedViewer && fuState.createdEmployeeId) {
        var empHit = employees.find(function (e) { return e && e.id === fuState.createdEmployeeId; });
        createdChips.push({ key: 'createdEmployeeId', label: t('employee') + ': ' + ((empHit && empHit.name) || fuState.createdEmployeeId) });
      }

      var filterBarHtml =
        '<div class="rg-filter-toolbar-shell rg-stagger-in" id="myfu-created-filter-bar" role="region" aria-label="' + (isEn ? 'Created Pickup Filters' : 'تصفية استلام حجوزات تم الإنشاء') + '">' +
          '<div class="rg-filter-primary-row">' +
            '<div class="rg-res-search-field rg-filter-search-main">' +
              '<span class="rg-res-search-icon" aria-hidden="true">' +
                '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>' +
              '</span>' +
              '<input type="search" class="input" id="myfu-created-search" placeholder="' + (isEn ? 'Search booking #, customer or phone...' : 'بحث برقم الحجز، العميل أو الجوال...') + '" aria-label="' + (isEn ? 'Search Created Pickup Queue' : 'بحث في قائمة استلام تم الإنشاء') + '" value="' + esc(fuState.createdSearch || '') + '">' +
            '</div>' +
            '<select class="select rg-filter-inline-select rg-created-claim-select" id="myfu-created-claim-filter" aria-label="' + (isEn ? 'Claim Status' : 'حالة الاستلام') + '">' +
              '<option value="all"' + (curFilter === 'all' ? ' selected' : '') + '>' + (isEn ? 'All Claim States' : 'كل حالات الاستلام') + ' (' + Number(counts.total || 0) + ')</option>' +
              '<option value="unclaimed"' + (curFilter === 'unclaimed' ? ' selected' : '') + '>' + (isEn ? 'Available (Unclaimed)' : 'متاح للاستلام') + ' (' + Number(counts.unclaimedCount || 0) + ')</option>' +
              '<option value="mine"' + (curFilter === 'mine' ? ' selected' : '') + '>' + (isEn ? 'Claimed by Me' : 'المستلمة بواسطتي') + ' (' + Number(counts.myClaimedCount || 0) + ')</option>' +
              (isPrivilegedViewer
                ? '<option value="claimed"' + (curFilter === 'claimed' ? ' selected' : '') + '>' + (isEn ? 'Claimed by Staff' : 'المستلمة من الموظفين') + ' (' + Number(counts.teamClaimedCount || counts.claimedCount || 0) + ')</option>'
                : '') +
            '</select>' +
            '<select class="select rg-filter-inline-select" id="myfu-created-company" aria-label="' + t('company') + '">' +
              '<option value="">' + t('all_companies') + '</option>' +
              companiesList.map(function (c) {
                return '<option value="' + esc(c) + '"' + (fuState.createdCompany === c ? ' selected' : '') + '>' + esc(c) + '</option>';
              }).join('') +
            '</select>' +
            '<select class="select rg-filter-inline-select" id="myfu-created-branch" aria-label="' + t('branch') + '">' +
              '<option value="">' + t('all_branches') + '</option>' +
              branchesList.map(function (b) {
                return '<option value="' + esc(b) + '"' + (fuState.createdBranch === b ? ' selected' : '') + '>' + esc(b) + '</option>';
              }).join('') +
            '</select>' +
            '<button type="button" class="rg-filter-toggle-btn' + (showAdvPanel ? ' is-open' : '') + '" id="myfu-created-adv-toggle" aria-expanded="' + String(showAdvPanel) + '" aria-controls="myfu-created-adv-panel">' +
              '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>' +
              '<span>' + (isEn ? 'Advanced Filters' : 'فلاتر متقدمة') + '</span>' +
              '<span class="rg-filter-count-dot' + (advFilterCount > 0 ? '' : ' hidden') + '" id="myfu-created-adv-count">' + advFilterCount + '</span>' +
            '</button>' +
            '<button type="button" class="btn btn-sm" id="myfu-created-reset">' + t('reset_filters') + '</button>' +
          '</div>' +
          '<div id="myfu-created-adv-panel" class="rg-filter-adv-panel' + (showAdvPanel ? '' : ' hidden') + '">' +
            '<div class="rg-res-extra-filter-grid">' +
              '<div class="rg-res-date-field">' +
                '<label class="rg-res-date-label" for="myfu-created-date-field"><span>' + (isEn ? 'Date Field' : 'حقل التاريخ') + '</span></label>' +
                '<select class="select" id="myfu-created-date-field" aria-label="' + (isEn ? 'Date Field' : 'حقل التاريخ') + '">' +
                  '<option value="created_at"' + (curCreatedDateField === 'created_at' ? ' selected' : '') + '>' + esc(createdDateFieldLabels.created_at) + '</option>' +
                  '<option value="source_created_at"' + (curCreatedDateField === 'source_created_at' ? ' selected' : '') + '>' + esc(createdDateFieldLabels.source_created_at) + '</option>' +
                  '<option value="start_date"' + (curCreatedDateField === 'start_date' ? ' selected' : '') + '>' + esc(createdDateFieldLabels.start_date) + '</option>' +
                  '<option value="end_date"' + (curCreatedDateField === 'end_date' ? ' selected' : '') + '>' + esc(createdDateFieldLabels.end_date) + '</option>' +
                  '<option value="updated_at"' + (curCreatedDateField === 'updated_at' ? ' selected' : '') + '>' + esc(createdDateFieldLabels.updated_at) + '</option>' +
                '</select>' +
              '</div>' +
              '<div class="rg-res-date-field">' +
                '<label class="rg-res-date-label" for="myfu-created-from"><span>' + t('from_date') + '</span></label>' +
                '<input type="date" class="input" id="myfu-created-from" aria-label="' + t('from_date') + '" value="' + esc(fuState.createdDateFrom || '') + '">' +
              '</div>' +
              '<div class="rg-res-date-field">' +
                '<label class="rg-res-date-label" for="myfu-created-to"><span>' + t('to_date') + '</span></label>' +
                '<input type="date" class="input" id="myfu-created-to" aria-label="' + t('to_date') + '" value="' + esc(fuState.createdDateTo || '') + '">' +
              '</div>' +
              (isPrivilegedViewer ? (
                '<div class="rg-res-date-field">' +
                  '<label class="rg-res-date-label" for="myfu-created-emp"><span>' + t('employee') + '</span></label>' +
                  '<select class="select" id="myfu-created-emp" aria-label="' + t('employee') + '">' +
                    '<option value="">' + t('all_employees') + '</option>' +
                    employees.map(function (e) {
                      return '<option value="' + esc(e.id) + '"' + (fuState.createdEmployeeId === e.id ? ' selected' : '') + '>' + esc(e.name) + '</option>';
                    }).join('') +
                  '</select>' +
                '</div>'
              ) : '') +
              '<div class="rg-res-date-field">' +
                '<label class="rg-res-date-label" for="myfu-created-sort"><span>' + (isEn ? 'Sort By' : 'ترتيب العرض') + '</span></label>' +
                '<select class="select" id="myfu-created-sort" aria-label="' + (isEn ? 'Sort Created Bookings' : 'ترتيب الحجوزات') + '">' +
                  '<option value="queueDefault:desc"' + (curSortVal === 'queueDefault:desc' ? ' selected' : '') + '>' + (isEn ? 'Priority Queue (Available First)' : 'الترتيب الافتراضي (المتاح أولاً)') + '</option>' +
                  '<option value="createdAt:desc"' + (curSortVal === 'createdAt:desc' ? ' selected' : '') + '>' + (isEn ? 'Newest Pulled' : 'الأحدث سحباً') + '</option>' +
                  '<option value="sourceCreatedAt:desc"' + (curSortVal === 'sourceCreatedAt:desc' ? ' selected' : '') + '>' + (isEn ? 'Newest Created at Source' : 'الأحدث إنشاءً بالمصدر') + '</option>' +
                  '<option value="startDate:asc"' + (curSortVal === 'startDate:asc' ? ' selected' : '') + '>' + (isEn ? 'Pickup Date (Soonest)' : 'أقرب موعد استلام') + '</option>' +
                  '<option value="totalAmount:desc"' + (curSortVal === 'totalAmount:desc' ? ' selected' : '') + '>' + (isEn ? 'Highest Amount' : 'الأعلى قيمة') + '</option>' +
                  '<option value="claimedAt:desc"' + (curSortVal === 'claimedAt:desc' ? ' selected' : '') + '>' + (isEn ? 'Most Recently Claimed' : 'الأحدث استلاماً') + '</option>' +
                '</select>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<div class="rg-created-subbar">' +
            '<div class="rg-created-quick-filters" role="group" aria-label="' + (isEn ? 'Quick Queue Filter' : 'تصفية سريعة لحالة الاستلام') + '">' +
              '<button type="button" class="rg-fu-cat-filter-btn myfu-created-filter-btn' + (curFilter === 'all' ? ' active' : '') + '" data-created-filter="all">' +
                (isEn ? 'All' : 'الكل') + ' <span class="tabular-nums">(' + Number(counts.total || 0) + ')</span>' +
              '</button>' +
              '<button type="button" class="rg-fu-cat-filter-btn is-warning myfu-created-filter-btn' + (curFilter === 'unclaimed' ? ' active' : '') + (Number(counts.unclaimedCount || 0) === 0 ? ' is-empty' : '') + '" data-created-filter="unclaimed">' +
                (isEn ? 'Available' : 'متاح للاستلام') + ' <span class="tabular-nums">(' + Number(counts.unclaimedCount || 0) + ')</span>' +
              '</button>' +
              '<button type="button" class="rg-fu-cat-filter-btn is-success myfu-created-filter-btn' + (curFilter === 'mine' ? ' active' : '') + (Number(counts.myClaimedCount || 0) === 0 ? ' is-empty' : '') + '" data-created-filter="mine">' +
                (isEn ? 'Claimed by Me' : 'المستلمة بواسطتي') + ' <span class="tabular-nums">(' + Number(counts.myClaimedCount || 0) + ')</span>' +
              '</button>' +
              (isPrivilegedViewer
                ? '<button type="button" class="rg-fu-cat-filter-btn myfu-created-filter-btn' + (curFilter === 'claimed' ? ' active' : '') + (Number(counts.teamClaimedCount || counts.claimedCount || 0) === 0 ? ' is-empty' : '') + '" data-created-filter="claimed">' +
                    (isEn ? 'Claimed by Staff' : 'المستلمة من الموظفين') + ' <span class="tabular-nums">(' + Number(counts.teamClaimedCount || counts.claimedCount || 0) + ')</span>' +
                  '</button>'
                : '') +
            '</div>' +
            '<div id="myfu-created-active-chips" class="rg-active-chips-row' + (createdChips.length ? '' : ' hidden') + '" style="flex:1 1 auto;">' +
              createdChips.map(function (ch) {
                return '<span class="rg-filter-chip"><span>' + esc(ch.label) + '</span><button type="button" class="rg-created-chip-remove" data-chip-key="' + esc(ch.key) + '" aria-label="' + (isEn ? 'Remove filter' : 'إزالة الفلتر') + '">×</button></span>';
              }).join('') +
            '</div>' +
            '<div class="rg-created-subbar-actions">' +
              '<button type="button" class="btn btn-sm" id="myfu-created-refresh"' + (createdQueueLoading ? ' disabled' : '') + '>' +
                (createdQueueLoading ? (isEn ? 'Refreshing...' : 'جاري التحديث...') : (isEn ? 'Refresh' : 'تحديث')) +
              '</button>' +
              (canSyncCreatedBtn ? (
                '<button type="button" class="btn btn-sm btn-charcoal" id="myfu-created-sync-btn"' + (createdSyncing ? ' disabled' : '') + '>' +
                  (createdSyncing
                    ? (isEn ? 'Pulling...' : 'جاري السحب...')
                    : (isEn ? 'Pull CREATED' : 'سحب CREATED')) +
                '</button>'
              ) : '') +
            '</div>' +
          '</div>' +
        '</div>';

      var sortHeader = function (key, label) {
        var arrow = fuState.createdSortBy === key ? (curSortDir === 'asc' ? ' ↑' : ' ↓') : '';
        return '<th class="sortable" data-created-sort="' + esc(key) + '">' + esc(label) + arrow + '</th>';
      };

      var bodyHtml = '';
      if (createdQueueError && !createdQueuePayload) {
        bodyHtml =
          '<div class="rg-error-banner" role="alert">' +
            '<div class="rg-error-banner-body">' +
              '<div class="rg-error-banner-title">' + (isEn ? 'Failed to load Created Pickup Queue' : 'تعذر تحميل قائمة استلام تم الإنشاء') + '</div>' +
              '<div class="rg-error-banner-msg">' + esc(createdQueueError) + '</div>' +
            '</div>' +
            '<button type="button" class="btn btn-sm btn-primary" id="myfu-created-retry">' + (isEn ? 'Retry' : 'إعادة المحاولة') + '</button>' +
          '</div>';
      } else if (createdQueueLoading && !createdQueuePayload) {
        bodyHtml = '<div class="rg-skeleton-table"><div class="rg-skeleton-row"></div><div class="rg-skeleton-row"></div><div class="rg-skeleton-row"></div></div>';
      } else if (!items.length) {
        bodyHtml =
          '<div class="rg-empty-state">' +
            '<div class="rg-empty-icon"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg></div>' +
            '<h4 class="rg-empty-title">' + (isCreatedFiltered
              ? (isEn ? 'No CREATED bookings match these filters' : 'لا توجد حجوزات تم الإنشاء مطابقة للفلاتر الحالية')
              : (isEn ? 'No CREATED bookings in this view' : 'لا توجد حجوزات تم الإنشاء في هذا العرض حالياً')) + '</h4>' +
            '<p class="rg-empty-desc">' + (isCreatedFiltered
              ? (isEn ? 'Try clearing some filters or switching the claim status above.' : 'جرّب تعديل معايير البحث أو الضغط على «إعادة ضبط» لعرض جميع الحجوزات.')
              : (isEn ? 'Available CREATED bookings and bookings you claimed await Rental Gate confirmation here.' : 'تظهر هنا الحجوزات الجديدة بحالة CREATED المتاحة للاستلام، بالإضافة للحجوزات التي استلمتها وبانتظار تأكيدها من Rental Gate API.')) + '</p>' +
          '</div>';
      } else if (fuState.displayMode === 'kanban') {
        bodyHtml = renderCreatedKanbanHtml(items, {
          canClaimPerm: canClaimPerm,
          canUnclaimPerm: canUnclaimPerm,
          canAddFollowUpPerm: canAddFollowUpPerm,
          isPrivilegedViewer: isPrivilegedViewer
        });
      } else {
        var desktopRowsHtml = [];
        var mobileCardsHtml = [];
        items.forEach(function (r) {
          var claimerId = String(r.createdClaimedById || '').trim();
          var claimerName = String(r.createdClaimedByName || '').trim();
          var isUnclaimed = !claimerId && String(r.createdWorkflowState || 'created') === 'created';
          var isMine = Boolean(currentEmpId && claimerId === currentEmpId);
          var canUpdateNotes = Boolean(!isUnclaimed && (isMine || canEditAnyFollowUp) && canAddFollowUpPerm);
          var recentNotes = Array.isArray(r.recentFollowUps) ? r.recentFollowUps : [];
          var isNoteOpen = expandedCreatedNoteResId === r.id;
          var isClaimLocked = Boolean(root.RGApp && root.RGApp.isActionLocked && root.RGApp.isActionLocked('claimCreatedReservation:' + r.id));
          var isUnclaimLocked = Boolean(root.RGApp && root.RGApp.isActionLocked && root.RGApp.isActionLocked('unclaimCreatedReservation:' + r.id));
          var canUnclaimRow = Boolean(!isUnclaimed && (isMine || isPrivilegedViewer) && canUnclaimPerm && canClaimCreatedBtn);
          var srcCode = String(r.createdSourceStatus || r.originalStatusCode || 'CREATED').toUpperCase();
          var claimTagCls = isUnclaimed ? 'status-warning' : (isMine ? 'status-success' : 'status-neutral');
          var claimTagText = isUnclaimed
            ? (isEn ? 'Available to Claim' : 'متاح للاستلام')
            : (isMine
                ? (isEn ? 'Claimed by You · Pending API' : 'مستلم بواسطتك · بانتظار API')
                : ((isEn ? 'Claimed: ' : 'مستلم: ') + (claimerName || claimerId)));
          var schedHtml = r.startTime
            ? renderBookingTimezoneHtml(r.startDate, r.startTime, { compact: true })
            : ('<span class="mono" dir="ltr" style="white-space:nowrap;display:inline-block;">' + esc(formatDateOnly(r.startDate)) + ' → ' + esc(formatDateOnly(r.endDate)) + '</span>');
          var claimBtnHtml = (isUnclaimed && canClaimPerm && canClaimCreatedBtn)
            ? '<button type="button" class="btn btn-sm btn-charcoal myfu-created-claim" data-id="' + esc(r.id) + '"' + (isClaimLocked ? ' disabled aria-busy="true"' : '') + '>' + (isEn ? 'Claim' : 'استلام الحجز') + '</button>'
            : '';
          var noteBtnHtml = canUpdateNotes
            ? '<button type="button" class="btn btn-sm btn-primary myfu-created-toggle-note" data-id="' + esc(r.id) + '">' +
                (isNoteOpen ? (isEn ? 'Close Form' : 'إغلاق النموذج') : (isEn ? 'Log Follow-Up' : 'تسجيل متابعة')) +
              '</button>'
            : '';
          var unclaimBtnHtml = canUnclaimRow
            ? '<button type="button" class="btn btn-sm btn-danger myfu-created-unclaim" data-id="' + esc(r.id) + '"' + (isUnclaimLocked ? ' disabled aria-busy="true"' : '') + '>' + (isEn ? 'Unclaim' : 'إلغاء الاستلام') + '</button>'
            : '';
          var detailsBtnHtml = '<button type="button" class="btn btn-sm btn-primary myfu-open" data-id="' + esc(r.id) + '">' + (isEn ? 'Details' : 'التفاصيل') + '</button>';

          var rowHtml =
            '<tr data-created-pickup-id="' + esc(r.id) + '">' +
              '<td class="mono cell-res-num">' +
                '<div class="cell-res-head"><button type="button" class="btn-link-inline mono myfu-open" data-id="' + esc(r.id) + '" dir="ltr"><strong>' + esc(r.reservationNumber || r.id) + '</strong></button></div>' +
                '<div class="cell-badges">' +
                  '<span class="status-tag status-info mono" dir="ltr">' + esc(srcCode) + '</span>' +
                  (r.sourceReservationId ? '<span class="status-tag status-neutral mono" dir="ltr">RG #' + esc(r.sourceReservationId) + '</span>' : '') +
                  renderPriorityBadgeHtml(r) +
                '</div>' +
              '</td>' +
              '<td class="cell-customer">' +
                '<div class="cell-primary"><button type="button" class="rg-customer-link" data-cust-id="' + esc(r.customerId || '') + '" data-res-id="' + esc(r.id) + '" data-phone="' + esc(r.customerPhone || '') + '">' + esc(r.customerName || '-') + '</button></div>' +
                '<div class="cell-sub" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:2px;">' +
                  '<span class="mono cell-phone" dir="ltr">' + esc(r.customerPhone || '-') + '</span>' +
                  renderDirectCallBtn(r) +
                '</div>' +
              '</td>' +
              '<td class="cell-company">' +
                '<div class="cell-primary">' + esc(r.companyName || '-') + '</div>' +
                '<div class="cell-sub">' + esc(r.branchName || '-') + '</div>' +
              '</td>' +
              '<td class="cell-car">' +
                '<div class="cell-primary cell-car-name" title="' + esc(r.carName || '') + '">' + esc(formatCarNameDisplay(r.carName || '-')) + '</div>' +
                '<div class="cell-sub tabular-nums">' + schedHtml + '</div>' +
              '</td>' +
              '<td class="tabular-nums" style="white-space:nowrap;">' +
                '<div class="cell-primary"><strong>' + Number(r.totalAmount || 0) + ' ' + (isEn ? 'SAR' : 'ر.س') + '</strong></div>' +
                (Number(r.daysCount || 0) > 0 ? '<div class="cell-sub">' + Number(r.daysCount) + ' ' + (isEn ? 'days' : 'يوم') + '</div>' : '') +
              '</td>' +
              '<td>' +
                '<span class="status-tag ' + claimTagCls + '">' + esc(claimTagText) + '</span>' +
                (r.createdClaimedAt ? '<div class="cell-sub"><span class="mono" dir="ltr" style="white-space:nowrap;display:inline-block;">' + esc(formatTimestamp(r.createdClaimedAt, ctx.lang)) + '</span></div>' : '') +
              '</td>' +
              '<td class="myfu-last-update-cell">' +
                '<div class="cell-clamp-2" style="max-width:210px;" title="' + esc(r.lastUpdateText || '') + '">' + esc(r.lastUpdateText || (isEn ? 'Awaiting claim' : 'بانتظار الاستلام')) + '</div>' +
                (recentNotes.length > 0
                  ? '<div class="cell-sub">' + (isEn ? (recentNotes.length + ' notes logged') : ('تم تسجيل ' + recentNotes.length + ' متابعة')) + '</div>'
                  : (r.sourceCreatedAt || r.createdAt ? '<div class="cell-sub tabular-nums"><span class="mono" dir="ltr" style="white-space:nowrap;display:inline-block;">' + esc(formatTimestamp(r.sourceCreatedAt || r.createdAt, ctx.lang)) + '</span></div>' : '')) +
              '</td>' +
              '<td class="table-actions-cell"><div class="rg-myfu-created-actions">' +
                claimBtnHtml +
                noteBtnHtml +
                unclaimBtnHtml +
                detailsBtnHtml +
              '</div></td>' +
            '</tr>';

          if (isNoteOpen && canUpdateNotes) {
            rowHtml +=
              '<tr class="rg-created-note-row" data-created-note-for="' + esc(r.id) + '">' +
                '<td colspan="8">' + renderCreatedNoteFormHtml(r, 'table') + '</td>' +
              '</tr>';
          }
          desktopRowsHtml.push(rowHtml);

          mobileCardsHtml.push(
            '<article class="rg-created-mobile-card ' + (isUnclaimed ? 'is-unclaimed' : (isMine ? 'is-mine' : 'is-team')) + '" data-created-pickup-id="' + esc(r.id) + '">' +
              '<div class="rg-created-mobile-top">' +
                '<div class="rg-created-mobile-id-group">' +
                  '<button type="button" class="btn-link-inline mono myfu-open" data-id="' + esc(r.id) + '" dir="ltr"><strong>' + esc(r.reservationNumber || r.id) + '</strong></button>' +
                  '<span class="status-tag status-info mono" dir="ltr">' + esc(srcCode) + '</span>' +
                  (r.sourceReservationId ? '<span class="status-tag status-neutral mono" dir="ltr">RG #' + esc(r.sourceReservationId) + '</span>' : '') +
                  renderPriorityBadgeHtml(r) +
                '</div>' +
                '<span class="status-tag ' + claimTagCls + '">' + esc(claimTagText) + '</span>' +
              '</div>' +
              '<div class="rg-created-mobile-customer">' +
                '<div style="min-width:0;flex:1;">' +
                  '<div class="cell-primary"><button type="button" class="rg-customer-link" data-cust-id="' + esc(r.customerId || '') + '" data-res-id="' + esc(r.id) + '" data-phone="' + esc(r.customerPhone || '') + '">' + esc(r.customerName || '-') + '</button></div>' +
                  '<div class="mono cell-phone" dir="ltr">' + esc(r.customerPhone || '-') + '</div>' +
                '</div>' +
                renderDirectCallBtn(r) +
              '</div>' +
              '<div class="rg-created-mobile-meta">' +
                '<div class="rg-created-mobile-meta-item">' +
                  '<span class="rg-created-meta-lbl">' + (isEn ? 'Company / Branch' : 'الشركة / الفرع') + '</span>' +
                  '<span class="rg-created-meta-val">' + esc(r.companyName || '-') + (r.branchName ? (' · ' + esc(r.branchName)) : '') + '</span>' +
                '</div>' +
                '<div class="rg-created-mobile-meta-item">' +
                  '<span class="rg-created-meta-lbl">' + (isEn ? 'Amount' : 'الإجمالي') + '</span>' +
                  '<span class="rg-created-meta-val tabular-nums"><strong>' + Number(r.totalAmount || 0) + ' ' + (isEn ? 'SAR' : 'ر.س') + '</strong>' + (Number(r.daysCount || 0) > 0 ? (' · ' + Number(r.daysCount) + ' ' + (isEn ? 'd' : 'ي')) : '') + '</span>' +
                '</div>' +
                '<div class="rg-created-mobile-meta-item is-wide">' +
                  '<span class="rg-created-meta-lbl">' + (isEn ? 'Vehicle & Pickup' : 'السيارة والموعد') + '</span>' +
                  '<span class="rg-created-meta-val">' + esc(formatCarNameDisplay(r.carName || '-')) + '</span>' +
                  '<div class="cell-sub tabular-nums">' + schedHtml + '</div>' +
                '</div>' +
              '</div>' +
              '<div class="rg-created-mobile-update">' +
                '<div class="cell-clamp-2">' + esc(r.lastUpdateText || (isEn ? 'Awaiting claim' : 'بانتظار الاستلام')) + '</div>' +
                (recentNotes.length > 0
                  ? '<div class="cell-sub">' + (isEn ? (recentNotes.length + ' notes logged') : ('تم تسجيل ' + recentNotes.length + ' متابعة')) + '</div>'
                  : '') +
              '</div>' +
              (isNoteOpen && canUpdateNotes ? renderCreatedNoteFormHtml(r, 'card') : '') +
              '<div class="rg-created-mobile-actions">' +
                claimBtnHtml +
                noteBtnHtml +
                unclaimBtnHtml +
                detailsBtnHtml +
              '</div>' +
            '</article>'
          );
        });

        bodyHtml =
          '<div class="table-wrap rg-created-desktop-table">' +
            '<table class="data-table" id="myfu-created-table">' +
              '<thead><tr>' +
                sortHeader('reservationNumber', isEn ? 'Booking # & Status' : 'رقم الحجز والحالة') +
                sortHeader('customerName', isEn ? 'Customer & Phone' : 'العميل والجوال') +
                sortHeader('companyName', isEn ? 'Company / Branch' : 'الشركة / الفرع') +
                sortHeader('startDate', isEn ? 'Car & Dates' : 'السيارة والفترة') +
                sortHeader('totalAmount', isEn ? 'Total' : 'الإجمالي') +
                '<th>' + (isEn ? 'Claim Status' : 'حالة الاستلام') + '</th>' +
                sortHeader('createdAt', isEn ? 'Last Update & Notes' : 'آخر تحديث وملاحظات') +
                '<th>' + (isEn ? 'Actions' : 'إجراءات') + '</th>' +
              '</tr></thead>' +
              '<tbody>' + desktopRowsHtml.join('') + '</tbody>' +
            '</table>' +
          '</div>' +
          '<div class="rg-created-mobile-cards">' + mobileCardsHtml.join('') + '</div>';
      }

      var curPage = Math.max(1, Number(data.page || fuState.createdPage || 1));
      var totPages = Math.max(1, Number(data.totalPages || 1));
      var counterHtml = (core && typeof core.renderResultsCounterHtml === 'function')
        ? core.renderResultsCounterHtml({
            id: 'myfu-created-counter',
            total: Number(data.total || items.length),
            displayedCount: items.length,
            page: curPage,
            pageSize: Number(data.pageSize || 50),
            isFiltered: isCreatedFiltered,
            lang: ctx && ctx.lang,
            entityLabelAr: 'حجز',
            entityLabelEn: 'bookings'
          })
        : '';
      var paginationHtml = totPages > 1
        ? '<div class="pagination-bar" style="margin-top:8px;">' +
            '<span class="meta-inline">' + (isEn ? 'Page ' : 'صفحة ') + curPage + (isEn ? ' of ' : ' من ') + totPages + '</span>' +
            '<div style="display:flex;gap:8px;">' +
              '<button type="button" class="btn btn-sm" id="myfu-created-prev"' + (curPage <= 1 ? ' disabled' : '') + '>' + (isEn ? 'Previous' : 'السابق') + '</button>' +
              '<button type="button" class="btn btn-sm" id="myfu-created-next"' + (curPage >= totPages ? ' disabled' : '') + '>' + (isEn ? 'Next' : 'التالي') + '</button>' +
            '</div>' +
          '</div>'
        : '';

      return filterBarHtml + bodyHtml + counterHtml + paginationHtml;
    }

    function renderHistoryCardHtml() {
      if (fuState.tab === 'mentions' || fuState.tab === 'created' || !canViewFuHistory) return '';
      var hTotalPages = Math.max(1, Math.ceil(followUps.length / myFuPageSize));
      fuState.historyPage = Math.min(hTotalPages, Math.max(1, fuState.historyPage));
      var hStart = (fuState.historyPage - 1) * myFuPageSize;
      var historyPageItems = followUps.slice(hStart, hStart + myFuPageSize);
      return '<div class="surface-card" id="myfu-history-card">' +
        '<div class="section-header"><h3 class="section-title">سجل متابعاتي السابقة</h3></div>' +
        (followUps.length === 0
          ? '<div class="rg-empty-state is-compact">' +
              '<div class="rg-empty-icon"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg></div>' +
              '<p class="rg-empty-desc">لم تقم بتسجيل أي متابعات بعد — افتح تفاصيل أي حجز مستلم لإضافة أول متابعة.</p>' +
            '</div>'
          : '<div class="timeline-list">' + historyPageItems.map(function (f) {
              var canDeleteThisFu = Boolean(canEditAnyFollowUp || (f.employeeId && f.employeeId === currentEmpId));
              return '<div class="timeline-item">' +
                '<div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
                  '<button type="button" class="btn-link-inline mono myfu-open" data-id="' + esc(f.reservationId) + '"><span dir="ltr">' + esc(f.reservationNumber) + '</span> — ' + esc(f.customerName) + '</button>' +
                  '<span class="status-tag ' + statusClass(f.status) + '">' + esc(f.status) + '</span>' +
                '</div>' +
                '<div>' + fmtMention(f.action, employees) + '</div>' +
                (f.notes ? '<div style="color:var(--text-secondary);font-size:12.5px;">' + fmtMention(f.notes, employees) + '</div>' : '') +
                '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">' +
                  '<div class="meta-inline mono" style="white-space:nowrap;"><span>' + esc((core.formatDisplayDate ? core.formatDisplayDate(f.followUpDate) : f.followUpDate) || '-') + '</span><span>·</span><span dir="ltr">' + esc(fmtTime(f.followUpTime, ctx)) + '</span></div>' +
                  '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
                    (canDeleteThisFu ? '<button type="button" class="btn btn-sm btn-danger myfu-delete-fu" data-fu-id="' + esc(f.id) + '" data-res-id="' + esc(f.reservationId) + '" data-confirm="0" aria-label="' + (isEn ? 'Delete follow-up' : 'حذف المتابعة') + '">' + (isEn ? 'Delete' : 'حذف') + '</button>' : '') +
                    '<button type="button" class="btn btn-sm myfu-open" data-id="' + esc(f.reservationId) + '">تفاصيل الحجز</button>' +
                  '</div>' +
                '</div>' +
              '</div>';
            }).join('') + '</div>') +
        (core && typeof core.renderResultsCounterHtml === 'function'
          ? core.renderResultsCounterHtml({
              id: 'myfu-history-counter',
              total: followUpsTotal || followUps.length,
              displayedCount: historyPageItems.length,
              page: fuState.historyPage,
              pageSize: myFuPageSize,
              isFiltered: false,
              lang: ctx && ctx.lang,
              entityLabelAr: 'متابعة',
              entityLabelEn: 'follow-ups'
            })
          : '') +
        renderSimplePaginationHtml('history', fuState.historyPage, followUps.length, myFuPageSize) +
      '</div>';
    }

    container.innerHTML =
      '<div class="surface-card">' +
        '<div class="section-header">' +
          '<div><h2 class="section-title">' + t('nav_my_followups') + '</h2><p class="section-subtitle" id="myfu-subtitle"></p></div>' +
          '<div class="toolbar-actions">' +
            ((root.RGExportMenu && (canExportPdf || canExportExcel))
              ? root.RGExportMenu.renderHtml({
                  wrapId: 'myfu-export-wrap',
                  btnId: 'myfu-export-btn',
                  small: true,
                  canPdf: canExportPdf,
                  canExcel: canExportExcel,
                  lang: ctx.lang
                })
              : (canExportPdf ? '<button type="button" class="btn btn-sm btn-charcoal" id="myfu-export-pdf">' + (isEn ? 'Export PDF' : 'تصدير PDF') + '</button>' : '')) +
            '<button type="button" class="btn btn-sm' + (assigned.length > 0 ? '' : ' hidden') + '" id="myfu-ics-btn"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg> ' + (isEn ? 'Calendar .ics' : 'تقويم .ics') + '</button>' +
            '<div class="rg-view-mode-switch" id="myfu-view-mode" role="group" aria-label="طريقة العرض">' +
              '<button type="button" class="rg-view-mode-btn' + (fuState.displayMode !== 'kanban' ? ' active' : '') + '" data-myfu-view="table">' +
                '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>' +
                '<span>' + (isEn ? 'Table' : 'جدول') + '</span>' +
              '</button>' +
              '<button type="button" class="rg-view-mode-btn' + (fuState.displayMode === 'kanban' ? ' active' : '') + '" data-myfu-view="kanban">' +
                '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="18" rx="1"/><rect x="14" y="3" width="7" height="12" rx="1"/></svg>' +
                '<span>' + (isEn ? 'Board' : 'لوحة كانبان') + '</span>' +
              '</button>' +
            '</div>' +
            '<div class="segmented-control zeyad-fu-subtabs" id="myfu-tabs" role="tablist" aria-label="تبويبات متابعاتي">' +
              '<button type="button" class="segmented-btn' + (fuState.tab === 'assigned' || fuState.tab === 'open' ? ' active' : '') + '" data-myfu-tab="assigned">' +
                '<span>' + (isEn ? 'Open Follow-Ups' : 'المتابعات المفتوحة') + '</span>' +
                '<span class="rg-tab-cnt tabular-nums">(<span id="myfu-tab-count-assigned">' + assigned.length + '</span>)</span>' +
              '</button>' +
              '<button type="button" class="segmented-btn' + (fuState.tab === 'urgent' ? ' active' : '') + '" data-myfu-tab="urgent">' +
                '<span>' + (isEn ? 'Urgent' : 'المتابعات العاجلة') + '</span>' +
              '</button>' +
              '<button type="button" class="segmented-btn' + (fuState.tab === 'problems' ? ' active' : '') + '" data-myfu-tab="problems">' +
                '<span>' + (isEn ? 'Problems' : 'المشكلات') + '</span>' +
              '</button>' +
              '<button type="button" class="segmented-btn' + (fuState.tab === 'completed' ? ' active' : '') + '" data-myfu-tab="completed">' +
                '<span>' + (isEn ? 'Completed' : 'المتابعات المكتملة') + '</span>' +
              '</button>' +
              '<button type="button" class="segmented-btn' + (fuState.tab === 'deferred' ? ' active' : '') + '" data-myfu-tab="deferred">' +
                '<span>' + (isEn ? 'Deferred' : 'المتابعات المؤجلة') + '</span>' +
              '</button>' +
              (canViewCreatedPickupTab ? (
                '<button type="button" class="segmented-btn' + (fuState.tab === 'created' ? ' active' : '') + '" data-myfu-tab="created">' +
                  '<span>' + (isEn ? 'Created Pickup' : 'استلام المنشأة') + '</span>' +
                  '<span class="rg-tab-cnt tabular-nums">(<span id="myfu-tab-count-created">' + createdQueueCount + '</span>)</span>' +
                '</button>'
              ) : '') +
              (canViewMentionsTab ? (
                '<button type="button" class="segmented-btn' + (fuState.tab === 'mentions' ? ' active' : '') + '" data-myfu-tab="mentions">' +
                  '<span>' + (isEn ? '@Mentions' : 'إشارات <bdi dir="ltr">@Mention</bdi>') + '</span>' +
                  '<span class="rg-tab-cnt tabular-nums">(<span id="myfu-tab-count-mentions">' + mentionFollowUps.length + '</span>)</span>' +
                '</button>'
              ) : '') +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div id="myfu-content-region"></div>' +
      '</div>' +
      '<div id="myfu-history-host"></div>';

    function runWithLock(btnEl, lockKey, fn, opts) {
      if (root.RGApp && root.RGApp.withActionLock) {
        return root.RGApp.withActionLock(btnEl, lockKey, fn, opts);
      }
      return Promise.resolve().then(fn);
    }

    function updateHeaderMeta() {
      var curCreatedTotal = (createdQueuePayload && createdQueuePayload.counts && createdQueuePayload.counts.total !== undefined)
        ? Number(createdQueuePayload.counts.total || 0)
        : createdQueueCount;
      var subEl = container.querySelector('#myfu-subtitle');
      if (subEl) {
        subEl.innerHTML = 'الحجوزات المستلمة والمسندة إليك (<strong class="tabular-nums">' + assigned.length + '</strong>)' +
          (canViewCreatedPickupTab ? (' · قائمة استلام تم الإنشاء (<strong class="tabular-nums">' + curCreatedTotal + '</strong>)') : '') +
          (canViewMentionsTab ? (' · إشارات @Mention الواردة (<strong class="tabular-nums">' + mentionFollowUps.length + '</strong>)') : '');
      }
      var icsEl = container.querySelector('#myfu-ics-btn');
      if (icsEl) icsEl.classList.toggle('hidden', assigned.length === 0 || fuState.tab === 'created');
      var vmEl = container.querySelector('#myfu-view-mode');
      if (vmEl) vmEl.classList.toggle('hidden', fuState.tab === 'mentions');
      var cntAssigned = container.querySelector('#myfu-tab-count-assigned');
      if (cntAssigned) cntAssigned.textContent = String(assigned.length);
      var cntCreated = container.querySelector('#myfu-tab-count-created');
      if (cntCreated) cntCreated.textContent = String(curCreatedTotal);
      var cntMentions = container.querySelector('#myfu-tab-count-mentions');
      if (cntMentions) cntMentions.textContent = String(mentionFollowUps.length);
      container.querySelectorAll('[data-myfu-tab]').forEach(function (tabBtn) {
        var tKey = tabBtn.getAttribute('data-myfu-tab');
        tabBtn.classList.toggle('active', tKey === fuState.tab);
      });
    }

    function paintMyFollowUpsContent() {
      updateHeaderMeta();
      pinnedReservations = pinnedIds.map(function (id) { return assignedById[id]; }).filter(Boolean);
      var contentRegion = container.querySelector('#myfu-content-region');
      var activeCreatedSearchFocus = (
        fuState.tab === 'created' &&
        document.activeElement &&
        document.activeElement.id === 'myfu-created-search'
      );
      var activeSearchCaret = (activeCreatedSearchFocus && typeof document.activeElement.selectionStart === 'number')
        ? document.activeElement.selectionStart
        : null;
      if (contentRegion) {
        if (fuState.tab === 'problems') {
          contentRegion.innerHTML = '<div id="myfu-problems-embedded-slot"></div>';
          var prbSlot = contentRegion.querySelector('#myfu-problems-embedded-slot');
          if (prbSlot && root.RGProblems && typeof root.RGProblems.render === 'function') {
            Promise.resolve(root.RGProblems.render(prbSlot, ctx)).catch(function () {
              prbSlot.innerHTML = '<div class="empty-state" style="padding:20px;">' + (isEn ? 'Could not load problems.' : 'تعذر تحميل قسم المشكلات.') + '</div>';
            });
          } else if (prbSlot) {
            prbSlot.innerHTML = '<div class="empty-state" style="padding:20px;">' + (isEn ? 'No open problems.' : 'لا توجد مشكلات مفتوحة حالياً.') + '</div>';
          }
        } else if (fuState.tab === 'urgent') {
          var urgentRows = assigned.filter(function (r) {
            var pr = String((r && (r.priority || r.internalStatus || r.notes)) || '').toLowerCase();
            return pr.includes('عاجل') || pr.includes('urgent') || pr.includes('حرج') || pr.includes('متأخر') || Boolean(r && r.isPinnedCritical);
          });
          contentRegion.innerHTML = urgentRows.length
            ? '<div class="surface-card"><div class="table-wrap"><table class="data-table"><thead><tr><th>رقم الحجز</th><th>العميل</th><th>الحالة</th><th>آخر تحديث</th></tr></thead><tbody>' +
                urgentRows.map(function (r) {
                  return '<tr><td>#' + esc(r.reservationNumber || r.id || '-') + '</td><td>' + esc(r.customerName || '-') + '</td><td><span class="status-tag status-danger">' + esc(r.internalStatus || r.originalStatusAr || 'عاجل') + '</span></td><td>' + esc(r.lastUpdateText || '-') + '</td></tr>';
                }).join('') +
              '</tbody></table></div></div>'
            : '<div class="empty-state" style="padding:24px;">' + (isEn ? 'No urgent follow-ups right now.' : 'لا توجد متابعات عاجلة حالياً.') + '</div>';
        } else if (fuState.tab === 'completed') {
          var doneRows = assigned.filter(function (r) {
            var st = String((r && r.internalStatus) || '').toLowerCase();
            return ['تم التسليم', 'تم الاستلام', 'تم الإرجاع', 'مكتمل', 'مكتملة', 'completed', 'closed'].indexOf(st) !== -1;
          });
          contentRegion.innerHTML = doneRows.length
            ? '<div class="surface-card"><div class="table-wrap"><table class="data-table"><thead><tr><th>رقم الحجز</th><th>العميل</th><th>الحالة</th><th>آخر تحديث</th></tr></thead><tbody>' +
                doneRows.map(function (r) {
                  return '<tr><td>#' + esc(r.reservationNumber || r.id || '-') + '</td><td>' + esc(r.customerName || '-') + '</td><td><span class="status-tag status-success">' + esc(r.internalStatus || '-') + '</span></td><td>' + esc(r.lastUpdateText || '-') + '</td></tr>';
                }).join('') +
              '</tbody></table></div></div>'
            : '<div class="empty-state" style="padding:24px;">' + (isEn ? 'No completed follow-ups yet.' : 'لا توجد متابعات مكتملة ضمن القائمة الحالية.') + '</div>';
        } else if (fuState.tab === 'deferred') {
          var defRows = assigned.filter(function (r) {
            var st = String((r && r.internalStatus) || '').toLowerCase();
            return ['معلق', 'مؤجل', 'بانتظار الدفع', 'قيد الانتظار', 'pending', 'deferred'].indexOf(st) !== -1;
          });
          contentRegion.innerHTML = defRows.length
            ? '<div class="surface-card"><div class="table-wrap"><table class="data-table"><thead><tr><th>رقم الحجز</th><th>العميل</th><th>الحالة</th><th>آخر تحديث</th></tr></thead><tbody>' +
                defRows.map(function (r) {
                  return '<tr><td>#' + esc(r.reservationNumber || r.id || '-') + '</td><td>' + esc(r.customerName || '-') + '</td><td><span class="status-tag status-warning">' + esc(r.internalStatus || '-') + '</span></td><td>' + esc(r.lastUpdateText || '-') + '</td></tr>';
                }).join('') +
              '</tbody></table></div></div>'
            : '<div class="empty-state" style="padding:24px;">' + (isEn ? 'No deferred follow-ups right now.' : 'لا توجد متابعات مؤجلة حالياً.') + '</div>';
        } else if (fuState.tab === 'mentions' && canViewMentionsTab) {
          contentRegion.innerHTML = renderMentionsTabHtml();
        } else if (fuState.tab === 'created' && canViewCreatedPickupTab) {
          contentRegion.innerHTML = renderCreatedPickupTabHtml();
        } else {
          contentRegion.innerHTML = renderAssignedTabHtml();
        }
      }
      var histHost = container.querySelector('#myfu-history-host');
      if (histHost) {
        histHost.innerHTML = fuState.tab === 'problems' ? '' : renderHistoryCardHtml();
      }
      if (activeCreatedSearchFocus) {
        var cSearchEl = container.querySelector('#myfu-created-search');
        if (cSearchEl && typeof cSearchEl.focus === 'function') {
          try {
            cSearchEl.focus();
            if (activeSearchCaret !== null && typeof cSearchEl.setSelectionRange === 'function') {
              cSearchEl.setSelectionRange(activeSearchCaret, activeSearchCaret);
            }
          } catch (_e) {}
        }
      }
      bindDynamicContentEvents();
    }

    function bindDynamicContentEvents() {
      container.querySelectorAll('.myfu-pin-toggle').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var rid = btn.getAttribute('data-id');
          if (!rid) return;
          var isPinnedNow = pinnedIds.indexOf(rid) !== -1;
          if (!isPinnedNow && pinnedIds.length >= maxPins) {
            ctx.toast('الحد الأقصى للحجوزات الحرجة المثبتة هو ' + maxPins + ' حجوزات فقط — قم بإلغاء تثبيت حجز آخر أولاً.', true);
            return;
          }
          runWithLock(btn, 'togglePinnedCritical:' + rid, function () {
            var prevPinnedIds = pinnedIds.slice();
            if (isPinnedNow) {
              pinnedIds = pinnedIds.filter(function (id) { return id !== rid; });
            } else {
              pinnedIds = [rid].concat(pinnedIds).slice(0, maxPins);
            }
            if (root.RGApi.applyOptimisticMutation) {
              root.RGApi.applyOptimisticMutation('togglePinnedCriticalReservation', { reservationId: rid, pin: !isPinnedNow }, currentUser);
            }
            btn.setAttribute('data-pinned', !isPinnedNow ? '1' : '0');
            btn.classList.toggle('is-pinned', !isPinnedNow);
            ctx.toast(!isPinnedNow ? 'تم تثبيت الحجز في قائمة الحالات الحرجة.' : 'تم إلغاء تثبيت الحجز الحرج.');
            paintMyFollowUpsContent();
            return root.RGApi.callApi('togglePinnedCriticalReservation', {
              reservationId: rid,
              pin: !isPinnedNow,
              _keepOptimisticCache: true,
              _spamChecked: true
            }).then(function (resp) {
              if (!resp || !resp.success) {
                pinnedIds = prevPinnedIds;
                ctx.toast((resp && resp.message) || 'تعذر تحديث قائمة التثبيت.', true);
                paintMyFollowUpsContent();
              }
            }).catch(function () {
              pinnedIds = prevPinnedIds;
              ctx.toast('تعذر الاتصال بالخادم أثناء تحديث التثبيت.', true);
              paintMyFollowUpsContent();
            });
          }, { spamAction: 'togglePinnedCriticalReservation', spamSig: rid + ':' + (!isPinnedNow) });
        });
      });

      container.querySelectorAll('.myfu-no-answer').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var rid = btn.getAttribute('data-id');
          if (!rid) return;
          runWithLock(btn, 'recordNoAnswer:' + rid, function () {
            var targetRec = assignedById[rid] || null;
            var prevNa = targetRec ? Math.max(0, Number(targetRec.noAnswerCount || 0)) : 0;
            var prevLastTxt = targetRec ? (targetRec.lastUpdateText || '') : '';
            var nextCount = prevNa + 1;
            var nextActionTxt = (core && core.buildNoAnswerActionText)
              ? core.buildNoAnswerActionText(nextCount, 'ar')
              : ('محاولة اتصال — لم يرد (المحاولة #' + nextCount + ')');
            if (targetRec) {
              targetRec.noAnswerCount = nextCount;
              targetRec.lastUpdateText = nextActionTxt;
            }
            if (root.RGApi.applyOptimisticMutation) {
              root.RGApi.applyOptimisticMutation('recordNoAnswerFollowUp', { reservationId: rid }, currentUser);
            }
            var rowEl = btn.closest('tr');
            if (rowEl) {
              var lastEl = rowEl.querySelector('.myfu-last-update-cell .cell-clamp-2');
              if (lastEl) lastEl.textContent = nextActionTxt;
              var badgeEl = rowEl.querySelector('.rg-attempt-badge');
              if (badgeEl) {
                badgeEl.textContent = String(nextCount);
              }
            }
            ctx.toast('تم تسجيل محاولة اتصال — لم يرد (المحاولة #' + nextCount + ')');
            return root.RGApi.callApi('recordNoAnswerFollowUp', {
              reservationId: rid,
              _keepOptimisticCache: true,
              _spamChecked: true
            }).then(function (resp) {
              if (resp && resp.success) {
                ctx.refreshNotifications();
              } else {
                if (targetRec) {
                  targetRec.noAnswerCount = prevNa;
                  targetRec.lastUpdateText = prevLastTxt;
                }
                ctx.toast((resp && resp.message) || 'تعذر تسجيل محاولة الاتصال.', true);
                refreshMyFollowUpsData({ silentRefresh: true, forceRefresh: true });
              }
            }).catch(function () {
              if (targetRec) {
                targetRec.noAnswerCount = prevNa;
                targetRec.lastUpdateText = prevLastTxt;
              }
              ctx.toast('تعذر الاتصال بالخادم أثناء تسجيل المحاولة.', true);
              refreshMyFollowUpsData({ silentRefresh: true, forceRefresh: true });
            });
          }, { spamAction: 'recordNoAnswerFollowUp', spamSig: rid });
        });
      });

      container.querySelectorAll('.myfu-quick-status').forEach(function (sel) {
        sel.addEventListener('change', function () {
          var rid = sel.getAttribute('data-id');
          var nextStatus = sel.value;
          var targetRes = assignedById[rid] || null;
          var prevStatus = (targetRes && targetRes.internalStatus) || '';
          var prevLastText = (targetRes && targetRes.lastUpdateText) || '-';
          var expectedUpdatedAt = (targetRes && (targetRes.updatedAt || targetRes.lastUpdatedAt)) || '';
          runWithLock(sel, 'quickUpdateReservationStatus:' + rid, function () {
            if (targetRes) {
              targetRes.internalStatus = nextStatus;
              targetRes.lastUpdateText = 'تحديث سريع للحالة إلى: ' + nextStatus;
            }
            if (root.RGApi.applyOptimisticMutation) {
              root.RGApi.applyOptimisticMutation('quickUpdateReservationStatus', {
                reservationId: rid,
                status: nextStatus
              }, currentUser);
            }
            ctx.toast('تم تحديث حالة الحجز إلى: ' + nextStatus);
            var rowEl = sel.closest('tr');
            var lastEl = rowEl ? rowEl.querySelector('.myfu-last-update-cell .cell-clamp-2') : null;
            if (lastEl) {
              lastEl.textContent = 'تحديث سريع للحالة إلى: ' + nextStatus;
            }
            return root.RGApi.callApi('quickUpdateReservationStatus', {
              reservationId: rid,
              status: nextStatus,
              baseStatus: prevStatus,
              expectedUpdatedAt: expectedUpdatedAt,
              _keepOptimisticCache: true,
              _spamChecked: true
            }).then(function (resp) {
              if (resp && resp.success) {
                if (targetRes && resp.data && resp.data.reservation) {
                  Object.assign(targetRes, resp.data.reservation);
                }
                ctx.refreshNotifications();
              } else {
                if (targetRes) {
                  targetRes.internalStatus = prevStatus;
                  targetRes.lastUpdateText = prevLastText;
                }
                if (prevStatus) sel.value = prevStatus;
                if (lastEl) lastEl.textContent = prevLastText;
                ctx.toast((resp && resp.message) || 'تعذر تحديث الحالة.', true);
                refreshMyFollowUpsData({ silentRefresh: true, forceRefresh: true });
              }
            }).catch(function () {
              if (targetRes) {
                targetRes.internalStatus = prevStatus;
                targetRes.lastUpdateText = prevLastText;
              }
              if (prevStatus) sel.value = prevStatus;
              if (lastEl) lastEl.textContent = prevLastText;
              ctx.toast('تعذر الاتصال بالخادم أثناء تحديث الحالة.', true);
            });
          }, { spamAction: 'quickUpdateReservationStatus', spamSig: rid + ':' + nextStatus }).then(function (lockRes) {
            if (lockRes && lockRes.spamBlocked && prevStatus) {
              sel.value = prevStatus;
            }
          });
        });
      });

      container.querySelectorAll('.rg-fu-cat-filter-btn').forEach(function (catBtn) {
        catBtn.addEventListener('click', function () {
          var nextCat = catBtn.getAttribute('data-fu-cat') || 'all';
          if (fuState.categoryFilter !== nextCat) {
            fuState.categoryFilter = nextCat;
            fuState.assignedPage = 1;
            if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
            paintMyFollowUpsContent();
          }
        });
      });

      function applyKanbanMoveWithOrder(opts) {
        var rid = opts.itemId;
        var targetStatus = opts.targetStatus;
        var targetBucket = opts.targetBucket || '';
        var orderedIds = Array.isArray(opts.orderedIds) ? opts.orderedIds : [];
        var targetRes = assignedById[rid] || null;
        if (!targetRes) return;
        if (targetStatus && targetStatus !== targetRes.internalStatus && core.isInactiveReservation && core.isInactiveReservation(targetRes)) {
          ctx.toast(isEn ? 'Inactive bookings synced from source cannot be moved manually.' : 'الحجوزات المرفوضة أو الملغاة لا يمكن تعديل حالتها يدوياً.', true);
          if (typeof opts.rollback === 'function') opts.rollback();
          return;
        }
        var allowedStatuses = core.getWorkflowStatusOptions ? core.getWorkflowStatusOptions(targetRes.internalStatus) : (core.MANUAL_WORKFLOW_STATUS_OPTIONS || []);
        var nextStatus = targetStatus || targetRes.internalStatus;
        if (targetStatus && allowedStatuses.length && allowedStatuses.indexOf(nextStatus) === -1 && nextStatus !== targetRes.internalStatus) {
          ctx.toast(isEn ? 'Invalid target status.' : 'الحالة المستهدفة غير صالحة.', true);
          if (typeof opts.rollback === 'function') opts.rollback();
          return;
        }

        var prevAssigned = assigned.slice();
        var prevSnapshot = Object.assign({}, targetRes);
        var didStatusChange = Boolean(nextStatus && nextStatus !== targetRes.internalStatus);
        var expectedUpdatedAt = targetRes.updatedAt || targetRes.lastUpdatedAt || '';
        var baseStatus = targetRes.internalStatus || '';

        if (didStatusChange) {
          targetRes.internalStatus = nextStatus;
          targetRes.lastUpdateText = 'تغيير الحالة بالسحب والإفلات إلى: ' + nextStatus;
          targetRes.cardCategory = resolveCardCategory(targetRes);
        }
        if (orderedIds.length > 0) {
          var orderRank = {};
          orderedIds.forEach(function (id, idx) { orderRank[id] = (idx + 1) * 100; });
          assigned.forEach(function (item) {
            if (item && orderRank[item.id] !== undefined) {
              item.kanbanPosition = orderRank[item.id];
            }
          });
          var inBoardOrder = orderedIds.map(function (id) { return assignedById[id]; }).filter(Boolean);
          var restAssigned = assigned.filter(function (item) { return item && orderedIds.indexOf(item.id) === -1; });
          // Rebuild ordering by preserving each column group's relative order
          var rankById = {};
          var counter = 0;
          assigned.forEach(function (item) {
            if (item && orderRank[item.id] === undefined) {
              rankById[item.id] = 100000 + (++counter);
            } else if (item) {
              rankById[item.id] = orderRank[item.id];
            }
          });
          assigned.sort(function (a, b) {
            return (Number(a.kanbanPosition || rankById[a.id] || 0)) - (Number(b.kanbanPosition || rankById[b.id] || 0));
          });
          void inBoardOrder;
          void restAssigned;
        }

        // Update column counters cleanly without full DOM tear-down on live drag
        var boardElNow = container.querySelector('[data-kanban-board="myfu"]');
        if (boardElNow) {
          boardElNow.querySelectorAll('.rg-kanban-col').forEach(function (colEl) {
            var ck = colEl.getAttribute('data-col-key');
            var countEl = colEl.querySelector('[data-col-count="' + ck + '"]') || colEl.querySelector('.rg-kanban-col-count');
            var cardCount = colEl.querySelectorAll('.rg-kanban-card').length;
            if (countEl) countEl.textContent = String(cardCount);
          });
        }
        if (didStatusChange && opts.cardEl) {
          var stBadge = opts.cardEl.querySelector('.rg-kanban-card-top .status-tag:last-child');
          if (stBadge) {
            stBadge.className = 'status-tag ' + statusClass(nextStatus);
            stBadge.textContent = nextStatus;
          }
        }

        if (root.RGApi.applyOptimisticMutation) {
          root.RGApi.applyOptimisticMutation('moveFollowUpCard', {
            reservationId: rid,
            targetStatus: nextStatus
          }, currentUser);
        }

        ctx.toast(didStatusChange
          ? ((isEn ? 'Card moved to: ' : 'تم نقل البطاقة إلى: ') + nextStatus)
          : (isEn ? 'Card order updated.' : 'تم حفظ ترتيب البطاقة.'));

        container._rgMyFuMoveInFlight = (container._rgMyFuMoveInFlight || 0) + 1;
        runWithLock(opts.triggerEl || null, 'moveFollowUpCard:' + rid, function () {
          return root.RGApi.callApi('moveFollowUpCard', {
            reservationId: rid,
            targetStatus: didStatusChange ? nextStatus : '',
            targetBucket: targetBucket,
            targetIndex: opts.targetIndex || 0,
            orderedIds: orderedIds,
            cardType: resolveCardCategory(targetRes).key,
            baseStatus: baseStatus,
            expectedUpdatedAt: expectedUpdatedAt,
            _keepOptimisticCache: true,
            _spamChecked: true
          }).then(function (resp) {
            if (resp && resp.success) {
              if (resp.data && resp.data.reservation) {
                Object.assign(targetRes, resp.data.reservation);
                targetRes.cardCategory = resolveCardCategory(targetRes);
              }
              if (didStatusChange) ctx.refreshNotifications();
              if (opts.fromButton) paintMyFollowUpsContent();
            } else {
              Object.assign(targetRes, prevSnapshot);
              assigned = prevAssigned;
              if (typeof opts.rollback === 'function') opts.rollback();
              ctx.toast((resp && resp.message) || 'تعذر حفظ حركة البطاقة — تم التراجع.', true);
              paintMyFollowUpsContent();
            }
          }).catch(function () {
            Object.assign(targetRes, prevSnapshot);
            assigned = prevAssigned;
            if (typeof opts.rollback === 'function') opts.rollback();
            ctx.toast('تعذر الاتصال بالخادم أثناء حفظ الترتيب — تم التراجع.', true);
            paintMyFollowUpsContent();
          }).finally(function () {
            container._rgMyFuMoveInFlight = Math.max(0, (container._rgMyFuMoveInFlight || 1) - 1);
          });
        }, { spamAction: 'moveFollowUpCard', spamSig: rid + ':' + nextStatus + ':' + orderedIds.join(',') });
      }

      container.querySelectorAll('.myfu-kanban-move').forEach(function (mvBtn) {
        mvBtn.addEventListener('click', function () {
          var rid = mvBtn.getAttribute('data-id');
          var tStatus = mvBtn.getAttribute('data-target-status');
          var tCol = container.querySelector('[data-kanban-board="myfu"] .rg-kanban-col[data-target-status="' + tStatus + '"]');
          var tBucket = tCol ? tCol.getAttribute('data-col-key') : '';
          var existingIds = tCol
            ? Array.prototype.slice.call(tCol.querySelectorAll('.rg-kanban-card[data-kanban-id]')).map(function (c) { return c.getAttribute('data-kanban-id'); }).filter(Boolean)
            : [];
          if (existingIds.indexOf(rid) === -1) existingIds.push(rid);
          applyKanbanMoveWithOrder({
            itemId: rid,
            targetStatus: tStatus,
            targetBucket: tBucket,
            targetIndex: Math.max(0, existingIds.length - 1),
            orderedIds: existingIds,
            triggerEl: mvBtn,
            fromButton: true
          });
        });
      });

      if (myfuKanbanHandle && typeof myfuKanbanHandle.destroy === 'function') {
        myfuKanbanHandle.destroy();
        myfuKanbanHandle = null;
      }
      var kanbanBoardEl = container.querySelector('[data-kanban-board="myfu"]');
      if (kanbanBoardEl && root.RGDragEngine && typeof root.RGDragEngine.attachKanban === 'function') {
        myfuKanbanHandle = root.RGDragEngine.attachKanban({
          boardEl: kanbanBoardEl,
          cardSelector: '.rg-kanban-card[data-kanban-id]',
          colSelector: '.rg-kanban-col',
          listSelector: '.rg-kanban-list',
          idAttr: 'data-kanban-id',
          colKeyAttr: 'data-col-key',
          statusAttr: 'data-target-status',
          handleSelector: '.rg-drag-handle',
          onDrop: function (dropInfo) {
            applyKanbanMoveWithOrder(dropInfo);
          }
        });
      }

      container.querySelectorAll('.myfu-unclaim').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var rid = btn.getAttribute('data-id');
          runWithLock(btn, 'unclaimReservation:' + rid, function () {
            if (root.RGApi.applyOptimisticMutation) {
              root.RGApi.applyOptimisticMutation('unclaimReservation', { reservationId: rid }, currentUser);
            }
            assigned = assigned.filter(function (x) { return x && x.id !== rid; });
            delete assignedById[rid];
            pinnedIds = pinnedIds.filter(function (id) { return id !== rid; });
            var rowEl = btn.closest('tr');
            if (rowEl && rowEl.parentNode) {
              rowEl.parentNode.removeChild(rowEl);
            }
            var pinnedCard = container.querySelector('.rg-pinned-critical-card[data-res-id="' + rid + '"]');
            if (pinnedCard && pinnedCard.parentNode) {
              pinnedCard.parentNode.removeChild(pinnedCard);
            }
            updateHeaderMeta();
            ctx.toast('تم إلغاء استلام الحجز.');
            return root.RGApi.callApi('unclaimReservation', {
              reservationId: rid,
              _keepOptimisticCache: true,
              _spamChecked: true
            }).then(function (resp) {
              if (resp && resp.success) {
                ctx.refreshNotifications();
              } else {
                ctx.toast((resp && resp.message) || 'تعذر إلغاء الاستلام.', true);
                refreshMyFollowUpsData({ silentRefresh: true, forceRefresh: true });
              }
            }).catch(function () {
              ctx.toast('تعذر الاتصال بالخادم أثناء إلغاء الاستلام.', true);
              refreshMyFollowUpsData({ silentRefresh: true, forceRefresh: true });
            });
          }, { spamAction: 'unclaimReservation', spamSig: rid });
        });
      });

      container.querySelectorAll('[data-myfu-page-target]').forEach(function (pgBtn) {
        pgBtn.addEventListener('click', function () {
          var key = pgBtn.getAttribute('data-myfu-page-target');
          var dir = pgBtn.getAttribute('data-myfu-page-dir');
          var prop = key === 'mentions' ? 'mentionsPage' : (key === 'history' ? 'historyPage' : 'assignedPage');
          var cur = Number(fuState[prop] || 1);
          fuState[prop] = dir === 'prev' ? Math.max(1, cur - 1) : (cur + 1);
          if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
          paintMyFollowUpsContent();
        });
      });

      container.querySelectorAll('.myfu-open').forEach(function (btn) {
        btn.addEventListener('click', function () {
          root.RGReservations.openReservationDrawer(btn.getAttribute('data-id'), ctx, employees, function () {
            refreshMyFollowUpsData({ silentRefresh: true, forceRefresh: true });
          });
        });
      });

      container.querySelectorAll('.myfu-delete-fu').forEach(function (btn) {
        btn.addEventListener('click', function () {
          if (btn.getAttribute('data-confirm') !== '1') {
            btn.setAttribute('data-confirm', '1');
            btn.textContent = isEn ? 'Confirm?' : 'تأكيد الحذف؟';
            setTimeout(function () {
              if (document.body.contains(btn)) {
                btn.setAttribute('data-confirm', '0');
                btn.textContent = isEn ? 'Delete' : 'حذف';
              }
            }, 4000);
            return;
          }
          var fuId = btn.getAttribute('data-fu-id');
          var resId = btn.getAttribute('data-res-id') || '';
          if (!fuId) return;
          runWithLock(btn, 'deleteFollowUp:' + fuId, function () {
            if (root.RGApi.applyOptimisticMutation) {
              root.RGApi.applyOptimisticMutation('deleteFollowUp', { followUpId: fuId, reservationId: resId }, currentUser);
            }
            followUps = followUps.filter(function (x) { return x && x.id !== fuId; });
            mentionFollowUps = mentionFollowUps.filter(function (x) { return x && x.id !== fuId; });
            paintMyFollowUpsContent();
            ctx.toast(isEn ? 'Follow-up deleted.' : 'تم حذف المتابعة بنجاح.');
            return root.RGApi.callApi('deleteFollowUp', {
              followUpId: fuId,
              reservationId: resId,
              _keepOptimisticCache: true,
              _spamChecked: true
            }).then(function (resp) {
              if (resp && resp.success) {
                ctx.refreshNotifications();
              } else {
                ctx.toast((resp && resp.message) || (isEn ? 'Failed to delete follow-up.' : 'تعذر حذف المتابعة.'), true);
                refreshMyFollowUpsData({ silentRefresh: true, forceRefresh: true });
              }
            }).catch(function () {
              ctx.toast(isEn ? 'Network error deleting follow-up.' : 'تعذر الاتصال بالخادم أثناء حذف المتابعة.', true);
              refreshMyFollowUpsData({ silentRefresh: true, forceRefresh: true });
            });
          }, { spamAction: 'deleteFollowUp', spamSig: 'deleteFollowUp:' + fuId });
        });
      });

      if (fuState.tab === 'created' && canViewCreatedPickupTab) {
        var cWrap = container.querySelector('#myfu-created-table') && container.querySelector('#myfu-created-table').closest('.table-wrap');
        var cTbl = container.querySelector('#myfu-created-table');
        if (cWrap && cTbl && cTbl.scrollWidth > cWrap.clientWidth + 4) {
          cTbl.classList.add('has-sticky-actions');
        }
        var cAdvToggle = container.querySelector('#myfu-created-adv-toggle');
        var cAdvPanel = container.querySelector('#myfu-created-adv-panel');
        if (cAdvToggle && cAdvPanel) {
          cAdvToggle.addEventListener('click', function () {
            createdAdvOpen = !createdAdvOpen;
            cAdvPanel.classList.toggle('hidden', !createdAdvOpen);
            cAdvToggle.classList.toggle('is-open', createdAdvOpen);
            cAdvToggle.setAttribute('aria-expanded', String(createdAdvOpen));
          });
        }
        container.querySelectorAll('.rg-created-chip-remove').forEach(function (chipBtn) {
          chipBtn.addEventListener('click', function () {
            var k = chipBtn.getAttribute('data-chip-key');
            if (!k) return;
            if (k === 'createdFilterMode') fuState.createdFilterMode = 'all';
            else if (k === 'createdDateField') fuState.createdDateField = 'created_at';
            else fuState[k] = '';
            fuState.createdPage = 1;
            if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
            loadCreatedPickupQueue({ forceRefresh: true });
          });
        });
        container.querySelectorAll('[data-created-sort]').forEach(function (th) {
          th.addEventListener('click', function () {
            var col = th.getAttribute('data-created-sort');
            if (!col) return;
            if (fuState.createdSortBy === col) {
              fuState.createdSortDir = fuState.createdSortDir === 'asc' ? 'desc' : 'asc';
            } else {
              fuState.createdSortBy = col;
              fuState.createdSortDir = (col === 'reservationNumber' || col === 'customerName' || col === 'companyName') ? 'asc' : 'desc';
            }
            fuState.createdPage = 1;
            if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
            loadCreatedPickupQueue({ forceRefresh: true });
          });
        });
        var cRefreshBtn = container.querySelector('#myfu-created-refresh');
        if (cRefreshBtn) {
          cRefreshBtn.addEventListener('click', function () {
            loadCreatedPickupQueue({ forceRefresh: true });
          });
        }
        var cRetryBtn = container.querySelector('#myfu-created-retry');
        if (cRetryBtn) {
          cRetryBtn.addEventListener('click', function () {
            loadCreatedPickupQueue({ forceRefresh: true });
          });
        }
        var cSyncBtn = container.querySelector('#myfu-created-sync-btn');
        if (cSyncBtn) {
          cSyncBtn.addEventListener('click', function () {
            runWithLock(cSyncBtn, 'syncCreatedReservations', async function () {
              createdSyncing = true;
              paintMyFollowUpsContent();
              try {
                var sResp = await root.RGApi.callApi('syncCreatedReservations', {});
                if (sResp && sResp.success && sResp.data) {
                  var sd = sResp.data;
                  ctx.toast(isEn
                    ? ('CREATED synced: +' + Number(sd.insertedCount || 0) + ' new, ' + Number(sd.transferredCount || 0) + ' transferred.')
                    : ('تم سحب تم الإنشاء: +' + Number(sd.insertedCount || 0) + ' جديد · ' + Number(sd.transferredCount || 0) + ' منقول لمتابعاتي · ' + Number(sd.closedCount || 0) + ' مغلق.'));
                  await Promise.all([
                    loadCreatedPickupQueue({ forceRefresh: true, silentRefresh: true }),
                    refreshMyFollowUpsData({ forceRefresh: true, silentRefresh: true })
                  ]);
                } else {
                  ctx.toast((sResp && sResp.message) || (isEn ? 'Failed to pull CREATED bookings.' : 'تعذر سحب حجوزات تم الإنشاء.'), true);
                }
              } finally {
                createdSyncing = false;
                if (container.isConnected) paintMyFollowUpsContent();
              }
            });
          });
        }
        container.querySelectorAll('.myfu-created-filter-btn').forEach(function (fBtn) {
          fBtn.addEventListener('click', function () {
            var nextF = fBtn.getAttribute('data-created-filter') || 'all';
            if (fuState.createdFilterMode !== nextF) {
              fuState.createdFilterMode = nextF;
              fuState.createdPage = 1;
              if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
              loadCreatedPickupQueue({ forceRefresh: true });
            }
          });
        });
        var cClaimFilterEl = container.querySelector('#myfu-created-claim-filter');
        if (cClaimFilterEl) {
          cClaimFilterEl.addEventListener('change', function () {
            fuState.createdFilterMode = cClaimFilterEl.value || 'all';
            fuState.createdPage = 1;
            if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
            loadCreatedPickupQueue({ forceRefresh: true });
          });
        }
        var cCompanyEl = container.querySelector('#myfu-created-company');
        if (cCompanyEl) {
          cCompanyEl.addEventListener('change', function () {
            fuState.createdCompany = cCompanyEl.value || '';
            fuState.createdPage = 1;
            if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
            loadCreatedPickupQueue({ forceRefresh: true });
          });
        }
        var cBranchEl = container.querySelector('#myfu-created-branch');
        if (cBranchEl) {
          cBranchEl.addEventListener('change', function () {
            fuState.createdBranch = cBranchEl.value || '';
            fuState.createdPage = 1;
            if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
            loadCreatedPickupQueue({ forceRefresh: true });
          });
        }
        var cDateFieldEl = container.querySelector('#myfu-created-date-field');
        if (cDateFieldEl) {
          cDateFieldEl.addEventListener('change', function () {
            fuState.createdDateField = cDateFieldEl.value || 'created_at';
            fuState.createdPage = 1;
            if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
            loadCreatedPickupQueue({ forceRefresh: true });
          });
        }
        var cFromEl = container.querySelector('#myfu-created-from');
        if (cFromEl) {
          cFromEl.addEventListener('change', function () {
            fuState.createdDateFrom = cFromEl.value || '';
            fuState.createdPage = 1;
            if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
            loadCreatedPickupQueue({ forceRefresh: true });
          });
        }
        var cToEl = container.querySelector('#myfu-created-to');
        if (cToEl) {
          cToEl.addEventListener('change', function () {
            fuState.createdDateTo = cToEl.value || '';
            fuState.createdPage = 1;
            if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
            loadCreatedPickupQueue({ forceRefresh: true });
          });
        }
        var cEmpEl = container.querySelector('#myfu-created-emp');
        if (cEmpEl) {
          cEmpEl.addEventListener('change', function () {
            fuState.createdEmployeeId = cEmpEl.value || '';
            fuState.createdPage = 1;
            if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
            loadCreatedPickupQueue({ forceRefresh: true });
          });
        }
        var cSortEl = container.querySelector('#myfu-created-sort');
        if (cSortEl) {
          cSortEl.addEventListener('change', function () {
            var parts = String(cSortEl.value || 'queueDefault:desc').split(':');
            fuState.createdSortBy = parts[0] === 'queueDefault' ? '' : (parts[0] || '');
            fuState.createdSortDir = parts[1] === 'asc' ? 'asc' : 'desc';
            fuState.createdPage = 1;
            if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
            loadCreatedPickupQueue({ forceRefresh: true });
          });
        }
        var cResetBtn = container.querySelector('#myfu-created-reset');
        if (cResetBtn) {
          cResetBtn.addEventListener('click', function () {
            fuState.createdSearch = '';
            fuState.createdFilterMode = 'all';
            fuState.createdCompany = '';
            fuState.createdBranch = '';
            fuState.createdDateField = 'created_at';
            fuState.createdDateFrom = '';
            fuState.createdDateTo = '';
            fuState.createdEmployeeId = '';
            fuState.createdSortBy = '';
            fuState.createdSortDir = 'desc';
            fuState.createdPage = 1;
            createdAdvOpen = false;
            if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
            loadCreatedPickupQueue({ forceRefresh: true });
          });
        }
        var cSearchInput = container.querySelector('#myfu-created-search');
        if (cSearchInput) {
          cSearchInput.addEventListener('input', function () {
            fuState.createdSearch = cSearchInput.value || '';
            fuState.createdPage = 1;
            if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
            if (createdQueueDebounceTimer) clearTimeout(createdQueueDebounceTimer);
            createdQueueDebounceTimer = setTimeout(function () {
              loadCreatedPickupQueue({ forceRefresh: true, silentRefresh: true });
            }, 250);
          });
        }
        var cPrevBtn = container.querySelector('#myfu-created-prev');
        if (cPrevBtn) {
          cPrevBtn.addEventListener('click', function () {
            if (fuState.createdPage > 1) {
              fuState.createdPage -= 1;
              if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
              loadCreatedPickupQueue({ forceRefresh: true });
            }
          });
        }
        var cNextBtn = container.querySelector('#myfu-created-next');
        if (cNextBtn) {
          cNextBtn.addEventListener('click', function () {
            var tp = (createdQueuePayload && createdQueuePayload.totalPages) || 1;
            if (fuState.createdPage < tp) {
              fuState.createdPage += 1;
              if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
              loadCreatedPickupQueue({ forceRefresh: true });
            }
          });
        }
        container.querySelectorAll('.myfu-created-claim').forEach(function (btn) {
          btn.addEventListener('click', function () {
            var rid = btn.getAttribute('data-id');
            if (!rid) return;
            runWithLock(btn, 'claimCreatedReservation:' + rid, async function () {
              var resp = await root.RGApi.callApi('claimCreatedReservation', { reservationId: rid });
              if (resp && resp.success) {
                expandedCreatedNoteResId = rid;
                ctx.toast(isEn
                  ? 'Booking claimed! Record your follow-up notes here; it will move to My Bookings after Rental Gate confirms.'
                  : 'تم استلام الحجز في قائمة تم الإنشاء — يمكنك تسجيل ملاحظات المتابعة الآن، وسينتقل إلى حجوزاتي المستلمة بعد تأكيده من Rental Gate API.');
                await Promise.all([
                  loadCreatedPickupQueue({ forceRefresh: true, silentRefresh: true }),
                  refreshMyFollowUpsData({ forceRefresh: true, silentRefresh: true })
                ]);
              } else {
                ctx.toast((resp && resp.message) || (isEn ? 'Failed to claim booking.' : 'تعذر استلام الحجز.'), true);
                await loadCreatedPickupQueue({ forceRefresh: true, silentRefresh: true });
              }
            }, { spamAction: 'claimCreatedReservation', spamSig: 'claimCreatedReservation:' + rid });
          });
        });
        container.querySelectorAll('.myfu-created-unclaim').forEach(function (btn) {
          btn.addEventListener('click', function () {
            var rid = btn.getAttribute('data-id');
            if (!rid) return;
            runWithLock(btn, 'unclaimCreatedReservation:' + rid, async function () {
              var resp = await root.RGApi.callApi('unclaimCreatedReservation', { reservationId: rid });
              if (resp && resp.success) {
                if (expandedCreatedNoteResId === rid) expandedCreatedNoteResId = '';
                ctx.toast(isEn
                  ? 'Booking unclaimed and returned to available CREATED pickup queue.'
                  : 'تم إلغاء استلام الحجز وإعادته إلى قائمة الحجوزات المتاحة للاستلام.');
                await Promise.all([
                  loadCreatedPickupQueue({ forceRefresh: true, silentRefresh: true }),
                  refreshMyFollowUpsData({ forceRefresh: true, silentRefresh: true })
                ]);
              } else {
                ctx.toast((resp && resp.message) || (isEn ? 'Failed to unclaim booking.' : 'تعذر إلغاء استلام الحجز.'), true);
                await loadCreatedPickupQueue({ forceRefresh: true, silentRefresh: true });
              }
            }, { spamAction: 'unclaimCreatedReservation', spamSig: 'unclaimCreatedReservation:' + rid });
          });
        });
        container.querySelectorAll('.myfu-created-toggle-note').forEach(function (btn) {
          btn.addEventListener('click', function () {
            var rid = btn.getAttribute('data-id');
            expandedCreatedNoteResId = expandedCreatedNoteResId === rid ? '' : rid;
            paintMyFollowUpsContent();
          });
        });
        container.querySelectorAll('.myfu-created-cancel-note').forEach(function (btn) {
          btn.addEventListener('click', function () {
            expandedCreatedNoteResId = '';
            paintMyFollowUpsContent();
          });
        });
        container.querySelectorAll('.rg-created-note-form').forEach(function (formEl) {
          formEl.addEventListener('submit', function (ev) {
            ev.preventDefault();
            var rid = formEl.getAttribute('data-id');
            var saveBtn = formEl.querySelector('.myfu-created-save-note');
            var actInp = formEl.querySelector('.myfu-created-note-action');
            var noteInp = formEl.querySelector('.myfu-created-note-text');
            var actionVal = actInp ? String(actInp.value || '').trim() : '';
            var noteVal = noteInp ? String(noteInp.value || '').trim() : '';
            if (!rid || !noteVal) {
              ctx.toast(isEn ? 'Please enter follow-up notes.' : 'يرجى كتابة نص ملاحظة المتابعة.', true);
              return;
            }
            runWithLock(saveBtn || formEl, 'updateCreatedReservationFollowUp:' + rid, async function () {
              var resp = await root.RGApi.callApi('updateCreatedReservationFollowUp', {
                reservationId: rid,
                action: actionVal || 'متابعة حجز تم الإنشاء',
                notes: noteVal
              });
              if (resp && resp.success) {
                expandedCreatedNoteResId = '';
                ctx.toast(isEn
                  ? 'Note saved. Booking remains in Created Pickup until Rental Gate API confirms status.'
                  : 'تم حفظ المتابعة بنجاح (يظل الحجز هنا حتى تأكيد الحالة من Rental Gate API).');
                await Promise.all([
                  loadCreatedPickupQueue({ forceRefresh: true, silentRefresh: true }),
                  refreshMyFollowUpsData({ forceRefresh: true, silentRefresh: true })
                ]);
              } else {
                ctx.toast((resp && resp.message) || (isEn ? 'Could not save note.' : 'تعذر حفظ ملاحظة المتابعة.'), true);
              }
            }, { spamAction: 'updateCreatedReservationFollowUp', spamSig: 'updateCreatedReservationFollowUp:' + rid });
          });
        });
      }
    }

    async function loadCreatedPickupQueue(opts) {
      if (!canViewCreatedPickupTab) return;
      var o = opts || {};
      var seq = ++createdQueueSeq;
      createdQueueLoading = true;
      createdQueueError = '';
      if (fuState.tab === 'created' && !o.silentRefresh && !createdQueuePayload) {
        paintMyFollowUpsContent();
      }
      try {
        var cRes = await root.RGApi.callApi('getCreatedPickupFollowUps', {
          filterMode: fuState.createdFilterMode || 'all',
          claimStatus: fuState.createdFilterMode || 'all',
          search: fuState.createdSearch || '',
          company: fuState.createdCompany || '',
          branch: fuState.createdBranch || '',
          dateField: fuState.createdDateField || 'created_at',
          dateFrom: fuState.createdDateFrom || '',
          dateTo: fuState.createdDateTo || '',
          employeeId: fuState.createdEmployeeId || '',
          sortBy: fuState.createdSortBy || '',
          sortDir: fuState.createdSortDir || 'desc',
          page: Math.max(1, Number(fuState.createdPage || 1)),
          pageSize: 50,
          forceRefresh: Boolean(o.forceRefresh),
          silentRefresh: Boolean(o.silentRefresh),
          abortKey: 'fu:created'
        });
        if (seq !== createdQueueSeq || !container.isConnected) return;
        if (cRes && cRes.aborted) return;
        createdQueueLoading = false;
        if (cRes && cRes.success && cRes.data) {
          createdQueuePayload = cRes.data;
          createdQueueError = '';
          if (cRes.data.counts && cRes.data.counts.total !== undefined) {
            createdQueueCount = Number(cRes.data.counts.total || 0);
          }
          if (fuState.tab === 'created') {
            paintMyFollowUpsContent();
          } else {
            updateHeaderMeta();
          }
        } else {
          createdQueueError = (cRes && cRes.message) || (isEn ? 'Failed to load Created pickup queue.' : 'تعذر تحميل قائمة استلام تم الإنشاء.');
          if (fuState.tab === 'created') paintMyFollowUpsContent();
        }
      } catch (err) {
        if (seq !== createdQueueSeq || !container.isConnected) return;
        createdQueueLoading = false;
        createdQueueError = (err && err.message) || (isEn ? 'Connection error loading Created pickup queue.' : 'تعذر الاتصال بالخادم.');
        if (fuState.tab === 'created') paintMyFollowUpsContent();
      }
    }

    async function refreshMyFollowUpsData(refreshOpts) {
      var rOpts = refreshOpts || {};
      var isDragBusy = function () {
        return Boolean(
          (root.RGDragEngine && typeof root.RGDragEngine.isDragging === 'function' && root.RGDragEngine.isDragging()) ||
          document.documentElement.classList.contains('rg-dnd-active')
        );
      };
      if (isDragBusy()) {
        if (!container._rgPendingMyFuDragRefresh) {
          container._rgPendingMyFuDragRefresh = true;
          document.addEventListener('rg:dnd-ended', function () {
            container._rgPendingMyFuDragRefresh = false;
            setTimeout(function () {
              if (!container || !container.isConnected) return;
              if ((container._rgMyFuMoveInFlight || 0) > 0) return;
              refreshMyFollowUpsData(rOpts).catch(function () {});
            }, 180);
          }, { once: true });
        }
        return;
      }
      var seq = ++activeMyFuSeq;
      if (rOpts.prefetchedData && !rOpts.forceRefresh) {
        if ((container._rgMyFuMoveInFlight || 0) > 0) return;
        syncMyFuData(rOpts.prefetchedData);
        paintMyFollowUpsContent();
        if (canViewCreatedPickupTab && (fuState.tab === 'created' || createdQueuePayload !== null)) {
          loadCreatedPickupQueue({ silentRefresh: true, forceRefresh: false });
        }
        return;
      }
      var nextRes = await root.RGApi.callApi('getMyFollowUps', {
        forceRefresh: Boolean(rOpts.forceRefresh),
        silentRefresh: rOpts.silentRefresh !== false,
        abortKey: 'fu:my'
      });
      if (seq !== activeMyFuSeq || !container.isConnected) return;
      if (nextRes && nextRes.aborted) return;
      if (nextRes && nextRes.success && nextRes.data) {
        if ((container._rgMyFuMoveInFlight || 0) > 0) return;
        if (isDragBusy()) {
          document.addEventListener('rg:dnd-ended', function () {
            if (!container || !container.isConnected || (container._rgMyFuMoveInFlight || 0) > 0) return;
            syncMyFuData(nextRes.data);
            paintMyFollowUpsContent();
          }, { once: true });
          return;
        }
        syncMyFuData(nextRes.data);
        paintMyFollowUpsContent();
        if (canViewCreatedPickupTab && (fuState.tab === 'created' || createdQueuePayload !== null)) {
          loadCreatedPickupQueue({ silentRefresh: true, forceRefresh: Boolean(rOpts.forceRefresh) });
        }
      }
    }

    paintMyFollowUpsContent();
    if (canViewCreatedPickupTab && fuState.tab === 'created') {
      loadCreatedPickupQueue({ forceRefresh: false });
    }

    container.querySelectorAll('[data-myfu-tab]').forEach(function (tabBtn) {
      tabBtn.addEventListener('click', function () {
        var rawTab = tabBtn.getAttribute('data-myfu-tab');
        var nextTab = (rawTab === 'mentions' || rawTab === 'created') ? rawTab : 'assigned';
        if (fuState.tab !== nextTab) {
          fuState.tab = nextTab;
          if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
          paintMyFollowUpsContent();
          if (nextTab === 'created' && canViewCreatedPickupTab) {
            loadCreatedPickupQueue({ forceRefresh: true });
          }
        }
      });
    });

    container.querySelectorAll('[data-myfu-view]').forEach(function (vBtn) {
      vBtn.addEventListener('click', function () {
        var nextMode = vBtn.getAttribute('data-myfu-view') === 'kanban' ? 'kanban' : 'table';
        fuState.displayMode = nextMode;
        if (nextMode === 'kanban' && fuState.tab === 'mentions') {
          fuState.tab = 'assigned';
        }
        container.querySelectorAll('[data-myfu-view]').forEach(function (b) {
          b.classList.toggle('active', b.getAttribute('data-myfu-view') === nextMode);
        });
        if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
        paintMyFollowUpsContent();
      });
    });

    function buildMyFuColsAndRows() {
      if (fuState.tab === 'created' && canViewCreatedPickupTab) {
        var cItems = (createdQueuePayload && Array.isArray(createdQueuePayload.items)) ? createdQueuePayload.items : [];
        var cCols = [
          { key: 'reservationNumber', label: isEn ? 'Booking #' : 'رقم الحجز', formatType: 'ltr', widthWeight: 1.0 },
          { key: 'customerName', label: isEn ? 'Customer' : 'العميل', widthWeight: 1.25 },
          { key: 'customerPhone', label: isEn ? 'Phone' : 'الجوال', formatType: 'ltr', widthWeight: 1.0 },
          { key: 'companyName', label: isEn ? 'Company' : 'الشركة', widthWeight: 1.05 },
          { key: 'carName', label: isEn ? 'Vehicle' : 'السيارة', widthWeight: 1.1 },
          { key: 'totalAmount', label: isEn ? 'Amount' : 'الإجمالي', formatType: 'number', summable: true, widthWeight: 0.75 },
          { key: 'claimStatusText', label: isEn ? 'Claim Status' : 'حالة الاستلام', widthWeight: 1.15 },
          { key: 'lastUpdateText', label: isEn ? 'Last Update' : 'آخر تحديث', widthWeight: 1.7 }
        ];
        var cRows = cItems.map(function (r) {
          var clId = String(r.createdClaimedById || '').trim();
          var clName = String(r.createdClaimedByName || '').trim();
          var isUncl = !clId && String(r.createdWorkflowState || 'created') === 'created';
          var isMineR = Boolean(currentEmpId && clId === currentEmpId);
          return {
            reservationNumber: r.reservationNumber || r.id || '-',
            customerName: r.customerName || '-',
            customerPhone: r.customerPhone || '-',
            companyName: (r.companyName || '-') + (r.branchName ? (' / ' + r.branchName) : ''),
            carName: formatCarNameDisplay(r.carName),
            totalAmount: Number(r.totalAmount || 0),
            claimStatusText: isUncl
              ? (isEn ? 'Available' : 'متاح للاستلام')
              : (isMineR ? (isEn ? 'Claimed by Me' : 'مستلم بواسطتي') : (clName || clId)),
            lastUpdateText: r.lastUpdateText || '-'
          };
        });
        return { myCols: cCols, myRows: cRows, isCreatedExport: true, cCounts: (createdQueuePayload && createdQueuePayload.counts) || {} };
      }
      var myCols = [
        { key: 'reservationNumber', label: isEn ? 'Booking #' : 'رقم الحجز', formatType: 'ltr', widthWeight: 1.0 },
        { key: 'customerName', label: isEn ? 'Customer' : 'العميل', widthWeight: 1.3 },
        { key: 'customerPhone', label: isEn ? 'Phone' : 'الجوال', formatType: 'ltr', widthWeight: 1.05 },
        { key: 'carName', label: isEn ? 'Vehicle' : 'السيارة', widthWeight: 1.2 },
        { key: 'internalStatus', label: isEn ? 'Status' : 'الحالة', widthWeight: 0.95 },
        { key: 'noAnswerCount', label: isEn ? 'No Answer' : 'لم يرد', formatType: 'number', summable: true, widthWeight: 0.65 },
        { key: 'lastUpdateText', label: isEn ? 'Last Update' : 'آخر تحديث', widthWeight: 1.8 }
      ];
      var myRows = assigned.map(function (r) {
        return {
          reservationNumber: r.reservationNumber || '-',
          customerName: r.customerName || '-',
          customerPhone: r.customerPhone || '-',
          carName: r.carName || '-',
          internalStatus: r.internalStatus || r.originalStatusAr || '-',
          noAnswerCount: Number(r.noAnswerCount || 0),
          lastUpdateText: r.lastUpdateText || '-'
        };
      });
      return { myCols: myCols, myRows: myRows, isCreatedExport: false };
    }

    function triggerMyFuPdf() {
      if (!root.RGReports || typeof root.RGReports.openPdfStudio !== 'function') {
        ctx.toast(isEn ? 'PDF Studio is unavailable.' : 'وحدة تصدير PDF غير متاحة.', true);
        return;
      }
      var dataMy = buildMyFuColsAndRows();
      if (dataMy.isCreatedExport) {
        var cc = dataMy.cCounts || {};
        root.RGReports.openPdfStudio({
          ctx: ctx,
          title: isEn ? 'Created Pickup Queue' : 'تقرير قائمة استلام حجوزات تم الإنشاء',
          filename: 'rental-gate-created-pickup.pdf',
          scopeKey: 'my_followups_created',
          availableColumns: dataMy.myCols,
          columns: dataMy.myCols,
          rows: dataMy.myRows.map(function (r) { return Object.assign({}, r, { totalAmount: String(r.totalAmount) }); }),
          summaryItems: [
            { label: isEn ? 'Total in Queue' : 'إجمالي القائمة', value: String(Number(cc.total || dataMy.myRows.length)) },
            { label: isEn ? 'Available' : 'متاح للاستلام', value: String(Number(cc.unclaimedCount || 0)) },
            { label: isEn ? 'Claimed by Me' : 'المستلمة بواسطتي', value: String(Number(cc.myClaimedCount || 0)) }
          ],
          initialSettings: { orientation: 'landscape', paperSize: 'a4' }
        });
        return;
      }
      var pdfRows = dataMy.myRows.map(function (r) {
        return Object.assign({}, r, { noAnswerCount: String(r.noAnswerCount) });
      });
      var myNotes = followUps.filter(function (f) { return Boolean(f.notes || f.action); }).map(function (f) {
        var headerLine = (f.reservationNumber || '-') + ' — ' + (f.customerName || '-') + ' [' + (f.status || '-') + '] (' + (f.followUpDate || '-') + ' ' + fmtTime(f.followUpTime, ctx) + ')';
        return headerLine + '\n' + (f.action || '') + (f.notes ? ('\n' + f.notes) : '');
      });
      root.RGReports.openPdfStudio({
        ctx: ctx,
        title: isEn ? ('My Follow-Ups — ' + (currentUser.name || '')) : ('تقرير متابعاتي — ' + (currentUser.name || '')),
        filename: 'rental-gate-my-followups.pdf',
        scopeKey: 'my_followups',
        availableColumns: dataMy.myCols,
        columns: dataMy.myCols,
        rows: pdfRows,
        summaryItems: [
          { label: isEn ? 'My Assigned Bookings' : 'حجوزاتي المستلمة', value: String(assigned.length) },
          { label: isEn ? 'Pinned Critical' : 'الحجوزات المثبتة', value: String(pinnedReservations.length) },
          { label: isEn ? 'Follow-Up Log Entries' : 'سجلات المتابعة', value: String(followUps.length) }
        ],
        extraSections: myNotes.length ? [{
          title: isEn ? ('Follow-Up Actions & Notes (' + myNotes.length + ')') : ('تفاصيل وملاحظات المتابعات (' + myNotes.length + ')'),
          isNotes: true,
          lines: myNotes
        }] : [],
        initialSettings: { orientation: 'landscape', paperSize: 'a4' }
      });
    }

    async function triggerMyFuExcel() {
      if (!root.RGReports || typeof root.RGReports.exportExcelWorkbook !== 'function') {
        ctx.toast(isEn ? 'Excel export module is unavailable.' : 'وحدة تصدير Excel غير متاحة.', true);
        return;
      }
      var dataMy = buildMyFuColsAndRows();
      if (dataMy.isCreatedExport) {
        var cc = dataMy.cCounts || {};
        var crTitle = isEn ? 'Created Pickup Queue' : 'تقرير قائمة استلام حجوزات تم الإنشاء';
        var crSheets = [{
          name: isEn ? 'Created Pickup' : 'استلام تم الإنشاء',
          title: crTitle,
          summaryItems: [
            { label: isEn ? 'Total in Queue' : 'إجمالي القائمة', value: Number(cc.total || dataMy.myRows.length) },
            { label: isEn ? 'Available' : 'متاح للاستلام', value: Number(cc.unclaimedCount || 0) },
            { label: isEn ? 'Claimed by Me' : 'المستلمة بواسطتي', value: Number(cc.myClaimedCount || 0) }
          ],
          headers: dataMy.myCols,
          rows: dataMy.myRows
        }];
        var crXlRes = await root.RGReports.exportExcelWorkbook(crSheets, 'rental-gate-created-pickup.xlsx', {
          lang: ctx.lang,
          title: crTitle
        });
        if (crXlRes && crXlRes.studioOpened) return;
        ctx.toast(isEn ? 'Created Pickup exported to Excel.' : 'تم تصدير قائمة استلام تم الإنشاء إلى ملف Excel بنجاح.');
        return;
      }
      var repTitle = isEn ? ('My Follow-Ups — ' + (currentUser.name || '')) : ('تقرير متابعاتي — ' + (currentUser.name || ''));
      var fuLogCols = [
        { key: 'reservationNumber', label: isEn ? 'Booking #' : 'رقم الحجز', formatType: 'ltr' },
        { key: 'customerName', label: isEn ? 'Customer' : 'العميل' },
        { key: 'status', label: isEn ? 'Status' : 'الحالة' },
        { key: 'action', label: isEn ? 'Action' : 'الإجراء' },
        { key: 'notes', label: isEn ? 'Notes' : 'الملاحظات' },
        { key: 'dateTimeText', label: isEn ? 'Date & Time' : 'التاريخ والوقت', formatType: 'ltr' }
      ];
      var fuLogRows = followUps.map(function (f) {
        var dStr = (core && core.formatDisplayDate ? core.formatDisplayDate(f.followUpDate) : f.followUpDate) || '-';
        return {
          reservationNumber: f.reservationNumber || '-',
          customerName: f.customerName || '-',
          status: f.status || '-',
          action: f.action || '-',
          notes: f.notes || '-',
          dateTimeText: dStr + (f.followUpTime ? (' ' + fmtTime(f.followUpTime, ctx)) : '')
        };
      });
      var sheets = [{
        name: isEn ? 'My Bookings' : 'حجوزاتي المستلمة',
        title: repTitle,
        summaryItems: [
          { label: isEn ? 'My Assigned Bookings' : 'حجوزاتي المستلمة', value: assigned.length },
          { label: isEn ? 'Pinned Critical' : 'الحجوزات المثبتة', value: pinnedReservations.length },
          { label: isEn ? 'Follow-Up Entries' : 'سجلات المتابعة', value: followUps.length }
        ],
        headers: dataMy.myCols,
        rows: dataMy.myRows
      }];
      if (fuLogRows.length || assigned.length === 0) {
        sheets.push({
          name: isEn ? 'Follow-Up Log' : 'سجل متابعاتي',
          title: isEn ? 'My Follow-Up Log & Notes' : 'سجل وملاحظات متابعاتي',
          headers: fuLogCols,
          rows: fuLogRows
        });
      }
      var xlRes = await root.RGReports.exportExcelWorkbook(sheets, 'rental-gate-my-followups.xlsx', {
        lang: ctx.lang,
        title: repTitle
      });
      if (xlRes && xlRes.studioOpened) return;
      ctx.toast(isEn ? 'My Follow-Ups exported to Excel.' : 'تم تصدير متابعاتي إلى ملف Excel بنجاح.');
    }

    var myFuExportWrap = document.getElementById('myfu-export-wrap');
    if (myFuExportWrap && root.RGExportMenu) {
      root.RGExportMenu.bind(myFuExportWrap, {
        onPdf: triggerMyFuPdf,
        onExcel: triggerMyFuExcel,
        onError: function (err) {
          ctx.toast((err && err.message) || (isEn ? 'Export failed.' : 'تعذر تنفيذ التصدير.'), true);
        }
      });
    }
    var myFuPdfBtn = document.getElementById('myfu-export-pdf');
    if (myFuPdfBtn) {
      myFuPdfBtn.addEventListener('click', triggerMyFuPdf);
    }

    var myFuIcsBtn = document.getElementById('myfu-ics-btn');
    if (myFuIcsBtn) {
      myFuIcsBtn.addEventListener('click', function () {
        if (!core.buildReservationIcsEvents || !core.buildIcsCalendarContent) return;
        var events = [];
        assigned.forEach(function (r) {
          events = events.concat(core.buildReservationIcsEvents(r, ctx.lang || 'ar'));
        });
        if (!events.length) {
          ctx.toast('لا توجد مواعيد متاحة للتصدير.', true);
          return;
        }
        var ics = core.buildIcsCalendarContent(events, 'Rental Gate My Follow-Ups');
        if (ctx.downloadIcsFile) {
          ctx.downloadIcsFile('my-followups-schedule.ics', ics);
        } else if (root.RGApp && root.RGApp.downloadIcsFile) {
          root.RGApp.downloadIcsFile('my-followups-schedule.ics', ics);
        }
        ctx.toast('تم تصدير جدول متابعاتك إلى تقويم .ics.');
      });
    }

    function scheduleMyFuRefreshWhenIdle(rOpts) {
      var activeEl = document.activeElement;
      if (activeEl && container.contains(activeEl) && /^(INPUT|TEXTAREA|SELECT)$/.test(activeEl.tagName)) {
        if (!container._rgPendingMyFuDelta) {
          container._rgPendingMyFuDelta = true;
          container.addEventListener('focusout', function onBlurMyFuDelta() {
            setTimeout(function () {
              if (!container || !container.isConnected) return;
              var curAct = document.activeElement;
              if (curAct && container.contains(curAct) && /^(INPUT|TEXTAREA|SELECT)$/.test(curAct.tagName)) {
                container.addEventListener('focusout', onBlurMyFuDelta, { once: true });
                return;
              }
              container._rgPendingMyFuDelta = false;
              refreshMyFollowUpsData(rOpts || { silentRefresh: true, forceRefresh: true }).catch(function () {});
            }, 120);
          }, { once: true });
        }
        return Promise.resolve();
      }
      return refreshMyFollowUpsData(rOpts || { silentRefresh: true, forceRefresh: true });
    }

    container._rgRefreshDataOnly = function (refreshOpts) {
      var rOpts = refreshOpts || {};
      if (!rOpts.manual) {
        var activeEl = document.activeElement;
        if (activeEl && container.contains(activeEl) && /^(INPUT|TEXTAREA|SELECT)$/.test(activeEl.tagName)) {
          return scheduleMyFuRefreshWhenIdle({ silentRefresh: true, forceRefresh: true });
        }
      }
      return refreshMyFollowUpsData({
        silentRefresh: rOpts.silent !== false,
        forceRefresh: Boolean(rOpts.forceRefresh),
        prefetchedData: rOpts.prefetchedData
      });
    };

    if (!container._rgMyFuDeltaBound) {
      container._rgMyFuDeltaBound = true;
      var onMyFuDelta = function (ev) {
        if (!container || !container.isConnected) {
          document.removeEventListener('rg:deltasync', onMyFuDelta);
          return;
        }
        var d = (ev && ev.detail) || {};
        var relevant = Boolean(
          (Array.isArray(d.changedFollowUps) && d.changedFollowUps.length > 0) ||
          (Array.isArray(d.deletedFollowUpIds) && d.deletedFollowUpIds.length > 0) ||
          (Array.isArray(d.changedReservations) && d.changedReservations.length > 0) ||
          (Array.isArray(d.deletedReservationIds) && d.deletedReservationIds.length > 0) ||
          (Array.isArray(d.changedEmployees) && d.changedEmployees.length > 0) ||
          (Array.isArray(d.deletedEmployeeIds) && d.deletedEmployeeIds.length > 0) ||
          Boolean(d.deletedAllReservationsBefore) ||
          Boolean(d.changedSettings)
        );
        if (!relevant) return;
        scheduleMyFuRefreshWhenIdle({ silentRefresh: true, forceRefresh: true }).catch(function () {});
      };
      document.addEventListener('rg:deltasync', onMyFuDelta);
    }
  }

  async function renderTeamFollowUps(container, ctx) {
    var t = ctx.t;
    var isEn = ctx.lang === 'en';
    var core = root.RGCrmCore || {};
    var state = ctx.state.teamFollowUps || { employeeId: '', status: '', date: '', page: 1 };
    state.page = Math.max(1, Number(state.page || 1));
    var teamPageSize = 20;
    ctx.state.teamFollowUps = state;
    if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();

    var empState2 = (root.RGApp && root.RGApp.getEmployeesState) ? root.RGApp.getEmployeesState() : null;
    var hasPreloadedEmps2 = Boolean(empState2 && empState2.loaded && Array.isArray(empState2.items) && empState2.items.length > 0);
    var [empRes, fuRes, empDetailRes] = await Promise.all([
      hasPreloadedEmps2 ? Promise.resolve({ success: true, data: { items: empState2.items } }) : root.RGApi.callApi('getEmployees', {}),
      root.RGApi.callApi('getTeamFollowUps', Object.assign({}, state, { page: state.page, pageSize: teamPageSize, abortKey: 'fu:team' })),
      state.employeeId ? root.RGApi.callApi('getEmployeeDetails', { employeeId: state.employeeId, abortKey: 'fu:empDet' }) : Promise.resolve(null)
    ]);
    if (fuRes && fuRes.aborted) return;
    var employees = (empRes.success && empRes.data && empRes.data.items) || [];
    var fuLoadErr = (!fuRes || !fuRes.success) ? ((fuRes && fuRes.message) || 'تعذر تحميل متابعات الفريق.') : '';
    var items = (fuRes && fuRes.success && fuRes.data && fuRes.data.items) || [];
    var totalItems = Number((fuRes && fuRes.success && fuRes.data && fuRes.data.total != null) ? fuRes.data.total : items.length);
    var empDetails = (empDetailRes && empDetailRes.success) ? empDetailRes.data : null;

    var currentUser = (root.RGAuth && root.RGAuth.getUser) ? root.RGAuth.getUser() : null;
    var currentEmpIdTeam = (currentUser && currentUser.id) || '';
    var canEditAnyFollowUpTeam = Boolean(currentUser && core && core.canUserPerform && core.canUserPerform(currentUser, 'edit_any_followup'));
    var canReassign = Boolean(currentUser && core && core.canUserPerform && core.canUserPerform(currentUser, 'assign_employees'));
    var canExportPdfTeam = !core.canUserUseActionButton || core.canUserUseActionButton(currentUser, 'act_export_pdf');
    var canExportExcelTeam = !core.canUserUseActionButton || core.canUserUseActionButton(currentUser, 'act_export_excel');
    var activeTfuSeq = 0;

    container.innerHTML =
      '<div class="surface-card">' +
        '<div class="section-header">' +
          '<div><h2 class="section-title">' + t('nav_team_followups') + '</h2><p class="section-subtitle">سجل متابعات الفريق بالكامل — اضغط على أي حجز للاطلاع على كامل التفاصيل</p></div>' +
          '<div class="toolbar-actions">' +
            ((root.RGExportMenu && (canExportPdfTeam || canExportExcelTeam))
              ? root.RGExportMenu.renderHtml({
                  wrapId: 'tfu-export-wrap',
                  btnId: 'tfu-export-btn',
                  small: true,
                  canPdf: canExportPdfTeam,
                  canExcel: canExportExcelTeam,
                  lang: ctx.lang
                })
              : (canExportPdfTeam ? '<button type="button" class="btn btn-sm btn-charcoal" id="tfu-export-pdf">' + (isEn ? 'Export PDF' : 'تصدير PDF') + '</button>' : '')) +
            (canReassign ? '<button type="button" class="btn btn-sm" id="tfu-bulk-reassign-btn"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg> تحويل جماعي للوردية</button>' : '') +
            '<button type="button" class="btn btn-sm btn-primary' + (state.employeeId ? '' : ' hidden') + '" id="tfu-open-emp-profile">فتح ملف عملاء الموظف بالكامل</button>' +
          '</div>' +
        '</div>' +
        '<div class="filter-grid">' +
          '<select class="select" id="tfu-emp" aria-label="الموظف"><option value="">جميع الموظفين</option>' +
            employees.map(function (e) { return '<option value="' + esc(e.id) + '"' + (state.employeeId === e.id ? ' selected' : '') + '>' + esc(e.name) + '</option>'; }).join('') +
          '</select>' +
          '<select class="select" id="tfu-status" aria-label="الحالة"><option value="">جميع الحالات</option>' +
            (core.WORKFLOW_STATUS_OPTIONS || core.FOLLOWUP_STATUSES || []).map(function (s) { return '<option value="' + esc(s) + '"' + (state.status === s ? ' selected' : '') + '>' + esc(s) + '</option>'; }).join('') +
          '</select>' +
          '<input type="date" class="input" id="tfu-date" value="' + esc(state.date || '') + '" aria-label="التاريخ">' +
          '<button type="button" class="btn btn-sm" id="tfu-reset">إعادة ضبط</button>' +
        '</div>' +
        '<div id="tfu-results-region"></div>' +
      '</div>';

    function paintTeamFollowUpsResults() {
      var empBtn = container.querySelector('#tfu-open-emp-profile');
      if (empBtn) {
        empBtn.classList.toggle('hidden', !state.employeeId);
      }
      var resultsRegion = container.querySelector('#tfu-results-region');
      if (!resultsRegion) return;

      resultsRegion.innerHTML =
        (empDetails ? (
          '<div style="margin-bottom:18px;">' +
            '<h3 style="margin:0 0 10px;font-size:14.5px;">عملاء وحجوزات ' + esc(empDetails.employee.name) + ' (' + empDetails.assignedReservations.length + ')</h3>' +
            (empDetails.assignedReservations.length === 0
              ? '<div class="empty-state" style="padding:16px;">لا توجد حجوزات مسندة لهذا الموظف.</div>'
              : '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:10px;">' +
                  empDetails.assignedReservations.map(function (r) {
                    var story = r.latestFollowUp ? (r.latestFollowUp.status + ': ' + r.latestFollowUp.action) : (r.lastUpdateText || 'بانتظار المتابعة');
                    return '<button type="button" class="interactive-res-card tfu-open-res" data-res-id="' + esc(r.id) + '">' +
                      '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;width:100%;">' +
                        '<strong class="mono" dir="ltr">' + esc(r.reservationNumber) + '</strong>' +
                        '<span class="status-tag ' + statusClass(r.internalStatus) + '">' + esc(r.internalStatus) + '</span>' +
                      '</div>' +
                      '<div style="font-weight:600;"><span class="rg-customer-link" data-cust-id="' + esc(r.customerId || '') + '" data-res-id="' + esc(r.id) + '" data-phone="' + esc(r.customerPhone || '') + '">' + esc(r.customerName) + '</span> <span class="mono cell-phone" dir="ltr" style="font-size:12px;color:var(--text-muted);">(' + esc(r.customerPhone) + ')</span></div>' +
                      '<div class="res-story-box"><strong>ما حدث:</strong> ' + fmtMention(story, employees) + '</div>' +
                      '<div style="font-size:12px;color:var(--brand-primary);font-weight:700;">عرض تفاصيل الحجز ←</div>' +
                    '</button>';
                  }).join('') +
                '</div>') +
          '</div>'
        ) : '') +
        (fuLoadErr
          ? '<div class="rg-error-banner" role="alert"><div class="rg-error-banner-body"><div class="rg-error-banner-title">' + (isEn ? 'Failed to load follow-ups' : 'تعذر تحميل المتابعات') + '</div><div class="rg-error-banner-msg">' + esc(fuLoadErr) + '</div></div><button type="button" class="btn btn-sm btn-primary" id="tfu-retry-btn">' + (isEn ? 'Retry' : 'إعادة المحاولة') + '</button></div>'
          : (items.length === 0
          ? '<div class="rg-empty-state is-compact">' +
              '<div class="rg-empty-icon"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/></svg></div>' +
              '<h4 class="rg-empty-title">لا توجد متابعات مطابقة</h4>' +
              '<p class="rg-empty-desc">جرّب تغيير الموظف أو الحالة أو التاريخ لعرض سجل متابعات الفريق.</p>' +
            '</div>'
          : '<div class="table-wrap"><table class="data-table"><thead><tr>' +
              '<th>رقم الحجز</th><th>العميل</th><th>الموظف</th><th>الحالة</th><th>الإجراء</th><th>الملاحظات</th><th>التاريخ والوقت</th><th>تفاصيل الحجز</th>' +
            '</tr></thead><tbody>' +
              items.map(function (f) {
                var canDeleteTeamFu = Boolean(canEditAnyFollowUpTeam || (f.employeeId && f.employeeId === currentEmpIdTeam));
                return '<tr>' +
                  '<td class="mono"><button type="button" class="btn-link-inline tfu-open-res" dir="ltr" data-res-id="' + esc(f.reservationId) + '">' + esc(f.reservationNumber) + '</button></td>' +
                  '<td><button type="button" class="rg-customer-link" data-res-id="' + esc(f.reservationId) + '">' + esc(f.customerName) + '</button></td>' +
                  '<td><button type="button" class="btn-link-inline tfu-open-emp" data-emp-id="' + esc(f.employeeId) + '">' + esc(f.employeeName) + '</button></td>' +
                  '<td><span class="status-tag ' + statusClass(f.status) + '">' + esc(f.status) + '</span></td>' +
                  '<td><div class="cell-clamp-2" title="' + esc(f.action || '') + '">' + fmtMention(f.action, employees) + '</div></td>' +
                  '<td><div class="cell-clamp-2" title="' + esc(f.notes || '') + '">' + (f.notes ? fmtMention(f.notes, employees) : '-') + '</div></td>' +
                  '<td class="mono tabular-nums" dir="ltr" style="white-space:nowrap;">' + esc((core && core.formatDisplayDate ? core.formatDisplayDate(f.followUpDate) : f.followUpDate) || '-') + (f.followUpTime ? ' ' + esc(fmtTime(f.followUpTime, ctx)) : '') + '</td>' +
                  '<td class="table-actions-cell"><div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
                    '<button type="button" class="btn btn-sm btn-primary tfu-open-res" data-res-id="' + esc(f.reservationId) + '">التفاصيل</button>' +
                    (canDeleteTeamFu ? '<button type="button" class="btn btn-sm btn-danger tfu-delete-fu" data-fu-id="' + esc(f.id) + '" data-res-id="' + esc(f.reservationId) + '" data-confirm="0" aria-label="' + (isEn ? 'Delete follow-up' : 'حذف المتابعة') + '">' + (isEn ? 'Delete' : 'حذف') + '</button>' : '') +
                  '</div></td>' +
                '</tr>';
              }).join('') +
            '</tbody></table></div>') +
          (core && typeof core.renderResultsCounterHtml === 'function'
            ? core.renderResultsCounterHtml({
                id: 'tfu-results-counter',
                total: totalItems,
                displayedCount: items.length,
                page: state.page,
                pageSize: teamPageSize,
                isFiltered: Boolean(state.employeeId || state.status || state.date),
                lang: ctx && ctx.lang,
                entityLabelAr: 'متابعة',
                entityLabelEn: 'follow-ups'
              })
            : '') +
          (function () {
            var tp = Math.max(1, Math.ceil(totalItems / teamPageSize));
            if (tp <= 1) return '';
            return '<div class="pagination-bar" style="margin-top:8px;">' +
              '<span class="meta-inline">' + (isEn ? 'Page ' : 'صفحة ') + state.page + (isEn ? ' of ' : ' من ') + tp + '</span>' +
              '<div style="display:flex;gap:8px;">' +
                '<button type="button" class="btn btn-sm" id="tfu-prev-page"' + (state.page <= 1 ? ' disabled' : '') + '>' + (isEn ? 'Previous' : 'السابق') + '</button>' +
                '<button type="button" class="btn btn-sm" id="tfu-next-page"' + (state.page >= tp ? ' disabled' : '') + '>' + (isEn ? 'Next' : 'التالي') + '</button>' +
              '</div>' +
            '</div>';
          })()
        );

      var tfuPrevBtn = resultsRegion.querySelector('#tfu-prev-page');
      if (tfuPrevBtn) {
        tfuPrevBtn.addEventListener('click', function () {
          if (state.page > 1) {
            state.page -= 1;
            if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
            refreshTeamFollowUpsRegion({ forceRefresh: true });
          }
        });
      }
      var tfuNextBtn = resultsRegion.querySelector('#tfu-next-page');
      if (tfuNextBtn) {
        tfuNextBtn.addEventListener('click', function () {
          var tp = Math.max(1, Math.ceil(totalItems / teamPageSize));
          if (state.page < tp) {
            state.page += 1;
            if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
            refreshTeamFollowUpsRegion({ forceRefresh: true });
          }
        });
      }

      var tfuRetryBtn = resultsRegion.querySelector('#tfu-retry-btn');
      if (tfuRetryBtn) {
        tfuRetryBtn.addEventListener('click', function () {
          refreshTeamFollowUpsRegion({ forceRefresh: true });
        });
      }

      resultsRegion.querySelectorAll('.tfu-open-res').forEach(function (btn) {
        btn.addEventListener('click', function () {
          root.RGReservations.openReservationDrawer(btn.getAttribute('data-res-id'), ctx, employees, function () {
            refreshTeamFollowUpsRegion({ silentRefresh: true, forceRefresh: true });
          });
        });
      });

      resultsRegion.querySelectorAll('.tfu-open-emp').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var eid = btn.getAttribute('data-emp-id');
          if (root.RGEmployees && root.RGEmployees.openEmployeeDetailsDrawer) {
            root.RGEmployees.openEmployeeDetailsDrawer(eid, ctx, employees, function () {
              refreshTeamFollowUpsRegion({ silentRefresh: true, forceRefresh: true });
            });
          }
        });
      });

      resultsRegion.querySelectorAll('.tfu-delete-fu').forEach(function (btn) {
        btn.addEventListener('click', function () {
          if (btn.getAttribute('data-confirm') !== '1') {
            btn.setAttribute('data-confirm', '1');
            btn.textContent = isEn ? 'Confirm?' : 'تأكيد الحذف؟';
            setTimeout(function () {
              if (document.body.contains(btn)) {
                btn.setAttribute('data-confirm', '0');
                btn.textContent = isEn ? 'Delete' : 'حذف';
              }
            }, 4000);
            return;
          }
          var fuId = btn.getAttribute('data-fu-id');
          var resId = btn.getAttribute('data-res-id') || '';
          if (!fuId) return;
          var execLock = function (fn) {
            if (root.RGApp && root.RGApp.withActionLock) {
              return root.RGApp.withActionLock(btn, 'deleteFollowUp:' + fuId, fn, { spamAction: 'deleteFollowUp', spamSig: 'deleteFollowUp:' + fuId });
            }
            return Promise.resolve().then(fn);
          };
          execLock(function () {
            if (root.RGApi.applyOptimisticMutation) {
              root.RGApi.applyOptimisticMutation('deleteFollowUp', { followUpId: fuId, reservationId: resId }, currentUser);
            }
            items = items.filter(function (x) { return x && x.id !== fuId; });
            paintTeamFollowUpsResults();
            ctx.toast(isEn ? 'Follow-up deleted.' : 'تم حذف المتابعة بنجاح.');
            return root.RGApi.callApi('deleteFollowUp', {
              followUpId: fuId,
              reservationId: resId,
              _keepOptimisticCache: true,
              _spamChecked: true
            }).then(function (resp) {
              if (resp && resp.success) {
                ctx.refreshNotifications();
              } else {
                ctx.toast((resp && resp.message) || (isEn ? 'Failed to delete follow-up.' : 'تعذر حذف المتابعة.'), true);
                refreshTeamFollowUpsRegion({ silentRefresh: true, forceRefresh: true });
              }
            }).catch(function () {
              ctx.toast(isEn ? 'Network error deleting follow-up.' : 'تعذر الاتصال بالخادم أثناء حذف المتابعة.', true);
              refreshTeamFollowUpsRegion({ silentRefresh: true, forceRefresh: true });
            });
          });
        });
      });
    }

    async function refreshTeamFollowUpsRegion(refreshOpts) {
      var rOpts = refreshOpts || {};
      var seq = ++activeTfuSeq;
      var resultsRegion = container.querySelector('#tfu-results-region');
      if (resultsRegion && !rOpts.silentRefresh && items.length === 0) {
        resultsRegion.innerHTML = '<div class="rg-skeleton-table"><div class="rg-skeleton-row"></div><div class="rg-skeleton-row"></div><div class="rg-skeleton-row"></div></div>';
      }

      if (rOpts.prefetchedData && Array.isArray(rOpts.prefetchedData.items) && !rOpts.forceRefresh) {
        var nextEmpDetail = state.employeeId
          ? await root.RGApi.callApi('getEmployeeDetails', { employeeId: state.employeeId, silentRefresh: true, abortKey: 'fu:empDet' })
          : null;
        if (seq !== activeTfuSeq || !container.isConnected) return;
        items = (core && core.filterTeamFollowUpsList)
          ? core.filterTeamFollowUpsList(rOpts.prefetchedData.items, state)
          : rOpts.prefetchedData.items;
        fuLoadErr = '';
        empDetails = (nextEmpDetail && nextEmpDetail.success) ? nextEmpDetail.data : null;
        paintTeamFollowUpsResults();
        return;
      }

      var [nextFuRes, nextEmpDetailRes] = await Promise.all([
        root.RGApi.callApi('getTeamFollowUps', Object.assign({}, state, {
          forceRefresh: Boolean(rOpts.forceRefresh),
          silentRefresh: Boolean(rOpts.silentRefresh),
          abortKey: 'fu:team'
        })),
        state.employeeId
          ? root.RGApi.callApi('getEmployeeDetails', {
              employeeId: state.employeeId,
              forceRefresh: Boolean(rOpts.forceRefresh),
              silentRefresh: Boolean(rOpts.silentRefresh),
              abortKey: 'fu:empDet'
            })
          : Promise.resolve(null)
      ]);
      if (seq !== activeTfuSeq || !container.isConnected) return;
      if (nextFuRes && nextFuRes.aborted) return;

      if (nextFuRes && nextFuRes.success && nextFuRes.data) {
        fuLoadErr = '';
        items = nextFuRes.data.items || [];
        totalItems = Number(nextFuRes.data.total != null ? nextFuRes.data.total : items.length);
      } else if (!rOpts.silentRefresh || items.length === 0) {
        fuLoadErr = (nextFuRes && nextFuRes.message) || 'تعذر تحميل متابعات الفريق.';
      }
      empDetails = (nextEmpDetailRes && nextEmpDetailRes.success) ? nextEmpDetailRes.data : (state.employeeId ? empDetails : null);
      paintTeamFollowUpsResults();
    }

    paintTeamFollowUpsResults();

    ['tfu-emp', 'tfu-status', 'tfu-date'].forEach(function (id) {
      document.getElementById(id).addEventListener('change', function () {
        state.employeeId = document.getElementById('tfu-emp').value;
        state.status = document.getElementById('tfu-status').value;
        state.date = document.getElementById('tfu-date').value;
        state.page = 1;
        if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
        refreshTeamFollowUpsRegion();
      });
    });

    document.getElementById('tfu-reset').addEventListener('click', function () {
      state.employeeId = '';
      state.status = '';
      state.date = '';
      state.page = 1;
      document.getElementById('tfu-emp').value = '';
      document.getElementById('tfu-status').value = '';
      document.getElementById('tfu-date').value = '';
      if (ctx && ctx.saveRouteFilters) ctx.saveRouteFilters();
      refreshTeamFollowUpsRegion();
    });

    var openEmpBtn = document.getElementById('tfu-open-emp-profile');
    if (openEmpBtn && root.RGEmployees && root.RGEmployees.openEmployeeDetailsDrawer) {
      openEmpBtn.addEventListener('click', function () {
        root.RGEmployees.openEmployeeDetailsDrawer(state.employeeId, ctx, employees, function () {
          refreshTeamFollowUpsRegion({ silentRefresh: true, forceRefresh: true });
        });
      });
    }

    function buildTeamFuPayload() {
      var tfuCols = [
        { key: 'reservationNumber', label: isEn ? 'Booking #' : 'رقم الحجز', formatType: 'ltr', widthWeight: 0.95 },
        { key: 'customerName', label: isEn ? 'Customer' : 'العميل', widthWeight: 1.2 },
        { key: 'employeeName', label: isEn ? 'Employee' : 'الموظف', widthWeight: 1.0 },
        { key: 'status', label: isEn ? 'Status' : 'الحالة', widthWeight: 0.9 },
        { key: 'action', label: isEn ? 'Action' : 'الإجراء', widthWeight: 1.5 },
        { key: 'notes', label: isEn ? 'Notes' : 'الملاحظات', widthWeight: 1.6 },
        { key: 'dateTimeText', label: isEn ? 'Date & Time' : 'التاريخ والوقت', formatType: 'ltr', widthWeight: 1.1 }
      ];
      var tfuRows = items.map(function (f) {
        var dStr = (core && core.formatDisplayDate ? core.formatDisplayDate(f.followUpDate) : f.followUpDate) || '-';
        return {
          reservationNumber: f.reservationNumber || '-',
          customerName: f.customerName || '-',
          employeeName: f.employeeName || '-',
          status: f.status || '-',
          action: f.action || '-',
          notes: f.notes || '-',
          dateTimeText: dStr + (f.followUpTime ? (' ' + fmtTime(f.followUpTime, ctx)) : '')
        };
      });
      var uniqueBookingsCount = Object.keys(items.reduce(function (m, x) { if (x.reservationId || x.reservationNumber) m[x.reservationId || x.reservationNumber] = 1; return m; }, {})).length;
      var notesRecordedCount = items.filter(function (f) { return Boolean(String(f.notes || '').trim()); }).length;
      var filterParts = [
        state.employeeId ? ((isEn ? 'Employee: ' : 'الموظف: ') + ((employees.find(function (e) { return e.id === state.employeeId; }) || {}).name || state.employeeId)) : '',
        state.status ? ((isEn ? 'Status: ' : 'الحالة: ') + state.status) : ''
      ].filter(Boolean).join(' · ');
      return {
        tfuCols: tfuCols,
        tfuRows: tfuRows,
        uniqueBookingsCount: uniqueBookingsCount,
        notesRecordedCount: notesRecordedCount,
        periodText: state.date || (isEn ? 'All Dates' : 'كافة التواريخ'),
        filtersText: filterParts
      };
    }

    function triggerTeamFuPdf() {
      if (!root.RGReports || typeof root.RGReports.openPdfStudio !== 'function') {
        ctx.toast(isEn ? 'PDF Studio is unavailable.' : 'وحدة تصدير PDF غير متاحة.', true);
        return;
      }
      var dataTfu = buildTeamFuPayload();
      var tfuNoteLines = items.filter(function (f) { return Boolean(String(f.notes || '').trim()); }).map(function (f) {
        return (f.reservationNumber || '-') + ' | ' + (f.employeeName || '-') + ' (' + (f.customerName || '-') + '):\n' + String(f.notes || '').trim();
      });
      root.RGReports.openPdfStudio({
        ctx: ctx,
        title: isEn ? 'Team Follow-Ups Report' : 'تقرير متابعات الفريق',
        filename: 'rental-gate-team-followups.pdf',
        scopeKey: 'team_followups',
        availableColumns: dataTfu.tfuCols,
        columns: dataTfu.tfuCols,
        rows: dataTfu.tfuRows,
        summaryItems: [
          { label: isEn ? 'Total Follow-Ups' : 'إجمالي المتابعات', value: String(items.length) },
          { label: isEn ? 'Unique Bookings' : 'الحجوزات المشمولة', value: String(dataTfu.uniqueBookingsCount) },
          { label: isEn ? 'Notes Recorded' : 'سجلات بملاحظات', value: String(dataTfu.notesRecordedCount) }
        ],
        extraSections: tfuNoteLines.length ? [{
          title: isEn ? ('Full Follow-Up Notes (' + tfuNoteLines.length + ')') : ('الملاحظات الكاملة للمتابعات (' + tfuNoteLines.length + ')'),
          isNotes: true,
          lines: tfuNoteLines
        }] : [],
        initialSettings: { orientation: 'landscape', paperSize: 'a4' }
      });
    }

    async function triggerTeamFuExcel() {
      if (!root.RGReports || typeof root.RGReports.exportExcelWorkbook !== 'function') {
        ctx.toast(isEn ? 'Excel export module is unavailable.' : 'وحدة تصدير Excel غير متاحة.', true);
        return;
      }
      var dataTfu = buildTeamFuPayload();
      var repTitle = isEn ? 'Team Follow-Ups Report' : 'تقرير متابعات الفريق';
      var xlRes = await root.RGReports.exportExcelWorkbook([{
        name: isEn ? 'Team Follow-Ups' : 'متابعات الفريق',
        title: repTitle,
        periodText: dataTfu.periodText,
        filtersText: dataTfu.filtersText,
        summaryItems: [
          { label: isEn ? 'Total Follow-Ups' : 'إجمالي المتابعات', value: items.length },
          { label: isEn ? 'Unique Bookings' : 'الحجوزات المشمولة', value: dataTfu.uniqueBookingsCount },
          { label: isEn ? 'Notes Recorded' : 'سجلات بملاحظات', value: dataTfu.notesRecordedCount }
        ],
        headers: dataTfu.tfuCols,
        rows: dataTfu.tfuRows
      }], 'rental-gate-team-followups.xlsx', {
        lang: ctx.lang,
        title: repTitle,
        periodText: dataTfu.periodText,
        filtersText: dataTfu.filtersText
      });
      if (xlRes && xlRes.studioOpened) return;
      ctx.toast(isEn ? 'Team Follow-Ups exported to Excel.' : 'تم تصدير متابعات الفريق إلى ملف Excel بنجاح.');
    }

    var tfuExportWrap = document.getElementById('tfu-export-wrap');
    if (tfuExportWrap && root.RGExportMenu) {
      root.RGExportMenu.bind(tfuExportWrap, {
        onPdf: triggerTeamFuPdf,
        onExcel: triggerTeamFuExcel,
        onError: function (err) {
          ctx.toast((err && err.message) || (isEn ? 'Export failed.' : 'تعذر تنفيذ التصدير.'), true);
        }
      });
    }
    var tfuPdfBtn = document.getElementById('tfu-export-pdf');
    if (tfuPdfBtn) {
      tfuPdfBtn.addEventListener('click', triggerTeamFuPdf);
    }

    var tfuBulkBtn = document.getElementById('tfu-bulk-reassign-btn');
    if (tfuBulkBtn && root.RGEmployees && root.RGEmployees.openBulkReassignModal) {
      tfuBulkBtn.addEventListener('click', function () {
        root.RGEmployees.openBulkReassignModal(employees, ctx, function () {
          refreshTeamFollowUpsRegion({ silentRefresh: true, forceRefresh: true });
        }, state.employeeId);
      });
    }

    function scheduleTeamFuRefreshWhenIdle(rOpts) {
      var activeEl = document.activeElement;
      if (activeEl && container.contains(activeEl) && /^(INPUT|TEXTAREA|SELECT)$/.test(activeEl.tagName)) {
        if (!container._rgPendingTeamFuDelta) {
          container._rgPendingTeamFuDelta = true;
          container.addEventListener('focusout', function onBlurTeamFuDelta() {
            setTimeout(function () {
              if (!container || !container.isConnected) return;
              var curAct = document.activeElement;
              if (curAct && container.contains(curAct) && /^(INPUT|TEXTAREA|SELECT)$/.test(curAct.tagName)) {
                container.addEventListener('focusout', onBlurTeamFuDelta, { once: true });
                return;
              }
              container._rgPendingTeamFuDelta = false;
              refreshTeamFollowUpsRegion(rOpts || { silentRefresh: true, forceRefresh: true }).catch(function () {});
            }, 120);
          }, { once: true });
        }
        return Promise.resolve();
      }
      return refreshTeamFollowUpsRegion(rOpts || { silentRefresh: true, forceRefresh: true });
    }

    container._rgRefreshDataOnly = function (refreshOpts) {
      var rOpts = refreshOpts || {};
      if (!rOpts.manual) {
        var activeEl = document.activeElement;
        if (activeEl && container.contains(activeEl) && /^(INPUT|TEXTAREA|SELECT)$/.test(activeEl.tagName)) {
          return scheduleTeamFuRefreshWhenIdle({ silentRefresh: true, forceRefresh: true });
        }
      }
      return refreshTeamFollowUpsRegion({
        silentRefresh: rOpts.silent !== false,
        forceRefresh: rOpts.forceRefresh !== false,
        prefetchedData: rOpts.prefetchedData
      });
    };

    if (!container._rgTeamFuDeltaBound) {
      container._rgTeamFuDeltaBound = true;
      var onTeamFuDelta = function (ev) {
        if (!container || !container.isConnected) {
          document.removeEventListener('rg:deltasync', onTeamFuDelta);
          return;
        }
        var d = (ev && ev.detail) || {};
        var relevant = Boolean(
          (Array.isArray(d.changedFollowUps) && d.changedFollowUps.length > 0) ||
          (Array.isArray(d.deletedFollowUpIds) && d.deletedFollowUpIds.length > 0) ||
          (Array.isArray(d.changedReservations) && d.changedReservations.length > 0) ||
          (Array.isArray(d.deletedReservationIds) && d.deletedReservationIds.length > 0) ||
          (Array.isArray(d.changedEmployees) && d.changedEmployees.length > 0) ||
          (Array.isArray(d.deletedEmployeeIds) && d.deletedEmployeeIds.length > 0) ||
          Boolean(d.deletedAllReservationsBefore) ||
          Boolean(d.changedSettings)
        );
        if (!relevant) return;
        if (
          core &&
          typeof core.reapplyFollowUpDeltaToFilteredList === 'function' &&
          ((Array.isArray(d.changedFollowUps) && d.changedFollowUps.length > 0) ||
           (Array.isArray(d.deletedFollowUpIds) && d.deletedFollowUpIds.length > 0)) &&
          !d.deletedAllReservationsBefore
        ) {
          var fuDeltaArr = core.reapplyFollowUpDeltaToFilteredList(items, d.changedFollowUps, d.deletedReservationIds, state, d.deletedFollowUpIds);
          if (Array.isArray(fuDeltaArr)) {
            items = fuDeltaArr;
            fuLoadErr = '';
            paintTeamFollowUpsResults();
          }
        }
        scheduleTeamFuRefreshWhenIdle({ silentRefresh: true, forceRefresh: true }).catch(function () {});
      };
      document.addEventListener('rg:deltasync', onTeamFuDelta);
    }
  }

  root.RGFollowUps = {
    renderMyFollowUps: renderMyFollowUps,
    renderTeamFollowUps: renderTeamFollowUps
  };
})(window);
