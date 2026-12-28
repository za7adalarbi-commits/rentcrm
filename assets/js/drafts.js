/* ZEYAD Personal Operations Center — My Drafts (Smart Reservation Lookup, Relational Links, Pinning, Revisions & Hardened Callbacks) */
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
    var safePayload = payload && typeof payload === 'object' ? payload : {};
    if (target && typeof target.call === 'function') {
      return Promise.resolve().then(function () { return target.call(action, safePayload); });
    }
    if (target && typeof target.callApi === 'function') {
      return Promise.resolve().then(function () { return target.callApi(action, safePayload); });
    }
    if (root.RGApi && typeof root.RGApi.call === 'function') {
      return Promise.resolve().then(function () { return root.RGApi.call(action, safePayload); });
    }
    if (root.RGApi && typeof root.RGApi.callApi === 'function') {
      return Promise.resolve().then(function () { return root.RGApi.callApi(action, safePayload); });
    }
    return Promise.reject(new Error('API_UNAVAILABLE: تعذر الوصول إلى طبقة الاتصال بالخادم.'));
  }

  function safeCall(fn) {
    if (typeof fn !== 'function') return undefined;
    var args = Array.prototype.slice.call(arguments, 1);
    return fn.apply(null, args);
  }

  var DRAFT_TYPES = [
    { key: 'note', ar: 'ملاحظة', en: 'Note' },
    { key: 'follow_up', ar: 'متابعة', en: 'Follow-up' },
    { key: 'report', ar: 'تقرير', en: 'Report' },
    { key: 'knowledge', ar: 'معرفة', en: 'Knowledge' },
    { key: 'reply', ar: 'رد / رسالة', en: 'Reply' },
    { key: 'problem_doc', ar: 'توثيق مشكلة', en: 'Problem Doc' },
    { key: 'idea', ar: 'فكرة', en: 'Idea' },
    { key: 'project', ar: 'مشروع', en: 'Project' }
  ];

  var DRAFT_TEMPLATES = [
    {
      key: 'report',
      draftType: 'report',
      ar: 'قالب تقرير تشغيلي',
      en: 'Operational Report',
      titleAr: 'تقرير تشغيلي — ',
      titleEn: 'Operational Report — ',
      bodyAr: 'ملخص الحالة:\n- \n\nالتفاصيل والملاحظات:\n- \n\nالإجراءات المتخذة:\n- \n\nالخطوة التالية:\n- ',
      bodyEn: 'Summary:\n- \n\nDetails:\n- \n\nActions Taken:\n- \n\nNext Step:\n- '
    },
    {
      key: 'follow_up',
      draftType: 'follow_up',
      ar: 'قالب متابعة حجز',
      en: 'Booking Follow-up',
      titleAr: 'متابعة حجز #',
      titleEn: 'Follow-up Booking #',
      bodyAr: 'نتيجة التواصل:\n- \n\nموعد المتابعة القادمة:\n- \n\nملاحظات العميل / الشركة:\n- ',
      bodyEn: 'Contact Result:\n- \n\nNext Follow-up:\n- \n\nCustomer / Company Notes:\n- '
    },
    {
      key: 'problem_doc',
      draftType: 'problem_doc',
      ar: 'قالب توثيق مشكلة',
      en: 'Problem Documentation',
      titleAr: 'توثيق مشكلة — حجز #',
      titleEn: 'Problem Doc — Booking #',
      bodyAr: 'وصف المشكلة:\n- \n\nالسبب المحتمل:\n- \n\nالأثر:\n- \n\nالحل المقترح / المطلوب:\n- ',
      bodyEn: 'Issue Description:\n- \n\nLikely Cause:\n- \n\nImpact:\n- \n\nProposed Resolution:\n- '
    },
    {
      key: 'reply',
      draftType: 'reply',
      ar: 'قالب رد على عميل',
      en: 'Customer Reply',
      titleAr: 'رد جاهز للعميل',
      titleEn: 'Customer Reply',
      bodyAr: 'السلام عليكم ورحمة الله وبركاته،\n\nبخصوص حجزكم رقم (#):\n\n\nنسعد بخدمتكم دائماً.',
      bodyEn: 'Hello,\n\nRegarding your reservation (#):\n\n\nWe are always glad to assist you.'
    }
  ];

  var RECOVERY_KEY = 'zeyad_draft_offline_recovery';
  var LIST_CACHE_KEY = 'zeyad_drafts_list_cache_v1';

  function emptyEditor() {
    return {
      id: '',
      draftType: 'note',
      title: '',
      content: '',
      category: '',
      tags: '',
      links: '',
      linkedReservationNumber: '',
      isPinned: false,
      version: 1,
      status: 'draft'
    };
  }

  var state = {
    items: [],
    counts: { draft: 0, archived: 0, converted: 0, total: 0 },
    filterStatus: 'draft',
    filterType: 'all',
    search: '',
    selectedId: '',
    editor: emptyEditor(),
    linkedReservations: [],
    expandedResIds: {},
    lookupQuery: '',
    lookupResults: [],
    lookupLoading: false,
    lookupOpen: false,
    lookupError: '',
    lookupActiveIdx: -1,
    lookupSeq: 0,
    lookupTimer: null,
    detectedNumbers: [],
    revisionsOpen: false,
    revisionsLoading: false,
    revisions: [],
    confirmDeleteOpen: false,
    templatesOpen: false,
    saveStatus: 'idle', // idle | saving | saved | offline | conflict | error
    lastSavedAt: '',
    lastError: '',
    toastMsg: '',
    saveTimer: null,
    searchTimer: null,
    inFlightSave: false,
    pendingResave: false,
    dirty: false
  };

  function typeLabel(key, isAr) {
    for (var i = 0; i < DRAFT_TYPES.length; i += 1) {
      if (DRAFT_TYPES[i].key === key) return isAr ? DRAFT_TYPES[i].ar : DRAFT_TYPES[i].en;
    }
    return key;
  }

  function na(isAr) {
    return isAr ? 'غير متوفر' : 'Not available';
  }

  function fmtField(val, isAr) {
    var s = String(val == null ? '' : val).trim();
    return s || na(isAr);
  }

  function fmtAmount(val, isAr) {
    if (val === null || val === undefined || val === '') return na(isAr);
    var n = Number(val);
    if (!isFinite(n)) return na(isAr);
    return n.toLocaleString(isAr ? 'ar-SA' : 'en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + (isAr ? ' ر.س' : ' SAR');
  }

  function formatTime(isoStr, isAr) {
    if (!isoStr) return '';
    try {
      var d = new Date(isoStr);
      if (isNaN(d.getTime())) return '';
      return new Intl.DateTimeFormat(isAr ? 'ar-SA' : 'en-US', {
        timeZone: 'Asia/Riyadh',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      }).format(d);
    } catch (_e) {
      return '';
    }
  }

  function formatDateTime(isoStr, isAr) {
    if (!isoStr) return na(isAr);
    try {
      var d = new Date(isoStr);
      if (isNaN(d.getTime())) return String(isoStr);
      return new Intl.DateTimeFormat(isAr ? 'ar-SA' : 'en-GB', {
        timeZone: 'Asia/Riyadh',
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      }).format(d);
    } catch (_e) {
      return String(isoStr);
    }
  }

  function detectBookingNumbers(text) {
    var src = String(text || '');
    var seen = {};
    var out = [];
    var re = /(?:^|[\s#:(])([0-9]{3,10})(?=$|[\s.,;:!?)]|$)/g;
    var m;
    while ((m = re.exec(src)) !== null) {
      var num = m[1];
      if (!seen[num]) {
        seen[num] = true;
        out.push(num);
        if (out.length >= 6) break;
      }
    }
    return out;
  }

  function formatBookingSummaryText(r, isAr) {
    var lines = [
      (isAr ? 'رقم الحجز: #' : 'Booking #: #') + fmtField(r.reservationNumber, isAr),
      (isAr ? 'العميل: ' : 'Customer: ') + fmtField(r.customerName, isAr),
      (isAr ? 'الجوال: ' : 'Phone: ') + fmtField(r.customerPhone, isAr),
      (isAr ? 'السيارة: ' : 'Car: ') + fmtField(r.carName, isAr) + (r.plateNumber ? ' (' + r.plateNumber + ')' : ''),
      (isAr ? 'الشركة: ' : 'Company: ') + fmtField(r.companyName, isAr),
      (isAr ? 'الفرع: ' : 'Branch: ') + fmtField(r.branchName, isAr),
      (isAr ? 'الفترة: ' : 'Period: ') + fmtField(r.startDate, isAr) + ' → ' + fmtField(r.endDate, isAr),
      (isAr ? 'الحالة: ' : 'Status: ') + fmtField(r.internalStatus || r.originalStatusAr, isAr),
      (isAr ? 'الاستلام / الإرجاع: ' : 'Pickup / Return: ') + fmtField(r.pickupTypeAr, isAr) + ' / ' + fmtField(r.returnTypeAr, isAr),
      (isAr ? 'الإجمالي: ' : 'Total: ') + fmtAmount(r.totalAmount, isAr)
    ];
    return lines.join('\n');
  }

  function copyTextSafe(text) {
    try {
      if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return fallbackCopy(text); });
      }
    } catch (_e) {}
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand && document.execCommand('copy');
      document.body.removeChild(ta);
      return Boolean(ok);
    } catch (_e) {
      return false;
    }
  }

  function saveRecoverySnapshot() {
    try {
      localStorage.setItem(RECOVERY_KEY, JSON.stringify({ ts: Date.now(), editor: state.editor }));
    } catch (_e) {}
  }

  function clearRecoverySnapshot() {
    try {
      localStorage.removeItem(RECOVERY_KEY);
    } catch (_e) {}
  }

  function readRecoverySnapshot() {
    try {
      var raw = localStorage.getItem(RECOVERY_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return parsed && parsed.editor ? parsed : null;
    } catch (_e) {
      return null;
    }
  }

  function cacheList(items, counts) {
    try {
      localStorage.setItem(LIST_CACHE_KEY, JSON.stringify({ ts: Date.now(), items: items.slice(0, 100), counts: counts }));
    } catch (_e) {}
  }

  function readCachedList() {
    try {
      var raw = localStorage.getItem(LIST_CACHE_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (_e) {
      return null;
    }
  }

  function statusText(isAr) {
    if (state.saveStatus === 'saving') return isAr ? 'جاري الحفظ...' : 'Saving...';
    if (state.saveStatus === 'saved') {
      var t = formatTime(state.lastSavedAt, isAr);
      return isAr ? ('تم الحفظ في قاعدة البيانات' + (t ? ' (' + t + ')' : ' ✓')) : ('Saved to DB' + (t ? ' (' + t + ')' : ' ✓'));
    }
    if (state.saveStatus === 'offline') return isAr ? 'تعذر الاتصال — النسخة محفوظة محلياً للاستعادة' : 'Offline — saved locally';
    if (state.saveStatus === 'conflict') return isAr ? 'تعارض نسخة — تم تعديل المسودة من جلسة أخرى' : 'Version conflict detected';
    if (state.saveStatus === 'error') return isAr ? ('فشل الحفظ: ' + (state.lastError || 'خطأ غير متوقع')) : ('Save failed: ' + (state.lastError || 'error'));
    return isAr ? 'الحفظ التلقائي مفعّل' : 'Auto-save ready';
  }

  function render(container, ctx) {
    if (!container || !ctx) return;
    var isAr = !(ctx.state && ctx.state.lang === 'en');
    var api = ctx.api || root.RGApi;

    if (!state.items.length) {
      var cached = readCachedList();
      if (cached && Array.isArray(cached.items) && cached.items.length) {
        state.items = cached.items;
        state.counts = cached.counts || state.counts;
      }
    }

    function flashToast(msg) {
      state.toastMsg = msg || '';
      var el = container.querySelector('#zeyad-draft-toast');
      if (!el) return;
      if (!msg) {
        el.hidden = true;
        el.textContent = '';
        return;
      }
      el.hidden = false;
      el.textContent = msg;
      setTimeout(function () {
        if (state.toastMsg === msg) {
          state.toastMsg = '';
          var cur = container.querySelector('#zeyad-draft-toast');
          if (cur) { cur.hidden = true; cur.textContent = ''; }
        }
      }, 2400);
    }

    function updateStatusEl() {
      var el = container.querySelector('#zeyad-draft-save-status');
      if (el) {
        el.textContent = statusText(isAr);
        el.className = 'zeyad-draft-status is-' + state.saveStatus;
      }
    }

    function showBanner(msg, tone) {
      var box = container.querySelector('#zeyad-draft-inline-banner');
      if (!box) return;
      if (!msg) {
        box.hidden = true;
        box.innerHTML = '';
        return;
      }
      box.hidden = false;
      box.className = 'zeyad-draft-inline-banner is-' + (tone || 'error');
      box.innerHTML = '<span>' + esc(msg) + '</span>' +
        (state.saveStatus === 'conflict' && state.editor.id
          ? '<button type="button" class="btn btn-xs btn-primary" id="zeyad-draft-reload-latest">' + (isAr ? 'تحميل أحدث نسخة' : 'Load Latest') + '</button>'
          : '<button type="button" class="btn btn-xs" id="zeyad-draft-retry-save">' + (isAr ? 'إعادة المحاولة' : 'Retry') + '</button>');
      var rBtn = box.querySelector('#zeyad-draft-retry-save');
      if (rBtn) rBtn.addEventListener('click', function () { doSave(false); });
      var lBtn = box.querySelector('#zeyad-draft-reload-latest');
      if (lBtn) lBtn.addEventListener('click', function () { reloadCurrentFromServer(state.editor.id); });
    }

    function refreshDetectedChips() {
      var text = (state.editor.title || '') + ' ' + (state.editor.content || '');
      var nums = detectBookingNumbers(text).filter(function (num) {
        return !state.linkedReservations.some(function (r) { return String(r.reservationNumber) === num; });
      });
      state.detectedNumbers = nums;
      var box = container.querySelector('#zeyad-draft-detected-nums');
      if (!box) return;
      if (!nums.length) {
        box.hidden = true;
        box.innerHTML = '';
        return;
      }
      box.hidden = false;
      box.innerHTML =
        '<span class="zeyad-muted">' + (isAr ? 'أرقام حجوزات مكتشفة في النص:' : 'Detected booking #s:') + '</span>' +
        nums.map(function (num) {
          return '<button type="button" class="zeyad-res-chip-detect" data-detect-res="' + esc(num) + '">#' + esc(num) + ' +</button>';
        }).join('');
      box.querySelectorAll('[data-detect-res]').forEach(function (b) {
        b.addEventListener('click', function () {
          var q = b.getAttribute('data-detect-res') || '';
          var input = container.querySelector('#zeyad-res-lookup-input');
          if (input) {
            input.value = q;
            input.focus();
          }
          runReservationLookup(q);
        });
      });
    }

    function buildLookupDropdownHtml() {
      if (!state.lookupOpen) return '';
      if (state.lookupLoading) {
        return '<div class="zeyad-res-lookup-state">' +
          '<span class="zeyad-mini-spinner" aria-hidden="true"></span>' +
          '<span>' + (isAr ? 'جاري البحث في قاعدة بيانات الحجوزات...' : 'Searching reservations...') + '</span>' +
        '</div>';
      }
      if (state.lookupError) {
        return '<div class="zeyad-res-lookup-state is-error">' + esc(state.lookupError) + '</div>';
      }
      if (!state.lookupResults.length) {
        return '<div class="zeyad-res-lookup-state">' +
          (isAr ? 'لا توجد حجوزات مطابقة للبحث «' + esc(state.lookupQuery) + '».' : 'No reservations found for "' + esc(state.lookupQuery) + '".') +
        '</div>';
      }
      return state.lookupResults.map(function (r, idx) {
        var isLinked = state.linkedReservations.some(function (lr) { return lr.id === r.id; });
        var isFocused = idx === state.lookupActiveIdx;
        return '<button type="button" class="zeyad-res-lookup-opt' + (isFocused ? ' is-focused' : '') + (isLinked ? ' is-linked' : '') + '" data-pick-res-idx="' + idx + '" role="option" aria-selected="' + (isFocused ? 'true' : 'false') + '">' +
          '<div class="zeyad-res-lookup-opt-top">' +
            '<strong dir="ltr">#' + esc(r.reservationNumber || na(isAr)) + '</strong>' +
            '<span class="zeyad-mon-tag is-info">' + esc(r.internalStatus || r.originalStatusAr || na(isAr)) + '</span>' +
            (isLinked ? '<span class="zeyad-mon-tag is-ok">' + (isAr ? 'مرتبط' : 'Linked') + '</span>' : '') +
          '</div>' +
          '<div class="zeyad-res-lookup-opt-sub">' +
            '<span>' + esc(fmtField(r.customerName, isAr)) + '</span>' +
            ' · <span dir="ltr">' + esc(fmtField(r.customerPhone, isAr)) + '</span>' +
            (r.carName ? ' · <span>' + esc(r.carName) + '</span>' : '') +
            (r.companyName ? ' · <span>' + esc(r.companyName) + '</span>' : '') +
          '</div>' +
        '</button>';
      }).join('');
    }

    function updateLookupDropdown() {
      var dd = container.querySelector('#zeyad-res-lookup-dropdown');
      if (!dd) return;
      if (!state.lookupOpen) {
        dd.hidden = true;
        dd.innerHTML = '';
        return;
      }
      dd.hidden = false;
      dd.innerHTML = buildLookupDropdownHtml();
      dd.querySelectorAll('[data-pick-res-idx]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var idx = Number(btn.getAttribute('data-pick-res-idx'));
          var picked = state.lookupResults[idx];
          if (picked) attachReservation(picked);
        });
      });
    }

    function runReservationLookup(rawQuery) {
      var q = String(rawQuery || '').replace(/^#+/, '').trim();
      state.lookupQuery = q;
      if (!q) {
        state.lookupSeq += 1;
        state.lookupResults = [];
        state.lookupLoading = false;
        state.lookupError = '';
        state.lookupOpen = false;
        state.lookupActiveIdx = -1;
        updateLookupDropdown();
        return;
      }
      var seq = ++state.lookupSeq;
      state.lookupOpen = true;
      state.lookupLoading = true;
      state.lookupError = '';
      state.lookupActiveIdx = -1;
      updateLookupDropdown();

      invokeApi(api, 'searchReservationsForDraft', { query: q, limit: 10 }).then(function (resp) {
        if (seq !== state.lookupSeq) return; // ignore stale response
        state.lookupLoading = false;
        if (resp && resp.success === false) {
          var rawLookupErr = String(resp.error || resp.message || '');
          state.lookupResults = [];
          state.lookupError = /UNKNOWN_ACTION/i.test(rawLookupErr)
            ? (isAr ? 'البحث الذكي في الحجوزات يتطلب اتصال قاعدة البيانات PostgreSQL (غير متوفر في وضع المحاكاة).' : 'Reservation lookup requires a live PostgreSQL connection.')
            : (rawLookupErr || (isAr ? 'تعذر البحث في قاعدة البيانات.' : 'Search failed.'));
          updateLookupDropdown();
          return;
        }
        var data = (resp && resp.data) || resp || {};
        state.lookupResults = Array.isArray(data.items) ? data.items : [];
        state.lookupError = '';
        updateLookupDropdown();
      }).catch(function (err) {
        if (seq !== state.lookupSeq) return;
        state.lookupLoading = false;
        state.lookupResults = [];
        state.lookupError = String((err && err.message) || (isAr ? 'تعذر الاتصال بخادم الحجوزات.' : 'Reservations server unavailable.'));
        updateLookupDropdown();
      });
    }

    function buildLinkedCardsHtml() {
      if (!state.linkedReservations.length) {
        return '<div class="zeyad-linked-res-empty">' +
          (isAr ? 'لم يتم ربط أي حجز بهذه المسودة بعد — اكتب رقم حجز بالأعلى (مثل 2075) للبحث والربط الفوري.' : 'No linked bookings yet — type a booking # above (e.g. 2075) to search and link.') +
        '</div>';
      }
      return state.linkedReservations.map(function (r) {
        var expanded = Boolean(state.expandedResIds[r.id]);
        var statusLabel = r.internalStatus || r.originalStatusAr || na(isAr);
        return '<article class="zeyad-linked-res-card' + (expanded ? ' is-expanded' : '') + '" data-res-card="' + esc(r.id) + '">' +
          '<div class="zeyad-linked-res-head">' +
            '<button type="button" class="zeyad-linked-res-toggle" data-toggle-res-card="' + esc(r.id) + '" aria-expanded="' + (expanded ? 'true' : 'false') + '">' +
              '<strong dir="ltr">#' + esc(r.reservationNumber || na(isAr)) + '</strong>' +
              '<span class="zeyad-linked-res-cust">' + esc(fmtField(r.customerName, isAr)) + '</span>' +
              '<span class="zeyad-mon-tag is-info">' + esc(statusLabel) + '</span>' +
              '<span class="zeyad-linked-res-chev" aria-hidden="true">' + (expanded ? '▴' : '▾') + '</span>' +
            '</button>' +
            '<div class="zeyad-linked-res-actions">' +
              '<button type="button" class="btn btn-xs" data-insert-res="' + esc(r.id) + '" title="' + (isAr ? 'إدراج ملخص الحجز داخل المسودة' : 'Insert into draft') + '">' + (isAr ? 'إدراج' : 'Insert') + '</button>' +
              '<button type="button" class="btn btn-xs" data-copy-res="' + esc(r.id) + '" title="' + (isAr ? 'نسخ تفاصيل الحجز' : 'Copy details') + '">' + (isAr ? 'نسخ' : 'Copy') + '</button>' +
              '<button type="button" class="btn btn-xs" data-open-res="' + esc(r.id) + '" title="' + (isAr ? 'فتح تفاصيل الحجز الكاملة' : 'Open details') + '">' + (isAr ? 'التفاصيل' : 'Open') + '</button>' +
              '<button type="button" class="btn btn-xs btn-danger" data-unlink-res="' + esc(r.id) + '" aria-label="' + (isAr ? 'إزالة ارتباط الحجز' : 'Unlink booking') + '">×</button>' +
            '</div>' +
          '</div>' +
          '<div class="zeyad-linked-res-body"' + (expanded ? '' : ' hidden') + '>' +
            '<div class="zeyad-linked-res-grid">' +
              '<div><span>' + (isAr ? 'الجوال' : 'Phone') + '</span><strong dir="ltr">' + esc(fmtField(r.customerPhone, isAr)) + '</strong></div>' +
              '<div><span>' + (isAr ? 'السيارة' : 'Car') + '</span><strong>' + esc(fmtField(r.carName, isAr)) + (r.plateNumber ? ' · ' + esc(r.plateNumber) : '') + '</strong></div>' +
              '<div><span>' + (isAr ? 'الشركة' : 'Company') + '</span><strong>' + esc(fmtField(r.companyName, isAr)) + '</strong></div>' +
              '<div><span>' + (isAr ? 'الفرع' : 'Branch') + '</span><strong>' + esc(fmtField(r.branchName, isAr)) + '</strong></div>' +
              '<div><span>' + (isAr ? 'البداية' : 'Start') + '</span><strong dir="ltr">' + esc(fmtField(r.startDate, isAr)) + (r.startTime ? ' ' + esc(r.startTime) : '') + '</strong></div>' +
              '<div><span>' + (isAr ? 'النهاية' : 'End') + '</span><strong dir="ltr">' + esc(fmtField(r.endDate, isAr)) + (r.endTime ? ' ' + esc(r.endTime) : '') + '</strong></div>' +
              '<div><span>' + (isAr ? 'نوع الاستلام / التوصيل' : 'Pickup / Delivery') + '</span><strong>' + esc(fmtField(r.pickupTypeAr, isAr)) + '</strong></div>' +
              '<div><span>' + (isAr ? 'نوع الإرجاع' : 'Return Type') + '</span><strong>' + esc(fmtField(r.returnTypeAr, isAr)) + '</strong></div>' +
              '<div><span>' + (isAr ? 'الحالة المالية' : 'Payment') + '</span><strong>' + esc(fmtField(r.paymentStatus, isAr)) + '</strong></div>' +
              '<div><span>' + (isAr ? 'المبلغ الإجمالي' : 'Total') + '</span><strong dir="ltr">' + esc(fmtAmount(r.totalAmount, isAr)) + '</strong></div>' +
              '<div><span>' + (isAr ? 'التمديدات' : 'Extensions') + '</span><strong>' + (r.extensionsCount ? Number(r.extensionsCount) : (isAr ? 'لا يوجد' : 'None')) + '</strong></div>' +
              '<div><span>' + (isAr ? 'آخر تحديث' : 'Updated') + '</span><strong>' + esc(formatDateTime(r.updatedAt, isAr)) + '</strong></div>' +
            '</div>' +
          '</div>' +
        '</article>';
      }).join('');
    }

    function refreshLinkedSection() {
      var box = container.querySelector('#zeyad-linked-res-list');
      if (box) {
        box.innerHTML = buildLinkedCardsHtml();
        bindLinkedCardEvents();
      }
      refreshDetectedChips();
    }

    function bindLinkedCardEvents() {
      container.querySelectorAll('[data-toggle-res-card]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var id = btn.getAttribute('data-toggle-res-card');
          if (!id) return;
          state.expandedResIds[id] = !state.expandedResIds[id];
          refreshLinkedSection();
        });
      });
      container.querySelectorAll('[data-insert-res]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var id = btn.getAttribute('data-insert-res');
          var r = state.linkedReservations.find(function (x) { return x.id === id; });
          if (!r) return;
          var snippet = '\n--- ' + (isAr ? 'بيانات الحجز' : 'Booking Details') + ' #' + (r.reservationNumber || '') + ' ---\n' + formatBookingSummaryText(r, isAr) + '\n';
          state.editor.content = (state.editor.content || '') + snippet;
          var ta = container.querySelector('#zeyad-ed-content');
          if (ta) ta.value = state.editor.content;
          scheduleAutoSave();
          flashToast(isAr ? 'تم إدراج بيانات الحجز داخل المسودة ✓' : 'Booking details inserted ✓');
        });
      });
      container.querySelectorAll('[data-copy-res]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var id = btn.getAttribute('data-copy-res');
          var r = state.linkedReservations.find(function (x) { return x.id === id; });
          if (!r) return;
          copyTextSafe(formatBookingSummaryText(r, isAr)).then(function (ok) {
            flashToast(ok ? (isAr ? 'تم نسخ تفاصيل الحجز ✓' : 'Booking copied ✓') : (isAr ? 'تعذر النسخ التلقائي.' : 'Copy failed.'));
          });
        });
      });
      container.querySelectorAll('[data-open-res]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var id = btn.getAttribute('data-open-res');
          var r = state.linkedReservations.find(function (x) { return x.id === id; });
          if (!r) return;
          if (typeof ctx.openReservationDetails === 'function') {
            ctx.openReservationDetails(r.id, r.reservationNumber);
          } else if (typeof ctx.navigate === 'function') {
            ctx.navigate('reservations', { search: r.reservationNumber });
          }
        });
      });
      container.querySelectorAll('[data-unlink-res]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var id = btn.getAttribute('data-unlink-res');
          if (id) detachReservation(id);
        });
      });
    }

    function attachReservation(resObj) {
      if (!resObj || !resObj.id) return;
      if (state.linkedReservations.some(function (x) { return x.id === resObj.id; })) {
        flashToast(isAr ? 'هذا الحجز مرتبط بالفعل بالمسودة.' : 'Already linked.');
        state.lookupOpen = false;
        updateLookupDropdown();
        return;
      }

      // Close dropdown cleanly and clear input
      state.lookupOpen = false;
      state.lookupResults = [];
      state.lookupQuery = '';
      var input = container.querySelector('#zeyad-res-lookup-input');
      if (input) input.value = '';
      updateLookupDropdown();

      // Update local state immediately for snappy UX
      state.linkedReservations.push(resObj);
      state.expandedResIds[resObj.id] = true;
      if (!state.editor.linkedReservationNumber && resObj.reservationNumber) {
        state.editor.linkedReservationNumber = resObj.reservationNumber;
        var legacyResEl = container.querySelector('#zeyad-ed-res');
        if (legacyResEl) legacyResEl.value = resObj.reservationNumber;
      }
      refreshLinkedSection();

      if (state.editor.id) {
        invokeApi(api, 'linkDraftReservation', {
          draftId: state.editor.id,
          reservationId: resObj.id,
          reservationNumber: resObj.reservationNumber
        }).then(function (resp) {
          if (resp && resp.success === false) {
            state.linkedReservations = state.linkedReservations.filter(function (x) { return x.id !== resObj.id; });
            refreshLinkedSection();
            showBanner(resp.error || (isAr ? 'تعذر ربط الحجز في قاعدة البيانات.' : 'Failed to link booking.'), 'error');
            return;
          }
          var d = (resp && resp.data) || resp || {};
          if (Array.isArray(d.items)) {
            state.linkedReservations = d.items;
            refreshLinkedSection();
          }
          flashToast(isAr ? ('تم ربط الحجز #' + resObj.reservationNumber + ' بقاعدة البيانات ✓') : ('Linked #' + resObj.reservationNumber + ' ✓'));
        }).catch(function (err) {
          showBanner(String((err && err.message) || err), 'error');
        });
      } else {
        // Save pending link once the draft gets created
        if (!String(state.editor.title || '').trim()) {
          state.editor.title = (isAr ? 'ملاحظة حجز #' : 'Draft Booking #') + (resObj.reservationNumber || '');
          var tEl = container.querySelector('#zeyad-ed-title');
          if (tEl) tEl.value = state.editor.title;
        }
        scheduleAutoSave();
        flashToast(isAr ? 'تم اختيار الحجز — سيُحفظ الربط تلقائياً مع المسودة ✓' : 'Booking staged — will persist on save');
      }
    }

    function detachReservation(resId) {
      var found = state.linkedReservations.find(function (x) { return x.id === resId; });
      if (!found) return;
      state.linkedReservations = state.linkedReservations.filter(function (x) { return x.id !== resId; });
      delete state.expandedResIds[resId];
      if (state.editor.linkedReservationNumber === found.reservationNumber) {
        state.editor.linkedReservationNumber = state.linkedReservations[0] ? state.linkedReservations[0].reservationNumber : '';
        var legacyResEl = container.querySelector('#zeyad-ed-res');
        if (legacyResEl) legacyResEl.value = state.editor.linkedReservationNumber;
      }
      refreshLinkedSection();

      if (state.editor.id) {
        invokeApi(api, 'unlinkDraftReservation', {
          draftId: state.editor.id,
          reservationId: found.id,
          reservationNumber: found.reservationNumber
        }).then(function (resp) {
          if (resp && resp.success === false) {
            state.linkedReservations.push(found);
            refreshLinkedSection();
            showBanner(resp.error || (isAr ? 'تعذر إزالة ارتباط الحجز.' : 'Failed to unlink.'), 'error');
            return;
          }
          var d = (resp && resp.data) || resp || {};
          if (Array.isArray(d.items)) {
            state.linkedReservations = d.items;
            refreshLinkedSection();
          }
          flashToast(isAr ? 'تم إزالة ارتباط الحجز.' : 'Booking unlinked.');
        }).catch(function (err) {
          showBanner(String((err && err.message) || err), 'error');
        });
      }
    }

    function reloadCurrentFromServer(draftId) {
      var id = draftId || state.editor.id;
      if (!id) return;
      invokeApi(api, 'getDraftById', { id: id }).then(function (resp) {
        if (resp && resp.success === false) {
          showBanner(resp.error || (isAr ? 'تعذر تحميل أحدث نسخة.' : 'Failed to load latest draft.'), 'error');
          return;
        }
        var data = (resp && resp.data) || resp || {};
        if (data.draft) {
          setEditorFromItem(data.draft, Array.isArray(data.linkedReservations) ? data.linkedReservations : undefined, false);
          clearRecoverySnapshot();
        }
      }).catch(function (err) {
        showBanner(String((err && err.message) || err), 'error');
      });
    }

    function loadList(cb) {
      invokeApi(api, 'getDrafts', {
        status: state.filterStatus,
        draftType: state.filterType,
        search: state.search
      }).then(function (resp) {
        if (resp && resp.success === false) {
          var rawListErr = String(resp.error || resp.message || '');
          state.lastError = /UNKNOWN_ACTION/i.test(rawListErr)
            ? (isAr ? 'ميزة المسودات الذكية تتطلب اتصال قاعدة البيانات PostgreSQL (غير متصلة في وضع المحاكاة المحلي).' : 'Smart Drafts requires a live PostgreSQL connection (unavailable in local sandbox mode).')
            : (rawListErr || (isAr ? 'تعذر تحميل المسودات.' : 'Failed to load drafts.'));
          showBanner(state.lastError, 'error');
          safeCall(cb);
          return;
        }
        var d = (resp && resp.data) || resp || {};
        state.items = Array.isArray(d.items) ? d.items : [];
        state.counts = d.counts || { draft: 0, archived: 0, converted: 0, total: 0 };
        state.lastError = '';
        if (state.filterStatus === 'draft' && state.filterType === 'all' && !state.search) {
          cacheList(state.items, state.counts);
        }
        if (typeof cb === 'function') cb();
        else draw();
      }).catch(function (err) {
        state.lastError = String((err && err.message) || (isAr ? 'تعذر الاتصال بالخادم.' : 'Server unavailable.'));
        showBanner(state.lastError, 'error');
        safeCall(cb);
      });
    }

    function persistPendingLinks(draftId) {
      if (!draftId || !state.linkedReservations.length) return Promise.resolve();
      var links = state.linkedReservations.slice();
      return links.reduce(function (chain, r) {
        return chain.then(function () {
          return invokeApi(api, 'linkDraftReservation', {
            draftId: draftId,
            reservationId: r.id,
            reservationNumber: r.reservationNumber
          }).catch(function () { return null; });
        });
      }, Promise.resolve());
    }

    function doSave(forceNew) {
      if (state.saveTimer) {
        clearTimeout(state.saveTimer);
        state.saveTimer = null;
      }
      var ed = state.editor;
      if (!forceNew && !String(ed.title || '').trim() && !String(ed.content || '').trim() && !ed.id && !state.linkedReservations.length) {
        return Promise.resolve({ skipped: true });
      }
      if (state.inFlightSave) {
        state.pendingResave = true;
        return Promise.resolve({ queued: true });
      }
      var wasNew = !ed.id || Boolean(forceNew);
      state.inFlightSave = true;
      state.pendingResave = false;
      state.saveStatus = 'saving';
      state.lastError = '';
      updateStatusEl();
      saveRecoverySnapshot();

      var payload = {
        id: forceNew ? '' : ed.id,
        draftType: ed.draftType,
        title: ed.title,
        content: ed.content,
        category: ed.category,
        tags: String(ed.tags || '').split(/[,،]/).map(function (x) { return x.trim(); }).filter(Boolean),
        links: String(ed.links || '').split(/[\n,]+/).map(function (x) { return x.trim(); }).filter(Boolean),
        linkedReservationNumber: ed.linkedReservationNumber || (state.linkedReservations[0] ? state.linkedReservations[0].reservationNumber : ''),
        expectedVersion: ed.id ? ed.version : undefined
      };
      return invokeApi(api, 'saveDraft', payload).then(function (resp) {
        state.inFlightSave = false;
        if (resp && resp.success === false) {
          var errTxt = String(resp.error || resp.message || '');
          if (/CONFLICT/i.test(errTxt)) {
            state.saveStatus = 'conflict';
            state.lastError = errTxt;
            updateStatusEl();
            showBanner(isAr ? 'تم تعديل المسودة في جلسة أخرى. اضغط «تحميل أحدث نسخة» للمتابعة بأمان.' : 'Draft modified elsewhere. Load latest version.', 'conflict');
            return { conflict: true };
          }
          state.saveStatus = 'error';
          state.lastError = errTxt;
          updateStatusEl();
          showBanner(errTxt || (isAr ? 'فشل حفظ المسودة.' : 'Failed to save draft.'), 'error');
          return { error: errTxt };
        }
        var saved = (resp && resp.data && resp.data.draft) || (resp && resp.draft) || null;
        if (saved) {
          state.editor.id = saved.id;
          state.editor.version = saved.version || 1;
          state.editor.isPinned = Boolean(saved.isPinned);
          state.selectedId = saved.id;
          state.dirty = false;
          state.lastSavedAt = (resp && resp.data && resp.data.savedAt) || new Date().toISOString();
          clearRecoverySnapshot();
          state.saveStatus = 'saved';
          updateStatusEl();
          showBanner('', '');
          if (wasNew && state.linkedReservations.length) {
            persistPendingLinks(saved.id);
          }
          loadList(function () {
            var listEl = container.querySelector('#zeyad-drafts-list');
            if (listEl) listEl.innerHTML = buildListHtml();
            bindListClicks();
          });
        }
        if (state.pendingResave) {
          state.pendingResave = false;
          return doSave(false);
        }
        return { saved: saved };
      }).catch(function (err) {
        state.inFlightSave = false;
        var msg = String((err && err.message) || err || '');
        if (/CONFLICT/i.test(msg)) {
          state.saveStatus = 'conflict';
          state.lastError = msg;
          showBanner(isAr ? 'تم تعديل المسودة في جلسة أخرى.' : 'Version conflict.', 'conflict');
        } else {
          state.saveStatus = /API_UNAVAILABLE|fetch|network|offline/i.test(msg) ? 'offline' : 'error';
          state.lastError = msg;
          showBanner(msg || (isAr ? 'انقطع الاتصال أثناء الحفظ — المحتوى محفوظ محلياً.' : 'Save failed — saved locally.'), 'error');
        }
        updateStatusEl();
        return { error: msg };
      });
    }

    function scheduleAutoSave() {
      state.dirty = true;
      saveRecoverySnapshot();
      state.saveStatus = 'saving';
      updateStatusEl();
      if (state.saveTimer) clearTimeout(state.saveTimer);
      state.saveTimer = setTimeout(function () {
        doSave(false);
      }, 1100);
    }

    function setEditorFromItem(it, hydratedLinks, fetchLatest) {
      state.selectedId = it.id;
      state.editor = {
        id: it.id,
        draftType: it.draftType || 'note',
        title: it.title || '',
        content: it.content || '',
        category: it.category || '',
        tags: Array.isArray(it.tags) ? it.tags.join(', ') : '',
        links: Array.isArray(it.links) ? it.links.join('\n') : '',
        linkedReservationNumber: it.linkedReservationNumber || '',
        isPinned: Boolean(it.isPinned),
        version: it.version || 1,
        status: it.status || 'draft'
      };
      if (Array.isArray(hydratedLinks)) {
        state.linkedReservations = hydratedLinks;
      } else {
        state.linkedReservations = [];
      }
      state.expandedResIds = {};
      state.revisionsOpen = false;
      state.revisions = [];
      state.confirmDeleteOpen = false;
      state.templatesOpen = false;
      state.dirty = false;
      state.saveStatus = 'saved';
      state.lastSavedAt = it.updatedAt || '';
      state.lastError = '';
      draw();

      // Hydrate fresh linked bookings from PostgreSQL on draft switch
      if (fetchLatest !== false && it.id) {
        invokeApi(api, 'getDraftReservations', { draftId: it.id }).then(function (resp) {
          if (state.selectedId !== it.id) return;
          var data = (resp && resp.data) || resp || {};
          if (Array.isArray(data.items)) {
            state.linkedReservations = data.items;
            refreshLinkedSection();
          }
        }).catch(function () { /* non-blocking hydration */ });
      }
    }

    function buildRevisionsHtml() {
      if (!state.revisionsOpen) return '';
      if (state.revisionsLoading) {
        return '<div class="zeyad-draft-revisions-panel"><div class="zeyad-res-lookup-state"><span class="zeyad-mini-spinner"></span><span>' + (isAr ? 'جاري تحميل سجل النسخ...' : 'Loading revisions...') + '</span></div></div>';
      }
      if (!state.revisions.length) {
        return '<div class="zeyad-draft-revisions-panel"><div class="zeyad-muted">' + (isAr ? 'لا توجد نسخ سابقة مسجلة لهذه المسودة بعد.' : 'No revisions recorded yet.') + '</div></div>';
      }
      return '<div class="zeyad-draft-revisions-panel">' +
        '<div class="zeyad-draft-rev-head"><strong>' + (isAr ? 'سجل الإصدارات' : 'Revision History') + '</strong><button type="button" class="btn btn-xs" id="zeyad-draft-rev-close">×</button></div>' +
        '<div class="zeyad-draft-rev-list">' +
          state.revisions.map(function (rev) {
            return '<div class="zeyad-draft-rev-row">' +
              '<div><strong>v' + Number(rev.version || 1) + '</strong> · <span>' + esc(rev.title || (isAr ? 'بدون عنوان' : 'Untitled')) + '</span><div class="zeyad-muted">' + esc(formatDateTime(rev.createdAt, isAr)) + ' · ' + esc(rev.changeReason || 'autosave') + '</div></div>' +
              '<button type="button" class="btn btn-xs" data-restore-rev="' + esc(rev.id) + '">' + (isAr ? 'استعادة' : 'Restore') + '</button>' +
            '</div>';
          }).join('') +
        '</div>' +
      '</div>';
    }

    function buildListHtml() {
      if (!state.items.length) {
        return '<div class="zeyad-hub-empty">' + (isAr ? 'لا توجد مسودات مطابقة حالياً.' : 'No matching drafts.') + '</div>';
      }
      return state.items.map(function (it) {
        return '<button type="button" class="zeyad-draft-card' + (it.id === state.selectedId ? ' is-active' : '') + (it.isPinned ? ' is-pinned' : '') + '" data-open-draft="' + esc(it.id) + '">' +
          '<div class="zeyad-draft-card-top">' +
            '<span class="zeyad-mon-tag is-info">' + esc(typeLabel(it.draftType, isAr)) + '</span>' +
            '<span class="zeyad-muted">' + (it.isPinned ? '★ ' : '') + 'v' + Number(it.version || 1) + '</span>' +
          '</div>' +
          '<strong>' + esc(it.title || (isAr ? 'مسودة بدون عنوان' : 'Untitled draft')) + '</strong>' +
          '<div class="zeyad-muted">' + esc(String(it.content || '').slice(0, 72)) + '</div>' +
          (it.linkedReservationNumber ? '<div class="zeyad-draft-card-res" dir="ltr">#' + esc(it.linkedReservationNumber) + '</div>' : '') +
        '</button>';
      }).join('');
    }

    function bindListClicks() {
      container.querySelectorAll('[data-open-draft]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var id = btn.getAttribute('data-open-draft');
          var found = state.items.find(function (x) { return x.id === id; });
          if (!found) return;
          if (state.dirty && state.editor.id !== id) {
            doSave(false).then(function () { setEditorFromItem(found, undefined, true); });
          } else {
            setEditorFromItem(found, undefined, true);
          }
        });
      });
    }

    function draw() {
      var rec = readRecoverySnapshot();
      var showRecovery = rec && rec.editor && (rec.editor.title || rec.editor.content) && !state.editor.id && state.saveStatus === 'idle';
      container.innerHTML =
        '<div class="zeyad-drafts-page rg-page-enter">' +
          '<header class="zeyad-hub-row-head">' +
            '<div><h2>' + (isAr ? 'مسوداتي' : 'My Drafts') + '</h2><p class="zeyad-muted">' + (isAr ? 'مساحة ذكية متصلة بقاعدة بيانات الحجوزات مع ربط متعدد، حفظ تلقائي، سجل إصدارات وتثبيت المسودات المهمة' : 'Smart DB-backed drafts with multi-booking lookup, autosave, revisions & pinning') + '</p></div>' +
            '<div class="zeyad-draft-top-btns">' +
              '<button type="button" class="btn btn-sm" id="zeyad-draft-templates-btn">' + (isAr ? 'قوالب جاهزة' : 'Templates') + '</button>' +
              '<button type="button" class="btn btn-primary btn-sm" id="zeyad-draft-new-btn">' + (isAr ? '+ مسودة جديدة' : '+ New Draft') + '</button>' +
            '</div>' +
          '</header>' +
          (state.templatesOpen
            ? '<div class="zeyad-draft-templates-bar rg-pop-enter">' +
                DRAFT_TEMPLATES.map(function (tpl) {
                  return '<button type="button" class="btn btn-xs" data-apply-tpl="' + tpl.key + '">' + esc(isAr ? tpl.ar : tpl.en) + '</button>';
                }).join('') +
              '</div>'
            : '') +
          '<div id="zeyad-draft-toast" class="zeyad-draft-toast" role="status" aria-live="polite"' + (state.toastMsg ? '' : ' hidden') + '>' + esc(state.toastMsg) + '</div>' +
          '<div id="zeyad-draft-inline-banner" class="zeyad-draft-inline-banner" hidden></div>' +
          (showRecovery
            ? '<div class="zeyad-draft-recovery">' +
                '<span>' + (isAr ? 'يوجد محتوى غير محفوظ تم التقاطه محلياً للاستعادة.' : 'Found unsaved local recovery content.') + '</span>' +
                '<div class="zeyad-draft-top-btns">' +
                  '<button type="button" class="btn btn-xs btn-primary" id="zeyad-draft-recover-btn">' + (isAr ? 'استعادة آخر نسخة' : 'Recover') + '</button>' +
                  '<button type="button" class="btn btn-xs" id="zeyad-draft-discard-rec">' + (isAr ? 'تجاهل' : 'Discard') + '</button>' +
                '</div>' +
              '</div>'
            : '') +
          '<div class="zeyad-drafts-toolbar">' +
            '<input id="zeyad-draft-search" class="input" type="search" value="' + esc(state.search) + '" placeholder="' + (isAr ? 'ابحث في المسودات أو الوسوم أو رقم الحجز...' : 'Search drafts, tags, booking #...') + '" />' +
            '<div class="zeyad-hub-tabs">' +
              '<button type="button" class="zeyad-hub-tab' + (state.filterStatus === 'draft' ? ' is-active' : '') + '" data-dst="draft">' + (isAr ? 'نشطة' : 'Active') + ' (' + state.counts.draft + ')</button>' +
              '<button type="button" class="zeyad-hub-tab' + (state.filterStatus === 'archived' ? ' is-active' : '') + '" data-dst="archived">' + (isAr ? 'الأرشيف' : 'Archived') + ' (' + state.counts.archived + ')</button>' +
              '<button type="button" class="zeyad-hub-tab' + (state.filterStatus === 'converted' ? ' is-active' : '') + '" data-dst="converted">' + (isAr ? 'محوّلة' : 'Converted') + ' (' + state.counts.converted + ')</button>' +
            '</div>' +
            '<select id="zeyad-draft-type-filter" class="select zeyad-draft-filter-sel">' +
              '<option value="all">' + (isAr ? 'كل الأنواع' : 'All types') + '</option>' +
              DRAFT_TYPES.map(function (t) {
                return '<option value="' + t.key + '"' + (state.filterType === t.key ? ' selected' : '') + '>' + (isAr ? t.ar : t.en) + '</option>';
              }).join('') +
            '</select>' +
          '</div>' +
          '<div class="zeyad-drafts-split">' +
            '<aside id="zeyad-drafts-list" class="zeyad-drafts-list">' + buildListHtml() + '</aside>' +
            '<section class="zeyad-draft-editor">' +
              '<div class="zeyad-draft-editor-top">' +
                '<span id="zeyad-draft-save-status" class="zeyad-draft-status is-' + state.saveStatus + '">' + esc(statusText(isAr)) + '</span>' +
                '<div class="zeyad-draft-top-btns">' +
                  '<button type="button" class="btn btn-xs btn-primary" id="zeyad-draft-save-now">' + (isAr ? 'حفظ الآن' : 'Save') + '</button>' +
                  (state.editor.id ? '<button type="button" class="btn btn-xs' + (state.editor.isPinned ? ' is-active-pin' : '') + '" id="zeyad-draft-pin">' + (state.editor.isPinned ? (isAr ? 'مثبتة ★' : 'Pinned ★') : (isAr ? 'تثبيت ☆' : 'Pin ☆')) + '</button>' : '') +
                  (state.editor.id ? '<button type="button" class="btn btn-xs" id="zeyad-draft-revs">' + (isAr ? 'الإصدارات' : 'History') + '</button>' : '') +
                  (state.editor.id ? '<button type="button" class="btn btn-xs" id="zeyad-draft-dup">' + (isAr ? 'نسخ' : 'Duplicate') + '</button>' : '') +
                  (state.editor.id && state.editor.status === 'draft' ? '<button type="button" class="btn btn-xs" id="zeyad-draft-archive">' + (isAr ? 'أرشفة' : 'Archive') + '</button>' : '') +
                  (state.editor.id && state.editor.status === 'archived' ? '<button type="button" class="btn btn-xs" id="zeyad-draft-restore">' + (isAr ? 'استعادة' : 'Restore') + '</button>' : '') +
                  (state.editor.id ? '<button type="button" class="btn btn-xs btn-danger" id="zeyad-draft-del">' + (isAr ? 'حذف' : 'Delete') + '</button>' : '') +
                '</div>' +
              '</div>' +
              (state.confirmDeleteOpen
                ? '<div class="zeyad-draft-confirm-bar rg-pop-enter">' +
                    '<span>' + (isAr ? 'هل تريد حذف هذه المسودة نهائياً؟' : 'Delete this draft permanently?') + '</span>' +
                    '<div class="zeyad-draft-top-btns">' +
                      '<button type="button" class="btn btn-xs btn-danger" id="zeyad-draft-del-yes">' + (isAr ? 'تأكيد الحذف' : 'Confirm Delete') + '</button>' +
                      '<button type="button" class="btn btn-xs" id="zeyad-draft-del-no">' + (isAr ? 'إلغاء' : 'Cancel') + '</button>' +
                    '</div>' +
                  '</div>'
                : '') +
              buildRevisionsHtml() +
              '<div class="zeyad-draft-meta-row">' +
                '<select id="zeyad-ed-type" class="select zeyad-ed-type">' +
                  DRAFT_TYPES.map(function (t) {
                    return '<option value="' + t.key + '"' + (state.editor.draftType === t.key ? ' selected' : '') + '>' + (isAr ? t.ar : t.en) + '</option>';
                  }).join('') +
                '</select>' +
                '<input id="zeyad-ed-title" class="input" type="text" value="' + esc(state.editor.title) + '" placeholder="' + (isAr ? 'عنوان المسودة...' : 'Draft title...') + '" />' +
              '</div>' +
              '<div class="zeyad-res-lookup-box">' +
                '<label class="zeyad-res-lookup-label" for="zeyad-res-lookup-input">' + (isAr ? 'البحث الذكي عن حجز وربطه بالمسودة (PostgreSQL)' : 'Smart Reservation Lookup & Link') + '</label>' +
                '<div class="zeyad-res-lookup-wrap">' +
                  '<input id="zeyad-res-lookup-input" class="input" type="search" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="' + (state.lookupOpen ? 'true' : 'false') + '" aria-controls="zeyad-res-lookup-dropdown" value="' + esc(state.lookupQuery) + '" placeholder="' + (isAr ? 'اكتب رقم الحجز (مثل 2075) أو اسم العميل أو الجوال...' : 'Type booking # (e.g. 2075), customer name or phone...') + '" />' +
                  '<div id="zeyad-res-lookup-dropdown" class="zeyad-res-lookup-dropdown" role="listbox"' + (state.lookupOpen ? '' : ' hidden') + '>' + buildLookupDropdownHtml() + '</div>' +
                '</div>' +
                '<div id="zeyad-draft-detected-nums" class="zeyad-draft-detected-nums" hidden></div>' +
                '<div id="zeyad-linked-res-list" class="zeyad-linked-res-list">' + buildLinkedCardsHtml() + '</div>' +
              '</div>' +
              '<textarea id="zeyad-ed-content" class="textarea zeyad-ed-textarea" placeholder="' + (isAr ? 'اكتب أو الصق المحتوى هنا — يُحفظ تلقائياً ويُكتشف رقم الحجز تلقائياً...' : 'Write or paste here — auto-saves and detects booking numbers...') + '">' + esc(state.editor.content) + '</textarea>' +
              '<div class="zeyad-draft-meta-row">' +
                '<input id="zeyad-ed-cat" class="input" type="text" value="' + esc(state.editor.category) + '" placeholder="' + (isAr ? 'التصنيف (اختياري)' : 'Category (optional)') + '" />' +
                '<input id="zeyad-ed-tags" class="input" type="text" value="' + esc(state.editor.tags) + '" placeholder="' + (isAr ? 'وسوم مفصولة بفاصلة' : 'Tags (comma-separated)') + '" />' +
                '<input id="zeyad-ed-res" class="input" type="text" value="' + esc(state.editor.linkedReservationNumber) + '" placeholder="' + (isAr ? 'رقم الحجز الأساسي (تلقائي)' : 'Primary booking #') + '" />' +
              '</div>' +
              '<input id="zeyad-ed-links" class="input" type="text" dir="ltr" value="' + esc(String(state.editor.links || '').replace(/\n/g, ', ')) + '" placeholder="' + (isAr ? 'روابط أو مراجع (اختياري، مفصولة بفاصلة)' : 'Reference links (optional)') + '" />' +
              (state.editor.id && state.editor.status === 'draft'
                ? '<div class="zeyad-draft-convert-bar">' +
                    '<span class="zeyad-muted">' + (isAr ? 'تحويل المسودة إلى عنصر فعلي:' : 'Convert to live item:') + '</span>' +
                    '<button type="button" class="btn btn-xs" data-conv="follow_up">' + (isAr ? 'متابعة' : 'Follow-up') + '</button>' +
                    '<button type="button" class="btn btn-xs" data-conv="knowledge">' + (isAr ? 'معلومة معرفة' : 'Knowledge') + '</button>' +
                    '<button type="button" class="btn btn-xs" data-conv="report">' + (isAr ? 'تقرير' : 'Report') + '</button>' +
                    '<button type="button" class="btn btn-xs" data-conv="problem">' + (isAr ? 'مشكلة' : 'Problem') + '</button>' +
                    '<button type="button" class="btn btn-xs" data-conv="my_day">' + (isAr ? 'مهمة يومي' : 'My Day Task') + '</button>' +
                  '</div>'
                : '') +
            '</section>' +
          '</div>' +
        '</div>';

      if (state.lastError) showBanner(state.lastError, state.saveStatus === 'conflict' ? 'conflict' : 'error');

      bindListClicks();
      bindLinkedCardEvents();
      refreshDetectedChips();

      var newBtn = container.querySelector('#zeyad-draft-new-btn');
      if (newBtn) newBtn.addEventListener('click', function () {
        state.selectedId = '';
        state.editor = emptyEditor();
        state.linkedReservations = [];
        state.expandedResIds = {};
        state.revisionsOpen = false;
        state.confirmDeleteOpen = false;
        state.lookupOpen = false;
        state.lookupQuery = '';
        state.dirty = false;
        state.saveStatus = 'idle';
        state.lastError = '';
        draw();
      });

      var tplBtn = container.querySelector('#zeyad-draft-templates-btn');
      if (tplBtn) tplBtn.addEventListener('click', function () {
        state.templatesOpen = !state.templatesOpen;
        draw();
      });

      container.querySelectorAll('[data-apply-tpl]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var key = btn.getAttribute('data-apply-tpl');
          var tpl = DRAFT_TEMPLATES.find(function (t) { return t.key === key; });
          if (!tpl) return;
          state.selectedId = '';
          state.editor = emptyEditor();
          state.editor.draftType = tpl.draftType;
          state.editor.title = isAr ? tpl.titleAr : tpl.titleEn;
          state.editor.content = isAr ? tpl.bodyAr : tpl.bodyEn;
          state.linkedReservations = [];
          state.templatesOpen = false;
          state.dirty = true;
          state.saveStatus = 'idle';
          draw();
        });
      });

      var lookupInput = container.querySelector('#zeyad-res-lookup-input');
      if (lookupInput) {
        lookupInput.addEventListener('input', function () {
          var val = lookupInput.value;
          if (state.lookupTimer) clearTimeout(state.lookupTimer);
          state.lookupTimer = setTimeout(function () {
            runReservationLookup(val);
          }, 260);
        });
        lookupInput.addEventListener('keydown', function (ev) {
          if (ev.key === 'Escape') {
            state.lookupOpen = false;
            updateLookupDropdown();
            return;
          }
          if (!state.lookupOpen || !state.lookupResults.length) return;
          if (ev.key === 'ArrowDown') {
            ev.preventDefault();
            state.lookupActiveIdx = (state.lookupActiveIdx + 1) % state.lookupResults.length;
            updateLookupDropdown();
          } else if (ev.key === 'ArrowUp') {
            ev.preventDefault();
            state.lookupActiveIdx = state.lookupActiveIdx <= 0 ? state.lookupResults.length - 1 : state.lookupActiveIdx - 1;
            updateLookupDropdown();
          } else if (ev.key === 'Enter' && state.lookupActiveIdx >= 0) {
            ev.preventDefault();
            var picked = state.lookupResults[state.lookupActiveIdx];
            if (picked) attachReservation(picked);
          }
        });
        lookupInput.addEventListener('blur', function () {
          setTimeout(function () {
            if (document.activeElement && document.activeElement.closest && document.activeElement.closest('#zeyad-res-lookup-dropdown')) return;
            state.lookupOpen = false;
            updateLookupDropdown();
          }, 180);
        });
      }

      var recBtn = container.querySelector('#zeyad-draft-recover-btn');
      if (recBtn && rec) recBtn.addEventListener('click', function () {
        state.editor = Object.assign(emptyEditor(), rec.editor);
        state.dirty = true;
        state.saveStatus = 'idle';
        draw();
      });
      var disBtn = container.querySelector('#zeyad-draft-discard-rec');
      if (disBtn) disBtn.addEventListener('click', function () {
        clearRecoverySnapshot();
        draw();
      });

      var searchEl = container.querySelector('#zeyad-draft-search');
      if (searchEl) searchEl.addEventListener('input', function () {
        state.search = searchEl.value;
        if (state.searchTimer) clearTimeout(state.searchTimer);
        state.searchTimer = setTimeout(function () {
          loadList(function () {
            var listEl = container.querySelector('#zeyad-drafts-list');
            if (listEl) listEl.innerHTML = buildListHtml();
            bindListClicks();
          });
        }, 250);
      });

      container.querySelectorAll('[data-dst]').forEach(function (b) {
        b.addEventListener('click', function () {
          state.filterStatus = b.getAttribute('data-dst');
          loadList();
        });
      });
      var typeSel = container.querySelector('#zeyad-draft-type-filter');
      if (typeSel) typeSel.addEventListener('change', function () {
        state.filterType = typeSel.value;
        loadList();
      });

      [
        ['#zeyad-ed-type', 'draftType', 'change'],
        ['#zeyad-ed-title', 'title', 'input'],
        ['#zeyad-ed-content', 'content', 'input'],
        ['#zeyad-ed-cat', 'category', 'input'],
        ['#zeyad-ed-tags', 'tags', 'input'],
        ['#zeyad-ed-res', 'linkedReservationNumber', 'input'],
        ['#zeyad-ed-links', 'links', 'input']
      ].forEach(function (spec) {
        var el = container.querySelector(spec[0]);
        if (el) el.addEventListener(spec[2], function () {
          state.editor[spec[1]] = el.value;
          if (spec[1] === 'title' || spec[1] === 'content') {
            refreshDetectedChips();
          }
          scheduleAutoSave();
        });
      });

      var saveNow = container.querySelector('#zeyad-draft-save-now');
      if (saveNow) saveNow.addEventListener('click', function () { doSave(false); });

      var pinBtn = container.querySelector('#zeyad-draft-pin');
      if (pinBtn) pinBtn.addEventListener('click', function () {
        invokeApi(api, 'toggleDraftPin', { id: state.editor.id }).then(function (resp) {
          if (resp && resp.success === false) {
            showBanner(resp.error || (isAr ? 'تعذر تحديث حالة التثبيت.' : 'Failed to toggle pin.'), 'error');
            return;
          }
          var d = (resp && resp.data && resp.data.draft) || null;
          if (d) {
            state.editor.isPinned = Boolean(d.isPinned);
            flashToast(d.isPinned ? (isAr ? 'تم تثبيت المسودة ★' : 'Draft pinned ★') : (isAr ? 'تم إلغاء التثبيت' : 'Unpinned'));
          }
          loadList();
        }).catch(function (err) { showBanner(String((err && err.message) || err), 'error'); });
      });

      var revBtn = container.querySelector('#zeyad-draft-revs');
      if (revBtn) revBtn.addEventListener('click', function () {
        if (state.revisionsOpen) {
          state.revisionsOpen = false;
          draw();
          return;
        }
        state.revisionsOpen = true;
        state.revisionsLoading = true;
        draw();
        invokeApi(api, 'getDraftRevisions', { draftId: state.editor.id }).then(function (resp) {
          state.revisionsLoading = false;
          var data = (resp && resp.data) || resp || {};
          state.revisions = Array.isArray(data.revisions) ? data.revisions : [];
          draw();
        }).catch(function (err) {
          state.revisionsLoading = false;
          state.revisionsOpen = false;
          showBanner(String((err && err.message) || err), 'error');
          draw();
        });
      });

      var revClose = container.querySelector('#zeyad-draft-rev-close');
      if (revClose) revClose.addEventListener('click', function () {
        state.revisionsOpen = false;
        draw();
      });

      container.querySelectorAll('[data-restore-rev]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var revId = btn.getAttribute('data-restore-rev');
          if (!revId) return;
          invokeApi(api, 'restoreDraftRevision', { draftId: state.editor.id, revisionId: revId }).then(function (resp) {
            if (resp && resp.success === false) {
              showBanner(resp.error || (isAr ? 'تعذر استعادة النسخة.' : 'Restore failed.'), 'error');
              return;
            }
            var data = (resp && resp.data) || resp || {};
            if (data.draft) {
              setEditorFromItem(data.draft, state.linkedReservations, false);
              flashToast(isAr ? 'تمت استعادة النسخة السابقة ✓' : 'Revision restored ✓');
              loadList(function () {
                var listEl = container.querySelector('#zeyad-drafts-list');
                if (listEl) listEl.innerHTML = buildListHtml();
                bindListClicks();
              });
            }
          }).catch(function (err) { showBanner(String((err && err.message) || err), 'error'); });
        });
      });

      var dupBtn = container.querySelector('#zeyad-draft-dup');
      if (dupBtn) dupBtn.addEventListener('click', function () {
        invokeApi(api, 'duplicateDraft', { id: state.editor.id }).then(function (resp) {
          if (resp && resp.success === false) {
            showBanner(resp.error || (isAr ? 'تعذر نسخ المسودة.' : 'Duplicate failed.'), 'error');
            return;
          }
          var d = (resp && resp.data && resp.data.draft) || null;
          loadList(function () { if (d) setEditorFromItem(d, [], false); else draw(); });
        }).catch(function (err) { showBanner(String((err && err.message) || err), 'error'); });
      });

      var archBtn = container.querySelector('#zeyad-draft-archive');
      if (archBtn) archBtn.addEventListener('click', function () {
        invokeApi(api, 'archiveDraft', { id: state.editor.id }).then(function (resp) {
          if (resp && resp.success === false) { showBanner(resp.error || 'Archive failed', 'error'); return; }
          state.selectedId = '';
          state.editor = emptyEditor();
          state.linkedReservations = [];
          state.dirty = false;
          loadList();
        }).catch(function (err) { showBanner(String((err && err.message) || err), 'error'); });
      });

      var restBtn = container.querySelector('#zeyad-draft-restore');
      if (restBtn) restBtn.addEventListener('click', function () {
        invokeApi(api, 'restoreDraft', { id: state.editor.id }).then(function (resp) {
          if (resp && resp.success === false) { showBanner(resp.error || 'Restore failed', 'error'); return; }
          state.editor.status = 'draft';
          state.filterStatus = 'draft';
          loadList();
        }).catch(function (err) { showBanner(String((err && err.message) || err), 'error'); });
      });

      var delBtn = container.querySelector('#zeyad-draft-del');
      if (delBtn) delBtn.addEventListener('click', function () {
        state.confirmDeleteOpen = true;
        draw();
      });
      var delNo = container.querySelector('#zeyad-draft-del-no');
      if (delNo) delNo.addEventListener('click', function () {
        state.confirmDeleteOpen = false;
        draw();
      });
      var delYes = container.querySelector('#zeyad-draft-del-yes');
      if (delYes) delYes.addEventListener('click', function () {
        invokeApi(api, 'deleteDraft', { id: state.editor.id }).then(function (resp) {
          if (resp && resp.success === false) { showBanner(resp.error || 'Delete failed', 'error'); return; }
          state.selectedId = '';
          state.editor = emptyEditor();
          state.linkedReservations = [];
          state.confirmDeleteOpen = false;
          state.dirty = false;
          clearRecoverySnapshot();
          loadList();
        }).catch(function (err) { showBanner(String((err && err.message) || err), 'error'); });
      });

      container.querySelectorAll('[data-conv]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var target = btn.getAttribute('data-conv');
          doSave(false).then(function (saveOut) {
            if (saveOut && (saveOut.error || saveOut.conflict)) return;
            if (!state.editor.id) return;
            invokeApi(api, 'convertDraft', { id: state.editor.id, target: target }).then(function (resp) {
              if (resp && resp.success === false) {
                showBanner(resp.error || resp.message || (isAr ? 'تعذر تحويل المسودة.' : 'Conversion failed.'), 'error');
                return;
              }
              state.selectedId = '';
              state.editor = emptyEditor();
              state.linkedReservations = [];
              state.dirty = false;
              state.saveStatus = 'saved';
              flashToast(isAr ? 'تم تحويل المسودة بنجاح ✓' : 'Draft converted ✓');
              loadList();
            }).catch(function (err) {
              showBanner(String((err && err.message) || (isAr ? 'تعذر تحويل المسودة.' : 'Conversion failed.')), 'error');
            });
          });
        });
      });
    }

    draw();
    loadList();
  }

  root.RGDrafts = {
    render: render,
    DRAFT_TYPES: DRAFT_TYPES,
    DRAFT_TEMPLATES: DRAFT_TEMPLATES,
    _invokeApi: invokeApi,
    _detectBookingNumbers: detectBookingNumbers,
    _formatBookingSummaryText: formatBookingSummaryText
  };
})(typeof window !== 'undefined' ? window : globalThis);
