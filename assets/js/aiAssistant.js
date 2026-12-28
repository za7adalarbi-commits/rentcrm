/* ZEYAD Personal Operations Center — AI Personal Assistant Module & Floating Widget */
(function (root) {
  'use strict';

  var activeConversationId = '';
  var drawerOpen = false;
  var aiStatusCache = null;

  function esc(val) {
    return String(val == null ? '' : val)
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

  function formatReplyHtml(text) {
    var safe = esc(text || '');
    return safe
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/#([A-Za-z0-9-]{4,20})/g, '<span class="zeyad-ai-res-ref">#$1</span>')
      .replace(/\n/g, '<br>');
  }

  function getPrompts(isAr) {
    if (isAr) {
      return [
        'ما الحجوزات المتأخرة أو التي تنتهي غداً بدون متابعة؟',
        'ما أهم 5 أولويات أحتاج التركيز عليها اليوم؟',
        'لخص المشكلات المفتوحة حالياً',
        'أنشئ مسودة ملاحظة في مركز المعرفة حول سياسة التأخير',
        'ما حالة آخر مزامنة للبيانات؟'
      ];
    }
    return [
      'Which overdue or tomorrow bookings lack follow-up?',
      'What are my top 5 priorities today?',
      'Summarize open problems right now',
      'Create a draft note for Knowledge Center about late return policy',
      'What is the latest sync status?'
    ];
  }

  function renderWorkspace(container, ctx, opts) {
    if (!container) return;
    opts = opts || {};
    ctx = ctx || {};
    var isCompact = Boolean(opts.compact);
    var lang = (ctx.state && ctx.state.lang === 'en') ? 'en' : 'ar';
    var isAr = lang === 'ar';
    var api = ctx.api || root.RGApi;

    var state = {
      conversations: [],
      messages: [],
      search: '',
      sending: false,
      testing: false,
      loadingModels: false,
      selectingModel: '',
      testNotice: '',
      testOk: false,
      availableModels: [],
      verifiedModels: [],
      unavailableModels: [],
      error: '',
      configured: aiStatusCache ? Boolean(aiStatusCache.configured) : true,
      providerLabel: (aiStatusCache && aiStatusCache.providerLabel) || '',
      model: (aiStatusCache && aiStatusCache.model) || '',
      missingReason: (aiStatusCache && aiStatusCache.missingReason) || '',
      warnings: (aiStatusCache && Array.isArray(aiStatusCache.warnings)) ? aiStatusCache.warnings : [],
      lastSyncAt: ''
    };

    function buildShell() {
      var promptsHtml = getPrompts(isAr).map(function (p) {
        return '<button type="button" class="zeyad-ai-chip" data-ai-prompt="' + esc(p) + '">' + esc(p) + '</button>';
      }).join('');

      var convListHtml = state.conversations.length
        ? state.conversations.map(function (c) {
            return (
              '<div class="zeyad-ai-conv-item' + (c.id === activeConversationId ? ' is-active' : '') + '" data-ai-conv="' + esc(c.id) + '">' +
                '<span class="zeyad-ai-conv-title">' + esc(c.title || (isAr ? 'محادثة جديدة' : 'New chat')) + '</span>' +
                '<button type="button" class="zeyad-ai-conv-del" data-ai-del="' + esc(c.id) + '" title="' + (isAr ? 'حذف' : 'Delete') + '">×</button>' +
              '</div>'
            );
          }).join('')
        : '<div class="zeyad-ai-empty-list">' + (isAr ? 'لا توجد محادثات محفوظة بعد.' : 'No saved conversations yet.') + '</div>';

      var msgsHtml = '';
      if (!state.messages.length) {
        msgsHtml = (
          '<div class="zeyad-ai-welcome">' +
            '<div class="zeyad-ai-orb">✦</div>' +
            '<h3>' + (isAr ? 'المساعد الشخصي الذكي — ZEYAD' : 'ZEYAD Personal AI Assistant') + '</h3>' +
            '<p>' + (isAr
              ? 'اسأل عن الحجوزات اليومية، المتأخرات، المشكلات، المتابعات، أو اطلب تلخيصاً للأنشطة بناءً على البيانات الحية.'
              : 'Ask about daily bookings, overdue returns, open problems, follow-ups, or live operational summaries.') + '</p>' +
            '<div class="zeyad-ai-chips">' + promptsHtml + '</div>' +
          '</div>'
        );
      } else {
        msgsHtml = state.messages.map(function (m) {
          var isUser = m.role === 'user';
          var pending = m.meta && m.meta.pendingAction;
          var actionCard = '';
          if (pending && pending.type) {
            actionCard = (
              '<div class="zeyad-ai-action-card">' +
                '<div class="zeyad-ai-action-label">' + esc(pending.label || (isAr ? 'إجراء مقترح يحتاج تأكيدك' : 'Proposed action')) + '</div>' +
                '<div class="zeyad-ai-action-btns">' +
                  '<button type="button" class="btn btn-sm btn-primary" data-ai-confirm="' + esc(m.id) + '">' + (isAr ? 'تأكيد التنفيذ' : 'Confirm Action') + '</button>' +
                  '<button type="button" class="btn btn-sm" data-ai-dismiss="' + esc(m.id) + '">' + (isAr ? 'إلغاء' : 'Dismiss') + '</button>' +
                '</div>' +
              '</div>'
            );
          }
          var metaLine = (!isUser && m.meta && m.meta.lastSyncAt)
            ? '<div class="zeyad-ai-msg-meta">' + (isAr ? 'آخر مزامنة للبيانات: ' : 'Data synced: ') + esc(m.meta.lastSyncAt) + '</div>'
            : '';
          return (
            '<div class="zeyad-ai-msg ' + (isUser ? 'is-user' : 'is-assistant') + '">' +
              '<div class="zeyad-ai-bubble">' + formatReplyHtml(m.content) + actionCard + metaLine + '</div>' +
            '</div>'
          );
        }).join('');
      }

      if (state.sending) {
        msgsHtml += '<div class="zeyad-ai-msg is-assistant"><div class="zeyad-ai-bubble is-thinking">' + (isAr ? 'جاري تحليل البيانات الفعلية...' : 'Analyzing live records...') + '</div></div>';
      }

      var statusBanner = !state.configured
        ? '<div class="zeyad-ai-notice-warn">' + esc(state.missingReason || (isAr
            ? 'المساعد الذكي غير مفعّل بعد على الخادم. يرجى إضافة AI_KEY و AI_MODEL في متغيرات البيئة على الخادم.'
            : 'AI Assistant is not active yet. Please configure AI_KEY and AI_MODEL in server environment variables.')) + '</div>'
        : '';

      var warnBanner = (state.warnings && state.warnings.length)
        ? '<div class="zeyad-ai-notice-warn">' + esc(state.warnings[0]) + '</div>'
        : '';

      var testBanner = state.testNotice
        ? '<div class="' + (state.testOk ? 'zeyad-ai-notice-ok' : 'zeyad-ai-notice-err') + '">' + esc(state.testNotice) + '</div>'
        : '';

      var verifiedList = Array.isArray(state.verifiedModels) ? state.verifiedModels : [];
      var unavailList = Array.isArray(state.unavailableModels) ? state.unavailableModels : [];
      var modelsBanner = '';
      if (verifiedList.length > 0) {
        modelsBanner = (
          '<div class="zeyad-ai-notice-ok" style="display:flex;flex-direction:column;gap:8px">' +
            '<strong>' + (isAr ? 'النماذج التي تم اختبارها وتعمل فعلياً لحسابك (اضغط لاختيار وتفعيل النموذج):' : 'Verified working NVIDIA models (click to activate):') + '</strong>' +
            '<div style="display:flex;flex-wrap:wrap;gap:6px" dir="ltr">' +
              verifiedList.map(function (m) {
                var mid = typeof m === 'string' ? m : (m.id || '');
                var lat = (m && typeof m.latencyMs === 'number') ? (' · ' + m.latencyMs + 'ms') : '';
                var isActive = mid === state.model;
                var isBusy = state.selectingModel === mid;
                return '<button type="button" class="btn btn-sm ' + (isActive ? 'btn-primary' : '') + '" data-ai-pick-model="' + esc(mid) + '"' + (isBusy ? ' disabled' : '') + '>' +
                  (isBusy ? '...' : (isActive ? '✓ ' : '')) + esc(mid) + esc(lat) +
                '</button>';
              }).join('') +
            '</div>' +
            (unavailList.length ? '<small style="opacity:0.8">' + (isAr ? 'غير متاحة (404): ' : 'Unavailable (404): ') + esc(unavailList.join(' · ')) + '</small>' : '') +
          '</div>'
        );
      } else if (state.availableModels && state.availableModels.length) {
        modelsBanner = '<div class="zeyad-ai-notice-warn" dir="ltr" style="text-align:left"><strong>' + (isAr ? 'النماذج المرشحة (اضغط لتجربة التفعيل):' : 'Candidate NVIDIA models (click to test & activate):') + '</strong><br>' +
          '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">' +
          state.availableModels.slice(0, 12).map(function (m) {
            return '<button type="button" class="btn btn-sm" data-ai-pick-model="' + esc(m) + '">' + esc(m) + '</button>';
          }).join('') +
          '</div></div>';
      }

      var errorBanner = state.error
        ? '<div class="zeyad-ai-notice-err">' + esc(state.error) + '</div>'
        : '';

      var providerBadge = state.providerLabel
        ? '<span class="zeyad-mon-tag ' + (state.configured ? 'is-success' : 'is-warning') + '" style="margin-inline-start:6px">' + esc(state.providerLabel) + (state.model ? ' · ' + esc(state.model) : '') + '</span>'
        : '';

      return (
        '<div class="zeyad-ai-layout' + (isCompact ? ' is-compact' : '') + '">' +
          (!isCompact ? (
            '<aside class="zeyad-ai-sidebar">' +
              '<button type="button" class="btn btn-primary zeyad-ai-new-btn" id="zeyad-ai-new-btn">+ ' + (isAr ? 'محادثة جديدة' : 'New Chat') + '</button>' +
              '<input type="search" id="zeyad-ai-search" class="input zeyad-ai-search" placeholder="' + (isAr ? 'ابحث في المحادثات...' : 'Search history...') + '" value="' + esc(state.search) + '">' +
              '<div class="zeyad-ai-conv-list">' + convListHtml + '</div>' +
            '</aside>'
          ) : '') +
          '<section class="zeyad-ai-main">' +
            '<header class="zeyad-ai-header">' +
              '<div>' +
                '<h2>' + (isAr ? 'المساعد الشخصي الذكي' : 'AI Personal Assistant') + providerBadge + '</h2>' +
                '<span class="zeyad-ai-sub">' + (isAr ? 'تحليل حي مرتبط ببيانات العمليات الفعلية' : 'Grounded on live operational data') + '</span>' +
              '</div>' +
              '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">' +
                '<button type="button" class="btn btn-sm" id="zeyad-ai-models-btn"' + (state.loadingModels ? ' disabled' : '') + '>' + (state.loadingModels ? (isAr ? 'جاري الجلب...' : 'Loading...') : (isAr ? 'عرض النماذج المتاحة' : 'List Models')) + '</button>' +
                '<button type="button" class="btn btn-sm" id="zeyad-ai-test-btn"' + (state.testing ? ' disabled' : '') + '>' + (state.testing ? (isAr ? 'جاري الفحص...' : 'Testing...') : (isAr ? 'اختبار الاتصال' : 'Test Connection')) + '</button>' +
                (isCompact ? '<button type="button" class="btn btn-sm zeyad-ai-close-drawer" id="zeyad-ai-close-drawer">×</button>' : '') +
              '</div>' +
            '</header>' +
            statusBanner +
            warnBanner +
            testBanner +
            modelsBanner +
            errorBanner +
            '<div class="zeyad-ai-messages" id="zeyad-ai-messages">' + msgsHtml + '</div>' +
            '<form class="zeyad-ai-composer" id="zeyad-ai-form">' +
              '<textarea id="zeyad-ai-input" class="input zeyad-ai-input" rows="2" placeholder="' + (isAr ? 'اكتب سؤالك أو طلبك هنا... (Shift+Enter لسطر جديد)' : 'Ask a question or request an action...') + '"></textarea>' +
              '<button type="submit" class="btn btn-primary zeyad-ai-send-btn"' + (state.sending ? ' disabled' : '') + '>' + (isAr ? 'إرسال' : 'Send') + '</button>' +
            '</form>' +
          '</section>' +
        '</div>'
      );
    }

    function scrollBottom() {
      var box = container.querySelector('#zeyad-ai-messages');
      if (box) box.scrollTop = box.scrollHeight;
    }

    function rerender() {
      container.innerHTML = buildShell();
      bindEvents();
      scrollBottom();
    }

    function loadConversations() {
      invokeApi(api, 'getAiConversations', { search: state.search }).then(function (resp) {
        var data = (resp && resp.data) ? resp.data : resp;
        state.conversations = (data && Array.isArray(data.items)) ? data.items : [];
        if (container.isConnected) rerender();
      }).catch(function () {});
    }

    function loadMessages(convId) {
      if (!convId) return;
      activeConversationId = convId;
      invokeApi(api, 'getAiConversationMessages', { conversationId: convId }).then(function (resp) {
        var data = (resp && resp.data) ? resp.data : resp;
        state.messages = (data && Array.isArray(data.items)) ? data.items : [];
        if (container.isConnected) rerender();
      }).catch(function () {});
    }

    function sendPrompt(text) {
      var clean = String(text || '').trim();
      if (!clean || state.sending) return;
      state.error = '';
      state.sending = true;
      state.messages.push({ id: 'tmp_' + Date.now(), role: 'user', content: clean, meta: {} });
      rerender();

      invokeApi(api, 'aiChat', {
        message: clean,
        conversationId: activeConversationId,
        lang: lang
      }).then(function (resp) {
        state.sending = false;
        var data = (resp && resp.data) ? resp.data : resp;
        if (resp && resp.success === false) {
          state.error = resp.error || resp.message || (isAr ? 'تعذر الحصول على رد المساعد الذكي.' : 'Failed to get AI response.');
          rerender();
          return;
        }
        if (data && data.conversationId) activeConversationId = data.conversationId;
        state.messages.push({
          id: (data && data.messageId) || ('ast_' + Date.now()),
          role: 'assistant',
          content: (data && data.reply) || '',
          meta: {
            lastSyncAt: data && data.contextSummary ? data.contextSummary.lastSyncAt : '',
            pendingAction: (data && data.pendingAction) || null
          }
        });
        loadConversations();
        if (container.isConnected) rerender();
      }).catch(function (err) {
        state.sending = false;
        state.error = String((err && err.message) || (isAr ? 'حدث خطأ أثناء الاتصال بالمساعد الذكي.' : 'AI request failed.'));
        if (container.isConnected) rerender();
      });
    }

    function bindEvents() {
      var form = container.querySelector('#zeyad-ai-form');
      var input = container.querySelector('#zeyad-ai-input');
      if (form && input) {
        form.addEventListener('submit', function (e) {
          e.preventDefault();
          var val = input.value;
          input.value = '';
          sendPrompt(val);
        });
        input.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            var val = input.value;
            input.value = '';
            sendPrompt(val);
          }
        });
      }

      container.querySelectorAll('[data-ai-prompt]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          sendPrompt(btn.getAttribute('data-ai-prompt') || '');
        });
      });

      var newBtn = container.querySelector('#zeyad-ai-new-btn');
      if (newBtn) {
        newBtn.addEventListener('click', function () {
          activeConversationId = '';
          state.messages = [];
          state.error = '';
          rerender();
        });
      }

      var searchEl = container.querySelector('#zeyad-ai-search');
      if (searchEl) {
        searchEl.addEventListener('input', function () {
          state.search = searchEl.value || '';
          loadConversations();
        });
      }

      container.querySelectorAll('[data-ai-conv]').forEach(function (row) {
        row.addEventListener('click', function (e) {
          if (e.target && e.target.getAttribute('data-ai-del')) return;
          loadMessages(row.getAttribute('data-ai-conv') || '');
        });
      });

      container.querySelectorAll('[data-ai-del]').forEach(function (btn) {
        btn.addEventListener('click', function (e) {
          e.stopPropagation();
          var id = btn.getAttribute('data-ai-del') || '';
          if (!id) return;
          invokeApi(api, 'deleteAiConversation', { conversationId: id }).then(function () {
            if (activeConversationId === id) {
              activeConversationId = '';
              state.messages = [];
            }
            loadConversations();
          }).catch(function () {});
        });
      });

      container.querySelectorAll('[data-ai-confirm]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var mid = btn.getAttribute('data-ai-confirm') || '';
          var msg = state.messages.find(function (x) { return x.id === mid; });
          var act = msg && msg.meta && msg.meta.pendingAction;
          if (!act) return;
          btn.disabled = true;
          invokeApi(api, 'confirmAiAction', { type: act.type, payload: act.payload }).then(function (resp) {
            if (resp && resp.success === false) {
              state.error = resp.error || resp.message || 'Action failed';
            } else {
              msg.meta.pendingAction = null;
              var doneMsg = isAr ? 'تم تنفيذ الإجراء بنجاح وحفظه في قاعدة البيانات.' : 'Action executed and saved successfully.';
              if (act.type === 'create_draft') {
                doneMsg = isAr ? 'تم حفظ المسودة في قسم «مسوداتي» بنجاح ويمكنك تحريرها أو تحويلها الآن.' : 'Draft saved to My Drafts successfully.';
              } else if (act.type === 'create_kb_note') {
                doneMsg = isAr ? 'تمت إضافة الملاحظة إلى مركز المعرفة الذكي بنجاح.' : 'Note added to the Smart Knowledge Center.';
              }
              state.messages.push({
                id: 'ok_' + Date.now(),
                role: 'assistant',
                content: doneMsg,
                meta: {}
              });
            }
            if (container.isConnected) rerender();
          }).catch(function (err) {
            state.error = String((err && err.message) || 'Action failed');
            if (container.isConnected) rerender();
          });
        });
      });

      container.querySelectorAll('[data-ai-dismiss]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var mid = btn.getAttribute('data-ai-dismiss') || '';
          var msg = state.messages.find(function (x) { return x.id === mid; });
          if (msg && msg.meta) msg.meta.pendingAction = null;
          rerender();
        });
      });

      container.querySelectorAll('[data-ai-pick-model]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var chosen = btn.getAttribute('data-ai-pick-model') || '';
          if (!chosen) return;
          state.selectingModel = chosen;
          state.testNotice = '';
          rerender();
          invokeApi(api, 'setAiModel', { model: chosen, _bypassCache: true }).then(function (resp) {
            state.selectingModel = '';
            var res = (resp && resp.data) ? resp.data : resp;
            if (res && res.ok) {
              state.testOk = true;
              state.configured = true;
              state.model = res.model || chosen;
              state.providerLabel = res.providerLabel || state.providerLabel;
              state.error = '';
              state.testNotice = res.message || ((isAr ? 'تم تفعيل النموذج بنجاح: ' : 'Activated model: ') + chosen);
            } else {
              state.testOk = false;
              state.testNotice = String((res && res.error) || (resp && resp.error) || (isAr ? 'النموذج غير متاح.' : 'Model unavailable.'));
            }
            if (container.isConnected) rerender();
          }).catch(function (err) {
            state.selectingModel = '';
            state.testOk = false;
            state.testNotice = String((err && err.message) || (isAr ? 'تعذر تفعيل النموذج.' : 'Failed to activate model.'));
            if (container.isConnected) rerender();
          });
        });
      });

      var modelsBtn = container.querySelector('#zeyad-ai-models-btn');
      if (modelsBtn) {
        modelsBtn.addEventListener('click', function () {
          state.loadingModels = true;
          state.testNotice = '';
          rerender();
          invokeApi(api, 'listAiModels', { probe: true, _bypassCache: true }).then(function (resp) {
            state.loadingModels = false;
            var res = (resp && resp.data) ? resp.data : resp;
            if (res && res.ok) {
              state.verifiedModels = Array.isArray(res.verifiedModels) ? res.verifiedModels : [];
              state.unavailableModels = Array.isArray(res.unavailableModels) ? res.unavailableModels : [];
              state.availableModels = Array.isArray(res.recommendedChatModels) && res.recommendedChatModels.length
                ? res.recommendedChatModels
                : (Array.isArray(res.models) ? res.models.slice(0, 12).map(function (m) { return m.id; }) : []);
              state.testOk = state.verifiedModels.length > 0;
              state.testNotice = state.verifiedModels.length > 0
                ? ((isAr ? 'تم التحقق فعلياً من النماذج العاملة: ' : 'Verified working models: ') + state.verifiedModels.length)
                : ((isAr ? 'تم جلب قائمة الكتالوج: ' : 'Catalog models loaded: ') + Number(res.totalCount || state.availableModels.length) + (isAr ? ' (لم يُعثر على نموذج دالة نشط).' : ' (no active chat endpoint responded 200).'));
            } else {
              state.testOk = false;
              state.verifiedModels = [];
              state.availableModels = [];
              state.testNotice = String((res && res.error) || (resp && resp.error) || (isAr ? 'تعذر جلب قائمة النماذج.' : 'Failed to load models.'));
            }
            if (container.isConnected) rerender();
          }).catch(function (err) {
            state.loadingModels = false;
            state.testOk = false;
            state.testNotice = String((err && err.message) || (isAr ? 'تعذر الاتصال بنقطة جلب النماذج.' : 'Model discovery call failed.'));
            if (container.isConnected) rerender();
          });
        });
      }

      var testBtn = container.querySelector('#zeyad-ai-test-btn');
      if (testBtn) {
        testBtn.addEventListener('click', function () {
          state.testing = true;
          state.testNotice = '';
          rerender();
          invokeApi(api, 'testAiConnection', { _bypassCache: true }).then(function (resp) {
            state.testing = false;
            var res = (resp && resp.data) ? resp.data : resp;
            if (resp && resp.success === false) {
              state.testOk = false;
              state.testNotice = String(resp.error || resp.message || (isAr ? 'فشل اختبار الاتصال بالمساعد الذكي.' : 'AI connection test failed.'));
            } else if (res && res.ok) {
              state.testOk = true;
              state.configured = true;
              state.error = '';
              state.verifiedModels = Array.isArray(res.verifiedModels) ? res.verifiedModels : [];
              state.unavailableModels = Array.isArray(res.unavailableModels) ? res.unavailableModels : [];
              state.availableModels = Array.isArray(res.availableModels) ? res.availableModels : [];
              state.providerLabel = res.providerLabel || state.providerLabel;
              state.model = res.model || state.model;
              state.testNotice = res.autoSwitched && res.message
                ? res.message
                : ((isAr ? 'تم الاتصال بنجاح — ' : 'Connected — ') + (res.model || '') + ' (' + Number(res.latencyMs || 0) + 'ms)');
            } else {
              state.testOk = false;
              state.verifiedModels = Array.isArray(res && res.verifiedModels) ? res.verifiedModels : [];
              state.unavailableModels = Array.isArray(res && res.unavailableModels) ? res.unavailableModels : [];
              state.availableModels = Array.isArray(res && res.availableModels) ? res.availableModels : [];
              state.testNotice = String((res && (res.message || res.errorCode)) || (isAr ? 'تعذر التحقق من اتصال المزود.' : 'Could not verify AI provider.'));
            }
            if (container.isConnected) rerender();
          }).catch(function (err) {
            state.testing = false;
            state.testOk = false;
            state.testNotice = String((err && err.message) || (isAr ? 'تعذر الاتصال بخدمة اختبار الذكاء الاصطناعي.' : 'AI test call failed.'));
            if (container.isConnected) rerender();
          });
        });
      }

      var closeDrawer = container.querySelector('#zeyad-ai-close-drawer');
      if (closeDrawer) {
        closeDrawer.addEventListener('click', function () {
          toggleDrawer(false, ctx);
        });
      }
    }

    rerender();

    invokeApi(api, 'getAiStatus', {}).then(function (resp) {
      aiStatusCache = (resp && resp.data) ? resp.data : resp;
      state.configured = Boolean(aiStatusCache && aiStatusCache.configured);
      state.providerLabel = (aiStatusCache && aiStatusCache.providerLabel) || '';
      state.model = (aiStatusCache && aiStatusCache.model) || '';
      state.missingReason = (aiStatusCache && aiStatusCache.missingReason) || '';
      state.warnings = (aiStatusCache && Array.isArray(aiStatusCache.warnings)) ? aiStatusCache.warnings : [];
      if (container.isConnected) rerender();
    }).catch(function () {});
    if (!isCompact) loadConversations();
  }

  function toggleDrawer(forceOpen, ctx) {
    drawerOpen = (typeof forceOpen === 'boolean') ? forceOpen : !drawerOpen;
    var drawer = document.getElementById('zeyad-ai-drawer');
    if (!drawer) return;
    drawer.hidden = !drawerOpen;
    drawer.classList.toggle('is-open', drawerOpen);
    if (drawerOpen) {
      var body = drawer.querySelector('#zeyad-ai-drawer-body');
      if (body) renderWorkspace(body, ctx || {}, { compact: true });
    }
  }

  function mountFloatingWidget(ctx) {
    if (typeof document === 'undefined') return;
    if (document.getElementById('zeyad-ai-fab')) return;
    var fab = document.createElement('button');
    fab.type = 'button';
    fab.id = 'zeyad-ai-fab';
    fab.className = 'zeyad-ai-fab';
    fab.setAttribute('aria-label', 'ZEYAD AI Assistant');
    fab.title = 'المساعد الذكي — ZEYAD';
    fab.innerHTML = '<span class="zeyad-ai-fab-icon">✦</span>';

    var drawer = document.createElement('div');
    drawer.id = 'zeyad-ai-drawer';
    drawer.className = 'zeyad-ai-drawer';
    drawer.hidden = true;
    drawer.innerHTML = '<div id="zeyad-ai-drawer-body"></div>';

    fab.addEventListener('click', function () {
      toggleDrawer(!drawerOpen, ctx);
    });

    document.body.appendChild(drawer);
    document.body.appendChild(fab);
  }

  root.RGAiAssistant = {
    render: function (container, ctx) {
      return renderWorkspace(container, ctx, { compact: false });
    },
    mountFloatingWidget: mountFloatingWidget,
    toggleDrawer: toggleDrawer
  };
})(typeof window !== 'undefined' ? window : globalThis);
