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

  function highlight(text, q) {
    var safe = esc(text);
    if (!q || q.length < 2) return safe;
    try {
      var escapedQ = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return safe.replace(new RegExp('(' + escapedQ + ')', 'ig'), '<mark class="zeyad-kb-hl">$1</mark>');
    } catch (_e) {
      return safe;
    }
  }

  var state = {
    mode: 'hub', // hub | legacy
    activeCat: 'all',
    search: '',
    overview: null,
    articles: [],
    searchResults: null,
    duplicates: null,
    editorOpen: false,
    editing: null,
    viewing: null
  };

  function mountInto(kbContainer, ctx) {
    if (!kbContainer || !ctx) return;
    if (kbContainer.querySelector('#zeyad-kb-v2-root')) return;
    var isAr = !(ctx.state && ctx.state.lang === 'en');
    var api = ctx.api || root.RGApi;

    var bar = document.createElement('div');
    bar.id = 'zeyad-kb-v2-root';
    bar.className = 'zeyad-kb-v2-root';
    bar.innerHTML =
      '<div class="zeyad-kb-mode-bar">' +
        '<div class="zeyad-hub-tabs">' +
          '<button type="button" class="zeyad-hub-tab is-active" data-kb-mode="hub">' + (isAr ? 'مركز المعرفة الذكي (جديد)' : 'Smart Knowledge Hub') + '</button>' +
          '<button type="button" class="zeyad-hub-tab" data-kb-mode="legacy">' + (isAr ? 'السجلات الكلاسيكية (الشركات / السياسات / الأسئلة)' : 'Legacy Records (Companies / Policies / FAQs)') + '</button>' +
        '</div>' +
        '<div class="zeyad-hub-quick">' +
          '<button type="button" class="btn btn-primary btn-xs" id="zeyad-kb-quick-add">' + (isAr ? '+ معلومة سريعة' : '+ Quick Note') + '</button>' +
          '<button type="button" class="btn btn-xs" id="zeyad-kb-dup-btn">' + (isAr ? 'فحص التكرار' : 'Duplicates') + '</button>' +
          '<button type="button" class="btn btn-xs" id="zeyad-kb-drafts-btn">' + (isAr ? 'المسودات' : 'Drafts') + '</button>' +
        '</div>' +
      '</div>' +
      '<div id="zeyad-kb-hub-body" class="zeyad-kb-hub-body"></div>';

    kbContainer.insertBefore(bar, kbContainer.firstChild);

    var legacySiblings = [];
    for (var i = 0; i < kbContainer.children.length; i += 1) {
      if (kbContainer.children[i] !== bar) legacySiblings.push(kbContainer.children[i]);
    }
    var hubBody = bar.querySelector('#zeyad-kb-hub-body');

    function setMode(m) {
      state.mode = m;
      bar.querySelectorAll('[data-kb-mode]').forEach(function (b) {
        b.classList.toggle('is-active', b.getAttribute('data-kb-mode') === m);
      });
      var isHub = m === 'hub';
      hubBody.hidden = !isHub;
      legacySiblings.forEach(function (el) { el.style.display = isHub ? 'none' : ''; });
      if (isHub) loadOverview();
    }

    function loadOverview() {
      hubBody.innerHTML = '<div class="zeyad-hub-loading">' + (isAr ? 'جاري تحميل مركز المعرفة...' : 'Loading Knowledge Hub...') + '</div>';
      Promise.all([
        api.call('getKbHubOverview', {}),
        api.call('getKbArticles', { categoryId: state.activeCat })
      ]).then(function (arr) {
        state.overview = (arr[0] && arr[0].data) || arr[0] || {};
        state.articles = (arr[1] && arr[1].data && arr[1].data.items) || [];
        renderHub();
      }).catch(function () {
        hubBody.innerHTML = '<div class="zeyad-hub-empty">' + (isAr ? 'تعذر تحميل مركز المعرفة.' : 'Failed to load Knowledge Hub.') + '</div>';
      });
    }

    function openEditor(article) {
      state.viewing = null;
      state.editorOpen = true;
      state.editing = article || {
        id: '',
        title: '',
        content: '',
        categoryId: state.activeCat !== 'all' ? state.activeCat : 'cat_general',
        infoType: 'general',
        tags: [],
        links: [],
        linkedReservationNumber: ''
      };
      renderHub();
    }

    function renderHub() {
      var ov = state.overview || {};
      var cats = Array.isArray(ov.categories) ? ov.categories : [];
      var counts = ov.counts || {};
      var tpls = Array.isArray(ov.templates) ? ov.templates : [];
      var pinned = Array.isArray(ov.pinned) ? ov.pinned : [];
      var tags = Array.isArray(ov.topTags) ? ov.topTags : [];

      if (state.editorOpen && state.editing) {
        var e = state.editing;
        hubBody.innerHTML =
          '<div class="zeyad-kb-editor-card">' +
            '<div class="zeyad-hub-row-head">' +
              '<h3>' + (e.id ? (isAr ? 'تعديل المعلومة' : 'Edit Entry') : (isAr ? 'إضافة معلومة سريعة' : 'Quick Add Knowledge')) + '</h3>' +
              '<div class="zeyad-hub-quick">' +
                '<button type="button" class="btn btn-xs" id="zeyad-kb-save-draft">' + (isAr ? 'حفظ كمسودة' : 'Save as Draft') + '</button>' +
                '<button type="button" class="btn btn-xs" id="zeyad-kb-cancel-ed">' + (isAr ? 'رجوع' : 'Back') + '</button>' +
              '</div>' +
            '</div>' +
            '<div class="zeyad-kb-tpl-strip">' +
              '<span class="zeyad-muted">' + (isAr ? 'قوالب جاهزة:' : 'Templates:') + '</span>' +
              tpls.map(function (t) {
                return '<button type="button" class="btn btn-xs" data-kb-tpl="' + esc(t.id) + '">' + esc(isAr ? t.nameAr : t.nameEn) + '</button>';
              }).join('') +
            '</div>' +
            '<div class="zeyad-draft-meta-row">' +
              '<input id="zeyad-kb-ed-title" class="input" type="text" value="' + esc(e.title) + '" placeholder="' + (isAr ? 'عنوان المعلومة...' : 'Entry title...') + '" />' +
              '<select id="zeyad-kb-ed-cat" class="select zeyad-ed-type">' +
                cats.map(function (c) {
                  return '<option value="' + esc(c.id) + '"' + (e.categoryId === c.id ? ' selected' : '') + '>' + esc(isAr ? c.nameAr : (c.nameEn || c.nameAr)) + '</option>';
                }).join('') +
              '</select>' +
            '</div>' +
            '<div class="zeyad-kb-fmt-bar">' +
              '<button type="button" class="btn btn-xs" data-fmt="h2">H2</button>' +
              '<button type="button" class="btn btn-xs" data-fmt="bold"><strong>B</strong></button>' +
              '<button type="button" class="btn btn-xs" data-fmt="list">• List</button>' +
              '<button type="button" class="btn btn-xs" data-fmt="quote">❝ Quote</button>' +
              '<button type="button" class="btn btn-xs" data-fmt="code">&lt;/&gt; Code</button>' +
              '<button type="button" class="btn btn-xs" data-fmt="table">⊞ Table</button>' +
            '</div>' +
            '<textarea id="zeyad-kb-ed-content" class="textarea zeyad-ed-textarea" placeholder="' + (isAr ? 'اكتب أو الصق النص مباشرة...' : 'Write or paste content directly...') + '">' + esc(e.content) + '</textarea>' +
            '<div class="zeyad-draft-meta-row">' +
              '<input id="zeyad-kb-ed-tags" class="input" type="text" value="' + esc(Array.isArray(e.tags) ? e.tags.join(', ') : '') + '" placeholder="' + (isAr ? 'وسوم مفصولة بفاصلة' : 'Tags (comma-separated)') + '" />' +
              '<input id="zeyad-kb-ed-res" class="input" type="text" value="' + esc(e.linkedReservationNumber || '') + '" placeholder="' + (isAr ? 'رقم حجز مرتبط (اختياري)' : 'Linked booking #') + '" />' +
            '</div>' +
            '<div class="zeyad-kb-ed-footer">' +
              '<button type="button" class="btn btn-primary btn-sm" id="zeyad-kb-save-btn">' + (isAr ? 'حفظ في مركز المعرفة' : 'Save Entry') + '</button>' +
            '</div>' +
          '</div>';

        hubBody.querySelector('#zeyad-kb-cancel-ed').addEventListener('click', function () { state.editorOpen = false; state.editing = null; renderHub(); });
        hubBody.querySelectorAll('[data-kb-tpl]').forEach(function (b) {
          b.addEventListener('click', function () {
            var t = tpls.find(function (x) { return x.id === b.getAttribute('data-kb-tpl'); });
            if (!t) return;
            var cEl = hubBody.querySelector('#zeyad-kb-ed-content');
            var catEl = hubBody.querySelector('#zeyad-kb-ed-cat');
            if (cEl) cEl.value = t.content;
            if (catEl && t.categoryId) catEl.value = t.categoryId;
          });
        });
        hubBody.querySelectorAll('[data-fmt]').forEach(function (b) {
          b.addEventListener('click', function () {
            var ta = hubBody.querySelector('#zeyad-kb-ed-content');
            if (!ta) return;
            var f = b.getAttribute('data-fmt');
            var snippets = { h2: '\n## عنوان\n', bold: '**نص**', list: '\n- عنصر 1\n- عنصر 2\n', quote: '\n> اقتباس\n', code: '\n```\n\n```\n', table: '\n| عمود 1 | عمود 2 |\n|---|---|\n| قيمة | قيمة |\n' };
            ta.value = ta.value + (snippets[f] || '');
            ta.focus();
          });
        });
        hubBody.querySelector('#zeyad-kb-save-btn').addEventListener('click', function () {
          var title = hubBody.querySelector('#zeyad-kb-ed-title').value.trim();
          if (!title) return;
          api.call('saveKbArticle', {
            id: e.id,
            title: title,
            content: hubBody.querySelector('#zeyad-kb-ed-content').value,
            categoryId: hubBody.querySelector('#zeyad-kb-ed-cat').value,
            tags: hubBody.querySelector('#zeyad-kb-ed-tags').value,
            linkedReservationNumber: hubBody.querySelector('#zeyad-kb-ed-res').value.trim()
          }).then(function () {
            state.editorOpen = false;
            state.editing = null;
            loadOverview();
          });
        });
        hubBody.querySelector('#zeyad-kb-save-draft').addEventListener('click', function () {
          api.call('saveDraft', {
            draftType: 'knowledge',
            title: hubBody.querySelector('#zeyad-kb-ed-title').value.trim() || (isAr ? 'مسودة معرفة' : 'Knowledge draft'),
            content: hubBody.querySelector('#zeyad-kb-ed-content').value,
            category: hubBody.querySelector('#zeyad-kb-ed-cat').value,
            tags: hubBody.querySelector('#zeyad-kb-ed-tags').value.split(/[,،]/).map(function (x) { return x.trim(); }).filter(Boolean),
            linkedReservationNumber: hubBody.querySelector('#zeyad-kb-ed-res').value.trim()
          }).then(function () {
            state.editorOpen = false;
            if (typeof ctx.navigate === 'function') ctx.navigate('drafts');
          });
        });
        return;
      }

      if (state.viewing) {
        var v = state.viewing.article;
        var revs = state.viewing.revisions || [];
        hubBody.innerHTML =
          '<div class="zeyad-kb-editor-card">' +
            '<div class="zeyad-hub-row-head">' +
              '<h3>' + esc(v.title) + '</h3>' +
              '<div class="zeyad-hub-quick">' +
                '<button type="button" class="btn btn-xs" id="zeyad-kb-copy">' + (isAr ? 'نسخ' : 'Copy') + '</button>' +
                '<button type="button" class="btn btn-xs" id="zeyad-kb-pin">' + (v.isPinned ? (isAr ? 'إلغاء التثبيت' : 'Unpin') : (isAr ? 'تثبيت' : 'Pin')) + '</button>' +
                '<button type="button" class="btn btn-xs" id="zeyad-kb-fav">' + (v.isFavorite ? '★' : '☆') + '</button>' +
                '<button type="button" class="btn btn-xs btn-primary" id="zeyad-kb-edit-v">' + (isAr ? 'تعديل' : 'Edit') + '</button>' +
                '<button type="button" class="btn btn-xs" id="zeyad-kb-back-v">' + (isAr ? 'رجوع' : 'Back') + '</button>' +
              '</div>' +
            '</div>' +
            '<div class="zeyad-kb-meta">' +
              '<span>v' + Number(v.version || 1) + '</span> · <span>' + (isAr ? 'المشاهدات:' : 'Views:') + ' ' + Number(v.viewCount || 0) + '</span>' +
              (v.linkedReservationNumber ? ' · <span class="zeyad-mon-tag is-info">#' + esc(v.linkedReservationNumber) + '</span>' : '') +
            '</div>' +
            '<pre class="zeyad-kb-view-body">' + esc(v.content) + '</pre>' +
            (revs.length ? '<div class="zeyad-kb-revs"><h4>' + (isAr ? 'سجل التعديلات (' + revs.length + ')' : 'Revisions') + '</h4>' + revs.slice(0, 5).map(function (rv) { return '<div class="zeyad-pip-log"><span>v' + rv.version + ' — ' + esc(rv.title) + '</span><span class="zeyad-muted">' + esc(rv.editedByName) + '</span></div>'; }).join('') + '</div>' : '') +
          '</div>';
        hubBody.querySelector('#zeyad-kb-back-v').addEventListener('click', function () { state.viewing = null; renderHub(); });
        hubBody.querySelector('#zeyad-kb-edit-v').addEventListener('click', function () { openEditor(v); });
        hubBody.querySelector('#zeyad-kb-copy').addEventListener('click', function () { if (navigator.clipboard) navigator.clipboard.writeText(v.content || ''); });
        hubBody.querySelector('#zeyad-kb-pin').addEventListener('click', function () { api.call('toggleKbArticlePin', { id: v.id }).then(function (r) { state.viewing.article = (r.data && r.data.article) || v; renderHub(); }); });
        hubBody.querySelector('#zeyad-kb-fav').addEventListener('click', function () { api.call('toggleKbArticleFavorite', { id: v.id }).then(function (r) { state.viewing.article = (r.data && r.data.article) || v; renderHub(); }); });
        return;
      }

      var listItems = state.searchResults ? state.searchResults.results : state.articles;
      hubBody.innerHTML =
        '<div class="zeyad-kb-search-wrap">' +
          '<input id="zeyad-kb-search-inp" class="input zeyad-kb-search-inp" type="search" value="' + esc(state.search) + '" placeholder="' + (isAr ? 'ابحث فوراً في كل المعرفة (المقالات + الشركات + السياسات + الأسئلة + الردود)...' : 'Search across all knowledge (articles + legacy records)...') + '" />' +
        '</div>' +
        '<div class="zeyad-kb-summary-strip">' +
          '<span class="zeyad-mon-tag is-info">' + (isAr ? 'مقالات:' : 'Articles:') + ' ' + Number(counts.active || 0) + '</span>' +
          '<span class="zeyad-mon-tag is-warning">' + (isAr ? 'مثبتة:' : 'Pinned:') + ' ' + Number(counts.pinned || 0) + '</span>' +
          '<span class="zeyad-mon-tag is-success">' + (isAr ? 'شركات:' : 'Companies:') + ' ' + Number(counts.legacyCompanies || 0) + '</span>' +
          '<span class="zeyad-mon-tag">' + (isAr ? 'أسئلة/سياسات:' : 'FAQs/Policies:') + ' ' + (Number(counts.legacyFaqs || 0) + Number(counts.legacyPolicies || 0)) + '</span>' +
          '<span class="zeyad-mon-tag">' + (isAr ? 'مسودات:' : 'Drafts:') + ' ' + Number(counts.knowledgeDrafts || 0) + '</span>' +
        '</div>' +
        (state.duplicates
          ? '<div class="zeyad-hub-card" style="margin-bottom:12px;">' +
              '<div class="zeyad-hub-row-head"><h4>' + (isAr ? 'معلومات متشابهة مقترح مراجعتها' : 'Possible Duplicates') + '</h4><button type="button" class="btn btn-xs" id="zeyad-kb-close-dup">×</button></div>' +
              (state.duplicates.length
                ? state.duplicates.map(function (dp) {
                    return '<div class="zeyad-pip-log"><span>' + esc(dp.a.title) + ' ↔ ' + esc(dp.b.title) + '</span><span class="zeyad-mon-tag is-warning">' + dp.similarity + '%</span></div>';
                  }).join('')
                : '<div class="zeyad-muted">' + (isAr ? 'لا توجد معلومات متكررة مكتشفة.' : 'No duplicates detected.') + '</div>') +
            '</div>'
          : '') +
        '<div class="zeyad-kb-layout">' +
          '<aside class="zeyad-kb-cats">' +
            '<button type="button" class="zeyad-kb-cat' + (state.activeCat === 'all' ? ' is-active' : '') + '" data-kb-cat="all">' + (isAr ? 'الكل' : 'All') + ' <span>' + Number(counts.active || 0) + '</span></button>' +
            cats.map(function (c) {
              return '<button type="button" class="zeyad-kb-cat' + (state.activeCat === c.id ? ' is-active' : '') + '" data-kb-cat="' + esc(c.id) + '">' + esc(isAr ? c.nameAr : (c.nameEn || c.nameAr)) + ' <span>' + Number(c.articleCount || 0) + '</span></button>';
            }).join('') +
            (tags.length ? '<div class="zeyad-kb-tags"><strong>' + (isAr ? 'وسوم شائعة' : 'Tags') + '</strong><div>' + tags.slice(0, 12).map(function (tg) { return '<span class="zeyad-mon-tag">#' + esc(tg.tag) + '</span>'; }).join(' ') + '</div></div>' : '') +
          '</aside>' +
          '<section class="zeyad-kb-grid">' +
            (!state.searchResults && pinned.length ? '<div class="zeyad-kb-sec-lbl">' + (isAr ? 'المثبتة والحديثة' : 'Pinned & Recent') + '</div>' : '') +
            (listItems.length
              ? listItems.map(function (it) {
                  var isArt = !it.source || it.source === 'article';
                  var bodyTxt = it.snippet !== undefined ? it.snippet : String(it.content || '').slice(0, 160);
                  return '<button type="button" class="zeyad-kb-card" ' + (isArt ? ('data-open-art="' + esc(it.id) + '"') : 'data-go-legacy="1"') + '>' +
                    '<div class="zeyad-draft-card-top">' +
                      '<span class="zeyad-mon-tag ' + (isArt ? 'is-info' : 'is-warning') + '">' + esc(it.source ? it.source : (it.isPinned ? (isAr ? 'مثبت' : 'Pinned') : (isAr ? 'معلومة' : 'Article'))) + '</span>' +
                      (it.isFavorite ? '<span style="color:#fbbf24;">★</span>' : '') +
                    '</div>' +
                    '<strong>' + highlight(it.title, state.search) + '</strong>' +
                    '<div class="zeyad-muted">' + highlight(bodyTxt, state.search) + '</div>' +
                  '</button>';
                }).join('')
              : '<div class="zeyad-hub-empty">' + (isAr ? 'لا توجد مقالات هنا بعد — اضغط «+ معلومة سريعة» للبدء.' : 'No entries yet — click Quick Note to start.') + '</div>') +
          '</section>' +
        '</div>';

      var inp = hubBody.querySelector('#zeyad-kb-search-inp');
      if (inp) {
        var timer = null;
        inp.addEventListener('input', function () {
          state.search = inp.value;
          if (timer) clearTimeout(timer);
          timer = setTimeout(function () {
            if (!state.search.trim()) {
              state.searchResults = null;
              renderHub();
              return;
            }
            api.call('unifiedKbSearch', { query: state.search.trim() }).then(function (r) {
              state.searchResults = (r && r.data) || r;
              renderHub();
            });
          }, 260);
        });
      }
      var closeDup = hubBody.querySelector('#zeyad-kb-close-dup');
      if (closeDup) closeDup.addEventListener('click', function () { state.duplicates = null; renderHub(); });
      hubBody.querySelectorAll('[data-kb-cat]').forEach(function (b) {
        b.addEventListener('click', function () {
          state.activeCat = b.getAttribute('data-kb-cat');
          state.searchResults = null;
          loadOverview();
        });
      });
      hubBody.querySelectorAll('[data-open-art]').forEach(function (b) {
        b.addEventListener('click', function () {
          api.call('getKbArticleDetails', { id: b.getAttribute('data-open-art') }).then(function (r) {
            state.viewing = (r && r.data) || r;
            renderHub();
          });
        });
      });
      hubBody.querySelectorAll('[data-go-legacy]').forEach(function (b) {
        b.addEventListener('click', function () { setMode('legacy'); });
      });
    }

    bar.querySelectorAll('[data-kb-mode]').forEach(function (b) {
      b.addEventListener('click', function () { setMode(b.getAttribute('data-kb-mode')); });
    });
    bar.querySelector('#zeyad-kb-quick-add').addEventListener('click', function () { setMode('hub'); openEditor(null); });
    bar.querySelector('#zeyad-kb-dup-btn').addEventListener('click', function () {
      setMode('hub');
      api.call('getKbDuplicates', {}).then(function (r) {
        state.duplicates = (r && r.data && r.data.duplicates) || [];
        renderHub();
      });
    });
    bar.querySelector('#zeyad-kb-drafts-btn').addEventListener('click', function () {
      if (typeof ctx.navigate === 'function') ctx.navigate('drafts');
    });

    setMode(state.mode);
  }

  root.RGKbHub = {
    mountInto: mountInto
  };
})(typeof window !== 'undefined' ? window : globalThis);
