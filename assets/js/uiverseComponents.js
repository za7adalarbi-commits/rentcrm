/**
 * RENTAL GATE CRM — SCOPED UIVERSE COMPONENT CONTROLLERS (VANILLA BRIDGE)
 */
/*
From Uiverse.io by marcelodolza - https://uiverse.io/marcelodolza/fat-zebra-11
MIT License, Copyright (c) marcelodolza (Marcelo Dolza)
*/
/*
From Uiverse.io by _2944 - https://uiverse.io/_2944/weak-squid-36
MIT License, Copyright (c) _2944 (Матвій Овчинніков)
*/
(function (root) {
  'use strict';

  var SKIP_BTN_SELECTOR = [
    '.btn-danger',
    '.emp-del-btn',
    '.rg-uiv-skip',
    '.rg-uiv-emp-switch',
    '.rg-pull-mini-car-btn',
    '.btn-link-inline',
    '[data-modal-close]',
    '[data-uiv-skip="true"]'
  ].join(',');

  var SEND_KEYWORD_RE = /(?:حفظ|إرسال|ارسال|تأكيد|إضافة|اضافة|تحديث|تنفيذ|اعتماد|إنشاء|انشاء|دخول|تفعيل|save|send|submit|confirm|add|update|execute|approve|create|sign in|apply)/i;
  var DANGER_KEYWORD_RE = /(?:حذف|إلغاء|الغاء|مسح|delete|remove|cancel|close|إغلاق|اغلاق)/i;

  function esc(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getLang() {
    var lang = document.documentElement.getAttribute('lang');
    return lang === 'en' ? 'en' : 'ar';
  }

  function iconPlaneSvg() {
    return '<svg class="rg-uiv-send-plane" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>';
  }

  function iconCheckSvg() {
    return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
  }

  function iconRetrySvg() {
    return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg>';
  }

  function isEligibleSendButton(btn) {
    if (!btn || btn.nodeType !== 1 || btn.tagName !== 'BUTTON') return false;
    if (btn.matches(SKIP_BTN_SELECTOR)) return false;
    if (btn.classList.contains('rg-uiv-send-enhanced')) return true;
    var isSubmit = btn.type === 'submit' || btn.classList.contains('btn-primary');
    if (!isSubmit) return false;
    var txt = String(btn.textContent || '').trim();
    if (!txt || txt.length > 48) return false;
    if (DANGER_KEYWORD_RE.test(txt)) return false;
    if (btn.type === 'submit' || SEND_KEYWORD_RE.test(txt)) {
      return true;
    }
    return false;
  }

  function enhanceSendButton(btn, sizeHint) {
    if (!btn || btn.nodeType !== 1 || btn.dataset.rgUivEnhanced === '1') return btn;
    if (!isEligibleSendButton(btn)) return btn;

    var rawText = String(btn.textContent || '').trim();
    if (!rawText) return btn;
    btn.dataset.rgUivEnhanced = '1';
    btn.dataset.rgOrigLabel = rawText;
    btn.dataset.uivState = 'idle';

    var sizeCls = 'rg-uiv-send-md';
    if (sizeHint === 'sm' || btn.classList.contains('btn-sm')) sizeCls = 'rg-uiv-send-sm';
    else if (sizeHint === 'lg' || btn.classList.contains('auth-submit-btn')) sizeCls = 'rg-uiv-send-lg';

    btn.classList.add('rg-uiv-send-btn', sizeCls);
    btn.setAttribute('data-single-spinner', 'true');
    renderButtonInner(btn, 'idle', rawText);
    return btn;
  }

  function renderButtonInner(btn, state, labelText) {
    if (!btn || !btn.isConnected && btn.dataset.rgUivEnhanced !== '1') return;
    var isEn = getLang() === 'en';
    var orig = btn.dataset.rgOrigLabel || labelText || (isEn ? 'Submit' : 'إرسال');
    var displayLabel = labelText || orig;
    var iconHtml = iconPlaneSvg();
    if (state === 'loading') {
      iconHtml = '<span class="rg-uiv-send-spinner" aria-hidden="true"></span>';
      displayLabel = labelText || (isEn ? 'Saving...' : 'جاري التنفيذ...');
    } else if (state === 'sent') {
      iconHtml = iconCheckSvg();
      displayLabel = labelText || (isEn ? 'Sent' : 'تم الإرسال');
    } else if (state === 'error') {
      iconHtml = iconRetrySvg();
      displayLabel = labelText || (isEn ? 'Retry' : 'إعادة المحاولة');
    }

    btn.dataset.uivState = state;
    if (state === 'loading') {
      btn.setAttribute('aria-busy', 'true');
    } else {
      btn.removeAttribute('aria-busy');
    }
    btn.innerHTML =
      '<span class="rg-uiv-send-outline" aria-hidden="true"></span>' +
      '<span class="rg-uiv-send-wave" aria-hidden="true"></span>' +
      '<span class="rg-uiv-send-inner">' +
        '<span class="rg-uiv-send-icon">' + iconHtml + '</span>' +
        '<span class="rg-uiv-send-label">' + esc(displayLabel) + '</span>' +
      '</span>';
  }

  function setSendState(btn, nextState, customLabel) {
    if (!btn || btn.nodeType !== 1) return;
    if (btn._rgResetTimer) {
      clearTimeout(btn._rgResetTimer);
      btn._rgResetTimer = null;
    }
    if (btn.dataset.rgUivEnhanced !== '1') {
      enhanceSendButton(btn);
    }
    if (btn.dataset.rgUivEnhanced !== '1') {
      if (nextState === 'loading') {
        btn.disabled = true;
        btn.setAttribute('aria-busy', 'true');
      } else {
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
      }
      return;
    }

    if (nextState === 'loading') {
      btn.disabled = true;
      renderButtonInner(btn, 'loading', customLabel);
    } else if (nextState === 'sent') {
      // ONLY allowed after confirmed backend success!
      btn.disabled = false;
      renderButtonInner(btn, 'sent', customLabel);
      btn._rgResetTimer = setTimeout(function () {
        if (btn.isConnected && btn.dataset.uivState === 'sent') {
          renderButtonInner(btn, 'idle', btn.dataset.rgOrigLabel);
        }
      }, 1800);
    } else if (nextState === 'error') {
      btn.disabled = false;
      renderButtonInner(btn, 'error', customLabel);
    } else {
      btn.disabled = false;
      renderButtonInner(btn, 'idle', customLabel || btn.dataset.rgOrigLabel);
    }
  }

  async function runSendAction(btn, asyncFn, opts) {
    var options = opts || {};
    if (btn && btn.dataset.uivState === 'loading') {
      return { success: false, blocked: true, error: 'IN_FLIGHT' };
    }
    setSendState(btn, 'loading', options.loadingLabel);
    try {
      var res = await asyncFn();
      var ok = !(res && typeof res === 'object' && res.success === false);
      if (ok) {
        setSendState(btn, 'sent', options.sentLabel);
      } else {
        setSendState(btn, 'error', options.errorLabel);
      }
      return res;
    } catch (err) {
      setSendState(btn, 'error', options.errorLabel);
      throw err;
    }
  }

  function upgradeSendButtons(rootEl) {
    var scope = rootEl || document;
    if (!scope || !scope.querySelectorAll) return;
    scope.querySelectorAll('button.btn-primary, form button[type="submit"]').forEach(function (btn) {
      if (isEligibleSendButton(btn)) {
        enhanceSendButton(btn);
      }
    });
  }

  /* ========================================================================
     EmployeeStatusSwitch — Uiverse _2944/weak-squid-36
     ======================================================================== */
  function evaluateEmpSwitchLock(actor, target, allEmployees) {
    var isEn = getLang() === 'en';
    if (!actor || !target) {
      return { locked: true, unavailable: true, tooltip: isEn ? 'Unavailable' : 'غير متاح' };
    }
    var isSelf = actor.id === target.id;
    var isTargetDev = target.role === 'developer';
    var isActorDev = actor.role === 'developer';
    var canManage = actor.role === 'developer' || actor.role === 'general_manager' ||
      (Array.isArray(actor.permissions) && (actor.permissions.indexOf('all') !== -1 || actor.permissions.indexOf('manage_employees') !== -1));

    if (!canManage) {
      return { locked: true, unavailable: true, tooltip: isEn ? 'Requires manage_employees permission' : 'صلاحية إدارة الموظفين مطلوبة' };
    }
    if (isSelf) {
      return { locked: true, unavailable: true, tooltip: isEn ? 'Cannot disable your own active account' : 'لا يمكنك إيقاف حسابك الشخصي' };
    }
    if (isTargetDev && !isActorDev) {
      return { locked: true, unavailable: true, tooltip: isEn ? 'Only developer can modify developer accounts' : 'تعديل حساب المبرمج متاح للمبرمج فقط' };
    }
    if (target.status === 'active' && Array.isArray(allEmployees)) {
      if (target.role === 'developer') {
        var devs = allEmployees.filter(function (e) { return e && e.id !== target.id && e.role === 'developer' && e.status === 'active'; }).length;
        if (devs < 1) {
          return { locked: true, unavailable: true, tooltip: isEn ? 'Cannot disable last active developer' : 'لا يمكن إيقاف آخر حساب مبرمج نشط' };
        }
      }
      if (target.role === 'general_manager') {
        var gms = allEmployees.filter(function (e) { return e && e.id !== target.id && e.role === 'general_manager' && e.status === 'active'; }).length;
        if (gms < 1) {
          return { locked: true, unavailable: true, tooltip: isEn ? 'Cannot disable last active GM' : 'لا يمكن إيقاف آخر مدير عام نشط' };
        }
      }
    }
    return {
      locked: false,
      unavailable: false,
      tooltip: target.status === 'active'
        ? (isEn ? 'Active — click to disable account' : 'حساب نشط — اضغط لتعطيل الحساب')
        : (isEn ? 'Disabled — click to activate account' : 'حساب معطل — اضغط لتفعيل الحساب')
    };
  }

  function renderEmployeeStatusSwitchHtml(emp, actor, allEmployees) {
    var isEn = getLang() === 'en';
    var isActive = emp && emp.status === 'active';
    var policy = evaluateEmpSwitchLock(actor, emp, allEmployees);
    var nextStatus = isActive ? 'disabled' : 'active';
    var statusTxt = policy.unavailable
      ? (isActive ? (isEn ? 'Active (Locked)' : 'نشط (محمي)') : (isEn ? 'Unavailable' : 'غير متاح'))
      : (isActive ? (isEn ? 'Active' : 'نشط') : (isEn ? 'Disabled' : 'معطل'));
    var statusCls = policy.unavailable && !isActive
      ? 'is-unavailable'
      : (isActive ? 'is-active' : 'is-disabled');
    var iconSvg = isActive
      ? '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>'
      : '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';

    return '<div class="rg-uiv-switch-wrap" data-emp-switch-wrap="' + esc(emp.id) + '">' +
      '<button type="button" role="switch" class="rg-uiv-emp-switch" ' +
        'data-id="' + esc(emp.id) + '" ' +
        'data-next="' + esc(nextStatus) + '" ' +
        'data-updated-at="' + esc(emp.updatedAt || '') + '" ' +
        'data-unavailable="' + (policy.unavailable ? 'true' : 'false') + '" ' +
        'aria-checked="' + (isActive ? 'true' : 'false') + '" ' +
        'aria-label="' + esc(policy.tooltip) + '" ' +
        'title="' + esc(policy.tooltip) + '" ' +
        (policy.locked ? 'disabled' : '') + '>' +
        '<span class="rg-uiv-emp-slider">' +
          '<span class="rg-uiv-emp-circle">' + iconSvg + '</span>' +
        '</span>' +
      '</button>' +
      '<span class="rg-uiv-emp-status-text ' + statusCls + '">' + esc(statusTxt) + '</span>' +
    '</div>';
  }

  function updateEmployeeSwitchDom(btn, stateOpts) {
    if (!btn) return;
    var isEn = getLang() === 'en';
    var wrap = btn.closest('.rg-uiv-switch-wrap');
    var circle = btn.querySelector('.rg-uiv-emp-circle');
    var textEl = wrap ? wrap.querySelector('.rg-uiv-emp-status-text') : null;
    var loading = Boolean(stateOpts.loading);
    var active = Boolean(stateOpts.active);
    var unavailable = btn.getAttribute('data-unavailable') === 'true';

    btn.setAttribute('data-loading', loading ? 'true' : 'false');
    btn.setAttribute('aria-busy', loading ? 'true' : 'false');
    btn.setAttribute('aria-checked', active ? 'true' : 'false');
    btn.setAttribute('data-next', active ? 'disabled' : 'active');
    btn.disabled = loading || unavailable;
    if (stateOpts.updatedAt !== undefined) {
      btn.setAttribute('data-updated-at', String(stateOpts.updatedAt || ''));
    }

    if (circle) {
      if (loading) {
        circle.innerHTML = '<span class="rg-uiv-emp-spinner" aria-hidden="true"></span>';
      } else if (active) {
        circle.innerHTML = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
      } else {
        circle.innerHTML = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
      }
    }

    if (textEl) {
      if (loading) {
        textEl.textContent = isEn ? 'Updating...' : 'جاري التحديث...';
      } else if (unavailable && !active) {
        textEl.textContent = isEn ? 'Unavailable' : 'غير متاح';
        textEl.className = 'rg-uiv-emp-status-text is-unavailable';
      } else if (active) {
        textEl.textContent = unavailable ? (isEn ? 'Active (Locked)' : 'نشط (محمي)') : (isEn ? 'Active' : 'نشط');
        textEl.className = 'rg-uiv-emp-status-text is-active';
      } else {
        textEl.textContent = isEn ? 'Disabled' : 'معطل';
        textEl.className = 'rg-uiv-emp-status-text is-disabled';
      }
    }
  }

  // Observe dynamic renders of #app-root and #modal-root to upgrade eligible primary buttons automatically
  var observerBound = false;
  function initAutoEnhancer() {
    if (observerBound || typeof document === 'undefined') return;
    observerBound = true;
    var timer = null;
    var scheduleUpgrade = function () {
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () {
        upgradeSendButtons(document.getElementById('modal-root'));
        upgradeSendButtons(document.getElementById('app-root'));
      }, 24);
    };
    if (typeof MutationObserver !== 'undefined') {
      var obs = new MutationObserver(scheduleUpgrade);
      ['app-root', 'modal-root'].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) obs.observe(el, { childList: true, subtree: true });
      });
    }
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', scheduleUpgrade);
    } else {
      scheduleUpgrade();
    }
  }

  initAutoEnhancer();

  root.RGUiverse = {
    enhanceSendButton: enhanceSendButton,
    upgradeSendButtons: upgradeSendButtons,
    setSendState: setSendState,
    runSendAction: runSendAction,
    renderEmployeeStatusSwitchHtml: renderEmployeeStatusSwitchHtml,
    updateEmployeeSwitchDom: updateEmployeeSwitchDom,
    evaluateEmpSwitchLock: evaluateEmpSwitchLock
  };
}(window));
