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
  var state = {
    items: [],
    counts: { draft: 0, archived: 0, converted: 0, total: 0 },
    filterStatus: 'draft',
    filterType: 'all',
    search: '',
    selectedId: '',
    editor: { id: '', draftType: 'note', title: '', content: '', category: '', tags: '', links: '', linkedReservationNumber: '', version: 1, status: 'draft' },
    saveStatus: 'idle', // idle | saving | saved | offline | conflict
    saveTimer: null
  };

  function typeLabel(key, isAr) {
    for (var i = 0; i < DRAFT_TYPES.length; i += 1) {
      if (DRAFT_TYPES[i].key === key) return isAr ? DRAFT_TYPES[i].ar : DRAFT_TYPES[i].en;
    }
    return key;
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

  function statusText(isAr) {
    if (state.saveStatus === 'saving') return isAr ? 'جاري الحفظ التلقائي...' : 'Saving...';
    if (state.saveStatus === 'saved') return isAr ? 'تم الحفظ في قاعدة البيانات ✓' : 'Saved to DB ✓';
    if (state.saveStatus === 'offline') return isAr ? 'انقطع الاتصال — محفوظ محلياً للاستعادة' : 'Offline — saved locally';
    if (state.saveStatus === 'conflict') return isAr ? 'تعارض في النسخة — أعد تحميل أحدث نسخة' : 'Version conflict — reload latest';
    return isAr ? 'الحفظ التلقائي مفعّل' : 'Auto-save ready';
  }

  function render(container, ctx) {
    if (!container || !ctx) return;
    var isAr = !(ctx.state && ctx.state.lang === 'en');
    var api = ctx.api || root.RGApi;

    function loadList(cb) {
      api.call('getDrafts', {
        status: state.filterStatus,
        draftType: state.filterType,
        search: state.search
      }).then(function (resp) {
        var d = (resp && resp.data) || resp || {};
        state.items = Array.isArray(d.items) ? d.items : [];
        state.counts = d.counts || { draft: 0, archived: 0, converted: 0, total: 0 };
        if (cb) cb();
        else draw();
      }).catch(function () {
        if (cb) cb();
        else draw();
      });
    }

    function updateStatusEl() {
      var el = container.querySelector('#zeyad-draft-save-status');
      if (el) {
        el.textContent = statusText(isAr);
        el.className = 'zeyad-draft-status is-' + state.saveStatus;
      }
    }

    function doSave(forceNew) {
      if (state.saveTimer) {
        clearTimeout(state.saveTimer);
        state.saveTimer = null;
      }
      var ed = state.editor;
      if (!forceNew && !ed.title.trim() && !ed.content.trim() && !ed.id) return Promise.resolve();
      state.saveStatus = 'saving';
      updateStatusEl();
      saveRecoverySnapshot();

      var payload = {
        id: forceNew ? '' : ed.id,
        draftType: ed.draftType,
        title: ed.title,
        content: ed.content,
        category: ed.category,
        tags: ed.tags.split(/[,،]/).map(function (x) { return x.trim(); }).filter(Boolean),
        links: ed.links.split(/[\n,]+/).map(function (x) { return x.trim(); }).filter(Boolean),
        linkedReservationNumber: ed.linkedReservationNumber,
        expectedVersion: ed.id ? ed.version : undefined
      };
      return api.call('saveDraft', payload).then(function (resp) {
        if (resp && resp.success === false && resp.error === 'CONFLICT_STALE_DATA') {
          state.saveStatus = 'conflict';
          updateStatusEl();
          return;
        }
        var saved = (resp && resp.data && resp.data.draft) || (resp && resp.draft) || null;
        if (saved) {
          state.editor.id = saved.id;
          state.editor.version = saved.version || 1;
          state.selectedId = saved.id;
          clearRecoverySnapshot();
          state.saveStatus = 'saved';
          updateStatusEl();
          loadList(function () {
            var listEl = container.querySelector('#zeyad-drafts-list');
            if (listEl) listEl.innerHTML = buildListHtml();
            bindListClicks();
          });
        }
      }).catch(function (err) {
        var msg = String((err && err.message) || err || '');
        state.saveStatus = /CONFLICT/i.test(msg) ? 'conflict' : 'offline';
        updateStatusEl();
      });
    }

    function scheduleAutoSave() {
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
      state.saveStatus = 'saved';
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
          if (found) setEditorFromItem(found);
        });
      });
    }

    function draw() {
      var rec = readRecoverySnapshot();
      var showRecovery = rec && rec.editor && (rec.editor.title || rec.editor.content) && !state.editor.id && state.saveStatus === 'idle';
      container.innerHTML =
        '<div class="zeyad-drafts-page">' +
          '<header class="zeyad-hub-row-head">' +
            '<div><h2>' + (isAr ? 'مسوداتي' : 'My Drafts') + '</h2><p class="zeyad-muted">' + (isAr ? 'مساحة مركزية محفوظة في قاعدة البيانات للأعمال غير المكتملة مع حفظ تلقائي فوري' : 'DB-backed workspace for unfinished work with automatic saving') + '</p></div>' +
            '<button type="button" class="btn btn-primary btn-sm" id="zeyad-draft-new-btn">' + (isAr ? '+ مسودة جديدة' : '+ New Draft') + '</button>' +
          '</header>' +
          (showRecovery
            ? '<div class="zeyad-draft-recovery">' +
                '<span>' + (isAr ? 'يوجد محتوى غير محفوظ تم التقاطه محلياً للاستعادة.' : 'Found unsaved local recovery content.') + '</span>' +
                '<button type="button" class="btn btn-xs btn-primary" id="zeyad-draft-recover-btn">' + (isAr ? 'استعادة آخر نسخة' : 'Recover') + '</button>' +
                '<button type="button" class="btn btn-xs" id="zeyad-draft-discard-rec">' + (isAr ? 'تجاهل' : 'Discard') + '</button>' +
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
                '<input id="zeyad-ed-tags" class="input" type="text" value="' + esc(state.editor.tags) + '" placeholder="' + (isAr ? 'وسوم مفصولة بفاصلة' : 'Tags (comma-separated)') + '" />' +
                '<input id="zeyad-ed-res" class="input" type="text" value="' + esc(state.editor.linkedReservationNumber) + '" placeholder="' + (isAr ? 'رقم حجز مرتبط (اختياري)' : 'Linked booking #') + '" />' +
              '</div>' +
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

      bindListClicks();
      var newBtn = container.querySelector('#zeyad-draft-new-btn');
      if (newBtn) newBtn.addEventListener('click', function () {
        state.selectedId = '';
        state.editor = { id: '', draftType: 'note', title: '', content: '', category: '', tags: '', links: '', linkedReservationNumber: '', version: 1, status: 'draft' };
        state.saveStatus = 'idle';
        draw();
      });

      var recBtn = container.querySelector('#zeyad-draft-recover-btn');
      if (recBtn && rec) recBtn.addEventListener('click', function () {
        state.editor = rec.editor;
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
        loadList(function () {
          var listEl = container.querySelector('#zeyad-drafts-list');
          if (listEl) listEl.innerHTML = buildListHtml();
          bindListClicks();
        });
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

      var edType = container.querySelector('#zeyad-ed-type');
      var edTitle = container.querySelector('#zeyad-ed-title');
      var edContent = container.querySelector('#zeyad-ed-content');
      var edTags = container.querySelector('#zeyad-ed-tags');
      var edRes = container.querySelector('#zeyad-ed-res');
      [
        [edType, 'draftType', 'change'],
        [edTitle, 'title', 'input'],
        [edContent, 'content', 'input'],
        [edTags, 'tags', 'input'],
        [edRes, 'linkedReservationNumber', 'input']
      ].forEach(function (pair) {
        if (pair[0]) pair[0].addEventListener(pair[2], function () {
          state.editor[pair[1]] = pair[0].value;
          scheduleAutoSave();
        });
      });

      var saveNow = container.querySelector('#zeyad-draft-save-now');
      if (saveNow) saveNow.addEventListener('click', function () { doSave(false); });
      var dupBtn = container.querySelector('#zeyad-draft-dup');
      if (dupBtn) dupBtn.addEventListener('click', function () {
        api.call('duplicateDraft', { id: state.editor.id }).then(function (resp) {
          var d = (resp && resp.data && resp.data.draft) || null;
          loadList(function () { if (d) setEditorFromItem(d); else draw(); });
        });
      });
      var archBtn = container.querySelector('#zeyad-draft-archive');
      if (archBtn) archBtn.addEventListener('click', function () {
        api.call('archiveDraft', { id: state.editor.id }).then(function () {
          state.selectedId = '';
          state.editor.id = '';
          loadList();
        });
      });
      var restBtn = container.querySelector('#zeyad-draft-restore');
      if (restBtn) restBtn.addEventListener('click', function () {
        api.call('restoreDraft', { id: state.editor.id }).then(function () {
          state.editor.status = 'draft';
          state.filterStatus = 'draft';
          loadList();
        });
      });
      var delBtn = container.querySelector('#zeyad-draft-del');
      if (delBtn) delBtn.addEventListener('click', function () {
        if (typeof root.confirm === 'function' && !root.confirm(isAr ? 'هل تريد حذف هذه المسودة نهائياً؟' : 'Delete this draft permanently?')) return;
        api.call('deleteDraft', { id: state.editor.id }).then(function () {
          state.selectedId = '';
          state.editor = { id: '', draftType: 'note', title: '', content: '', category: '', tags: '', links: '', linkedReservationNumber: '', version: 1, status: 'draft' };
          loadList();
        });
      });
      container.querySelectorAll('[data-conv]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var target = btn.getAttribute('data-conv');
          doSave(false).then(function () {
            if (!state.editor.id) return;
            api.call('convertDraft', { id: state.editor.id, target: target }).then(function () {
              state.selectedId = '';
              state.editor.status = 'converted';
              loadList();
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
    DRAFT_TYPES: DRAFT_TYPES
  };
})(typeof window !== 'undefined' ? window : globalThis);
