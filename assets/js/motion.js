/* ZEYAD Personal Operations Center — Lightweight Motion, Animated KPI Counters & Live Visual Updates */
(function (root) {
  'use strict';

  var activeFrames = typeof WeakMap === 'function' ? new WeakMap() : null;
  var prevValues = typeof WeakMap === 'function' ? new WeakMap() : null;

  function isReducedMotion() {
    try {
      if (typeof document !== 'undefined' && document.documentElement) {
        if (document.documentElement.dataset && document.documentElement.dataset.reducedMotion === 'true') {
          return true;
        }
      }
      if (typeof root.matchMedia === 'function' && root.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        return true;
      }
    } catch (_e) {}
    return false;
  }

  function parseNumericText(raw) {
    var txt = String(raw == null ? '' : raw).trim();
    if (!txt) return null;
    // Normalize Arabic-Indic digits to ASCII for parsing while keeping display formatting simple
    var ascii = txt.replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 1632); });
    var m = /^([^\d+-]*)([+-]?\d{1,3}(?:,\d{3})*(?:\.\d+)?|[+-]?\d+(?:\.\d+)?)([^\d]*)$/.exec(ascii);
    if (!m) return null;
    var num = Number(m[2].replace(/,/g, ''));
    if (!isFinite(num)) return null;
    var decimals = m[2].indexOf('.') >= 0 ? (m[2].split('.')[1] || '').length : 0;
    return {
      prefix: m[1] || '',
      value: num,
      decimals: Math.min(2, decimals),
      hasComma: m[2].indexOf(',') >= 0,
      suffix: m[3] || ''
    };
  }

  function formatParsed(num, meta) {
    var fixed = meta.decimals > 0 ? num.toFixed(meta.decimals) : String(Math.round(num));
    if (meta.hasComma) {
      var parts = fixed.split('.');
      parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      fixed = parts.join('.');
    }
    return meta.prefix + fixed + meta.suffix;
  }

  function cancelFrame(el) {
    if (!activeFrames || !el) return;
    var prevId = activeFrames.get(el);
    if (prevId && typeof root.cancelAnimationFrame === 'function') {
      try { root.cancelAnimationFrame(prevId); } catch (_e) {}
    }
    activeFrames.delete(el);
  }

  function animateCounter(el, targetVal, opts) {
    if (!el) return;
    var o = opts || {};
    var parsed = typeof targetVal === 'number'
      ? { prefix: String(o.prefix || ''), value: targetVal, decimals: Number(o.decimals || 0), hasComma: Boolean(o.hasComma), suffix: String(o.suffix || '') }
      : parseNumericText(targetVal !== undefined ? targetVal : el.textContent);

    if (!parsed) return;
    var target = parsed.value;
    var finalFormatted = formatParsed(target, parsed);

    if (isReducedMotion() || typeof root.requestAnimationFrame !== 'function' || typeof root.performance === 'undefined') {
      el.textContent = finalFormatted;
      if (prevValues) prevValues.set(el, target);
      return;
    }

    var startVal = 0;
    if (o.from !== undefined && isFinite(Number(o.from))) {
      startVal = Number(o.from);
    } else if (prevValues && prevValues.has(el)) {
      startVal = Number(prevValues.get(el));
    } else if (target <= 3) {
      // Small counts render instantly to avoid distracting wobble
      el.textContent = finalFormatted;
      if (prevValues) prevValues.set(el, target);
      return;
    }

    if (Math.abs(target - startVal) < 0.01) {
      el.textContent = finalFormatted;
      if (prevValues) prevValues.set(el, target);
      return;
    }

    cancelFrame(el);
    var duration = Math.min(480, Math.max(160, Number(o.durationMs || 300)));
    var t0 = root.performance.now();

    function step(now) {
      var elapsed = now - t0;
      var p = Math.min(1, Math.max(0, elapsed / duration));
      // Ease-out cubic: snappy start, gentle landing
      var eased = 1 - Math.pow(1 - p, 3);
      var cur = startVal + (target - startVal) * eased;
      el.textContent = p >= 1 ? finalFormatted : formatParsed(cur, parsed);
      if (p < 1) {
        var fid = root.requestAnimationFrame(step);
        if (activeFrames) activeFrames.set(el, fid);
      } else {
        if (activeFrames) activeFrames.delete(el);
        if (prevValues) prevValues.set(el, target);
      }
    }

    var firstId = root.requestAnimationFrame(step);
    if (activeFrames) activeFrames.set(el, firstId);
  }

  function animateCountersIn(scopeEl, selector) {
    if (!scopeEl || typeof scopeEl.querySelectorAll !== 'function') return 0;
    var sel = selector || '.zeyad-mon-kpi-val, .kpi-value, .stat-value, [data-kpi-val]';
    var nodes = scopeEl.querySelectorAll(sel);
    var count = 0;
    for (var i = 0; i < nodes.length && i < 36; i += 1) {
      var el = nodes[i];
      if (!el || el.children.length > 0) continue;
      if (el.dataset && el.dataset.rgAnimatedText === el.textContent.trim()) continue;
      var txt = String(el.textContent || '').trim();
      var parsed = parseNumericText(txt);
      if (!parsed) continue;
      if (el.dataset) el.dataset.rgAnimatedText = txt;
      animateCounter(el, txt, { durationMs: 280 });
      count += 1;
    }
    return count;
  }

  function staggerRows(scopeEl, selector, maxItems) {
    if (!scopeEl || isReducedMotion() || typeof scopeEl.querySelectorAll !== 'function') return 0;
    var sel = selector || 'tbody tr, .zeyad-draft-card, .zeyad-hub-card';
    var cap = Math.min(24, Math.max(1, Number(maxItems || 16)));
    var nodes = scopeEl.querySelectorAll(sel);
    var applied = 0;
    for (var i = 0; i < nodes.length && i < cap; i += 1) {
      var el = nodes[i];
      if (!el || !el.style || (el.dataset && el.dataset.rgStaggerDone === '1')) continue;
      el.style.animationDelay = (i * 18) + 'ms';
      if (el.classList) el.classList.add('rg-stagger-item');
      if (el.dataset) el.dataset.rgStaggerDone = '1';
      applied += 1;
    }
    return applied;
  }

  function escapeAttr(val) {
    return String(val == null ? '' : val).replace(/["\\]/g, '\\$&');
  }

  function highlightRecord(key) {
    var clean = String(key == null ? '' : key).replace(/^#+/, '').trim();
    if (!clean || typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return 0;
    var escKey = escapeAttr(clean);
    var matches = document.querySelectorAll(
      '[data-res-id="' + escKey + '"], [data-reservation-number="' + escKey + '"], [data-row-id="' + escKey + '"], [data-res-card="' + escKey + '"]'
    );
    for (var i = 0; i < matches.length; i += 1) {
      var el = matches[i];
      if (!el || !el.classList) continue;
      el.classList.remove('is-row-updated');
      // Force single reflow only on the targeted updated row
      void el.offsetWidth;
      el.classList.add('is-row-updated');
    }
    return matches.length;
  }

  function dispatchRecordUpdated(detail) {
    if (typeof document === 'undefined' || typeof CustomEvent !== 'function') return false;
    try {
      document.dispatchEvent(new CustomEvent('rg:recordupdated', { detail: detail || {} }));
      return true;
    } catch (_e) {
      return false;
    }
  }

  function attachAutoObservers() {
    if (typeof document === 'undefined' || typeof MutationObserver !== 'function') return;
    var pending = false;
    var scheduleEnhance = function () {
      if (pending) return;
      pending = true;
      var run = function () {
        pending = false;
        var slot = document.querySelector('#route-slot') || document.querySelector('.main-content') || document.body;
        if (!slot) return;
        animateCountersIn(slot);
        staggerRows(slot, 'tbody tr, .zeyad-draft-card, .zeyad-hub-card', 14);
      };
      if (typeof root.requestAnimationFrame === 'function') {
        root.requestAnimationFrame(run);
      } else {
        setTimeout(run, 16);
      }
    };

    var boot = function () {
      var slot = document.querySelector('#route-slot') || document.querySelector('#app-root');
      if (slot) {
        var observer = new MutationObserver(function (mutations) {
          for (var i = 0; i < mutations.length; i += 1) {
            if (mutations[i].addedNodes && mutations[i].addedNodes.length > 0) {
              scheduleEnhance();
              break;
            }
          }
        });
        observer.observe(slot, { childList: true, subtree: true });
      }
      document.addEventListener('rg:recordupdated', function (ev) {
        var d = (ev && ev.detail) || {};
        if (d.reservationId) highlightRecord(d.reservationId);
        if (d.reservationNumber) highlightRecord(d.reservationNumber);
        if (d.id) highlightRecord(d.id);
        scheduleEnhance();
      });
      scheduleEnhance();
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', boot);
    } else {
      boot();
    }
  }

  attachAutoObservers();

  root.RGMotion = {
    isReducedMotion: isReducedMotion,
    parseNumericText: parseNumericText,
    animateCounter: animateCounter,
    animateCountersIn: animateCountersIn,
    staggerRows: staggerRows,
    highlightRecord: highlightRecord,
    dispatchRecordUpdated: dispatchRecordUpdated
  };
})(typeof window !== 'undefined' ? window : globalThis);
