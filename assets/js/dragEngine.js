/**
 * RENTAL GATE CRM — Unified Drag & Drop Interaction Engine
 * Single shared Effect System across Kanban boards (My Follow-Ups, Problems) and sortable lists.
 * Uses Pointer Events (desktop + mobile touch without scroll conflicts), FLIP neighbor shifts,
 * velocity-based tilt preview, unified drop indicator, and smooth rollback on error/rejection.
 */
(function (root) {
  'use strict';

  var activeCleanup = null;

  function isReducedMotion() {
    if (document.documentElement && document.documentElement.dataset && document.documentElement.dataset.reducedMotion === 'true') {
      return true;
    }
    try {
      return Boolean(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (_e) {
      return false;
    }
  }

  function isInteractiveTarget(target, handleSelector) {
    if (!target || !target.closest) return false;
    if (handleSelector && target.closest(handleSelector)) return false;
    return Boolean(
      target.closest('button, a, input, select, textarea, label, [data-no-drag], .quick-status-select')
    );
  }

  function captureRects(elements, idAttr) {
    var map = {};
    for (var i = 0; i < elements.length; i++) {
      var el = elements[i];
      var id = el.getAttribute(idAttr);
      if (!id) continue;
      var r = el.getBoundingClientRect();
      map[id] = { left: r.left, top: r.top, el: el };
    }
    return map;
  }

  function playFlipShift(beforeMap, elements, idAttr, skipId) {
    if (isReducedMotion()) return;
    var studio = root.RGCrmStudioCore;
    var afterMap = captureRects(elements, idAttr);
    var deltas = studio && studio.computeFlipDeltas
      ? studio.computeFlipDeltas(beforeMap, afterMap)
      : {};
    Object.keys(deltas).forEach(function (id) {
      if (id === skipId) return;
      var entry = afterMap[id];
      var d = deltas[id];
      if (!entry || !entry.el || !d) return;
      var cardEl = entry.el;
      cardEl.style.transition = 'none';
      cardEl.style.transform = 'translate3d(' + d.dx + 'px, ' + d.dy + 'px, 0)';
      void cardEl.offsetWidth;
      cardEl.style.transition = 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)';
      cardEl.style.transform = 'translate3d(0, 0, 0)';
      setTimeout(function () {
        if (cardEl && cardEl.style) {
          cardEl.style.transition = '';
          cardEl.style.transform = '';
        }
      }, 210);
    });
  }

  function createDropIndicatorEl() {
    var ind = document.createElement('div');
    ind.className = 'rg-dnd-drop-indicator';
    ind.setAttribute('aria-hidden', 'true');
    return ind;
  }

  function createGhostFromCard(cardEl, rect) {
    var clone = cardEl.cloneNode(true);
    clone.classList.remove('rg-dnd-origin', 'is-dragging', 'rg-dnd-settled', 'rg-dnd-rollback');
    clone.classList.add('rg-dnd-ghost');
    clone.style.position = 'fixed';
    clone.style.left = rect.left + 'px';
    clone.style.top = rect.top + 'px';
    clone.style.width = rect.width + 'px';
    clone.style.height = rect.height + 'px';
    clone.style.margin = '0';
    clone.style.zIndex = '16000';
    clone.style.pointerEvents = 'none';
    clone.style.boxSizing = 'border-box';
    clone.style.willChange = 'transform';
    document.body.appendChild(clone);
    return clone;
  }

  function removeOrphanGhosts() {
    document.querySelectorAll('.rg-dnd-ghost, .rg-dnd-drop-indicator').forEach(function (el) {
      if (el && el.parentNode) el.parentNode.removeChild(el);
    });
    document.documentElement.classList.remove('rg-dnd-active');
    document.querySelectorAll('.rg-dnd-origin').forEach(function (el) {
      el.classList.remove('rg-dnd-origin');
    });
    document.querySelectorAll('.rg-dnd-drop-zone-active').forEach(function (el) {
      el.classList.remove('rg-dnd-drop-zone-active', 'is-drop-target');
    });
  }

  function attachKanban(options) {
    var boardEl = options && options.boardEl;
    if (!boardEl) return { destroy: function () {} };

    var cardSelector = options.cardSelector || '.rg-kanban-card[data-kanban-id]';
    var colSelector = options.colSelector || '.rg-kanban-col';
    var listSelector = options.listSelector || '.rg-kanban-list';
    var idAttr = options.idAttr || 'data-kanban-id';
    var colKeyAttr = options.colKeyAttr || 'data-col-key';
    var statusAttr = options.statusAttr || 'data-target-status';
    var canDragCard = typeof options.canDragCard === 'function'
      ? options.canDragCard
      : function (el) { return el.getAttribute('data-dnd-disabled') !== 'true'; };
    var onDrop = typeof options.onDrop === 'function' ? options.onDrop : function () {};
    var onReject = typeof options.onReject === 'function' ? options.onReject : null;

    // Disable native HTML5 drag hijacking on managed cards
    boardEl.querySelectorAll(cardSelector).forEach(function (el) {
      el.setAttribute('draggable', 'false');
    });

    var dragState = null;

    function finishDragCleanup() {
      if (!dragState) return;
      if (dragState.holdTimer) {
        clearTimeout(dragState.holdTimer);
        dragState.holdTimer = null;
      }
      if (dragState.rafScroll) {
        cancelAnimationFrame(dragState.rafScroll);
        dragState.rafScroll = 0;
      }
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('pointercancel', onPointerCancel);
      document.removeEventListener('keydown', onKeyDown);
      if (dragState.indicator && dragState.indicator.parentNode) {
        dragState.indicator.parentNode.removeChild(dragState.indicator);
      }
      if (dragState.ghost && dragState.ghost.parentNode) {
        dragState.ghost.parentNode.removeChild(dragState.ghost);
      }
      if (dragState.card) {
        dragState.card.classList.remove('rg-dnd-origin', 'is-dragging');
      }
      boardEl.querySelectorAll(colSelector).forEach(function (c) {
        c.classList.remove('rg-dnd-drop-zone-active', 'is-drop-target');
      });
      document.documentElement.classList.remove('rg-dnd-active');
      dragState = null;
      activeCleanup = null;
      try {
        document.dispatchEvent(new CustomEvent('rg:dnd-ended'));
      } catch (_eDndEnd) {}
    }

    function restoreDomOrder() {
      if (!dragState || !dragState.sourceList) return;
      var before = captureRects(boardEl.querySelectorAll(cardSelector), idAttr);
      var refNode = dragState.sourceNextSibling && dragState.sourceNextSibling.parentNode === dragState.sourceList
        ? dragState.sourceNextSibling
        : null;
      dragState.sourceList.insertBefore(dragState.card, refNode);
      playFlipShift(before, boardEl.querySelectorAll(cardSelector), idAttr, null);
      if (dragState.card) {
        dragState.card.classList.remove('rg-dnd-origin');
        dragState.card.classList.add('rg-dnd-rollback');
        var cEl = dragState.card;
        setTimeout(function () { cEl.classList.remove('rg-dnd-rollback'); }, 320);
      }
    }

    function startDraggingNow(clientX, clientY) {
      if (!dragState || dragState.started) return;
      dragState.started = true;
      var card = dragState.card;
      var rect = card.getBoundingClientRect();
      dragState.rect = rect;
      dragState.offsetX = clientX - rect.left;
      dragState.offsetY = clientY - rect.top;
      dragState.lastX = clientX;
      dragState.lastY = clientY;
      dragState.lastTs = performance.now();
      dragState.vx = 0;
      dragState.vy = 0;

      dragState.ghost = createGhostFromCard(card, rect);
      dragState.indicator = createDropIndicatorEl();
      card.classList.add('rg-dnd-origin', 'is-dragging');
      document.documentElement.classList.add('rg-dnd-active');
      activeCleanup = finishDragCleanup;

      var studio = root.RGCrmStudioCore;
      var isEn = document.documentElement.getAttribute('lang') === 'en';
      var phys = studio && studio.computeDragTiltPhysics
        ? studio.computeDragTiltPhysics(0, 0, { isPickingUp: true, reducedMotion: isReducedMotion(), isEn: isEn })
        : null;
      if (phys && dragState.ghost) {
        dragState.ghost.style.transform = 'translate3d(0px, -2px, 0) ' + phys.tiltCss;
        dragState.ghost.style.boxShadow = phys.shadowCss;
      }

      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function' && dragState.isTouch) {
        try { navigator.vibrate(10); } catch (_v) {}
      }
      updateDropPosition(clientX, clientY);
      scheduleEdgeAutoScroll();
    }

    function updateDropPosition(clientX, clientY) {
      if (!dragState || !dragState.started) return;

      // Hide ghost briefly or use bounding boxes to find column
      var cols = Array.prototype.slice.call(boardEl.querySelectorAll(colSelector));
      var targetCol = null;
      for (var i = 0; i < cols.length; i++) {
        var r = cols[i].getBoundingClientRect();
        if (clientX >= r.left - 8 && clientX <= r.right + 8 && clientY >= r.top - 16 && clientY <= r.bottom + 24) {
          targetCol = cols[i];
          break;
        }
      }
      if (!targetCol && cols.length > 0) {
        // Fallback: closest column horizontally
        var bestDist = Infinity;
        for (var j = 0; j < cols.length; j++) {
          var cr = cols[j].getBoundingClientRect();
          var cx = (cr.left + cr.right) / 2;
          var dist = Math.abs(clientX - cx);
          if (dist < bestDist) {
            bestDist = dist;
            targetCol = cols[j];
          }
        }
      }

      cols.forEach(function (c) {
        var isHit = c === targetCol;
        c.classList.toggle('rg-dnd-drop-zone-active', isHit);
        c.classList.toggle('is-drop-target', isHit);
      });

      if (!targetCol) return;
      var targetList = targetCol.querySelector(listSelector);
      if (!targetList) return;

      dragState.targetCol = targetCol;
      dragState.targetList = targetList;

      var siblings = Array.prototype.slice.call(targetList.querySelectorAll(cardSelector)).filter(function (el) {
        return el !== dragState.card;
      });
      var insertBeforeEl = null;
      for (var k = 0; k < siblings.length; k++) {
        var sr = siblings[k].getBoundingClientRect();
        var midY = sr.top + sr.height / 2;
        if (clientY < midY) {
          insertBeforeEl = siblings[k];
          break;
        }
      }

      var curIndicatorNext = dragState.indicator.nextElementSibling;
      var needsIndicatorMove =
        dragState.indicator.parentNode !== targetList ||
        curIndicatorNext !== insertBeforeEl;

      if (needsIndicatorMove) {
        var beforeRects = captureRects(boardEl.querySelectorAll(cardSelector), idAttr);
        targetList.insertBefore(dragState.indicator, insertBeforeEl);
        playFlipShift(beforeRects, boardEl.querySelectorAll(cardSelector), idAttr, dragState.itemId);
      }
    }

    function scheduleEdgeAutoScroll() {
      if (!dragState || !dragState.started || dragState.rafScroll) return;
      function step() {
        if (!dragState || !dragState.started) return;
        var y = dragState.curY;
        var x = dragState.curX;
        var vh = root.innerHeight || document.documentElement.clientHeight || 800;
        var edge = 70;
        if (y < edge) {
          root.scrollBy(0, -Math.max(4, Math.round((edge - y) / 5)));
        } else if (y > vh - edge) {
          root.scrollBy(0, Math.max(4, Math.round((y - (vh - edge)) / 5)));
        }
        var br = boardEl.getBoundingClientRect();
        if (boardEl.scrollWidth > boardEl.clientWidth + 4) {
          if (x < br.left + 56) boardEl.scrollLeft -= 8;
          else if (x > br.right - 56) boardEl.scrollLeft += 8;
        }
        dragState.rafScroll = requestAnimationFrame(step);
      }
      dragState.rafScroll = requestAnimationFrame(step);
    }

    function onPointerMove(ev) {
      if (!dragState) return;
      var cx = ev.clientX;
      var cy = ev.clientY;
      dragState.curX = cx;
      dragState.curY = cy;

      if (!dragState.started) {
        var dx0 = cx - dragState.startX;
        var dy0 = cy - dragState.startY;
        var dist = Math.hypot(dx0, dy0);
        if (dragState.isTouch) {
          if (dist > 9) {
            // Finger moved before hold completed -> user wants to scroll
            finishDragCleanup();
          }
          return;
        }
        if (dist < 6) return;
        startDraggingNow(cx, cy);
        return;
      }

      if (ev.cancelable) ev.preventDefault();

      var now = performance.now();
      var dt = Math.max(4, now - dragState.lastTs);
      var dx = cx - dragState.lastX;
      var dy = cy - dragState.lastY;
      dragState.lastX = cx;
      dragState.lastY = cy;
      dragState.lastTs = now;

      var studio = root.RGCrmStudioCore;
      var vel = studio && studio.smoothDragVelocity
        ? studio.smoothDragVelocity(dragState.vx, dragState.vy, dx, dy, dt, 0.36)
        : { vx: 0, vy: 0 };
      dragState.vx = vel.vx;
      dragState.vy = vel.vy;

      var moveX = cx - dragState.startX;
      var moveY = cy - dragState.startY;
      var isEn = document.documentElement.getAttribute('lang') === 'en';
      var phys = studio && studio.computeDragTiltPhysics
        ? studio.computeDragTiltPhysics(dragState.vx, dragState.vy, { reducedMotion: isReducedMotion(), isEn: isEn })
        : null;
      if (dragState.ghost) {
        dragState.ghost.style.transform = 'translate3d(' + Math.round(moveX) + 'px, ' + Math.round(moveY) + 'px, 0) ' + (phys ? phys.tiltCss : 'scale(1.02)');
        if (phys && phys.shadowCss) dragState.ghost.style.boxShadow = phys.shadowCss;
      }

      updateDropPosition(cx, cy);
    }

    function onPointerUp(ev) {
      if (!dragState) return;
      if (!dragState.started) {
        finishDragCleanup();
        return;
      }
      var stateSnap = dragState;
      var targetCol = stateSnap.targetCol;
      var targetList = stateSnap.targetList;
      var card = stateSnap.card;
      var itemId = stateSnap.itemId;
      var sourceCol = stateSnap.sourceCol;
      var sourceColKey = sourceCol ? (sourceCol.getAttribute(colKeyAttr) || '') : '';
      var targetColKey = targetCol ? (targetCol.getAttribute(colKeyAttr) || '') : sourceColKey;
      var targetStatus = targetCol ? (targetCol.getAttribute(statusAttr) || '') : '';

      // Move actual DOM card to the indicator slot with FLIP transition
      if (targetList && card) {
        var beforeRects = captureRects(boardEl.querySelectorAll(cardSelector), idAttr);
        var ind = stateSnap.indicator;
        var emptyState = targetList.querySelector('.rg-empty-state');
        if (emptyState && emptyState.parentNode === targetList) {
          emptyState.parentNode.removeChild(emptyState);
        }
        if (ind && ind.parentNode === targetList) {
          targetList.insertBefore(card, ind);
        } else {
          targetList.appendChild(card);
        }
        playFlipShift(beforeRects, boardEl.querySelectorAll(cardSelector), idAttr, null);
      }

      var orderedIds = [];
      var targetIndex = 0;
      if (targetList) {
        var finalCards = Array.prototype.slice.call(targetList.querySelectorAll(cardSelector));
        orderedIds = finalCards.map(function (c) { return c.getAttribute(idAttr) || ''; }).filter(Boolean);
        targetIndex = orderedIds.indexOf(itemId);
        if (targetIndex < 0) targetIndex = Math.max(0, orderedIds.length - 1);
      }

      card.classList.remove('rg-dnd-origin', 'is-dragging');
      if (!isReducedMotion()) {
        card.classList.add('rg-dnd-settled');
        setTimeout(function () { card.classList.remove('rg-dnd-settled'); }, 260);
      }

      finishDragCleanup();

      var changedColumn = Boolean(targetCol && sourceCol && targetCol !== sourceCol);
      var changedPosition = true;
      if (!changedColumn && stateSnap.initialOrder && orderedIds.join(',') === stateSnap.initialOrder) {
        changedPosition = false;
      }
      if (!changedColumn && !changedPosition) {
        return;
      }

      var didReject = false;
      var rollbackFn = function () {
        if (didReject) return;
        didReject = true;
        if (sourceCol && stateSnap.sourceList && card && card.isConnected) {
          var beforeRb = captureRects(boardEl.querySelectorAll(cardSelector), idAttr);
          var ref = stateSnap.sourceNextSibling && stateSnap.sourceNextSibling.parentNode === stateSnap.sourceList
            ? stateSnap.sourceNextSibling
            : null;
          stateSnap.sourceList.insertBefore(card, ref);
          playFlipShift(beforeRb, boardEl.querySelectorAll(cardSelector), idAttr, null);
          card.classList.add('rg-dnd-rollback');
          setTimeout(function () { card.classList.remove('rg-dnd-rollback'); }, 320);
        }
        if (onReject) onReject(itemId);
      };

      onDrop({
        itemId: itemId,
        cardEl: card,
        sourceBucket: sourceColKey,
        targetBucket: targetColKey,
        targetStatus: targetStatus,
        targetIndex: targetIndex,
        orderedIds: orderedIds,
        changedColumn: changedColumn,
        changedOrder: changedPosition,
        rollback: rollbackFn
      });
    }

    function onPointerCancel() {
      if (!dragState) return;
      if (dragState.started) {
        restoreDomOrder();
      }
      finishDragCleanup();
    }

    function onKeyDown(ev) {
      if (ev.key === 'Escape' && dragState) {
        ev.preventDefault();
        if (dragState.started) restoreDomOrder();
        finishDragCleanup();
      }
    }

    function onBoardPointerDown(ev) {
      if (ev.button !== undefined && ev.button !== 0 && ev.pointerType !== 'touch') return;
      var card = ev.target && ev.target.closest ? ev.target.closest(cardSelector) : null;
      if (!card || !boardEl.contains(card) || !canDragCard(card)) return;
      if (isInteractiveTarget(ev.target, options.handleSelector)) return;
      if (activeCleanup) activeCleanup();
      removeOrphanGhosts();

      var sourceCol = card.closest(colSelector);
      var sourceList = card.closest(listSelector);
      var initialCards = sourceList ? Array.prototype.slice.call(sourceList.querySelectorAll(cardSelector)) : [];
      var initialOrder = initialCards.map(function (c) { return c.getAttribute(idAttr) || ''; }).filter(Boolean).join(',');
      var isTouch = ev.pointerType === 'touch' || ev.pointerType === 'pen';
      var isHandle = Boolean(options.handleSelector && ev.target && ev.target.closest && ev.target.closest(options.handleSelector));
      if (!isTouch && ev.cancelable) {
        ev.preventDefault();
      }

      dragState = {
        card: card,
        itemId: card.getAttribute(idAttr) || '',
        sourceCol: sourceCol,
        sourceList: sourceList,
        sourceNextSibling: card.nextElementSibling,
        targetCol: sourceCol,
        targetList: sourceList,
        initialOrder: initialOrder,
        startX: ev.clientX,
        startY: ev.clientY,
        curX: ev.clientX,
        curY: ev.clientY,
        isTouch: isTouch,
        started: false,
        holdTimer: null,
        ghost: null,
        indicator: null,
        rafScroll: 0
      };

      document.addEventListener('pointermove', onPointerMove, { passive: false });
      document.addEventListener('pointerup', onPointerUp);
      document.addEventListener('pointercancel', onPointerCancel);
      document.addEventListener('keydown', onKeyDown);

      if (isTouch && !isHandle) {
        dragState.holdTimer = setTimeout(function () {
          if (dragState && !dragState.started) {
            startDraggingNow(dragState.curX, dragState.curY);
          }
        }, 160);
      } else if (isTouch && isHandle) {
        if (ev.cancelable) ev.preventDefault();
        startDraggingNow(ev.clientX, ev.clientY);
      }
    }

    boardEl.addEventListener('pointerdown', onBoardPointerDown);

    return {
      destroy: function () {
        finishDragCleanup();
        boardEl.removeEventListener('pointerdown', onBoardPointerDown);
      }
    };
  }

  function attachSortableList(options) {
    var listEl = options && options.listEl;
    if (!listEl) return { destroy: function () {} };

    var rowSelector = options.rowSelector || '[draggable="true"], [data-sort-id]';
    var idAttr = options.idAttr || 'data-sort-id';
    var handleSelector = options.handleSelector || '.rg-drag-handle';
    var onReorder = typeof options.onReorder === 'function' ? options.onReorder : function () {};

    listEl.querySelectorAll(rowSelector).forEach(function (el) {
      el.setAttribute('draggable', 'false');
    });

    var dragState = null;

    function cleanup() {
      if (!dragState) return;
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onCancel);
      document.removeEventListener('keydown', onKeyDown);
      if (dragState.indicator && dragState.indicator.parentNode) {
        dragState.indicator.parentNode.removeChild(dragState.indicator);
      }
      if (dragState.ghost && dragState.ghost.parentNode) {
        dragState.ghost.parentNode.removeChild(dragState.ghost);
      }
      if (dragState.row) dragState.row.classList.remove('rg-dnd-origin', 'is-dragging');
      listEl.classList.remove('rg-dnd-drop-zone-active');
      document.documentElement.classList.remove('rg-dnd-active');
      dragState = null;
      activeCleanup = null;
      try {
        document.dispatchEvent(new CustomEvent('rg:dnd-ended'));
      } catch (_eDndListEnd) {}
    }

    function startDrag(cx, cy) {
      if (!dragState || dragState.started) return;
      dragState.started = true;
      var row = dragState.row;
      var rect = row.getBoundingClientRect();
      dragState.ghost = createGhostFromCard(row, rect);
      dragState.indicator = createDropIndicatorEl();
      row.classList.add('rg-dnd-origin', 'is-dragging');
      listEl.classList.add('rg-dnd-drop-zone-active');
      document.documentElement.classList.add('rg-dnd-active');
      activeCleanup = cleanup;
      updateSlot(cy);
    }

    function updateSlot(cy) {
      if (!dragState || !dragState.started) return;
      var rows = Array.prototype.slice.call(listEl.querySelectorAll(rowSelector)).filter(function (r) {
        return r !== dragState.row;
      });
      var insertBeforeEl = null;
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i].getBoundingClientRect();
        if (cy < r.top + r.height / 2) {
          insertBeforeEl = rows[i];
          break;
        }
      }
      if (dragState.indicator.parentNode !== listEl || dragState.indicator.nextElementSibling !== insertBeforeEl) {
        var before = captureRects(listEl.querySelectorAll(rowSelector), idAttr);
        listEl.insertBefore(dragState.indicator, insertBeforeEl);
        playFlipShift(before, listEl.querySelectorAll(rowSelector), idAttr, dragState.itemId);
      }
    }

    function onMove(ev) {
      if (!dragState) return;
      var cx = ev.clientX;
      var cy = ev.clientY;
      if (!dragState.started) {
        if (Math.hypot(cx - dragState.startX, cy - dragState.startY) < 5) return;
        startDrag(cx, cy);
      }
      if (ev.cancelable) ev.preventDefault();
      if (dragState.ghost) {
        dragState.ghost.style.transform = 'translate3d(' + Math.round(cx - dragState.startX) + 'px, ' + Math.round(cy - dragState.startY) + 'px, 0) scale(1.02)';
      }
      updateSlot(cy);
    }

    function onUp() {
      if (!dragState) return;
      if (!dragState.started) {
        cleanup();
        return;
      }
      var row = dragState.row;
      var itemId = dragState.itemId;
      var targetAnchor = null;
      var ind = dragState.indicator;
      if (ind && ind.parentNode === listEl) {
        var nextRow = ind.nextElementSibling;
        if (nextRow && nextRow !== row) targetAnchor = nextRow.getAttribute(idAttr) || '';
        var before = captureRects(listEl.querySelectorAll(rowSelector), idAttr);
        listEl.insertBefore(row, ind);
        playFlipShift(before, listEl.querySelectorAll(rowSelector), idAttr, null);
      }
      var orderedIds = Array.prototype.slice.call(listEl.querySelectorAll(rowSelector))
        .map(function (r) { return r.getAttribute(idAttr) || ''; })
        .filter(Boolean);
      row.classList.remove('rg-dnd-origin', 'is-dragging');
      if (!isReducedMotion()) {
        row.classList.add('rg-dnd-settled');
        setTimeout(function () { row.classList.remove('rg-dnd-settled'); }, 240);
      }
      var changed = orderedIds.join(',') !== dragState.initialOrder;
      cleanup();
      if (changed) {
        onReorder({
          itemId: itemId,
          targetId: targetAnchor,
          orderedIds: orderedIds
        });
      }
    }

    function onCancel() { cleanup(); }
    function onKeyDown(ev) {
      if (ev.key === 'Escape' && dragState) {
        ev.preventDefault();
        cleanup();
      }
    }

    function onListPointerDown(ev) {
      if (ev.button !== undefined && ev.button !== 0 && ev.pointerType !== 'touch') return;
      var row = ev.target && ev.target.closest ? ev.target.closest(rowSelector) : null;
      if (!row || !listEl.contains(row)) return;
      if (isInteractiveTarget(ev.target, handleSelector)) return;
      if (ev.pointerType === 'touch' && handleSelector && (!ev.target.closest || !ev.target.closest(handleSelector))) {
        return;
      }
      if (activeCleanup) activeCleanup();
      removeOrphanGhosts();

      var initialOrder = Array.prototype.slice.call(listEl.querySelectorAll(rowSelector))
        .map(function (r) { return r.getAttribute(idAttr) || ''; })
        .filter(Boolean)
        .join(',');

      dragState = {
        row: row,
        itemId: row.getAttribute(idAttr) || '',
        initialOrder: initialOrder,
        startX: ev.clientX,
        startY: ev.clientY,
        started: false,
        ghost: null,
        indicator: null
      };
      document.addEventListener('pointermove', onMove, { passive: false });
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onCancel);
      document.addEventListener('keydown', onKeyDown);
      if (ev.pointerType === 'touch') {
        if (ev.cancelable) ev.preventDefault();
        startDrag(ev.clientX, ev.clientY);
      } else if (ev.cancelable) {
        ev.preventDefault();
      }
    }

    listEl.addEventListener('pointerdown', onListPointerDown);
    return {
      destroy: function () {
        cleanup();
        listEl.removeEventListener('pointerdown', onListPointerDown);
      }
    };
  }

  root.RGDragEngine = {
    attachKanban: attachKanban,
    attachSortableList: attachSortableList,
    cleanupOrphans: removeOrphanGhosts,
    isDragging: function () {
      return Boolean(document.documentElement && document.documentElement.classList && document.documentElement.classList.contains('rg-dnd-active'));
    }
  };
}(window));
