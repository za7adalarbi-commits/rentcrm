/**
 * RENTAL GATE CRM — CENTRALIZED SYNC STATE & MINI-CAR PULL BUTTON BRIDGE
 * Shares exact live sync state across RentalGateCarLoader (React), Pull Buttons,
 * Settings Sync Monitor, and Developer Control Center. Survives page reload & navigation.
 */
/*
From Uiverse.io by FazlahmadHotaki - https://uiverse.io/FazlahmadHotaki/foolish-cheetah-12
MIT License, Copyright (c) FazlahmadHotaki (Fazlahmad)
*/
(function (root) {
  'use strict';

  var STORAGE_KEY = 'rg_active_sync_ui_v1';
  var STAGES = [
    { key: 'connecting', order: 0, labelAr: 'الاتصال بالخادم', labelEn: 'Connecting to Server' },
    { key: 'verifying_connection', order: 1, labelAr: 'التحقق من اتصال Rental Gate API', labelEn: 'Verifying Rental Gate API' },
    { key: 'fetching_bookings', order: 2, labelAr: 'سحب الحجوزات', labelEn: 'Fetching Bookings' },
    { key: 'processing_pages', order: 3, labelAr: 'معالجة الصفحات والسجلات', labelEn: 'Processing Pages & Records' },
    { key: 'updating_db', order: 4, labelAr: 'تحديث قاعدة البيانات', labelEn: 'Updating Database' },
    { key: 'verifying_integrity', order: 5, labelAr: 'التحقق من سلامة البيانات', labelEn: 'Verifying Data Integrity' },
    { key: 'finishing', order: 6, labelAr: 'إنهاء المزامنة', labelEn: 'Finishing Sync' }
  ];

  function createEmptyState() {
    return {
      runId: '',
      requestId: '',
      action: 'pullReservations',
      lifecycleState: 'IDLE',
      canonicalStatus: 'Idle',
      backendPhase: 'idle',
      syncMode: 'hybrid',
      batchSize: 500,
      batchNumber: 0,
      stageOrder: -1,
      isSyncing: false,
      isCollapsed: false,
      startedAtMs: 0,
      finishedAtMs: null,
      fetchedCount: 0,
      processedCount: 0,
      savedCount: 0,
      importedCount: 0,
      updatedCount: 0,
      extensionsCount: 0,
      skippedCount: 0,
      duplicateCount: 0,
      failedCount: 0,
      missingCount: 0,
      totalExpected: 0,
      currentPage: 0,
      totalPages: 0,
      errorMessage: '',
      summaryTextAr: '',
      summaryTextEn: ''
    };
  }

  var state = createEmptyState();
  var listeners = [];
  var pollTimer = null;
  var pollInFlight = false;
  var finishDismissTimer = null;

  function readPersistedUiState() {
    try {
      var raw = (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(STORAGE_KEY)) ||
        (typeof localStorage !== 'undefined' && localStorage.getItem(STORAGE_KEY));
      return raw ? JSON.parse(raw) : null;
    } catch (_e) {
      return null;
    }
  }

  function writePersistedUiState() {
    try {
      var payload = JSON.stringify({
        runId: state.runId || '',
        requestId: state.requestId || '',
        action: state.action || 'pullReservations',
        lifecycleState: state.lifecycleState || 'IDLE',
        isCollapsed: Boolean(state.isCollapsed),
        isSyncing: Boolean(state.isSyncing),
        startedAtMs: Number(state.startedAtMs || 0),
        fetchedCount: Number(state.fetchedCount || 0),
        totalExpected: Number(state.totalExpected || 0),
        updatedAtMs: Date.now()
      });
      if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(STORAGE_KEY, payload);
      if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, payload);
    } catch (_e) {}
  }

  function clearPersistedUiState() {
    try {
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(STORAGE_KEY);
      if (typeof localStorage !== 'undefined') localStorage.removeItem(STORAGE_KEY);
    } catch (_e) {}
  }

  function mapPhase(phaseRaw, isSyncing, lastStatusRaw) {
    var phase = String(phaseRaw || '').trim().toLowerCase();
    var lastStatus = String(lastStatusRaw || '').trim().toLowerCase();
    if (phase === 'stopping' || phase === 'cancel_requested') return { lifecycleState: 'STOPPING', stageOrder: 3 };
    if (phase === 'paused' || phase === 'pausing' || phase === 'pause_requested') return { lifecycleState: 'PAUSED', stageOrder: 2 };
    if (phase === 'cancelled' || phase === 'stopped') return { lifecycleState: 'STOPPED', stageOrder: -1 };
    if (phase === 'failed' || phase === 'error' || phase === 'auth_error') return { lifecycleState: 'FAILED', stageOrder: -1 };
    if (phase === 'completed' || phase === 'success' || phase === 'partial') return { lifecycleState: 'COMPLETED', stageOrder: 6 };

    switch (phase) {
      case 'initializing':
      case 'starting':
      case 'connecting':
        return { lifecycleState: 'CONNECTING', stageOrder: 0 };
      case 'verifying_connection':
      case 'auth_verified':
        return { lifecycleState: 'CONNECTING', stageOrder: 1 };
      case 'fetching_api':
      case 'fetching_bookings':
        return { lifecycleState: 'FETCHING', stageOrder: 2 };
      case 'processing_pages':
      case 'backfilling':
      case 'retrying_failed':
        return { lifecycleState: 'PROCESSING', stageOrder: 3 };
      case 'processing_db':
      case 'updating_db':
      case 'mirroring':
        return { lifecycleState: 'SAVING', stageOrder: 4 };
      case 'verifying_integrity':
      case 'reconciling':
        return { lifecycleState: 'VERIFYING', stageOrder: 5 };
      case 'finishing':
        return { lifecycleState: 'VERIFYING', stageOrder: 6 };
      default:
        if (isSyncing) return { lifecycleState: 'FETCHING', stageOrder: 2 };
        if (lastStatus === 'paused') return { lifecycleState: 'PAUSED', stageOrder: 2 };
        if (lastStatus === 'error' || lastStatus === 'auth_error') return { lifecycleState: 'FAILED', stageOrder: -1 };
        if (lastStatus === 'cancelled') return { lifecycleState: 'STOPPED', stageOrder: -1 };
        return { lifecycleState: 'IDLE', stageOrder: -1 };
    }
  }

  function isActiveLifecycle(ls) {
    return ls === 'CONNECTING' || ls === 'FETCHING' || ls === 'PROCESSING' || ls === 'SAVING' || ls === 'VERIFYING' || ls === 'STOPPING';
  }

  function computeRealProgress() {
    if (state.lifecycleState === 'COMPLETED') return { percent: 100, isIndeterminate: false };
    if (state.lifecycleState === 'IDLE') return { percent: 0, isIndeterminate: false };
    // Finishing includes final DB outcome recording and lock release. Counts are
    // no longer a meaningful denominator here, so show a live indeterminate
    // finish state instead of a misleading, apparently frozen 99%.
    if (String(state.backendPhase || '').toLowerCase() === 'finishing') {
      return { percent: 99, isIndeterminate: true };
    }
    var total = Number(state.totalExpected || 0);
    var cur = Math.max(Number(state.fetchedCount || 0), Number(state.processedCount || 0));
    if (total > 0) {
      return {
        percent: Math.max(1, Math.min(99, Math.round((cur / total) * 100))),
        isIndeterminate: false
      };
    }
    var totalPages = Number(state.totalPages || 0);
    var curPage = Number(state.currentPage || 0);
    if (totalPages > 0 && curPage > 0) {
      return {
        percent: Math.max(1, Math.min(99, Math.round((curPage / totalPages) * 100))),
        isIndeterminate: false
      };
    }
    return { percent: 0, isIndeterminate: true };
  }

  function notify() {
    var snap = Object.assign({}, state);
    updateAllPullButtons();
    listeners.forEach(function (fn) {
      try { fn(snap); } catch (_e) {}
    });
    try {
      if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
        window.dispatchEvent(new CustomEvent('rg:syncstatechange', { detail: snap }));
      }
    } catch (_e2) {}
  }

  function buildMiniCarButtonInner(prog, isPaused) {
    var isEn = document.documentElement.getAttribute('lang') === 'en';
    var label = isPaused
      ? (isEn ? 'Sync paused' : 'السحب موقوف مؤقتاً')
      : (isEn ? 'Pulling in background...' : 'السحب جارٍ بالخلفية...');
    var badgeText = isPaused
      ? (prog.isIndeterminate ? '⏸' : (prog.percent + '%'))
      : (prog.isIndeterminate ? '...' : (prog.percent + '%'));
    return '<span class="rg-pull-mini-car-stage" aria-hidden="true">' +
      '<svg class="rg-pull-mini-car-svg' + (isPaused ? ' is-paused' : '') + '" viewBox="0 0 60 32" fill="none">' +
        '<path d="M6 20 L8 13 L17 11 L24 5 L41 5 L48 12 L55 15 L55 21 L6 21 Z" fill="#D91F2B" stroke="#E2E8F0" stroke-width="1.3"/>' +
        '<path d="M23 7 L40 7 L45 12 L20 12 Z" fill="#0F172A"/>' +
        '<circle class="rg-pull-mini-wheel" cx="17" cy="22" r="5" fill="#0F172A" stroke="#E2E8F0" stroke-width="1.6"/>' +
        '<circle class="rg-pull-mini-wheel" cx="44" cy="22" r="5" fill="#0F172A" stroke="#E2E8F0" stroke-width="1.6"/>' +
      '</svg>' +
      '<span class="rg-pull-mini-road' + (isPaused ? ' is-paused' : '') + '"></span>' +
    '</span>' +
    '<span>' + label + '</span>' +
    '<span class="rg-pull-mini-badge">' + badgeText + '</span>';
  }

  function updateSinglePullButton(btn) {
    if (!btn || btn.nodeType !== 1) return;
    if (!btn.dataset.rgOrigPullHtml) {
      btn.dataset.rgOrigPullHtml = btn.innerHTML;
      btn.dataset.rgOrigPullTitle = btn.getAttribute('title') || '';
    }
    var isPaused = state.lifecycleState === 'PAUSED';
    var active = state.isSyncing || isActiveLifecycle(state.lifecycleState);
    var showMini = (active || isPaused) && state.isCollapsed;
    var isEn = document.documentElement.getAttribute('lang') === 'en';
    var langTag = isEn ? 'en' : 'ar';
    var prog = showMini ? computeRealProgress() : { percent: 0, isIndeterminate: false };
    var badgeStr = isPaused
      ? (prog.isIndeterminate ? 'pause' : String(prog.percent))
      : (prog.isIndeterminate ? 'loading' : String(prog.percent));
    var modeKey = showMini
      ? ('mini:' + (isPaused ? 'paused:' : 'active:') + badgeStr + ':' + langTag)
      : (active ? 'active' : (isPaused ? 'paused' : 'idle'));

    if (btn.dataset.rgPullModeKey === modeKey) {
      return;
    }
    var prevModeKey = btn.dataset.rgPullModeKey || '';
    btn.dataset.rgPullModeKey = modeKey;

    if (showMini) {
      btn.classList.add('rg-pull-mini-car-btn');
      btn.disabled = false;
      btn.setAttribute('aria-busy', active ? 'true' : 'false');
      btn.setAttribute('data-sync-collapsed', 'true');
      btn.setAttribute('title', isEn ? 'Click to open Sync Progress & Controls' : 'اضغط لفتح نافذة السحب والتحكم');
      if (prevModeKey.indexOf('mini:') === 0 && (prevModeKey.indexOf(':paused:') !== -1) === isPaused) {
        var badgeEl = btn.querySelector('.rg-pull-mini-badge');
        var nextBadge = isPaused
          ? (prog.isIndeterminate ? '⏸' : (prog.percent + '%'))
          : (prog.isIndeterminate ? '...' : (prog.percent + '%'));
        if (badgeEl && badgeEl.textContent !== nextBadge) {
          badgeEl.textContent = nextBadge;
          return;
        }
      }
      btn.innerHTML = buildMiniCarButtonInner(prog, isPaused);
    } else if (active || isPaused) {
      btn.classList.remove('rg-pull-mini-car-btn');
      btn.removeAttribute('data-sync-collapsed');
      btn.setAttribute('aria-busy', active ? 'true' : 'false');
      btn.disabled = false;
      if (prevModeKey.indexOf('mini:') === 0 && btn.dataset.rgOrigPullHtml) {
        btn.innerHTML = btn.dataset.rgOrigPullHtml;
      }
    } else {
      btn.classList.remove('rg-pull-mini-car-btn');
      btn.removeAttribute('data-sync-collapsed');
      btn.removeAttribute('aria-busy');
      btn.disabled = false;
      if (prevModeKey.indexOf('mini:') === 0 && btn.dataset.rgOrigPullHtml) {
        btn.innerHTML = btn.dataset.rgOrigPullHtml;
      }
      if (btn.dataset.rgOrigPullTitle && btn.getAttribute('title') !== btn.dataset.rgOrigPullTitle) {
        btn.setAttribute('title', btn.dataset.rgOrigPullTitle);
      }
    }
  }

  function updateAllPullButtons() {
    if (typeof document === 'undefined') return;
    ['res-pull-btn', 'btn-sync-now', 'dev-cc-sync-pull'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) updateSinglePullButton(el);
    });
  }

  async function pollServerSyncStatus() {
    if (pollInFlight || !root.RGApi || typeof root.RGApi.callApi !== 'function') return;
    if (!root.RGAuth || typeof root.RGAuth.isAuthenticated !== 'function' || !root.RGAuth.isAuthenticated()) return;
    pollInFlight = true;
    try {
      var res = await root.RGApi.callApi('getSyncStatus', { backgroundSync: true, forceRefresh: true });
      if (res && res.success && res.data) {
        applyServerSyncPayload(res.data);
      }
    } catch (_e) {
    } finally {
      pollInFlight = false;
    }
  }

  function ensurePolling() {
    var active = state.isSyncing || isActiveLifecycle(state.lifecycleState);
    if (active && !pollTimer) {
      pollTimer = setInterval(pollServerSyncStatus, 950);
    } else if (!active && pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function applyServerSyncPayload(payload) {
    if (!payload || typeof payload !== 'object') return;
    var activeRun = payload.activeRun && typeof payload.activeRun === 'object' ? payload.activeRun : null;
    var isServerPaused = Boolean(
      (activeRun && activeRun.phase === 'paused') ||
      payload.workerStatus === 'paused' ||
      payload.lastCheckpointStatus === 'paused'
    );
    var isServerSyncing = Boolean(
      !isServerPaused &&
      (payload.isSyncing ||
        (activeRun &&
          activeRun.phase &&
          activeRun.phase !== 'completed' &&
          activeRun.phase !== 'error' &&
          activeRun.phase !== 'cancelled' &&
          activeRun.phase !== 'paused'))
    );
    var lastSync = payload.lastSync || null;

    if (isServerSyncing && activeRun) {
      if (finishDismissTimer) { clearTimeout(finishDismissTimer); finishDismissTimer = null; }
      var mapped = mapPhase(activeRun.phase, true, '');
      state.runId = activeRun.runId || payload.currentRunId || state.runId;
      state.isSyncing = true;
      state.lifecycleState = mapped.lifecycleState;
      state.canonicalStatus = payload.lifecycleStatus || activeRun.lifecycleStatus || (activeRun.phase === 'initializing' ? 'Initializing' : 'Running');
      state.backendPhase = activeRun.phase || 'fetching_bookings';
      state.syncMode = activeRun.mode || payload.syncMode || state.syncMode;
      state.batchSize = Number(activeRun.batchSize || payload.batchSize || state.batchSize || 500);
      state.batchNumber = Number(activeRun.batchNumber || payload.batchNumber || state.batchNumber || 0);
      state.stageOrder = mapped.stageOrder;
      state.startedAtMs = activeRun.startedMs || (activeRun.startedAt ? Date.parse(activeRun.startedAt) : 0) || state.startedAtMs || Date.now();
      state.finishedAtMs = null;
      state.fetchedCount = Number(activeRun.fetchedCount || activeRun.processedCount || state.fetchedCount || 0);
      state.processedCount = Number(activeRun.processedCount || state.processedCount || 0);
      state.savedCount = Number(activeRun.savedCount || state.savedCount || 0);
      state.importedCount = Number(activeRun.importedCount || state.importedCount || 0);
      state.updatedCount = Number(activeRun.updatedCount || state.updatedCount || 0);
      state.skippedCount = Number(activeRun.skippedCount || state.skippedCount || 0);
      state.duplicateCount = Number(activeRun.duplicateCount || state.duplicateCount || 0);
      state.failedCount = Number(activeRun.failedCount || 0);
      state.totalExpected = Number(activeRun.totalExpected || state.totalExpected || 0);
      state.currentPage = Number(activeRun.currentPage || state.currentPage || 0);
      state.totalPages = Number(activeRun.totalPages || state.totalPages || 0);
      writePersistedUiState();
      ensurePolling();
      notify();
      return;
    }

    if (isServerPaused && (state.isSyncing || state.lifecycleState === 'PAUSED' || activeRun)) {
      if (finishDismissTimer) { clearTimeout(finishDismissTimer); finishDismissTimer = null; }
      state.isSyncing = false;
      state.requestId = '';
      state.lifecycleState = 'PAUSED';
      state.backendPhase = 'paused';
      state.stageOrder = 2;
      if (activeRun) {
        state.runId = activeRun.runId || state.runId;
        state.fetchedCount = Number(activeRun.fetchedCount || state.fetchedCount || 0);
        state.processedCount = Number(activeRun.processedCount || state.processedCount || 0);
        state.totalExpected = Number(activeRun.totalExpected || state.totalExpected || 0);
        state.currentPage = Number(activeRun.currentPage || state.currentPage || 0);
        state.totalPages = Number(activeRun.totalPages || state.totalPages || 0);
      }
      writePersistedUiState();
      ensurePolling();
      notify();
      return;
    }

    // If local state thinks sync is running from an active local foreground API call or fresh runId mismatch, wait for 'end'
    if (!isServerSyncing && state.isSyncing && (state.requestId || (state.runId && lastSync && lastSync.runId && lastSync.runId !== state.runId && (Date.now() - state.startedAtMs < 5000)))) {
      return;
    }

    // Server finished while we were restoring after reload
    if (!isServerSyncing && (state.isSyncing || isActiveLifecycle(state.lifecycleState))) {
      var wasFailed = payload.lastCheckpointStatus === 'error' || payload.lastCheckpointStatus === 'auth_error' || (lastSync && lastSync.status === 'error');
      var wasStopped = lastSync && lastSync.status === 'cancelled';
      state.isSyncing = false;
      state.finishedAtMs = Date.now();
      if (wasFailed) {
        state.lifecycleState = 'FAILED';
        state.errorMessage = payload.lastError || (lastSync && lastSync.errorMessage) || 'تعذر إكمال المزامنة.';
      } else if (wasStopped) {
        state.lifecycleState = 'STOPPED';
      } else {
        state.lifecycleState = 'COMPLETED';
        state.stageOrder = 6;
        if (lastSync) {
          state.importedCount = Number(lastSync.importedCount || 0);
          state.updatedCount = Number(lastSync.updatedCount || 0);
          state.extensionsCount = Number(lastSync.extensionsCount || 0);
          state.failedCount = Number(lastSync.failedCount || 0);
        }
      }
      clearPersistedUiState();
      ensurePolling();
      notify();
    }
  }

  function handleSyncProgressEvent(ev) {
    var d = (ev && ev.detail) || {};
    var act = String(d.action || '').trim();
    var isBookingsSync = act === 'pullReservations' || act === 'syncRentalGate' || act === 'retryFailedSyncRecords' || act === 'resumeCurrentSync';
    if (!isBookingsSync && act) return;

    if (d.phase === 'start') {
      if (finishDismissTimer) { clearTimeout(finishDismissTimer); finishDismissTimer = null; }
      var persisted = readPersistedUiState();
      var keepCollapsed = Boolean(persisted && persisted.isSyncing && persisted.isCollapsed && Date.now() - Number(persisted.updatedAtMs || 0) < 300000);
      state.requestId = d.requestId || state.requestId || ('req_' + Date.now());
      state.action = act || 'pullReservations';
      state.isSyncing = true;
      state.isCollapsed = keepCollapsed;
      state.lifecycleState = 'CONNECTING';
      state.canonicalStatus = 'Initializing';
      state.backendPhase = 'initializing';
      state.stageOrder = 0;
      state.startedAtMs = typeof d.timestamp === 'number' ? d.timestamp : Date.now();
      state.finishedAtMs = null;
      state.errorMessage = '';
      if (act !== 'resumeCurrentSync') {
        state.fetchedCount = 0;
        state.processedCount = 0;
        state.savedCount = 0;
        state.importedCount = 0;
        state.updatedCount = 0;
        state.extensionsCount = 0;
        state.skippedCount = 0;
        state.failedCount = 0;
        state.missingCount = 0;
      }
      writePersistedUiState();
      ensurePolling();
      notify();
    } else if (d.phase === 'end') {
      var ok = d.success !== false;
      var resultData = d.result && typeof d.result === 'object' ? d.result : null;
      state.isSyncing = false;
      state.requestId = '';
      state.finishedAtMs = Date.now();
      if (resultData && resultData.paused === true) {
        state.lifecycleState = 'PAUSED';
        state.backendPhase = 'paused';
        state.stageOrder = 2;
        state.runId = resultData.runId || state.runId;
        state.fetchedCount = Number(resultData.fetchedCount || state.fetchedCount || 0);
        state.importedCount = Number(resultData.importedCount || state.importedCount || 0);
        state.updatedCount = Number(resultData.updatedCount || state.updatedCount || 0);
        state.savedCount = Number(resultData.savedOrUpdatedCount || state.savedCount || 0);
        state.totalExpected = Number(resultData.totalInSource || state.totalExpected || 0);
        state.summaryTextAr = 'تم إيقاف المزامنة مؤقتاً مع حفظ نقطة الاستئناف.';
        state.summaryTextEn = 'Sync paused safely with resume checkpoint saved.';
        writePersistedUiState();
        ensurePolling();
        notify();
        return;
      }
      if (resultData && resultData.cancelled === true) {
        state.lifecycleState = 'STOPPED';
        state.backendPhase = 'cancelled';
        clearPersistedUiState();
        ensurePolling();
        notify();
        return;
      }
      if (!ok) {
        state.lifecycleState = 'FAILED';
        state.backendPhase = 'failed';
        state.errorMessage = d.errorMessage || 'تعذر إكمال سحب الحجوزات من Rental Gate API.';
        state.isCollapsed = false;
      } else {
        var isIncomplete = Boolean(
          resultData &&
          (resultData.syncComplete === false || Number(resultData.failedCount || 0) > 0 || Number(resultData.missingLocalCount || 0) > 0)
        );
        state.lifecycleState = 'COMPLETED';
        state.backendPhase = 'completed';
        state.stageOrder = 6;
        if (resultData) {
          state.runId = resultData.runId || state.runId;
          state.fetchedCount = Number(resultData.fetchedCount || state.fetchedCount || 0);
          state.importedCount = Number(resultData.importedCount || 0);
          state.updatedCount = Number(resultData.updatedCount || 0);
          state.extensionsCount = Number(resultData.extensionsCount || 0);
          state.savedCount = Number(resultData.savedOrUpdatedCount || (state.importedCount + state.updatedCount));
          state.skippedCount = Number(resultData.excludedFilteredCount || 0) + Number(resultData.rangeFilteredCount || 0);
          state.duplicateCount = Number(resultData.duplicateSourceRowsSkipped || 0) + Number(resultData.dedupeCollapsedCount || 0);
          state.failedCount = Number(resultData.failedCount || 0);
          state.missingCount = Number(resultData.missingLocalCount || 0);
          state.summaryTextAr = isIncomplete
            ? ('اكتمل السحب مع ملاحظات: جديد ' + state.importedCount + ' · محدث ' + state.updatedCount + ' · ناقص/فشل ' + (state.failedCount + state.missingCount))
            : ('تم سحب ومطابقة البيانات بنجاح: ' + state.importedCount + ' جديد · ' + state.updatedCount + ' محدث · ' + state.extensionsCount + ' تمديد');
          state.summaryTextEn = isIncomplete
            ? ('Sync completed with gaps: +' + state.importedCount + ' new, ~' + state.updatedCount + ' updated, ' + (state.failedCount + state.missingCount) + ' incomplete')
            : ('Sync verified: ' + state.importedCount + ' new, ' + state.updatedCount + ' updated, ' + state.extensionsCount + ' extensions');
        }
        if (state.isCollapsed) {
          state.lifecycleState = 'IDLE';
        } else {
          finishDismissTimer = setTimeout(function () {
            if (state.lifecycleState === 'COMPLETED') {
              state.lifecycleState = 'IDLE';
              notify();
            }
          }, isIncomplete ? 6000 : 1200);
        }
      }
      clearPersistedUiState();
      ensurePolling();
      notify();
    }
  }

  function collapse() {
    state.isCollapsed = true;
    writePersistedUiState();
    notify();
  }

  function expand() {
    state.isCollapsed = false;
    writePersistedUiState();
    notify();
  }

  function closeFinished() {
    if (finishDismissTimer) { clearTimeout(finishDismissTimer); finishDismissTimer = null; }
    state = createEmptyState();
    clearPersistedUiState();
    ensurePolling();
    notify();
  }

  async function pauseRunningSync() {
    if (!root.RGApi || typeof root.RGApi.callApi !== 'function') return;
    state.isSyncing = false;
    state.lifecycleState = 'PAUSED';
    state.backendPhase = 'paused';
    writePersistedUiState();
    notify();
    try {
      await root.RGApi.callApi('pauseCurrentSync', { _spamChecked: true, silentRefresh: true });
    } catch (_e) {}
  }

  async function resumePausedSync() {
    if (!root.RGApi || typeof root.RGApi.callApi !== 'function') return;
    state.isCollapsed = false;
    state.lifecycleState = 'CONNECTING';
    state.backendPhase = 'connecting';
    state.isSyncing = true;
    writePersistedUiState();
    ensurePolling();
    notify();
    try {
      return await root.RGApi.callApi('resumeCurrentSync', {});
    } catch (_e) {
      return null;
    }
  }

  async function stopRunningSync() {
    if (!root.RGApi || typeof root.RGApi.callApi !== 'function') return;
    state.lifecycleState = 'STOPPING';
    state.backendPhase = 'stopping';
    notify();
    try {
      await root.RGApi.callApi('stopCurrentSync', { _spamChecked: true, silentRefresh: true });
    } catch (_e) {}
  }

  function shouldInterceptPullClick() {
    var active = state.isSyncing || isActiveLifecycle(state.lifecycleState) || state.lifecycleState === 'PAUSED';
    if (active) {
      expand();
      return true;
    }
    return false;
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return function () {};
    listeners.push(fn);
    try { fn(Object.assign({}, state)); } catch (_e) {}
    return function () {
      listeners = listeners.filter(function (f) { return f !== fn; });
    };
  }

  function restoreAfterReload() {
    var persisted = readPersistedUiState();
    if (persisted && persisted.lifecycleState === 'PAUSED' && Date.now() - Number(persisted.updatedAtMs || 0) < 3600000) {
      state.runId = persisted.runId || '';
      state.action = persisted.action || 'pullReservations';
      state.isCollapsed = Boolean(persisted.isCollapsed);
      state.startedAtMs = Number(persisted.startedAtMs || Date.now());
      state.fetchedCount = Number(persisted.fetchedCount || 0);
      state.totalExpected = Number(persisted.totalExpected || 0);
      state.isSyncing = false;
      state.lifecycleState = 'PAUSED';
      state.stageOrder = 2;
      notify();
      setTimeout(pollServerSyncStatus, 250);
    } else if (persisted && persisted.isSyncing && Date.now() - Number(persisted.updatedAtMs || 0) < 300000) {
      state.runId = persisted.runId || '';
      state.action = persisted.action || 'pullReservations';
      state.isCollapsed = Boolean(persisted.isCollapsed);
      state.startedAtMs = Number(persisted.startedAtMs || Date.now());
      state.isSyncing = true;
      state.lifecycleState = 'FETCHING';
      state.stageOrder = 2;
      notify();
      setTimeout(pollServerSyncStatus, 200);
    } else if (root.RGAuth && typeof root.RGAuth.isAuthenticated === 'function' && root.RGAuth.isAuthenticated()) {
      setTimeout(pollServerSyncStatus, 1200);
    }
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('rg:syncprogress', handleSyncProgressEvent);
    document.addEventListener('rg:deltasync', function (ev) {
      var d = (ev && ev.detail) || {};
      if (d.syncWorkerState) {
        applyServerSyncPayload({
          worker: d.syncWorkerState,
          workerStatus: d.syncWorkerState.status,
          isSyncing: d.syncWorkerState.isSyncing,
          activeRun: d.syncWorkerState.activeRun || null
        });
      }
      if (d.action === 'syncWorkerStarted' || d.action === 'syncWorkerCompleted' || d.action === 'syncWorkerError' || d.action === 'syncWorkerCancelled' || d.action === 'syncWorkerPaused' || d.action === 'syncWorkerResumed') {
        void pollServerSyncStatus();
      }
    });
    if (typeof MutationObserver !== 'undefined') {
      var pullObsTimer = null;
      var schedulePullBtnSync = function () {
        if (pullObsTimer) clearTimeout(pullObsTimer);
        pullObsTimer = setTimeout(updateAllPullButtons, 20);
      };
      var obs = new MutationObserver(schedulePullBtnSync);
      var appRoot = document.getElementById('app-root');
      if (appRoot) obs.observe(appRoot, { childList: true, subtree: true });
    }
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', restoreAfterReload);
    } else {
      restoreAfterReload();
    }
  }

  root.RGSyncState = {
    STAGES: STAGES,
    getSnapshot: function () { return Object.assign({}, state); },
    subscribe: subscribe,
    collapse: collapse,
    expand: expand,
    closeFinished: closeFinished,
    pauseRunningSync: pauseRunningSync,
    resumePausedSync: resumePausedSync,
    stopRunningSync: stopRunningSync,
    shouldInterceptPullClick: shouldInterceptPullClick,
    applyServerSyncPayload: applyServerSyncPayload,
    updateAllPullButtons: updateAllPullButtons,
    pollServerSyncStatus: pollServerSyncStatus
  };
}(window));
