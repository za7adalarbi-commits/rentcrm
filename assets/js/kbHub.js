/* ZEYAD Personal Operations Center — Smart Knowledge Center Hub V2 */
(function (root) {
  'use strict';

  var CACHE_KEY = 'zeyad_kb_hub_cache_v1';
  var PREFS_KEY = 'zeyad_kb_hub_prefs_v1';

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeHttpUrl(raw) {
    var s = String(raw || '').trim();
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s;
    return '';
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
    return Promise.reject(new Error('واجهة الاتصال بالخادم غير متاحة حالياً.'));
  }

  function loadPrefs() {
    var def = { viewMode: 'grid', cardSize: 'normal', sortBy: 'pinned' };
    try {
      var raw = localStorage.getItem(PREFS_KEY);
      if (!raw) return def;
      var p = JSON.parse(raw);
      return {
        viewMode: p.viewMode === 'list' ? 'list' : 'grid',
        cardSize: (p.cardSize === 'compact' || p.cardSize === 'large') ? p.cardSize : 'normal',
        sortBy: ['pinned', 'recent', 'most_viewed', 'title'].indexOf(p.sortBy) !== -1 ? p.sortBy : 'pinned'
      };
    } catch (_e) {
      return def;
    }
  }

  function savePrefs(prefs) {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch (_e) {}
  }

  function loadCache() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var p = JSON.parse(raw);
      return (p && typeof p === 'object') ? p : null;
    } catch (_e) {
      return null;
    }
  }

  function saveCache(overview, articles) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ overview: overview, articles: articles, ts: Date.now() }));
    } catch (_e) {}
  }

  function sortArticles(items, sortBy) {
    var arr = Array.isArray(items) ? items.slice() : [];
    arr.sort(function (a, b) {
      if (sortBy === 'title') {
        return String(a.title || '').localeCompare(String(b.title || ''), 'ar');
      }
      if (sortBy === 'most_viewed') {
        return Number(b.viewCount || 0) - Number(a.viewCount || 0);
      }
      if (sortBy === 'recent') {
        return String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''));
      }
      // default: pinned first, then favorite, then recent
      var pDiff = (b.isPinned ? 1 : 0) - (a.isPinned ? 1 : 0);
      if (pDiff !== 0) return pDiff;
      var fDiff = (b.isFavorite ? 1 : 0) - (a.isFavorite ? 1 : 0);
      if (fDiff !== 0) return fDiff;
      return String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''));
    });
    return arr;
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
    viewing: null,
    error: '',
    notice: '',
    confirmDeleteId: '',
    prefs: loadPrefs()
  };

  function mountInto(kbContainer, ctx) {
    if (!kbContainer || !ctx) return;
    if (kbContainer.querySelector('#zeyad-kb-v2-root')) return;
    var isAr = !(ctx.state && ctx.state.lang === 'en');
    var api = ctx.api || root.RGApi;

    var cached = loadCache();
    if (cached && !state.overview) {
      state.overview = cached.overview || null;
      state.articles = Array.isArray(cached.articles) ? cached.articles : [];
    }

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
    var searchTimer = null;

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

    function flashNotice(msg) {
      state.notice = msg || '';
      if (msg) {
        setTimeout(function () {
          state.notice = '';
          if (state.mode === 'hub' && !state.editorOpen) renderHub();
        }, 3200);
      }
    }

    function loadOverview() {
      if (!state.overview) {
        hubBody.innerHTML = '<div class="zeyad-hub-loading">' + (isAr ? 'جاري تحميل مركز المعرفة...' : 'Loading Knowledge Hub...') + '</div>';
      }
      Promise.all([
        invokeApi(api, 'getKbHubOverview', {}),
        invokeApi(api, 'getKbArticles', { categoryId: state.activeCat })
      ]).then(function (arr) {
        var ovResp = arr[0];
        var artResp = arr[1];
        if ((ovResp && ovResp.success === false) || (artResp && artResp.success === false)) {
          state.error = (ovResp && ovResp.error) || (artResp && artResp.error) || (isAr ? 'تعذر تحديث بيانات مركز المعرفة.' : 'Failed to refresh Knowledge Hub.');
        } else {
          state.overview = (ovResp && ovResp.data) || ovResp || {};
          state.articles = (artResp && artResp.data && Array.isArray(artResp.data.items)) ? artResp.data.items : [];
          state.error = '';
          if (state.activeCat === 'all') saveCache(state.overview, state.articles);
        }
        renderHub();
      }).catch(function (err) {
        state.error = String((err && err.message) || (isAr ? 'تعذر تحميل مركز المعرفة.' : 'Failed to load Knowledge Hub.'));
        renderHub();
      });
    }

    function openEditor(article) {
      state.viewing = null;
      state.confirmDeleteId = '';
      state.editorOpen = true;
      state.error = '';
      state.editing = article ? Object.assign({}, article) : {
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

    function buildBannerHtml() {
      var html = '';
      if (state.error) {
        html += '<div class="zeyad-mon-error-banner" role="alert">' +
          '<span>' + esc(state.error) + '</span>' +
          '<button type="button" class="btn btn-xs" id="zeyad-kb-retry-btn">' + (isAr ? 'إعادة المحاولة' : 'Retry') + '</button>' +
        '</div>';
      }
      if (state.notice) {
        html += '<div class="zeyad-mon-error-banner is-ok" role="status"><span>' + esc(state.notice) + '</span></div>';
      }
      return html;
    }

    function bindBannerRetry() {
      var rBtn = hubBody.querySelector('#zeyad-kb-retry-btn');
      if (rBtn) rBtn.addEventListener('click', function () { state.error = ''; loadOverview(); });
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
        var linksText = Array.isArray(e.links)
          ? e.links.map(function (lk) { return typeof lk === 'string' ? lk : (lk && lk.url) || ''; }).filter(Boolean).join('\n')
          : '';
        hubBody.innerHTML =
          buildBannerHtml() +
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
            '<textarea id="zeyad-kb-ed-links" class="textarea zeyad-ed-links" rows="2" placeholder="' + (isAr ? 'روابط مرجعية أو مرفقات (رابط https:// لكل سطر)...' : 'Reference links (one https:// URL per line)...') + '">' + esc(linksText) + '</textarea>' +
            '<div class="zeyad-kb-ed-footer">' +
              '<button type="button" class="btn btn-primary btn-sm" id="zeyad-kb-save-btn">' + (isAr ? 'حفظ في مركز المعرفة' : 'Save Entry') + '</button>' +
            '</div>' +
          '</div>';

        bindBannerRetry();
        hubBody.querySelector('#zeyad-kb-cancel-ed').addEventListener('click', function () { state.editorOpen = false; state.editing = null; state.error = ''; renderHub(); });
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
          if (!title) {
            state.error = isAr ? 'يرجى إدخال عنوان المعلومة قبل الحفظ.' : 'Please enter a title before saving.';
            renderHub();
            return;
          }
          var rawLinks = hubBody.querySelector('#zeyad-kb-ed-links').value || '';
          var links = rawLinks.split(/[\n,]+/).map(function (s) { return safeHttpUrl(s); }).filter(Boolean);
          invokeApi(api, 'saveKbArticle', {
            id: e.id,
            title: title,
            content: hubBody.querySelector('#zeyad-kb-ed-content').value,
            categoryId: hubBody.querySelector('#zeyad-kb-ed-cat').value,
            tags: hubBody.querySelector('#zeyad-kb-ed-tags').value,
            links: links,
            linkedReservationNumber: hubBody.querySelector('#zeyad-kb-ed-res').value.trim()
          }).then(function (resp) {
            if (resp && resp.success === false) {
              state.error = resp.error || resp.message || (isAr ? 'تعذر حفظ المقال.' : 'Could not save entry.');
              renderHub();
              return;
            }
            state.editorOpen = false;
            state.editing = null;
            state.error = '';
            flashNotice(isAr ? 'تم حفظ المعلومة في مركز المعرفة بنجاح.' : 'Entry saved to Knowledge Hub.');
            loadOverview();
          }).catch(function (err) {
            state.error = String((err && err.message) || (isAr ? 'تعذر حفظ المقال.' : 'Could not save entry.'));
            renderHub();
          });
        });
        hubBody.querySelector('#zeyad-kb-save-draft').addEventListener('click', function () {
          invokeApi(api, 'saveDraft', {
            draftType: 'knowledge',
            title: hubBody.querySelector('#zeyad-kb-ed-title').value.trim() || (isAr ? 'مسودة معرفة' : 'Knowledge draft'),
            content: hubBody.querySelector('#zeyad-kb-ed-content').value,
            category: hubBody.querySelector('#zeyad-kb-ed-cat').value,
            tags: hubBody.querySelector('#zeyad-kb-ed-tags').value.split(/[,،]/).map(function (x) { return x.trim(); }).filter(Boolean),
            linkedReservationNumber: hubBody.querySelector('#zeyad-kb-ed-res').value.trim()
          }).then(function (resp) {
            if (resp && resp.success === false) {
              state.error = resp.error || resp.message || (isAr ? 'تعذر حفظ المسودة.' : 'Failed to save draft.');
              renderHub();
              return;
            }
            state.editorOpen = false;
            if (typeof ctx.navigate === 'function') ctx.navigate('drafts');
          }).catch(function (err) {
            state.error = String((err && err.message) || (isAr ? 'تعذر حفظ المسودة.' : 'Failed to save draft.'));
            renderHub();
          });
        });
        return;
      }

      if (state.viewing) {
        var v = state.viewing.article;
        var revs = state.viewing.revisions || [];
        var vLinks = Array.isArray(v.links) ? v.links.map(function (lk) { return safeHttpUrl(typeof lk === 'string' ? lk : (lk && lk.url) || ''); }).filter(Boolean) : [];
        var isConfirmingDel = state.confirmDeleteId === v.id;
        hubBody.innerHTML =
          buildBannerHtml() +
          '<div class="zeyad-kb-editor-card">' +
            '<div class="zeyad-hub-row-head">' +
              '<h3>' + esc(v.title) + '</h3>' +
              '<div class="zeyad-hub-quick">' +
                '<button type="button" class="btn btn-xs" id="zeyad-kb-copy">' + (isAr ? 'نسخ' : 'Copy') + '</button>' +
                '<button type="button" class="btn btn-xs" id="zeyad-kb-pin">' + (v.isPinned ? (isAr ? 'إلغاء التثبيت' : 'Unpin') : (isAr ? 'تثبيت' : 'Pin')) + '</button>' +
                '<button type="button" class="btn btn-xs" id="zeyad-kb-fav">' + (v.isFavorite ? '★' : '☆') + '</button>' +
                '<button type="button" class="btn btn-xs" id="zeyad-kb-archive-v">' + (isAr ? 'أرشفة' : 'Archive') + '</button>' +
                (isConfirmingDel
                  ? '<button type="button" class="btn btn-xs btn-danger" id="zeyad-kb-del-confirm">' + (isAr ? 'تأكيد الحذف' : 'Confirm Delete') + '</button>'
                  : '<button type="button" class="btn btn-xs" id="zeyad-kb-del-v">' + (isAr ? 'حذف' : 'Delete') + '</button>') +
                '<button type="button" class="btn btn-xs btn-primary" id="zeyad-kb-edit-v">' + (isAr ? 'تعديل' : 'Edit') + '</button>' +
                '<button type="button" class="btn btn-xs" id="zeyad-kb-back-v">' + (isAr ? 'رجوع' : 'Back') + '</button>' +
              '</div>' +
            '</div>' +
            '<div class="zeyad-kb-meta">' +
              '<span>v' + Number(v.version || 1) + '</span> · <span>' + (isAr ? 'المشاهدات:' : 'Views:') + ' ' + Number(v.viewCount || 0) + '</span>' +
              (v.linkedReservationNumber ? ' · <span class="zeyad-mon-tag is-info">#' + esc(v.linkedReservationNumber) + '</span>' : '') +
            '</div>' +
            '<pre class="zeyad-kb-view-body">' + esc(v.content) + '</pre>' +
            (vLinks.length
              ? '<div class="zeyad-kb-links-box"><strong>' + (isAr ? 'روابط مرجعية:' : 'Links:') + '</strong>' +
                  vLinks.map(function (u) {
                    return '<a class="zeyad-kb-link-pill" href="' + esc(u) + '" target="_blank" rel="noopener noreferrer">' + esc(u) + '</a>';
                  }).join('') +
                '</div>'
              : '') +
            (revs.length ? '<div class="zeyad-kb-revs"><h4>' + (isAr ? 'سجل التعديلات (' + revs.length + ')' : 'Revisions') + '</h4>' + revs.slice(0, 5).map(function (rv) { return '<div class="zeyad-pip-log"><span>v' + rv.version + ' — ' + esc(rv.title) + '</span><span class="zeyad-muted">' + esc(rv.editedByName) + '</span></div>'; }).join('') + '</div>' : '') +
          '</div>';
        bindBannerRetry();
        hubBody.querySelector('#zeyad-kb-back-v').addEventListener('click', function () { state.viewing = null; state.confirmDeleteId = ''; renderHub(); });
        hubBody.querySelector('#zeyad-kb-edit-v').addEventListener('click', function () { openEditor(v); });
        hubBody.querySelector('#zeyad-kb-copy').addEventListener('click', function () {
          if (navigator.clipboard) navigator.clipboard.writeText(v.content || '').catch(function () {});
          flashNotice(isAr ? 'تم نسخ المحتوى إلى الحافظة.' : 'Copied to clipboard.');
          renderHub();
        });
        hubBody.querySelector('#zeyad-kb-pin').addEventListener('click', function () {
          invokeApi(api, 'toggleKbArticlePin', { id: v.id }).then(function (r) {
            state.viewing.article = (r && r.data && r.data.article) || v;
            renderHub();
          }).catch(function (err) { state.error = err.message; renderHub(); });
        });
        hubBody.querySelector('#zeyad-kb-fav').addEventListener('click', function () {
          invokeApi(api, 'toggleKbArticleFavorite', { id: v.id }).then(function (r) {
            state.viewing.article = (r && r.data && r.data.article) || v;
            renderHub();
          }).catch(function (err) { state.error = err.message; renderHub(); });
        });
        hubBody.querySelector('#zeyad-kb-archive-v').addEventListener('click', function () {
          invokeApi(api, 'archiveKbArticle', { id: v.id }).then(function (resp) {
            if (resp && resp.success === false) {
              state.error = resp.error || (isAr ? 'تعذر أرشفة المقال.' : 'Could not archive.');
              renderHub();
              return;
            }
            state.viewing = null;
            flashNotice(isAr ? 'تمت أرشفة المعلومة.' : 'Entry archived.');
            loadOverview();
          }).catch(function (err) { state.error = err.message; renderHub(); });
        });
        var delBtn = hubBody.querySelector('#zeyad-kb-del-v');
        if (delBtn) {
          delBtn.addEventListener('click', function () {
            state.confirmDeleteId = v.id;
            renderHub();
          });
        }
        var delConfirm = hubBody.querySelector('#zeyad-kb-del-confirm');
        if (delConfirm) {
          delConfirm.addEventListener('click', function () {
            invokeApi(api, 'deleteKbArticle', { id: v.id }).then(function (resp) {
              if (resp && resp.success === false) {
                state.error = resp.error || (isAr ? 'تعذر حذف المقال.' : 'Could not delete.');
                renderHub();
                return;
              }
              state.viewing = null;
              state.confirmDeleteId = '';
              flashNotice(isAr ? 'تم حذف المعلومة.' : 'Entry deleted.');
              loadOverview();
            }).catch(function (err) { state.error = err.message; renderHub(); });
          });
        }
        return;
      }

      var rawItems = state.searchResults ? state.searchResults.results : sortArticles(state.articles, state.prefs.sortBy);
      var gridCls = 'zeyad-kb-grid' + (state.prefs.viewMode === 'list' ? ' is-list' : '');
      var cardSizeCls = state.prefs.cardSize === 'compact' ? ' is-compact' : (state.prefs.cardSize === 'large' ? ' is-large' : '');

      hubBody.innerHTML =
        buildBannerHtml() +
        '<div class="zeyad-kb-search-wrap">' +
          '<input id="zeyad-kb-search-inp" class="input zeyad-kb-search-inp" type="search" value="' + esc(state.search) + '" placeholder="' + (isAr ? 'ابحث فوراً في كل المعرفة (المقالات + الشركات + السياسات + الأسئلة + الردود)...' : 'Search across all knowledge (articles + legacy records)...') + '" />' +
        '</div>' +
        '<div class="zeyad-kb-toolbar-custom">' +
          '<div class="zeyad-kb-summary-strip">' +
            '<span class="zeyad-mon-tag is-info">' + (isAr ? 'مقالات:' : 'Articles:') + ' ' + Number(counts.active || 0) + '</span>' +
            '<span class="zeyad-mon-tag is-warning">' + (isAr ? 'مثبتة:' : 'Pinned:') + ' ' + Number(counts.pinned || 0) + '</span>' +
            '<span class="zeyad-mon-tag is-success">' + (isAr ? 'شركات:' : 'Companies:') + ' ' + Number(counts.legacyCompanies || 0) + '</span>' +
            '<span class="zeyad-mon-tag">' + (isAr ? 'أسئلة/سياسات:' : 'FAQs/Policies:') + ' ' + (Number(counts.legacyFaqs || 0) + Number(counts.legacyPolicies || 0)) + '</span>' +
            '<span class="zeyad-mon-tag">' + (isAr ? 'مسودات:' : 'Drafts:') + ' ' + Number(counts.knowledgeDrafts || 0) + '</span>' +
          '</div>' +
          '<div class="zeyad-kb-view-controls">' +
            '<select id="zeyad-kb-sort-sel" class="select zeyad-mon-select" aria-label="' + (isAr ? 'الترتيب' : 'Sort') + '">' +
              '<option value="pinned"' + (state.prefs.sortBy === 'pinned' ? ' selected' : '') + '>' + (isAr ? 'المثبتة أولاً' : 'Pinned first') + '</option>' +
              '<option value="recent"' + (state.prefs.sortBy === 'recent' ? ' selected' : '') + '>' + (isAr ? 'الأحدث تعديلاً' : 'Most recent') + '</option>' +
              '<option value="most_viewed"' + (state.prefs.sortBy === 'most_viewed' ? ' selected' : '') + '>' + (isAr ? 'الأكثر مشاهدة' : 'Most viewed') + '</option>' +
              '<option value="title"' + (state.prefs.sortBy === 'title' ? ' selected' : '') + '>' + (isAr ? 'أبجدياً' : 'Title A-Z') + '</option>' +
            '</select>' +
            '<select id="zeyad-kb-size-sel" class="select zeyad-mon-select" aria-label="' + (isAr ? 'حجم البطاقات' : 'Card size') + '">' +
              '<option value="compact"' + (state.prefs.cardSize === 'compact' ? ' selected' : '') + '>' + (isAr ? 'مصغّر' : 'Compact') + '</option>' +
              '<option value="normal"' + (state.prefs.cardSize === 'normal' ? ' selected' : '') + '>' + (isAr ? 'عادي' : 'Normal') + '</option>' +
              '<option value="large"' + (state.prefs.cardSize === 'large' ? ' selected' : '') + '>' + (isAr ? 'كبير' : 'Large') + '</option>' +
            '</select>' +
            '<button type="button" class="btn btn-xs' + (state.prefs.viewMode === 'grid' ? ' btn-primary' : '') + '" data-kb-view="grid">' + (isAr ? 'شبكة' : 'Grid') + '</button>' +
            '<button type="button" class="btn btn-xs' + (state.prefs.viewMode === 'list' ? ' btn-primary' : '') + '" data-kb-view="list">' + (isAr ? 'قائمة' : 'List') + '</button>' +
          '</div>' +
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
          '<section class="' + gridCls + '">' +
            (!state.searchResults && pinned.length ? '<div class="zeyad-kb-sec-lbl">' + (isAr ? 'المثبتة والحديثة' : 'Pinned & Recent') + '</div>' : '') +
            (rawItems.length
              ? rawItems.map(function (it) {
                  var isArt = !it.source || it.source === 'article';
                  var bodyTxt = it.snippet !== undefined ? it.snippet : String(it.content || '').slice(0, state.prefs.cardSize === 'large' ? 280 : 140);
                  return '<button type="button" class="zeyad-kb-card' + cardSizeCls + '" ' + (isArt ? ('data-open-art="' + esc(it.id) + '"') : 'data-go-legacy="1"') + '>' +
                    '<div class="zeyad-draft-card-top">' +
                      '<span class="zeyad-mon-tag ' + (isArt ? 'is-info' : 'is-warning') + '">' + esc(it.source ? it.source : (it.isPinned ? (isAr ? 'مثبت' : 'Pinned') : (isAr ? 'معلومة' : 'Article'))) + '</span>' +
                      (it.isFavorite ? '<span style="color:#fbbf24;">★</span>' : '') +
                    '</div>' +
                    '<strong>' + highlight(it.title, state.search) + '</strong>' +
                    '<div class="zeyad-muted">' + highlight(bodyTxt, state.search) + '</div>' +
                  '</button>';
                }).join('')
              : '<div class="zeyad-hub-empty">' + (isAr ? 'لا توجد مقالات هنا بعد — اضغط «+ معلومة سريعة» للبدء. السجلات الكلاسيكية محفوظة بالكامل في التبويب المجاور.' : 'No entries yet — click Quick Note to start. Legacy records are preserved in the next tab.') + '</div>') +
          '</section>' +
        '</div>';

      bindBannerRetry();
      var inp = hubBody.querySelector('#zeyad-kb-search-inp');
      if (inp) {
        inp.addEventListener('input', function () {
          state.search = inp.value;
          if (searchTimer) clearTimeout(searchTimer);
          searchTimer = setTimeout(function () {
            if (!state.search.trim()) {
              state.searchResults = null;
              renderHub();
              return;
            }
            invokeApi(api, 'unifiedKbSearch', { query: state.search.trim() }).then(function (r) {
              if (r && r.success === false) {
                state.error = r.error || (isAr ? 'تعذر البحث الموحد.' : 'Search failed.');
              } else {
                state.searchResults = (r && r.data) || r;
                state.error = '';
              }
              renderHub();
            }).catch(function (err) {
              state.error = String((err && err.message) || (isAr ? 'تعذر البحث الموحد.' : 'Search failed.'));
              renderHub();
            });
          }, 260);
        });
      }
      var sortSel = hubBody.querySelector('#zeyad-kb-sort-sel');
      if (sortSel) sortSel.addEventListener('change', function () { state.prefs.sortBy = sortSel.value; savePrefs(state.prefs); renderHub(); });
      var sizeSel = hubBody.querySelector('#zeyad-kb-size-sel');
      if (sizeSel) sizeSel.addEventListener('change', function () { state.prefs.cardSize = sizeSel.value; savePrefs(state.prefs); renderHub(); });
      hubBody.querySelectorAll('[data-kb-view]').forEach(function (b) {
        b.addEventListener('click', function () {
          state.prefs.viewMode = b.getAttribute('data-kb-view') === 'list' ? 'list' : 'grid';
          savePrefs(state.prefs);
          renderHub();
        });
      });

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
          invokeApi(api, 'getKbArticleDetails', { id: b.getAttribute('data-open-art') }).then(function (r) {
            if (r && r.success === false) {
              state.error = r.error || (isAr ? 'تعذر فتح المقال.' : 'Could not open article.');
              renderHub();
              return;
            }
            state.viewing = (r && r.data) || r;
            state.confirmDeleteId = '';
            renderHub();
          }).catch(function (err) {
            state.error = String((err && err.message) || (isAr ? 'تعذر فتح المقال.' : 'Could not open article.'));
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
      invokeApi(api, 'getKbDuplicates', {}).then(function (r) {
        if (r && r.success === false) state.error = r.error || (isAr ? 'تعذر فحص التكرار.' : 'Duplicate check failed.');
        else state.duplicates = (r && r.data && r.data.duplicates) || [];
        renderHub();
      }).catch(function (err) {
        state.error = String((err && err.message) || (isAr ? 'تعذر فحص التكرار.' : 'Duplicate check failed.'));
        renderHub();
      });
    });
    bar.querySelector('#zeyad-kb-drafts-btn').addEventListener('click', function () {
      if (typeof ctx.navigate === 'function') ctx.navigate('drafts');
    });

    setMode(state.mode);
  }

  root.RGKbHub = {
    mountInto: mountInto,
    invokeApi: invokeApi,
    sortArticles: sortArticles
  };
})(typeof window !== 'undefined' ? window : globalThis);
