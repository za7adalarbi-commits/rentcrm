/* ZEYAD Personal Operations Center — My Drafts (Hardened Autosave, Conflict Guard & Recovery) */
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
      return Promise.resolve().then(function () { return target.call(action, payload); });
    }
    if (target && typeof target.callApi === 'function') {
      return Promise.resolve().then(function () { return target.callApi(action, payload); });
    }
    if (root.RGApi && typeof root.RGApi.callApi === 'function') {
      return Promise.resolve().then(function () { return root.RGApi.callApi(action, payload); });
    }
    return Promise.reject(new Error('API_UNAVAILABLE: تعذر الوصول إلى طبقة الاتصال بالخادم.'));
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
    saveStatus: 'idle', // idle | saving | saved | offline | conflict | error
    lastSavedAt: '',
    lastError: '',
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

    // Show cached list instantly while refreshing in background
    if (!state.items.length) {
      var cached = readCachedList();
      if (cached && Array.isArray(cached.items) && cached.items.length) {
        state.items = cached.items;
        state.counts = cached.counts || state.counts;
      }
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
      if (lBtn) lBtn.addEventListener('click', function () { reloadCurrentFromServer(); });
    }

    function reloadCurrentFromServer() {
      if (!state.editor.id) return;
      invokeApi(api, 'getDraftById', { id: state.editor.id }).then(function (resp) {
        if (resp && resp.success === false) {
          showBanner(resp.error || (isAr ? 'تعذر تحميل أحدث نسخة.' : 'Failed to load latest draft.'), 'error');
          return;
        }
        var d = (resp && resp.data && resp.data.draft) || (resp && resp.draft) || null;
        if (d) {
          setEditorFromItem(d);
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
          state.lastError = resp.error || resp.message || (isAr ? 'تعذر تحميل المسودات.' : 'Failed to load drafts.');
          showBanner(state.lastError, 'error');
          if (cb) cb();
          return;
        }
        var d = (resp && resp.data) || resp || {};
        state.items = Array.isArray(d.items) ? d.items : [];
        state.counts = d.counts || { draft: 0, archived: 0, converted: 0, total: 0 };
        state.lastError = '';
        if (state.filterStatus === 'draft' && state.filterType === 'all' && !state.search) {
          cacheList(state.items, state.counts);
        }
        if (cb) cb();
        else draw();
      }).catch(function (err) {
        state.lastError = String((err && err.message) || (isAr ? 'تعذر الاتصال بالخادم.' : 'Server unavailable.'));
        showBanner(state.lastError, 'error');
        if (cb) cb();
      });
    }

    function doSave(forceNew) {
      if (state.saveTimer) {
        clearTimeout(state.saveTimer);
        state.saveTimer = null;
      }
      var ed = state.editor;
      if (!forceNew && !String(ed.title || '').trim() && !String(ed.content || '').trim() && !ed.id) {
        return Promise.resolve({ skipped: true });
      }
      if (state.inFlightSave) {
        state.pendingResave = true;
        return Promise.resolve({ queued: true });
      }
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
        linkedReservationNumber: ed.linkedReservationNumber,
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
          state.selectedId = saved.id;
          state.dirty = false;
          state.lastSavedAt = (resp && resp.data && resp.data.savedAt) || new Date().toISOString();
          clearRecoverySnapshot();
          state.saveStatus = 'saved';
          updateStatusEl();
          showBanner('', '');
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

    function setEditorFromItem(it) {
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
        version: it.version || 1,
        status: it.status || 'draft'
      };
      state.dirty = false;
      state.saveStatus = 'saved';
      state.lastSavedAt = it.updatedAt || '';
      state.lastError = '';
      draw();
    }

    function buildListHtml() {
      if (!state.items.length) {
        return '<div class="zeyad-hub-empty">' + (isAr ? 'لا توجد مسودات مطابقة حالياً.' : 'No matching drafts.') + '</div>';
      }
      return state.items.map(function (it) {
        return '<button type="button" class="zeyad-draft-card' + (it.id === state.selectedId ? ' is-active' : '') + '" data-open-draft="' + esc(it.id) + '">' +
          '<div class="zeyad-draft-card-top">' +
            '<span class="zeyad-mon-tag is-info">' + esc(typeLabel(it.draftType, isAr)) + '</span>' +
            '<span class="zeyad-muted">v' + Number(it.version || 1) + '</span>' +
          '</div>' +
          '<strong>' + esc(it.title || (isAr ? 'مسودة بدون عنوان' : 'Untitled draft')) + '</strong>' +
          '<div class="zeyad-muted">' + esc(String(it.content || '').slice(0, 72)) + '</div>' +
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
            doSave(false).then(function () { setEditorFromItem(found); });
          } else {
            setEditorFromItem(found);
          }
        });
      });
    }

    function draw() {
      var rec = readRecoverySnapshot();
      var showRecovery = rec && rec.editor && (rec.editor.title || rec.editor.content) && !state.editor.id && state.saveStatus === 'idle';
      container.innerHTML =
        '<div class="zeyad-drafts-page">' +
          '<header class="zeyad-hub-row-head">' +
            '<div><h2>' + (isAr ? 'مسوداتي' : 'My Drafts') + '</h2><p class="zeyad-muted">' + (isAr ? 'مساحة مركزية محفوظة في قاعدة البيانات للأعمال غير المكتملة مع حفظ تلقائي وحماية من التعارض' : 'DB-backed workspace for unfinished work with safe auto-save & conflict guard') + '</p></div>' +
            '<button type="button" class="btn btn-primary btn-sm" id="zeyad-draft-new-btn">' + (isAr ? '+ مسودة جديدة' : '+ New Draft') + '</button>' +
          '</header>' +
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
                  (state.editor.id ? '<button type="button" class="btn btn-xs" id="zeyad-draft-dup">' + (isAr ? 'نسخ' : 'Duplicate') + '</button>' : '') +
                  (state.editor.id && state.editor.status === 'draft' ? '<button type="button" class="btn btn-xs" id="zeyad-draft-archive">' + (isAr ? 'أرشفة' : 'Archive') + '</button>' : '') +
                  (state.editor.id && state.editor.status === 'archived' ? '<button type="button" class="btn btn-xs" id="zeyad-draft-restore">' + (isAr ? 'استعادة' : 'Restore') + '</button>' : '') +
                  (state.editor.id ? '<button type="button" class="btn btn-xs btn-danger" id="zeyad-draft-del">' + (isAr ? 'حذف' : 'Delete') + '</button>' : '') +
                '</div>' +
              '</div>' +
              '<div class="zeyad-draft-meta-row">' +
                '<select id="zeyad-ed-type" class="select zeyad-ed-type">' +
                  DRAFT_TYPES.map(function (t) {
                    return '<option value="' + t.key + '"' + (state.editor.draftType === t.key ? ' selected' : '') + '>' + (isAr ? t.ar : t.en) + '</option>';
                  }).join('') +
                '</select>' +
                '<input id="zeyad-ed-title" class="input" type="text" value="' + esc(state.editor.title) + '" placeholder="' + (isAr ? 'عنوان المسودة...' : 'Draft title...') + '" />' +
              '</div>' +
              '<textarea id="zeyad-ed-content" class="textarea zeyad-ed-textarea" placeholder="' + (isAr ? 'اكتب أو الصق المحتوى هنا — يُحفظ تلقائياً...' : 'Write or paste here — auto-saves automatically...') + '">' + esc(state.editor.content) + '</textarea>' +
              '<div class="zeyad-draft-meta-row">' +
                '<input id="zeyad-ed-cat" class="input" type="text" value="' + esc(state.editor.category) + '" placeholder="' + (isAr ? 'التصنيف (اختياري)' : 'Category (optional)') + '" />' +
                '<input id="zeyad-ed-tags" class="input" type="text" value="' + esc(state.editor.tags) + '" placeholder="' + (isAr ? 'وسوم مفصولة بفاصلة' : 'Tags (comma-separated)') + '" />' +
                '<input id="zeyad-ed-res" class="input" type="text" value="' + esc(state.editor.linkedReservationNumber) + '" placeholder="' + (isAr ? 'رقم حجز مرتبط (اختياري)' : 'Linked booking #') + '" />' +
              '</div>' +
              '<input id="zeyad-ed-links" class="input" type="text" dir="ltr" value="' + esc(String(state.editor.links || '').replace(/\n/g, ', ')) + '" placeholder="' + (isAr ? 'روابط أو مراجع (اختياري، مفصولة بفاصلة)' : 'Reference links (optional)') + '" />' +
              (state.editor.id && state.editor.status === 'draft'
                ? '<div class="zeyad-draft-convert-bar">' +
                    '<span class="zeyad-muted">' + (isAr ? 'تحويل المسودة إلى عنصر فعلي:' : 'Convert to live item:') + '</span>' +
                    '<button type="button" class="btn btn-xs" data-conv="knowledge">' + (isAr ? 'مركز المعرفة' : 'Knowledge') + '</button>' +
                    '<button type="button" class="btn btn-xs" data-conv="follow_up">' + (isAr ? 'متابعة' : 'Follow-up') + '</button>' +
                    '<button type="button" class="btn btn-xs" data-conv="problem">' + (isAr ? 'مشكلة' : 'Problem') + '</button>' +
                    '<button type="button" class="btn btn-xs" data-conv="my_day">' + (isAr ? 'مهمة يومي' : 'My Day Task') + '</button>' +
                  '</div>'
                : '') +
            '</section>' +
          '</div>' +
        '</div>';

      if (state.lastError) showBanner(state.lastError, state.saveStatus === 'conflict' ? 'conflict' : 'error');

      bindListClicks();
      var newBtn = container.querySelector('#zeyad-draft-new-btn');
      if (newBtn) newBtn.addEventListener('click', function () {
        state.selectedId = '';
        state.editor = emptyEditor();
        state.dirty = false;
        state.saveStatus = 'idle';
        state.lastError = '';
        draw();
      });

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
          scheduleAutoSave();
        });
      });

      var saveNow = container.querySelector('#zeyad-draft-save-now');
      if (saveNow) saveNow.addEventListener('click', function () { doSave(false); });
      var dupBtn = container.querySelector('#zeyad-draft-dup');
      if (dupBtn) dupBtn.addEventListener('click', function () {
        invokeApi(api, 'duplicateDraft', { id: state.editor.id }).then(function (resp) {
          if (resp && resp.success === false) {
            showBanner(resp.error || (isAr ? 'تعذر نسخ المسودة.' : 'Duplicate failed.'), 'error');
            return;
          }
          var d = (resp && resp.data && resp.data.draft) || null;
          loadList(function () { if (d) setEditorFromItem(d); else draw(); });
        }).catch(function (err) { showBanner(String((err && err.message) || err), 'error'); });
      });
      var archBtn = container.querySelector('#zeyad-draft-archive');
      if (archBtn) archBtn.addEventListener('click', function () {
        invokeApi(api, 'archiveDraft', { id: state.editor.id }).then(function (resp) {
          if (resp && resp.success === false) { showBanner(resp.error || 'Archive failed', 'error'); return; }
          state.selectedId = '';
          state.editor = emptyEditor();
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
        if (typeof root.confirm === 'function' && !root.confirm(isAr ? 'هل تريد حذف هذه المسودة نهائياً؟' : 'Delete this draft permanently?')) return;
        invokeApi(api, 'deleteDraft', { id: state.editor.id }).then(function (resp) {
          if (resp && resp.success === false) { showBanner(resp.error || 'Delete failed', 'error'); return; }
          state.selectedId = '';
          state.editor = emptyEditor();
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
              state.dirty = false;
              state.saveStatus = 'saved';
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
    _invokeApi: invokeApi
  };
})(typeof window !== 'undefined' ? window : globalThis);
