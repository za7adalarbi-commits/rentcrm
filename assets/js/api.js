/**
 * RENTAL GATE CRM — API Transport, Live Google Apps Script Client & Local Sandbox Engine
 */
(function (root) {
  'use strict';

  var STORAGE_GAS_URL = 'rg_crm_gas_url';
  var STORAGE_BACKEND_URL = 'rg_crm_backend_url';
  var STORAGE_TOKEN = 'rg_crm_session_token';
  var STORAGE_DB = 'rg_crm_sandbox_db_v1';
  var memoryStorage = {};

  function safeStorageGet(key) {
    try {
      return (localStorage.getItem(key) || '').trim();
    } catch (e) {
      return String(memoryStorage[key] || '').trim();
    }
  }

  function safeStorageSet(key, val) {
    var clean = String(val === null || val === undefined ? '' : val);
    try {
      if (clean) localStorage.setItem(key, clean);
      else localStorage.removeItem(key);
    } catch (e) {
      if (clean) memoryStorage[key] = clean;
      else delete memoryStorage[key];
    }
  }

  var SANDBOX_SENTINEL = '__SANDBOX__';
  var lastWarmUpUrl = '';
  var lastWarmUpAt = 0;
  var _cachedConnInfo = null;
  var detectedBackendUrl = '';
  var detectedBackendUnavailable = false;
  var detectedHtmlFallback = false;
  var detectedGasUrl = '';
  var detectedMode = '';
  var detectedBackendProxyAvailable = false;
  var detectedEnvGasConfigured = false;
  var detectedServerSyncMeta = null;
  var backendProbeDone = false;
  var backendProbePromise = null;
  var lastKnownNetworkOnline = true;
  var lastDispatchedRemoteVersion = '';

  function notifyNetworkState(online, reason, detail) {
    try {
      var nextOnline = Boolean(online);
      if (nextOnline !== lastKnownNetworkOnline) {
        lastKnownNetworkOnline = nextOnline;
        if (typeof document !== 'undefined' && typeof document.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
          document.dispatchEvent(new CustomEvent('rg:networkstate', {
            detail: {
              online: nextOnline,
              reason: reason || (nextOnline ? 'recovered' : 'failed'),
              detail: detail || '',
              at: Date.now()
            }
          }));
        }
      }
    } catch (_eNet) {}
  }

  function detectVersionHeader(resp) {
    try {
      if (!resp || !resp.headers || typeof resp.headers.get !== 'function') return;
      var remoteVer = String(resp.headers.get('x-app-version') || resp.headers.get('X-App-Version') || '').trim();
      var curVer = String(root.__RG_BUILD_VERSION__ || '').trim();
      var core = root.RGCrmCore;
      if (!remoteVer || !curVer) return;
      var isDifferent = (core && typeof core.compareAppVersions === 'function')
        ? core.compareAppVersions(curVer, remoteVer)
        : (curVer !== 'dev' && remoteVer !== 'dev' && curVer !== 'local' && remoteVer !== 'local' && curVer !== remoteVer);
      if (isDifferent && remoteVer !== lastDispatchedRemoteVersion) {
        lastDispatchedRemoteVersion = remoteVer;
        if (typeof document !== 'undefined' && typeof document.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
          document.dispatchEvent(new CustomEvent('rg:versionmismatch', {
            detail: {
              remoteVersion: remoteVer,
              currentVersion: curVer,
              at: Date.now()
            }
          }));
        }
      }
    } catch (_eVer) {}
  }

  function getConfiguredMode() {
    var search = typeof window !== 'undefined' ? window.location.search : '';
    if (/(?:\?|&)sandbox=1(?:&|$)/.test(search)) return 'sandbox';
    if (safeStorageGet(STORAGE_GAS_URL) === SANDBOX_SENTINEL) return 'sandbox';
    if (detectedMode) return detectedMode;
    var cfgMode = (root.RG_APP_CONFIG && root.RG_APP_CONFIG.mode) ? String(root.RG_APP_CONFIG.mode).trim().toLowerCase() : '';
    return (cfgMode === 'neon' || cfgMode === 'gas' || cfgMode === 'sandbox') ? cfgMode : '';
  }

  function getDefaultConfiguredGasUrl() {
    var mode = getConfiguredMode();
    if (mode === 'sandbox') return '';
    var cfg = detectedGasUrl || (root.RG_APP_CONFIG && root.RG_APP_CONFIG.gasWebAppUrl) || root.__RG_DEFAULT_GAS_URL__ || '';
    return String(cfg || '').trim();
  }

  function getDefaultConfiguredBackendUrl() {
    var mode = getConfiguredMode();
    if (mode === 'sandbox' || mode === 'gas') return '';
    var cfg = (root.RG_APP_CONFIG && root.RG_APP_CONFIG.backendApiUrl) || root.__RG_DEFAULT_BACKEND_API_URL__ || '';
    return String(cfg || '').trim();
  }

  function getBackendApiUrl() {
    var mode = getConfiguredMode();
    if (mode === 'sandbox' || mode === 'gas') return '';
    if (detectedBackendUnavailable) return '';
    if (detectedBackendUrl) return detectedBackendUrl;
    return getDefaultConfiguredBackendUrl();
  }

  function getConnectionInfo() {
    var defUrl = getDefaultConfiguredGasUrl();
    var mode = getConfiguredMode();
    var activeUrl = mode === 'sandbox' ? '' : defUrl;
    var source = activeUrl ? 'global_config' : 'sandbox';
    if (_cachedConnInfo && _cachedConnInfo.defUrl === activeUrl && _cachedConnInfo.source === source) {
      return _cachedConnInfo.info;
    }
    var info = {
      url: activeUrl,
      source: source,
      defaultUrl: activeUrl,
      persist: false,
      clearStored: false
    };
    _cachedConnInfo = { defUrl: activeUrl, source: source, info: info };
    return info;
  }

  function getGasUrl() {
    return getConnectionInfo().url;
  }

  function getTransportUrl() {
    return getBackendApiUrl() || getGasUrl();
  }

  function probeBackendHealth() {
    if (backendProbeDone) return Promise.resolve(getBackendApiUrl());
    if (backendProbePromise) return backendProbePromise;
    if (typeof window === 'undefined' || typeof fetch !== 'function') {
      backendProbeDone = true;
      return Promise.resolve('');
    }
    var proto = window.location ? window.location.protocol : '';
    var host = window.location ? window.location.hostname : '';
    var search = window.location ? window.location.search : '';
    if ((proto !== 'http:' && proto !== 'https:') || /github\.io$/i.test(host) || /(?:\?|&)sandbox=1(?:&|$)/.test(search)) {
      backendProbeDone = true;
      return Promise.resolve('');
    }

    backendProbePromise = (async function () {
      var timer = null;
      try {
        var opts = { method: 'GET', cache: 'no-store' };
        if (typeof AbortController !== 'undefined') {
          var ctrl = new AbortController();
          opts.signal = ctrl.signal;
          timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 6500);
        }
        var resp = await fetch('/api/health', opts);
        if (timer) clearTimeout(timer);
        if (resp) detectVersionHeader(resp);
        if (resp && resp.ok) {
          notifyNetworkState(true, 'health_ok', '/api/health');
          var healthContentType = resp.headers && resp.headers.get ? String(resp.headers.get('content-type') || '').toLowerCase() : '';
          var healthText = await resp.text();
          var trimmedHealth = String(healthText || '').trim();
          var isHtmlHealth = Boolean(
            (trimmedHealth && (trimmedHealth.charAt(0) === '<' || /^<!doctype/i.test(trimmedHealth))) ||
            healthContentType.indexOf('text/html') !== -1
          );
          var json = null;
          if (!isHtmlHealth && trimmedHealth) {
            try {
              json = JSON.parse(trimmedHealth);
            } catch (parseErr) {
              json = null;
            }
          }
          if (isHtmlHealth) {
            detectedHtmlFallback = true;
            detectedBackendUnavailable = true;
            detectedBackendProxyAvailable = false;
            detectedBackendUrl = '';
            _cachedConnInfo = null;
          } else if (json && json.ok) {
            detectedHtmlFallback = false;
            detectedBackendProxyAvailable = Boolean(json.serverlessProxyAvailable !== false);
            detectedEnvGasConfigured = Boolean(json.envGasConfigured);
            detectedServerSyncMeta = (json.syncMeta && typeof json.syncMeta === 'object') ? json.syncMeta : null;
            if (json.mode) {
              detectedMode = String(json.mode || '').trim().toLowerCase();
            }
            if (json.gasWebAppUrl !== undefined) {
              detectedGasUrl = String(json.gasWebAppUrl || '').trim();
            }
            if (json.mode === 'gas' || json.mode === 'sandbox') {
              detectedBackendUnavailable = true;
              detectedBackendUrl = '';
            } else if (json.databaseConfigured) {
              detectedBackendUnavailable = false;
              detectedBackendUrl = json.backendApiUrl || getDefaultConfiguredBackendUrl() || '/api/crm';
            } else {
              detectedBackendUnavailable = true;
              detectedBackendUrl = '';
            }
            _cachedConnInfo = null;
          }
        } else if (resp && (resp.status === 404 || resp.status === 405)) {
          detectedBackendUnavailable = true;
          detectedBackendProxyAvailable = false;
          detectedBackendUrl = '';
          _cachedConnInfo = null;
        }
      } catch (e) {
        if (timer) clearTimeout(timer);
      } finally {
        backendProbeDone = true;
      }
      return getBackendApiUrl();
    })();

    return backendProbePromise;
  }

  async function refreshGlobalConnection() {
    backendProbeDone = false;
    backendProbePromise = null;
    detectedBackendUnavailable = false;
    detectedHtmlFallback = false;
    detectedServerSyncMeta = null;
    _cachedConnInfo = null;
    return probeBackendHealth();
  }

  var SESSION_CACHE_KEY = 'rg_crm_swr_v1';
  var SWR_STALE_MAX_MS = 300000;
  var IDB_KV_MAX_AGE_MS = 86400000; // 24 hours persistent IndexedDB KV window
  var sandboxDbCache = null;
  var sandboxDbRawCache = null;
  var apiResponseCache = {};
  var inFlightRequests = {};
  var inFlightMutations = {};
  var inFlightWarm = {};
  var activeAbortControllers = {};
  var abortRequestSeq = 0;
  var persistTimer = null;
  var persistIdleId = null;

  var hydratedNamespaces = {};
  var hydrationPromises = {};
  var readyPromisesByNs = {};
  var revalidatedInPage = {};
  var localReservationsFreshInPage = {};
  var localReservationsByNs = {};
  var localCustomersByNs = {};
  var customersDirtyByNs = {};
  var localDetailsByNs = {};
  var localExtensionsByResNs = {};
  var localMetaByNs = {};
  var optimisticRollbackStack = [];
  var notifMutationStateByNs = {};
  var deltaSeqByNs = {};
  var lastDeltaSyncCountsByNs = {};
  var NOTIF_TOMBSTONE_SESSION_KEY = 'rg_crm_ntf_tombstones_v1';

  function getDeltaCursor(nsOverride) {
    var ns = String(nsOverride || getCacheNamespace() || 'default');
    if (typeof deltaSeqByNs[ns] === 'number' && deltaSeqByNs[ns] > 0) {
      return deltaSeqByNs[ns];
    }
    var stored = Number(safeStorageGet('rg_crm_delta_seq_' + ns) || 0);
    if (isFinite(stored) && stored > 0) {
      deltaSeqByNs[ns] = Math.floor(stored);
      return deltaSeqByNs[ns];
    }
    return 0;
  }

  function setDeltaCursor(seq, nsOverride) {
    var ns = String(nsOverride || getCacheNamespace() || 'default');
    var numSeq = Math.floor(Number(seq || 0));
    if (!isFinite(numSeq) || numSeq <= 0) {
      deltaSeqByNs[ns] = 0;
      safeStorageSet('rg_crm_delta_seq_' + ns, '');
      return 0;
    }
    var prev = getDeltaCursor(ns);
    var nextVal = Math.max(prev, numSeq);
    deltaSeqByNs[ns] = nextVal;
    safeStorageSet('rg_crm_delta_seq_' + ns, String(nextVal));
    return nextVal;
  }

  function getLastDeltaSyncCounts(nsOverride) {
    var ns = String(nsOverride || getCacheNamespace() || 'default');
    return lastDeltaSyncCountsByNs[ns] ? Object.assign({}, lastDeltaSyncCountsByNs[ns]) : null;
  }

  function cloneForRollback(val) {
    try { return JSON.parse(JSON.stringify(val)); } catch (_e) { return val; }
  }

  function loadPersistedNotifTombstones(ns) {
    try {
      if (typeof sessionStorage === 'undefined') return null;
      var raw = sessionStorage.getItem(NOTIF_TOMBSTONE_SESSION_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object' && parsed[ns]) ? parsed[ns] : null;
    } catch (_e) {
      return null;
    }
  }

  function persistNotifTombstones(ns, st) {
    try {
      if (typeof sessionStorage === 'undefined') return;
      var all = {};
      var raw = sessionStorage.getItem(NOTIF_TOMBSTONE_SESSION_KEY);
      if (raw) {
        try {
          var prev = JSON.parse(raw);
          if (prev && typeof prev === 'object') all = prev;
        } catch (_eParse) {}
      }
      var ids = Object.keys(st.confirmedDeletedIds || {});
      if (ids.length > 400) {
        ids.sort(function (a, b) {
          return Number(st.confirmedDeletedIds[b] || 0) - Number(st.confirmedDeletedIds[a] || 0);
        });
        var trimmed = {};
        ids.slice(0, 400).forEach(function (id) { trimmed[id] = st.confirmedDeletedIds[id]; });
        st.confirmedDeletedIds = trimmed;
      }
      all[ns] = {
        deletedIds: st.confirmedDeletedIds || {},
        deletedAllBeforeMs: Number(st.confirmedDeletedAllBeforeMs || 0)
      };
      sessionStorage.setItem(NOTIF_TOMBSTONE_SESSION_KEY, JSON.stringify(all));
    } catch (_e) {}
  }

  function clearPersistedNotifTombstones(ns) {
    try {
      if (typeof sessionStorage === 'undefined') return;
      if (!ns) {
        sessionStorage.removeItem(NOTIF_TOMBSTONE_SESSION_KEY);
        return;
      }
      var raw = sessionStorage.getItem(NOTIF_TOMBSTONE_SESSION_KEY);
      if (!raw) return;
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed[ns]) {
        delete parsed[ns];
        sessionStorage.setItem(NOTIF_TOMBSTONE_SESSION_KEY, JSON.stringify(parsed));
      }
    } catch (_e) {}
  }

  function getNotifMutationState(ns) {
    var key = ns || getCacheNamespace();
    if (!notifMutationStateByNs[key]) {
      var persisted = loadPersistedNotifTombstones(key);
      var confIds = (persisted && persisted.deletedIds && typeof persisted.deletedIds === 'object')
        ? cloneForRollback(persisted.deletedIds)
        : {};
      var confClearMs = Number((persisted && persisted.deletedAllBeforeMs) || 0) || 0;
      notifMutationStateByNs[key] = {
        epoch: 0,
        inFlightCount: 0,
        deletedIds: cloneForRollback(confIds) || {},
        deletedAllBeforeMs: confClearMs,
        confirmedDeletedIds: confIds || {},
        confirmedDeletedAllBeforeMs: confClearMs
      };
    }
    return notifMutationStateByNs[key];
  }

  function recordNotifTombstones(ns, ids, deletedAllBefore, opts) {
    var st = getNotifMutationState(ns);
    var cfg = opts || {};
    var nowMs = Date.now();
    var changed = false;
    (Array.isArray(ids) ? ids : []).forEach(function (id) {
      var cleanId = String(id || '').trim();
      if (!cleanId) return;
      if (!st.deletedIds[cleanId]) changed = true;
      st.deletedIds[cleanId] = nowMs;
      if (cfg.confirmed) {
        st.confirmedDeletedIds[cleanId] = nowMs;
      }
    });
    if (deletedAllBefore) {
      var ms = typeof deletedAllBefore === 'number' ? deletedAllBefore : Date.parse(String(deletedAllBefore));
      if (!isNaN(ms) && ms > 0) {
        if (ms > st.deletedAllBeforeMs) changed = true;
        st.deletedAllBeforeMs = Math.max(st.deletedAllBeforeMs, ms);
        if (cfg.confirmed) {
          st.confirmedDeletedAllBeforeMs = Math.max(st.confirmedDeletedAllBeforeMs, ms);
        }
      }
    }
    if (changed || cfg.bumpEpoch !== false) {
      st.epoch += 1;
    }
    if (cfg.confirmed) {
      persistNotifTombstones(ns || getCacheNamespace(), st);
    }
    return st.epoch;
  }

  function sanitizeNotificationsForNs(ns, payload) {
    if (!payload || typeof payload !== 'object') return payload;
    var st = getNotifMutationState(ns);
    var core = root.RGCrmCore;
    if (core && typeof core.filterDeletedNotificationsPayload === 'function') {
      return core.filterDeletedNotificationsPayload(payload, st.deletedIds, st.deletedAllBeforeMs);
    }
    var srcItems = Array.isArray(payload.items) ? payload.items : [];
    var clearMs = Number(st.deletedAllBeforeMs || 0);
    var filtered = srcItems.filter(function (n) {
      if (!n || typeof n !== 'object' || n.deletedAt) return false;
      var nid = String(n.id || '').trim();
      if (!nid || st.deletedIds[nid]) return false;
      if (clearMs > 0 && n.createdAt) {
        var cms = Date.parse(String(n.createdAt));
        if (!isNaN(cms) && cms <= clearMs) return false;
      }
      return true;
    });
    return Object.assign({}, payload, {
      items: filtered,
      unreadCount: filtered.filter(function (n) { return !n.isRead; }).length
    });
  }

  function captureOptimisticSnapshot(action) {
    var ns = getCacheNamespace();
    var curNotifSt = action === 'deleteNotification' ? getNotifMutationState(ns) : null;
    var snap = {
      id: 'SNAP_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      action: String(action || ''),
      ns: ns,
      apiCache: cloneForRollback(apiResponseCache),
      localRes: localReservationsByNs[ns] ? cloneForRollback(localReservationsByNs[ns]) : null,
      localDet: localDetailsByNs[ns] ? cloneForRollback(localDetailsByNs[ns]) : null,
      notifTombstones: curNotifSt ? {
        deletedIds: cloneForRollback(curNotifSt.deletedIds),
        deletedAllBeforeMs: Number(curNotifSt.deletedAllBeforeMs || 0)
      } : null
    };
    optimisticRollbackStack.push(snap);
    if (optimisticRollbackStack.length > 6) optimisticRollbackStack.shift();
    return snap.id;
  }

  function restoreLatestOptimisticSnapshot(action) {
    var targetAction = String(action || '');
    for (var i = optimisticRollbackStack.length - 1; i >= 0; i--) {
      if (!targetAction || optimisticRollbackStack[i].action === targetAction) {
        var snap = optimisticRollbackStack.splice(i, 1)[0];
        if (snap && snap.apiCache) apiResponseCache = snap.apiCache;
        if (snap && snap.ns) {
          if (snap.localRes) localReservationsByNs[snap.ns] = snap.localRes;
          if (snap.localDet) localDetailsByNs[snap.ns] = snap.localDet;
          if (snap.notifTombstones) {
            var curNtf = getNotifMutationState(snap.ns);
            curNtf.deletedIds = snap.notifTombstones.deletedIds || cloneForRollback(curNtf.confirmedDeletedIds) || {};
            curNtf.deletedAllBeforeMs = Math.max(
              Number(snap.notifTombstones.deletedAllBeforeMs || 0),
              Number(curNtf.confirmedDeletedAllBeforeMs || 0)
            );
            curNtf.epoch += 1;
          }
        }
        schedulePersistApiCache(true);
        return true;
      }
    }
    return false;
  }

  function getCacheNamespace() {
    var mode = getTransportUrl() || 'sandbox';
    var tok = getToken() || '';
    return mode + '::' + (tok ? simpleHash(tok) : 'anon');
  }

  function writeLocalReservationsState(ns, list, replaceAll, metaPatch) {
    var core = root.RGCrmCore;
    var existingBucket = localReservationsByNs[ns] || { list: [], byId: {}, byNumber: {} };
    var nextList = replaceAll
      ? (Array.isArray(list) ? list.slice() : [])
      : (core && core.mergeReservationBatch ? core.mergeReservationBatch(existingBucket.list, list) : (Array.isArray(list) ? list.slice() : existingBucket.list));

    var byId = {};
    var byNumber = {};
    nextList.forEach(function (r) {
      if (!r || !r.id) return;
      if (core && core.normalizeStatusHistory) {
        r.statusHistory = core.normalizeStatusHistory(r.statusHistory);
      }
      byId[r.id] = r;
      if (r.reservationNumber) byNumber[r.reservationNumber] = r;
    });

    localReservationsByNs[ns] = { list: nextList, byId: byId, byNumber: byNumber, updatedAt: Date.now() };
    var shouldRebuildCustomers = Boolean(replaceAll || (Array.isArray(list) && list.length > 5) || !Array.isArray(localCustomersByNs[ns]));
    var customers = localCustomersByNs[ns] || [];
    if (shouldRebuildCustomers) {
      customers = (core && core.buildCustomersIndexFromReservations)
        ? core.buildCustomersIndexFromReservations(nextList)
        : [];
      localCustomersByNs[ns] = customers;
      customersDirtyByNs[ns] = false;
    } else {
      customersDirtyByNs[ns] = true;
    }

    var prevMeta = localMetaByNs[ns] || {};
    var nextMeta = Object.assign({}, prevMeta, metaPatch || {}, {
      ns: ns,
      reservationsCount: nextList.length,
      customersCount: customers.length,
      updatedAt: Date.now()
    });
    localMetaByNs[ns] = nextMeta;

    var idbPromises = [];
    if (root.RGIdbCache) {
      if (replaceAll) {
        idbPromises.push(root.RGIdbCache.replaceReservationsSnapshot(ns, nextList, customers, nextMeta).catch(function () {}));
      } else if (Array.isArray(list) && list.length > 0) {
        idbPromises.push(root.RGIdbCache.upsertReservations(ns, list).catch(function () {}));
        if (shouldRebuildCustomers) {
          idbPromises.push(root.RGIdbCache.upsertCustomers(ns, customers).catch(function () {}));
        }
        idbPromises.push(root.RGIdbCache.upsertMeta(ns, nextMeta).catch(function () {}));
      }
    }
    return {
      list: nextList,
      idbPromise: idbPromises.length ? Promise.all(idbPromises).catch(function () {}) : Promise.resolve()
    };
  }

  function setLocalReservationsState(ns, list, replaceAll, metaPatch) {
    return writeLocalReservationsState(ns, list, replaceAll, metaPatch).list;
  }

  function setLocalExtensionsState(ns, extList) {
    if (!Array.isArray(extList)) return;
    var bucket = { byResId: {}, byResNumber: {}, bySourceId: {} };
    extList.forEach(function (ex) {
      if (!ex || typeof ex !== 'object') return;
      if (ex.reservationId) {
        if (!bucket.byResId[ex.reservationId]) bucket.byResId[ex.reservationId] = [];
        bucket.byResId[ex.reservationId].push(ex);
      }
      if (ex.reservationNumber) {
        if (!bucket.byResNumber[ex.reservationNumber]) bucket.byResNumber[ex.reservationNumber] = [];
        bucket.byResNumber[ex.reservationNumber].push(ex);
      }
      if (ex.sourceReservationId) {
        var sKey = String(ex.sourceReservationId);
        if (!bucket.bySourceId[sKey]) bucket.bySourceId[sKey] = [];
        bucket.bySourceId[sKey].push(ex);
      }
    });
    var sortExts = function (arr) {
      arr.sort(function (a, b) {
        var sa = Number(a.sequenceNumber || 0);
        var sb = Number(b.sequenceNumber || 0);
        if (sa !== sb && sa > 0 && sb > 0) return sa - sb;
        return String(a.startDate || '').localeCompare(String(b.startDate || ''));
      });
    };
    Object.keys(bucket.byResId).forEach(function (k) { sortExts(bucket.byResId[k]); });
    Object.keys(bucket.byResNumber).forEach(function (k) { sortExts(bucket.byResNumber[k]); });
    Object.keys(bucket.bySourceId).forEach(function (k) { sortExts(bucket.bySourceId[k]); });
    localExtensionsByResNs[ns] = bucket;
  }

  function getCachedExtensionsForRes(ns, resObj) {
    var bucket = localExtensionsByResNs[ns];
    if (!bucket || !resObj) return [];
    if (resObj.id && Array.isArray(bucket.byResId[resObj.id])) return bucket.byResId[resObj.id].slice();
    if (resObj.reservationNumber && Array.isArray(bucket.byResNumber[resObj.reservationNumber])) return bucket.byResNumber[resObj.reservationNumber].slice();
    if (resObj.sourceReservationId && Array.isArray(bucket.bySourceId[String(resObj.sourceReservationId)])) return bucket.bySourceId[String(resObj.sourceReservationId)].slice();
    return [];
  }

  function setLocalDetailState(ns, detailData) {
    if (!detailData || !detailData.reservation || !detailData.reservation.id) return;
    var core = root.RGCrmCore;
    var resCopy = Object.assign({}, detailData.reservation);
    if (core && core.normalizeStatusHistory) {
      resCopy.statusHistory = core.normalizeStatusHistory(resCopy.statusHistory);
    }
    var rec = Object.assign({}, detailData, {
      reservation: resCopy,
      followUpHistory: Array.isArray(detailData.followUpHistory) ? detailData.followUpHistory : [],
      cachedAt: Date.now()
    });
    if (!localDetailsByNs[ns]) localDetailsByNs[ns] = {};
    localDetailsByNs[ns][resCopy.id] = rec;

    if (Array.isArray(detailData.extensions)) {
      if (!localExtensionsByResNs[ns]) localExtensionsByResNs[ns] = { byResId: {}, byResNumber: {}, bySourceId: {} };
      localExtensionsByResNs[ns].byResId[resCopy.id] = detailData.extensions.slice();
      if (resCopy.reservationNumber) localExtensionsByResNs[ns].byResNumber[resCopy.reservationNumber] = detailData.extensions.slice();
      if (resCopy.sourceReservationId) localExtensionsByResNs[ns].bySourceId[String(resCopy.sourceReservationId)] = detailData.extensions.slice();
    }

    // Also update reservation in reservations/customers index
    setLocalReservationsState(ns, [resCopy], false);

    if (root.RGIdbCache) {
      root.RGIdbCache.upsertReservationDetail(ns, rec).catch(function () {});
    }
  }

  function syncSandboxReservationToIdb(ns, targetResId, targetResNum) {
    if (getTransportUrl()) return;
    try {
      var db = loadSandboxDb();
      if (!db || !Array.isArray(db.reservations)) return;
      var targetId = String(targetResId || '').trim();
      var targetNum = String(targetResNum || '').trim();
      var resObj = db.reservations.find(function (r) {
        return (targetId && r.id === targetId) || (targetNum && r.reservationNumber === targetNum);
      });
      if (!resObj) return;
      var rid = resObj.id;
      var rnum = resObj.reservationNumber;
      var followUps = (db.followUps || []).filter(function (f) { return f && f.reservationId === rid; })
        .sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); });
      var enriched = Object.assign({}, resObj, { isFollowed: followUps.length > 0 });
      var relExts = (db.extensions || []).filter(function (e) {
        return e.reservationId === rid || (rnum && e.reservationNumber === rnum) || (resObj.sourceReservationId && String(e.sourceReservationId) === String(resObj.sourceReservationId));
      }).sort(function (a, b) {
        var sa = Number(a.sequenceNumber || 0);
        var sb = Number(b.sequenceNumber || 0);
        if (sa !== sb && sa > 0 && sb > 0) return sa - sb;
        return String(a.startDate || '').localeCompare(String(b.startDate || ''));
      });
      var det = {
        reservation: enriched,
        extensions: relExts,
        assignments: (db.assignments || []).filter(function (a) { return a.reservationId === rid && a.status === 'active'; }),
        followUps: followUps,
        followUpHistory: (db.followUpHistory || []).filter(function (h) { return h.reservationId === rid; })
          .sort(function (a, b) { return String(b.changedAt).localeCompare(String(a.changedAt)); }),
        problems: (db.problems || []).filter(function (p) { return p.reservationId === rid; }),
        problemUpdates: (db.problemUpdates || []).filter(function (u) { return rnum && u.reservationNumber === rnum; }),
        cachedAt: Date.now()
      };
      setLocalDetailState(ns, det);
    } catch (e) {}
  }

  function syncSandboxSnapshotToIdb(ns) {
    if (getTransportUrl()) return;
    try {
      var db = loadSandboxDb();
      if (!db || !Array.isArray(db.reservations)) return;
      var followedSet = {};
      (db.followUps || []).forEach(function (f) {
        if (f && f.reservationId) followedSet[f.reservationId] = true;
      });
      var enrichedList = db.reservations.map(function (r) {
        return Object.assign({}, r, { isFollowed: Boolean(followedSet[r.id]) });
      });
      setLocalExtensionsState(ns, db.extensions || []);
      setLocalReservationsState(ns, enrichedList, true, {
        allReservationsHydrated: true,
        allowAgentViewAll: db.settings.allow_agent_view_all !== false,
        lastSyncAt: (db.syncLog && db.syncLog[0] && db.syncLog[0].finishedAt) || new Date().toISOString()
      });
      localReservationsFreshInPage[ns] = true;
      if (!localDetailsByNs[ns]) localDetailsByNs[ns] = {};
      var extsByRes = {};
      var extsByNum = {};
      (db.extensions || []).forEach(function (e) {
        if (e.reservationId) {
          if (!extsByRes[e.reservationId]) extsByRes[e.reservationId] = [];
          extsByRes[e.reservationId].push(e);
        }
        if (e.reservationNumber) {
          if (!extsByNum[e.reservationNumber]) extsByNum[e.reservationNumber] = [];
          extsByNum[e.reservationNumber].push(e);
        }
      });
      var assignByRes = {};
      (db.assignments || []).forEach(function (a) {
        if (a && a.status === 'active' && a.reservationId) {
          if (!assignByRes[a.reservationId]) assignByRes[a.reservationId] = [];
          assignByRes[a.reservationId].push(a);
        }
      });
      var fuByRes = {};
      (db.followUps || []).forEach(function (f) {
        if (f && f.reservationId) {
          if (!fuByRes[f.reservationId]) fuByRes[f.reservationId] = [];
          fuByRes[f.reservationId].push(f);
        }
      });
      var fuhByRes = {};
      (db.followUpHistory || []).forEach(function (h) {
        if (h && h.reservationId) {
          if (!fuhByRes[h.reservationId]) fuhByRes[h.reservationId] = [];
          fuhByRes[h.reservationId].push(h);
        }
      });
      var prbByRes = {};
      (db.problems || []).forEach(function (p) {
        if (p && p.reservationId) {
          if (!prbByRes[p.reservationId]) prbByRes[p.reservationId] = [];
          prbByRes[p.reservationId].push(p);
        }
      });
      var prbuByNum = {};
      (db.problemUpdates || []).forEach(function (u) {
        if (u && u.reservationNumber) {
          if (!prbuByNum[u.reservationNumber]) prbuByNum[u.reservationNumber] = [];
          prbuByNum[u.reservationNumber].push(u);
        }
      });
      enrichedList.forEach(function (r) {
        var relExts = (extsByRes[r.id] || extsByNum[r.reservationNumber] || []).slice().sort(function (a, b) {
          var sa = Number(a.sequenceNumber || 0);
          var sb = Number(b.sequenceNumber || 0);
          if (sa !== sb && sa > 0 && sb > 0) return sa - sb;
          return String(a.startDate || '').localeCompare(String(b.startDate || ''));
        });
        var det = {
          reservation: r,
          extensions: relExts,
          assignments: assignByRes[r.id] || [],
          followUps: (fuByRes[r.id] || []).slice().sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); }),
          followUpHistory: (fuhByRes[r.id] || []).slice().sort(function (a, b) { return String(b.changedAt).localeCompare(String(a.changedAt)); }),
          problems: prbByRes[r.id] || [],
          problemUpdates: prbuByNum[r.reservationNumber] || [],
          cachedAt: Date.now()
        };
        localDetailsByNs[ns][r.id] = det;
        if (root.RGIdbCache) root.RGIdbCache.upsertReservationDetail(ns, det).catch(function () {});
      });
    } catch (e) {}
  }

  function invalidateInMemoryByScopes(scopes) {
    var list = Array.isArray(scopes) ? scopes : [scopes];
    var ns = getCacheNamespace();
    Object.keys(apiResponseCache).forEach(function (k) {
      var entry = apiResponseCache[k];
      if (entry && list.indexOf(entry.scope) !== -1) {
        delete apiResponseCache[k];
        delete revalidatedInPage[k];
      }
    });
    if (list.indexOf('reservations') !== -1) {
      localReservationsFreshInPage[ns] = false;
      if (localMetaByNs[ns]) localMetaByNs[ns].allReservationsHydrated = false;
    }
    try {
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(SESSION_CACHE_KEY);
    } catch (_e) {}
  }

  async function runBootSyncCheck(targetNs, force) {
    var ns = targetNs || getCacheNamespace();
    if (!root.RGIdbCache || typeof root.RGIdbCache.enforceBootSyncCheck !== 'function') {
      return { verified: true, invalidated: false, offlineFallback: false };
    }
    var syncRes = await root.RGIdbCache.enforceBootSyncCheck(
      ns,
      async function () {
        if (force) {
          await refreshGlobalConnection();
        } else {
          await probeBackendHealth();
        }
        if (detectedServerSyncMeta) {
          return detectedServerSyncMeta;
        }
        if (!getTransportUrl()) {
          return { syncEpoch: 'sandbox:' + (localMetaByNs[ns] && localMetaByNs[ns].reservationsCount || 0) };
        }
        return { offline: false, syncEpoch: '' };
      },
      {
        force: Boolean(force),
        alwaysInvalidateDashboardOnBoot: Boolean(getTransportUrl() && !detectedServerSyncMeta)
      }
    );
    if (syncRes && syncRes.invalidated) {
      var invScopes = syncRes.epochChanged
        ? ['dashboard', 'todayRadar', 'reservations', 'reports', 'followUps', 'problems', 'employees', 'notifications', 'activity', 'announcements', 'settings']
        : ['dashboard', 'todayRadar'];
      invalidateInMemoryByScopes(invScopes);
    }
    return syncRes;
  }

  async function ensureHydrated(targetNs) {
    var ns = targetNs || getCacheNamespace();
    if (hydratedNamespaces[ns]) return true;
    if (hydrationPromises[ns]) return hydrationPromises[ns];

    hydrationPromises[ns] = (async function () {
      try {
        if (root.RGIdbCache) {
          await runBootSyncCheck(ns, false);
          var snap = await root.RGIdbCache.loadNamespaceSnapshot(ns);
          var now = Date.now();
          (snap.kvEntries || []).forEach(function (entry) {
            if (entry && entry.key && entry.response && entry.staleUntil && now < entry.staleUntil && !apiResponseCache[entry.key]) {
              apiResponseCache[entry.key] = sanitizePersistedCacheEntry(entry, entry.ns || ns);
            }
          });
          if (Array.isArray(snap.reservations) && snap.reservations.length > 0) {
            var orderedSnapRes = snap.reservations.map(function (item, idx) {
              return { item: item, idx: idx };
            }).sort(function (a, b) {
              var ra = a.item || {};
              var rb = b.item || {};
              var sa = (ra.sourceOrder !== undefined && ra.sourceOrder !== null && ra.sourceOrder !== '') ? Number(ra.sourceOrder) : NaN;
              var sb = (rb.sourceOrder !== undefined && rb.sourceOrder !== null && rb.sourceOrder !== '') ? Number(rb.sourceOrder) : NaN;
              var validA = isFinite(sa) && sa > 0;
              var validB = isFinite(sb) && sb > 0;
              if (validA && validB) return sa !== sb ? (sa - sb) : (a.idx - b.idx);
              if (validA && !validB) return -1;
              if (!validA && validB) return 1;
              var ca = (ra._cacheSeq !== undefined && ra._cacheSeq !== null) ? Number(ra._cacheSeq) : NaN;
              var cb = (rb._cacheSeq !== undefined && rb._cacheSeq !== null) ? Number(rb._cacheSeq) : NaN;
              var hasCa = isFinite(ca) && ca >= 0;
              var hasCb = isFinite(cb) && cb >= 0;
              if (hasCa && hasCb) return ca !== cb ? (ca - cb) : (a.idx - b.idx);
              if (hasCa && !hasCb) return -1;
              if (!hasCa && hasCb) return 1;
              return a.idx - b.idx;
            }).map(function (entry) { return entry.item; });
            var byId = {};
            var byNum = {};
            orderedSnapRes.forEach(function (r) {
              if (!r || !r.id) return;
              byId[r.id] = r;
              if (r.reservationNumber) byNum[r.reservationNumber] = r;
            });
            var snapUpdatedAt = Number((snap.meta && snap.meta.updatedAt) || 0);
            localReservationsByNs[ns] = { list: orderedSnapRes, byId: byId, byNumber: byNum, updatedAt: snapUpdatedAt };
          }
          if (Array.isArray(snap.customers) && snap.customers.length > 0) {
            localCustomersByNs[ns] = snap.customers;
          }
          if (Array.isArray(snap.details) && snap.details.length > 0) {
            if (!localDetailsByNs[ns]) localDetailsByNs[ns] = {};
            snap.details.forEach(function (d) {
              if (d && d.id) localDetailsByNs[ns][d.id] = d;
            });
          }
          if (snap.meta) localMetaByNs[ns] = snap.meta;
        }
        if (!getTransportUrl() && getToken() && (!localReservationsByNs[ns] || !localReservationsByNs[ns].list.length)) {
          syncSandboxSnapshotToIdb(ns);
        }
      } catch (e) {}
      hydratedNamespaces[ns] = true;
      delete hydrationPromises[ns];
      return true;
    })();

    return hydrationPromises[ns];
  }

  async function ready() {
    await probeBackendHealth();
    var ns = getCacheNamespace();
    if (hydratedNamespaces[ns]) return true;
    if (readyPromisesByNs[ns]) return readyPromisesByNs[ns];
    readyPromisesByNs[ns] = ensureHydrated(ns).finally(function () {
      delete readyPromisesByNs[ns];
    });
    return readyPromisesByNs[ns];
  }

  function sanitizePersistedCacheEntry(entry, fallbackNs) {
    if (!entry || typeof entry !== 'object') return entry;
    var copy = Object.assign({}, entry);
    delete copy.swrValidInPage;
    var entryNs = copy.ns || fallbackNs || getCacheNamespace();
    if (copy.response && copy.response.success && copy.response.data && typeof copy.response.data === 'object') {
      if (copy.scope === 'notifications' && Array.isArray(copy.response.data.items)) {
        copy.response = Object.assign({}, copy.response, {
          data: sanitizeNotificationsForNs(entryNs, copy.response.data)
        });
      } else if (copy.response.data.notifications && typeof copy.response.data.notifications === 'object') {
        copy.response = Object.assign({}, copy.response, {
          data: Object.assign({}, copy.response.data, {
            notifications: sanitizeNotificationsForNs(entryNs, copy.response.data.notifications)
          })
        });
      }
    }
    return copy;
  }

  function hydrateApiCache() {
    try {
      if (typeof sessionStorage === 'undefined') return;
      var raw = sessionStorage.getItem(SESSION_CACHE_KEY);
      if (!raw) return;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      var now = Date.now();
      var fallbackNs = getCacheNamespace();
      Object.keys(parsed).forEach(function (k) {
        var entry = parsed[k];
        if (entry && entry.response && entry.staleUntil && now < entry.staleUntil) {
          apiResponseCache[k] = sanitizePersistedCacheEntry(entry, fallbackNs);
        }
      });
    } catch (e) {}
  }

  function flushPersistApiCache() {
    var idbWritePromise = Promise.resolve();
    try {
      var now = Date.now();
      var currentNs = getCacheNamespace();
      var idbEntries = [];
      var cleanSnapshotByKey = {};
      Object.keys(apiResponseCache).forEach(function (k) {
        var entry = apiResponseCache[k];
        if (entry && entry.response && entry.response.success && now < (entry.staleUntil || entry.expiresAt || 0)) {
          var cleanEntry = sanitizePersistedCacheEntry(Object.assign({}, entry, { key: k, ns: entry.ns || currentNs }), currentNs);
          idbEntries.push(cleanEntry);
          cleanSnapshotByKey[k] = cleanEntry;
        }
      });
      if (root.RGIdbCache && idbEntries.length > 0) {
        idbWritePromise = root.RGIdbCache.putKvEntries(idbEntries).catch(function () {});
      }

      if (typeof sessionStorage === 'undefined') return idbWritePromise;
      var keys = idbEntries.map(function (e) { return e.key; }).filter(function (k) {
        try {
          var s = JSON.stringify(cleanSnapshotByKey[k]);
          return !s || s.length <= 200000;
        } catch (_e) {
          return false;
        }
      });
      if (keys.length > 35) {
        keys.sort(function (a, b) {
          return (cleanSnapshotByKey[b].storedAt || 0) - (cleanSnapshotByKey[a].storedAt || 0);
        });
        keys = keys.slice(0, 35);
      }
      var snapshot = {};
      keys.forEach(function (k) { snapshot[k] = cleanSnapshotByKey[k]; });
      var serialized = JSON.stringify(snapshot);
      if (serialized.length <= 1200000) {
        sessionStorage.setItem(SESSION_CACHE_KEY, serialized);
      }
    } catch (e) {}
    return idbWritePromise;
  }

  function schedulePersistApiCache(immediate) {
    if (immediate) {
      if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
      if (persistIdleId && typeof cancelIdleCallback === 'function') {
        cancelIdleCallback(persistIdleId);
        persistIdleId = null;
      }
      flushPersistApiCache();
      return;
    }
    if (persistTimer || persistIdleId) return;
    if (typeof requestIdleCallback === 'function') {
      persistIdleId = requestIdleCallback(function () {
        persistIdleId = null;
        flushPersistApiCache();
      }, { timeout: 1500 });
      return;
    }
    persistTimer = setTimeout(function () {
      persistTimer = null;
      flushPersistApiCache();
    }, 800);
  }

  hydrateApiCache();
  // Kick off backend health detection and IndexedDB hydration immediately at boot without blocking
  probeBackendHealth().then(function () {
    return ensureHydrated(getCacheNamespace());
  }).catch(function () {});

  function clearCache(scopes) {
    var ns = getCacheNamespace();
    if (!scopes || (Array.isArray(scopes) && scopes.indexOf('*') !== -1)) {
      apiResponseCache = {};
      revalidatedInPage = {};
      localReservationsFreshInPage = {};
      delete notifMutationStateByNs[ns];
      clearPersistedNotifTombstones(ns);
      try { if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(SESSION_CACHE_KEY); } catch (e) {}
      if (root.RGIdbCache && Array.isArray(scopes) && scopes.indexOf('*') !== -1) {
        delete localReservationsByNs[ns];
        delete localCustomersByNs[ns];
        delete localDetailsByNs[ns];
        delete localExtensionsByResNs[ns];
        delete localMetaByNs[ns];
        delete hydratedNamespaces[ns];
        return root.RGIdbCache.clearNamespace(ns).catch(function () {});
      }
      return Promise.resolve();
    }
    var SCOPE_ALIASES = {
      followups: 'followUps',
      teamfollowups: 'followUps',
      todayradar: 'todayRadar'
    };
    var rawList = Array.isArray(scopes) ? scopes : [scopes];
    var list = rawList.map(function (s) {
      var low = String(s || '').trim().toLowerCase();
      return SCOPE_ALIASES[low] || String(s || '').trim();
    }).filter(Boolean);
    var removedKeys = [];
    Object.keys(apiResponseCache).forEach(function (k) {
      var entry = apiResponseCache[k];
      if (entry && list.indexOf(entry.scope) !== -1) {
        delete apiResponseCache[k];
        delete revalidatedInPage[k];
        removedKeys.push(k);
      }
    });
    if (list.indexOf('reservations') !== -1) {
      localReservationsFreshInPage[ns] = false;
    }
    var idbPromises = [];
    if (root.RGIdbCache) {
      if (removedKeys.length) idbPromises.push(root.RGIdbCache.deleteKvByKeys(removedKeys).catch(function () {}));
      idbPromises.push(root.RGIdbCache.deleteKvByScopes(ns, list).catch(function () {}));
    }
    schedulePersistApiCache(true);
    return idbPromises.length ? Promise.all(idbPromises).catch(function () {}) : Promise.resolve();
  }

  function markScopesStale(scopes) {
    var ns = getCacheNamespace();
    var now = Date.now();
    var SCOPE_ALIASES = {
      followups: 'followUps',
      teamfollowups: 'followUps',
      todayradar: 'todayRadar',
      customer: 'customers',
      customers: 'customers'
    };
    var rawList = Array.isArray(scopes) ? scopes : [scopes];
    var markAll = !scopes || rawList.indexOf('*') !== -1;
    var list = rawList.map(function (s) {
      var low = String(s || '').trim().toLowerCase();
      return SCOPE_ALIASES[low] || String(s || '').trim();
    }).filter(Boolean);
    Object.keys(apiResponseCache).forEach(function (k) {
      var entry = apiResponseCache[k];
      if (!entry) return;
      if (markAll || list.indexOf(entry.scope) !== -1) {
        entry.expiresAt = 0;
        entry.staleUntil = Math.max(Number(entry.staleUntil || 0), now + IDB_KV_MAX_AGE_MS);
        entry.swrValidInPage = true;
      }
    });
    if (markAll || list.indexOf('reservations') !== -1 || list.indexOf('customers') !== -1) {
      customersDirtyByNs[ns] = true;
    }
    if (markAll || list.indexOf('reservations') !== -1) {
      localReservationsFreshInPage[ns] = false;
    }
    return Promise.resolve();
  }

  function primeCache(action, payload, data) {
    var core = root.RGCrmCore;
    if (!core || !core.getApiCachePolicy || !core.buildApiCacheKey) return;
    var policy = core.getApiCachePolicy(action);
    if (!policy.cacheable) return;
    var now = Date.now();
    var ns = getCacheNamespace();
    var cacheData = data;
    if (action === 'getNotifications' && cacheData && typeof cacheData === 'object') {
      cacheData = sanitizeNotificationsForNs(ns, cacheData);
    } else if (action === 'getAppBootstrap' && cacheData && cacheData.notifications) {
      cacheData = Object.assign({}, cacheData, {
        notifications: sanitizeNotificationsForNs(ns, cacheData.notifications)
      });
    }
    var key = core.buildApiCacheKey(getTransportUrl(), getToken(), action, payload || {});
    revalidatedInPage[key] = true;
    apiResponseCache[key] = {
      key: key,
      ns: ns,
      scope: policy.scope,
      storedAt: now,
      expiresAt: now + policy.ttlMs,
      staleUntil: now + Math.max(policy.ttlMs, IDB_KV_MAX_AGE_MS),
      response: { success: true, message: '', data: cacheData, error: null }
    };
    if (action === 'getReservationDetails' && cacheData && cacheData.reservation) {
      setLocalDetailState(ns, cacheData);
    } else if (action === 'getReservations' && cacheData && Array.isArray(cacheData.items) && cacheData.items.length > 0) {
      setLocalReservationsState(ns, cacheData.items, false);
    }
    schedulePersistApiCache(action === 'getNotifications');
  }

  function hasCached(action, payload) {
    var core = root.RGCrmCore;
    if (!core || !core.getApiCachePolicy || !core.buildApiCacheKey) return false;
    var policy = core.getApiCachePolicy(action);
    if (!policy.cacheable) return false;
    var key = core.buildApiCacheKey(getTransportUrl(), getToken(), action, payload || {});
    var entry = apiResponseCache[key];
    return Boolean(entry && (!getTransportUrl() || revalidatedInPage[key]) && Date.now() < entry.expiresAt);
  }

  function getCachedData(action, payload, allowStale) {
    var core = root.RGCrmCore;
    if (!core || !core.getApiCachePolicy || !core.buildApiCacheKey) return null;
    var policy = core.getApiCachePolicy(action);
    if (!policy.cacheable) return null;
    var key = core.buildApiCacheKey(getTransportUrl(), getToken(), action, payload || {});
    var entry = apiResponseCache[key];
    if (!entry || !entry.response || !entry.response.success) return null;
    var limit = allowStale !== false ? (entry.staleUntil || entry.expiresAt || 0) : (entry.expiresAt || 0);
    if (Date.now() >= limit) return null;
    if (action === 'getNotifications' && entry.response.data) {
      return sanitizeNotificationsForNs(getCacheNamespace(), entry.response.data);
    }
    return entry.response.data;
  }

  function getCachedActionKey(entryKey) {
    var parts = String(entryKey || '').split('|');
    return parts.length >= 3 ? parts[2] : '';
  }

  function parseCachedPayload(entryKey) {
    var parts = String(entryKey || '').split('|');
    if (parts.length < 4) return {};
    try {
      var parsed = JSON.parse(parts.slice(3).join('|'));
      return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (_e) {
      return {};
    }
  }

  function resolveApiFilterUserContext() {
    var curUser = (root.RGAuth && root.RGAuth.getUser) ? root.RGAuth.getUser() : null;
    if (!curUser) return null;
    var ns = getCacheNamespace();
    var meta = localMetaByNs[ns] || {};
    var allowAll = meta.allowAgentViewAll !== false;
    var settingsCache = getCachedData('getSettings', {}, true);
    if (settingsCache && settingsCache.settings && settingsCache.settings.allowAgentViewAll !== undefined) {
      allowAll = settingsCache.settings.allowAgentViewAll !== false && settingsCache.settings.allowAgentViewAll !== 'false';
    }
    return {
      role: curUser.role || 'agent',
      employeeId: curUser.id || '',
      allowAgentViewAll: allowAll,
      user: curUser
    };
  }

  function patchReservationCachedQuery(data, entryKey, changedList, deletedIds) {
    if (!data || !Array.isArray(data.items)) return undefined;
    var core = root.RGCrmCore;
    if (!core || !core.reapplyReservationDeltaToFilteredList) return undefined;
    var filters = parseCachedPayload(entryKey);
    var fuCache = getCachedData('getTeamFollowUps', {}, true) || getCachedData('getMyFollowUps', {}, true);
    var fuList = fuCache ? (fuCache.items || fuCache.followUps || []) : [];
    var userCtx = resolveApiFilterUserContext();
    var page = Math.max(1, Number(filters.page || data.page || 1));
    var pageSize = Math.max(1, Number(filters.pageSize || data.pageSize || 20));
    var totalBefore = Number(data.total !== undefined ? data.total : data.items.length);
    var res = core.reapplyReservationDeltaToFilteredList(data.items, changedList || [], deletedIds || [], filters, fuList, userCtx);

    if (page > 1 && (res.removedCount > 0 || res.addedCount > 0 || totalBefore > pageSize)) {
      return { __rgDeleteCacheEntry: true };
    }
    if (totalBefore > pageSize && res.removedCount > 0) {
      return { __rgDeleteCacheEntry: true };
    }

    var nextTotal = Math.max(0, totalBefore - res.removedCount + res.addedCount);
    var nextItems = res.items.slice(0, pageSize);
    if (nextTotal < nextItems.length) nextTotal = nextItems.length;
    return Object.assign({}, data, {
      items: nextItems,
      total: nextTotal,
      totalPages: Math.max(1, Math.ceil(nextTotal / pageSize))
    });
  }

  function patchProblemCachedQuery(data, entryKey, changedProblems, deletedResIds, deletedProblemIds) {
    if (!data || !Array.isArray(data.items)) return undefined;
    var core = root.RGCrmCore;
    if (!core || !core.reapplyProblemDeltaToFilteredList) return undefined;
    var filters = parseCachedPayload(entryKey);
    var nextItems = core.reapplyProblemDeltaToFilteredList(data.items, changedProblems || [], deletedResIds || [], filters, deletedProblemIds || []);
    return Object.assign({}, data, {
      items: nextItems,
      total: nextItems.length
    });
  }

  function patchFollowUpCachedQuery(data, entryKey, changedFollowUps, deletedResIds, deletedFollowUpIds) {
    if (!data || !Array.isArray(data.items)) return undefined;
    var core = root.RGCrmCore;
    if (!core || !core.reapplyFollowUpDeltaToFilteredList) return undefined;
    var filters = parseCachedPayload(entryKey);
    var nextItems = core.reapplyFollowUpDeltaToFilteredList(data.items, changedFollowUps || [], deletedResIds || [], filters, deletedFollowUpIds || []);
    return Object.assign({}, data, {
      items: nextItems,
      total: nextItems.length
    });
  }

  function patchCachedScopes(scopes, updaterFn) {
    var list = Array.isArray(scopes) ? scopes : [scopes];
    var touched = false;
    var now = Date.now();
    Object.keys(apiResponseCache).forEach(function (k) {
      var entry = apiResponseCache[k];
      if (!entry || !entry.response || !entry.response.success || !entry.response.data) return;
      if (list.indexOf(entry.scope) === -1) return;
      var actName = getCachedActionKey(k);
      var nextData = updaterFn(entry.response.data, actName, k);
      if (nextData && nextData.__rgDeleteCacheEntry) {
        delete apiResponseCache[k];
        delete revalidatedInPage[k];
        touched = true;
        return;
      }
      if (nextData !== undefined && nextData !== null) {
        entry.response = Object.assign({}, entry.response, { data: nextData });
        entry.storedAt = now;
        touched = true;
      }
    });
    if (touched) schedulePersistApiCache(false);
  }

  function findCachedProblem(problemId) {
    var target = String(problemId || '').trim();
    if (!target) return null;
    var found = null;
    var direct = getCachedData('getProblemDetails', { problemId: target }, true);
    if (direct && direct.problem) return direct.problem;
    Object.keys(apiResponseCache).some(function (k) {
      var entry = apiResponseCache[k];
      if (!entry || !entry.response || !entry.response.success || !entry.response.data) return false;
      var act = getCachedActionKey(k);
      if (act === 'getProblems' && Array.isArray(entry.response.data.items)) {
        var match = entry.response.data.items.find(function (p) { return p.id === target || p.problemNumber === target; });
        if (match) { found = match; return true; }
      }
      if (act === 'getReservationDetails' && Array.isArray(entry.response.data.problems)) {
        var m2 = entry.response.data.problems.find(function (p) { return p.id === target || p.problemNumber === target; });
        if (m2) {
          found = Object.assign({}, m2, {
            updates: (entry.response.data.problemUpdates || []).filter(function (u) { return u.problemId === m2.id; })
          });
          return true;
        }
      }
      return false;
    });
    return found;
  }

  function getCustomersDirectory() {
    var ns = getCacheNamespace();
    var bucket = localReservationsByNs[ns];
    if (!customersDirtyByNs[ns] && Array.isArray(localCustomersByNs[ns]) && localCustomersByNs[ns].length > 0) {
      return localCustomersByNs[ns].slice();
    }
    if (bucket && Array.isArray(bucket.list) && bucket.list.length > 0 && root.RGCrmCore && root.RGCrmCore.buildCustomersIndexFromReservations) {
      var built = root.RGCrmCore.buildCustomersIndexFromReservations(bucket.list);
      localCustomersByNs[ns] = built;
      customersDirtyByNs[ns] = false;
      if (root.RGIdbCache) root.RGIdbCache.upsertCustomers(ns, built).catch(function () {});
      return built.slice();
    }
    if (!getTransportUrl() && getToken()) {
      syncSandboxSnapshotToIdb(ns);
      return (localCustomersByNs[ns] || []).slice();
    }
    return [];
  }

  function getInstantReservationDetails(reservationId) {
    var target = String(reservationId || '').trim();
    if (!target) return null;
    var ns = getCacheNamespace();
    var core = root.RGCrmCore;

    // 1. Check live apiResponseCache for exact getReservationDetails
    var cached = getCachedData('getReservationDetails', { reservationId: target }, true);
    if (cached && cached.reservation) {
      return { success: true, data: cached, isPartial: false, isStale: false };
    }

    // 2. Check hydrated IndexedDB reservation_details index
    var detMap = localDetailsByNs[ns] || {};
    var detEntry = detMap[target];
    if (!detEntry) {
      Object.keys(detMap).some(function (k) {
        var cand = detMap[k];
        if (cand && cand.reservation && (cand.reservation.id === target || cand.reservation.reservationNumber === target)) {
          detEntry = cand;
          return true;
        }
        return false;
      });
    }
    if (detEntry && detEntry.reservation) {
      var ageMs = Date.now() - Number(detEntry.cachedAt || 0);
      return { success: true, data: detEntry, isPartial: false, isStale: ageMs > 60000 };
    }

    // 3. In Sandbox mode, read synchronously from Sandbox DB and cache into IDB immediately
    if (!getTransportUrl() && getToken()) {
      var sb = sandboxExecute('getReservationDetails', getToken(), { reservationId: target });
      if (sb && sb.success && sb.data) {
        setLocalDetailState(ns, sb.data);
        primeCache('getReservationDetails', { reservationId: sb.data.reservation.id }, sb.data);
        return { success: true, data: sb.data, isPartial: false, isStale: false };
      }
    }

    // 4. Synthesize instant view from cached/IDB reservation + cached followUps & problems for zero-delay open
    var resBucket = localReservationsByNs[ns];
    var foundRes = (resBucket && (resBucket.byId[target] || resBucket.byNumber[target])) || null;
    if (!foundRes) {
      Object.keys(apiResponseCache).some(function (k) {
        var e = apiResponseCache[k];
        if (!e || !e.response || !e.response.data) return false;
        var list = e.response.data.items || e.response.data.assignedReservations || [];
        if (!Array.isArray(list)) return false;
        var match = list.find(function (x) { return x && (x.id === target || x.reservationNumber === target); });
        if (match) { foundRes = match; return true; }
        return false;
      });
    }
    if (!foundRes) return null;

    var probCache = getCachedData('getProblems', {}, true);
    var relProblems = (probCache && Array.isArray(probCache.items))
      ? probCache.items.filter(function (p) { return p.reservationId === foundRes.id; })
      : [];

    var relFollowUps = [];
    var seenFu = {};
    [getCachedData('getTeamFollowUps', {}, true), getCachedData('getMyFollowUps', {}, true)].forEach(function (src) {
      var arr = src ? (src.items || src.followUps || []) : [];
      if (!Array.isArray(arr)) return;
      arr.forEach(function (f) {
        if (f && f.reservationId === foundRes.id && !seenFu[f.id]) {
          seenFu[f.id] = true;
          relFollowUps.push(f);
        }
      });
    });

    var synthesized = {
      reservation: Object.assign({}, foundRes, {
        statusHistory: (core && core.normalizeStatusHistory) ? core.normalizeStatusHistory(foundRes.statusHistory) : (foundRes.statusHistory || [])
      }),
      extensions: getCachedExtensionsForRes(ns, foundRes),
      assignments: (Array.isArray(foundRes.assignedEmployeeIds) ? foundRes.assignedEmployeeIds : []).map(function (eid, idx) {
        return {
          id: 'ASN_LOCAL_' + eid,
          reservationId: foundRes.id,
          reservationNumber: foundRes.reservationNumber,
          employeeId: eid,
          employeeName: (foundRes.assignedEmployeeNames && foundRes.assignedEmployeeNames[idx]) || eid,
          status: 'active'
        };
      }),
      followUps: relFollowUps,
      followUpHistory: [],
      problems: relProblems,
      problemUpdates: []
    };

    return { success: true, data: synthesized, isPartial: true, isStale: true };
  }

  async function warmLocalReservationsCache(opts) {
    if (!getToken()) return null;
    var ns = getCacheNamespace();
    await ensureHydrated(ns);
    if (inFlightWarm[ns] && !(opts && opts.force)) return inFlightWarm[ns];

    inFlightWarm[ns] = (async function () {
      try {
        if (!getTransportUrl()) {
          syncSandboxSnapshotToIdb(ns);
          return localMetaByNs[ns] || null;
        }
        var resp = await callApi('syncLocalCache', { forceRefresh: true });
        if (resp && resp.success && resp.data && Array.isArray(resp.data.reservations)) {
          if (Array.isArray(resp.data.extensions)) {
            setLocalExtensionsState(ns, resp.data.extensions);
          }
          setLocalReservationsState(ns, resp.data.reservations, true, {
            allReservationsHydrated: true,
            allowAgentViewAll: resp.data.allowAgentViewAll !== false,
            lastSyncAt: resp.data.syncedAt || new Date().toISOString()
          });
          localReservationsFreshInPage[ns] = true;
          if (Array.isArray(resp.data.followUps) && resp.data.followUps.length > 0 && !hasCached('getTeamFollowUps', {})) {
            primeCache('getTeamFollowUps', {}, { items: resp.data.followUps });
          }
          if (Array.isArray(resp.data.problems) && resp.data.problems.length > 0 && !hasCached('getProblems', {})) {
            primeCache('getProblems', {}, { items: resp.data.problems, total: resp.data.problems.length });
          }
        }
        return localMetaByNs[ns] || null;
      } catch (e) {
        return null;
      } finally {
        delete inFlightWarm[ns];
      }
    })();

    return inFlightWarm[ns];
  }

  function prefetchReservationDetails(reservationId) {
    var target = String(reservationId || '').trim();
    if (!target || !getToken()) return;
    var ns = getCacheNamespace();
    if (localDetailsByNs[ns] && localDetailsByNs[ns][target] && (Date.now() - (localDetailsByNs[ns][target].cachedAt || 0)) < 60000) {
      return;
    }
    if (hasCached('getReservationDetails', { reservationId: target })) return;
    callApi('getReservationDetails', { reservationId: target, silentRefresh: true }).catch(function () {});
  }

  function getLocalCacheStats() {
    var ns = getCacheNamespace();
    var resBucket = localReservationsByNs[ns];
    var custList = localCustomersByNs[ns] || [];
    var detMap = localDetailsByNs[ns] || {};
    return {
      reservationsCount: resBucket && Array.isArray(resBucket.list) ? resBucket.list.length : 0,
      customersCount: custList.length,
      detailsCount: Object.keys(detMap).length,
      meta: localMetaByNs[ns] || null
    };
  }

  function buildLocalLifecycleCounts(list, core, userContext) {
    var rows = Array.isArray(list) ? list : [];
    var u = userContext || {};
    var restrictAgent = u.role === 'agent' && u.allowAgentViewAll === false &&
      !(u.user && core && core.canUserPerform && core.canUserPerform(u.user, 'view_all_reservations'));
    var scoped = [];
    var allCount = 0;
    var activeCnt = 0;
    var createdCnt = 0;
    var cancelledCnt = 0;
    var rejectedCnt = 0;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (!r || typeof r !== 'object' || r.deletedAt) continue;
      if (restrictAgent) {
        var assigned = Array.isArray(r.assignedEmployeeIds) ? r.assignedEmployeeIds : [];
        if (assigned.indexOf(u.employeeId) === -1) continue;
      }
      allCount++;
      var isCreatedPend = core && core.isCreatedWorkflowPending ? core.isCreatedWorkflowPending(r) : false;
      if (isCreatedPend) {
        createdCnt++;
        continue;
      }
      var isCan = core && core.isCancelledStatus ? core.isCancelledStatus(r) : false;
      var isRej = core && core.isRejectedStatus ? core.isRejectedStatus(r) : false;
      var isInact = core && core.isInactiveReservation ? core.isInactiveReservation(r) : (isCan || isRej);
      scoped.push(r);
      if (isCan) cancelledCnt++;
      if (isRej) rejectedCnt++;
      if (!isInact) activeCnt++;
    }
    var todayCnt = (core && core.computeTodayMovementsSummary)
      ? Number((core.computeTodayMovementsSummary(scoped, Date.now(), { subFilter: 'all' }) || {}).totalCount || 0)
      : 0;
    var radarCnt = (core && core.computeExpiryRadarSummary)
      ? Number((core.computeExpiryRadarSummary(scoped, Date.now(), { subFilter: 'all', windowHours: 24, gracePastHours: 12 }) || {}).totalCount || 0)
      : 0;
    return {
      all: allCount,
      active: activeCnt,
      created: createdCnt,
      cancelled: cancelledCnt,
      rejected: rejectedCnt,
      today: todayCnt,
      radar: radarCnt
    };
  }

  function queryLocalReservationsFast(payload, userContext) {
    var ns = getCacheNamespace();
    var core = root.RGCrmCore;
    if (!core || !core.filterReservations) return null;

    var resBucket = localReservationsByNs[ns];
    if (!resBucket || !Array.isArray(resBucket.list) || resBucket.list.length === 0) return null;
    var meta = localMetaByNs[ns] || {};
    if (!meta.allReservationsHydrated) return null;
    if (getTransportUrl() && !localReservationsFreshInPage[ns]) return null;

    var ageMs = Date.now() - Number(resBucket.updatedAt || meta.updatedAt || 0);
    if (ageMs > SWR_STALE_MAX_MS * 2) return null;

    var p = Object.assign({}, payload || {}, {
      lifecycle: String(((payload || {}).lifecycle) || 'active')
    });
    var fuCache = getCachedData('getTeamFollowUps', {}, true) || getCachedData('getMyFollowUps', {}, true);
    var fuList = fuCache ? (fuCache.items || fuCache.followUps || []) : [];

    var companies = {};
    var branches = {};
    resBucket.list.forEach(function (r) {
      if (r.companyName) companies[r.companyName] = true;
      if (r.branchName) branches[r.branchName] = true;
    });

    var filtered = core.filterReservations(resBucket.list, fuList, p, userContext);
    var page = Math.max(1, Number(p.page || 1));
    var pageSize = Math.max(1, Number(p.pageSize || 25));
    var startIdx = (page - 1) * pageSize;
    var pagedLocal = filtered.slice(startIdx, startIdx + pageSize);
    if (userContext && userContext.user && core.redactReservationSensitiveFields) {
      pagedLocal = pagedLocal.map(function (r) {
        return core.redactReservationSensitiveFields(r, userContext.user);
      });
    }

    return {
      isStale: ageMs > 45000,
      response: {
        success: true,
        message: '',
        data: {
          items: pagedLocal,
          total: filtered.length,
          page: page,
          pageSize: pageSize,
          totalPages: Math.max(1, Math.ceil(filtered.length / pageSize)),
          facets: {
            companies: Object.keys(companies).sort(),
            branches: Object.keys(branches).sort()
          },
          lifecycleCounts: buildLocalLifecycleCounts(resBucket.list, core, userContext)
        },
        error: null
      }
    };
  }

  function queryLocalTodayAndRadarFast(payload, userContext) {
    var ns = getCacheNamespace();
    var core = root.RGCrmCore;
    if (!core || !core.computeTodayMovementsSummary || !core.computeExpiryRadarSummary) return null;

    var resBucket = localReservationsByNs[ns];
    if (!resBucket || !Array.isArray(resBucket.list) || resBucket.list.length === 0) return null;
    var meta = localMetaByNs[ns] || {};
    if (!meta.allReservationsHydrated) return null;
    if (getTransportUrl() && !localReservationsFreshInPage[ns]) return null;

    var ageMs = Date.now() - Number(resBucket.updatedAt || meta.updatedAt || 0);
    if (ageMs > SWR_STALE_MAX_MS * 2) return null;

    var p = payload || {};
    var u = userContext || {};
    var restrictAgent = u.role === 'agent' && u.allowAgentViewAll === false &&
      !(u.user && core.canUserPerform && core.canUserPerform(u.user, 'view_all_reservations'));
    var candidates = resBucket.list.filter(function (r) {
      if (!r) return false;
      if (restrictAgent) {
        return Array.isArray(r.assignedEmployeeIds) && r.assignedEmployeeIds.indexOf(u.employeeId) !== -1;
      }
      return true;
    });
    var todayStr = /^\d{4}-\d{2}-\d{2}$/.test(String(p.todayDate || ''))
      ? String(p.todayDate)
      : (core.getRiyadhDateString ? core.getRiyadhDateString() : todayIso(0));
    var nowMs = (typeof p.nowMs === 'number' && isFinite(p.nowMs)) ? p.nowMs : Date.now();
    var todaySummary = core.computeTodayMovementsSummary(candidates, nowMs, {
      todayDate: todayStr,
      subFilter: 'all'
    });
    var radarSummary = core.computeExpiryRadarSummary(candidates, nowMs, {
      subFilter: 'all',
      windowHours: 24,
      gracePastHours: 12
    });
    var counts = {
      todayTotal: Number(todaySummary.totalCount || 0),
      pickupCount: Number(todaySummary.pickupCount || 0),
      returnCount: Number(todaySummary.returnCount || 0),
      pendingPickupCount: Number(todaySummary.pendingPickupCount || 0),
      pendingReturnCount: Number(todaySummary.pendingReturnCount || 0),
      overdueTodayCount: Number(todaySummary.overdueCount || 0),
      radarTotal: Number(radarSummary.totalCount || 0),
      upcoming24hCount: Number(radarSummary.upcoming24hCount || 0),
      critical6hCount: Number(radarSummary.critical6hCount || 0),
      soon24hCount: Number(radarSummary.soon24hCount || 0),
      expiredUnclosedCount: Number(radarSummary.expiredUnclosedCount || 0),
      extendedInRadarCount: Number(radarSummary.extendedInRadarCount || 0)
    };
    return {
      isStale: ageMs > 45000,
      response: {
        success: true,
        message: '',
        data: {
          todayDate: todayStr,
          serverTime: new Date().toISOString(),
          counts: counts,
          todaySummary: todaySummary,
          radarSummary: radarSummary,
          items: candidates
        },
        error: null
      }
    };
  }

  function emitOptimisticMutationEvent(action, detail) {
    try {
      if (typeof document !== 'undefined' && typeof document.dispatchEvent === 'function') {
        var core = root.RGCrmCore;
        var scopes = (core && core.getCacheInvalidationScopes) ? core.getCacheInvalidationScopes(action) : [];
        document.dispatchEvent(new CustomEvent('rg:optimisticmutation', {
          detail: Object.assign({
            action: action,
            scopes: scopes,
            at: Date.now()
          }, detail || {})
        }));
      }
    } catch (_e) {}
  }

  function patchTodayRadarCaches(resUpdaterFn) {
    var core = root.RGCrmCore;
    if (typeof resUpdaterFn !== 'function') return;
    patchCachedScopes(['todayRadar'], function (data, actName) {
      if (actName !== 'getTodayAndRadar' || !data || !Array.isArray(data.items)) return undefined;
      var nextItems = data.items.map(resUpdaterFn);
      if (core && core.computeTodayMovementsSummary && core.computeExpiryRadarSummary) {
        var nowMs = Date.now();
        var todayStr = data.todayDate || (core.getRiyadhDateString ? core.getRiyadhDateString() : todayIso(0));
        var tSum = core.computeTodayMovementsSummary(nextItems, nowMs, { todayDate: todayStr, subFilter: 'all' });
        var rSum = core.computeExpiryRadarSummary(nextItems, nowMs, { subFilter: 'all', windowHours: 24, gracePastHours: 12 });
        var counts = {
          todayTotal: Number(tSum.totalCount || 0),
          pickupCount: Number(tSum.pickupCount || 0),
          returnCount: Number(tSum.returnCount || 0),
          pendingPickupCount: Number(tSum.pendingPickupCount || 0),
          pendingReturnCount: Number(tSum.pendingReturnCount || 0),
          overdueTodayCount: Number(tSum.overdueCount || 0),
          radarTotal: Number(rSum.totalCount || 0),
          upcoming24hCount: Number(rSum.upcoming24hCount || 0),
          critical6hCount: Number(rSum.critical6hCount || 0),
          soon24hCount: Number(rSum.soon24hCount || 0),
          expiredUnclosedCount: Number(rSum.expiredUnclosedCount || 0),
          extendedInRadarCount: Number(rSum.extendedInRadarCount || 0)
        };
        return Object.assign({}, data, {
          items: nextItems,
          todaySummary: tSum,
          radarSummary: rSum,
          counts: counts
        });
      }
      return Object.assign({}, data, { items: nextItems });
    });
  }

  function applyOptimisticMutation(action, payload, actor) {
    var p = payload || {};
    var core = root.RGCrmCore;
    var actUser = actor || (root.RGAuth && root.RGAuth.getUser()) || { id: '', name: 'الموظف' };
    var empCache = getCachedData('getEmployees', {}, true);
    var allEmployees = (empCache && Array.isArray(empCache.items)) ? empCache.items : [];
    var nowIso = new Date().toISOString();
    captureOptimisticSnapshot(action);

    if (action === 'claimReservation' || action === 'unclaimReservation') {
      var resIdClaim = String(p.reservationId || '').trim();
      if (!resIdClaim || !core) return;
      var applyAssignFn = function (rec) {
        if (!rec || rec.id !== resIdClaim) return rec;
        var res = action === 'claimReservation'
          ? core.claimReservationRecord(rec, actUser)
          : core.unclaimReservationRecord(rec, actUser.id);
        return Object.assign({}, rec, {
          assignedEmployeeIds: res.assignedEmployeeIds,
          assignedEmployeeNames: res.assignedEmployeeNames
        });
      };
      var nsClaim = getCacheNamespace();
      if (localReservationsByNs[nsClaim] && localReservationsByNs[nsClaim].byId[resIdClaim]) {
        setLocalReservationsState(nsClaim, [applyAssignFn(localReservationsByNs[nsClaim].byId[resIdClaim])], false);
      }
      if (localDetailsByNs[nsClaim] && localDetailsByNs[nsClaim][resIdClaim] && localDetailsByNs[nsClaim][resIdClaim].reservation) {
        setLocalDetailState(nsClaim, Object.assign({}, localDetailsByNs[nsClaim][resIdClaim], {
          reservation: applyAssignFn(localDetailsByNs[nsClaim][resIdClaim].reservation)
        }));
      }
      patchCachedScopes(['reservations', 'followUps'], function (data, actName, entryKey) {
        if (actName === 'getReservations' && Array.isArray(data.items)) {
          var hitClaim = (localReservationsByNs[nsClaim] && localReservationsByNs[nsClaim].byId[resIdClaim]) ||
            data.items.find(function (x) { return x && x.id === resIdClaim; });
          var changedArrClaim = hitClaim ? [applyAssignFn(hitClaim)] : [];
          return changedArrClaim.length
            ? patchReservationCachedQuery(data, entryKey, changedArrClaim, [])
            : Object.assign({}, data, { items: data.items.map(applyAssignFn) });
        }
        if (actName === 'getReservationDetails' && data.reservation && data.reservation.id === resIdClaim) {
          return Object.assign({}, data, { reservation: applyAssignFn(data.reservation) });
        }
        if (actName === 'getMyFollowUps' && Array.isArray(data.assignedReservations)) {
          var nextAssigned = data.assignedReservations.slice();
          if (action === 'unclaimReservation') {
            nextAssigned = nextAssigned.filter(function (r) { return r.id !== resIdClaim; });
          } else if (!nextAssigned.some(function (r) { return r.id === resIdClaim; })) {
            var foundRes = (localReservationsByNs[nsClaim] && localReservationsByNs[nsClaim].byId[resIdClaim]) || null;
            if (!foundRes) {
              Object.keys(apiResponseCache).some(function (k) {
                var e = apiResponseCache[k];
                if (e && e.response && e.response.data && Array.isArray(e.response.data.items)) {
                  foundRes = e.response.data.items.find(function (x) { return x.id === resIdClaim; });
                  return Boolean(foundRes);
                }
                return false;
              });
            }
            if (foundRes) nextAssigned.unshift(applyAssignFn(foundRes));
          }
          return Object.assign({}, data, { assignedReservations: nextAssigned });
        }
        return undefined;
      });
      patchTodayRadarCaches(applyAssignFn);
      emitOptimisticMutationEvent(action, { reservationId: resIdClaim });
      return;
    }

    if (action === 'quickUpdateReservationStatus' || action === 'addFollowUp') {
      var resIdFu = String(p.reservationId || '').trim();
      var nextSt = String(p.status || '').trim();
      if (!resIdFu || (nextSt && core && typeof core.isManualBlockedWorkflowStatus === 'function' && core.isManualBlockedWorkflowStatus(nextSt))) {
        return;
      }
      var actionText = action === 'quickUpdateReservationStatus'
        ? ('تحديث سريع للحالة إلى: ' + nextSt)
        : String(p.action || '').trim();
      var noteText = String(p.note !== undefined ? p.note : (p.notes || '')).trim();
      var lastTxt = action === 'quickUpdateReservationStatus'
        ? (noteText ? (actionText + ' — ' + noteText) : actionText)
        : (actionText + (noteText ? (' — ' + noteText) : ''));

      var patchResStatus = function (rec) {
        if (!rec || rec.id !== resIdFu) return rec;
        var nextHistory = (core && core.appendStatusStageEntry)
          ? core.appendStatusStageEntry(rec.statusHistory || [], {
              source: action === 'quickUpdateReservationStatus' ? 'quick_status' : 'followup',
              previousStatus: rec.internalStatus || '',
              newStatus: nextSt || rec.internalStatus,
              changedAt: nowIso,
              changedById: actUser.id,
              changedByName: actUser.name,
              note: lastTxt
            })
          : (rec.statusHistory || []);
        return Object.assign({}, rec, {
          internalStatus: nextSt || rec.internalStatus,
          lastUpdateText: lastTxt || rec.lastUpdateText,
          lastUpdatedById: actUser.id || rec.lastUpdatedById,
          lastUpdatedByName: actUser.name || rec.lastUpdatedByName,
          lastUpdatedAt: nowIso,
          statusHistory: nextHistory,
          isFollowed: true
        });
      };
      var nsOptFu = getCacheNamespace();
      if (localDetailsByNs[nsOptFu] && localDetailsByNs[nsOptFu][resIdFu]) {
        var prevDetOpt = localDetailsByNs[nsOptFu][resIdFu];
        var nextDetOpt = Object.assign({}, prevDetOpt, {
          reservation: patchResStatus(prevDetOpt.reservation),
          followUps: [{
            id: 'FU_OPT_' + Date.now(),
            reservationId: resIdFu,
            reservationNumber: prevDetOpt.reservation.reservationNumber,
            customerName: prevDetOpt.reservation.customerName,
            employeeId: actUser.id,
            employeeName: actUser.name,
            status: nextSt,
            action: actionText,
            notes: noteText,
            followUpDate: nowIso.substring(0, 10),
            followUpTime: new Date().toTimeString().substring(0, 8),
            createdAt: nowIso
          }].concat(prevDetOpt.followUps || [])
        });
        setLocalDetailState(nsOptFu, nextDetOpt);
      } else if (localReservationsByNs[nsOptFu] && localReservationsByNs[nsOptFu].byId[resIdFu]) {
        setLocalReservationsState(nsOptFu, [patchResStatus(localReservationsByNs[nsOptFu].byId[resIdFu])], false);
      }
      patchCachedScopes(['reservations', 'followUps'], function (data, actName, entryKey) {
        if (actName === 'getReservations' && Array.isArray(data.items)) {
          var hitFu = (localReservationsByNs[nsOptFu] && localReservationsByNs[nsOptFu].byId[resIdFu]) ||
            data.items.find(function (x) { return x && x.id === resIdFu; });
          return hitFu
            ? patchReservationCachedQuery(data, entryKey, [patchResStatus(hitFu)], [])
            : Object.assign({}, data, { items: data.items.map(patchResStatus) });
        }
        if (actName === 'getReservationDetails' && data.reservation && data.reservation.id === resIdFu) {
          var newFuObj = {
            id: 'FU_OPT_' + Date.now(),
            reservationId: resIdFu,
            reservationNumber: data.reservation.reservationNumber,
            customerName: data.reservation.customerName,
            employeeId: actUser.id,
            employeeName: actUser.name,
            status: nextSt,
            action: actionText,
            notes: noteText,
            followUpDate: nowIso.substring(0, 10),
            followUpTime: new Date().toTimeString().substring(0, 8),
            createdAt: nowIso
          };
          return Object.assign({}, data, {
            reservation: patchResStatus(data.reservation),
            followUps: [newFuObj].concat(data.followUps || [])
          });
        }
        if (actName === 'getMyFollowUps' && Array.isArray(data.assignedReservations)) {
          return Object.assign({}, data, {
            assignedReservations: data.assignedReservations.map(patchResStatus)
          });
        }
        return undefined;
      });
      patchTodayRadarCaches(patchResStatus);
      emitOptimisticMutationEvent(action, { reservationId: resIdFu });
      return;
    }

    if (action === 'saveReservationPinnedNote') {
      var resIdPin = String(p.reservationId || '').trim();
      var notePin = String(p.note || '').trim();
      if (!resIdPin) return;
      var patchPinned = function (rec) {
        if (!rec || rec.id !== resIdPin) return rec;
        return Object.assign({}, rec, {
          pinnedNote: notePin,
          pinnedNoteById: notePin ? (actUser.id || '') : '',
          pinnedNoteByName: notePin ? (actUser.name || '') : '',
          pinnedNoteUpdatedAt: notePin ? nowIso : ''
        });
      };
      var nsPin = getCacheNamespace();
      if (localReservationsByNs[nsPin] && localReservationsByNs[nsPin].byId[resIdPin]) {
        setLocalReservationsState(nsPin, [patchPinned(localReservationsByNs[nsPin].byId[resIdPin])], false);
      }
      if (localDetailsByNs[nsPin] && localDetailsByNs[nsPin][resIdPin] && localDetailsByNs[nsPin][resIdPin].reservation) {
        setLocalDetailState(nsPin, Object.assign({}, localDetailsByNs[nsPin][resIdPin], {
          reservation: patchPinned(localDetailsByNs[nsPin][resIdPin].reservation)
        }));
      }
      patchCachedScopes(['reservations', 'followUps'], function (data, actName) {
        if (actName === 'getReservations' && Array.isArray(data.items)) {
          return Object.assign({}, data, { items: data.items.map(patchPinned) });
        }
        if (actName === 'getReservationDetails' && data.reservation && data.reservation.id === resIdPin) {
          return Object.assign({}, data, { reservation: patchPinned(data.reservation) });
        }
        if (actName === 'getMyFollowUps' && Array.isArray(data.assignedReservations)) {
          return Object.assign({}, data, { assignedReservations: data.assignedReservations.map(patchPinned) });
        }
        return undefined;
      });
      patchTodayRadarCaches(patchPinned);
      emitOptimisticMutationEvent(action, { reservationId: resIdPin });
      return;
    }

    if (action === 'recordNoAnswerFollowUp') {
      var resIdNa = String(p.reservationId || '').trim();
      var noteNa = String(p.note || p.notes || '').trim();
      if (!resIdNa) return;
      var patchNa = function (rec) {
        if (!rec || rec.id !== resIdNa) return rec;
        var nextCnt = Math.max(0, Math.floor(Number(rec.noAnswerCount || 0))) + 1;
        var actionTxt = (core && core.buildNoAnswerActionText)
          ? core.buildNoAnswerActionText(nextCnt, 'ar')
          : ('محاولة اتصال — لم يرد (المحاولة #' + nextCnt + ')');
        var lastTxt = noteNa ? (actionTxt + ' — ' + noteNa) : actionTxt;
        return Object.assign({}, rec, {
          noAnswerCount: nextCnt,
          lastUpdateText: lastTxt,
          lastUpdatedById: actUser.id || rec.lastUpdatedById,
          lastUpdatedByName: actUser.name || rec.lastUpdatedByName,
          lastUpdatedAt: nowIso,
          isFollowed: true
        });
      };
      var nsNa = getCacheNamespace();
      if (localReservationsByNs[nsNa] && localReservationsByNs[nsNa].byId[resIdNa]) {
        setLocalReservationsState(nsNa, [patchNa(localReservationsByNs[nsNa].byId[resIdNa])], false);
      }
      if (localDetailsByNs[nsNa] && localDetailsByNs[nsNa][resIdNa] && localDetailsByNs[nsNa][resIdNa].reservation) {
        var curNaDet = localDetailsByNs[nsNa][resIdNa];
        var nextResNa = patchNa(curNaDet.reservation);
        var actTxtDet = (core && core.buildNoAnswerActionText)
          ? core.buildNoAnswerActionText(nextResNa.noAnswerCount, 'ar')
          : ('محاولة اتصال — لم يرد (المحاولة #' + nextResNa.noAnswerCount + ')');
        setLocalDetailState(nsNa, Object.assign({}, curNaDet, {
          reservation: nextResNa,
          followUps: [{
            id: 'FU_OPT_' + Date.now(),
            reservationId: resIdNa,
            reservationNumber: curNaDet.reservation.reservationNumber,
            customerName: curNaDet.reservation.customerName,
            employeeId: actUser.id,
            employeeName: actUser.name,
            status: curNaDet.reservation.internalStatus || 'تم الإنشاء',
            action: actTxtDet,
            notes: noteNa,
            followUpDate: toRiyadhParts(nowIso).date,
            followUpTime: toRiyadhParts(nowIso).time,
            createdAt: nowIso
          }].concat(curNaDet.followUps || [])
        }));
      }
      patchCachedScopes(['reservations', 'followUps'], function (data, actName, entryKey) {
        if (actName === 'getReservations' && Array.isArray(data.items)) {
          var hitNa = (localReservationsByNs[nsNa] && localReservationsByNs[nsNa].byId[resIdNa]) ||
            data.items.find(function (x) { return x && x.id === resIdNa; });
          return hitNa
            ? patchReservationCachedQuery(data, entryKey, [patchNa(hitNa)], [])
            : Object.assign({}, data, { items: data.items.map(patchNa) });
        }
        if (actName === 'getReservationDetails' && data.reservation && data.reservation.id === resIdNa) {
          var nextRNa = patchNa(data.reservation);
          var actTxtC = (core && core.buildNoAnswerActionText)
            ? core.buildNoAnswerActionText(nextRNa.noAnswerCount, 'ar')
            : ('محاولة اتصال — لم يرد (المحاولة #' + nextRNa.noAnswerCount + ')');
          return Object.assign({}, data, {
            reservation: nextRNa,
            followUps: [{
              id: 'FU_OPT_' + Date.now(),
              reservationId: resIdNa,
              reservationNumber: data.reservation.reservationNumber,
              customerName: data.reservation.customerName,
              employeeId: actUser.id,
              employeeName: actUser.name,
              status: data.reservation.internalStatus || 'تم الإنشاء',
              action: actTxtC,
              notes: noteNa,
              followUpDate: toRiyadhParts(nowIso).date,
              followUpTime: toRiyadhParts(nowIso).time,
              createdAt: nowIso
            }].concat(data.followUps || [])
          });
        }
        if (actName === 'getMyFollowUps' && Array.isArray(data.assignedReservations)) {
          return Object.assign({}, data, { assignedReservations: data.assignedReservations.map(patchNa) });
        }
        return undefined;
      });
      patchTodayRadarCaches(patchNa);
      emitOptimisticMutationEvent(action, { reservationId: resIdNa });
      return;
    }

    if (action === 'updateProblem') {
      var prbId = String(p.problemId || '').trim();
      if (!prbId || !core) return;
      var affectedResId = '';
      var stillOpenOnRes = null;

      patchCachedScopes(['problems', 'reservations'], function (data, actName, entryKey) {
        if (actName === 'getProblems' && Array.isArray(data.items)) {
          var matchedPrbItem = data.items.find(function (item) { return item && item.id === prbId; }) || findCachedProblem(prbId);
          if (matchedPrbItem) {
            affectedResId = matchedPrbItem.reservationId || affectedResId;
            var patchedPrb = core.applyOptimisticProblemPatch(matchedPrbItem, p, actUser, allEmployees);
            stillOpenOnRes = !core.isProblemClosedStatus(patchedPrb.status);
            return patchProblemCachedQuery(data, entryKey, [patchedPrb], []);
          }
          return undefined;
        }
        if (actName === 'getProblemDetails' && data.problem && data.problem.id === prbId) {
          affectedResId = data.problem.reservationId || affectedResId;
          return Object.assign({}, data, {
            problem: core.applyOptimisticProblemPatch(data.problem, p, actUser, allEmployees)
          });
        }
        if (actName === 'getReservationDetails' && Array.isArray(data.problems)) {
          var touched = false;
          var nextPrbs = data.problems.map(function (it) {
            if (it.id !== prbId) return it;
            touched = true;
            affectedResId = it.reservationId || (data.reservation && data.reservation.id) || affectedResId;
            return core.applyOptimisticProblemPatch(it, p, actUser, allEmployees);
          });
          if (!touched) return undefined;
          var isResOpen = nextPrbs.some(function (it) { return !core.isProblemClosedStatus(it.status); });
          stillOpenOnRes = isResOpen;
          var patchedItem = nextPrbs.find(function (it) { return it.id === prbId; });
          var newUpdateEntry = (patchedItem && patchedItem.updates && patchedItem.updates[0]) ? [patchedItem.updates[0]] : [];
          return Object.assign({}, data, {
            problems: nextPrbs,
            problemUpdates: newUpdateEntry.concat(data.problemUpdates || []),
            reservation: data.reservation ? Object.assign({}, data.reservation, { hasProblem: isResOpen }) : data.reservation
          });
        }
        return undefined;
      });

      if (affectedResId && stillOpenOnRes !== null) {
        var nsPrbUpd = getCacheNamespace();
        var updatedHasPrbRes = null;
        if (localReservationsByNs[nsPrbUpd] && localReservationsByNs[nsPrbUpd].byId[affectedResId]) {
          updatedHasPrbRes = Object.assign({}, localReservationsByNs[nsPrbUpd].byId[affectedResId], { hasProblem: Boolean(stillOpenOnRes) });
          setLocalReservationsState(nsPrbUpd, [updatedHasPrbRes], false);
        }
        if (localDetailsByNs[nsPrbUpd] && localDetailsByNs[nsPrbUpd][affectedResId]) {
          var detP = localDetailsByNs[nsPrbUpd][affectedResId];
          var detPrbs = (detP.problems || []).map(function (it) {
            return it.id === prbId ? core.applyOptimisticProblemPatch(it, p, actUser, allEmployees) : it;
          });
          setLocalDetailState(nsPrbUpd, Object.assign({}, detP, {
            problems: detPrbs,
            reservation: detP.reservation ? Object.assign({}, detP.reservation, { hasProblem: Boolean(stillOpenOnRes) }) : detP.reservation
          }));
        }
        patchCachedScopes(['reservations'], function (data, actName, entryKey) {
          if (actName === 'getReservations' && Array.isArray(data.items)) {
            var baseTarget = updatedHasPrbRes || data.items.find(function (r) { return r && r.id === affectedResId; });
            if (baseTarget) {
              return patchReservationCachedQuery(data, entryKey, [Object.assign({}, baseTarget, { hasProblem: Boolean(stillOpenOnRes) })], []);
            }
          }
          return undefined;
        });
        patchTodayRadarCaches(function (r) {
          return r && r.id === affectedResId ? Object.assign({}, r, { hasProblem: Boolean(stillOpenOnRes) }) : r;
        });
      }
      emitOptimisticMutationEvent(action, { problemId: prbId, reservationId: affectedResId });
      return;
    }

    if (action === 'deleteProblem') {
      var delPrbId = String(p.problemId || p.id || '').trim();
      if (!delPrbId || !core) return;
      var delAffectedResId = String(p.reservationId || '').trim();
      var delStillOpenOnRes = null;

      patchCachedScopes(['problems', 'reservations'], function (data, actName, entryKey) {
        if (actName === 'getProblems' && Array.isArray(data.items)) {
          var matchedDelPrb = data.items.find(function (item) { return item && item.id === delPrbId; });
          if (matchedDelPrb && matchedDelPrb.reservationId) {
            delAffectedResId = delAffectedResId || matchedDelPrb.reservationId;
          }
          if (delAffectedResId && delStillOpenOnRes === null) {
            var remainingForRes = data.items.filter(function (it) {
              return it && it.id !== delPrbId && it.reservationId === delAffectedResId;
            });
            delStillOpenOnRes = remainingForRes.some(function (it) { return !core.isProblemClosedStatus(it.status); });
          }
          return patchProblemCachedQuery(data, entryKey, [], [], [delPrbId]);
        }
        if (actName === 'getProblemDetails' && data.problem && data.problem.id === delPrbId) {
          delAffectedResId = delAffectedResId || data.problem.reservationId || '';
          return { __rgDeleteCacheEntry: true };
        }
        if (actName === 'getReservationDetails' && Array.isArray(data.problems)) {
          var hadTarget = data.problems.some(function (it) { return it && it.id === delPrbId; });
          if (!hadTarget) return undefined;
          delAffectedResId = delAffectedResId || (data.reservation && data.reservation.id) || '';
          var filteredPrbs = data.problems.filter(function (it) { return it && it.id !== delPrbId; });
          var resStillOpen = filteredPrbs.some(function (it) { return !core.isProblemClosedStatus(it.status); });
          delStillOpenOnRes = resStillOpen;
          return Object.assign({}, data, {
            problems: filteredPrbs,
            problemUpdates: Array.isArray(data.problemUpdates)
              ? data.problemUpdates.filter(function (u) { return u && u.problemId !== delPrbId; })
              : data.problemUpdates,
            reservation: data.reservation ? Object.assign({}, data.reservation, { hasProblem: resStillOpen }) : data.reservation
          });
        }
        return undefined;
      });

      if (delAffectedResId) {
        var nsPrbDel = getCacheNamespace();
        if (localDetailsByNs[nsPrbDel] && localDetailsByNs[nsPrbDel][delAffectedResId]) {
          var detDel = localDetailsByNs[nsPrbDel][delAffectedResId];
          var detDelPrbs = (detDel.problems || []).filter(function (it) { return it && it.id !== delPrbId; });
          if (delStillOpenOnRes === null) {
            delStillOpenOnRes = detDelPrbs.some(function (it) { return !core.isProblemClosedStatus(it.status); });
          }
          setLocalDetailState(nsPrbDel, Object.assign({}, detDel, {
            problems: detDelPrbs,
            problemUpdates: Array.isArray(detDel.problemUpdates)
              ? detDel.problemUpdates.filter(function (u) { return u && u.problemId !== delPrbId; })
              : detDel.problemUpdates,
            reservation: detDel.reservation ? Object.assign({}, detDel.reservation, { hasProblem: Boolean(delStillOpenOnRes) }) : detDel.reservation
          }));
        }
        if (delStillOpenOnRes !== null) {
          var updatedDelPrbRes = null;
          if (localReservationsByNs[nsPrbDel] && localReservationsByNs[nsPrbDel].byId[delAffectedResId]) {
            updatedDelPrbRes = Object.assign({}, localReservationsByNs[nsPrbDel].byId[delAffectedResId], { hasProblem: Boolean(delStillOpenOnRes) });
            setLocalReservationsState(nsPrbDel, [updatedDelPrbRes], false);
          }
          patchCachedScopes(['reservations'], function (data, actName, entryKey) {
            if (actName === 'getReservations' && Array.isArray(data.items)) {
              var baseDelTarget = updatedDelPrbRes || data.items.find(function (r) { return r && r.id === delAffectedResId; });
              if (baseDelTarget) {
                return patchReservationCachedQuery(data, entryKey, [Object.assign({}, baseDelTarget, { hasProblem: Boolean(delStillOpenOnRes) })], []);
              }
            }
            return undefined;
          });
          patchTodayRadarCaches(function (r) {
            return r && r.id === delAffectedResId ? Object.assign({}, r, { hasProblem: Boolean(delStillOpenOnRes) }) : r;
          });
        }
      }

      emitOptimisticMutationEvent(action, { problemId: delPrbId, reservationId: delAffectedResId });
      return;
    }

    if (action === 'createProblem') {
      var resIdPrb = String(p.reservationId || '').trim();
      var optPrb = p._optimisticProblem || {
        id: 'PRB_OPT_' + Date.now(),
        problemNumber: 'PRB-' + String(Date.now()).slice(-6),
        reservationId: resIdPrb,
        reservationNumber: p.reservationNumber || '',
        customerName: p.customerName || '',
        createdById: actUser.id,
        createdByName: actUser.name,
        assignedEmployeeIds: Array.isArray(p.assignedEmployeeIds) && p.assignedEmployeeIds.length ? p.assignedEmployeeIds : [actUser.id],
        assignedEmployeeNames: [],
        description: String(p.description || '').trim(),
        priority: p.priority || 'متوسط',
        status: 'جديدة',
        createdAt: nowIso,
        updatedAt: nowIso,
        updates: []
      };
      var nsPrbNew = getCacheNamespace();
      if (localReservationsByNs[nsPrbNew] && localReservationsByNs[nsPrbNew].byId[resIdPrb]) {
        var baseR = localReservationsByNs[nsPrbNew].byId[resIdPrb];
        setLocalReservationsState(nsPrbNew, [Object.assign({}, baseR, {
          hasProblem: true,
          priority: optPrb.priority === 'مرتفع' ? 'مرتفع' : baseR.priority
        })], false);
      }
      if (localDetailsByNs[nsPrbNew] && localDetailsByNs[nsPrbNew][resIdPrb]) {
        var detNew = localDetailsByNs[nsPrbNew][resIdPrb];
        setLocalDetailState(nsPrbNew, Object.assign({}, detNew, {
          reservation: detNew.reservation ? Object.assign({}, detNew.reservation, {
            hasProblem: true,
            priority: optPrb.priority === 'مرتفع' ? 'مرتفع' : detNew.reservation.priority
          }) : detNew.reservation,
          problems: [optPrb].concat(detNew.problems || [])
        }));
      }
      patchCachedScopes(['reservations', 'problems'], function (data, actName, entryKey) {
        if (actName === 'getReservations' && Array.isArray(data.items)) {
          var hitNewPrb = (localReservationsByNs[nsPrbNew] && localReservationsByNs[nsPrbNew].byId[resIdPrb]) ||
            data.items.find(function (r) { return r && r.id === resIdPrb; });
          if (hitNewPrb) {
            return patchReservationCachedQuery(data, entryKey, [Object.assign({}, hitNewPrb, {
              hasProblem: true,
              priority: optPrb.priority === 'مرتفع' ? 'مرتفع' : hitNewPrb.priority
            })], []);
          }
          return undefined;
        }
        if (actName === 'getProblems' && Array.isArray(data.items)) {
          return patchProblemCachedQuery(data, entryKey, [optPrb], []);
        }
        if (actName === 'getReservationDetails' && data.reservation && data.reservation.id === resIdPrb) {
          return Object.assign({}, data, {
            reservation: Object.assign({}, data.reservation, {
              hasProblem: true,
              priority: optPrb.priority === 'مرتفع' ? 'مرتفع' : data.reservation.priority
            }),
            problems: [optPrb].concat(data.problems || [])
          });
        }
        return undefined;
      });
      patchTodayRadarCaches(function (r) {
        if (!r || r.id !== resIdPrb) return r;
        return Object.assign({}, r, {
          hasProblem: true,
          priority: optPrb.priority === 'مرتفع' ? 'مرتفع' : r.priority
        });
      });
      emitOptimisticMutationEvent(action, { reservationId: resIdPrb });
      return;
    }

    if (action === 'updateReservationDetails') {
      var resIdDet = String(p.reservationId || '').trim();
      if (!resIdDet) return;
      var patchDet = function (rec) {
        if (!rec || rec.id !== resIdDet) return rec;
        var nextStatusVal = (p.internalStatus !== undefined && p.internalStatus !== '') ? String(p.internalStatus) : rec.internalStatus;
        var nextHist = rec.statusHistory || [];
        if (nextStatusVal && nextStatusVal !== rec.internalStatus && core && core.appendStatusStageEntry) {
          nextHist = core.appendStatusStageEntry(nextHist, {
            source: 'supervisor_edit',
            previousStatus: rec.internalStatus,
            newStatus: nextStatusVal,
            changedAt: nowIso,
            changedById: actUser.id,
            changedByName: actUser.name,
            note: p.lastUpdateText !== undefined ? String(p.lastUpdateText) : 'تحديث الحالة'
          });
        }
        var out = Object.assign({}, rec, {
          lastUpdatedById: actUser.id || rec.lastUpdatedById,
          lastUpdatedByName: actUser.name || rec.lastUpdatedByName,
          lastUpdatedAt: nowIso,
          statusHistory: nextHist
        });
        var strFields = [
          'customerName', 'customerPhone', 'customerEmail', 'customerIdNumber',
          'companyName', 'branchName', 'deliverBranchName',
          'carName', 'carCategory', 'plateNumber',
          'startDate', 'startTime', 'endDate', 'endTime',
          'extendedUntilDate', 'extendedUntilTime',
          'pickupTypeAr', 'returnTypeAr',
          'paymentMethod', 'paymentStatus',
          'internalStatus', 'priority', 'notes', 'lastUpdateText'
        ];
        strFields.forEach(function (fk) {
          if (p[fk] !== undefined) out[fk] = String(p[fk]);
        });
        var numFields = ['daysCount', 'extendedDaysCount', 'totalDaysCount', 'extensionsCount', 'baseAmount', 'extensionsAmount', 'totalAmount'];
        numFields.forEach(function (nf) {
          if (p[nf] !== undefined && p[nf] !== '') {
            var parsedN = Number(p[nf]);
            if (!isNaN(parsedN)) out[nf] = parsedN;
          }
        });
        if (out.extensionsCount > 0 || out.extendedDaysCount > 0) out.hasExtensions = true;
        return out;
      };
      var nsDet = getCacheNamespace();
      if (localReservationsByNs[nsDet] && localReservationsByNs[nsDet].byId[resIdDet]) {
        setLocalReservationsState(nsDet, [patchDet(localReservationsByNs[nsDet].byId[resIdDet])], false);
      }
      if (localDetailsByNs[nsDet] && localDetailsByNs[nsDet][resIdDet] && localDetailsByNs[nsDet][resIdDet].reservation) {
        setLocalDetailState(nsDet, Object.assign({}, localDetailsByNs[nsDet][resIdDet], {
          reservation: patchDet(localDetailsByNs[nsDet][resIdDet].reservation)
        }));
      }
      patchCachedScopes(['reservations', 'followUps'], function (data, actName, entryKey) {
        if (actName === 'getReservations' && Array.isArray(data.items)) {
          var hitDet = (localReservationsByNs[nsDet] && localReservationsByNs[nsDet].byId[resIdDet]) ||
            data.items.find(function (r) { return r && r.id === resIdDet; });
          return hitDet
            ? patchReservationCachedQuery(data, entryKey, [patchDet(hitDet)], [])
            : Object.assign({}, data, { items: data.items.map(patchDet) });
        }
        if (actName === 'getReservationDetails' && data.reservation && data.reservation.id === resIdDet) {
          return Object.assign({}, data, { reservation: patchDet(data.reservation) });
        }
        if (actName === 'getMyFollowUps' && Array.isArray(data.assignedReservations)) {
          return Object.assign({}, data, { assignedReservations: data.assignedReservations.map(patchDet) });
        }
        return undefined;
      });
      patchTodayRadarCaches(patchDet);
      emitOptimisticMutationEvent(action, { reservationId: resIdDet });
      return;
    }

    if (action === 'updateFollowUp') {
      var fuIdOpt = String(p.followUpId || '').trim();
      var resIdFuEdit = String(p.reservationId || '').trim();
      if (!fuIdOpt) return;
      var patchFuItem = function (f) {
        if (!f || f.id !== fuIdOpt) return f;
        var outF = Object.assign({}, f);
        if (p.status !== undefined && p.status !== '') outF.status = String(p.status);
        if (p.action !== undefined) outF.action = String(p.action);
        if (p.notes !== undefined) outF.notes = String(p.notes);
        return outF;
      };
      var nsFuEdit = getCacheNamespace();
      var patchResFromFu = function (rec) {
        if (!rec || (resIdFuEdit && rec.id !== resIdFuEdit)) return rec;
        var nextStF = p.status ? String(p.status) : rec.internalStatus;
        var lastTxtF = String(p.action || '') + (p.notes ? (' — ' + String(p.notes)) : '');
        return Object.assign({}, rec, {
          internalStatus: nextStF,
          lastUpdateText: lastTxtF || rec.lastUpdateText,
          lastUpdatedById: actUser.id || rec.lastUpdatedById,
          lastUpdatedByName: actUser.name || rec.lastUpdatedByName,
          lastUpdatedAt: nowIso
        });
      };
      if (resIdFuEdit && localReservationsByNs[nsFuEdit] && localReservationsByNs[nsFuEdit].byId[resIdFuEdit]) {
        setLocalReservationsState(nsFuEdit, [patchResFromFu(localReservationsByNs[nsFuEdit].byId[resIdFuEdit])], false);
      }
      if (resIdFuEdit && localDetailsByNs[nsFuEdit] && localDetailsByNs[nsFuEdit][resIdFuEdit]) {
        var detFuCur = localDetailsByNs[nsFuEdit][resIdFuEdit];
        setLocalDetailState(nsFuEdit, Object.assign({}, detFuCur, {
          reservation: detFuCur.reservation ? patchResFromFu(detFuCur.reservation) : detFuCur.reservation,
          followUps: Array.isArray(detFuCur.followUps) ? detFuCur.followUps.map(patchFuItem) : []
        }));
      }
      patchCachedScopes(['reservations', 'followUps'], function (data, actName, entryKey) {
        if (actName === 'getReservations' && resIdFuEdit && Array.isArray(data.items)) {
          var hitFuR = (localReservationsByNs[nsFuEdit] && localReservationsByNs[nsFuEdit].byId[resIdFuEdit]) ||
            data.items.find(function (r) { return r && r.id === resIdFuEdit; });
          return hitFuR
            ? patchReservationCachedQuery(data, entryKey, [patchResFromFu(hitFuR)], [])
            : Object.assign({}, data, { items: data.items.map(patchResFromFu) });
        }
        if (actName === 'getReservationDetails' && data.reservation && (!resIdFuEdit || data.reservation.id === resIdFuEdit)) {
          return Object.assign({}, data, {
            reservation: patchResFromFu(data.reservation),
            followUps: Array.isArray(data.followUps) ? data.followUps.map(patchFuItem) : data.followUps
          });
        }
        if (actName === 'getMyFollowUps') {
          return Object.assign({}, data, {
            followUps: Array.isArray(data.followUps) ? data.followUps.map(patchFuItem) : data.followUps,
            assignedReservations: (resIdFuEdit && Array.isArray(data.assignedReservations)) ? data.assignedReservations.map(patchResFromFu) : data.assignedReservations
          });
        }
        if (actName === 'getTeamFollowUps' && Array.isArray(data.items)) {
          var existingFu = data.items.find(function (f) { return f && f.id === fuIdOpt; });
          return existingFu
            ? patchFollowUpCachedQuery(data, entryKey, [patchFuItem(existingFu)], [])
            : undefined;
        }
        return undefined;
      });
      if (resIdFuEdit) patchTodayRadarCaches(patchResFromFu);
      emitOptimisticMutationEvent(action, { followUpId: fuIdOpt, reservationId: resIdFuEdit });
      return;
    }

    if (action === 'deleteFollowUp') {
      var delFuId = String(p.followUpId || p.id || '').trim();
      var delFuResId = String(p.reservationId || '').trim();
      if (!delFuId) return;
      var nsFuDel = getCacheNamespace();
      var remainingFollowUpCountOpt = null;
      var nextLatestFuOpt = null;

      if (delFuResId && localDetailsByNs[nsFuDel] && localDetailsByNs[nsFuDel][delFuResId]) {
        var detFuDelCur = localDetailsByNs[nsFuDel][delFuResId];
        var remDetFus = (Array.isArray(detFuDelCur.followUps) ? detFuDelCur.followUps : []).filter(function (f) {
          return f && f.id !== delFuId;
        });
        remainingFollowUpCountOpt = remDetFus.length;
        nextLatestFuOpt = remDetFus[0] || null;
        var nextDetRes = detFuDelCur.reservation ? Object.assign({}, detFuDelCur.reservation, {
          isFollowed: remDetFus.length > 0,
          lastUpdateText: nextLatestFuOpt ? (String(nextLatestFuOpt.action || '') + (nextLatestFuOpt.notes ? (' — ' + String(nextLatestFuOpt.notes)) : '')) : ''
        }) : detFuDelCur.reservation;
        setLocalDetailState(nsFuDel, Object.assign({}, detFuDelCur, {
          reservation: nextDetRes,
          followUps: remDetFus
        }));
      }

      patchCachedScopes(['reservations', 'followUps'], function (data, actName, entryKey) {
        if (actName === 'getTeamFollowUps' && Array.isArray(data.items)) {
          return patchFollowUpCachedQuery(data, entryKey, [], [], [delFuId]);
        }
        if (actName === 'getMyFollowUps') {
          var nextMyFus = Array.isArray(data.followUps) ? data.followUps.filter(function (f) { return f && f.id !== delFuId; }) : data.followUps;
          var nextMentions = Array.isArray(data.mentionFollowUps) ? data.mentionFollowUps.filter(function (f) { return f && f.id !== delFuId; }) : data.mentionFollowUps;
          return Object.assign({}, data, {
            followUps: nextMyFus,
            mentionFollowUps: nextMentions
          });
        }
        if (actName === 'getReservationDetails' && Array.isArray(data.followUps)) {
          if (!data.followUps.some(function (f) { return f && f.id === delFuId; })) return undefined;
          delFuResId = delFuResId || (data.reservation && data.reservation.id) || '';
          var filteredResFus = data.followUps.filter(function (f) { return f && f.id !== delFuId; });
          remainingFollowUpCountOpt = filteredResFus.length;
          nextLatestFuOpt = filteredResFus[0] || null;
          return Object.assign({}, data, {
            followUps: filteredResFus,
            reservation: data.reservation ? Object.assign({}, data.reservation, {
              isFollowed: filteredResFus.length > 0,
              lastUpdateText: nextLatestFuOpt ? (String(nextLatestFuOpt.action || '') + (nextLatestFuOpt.notes ? (' — ' + String(nextLatestFuOpt.notes)) : '')) : ''
            }) : data.reservation
          });
        }
        return undefined;
      });

      if (delFuResId && remainingFollowUpCountOpt !== null) {
        var patchResAfterFuDel = function (rec) {
          if (!rec || rec.id !== delFuResId) return rec;
          return Object.assign({}, rec, {
            isFollowed: remainingFollowUpCountOpt > 0,
            lastUpdateText: nextLatestFuOpt ? (String(nextLatestFuOpt.action || '') + (nextLatestFuOpt.notes ? (' — ' + String(nextLatestFuOpt.notes)) : '')) : ''
          });
        };
        if (localReservationsByNs[nsFuDel] && localReservationsByNs[nsFuDel].byId[delFuResId]) {
          setLocalReservationsState(nsFuDel, [patchResAfterFuDel(localReservationsByNs[nsFuDel].byId[delFuResId])], false);
        }
        patchCachedScopes(['reservations'], function (data, actName, entryKey) {
          if (actName === 'getReservations' && Array.isArray(data.items)) {
            var hitRec = (localReservationsByNs[nsFuDel] && localReservationsByNs[nsFuDel].byId[delFuResId]) ||
              data.items.find(function (r) { return r && r.id === delFuResId; });
            return hitRec ? patchReservationCachedQuery(data, entryKey, [patchResAfterFuDel(hitRec)], []) : undefined;
          }
          return undefined;
        });
        patchTodayRadarCaches(patchResAfterFuDel);
      }

      emitOptimisticMutationEvent(action, { followUpId: delFuId, reservationId: delFuResId });
      return;
    }

    if (action === 'assignEmployees' || action === 'removeAssignment') {
      var resIdAs = String(p.reservationId || '').trim();
      if (!resIdAs) return;
      var patchAs = function (rec) {
        if (!rec || rec.id !== resIdAs) return rec;
        if (action === 'assignEmployees' && Array.isArray(p.employeeIds)) {
          var existingIds = Array.isArray(rec.assignedEmployeeIds) ? rec.assignedEmployeeIds : [];
          var addIds = p.employeeIds.map(String).filter(Boolean);
          var nextIds = [];
          var seenId = {};
          (p._replaceAssignments ? addIds : existingIds.concat(addIds)).forEach(function (eid) {
            if (eid && !seenId[eid]) { seenId[eid] = true; nextIds.push(eid); }
          });
          var nextNames = nextIds.map(function (eid, idx) {
            var foundEmp = allEmployees.find(function (e) { return e.id === eid; });
            if (foundEmp && foundEmp.name) return foundEmp.name;
            var oldIdx = existingIds.indexOf(eid);
            return (oldIdx !== -1 && Array.isArray(rec.assignedEmployeeNames) && rec.assignedEmployeeNames[oldIdx]) || eid;
          });
          return Object.assign({}, rec, {
            assignedEmployeeIds: nextIds,
            assignedEmployeeNames: nextNames,
            updatedAt: nowIso
          });
        }
        if (action === 'removeAssignment' && p.employeeId) {
          var remId = String(p.employeeId);
          var curIds = Array.isArray(rec.assignedEmployeeIds) ? rec.assignedEmployeeIds : [];
          var curNames = Array.isArray(rec.assignedEmployeeNames) ? rec.assignedEmployeeNames : [];
          var keptIds = [];
          var keptNames = [];
          curIds.forEach(function (eid, idx) {
            if (eid !== remId) {
              keptIds.push(eid);
              keptNames.push(curNames[idx] || eid);
            }
          });
          return Object.assign({}, rec, {
            assignedEmployeeIds: keptIds,
            assignedEmployeeNames: keptNames,
            updatedAt: nowIso
          });
        }
        return rec;
      };
      var nsAs = getCacheNamespace();
      if (localReservationsByNs[nsAs] && localReservationsByNs[nsAs].byId[resIdAs]) {
        setLocalReservationsState(nsAs, [patchAs(localReservationsByNs[nsAs].byId[resIdAs])], false);
      }
      if (localDetailsByNs[nsAs] && localDetailsByNs[nsAs][resIdAs] && localDetailsByNs[nsAs][resIdAs].reservation) {
        setLocalDetailState(nsAs, Object.assign({}, localDetailsByNs[nsAs][resIdAs], {
          reservation: patchAs(localDetailsByNs[nsAs][resIdAs].reservation)
        }));
      }
      patchCachedScopes(['reservations', 'followUps'], function (data, actName, entryKey) {
        if (actName === 'getReservations' && Array.isArray(data.items)) {
          var hitAs = (localReservationsByNs[nsAs] && localReservationsByNs[nsAs].byId[resIdAs]) ||
            data.items.find(function (r) { return r && r.id === resIdAs; });
          return hitAs
            ? patchReservationCachedQuery(data, entryKey, [patchAs(hitAs)], [])
            : Object.assign({}, data, { items: data.items.map(patchAs) });
        }
        if (actName === 'getReservationDetails' && data.reservation && data.reservation.id === resIdAs) {
          return Object.assign({}, data, { reservation: patchAs(data.reservation) });
        }
        if (actName === 'getMyFollowUps' && Array.isArray(data.assignedReservations)) {
          var nextMyAs = data.assignedReservations.map(patchAs).filter(function (r) {
            return Array.isArray(r.assignedEmployeeIds) && r.assignedEmployeeIds.indexOf(actUser.id) !== -1;
          });
          return Object.assign({}, data, { assignedReservations: nextMyAs });
        }
        return undefined;
      });
      patchTodayRadarCaches(patchAs);
      emitOptimisticMutationEvent(action, { reservationId: resIdAs });
      return;
    }

    if (action === 'bulkReassignSelectedReservations') {
      var bulkIds = Array.isArray(p.reservationIds) ? p.reservationIds.map(String).filter(Boolean) : [];
      var targetEmpIdB = String(p.targetEmployeeId || p.toEmployeeId || p.employeeId || '').trim();
      var bulkMode = String(p.mode || 'replace').toLowerCase() === 'add' ? 'add' : 'replace';
      if (!bulkIds.length || !targetEmpIdB) return;
      var targetEmpObjB = allEmployees.find(function (e) { return e.id === targetEmpIdB; });
      var targetEmpNameB = (targetEmpObjB && targetEmpObjB.name) || String(p.targetEmployeeName || targetEmpIdB);
      var bulkIdSet = {};
      bulkIds.forEach(function (id) { bulkIdSet[id] = true; });
      var patchBulkRec = function (rec) {
        if (!rec || !bulkIdSet[rec.id]) return rec;
        var nextIds = [];
        var nextNames = [];
        if (bulkMode === 'add') {
          var curIds = Array.isArray(rec.assignedEmployeeIds) ? rec.assignedEmployeeIds : [];
          var curNames = Array.isArray(rec.assignedEmployeeNames) ? rec.assignedEmployeeNames : [];
          var seenB = {};
          curIds.forEach(function (eid, idx) {
            if (eid && !seenB[eid]) {
              seenB[eid] = true;
              nextIds.push(eid);
              nextNames.push(curNames[idx] || eid);
            }
          });
          if (!seenB[targetEmpIdB]) {
            nextIds.push(targetEmpIdB);
            nextNames.push(targetEmpNameB);
          }
        } else {
          nextIds = [targetEmpIdB];
          nextNames = [targetEmpNameB];
        }
        return Object.assign({}, rec, {
          assignedEmployeeIds: nextIds,
          assignedEmployeeNames: nextNames,
          lastUpdateText: (bulkMode === 'add' ? 'إسناد جماعي إلى: ' : 'إعادة توزيع جماعي إلى: ') + targetEmpNameB,
          lastUpdatedById: actUser.id || rec.lastUpdatedById,
          lastUpdatedByName: actUser.name || rec.lastUpdatedByName,
          lastUpdatedAt: nowIso,
          updatedAt: nowIso
        });
      };
      var nsBulk = getCacheNamespace();
      var bulkPatchedList = [];
      if (localReservationsByNs[nsBulk] && localReservationsByNs[nsBulk].byId) {
        bulkIds.forEach(function (id) {
          if (localReservationsByNs[nsBulk].byId[id]) {
            bulkPatchedList.push(patchBulkRec(localReservationsByNs[nsBulk].byId[id]));
          }
        });
        if (bulkPatchedList.length) setLocalReservationsState(nsBulk, bulkPatchedList, false);
      }
      if (localDetailsByNs[nsBulk]) {
        bulkIds.forEach(function (id) {
          if (localDetailsByNs[nsBulk][id] && localDetailsByNs[nsBulk][id].reservation) {
            setLocalDetailState(nsBulk, Object.assign({}, localDetailsByNs[nsBulk][id], {
              reservation: patchBulkRec(localDetailsByNs[nsBulk][id].reservation)
            }));
          }
        });
      }
      patchCachedScopes(['reservations', 'followUps'], function (data, actName, entryKey) {
        if (actName === 'getReservations' && Array.isArray(data.items)) {
          var patchedHits = bulkPatchedList.length
            ? bulkPatchedList
            : data.items.filter(function (r) { return r && bulkIdSet[r.id]; }).map(patchBulkRec);
          return patchedHits.length
            ? patchReservationCachedQuery(data, entryKey, patchedHits, [])
            : Object.assign({}, data, { items: data.items.map(patchBulkRec) });
        }
        if (actName === 'getReservationDetails' && data.reservation && bulkIdSet[data.reservation.id]) {
          return Object.assign({}, data, { reservation: patchBulkRec(data.reservation) });
        }
        if (actName === 'getMyFollowUps' && Array.isArray(data.assignedReservations)) {
          return Object.assign({}, data, { assignedReservations: data.assignedReservations.map(patchBulkRec) });
        }
        return undefined;
      });
      patchTodayRadarCaches(patchBulkRec);
      emitOptimisticMutationEvent(action, { reservationIds: bulkIds, targetEmployeeId: targetEmpIdB });
      return;
    }

    if (action === 'markNotificationRead') {
      patchCachedScopes(['notifications'], function (data, actName) {
        if (actName !== 'getNotifications' || !Array.isArray(data.items)) return undefined;
        var nextItems = data.items.map(function (n) {
          if (p.markAll || n.id === p.notificationId) {
            return Object.assign({}, n, { isRead: true });
          }
          return n;
        });
        var nextUnread = nextItems.filter(function (n) { return !n.isRead; }).length;
        return Object.assign({}, data, { items: nextItems, unreadCount: nextUnread });
      });
      emitOptimisticMutationEvent(action, {});
      return;
    }

    if (action === 'deleteNotification') {
      var delNsOpt = getCacheNamespace();
      var delNidOpt = String(p.notificationId || p.id || '').trim();
      var delAllOpt = Boolean(p.deleteAll);
      if (delAllOpt) {
        recordNotifTombstones(delNsOpt, [], Date.now(), { confirmed: false });
      } else if (delNidOpt) {
        recordNotifTombstones(delNsOpt, [delNidOpt], 0, { confirmed: false });
      }
      patchCachedScopes(['notifications'], function (data, actName) {
        if (actName !== 'getNotifications' || !Array.isArray(data.items)) return undefined;
        var nextItems = delAllOpt
          ? []
          : data.items.filter(function (n) { return n && n.id !== delNidOpt; });
        var nextUnread = nextItems.filter(function (n) { return !n.isRead; }).length;
        return Object.assign({}, data, { items: nextItems, unreadCount: nextUnread });
      });
      schedulePersistApiCache(true);
      emitOptimisticMutationEvent(action, { notificationId: delNidOpt, deleteAll: delAllOpt });
      return;
    }

    if (action === 'updateEmployee') {
      var updEmpId = String(p.employeeId || '').trim();
      if (!updEmpId) return;
      patchCachedScopes(['employees'], function (data, actName) {
        if (actName === 'getEmployees' && Array.isArray(data.items)) {
          return Object.assign({}, data, {
            items: data.items.map(function (emp) {
              if (emp.id !== updEmpId) return emp;
              return Object.assign({}, emp, {
                name: p.name !== undefined ? String(p.name) : emp.name,
                username: p.username !== undefined ? String(p.username).trim().toLowerCase() : emp.username,
                phone: p.phone !== undefined ? String(p.phone) : emp.phone,
                email: p.email !== undefined ? String(p.email) : emp.email,
                jobTitle: p.jobTitle !== undefined ? String(p.jobTitle) : emp.jobTitle,
                role: p.role !== undefined ? String(p.role) : emp.role,
                permissions: Array.isArray(p.permissions) ? p.permissions.slice() : emp.permissions,
                status: p.status !== undefined ? String(p.status) : emp.status,
                updatedAt: nowIso
              });
            })
          });
        }
        return undefined;
      });
      emitOptimisticMutationEvent(action, { employeeId: updEmpId });
      return;
    }

    if (action === 'disableEmployee') {
      var empTargetId = String(p.employeeId || '').trim();
      var nextEmpStatus = p.status === 'active' ? 'active' : 'disabled';
      if (!empTargetId) return;
      patchCachedScopes(['employees'], function (data, actName) {
        if (actName === 'getEmployees' && Array.isArray(data.items)) {
          return Object.assign({}, data, {
            items: data.items.map(function (emp) {
              return emp.id === empTargetId ? Object.assign({}, emp, { status: nextEmpStatus, updatedAt: nowIso }) : emp;
            })
          });
        }
        return undefined;
      });
      emitOptimisticMutationEvent(action, { employeeId: empTargetId });
      return;
    }

    if (action === 'deleteEmployee') {
      var delEmpId = String(p.employeeId || '').trim();
      if (!delEmpId) return;
      patchCachedScopes(['employees'], function (data, actName) {
        if (actName === 'getEmployees' && Array.isArray(data.items)) {
          return Object.assign({}, data, {
            items: data.items.filter(function (emp) { return emp.id !== delEmpId; })
          });
        }
        return undefined;
      });
      emitOptimisticMutationEvent(action, { employeeId: delEmpId });
      return;
    }

    if (action === 'createEmployee') {
      var newOptEmp = p._optimisticEmployee;
      if (!newOptEmp || !newOptEmp.id) return;
      patchCachedScopes(['employees'], function (data, actName) {
        if (actName === 'getEmployees' && Array.isArray(data.items)) {
          var exists = data.items.some(function (emp) { return emp && emp.id === newOptEmp.id; });
          if (exists) return undefined;
          return Object.assign({}, data, {
            items: data.items.concat([newOptEmp]),
            total: Number(data.total || data.items.length) + 1
          });
        }
        return undefined;
      });
      emitOptimisticMutationEvent(action, { employeeId: newOptEmp.id });
      return;
    }

    if (action === 'saveRolePreset' || action === 'deleteRolePreset' || action === 'resetRolePresets') {
      patchCachedScopes(['employees'], function (data, actName) {
        if (actName !== 'getEmployees') return undefined;
        var nextPresets = Array.isArray(data.rolePresets) ? data.rolePresets.slice() : [];
        if (action === 'resetRolePresets' && core && Array.isArray(core.JOB_ROLE_PRESETS)) {
          nextPresets = core.JOB_ROLE_PRESETS.slice();
        } else if (action === 'deleteRolePreset') {
          var delPId = String(p.presetId || p.id || '').trim();
          nextPresets = nextPresets.filter(function (pr) { return pr && pr.id !== delPId; });
        } else if (action === 'saveRolePreset' && core && core.upsertRolePreset) {
          try { nextPresets = core.upsertRolePreset(nextPresets, p).presets; } catch (_eUp) {}
        }
        return Object.assign({}, data, { rolePresets: nextPresets });
      });
      emitOptimisticMutationEvent(action, {});
      return;
    }

    if (action === 'saveDelegation' || action === 'revokeDelegation') {
      patchCachedScopes(['employees'], function (data, actName) {
        if (actName !== 'getDelegations' || !Array.isArray(data.items)) return undefined;
        if (action === 'revokeDelegation') {
          var revIdOpt = String(p.id || p.delegationId || '').trim();
          return Object.assign({}, data, {
            items: data.items.map(function (del) {
              return (del && del.id === revIdOpt)
                ? Object.assign({}, del, { status: 'revoked', revokedAt: nowIso, isActiveNow: false })
                : del;
            })
          });
        }
        if (action === 'saveDelegation' && p._optimisticDelegation) {
          return Object.assign({}, data, { items: [p._optimisticDelegation].concat(data.items) });
        }
        return undefined;
      });
      emitOptimisticMutationEvent(action, {});
      return;
    }

    if (action === 'updateSettings') {
      emitOptimisticMutationEvent(action, {});
    }
  }

  function setGasUrl() {
    _cachedConnInfo = null;
    safeStorageSet(STORAGE_GAS_URL, '');
    safeStorageSet(STORAGE_BACKEND_URL, '');
    clearCache();
  }

  function getToken() {
    return safeStorageGet(STORAGE_TOKEN);
  }

  function setToken(token) {
    safeStorageSet(STORAGE_TOKEN, token ? String(token).trim() : '');
    clearCache();
  }

  function isLiveMode() {
    return Boolean(getTransportUrl());
  }

  function warmUpGas() {
    var gasUrl = getGasUrl();
    if (getBackendApiUrl()) {
      try { fetch('/api/health', { method: 'GET', cache: 'no-store' }).catch(function () {}); } catch (e0) {}
      return;
    }
    if (!gasUrl) return;
    var now = Date.now();
    if (gasUrl === lastWarmUpUrl && (now - lastWarmUpAt) < 240000) return;
    lastWarmUpUrl = gasUrl;
    lastWarmUpAt = now;
    try {
      var sep = gasUrl.indexOf('?') === -1 ? '?' : '&';
      fetch(gasUrl + sep + 'action=ping', {
        method: 'GET',
        redirect: 'follow',
        credentials: 'omit',
        cache: 'no-store'
      }).catch(function () {});
    } catch (e) {}
  }

  function simpleHash(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h += (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24);
    }
    return 'H' + (h >>> 0).toString(16).padStart(8, '0');
  }

  function genId(prefix) {
    return prefix + '_' + Math.random().toString(36).substring(2, 8).toUpperCase() + Date.now().toString(36).toUpperCase().slice(-4);
  }

  function toRiyadhParts(dateInput) {
    var ms = dateInput instanceof Date ? dateInput.getTime() : (typeof dateInput === 'number' ? dateInput : (dateInput ? Date.parse(String(dateInput)) : Date.now()));
    if (!isFinite(ms)) ms = Date.now();
    var riyadh = new Date(ms + 3 * 3600000);
    var p = function (n) { return n < 10 ? '0' + n : String(n); };
    var y = riyadh.getUTCFullYear();
    var m = p(riyadh.getUTCMonth() + 1);
    var d = p(riyadh.getUTCDate());
    var hh = p(riyadh.getUTCHours());
    var mm = p(riyadh.getUTCMinutes());
    var ss = p(riyadh.getUTCSeconds());
    return {
      date: y + '-' + m + '-' + d,
      time: hh + ':' + mm + ':' + ss,
      hhmm: hh + ':' + mm,
      iso: new Date(ms).toISOString()
    };
  }

  function todayIso(offsetDays) {
    var targetMs = Date.now() + (offsetDays || 0) * 86400000;
    if (root.RGCrmCore && typeof root.RGCrmCore.getRiyadhTodayDateStr === 'function') {
      return root.RGCrmCore.getRiyadhTodayDateStr(targetMs);
    }
    return toRiyadhParts(targetMs).date;
  }

  function localOffsetDateTime(hoursOffset) {
    var rp = toRiyadhParts(Date.now() + (Number(hoursOffset || 0) * 3600000));
    return {
      date: rp.date,
      time: rp.hhmm,
      iso: rp.iso
    };
  }

  function seedSandboxDb() {
    var t0 = todayIso(0);
    var t1 = todayIso(-1);
    var t2 = todayIso(-2);
    var t5 = todayIso(-5);
    var closedRecent = localOffsetDateTime(-2);
    var expPlus4h = localOffsetDateTime(4);
    var expPlus16h = localOffsetDateTime(16);
    var expMinus2h = localOffsetDateTime(-2);
    var startMinus2d = localOffsetDateTime(-44);
    var startMinus3d = localOffsetDateTime(-68);

    var employees = [
      {
        id: 'EMP_DEV',
        name: 'المبرمج - مسؤول الموقع',
        username: 'developer',
        salt: 'S_DEV',
        passwordHash: simpleHash('S_DEV:Dev@123'),
        phone: '0500000009',
        email: 'dev@rentalgate.net',
        jobTitle: 'مبرمج ومسؤول إعدادات الموقع',
        role: 'developer',
        permissions: ['all'],
        status: 'active',
        lastActivity: new Date().toISOString(),
        createdAt: '2026-10-01T08:00:00.000Z',
        updatedAt: new Date().toISOString()
      },
      {
        id: 'EMP_ADMIN',
        name: 'فهد الدوسري',
        username: 'admin',
        salt: 'S_ADMIN',
        passwordHash: simpleHash('S_ADMIN:Admin@123'),
        phone: '0501122334',
        email: 'admin@rentalgate.net',
        jobTitle: 'المدير العام',
        role: 'general_manager',
        permissions: ['all'],
        status: 'active',
        lastActivity: new Date().toISOString(),
        createdAt: '2026-10-01T08:00:00.000Z',
        updatedAt: new Date().toISOString()
      },
      {
        id: 'EMP_SUP1',
        name: 'سارة العتيبي',
        username: 'supervisor',
        salt: 'S_SUP1',
        passwordHash: simpleHash('S_SUP1:Super@123'),
        phone: '0554433221',
        email: 'sara@rentalgate.net',
        jobTitle: 'مشرفة خدمة العملاء',
        role: 'supervisor',
        permissions: ['supervisor'],
        status: 'active',
        lastActivity: t0 + 'T09:40:00.000Z',
        createdAt: '2026-10-05T08:00:00.000Z',
        updatedAt: t0 + 'T09:40:00.000Z'
      },
      {
        id: 'EMP_AG1',
        name: 'خالد الحربي',
        username: 'agent1',
        salt: 'S_AG1',
        passwordHash: simpleHash('S_AG1:Agent@123'),
        phone: '0549988776',
        email: 'khalid@rentalgate.net',
        jobTitle: 'أخصائي حجوزات أول',
        role: 'agent',
        permissions: ['agent'],
        status: 'active',
        lastActivity: t0 + 'T11:15:00.000Z',
        createdAt: '2026-10-10T08:00:00.000Z',
        updatedAt: t0 + 'T11:15:00.000Z'
      },
      {
        id: 'EMP_AG2',
        name: 'نورة القحطاني',
        username: 'agent2',
        salt: 'S_AG2',
        passwordHash: simpleHash('S_AG2:Agent@123'),
        phone: '0567788990',
        email: 'noura@rentalgate.net',
        jobTitle: 'موظفة متابعة العملاء',
        role: 'agent',
        permissions: ['agent'],
        status: 'active',
        lastActivity: t1 + 'T16:20:00.000Z',
        createdAt: '2026-10-12T08:00:00.000Z',
        updatedAt: t1 + 'T16:20:00.000Z'
      }
    ];

    var reservations = [
      {
        id: 'RES_1001',
        sourceReservationId: '884101',
        reservationNumber: 'RG-2026-8841',
        sourceCreatedAt: t1 + 'T14:00:00.000Z',
        customerName: 'عبدالله بن محمد السبيعي',
        customerPhone: '0508877123',
        customerEmail: 'a.alsubaie@example.sa',
        customerIdNumber: '1084523910',
        companyName: 'ذيب لتأجير السيارات',
        branchName: 'مطار الملك خالد - الرياض',
        deliverBranchName: 'مطار الملك خالد - الرياض',
        carName: 'هيونداي سوناتا 2026',
        carCategory: 'سيدان متوسطة',
        plateNumber: 'ح د ب 4412',
        startDate: t0,
        startTime: '14:30',
        originalEndDate: todayIso(3),
        originalEndTime: '14:30',
        endDate: todayIso(6),
        endTime: '14:30',
        extendedUntilDate: todayIso(6),
        extendedUntilTime: '14:30',
        daysCount: 3,
        extendedDaysCount: 3,
        totalDaysCount: 6,
        originalStatusCode: 'confirmed',
        originalStatusAr: 'مؤكد',
        pickupTypeAr: 'توصيل للمطار',
        returnTypeAr: 'تسليم في الفرع',
        paymentMethod: 'مدى (Mada)',
        paymentStatus: 'مدفوع',
        dailyPrice: 324.64,
        discountAmount: 0,
        vatAmount: 146.09,
        baseAmount: 1120,
        extensionsCount: 2,
        extensionsAmount: 800,
        totalAmount: 1920,
        hasExtensions: true,
        internalStatus: 'تم التمديد',
        priority: 'متوسط',
        cardType: 'extension_followup',
        assignedEmployeeIds: ['EMP_AG1', 'EMP_AG2', 'EMP_DEV'],
        assignedEmployeeNames: ['خالد الحربي', 'نورة القحطاني', 'المبرمج - مسؤول الموقع'],
        lastUpdateText: 'تأكيد تمديد الحجز مرتين (3 أيام إضافية) وسداد 800 ر.س',
        lastUpdatedById: 'EMP_AG1',
        lastUpdatedByName: 'خالد الحربي',
        lastUpdatedAt: t0 + 'T11:15:00.000Z',
        hasProblem: false,
        createdAt: t1 + 'T14:00:00.000Z',
        updatedAt: t0 + 'T11:15:00.000Z'
      },
      {
        id: 'RES_1002',
        sourceReservationId: '884201',
        reservationNumber: 'RG-2026-8842',
        sourceCreatedAt: t0 + 'T08:10:00.000Z',
        customerName: 'سلطان عبدالعزيز الغامدي',
        customerPhone: '0551239874',
        customerEmail: 's.alghamdi@example.sa',
        customerIdNumber: '1067231845',
        companyName: 'بدجت السعودية',
        branchName: 'حي العليا - الرياض',
        deliverBranchName: 'حي العليا - الرياض',
        carName: 'تويوتا كامري GLE 2026',
        carCategory: 'سيدان عائلية',
        plateNumber: 'س م ن 9011',
        startDate: t0,
        startTime: '10:00',
        originalEndDate: todayIso(3),
        originalEndTime: '10:00',
        endDate: todayIso(3),
        endTime: '10:00',
        extendedUntilDate: '',
        extendedUntilTime: '',
        daysCount: 3,
        extendedDaysCount: 0,
        totalDaysCount: 3,
        originalStatusCode: 'delivered',
        originalStatusAr: 'تم التسليم',
        pickupTypeAr: 'استلام من الفرع',
        returnTypeAr: 'تسليم في الفرع',
        paymentMethod: 'Apple Pay',
        paymentStatus: 'مدفوع',
        dailyPrice: 243.48,
        discountAmount: 0,
        vatAmount: 109.57,
        baseAmount: 840,
        extensionsCount: 0,
        extensionsAmount: 0,
        totalAmount: 840,
        hasExtensions: false,
        internalStatus: 'تم التسليم',
        priority: 'عادي',
        cardType: 'delivery_followup',
        assignedEmployeeIds: ['EMP_AG1', 'EMP_DEV'],
        assignedEmployeeNames: ['خالد الحربي', 'المبرمج - مسؤول الموقع'],
        lastUpdateText: 'تم تسليم المركبة للعميل وفحص العداد',
        lastUpdatedById: 'EMP_AG1',
        lastUpdatedByName: 'خالد الحربي',
        lastUpdatedAt: t0 + 'T10:05:00.000Z',
        hasProblem: false,
        createdAt: t0 + 'T08:10:00.000Z',
        updatedAt: t0 + 'T10:05:00.000Z'
      },
      {
        id: 'RES_1003',
        sourceReservationId: '884301',
        reservationNumber: 'RG-2026-8843',
        sourceCreatedAt: t1 + 'T16:30:00.000Z',
        customerName: 'ماجد ناصر الشهري',
        customerPhone: '0534455661',
        customerEmail: 'm.alshehri@example.sa',
        customerIdNumber: '1091234512',
        companyName: 'يلو (الوفاق)',
        branchName: 'مطار الملك عبدالعزيز - جدة',
        deliverBranchName: 'جدة - طريق المدينة',
        carName: 'كيا K5 2026',
        carCategory: 'سيدان متوسطة',
        plateNumber: 'أ ب ج 7120',
        startDate: t1,
        startTime: '18:00',
        originalEndDate: todayIso(2),
        originalEndTime: '18:00',
        endDate: todayIso(2),
        endTime: '18:00',
        extendedUntilDate: '',
        extendedUntilTime: '',
        daysCount: 3,
        extendedDaysCount: 0,
        totalDaysCount: 3,
        originalStatusCode: 'pending',
        originalStatusAr: 'قيد الانتظار',
        pickupTypeAr: 'توصيل للمطار',
        returnTypeAr: 'استلام من موقع العميل',
        paymentMethod: 'بطاقة ائتمانية',
        paymentStatus: 'مدفوع',
        dailyPrice: 278.26,
        discountAmount: 0,
        vatAmount: 125.22,
        baseAmount: 960,
        extensionsCount: 0,
        extensionsAmount: 0,
        totalAmount: 960,
        hasExtensions: false,
        internalStatus: 'تم الإنشاء',
        priority: 'مرتفع',
        cardType: 'problem_followup',
        assignedEmployeeIds: ['EMP_AG2', 'EMP_AG1', 'EMP_DEV'],
        assignedEmployeeNames: ['نورة القحطاني', 'خالد الحربي', 'المبرمج - مسؤول الموقع'],
        lastUpdateText: 'تأخر تأكيد الفرع على جاهزية السيارة',
        lastUpdatedById: 'EMP_SUP1',
        lastUpdatedByName: 'سارة العتيبي',
        lastUpdatedAt: t0 + 'T09:40:00.000Z',
        hasProblem: true,
        createdAt: t1 + 'T16:30:00.000Z',
        updatedAt: t0 + 'T09:40:00.000Z'
      },
      {
        id: 'RES_1004',
        sourceReservationId: '884401',
        reservationNumber: 'RG-2026-8844',
        sourceCreatedAt: t2 + 'T11:00:00.000Z',
        customerName: 'ريم فهد المالكي',
        customerPhone: '0592211445',
        customerEmail: 'r.almalki@example.sa',
        customerIdNumber: '1055612908',
        companyName: 'مفتاح لتأجير السيارات',
        branchName: 'الخبر - الكورنيش',
        deliverBranchName: 'الخبر - الكورنيش',
        carName: 'مازدا 6 2025',
        carCategory: 'سيدان عائلية',
        plateNumber: 'ط ع ق 3309',
        startDate: t2,
        startTime: '12:00',
        originalEndDate: t0,
        originalEndTime: '12:00',
        endDate: t0,
        endTime: '12:00',
        extendedUntilDate: '',
        extendedUntilTime: '',
        daysCount: 2,
        extendedDaysCount: 0,
        totalDaysCount: 2,
        originalStatusCode: 'completed',
        originalStatusAr: 'منتهي',
        pickupTypeAr: 'استلام من الفرع',
        returnTypeAr: 'تسليم في الفرع',
        paymentMethod: 'مدى (Mada)',
        paymentStatus: 'مدفوع',
        dailyPrice: 269.57,
        discountAmount: 0,
        vatAmount: 80.87,
        baseAmount: 620,
        extensionsCount: 0,
        extensionsAmount: 0,
        totalAmount: 620,
        hasExtensions: false,
        internalStatus: 'تم الاستلام',
        priority: 'عادي',
        cardType: 'pickup_followup',
        assignedEmployeeIds: ['EMP_AG2', 'EMP_AG1', 'EMP_DEV'],
        assignedEmployeeNames: ['نورة القحطاني', 'خالد الحربي', 'المبرمج - مسؤول الموقع'],
        lastUpdateText: 'تم استلام السيارة وإغلاق العقد بنجاح',
        lastUpdatedById: 'EMP_AG2',
        lastUpdatedByName: 'نورة القحطاني',
        lastUpdatedAt: closedRecent.iso,
        hasProblem: false,
        createdAt: t2 + 'T11:00:00.000Z',
        updatedAt: closedRecent.iso
      },
      {
        id: 'RES_1005',
        sourceReservationId: '884501',
        reservationNumber: 'RG-2026-8845',
        sourceCreatedAt: t0 + 'T07:50:00.000Z',
        customerName: 'تركي سالم العجمي',
        customerPhone: '0543322119',
        customerEmail: 't.alajmi@example.sa',
        customerIdNumber: '',
        companyName: 'لومي لتأجير السيارات',
        branchName: 'مطار الملك فهد - الدمام',
        deliverBranchName: 'مطار الملك فهد - الدمام',
        carName: 'شيفروليه تاهو 2026',
        carCategory: 'SUV فاخرة',
        plateNumber: 'ر و ن 5580',
        startDate: t0,
        startTime: '20:00',
        originalEndDate: todayIso(5),
        originalEndTime: '20:00',
        endDate: todayIso(5),
        endTime: '20:00',
        extendedUntilDate: '',
        extendedUntilTime: '',
        daysCount: 5,
        extendedDaysCount: 0,
        totalDaysCount: 5,
        originalStatusCode: 'booked',
        originalStatusAr: 'تم الحجز',
        pickupTypeAr: 'توصيل للمطار',
        returnTypeAr: 'تسليم في الفرع',
        paymentMethod: 'بطاقة ائتمانية',
        paymentStatus: 'مدفوع',
        dailyPrice: 478.26,
        discountAmount: 100,
        vatAmount: 358.7,
        baseAmount: 2750,
        extensionsCount: 0,
        extensionsAmount: 0,
        totalAmount: 2750,
        hasExtensions: false,
        internalStatus: 'تم الحجز',
        priority: 'عادي',
        assignedEmployeeIds: [],
        assignedEmployeeNames: [],
        lastUpdateText: 'بانتظار إسناد موظف للمتابعة',
        lastUpdatedById: 'EMP_ADMIN',
        lastUpdatedByName: 'فهد الدوسري',
        lastUpdatedAt: t0 + 'T07:50:00.000Z',
        hasProblem: false,
        createdAt: t0 + 'T07:50:00.000Z',
        updatedAt: t0 + 'T07:50:00.000Z'
      },
      {
        id: 'RES_1006',
        sourceReservationId: '884601',
        reservationNumber: 'RG-2026-8846',
        referenceNumber: 'RG-CAN-884601',
        sourceCreatedAt: t5 + 'T10:00:00.000Z',
        customerName: 'بندر عوض الزهراني',
        customerPhone: '0506677882',
        customerEmail: 'b.alzahrani@example.sa',
        customerIdNumber: '1039821440',
        companyName: 'بدجت السعودية',
        branchName: 'جدة - طريق المدينة',
        deliverBranchName: 'جدة - طريق المدينة',
        carName: 'نيسان إكس تريل 2026',
        carCategory: 'SUV متوسطة',
        plateNumber: 'ك ل م 1198',
        startDate: t5,
        startTime: '11:00',
        originalEndDate: t2,
        originalEndTime: '11:00',
        endDate: t2,
        endTime: '11:00',
        extendedUntilDate: '',
        extendedUntilTime: '',
        daysCount: 3,
        extendedDaysCount: 0,
        totalDaysCount: 3,
        originalStatusCode: 'cancelled',
        originalStatusAr: 'ملغي',
        pickupTypeAr: 'توصيل للموقع',
        returnTypeAr: 'تسليم في الفرع',
        paymentMethod: 'مدى (Mada)',
        paymentStatus: 'مسترد',
        dailyPrice: 304.35,
        discountAmount: 0,
        vatAmount: 136.96,
        baseAmount: 1050,
        extensionsCount: 0,
        extensionsAmount: 0,
        totalAmount: 1050,
        hasExtensions: false,
        internalStatus: 'تم الإلغاء',
        priority: 'عادي',
        assignedEmployeeIds: ['EMP_AG1'],
        assignedEmployeeNames: ['خالد الحربي'],
        lastUpdateText: 'ألغى العميل الحجز قبل الموعد بـ 24 ساعة',
        lastUpdatedById: 'EMP_AG1',
        lastUpdatedByName: 'خالد الحربي',
        lastUpdatedAt: t5 + 'T15:10:00.000Z',
        hasProblem: false,
        createdAt: t5 + 'T10:00:00.000Z',
        updatedAt: t5 + 'T15:10:00.000Z'
      },
      {
        id: 'RES_1007',
        sourceReservationId: '884701',
        reservationNumber: 'RG-2026-8847',
        sourceCreatedAt: startMinus2d.iso,
        customerName: 'فيصل عبدالعزيز المطيري',
        customerPhone: '0557788991',
        customerEmail: 'f.almutairi@example.sa',
        customerIdNumber: '1072345611',
        companyName: 'ذيب لتأجير السيارات',
        branchName: 'الرياض - حي الملقا',
        deliverBranchName: 'الرياض - حي الملقا',
        carName: 'تويوتا راف 4 2026',
        carCategory: 'SUV متوسطة',
        plateNumber: 'د هـ و 6621',
        startDate: startMinus2d.date,
        startTime: startMinus2d.time,
        originalEndDate: expPlus4h.date,
        originalEndTime: expPlus4h.time,
        endDate: expPlus4h.date,
        endTime: expPlus4h.time,
        extendedUntilDate: '',
        extendedUntilTime: '',
        daysCount: 2,
        extendedDaysCount: 0,
        totalDaysCount: 2,
        originalStatusCode: 'delivered',
        originalStatusAr: 'تم التسليم',
        pickupTypeAr: 'استلام من الفرع',
        returnTypeAr: 'تسليم في الفرع',
        paymentMethod: 'مدى (Mada)',
        paymentStatus: 'مدفوع',
        dailyPrice: 310,
        discountAmount: 0,
        vatAmount: 93,
        baseAmount: 713,
        extensionsCount: 0,
        extensionsAmount: 0,
        totalAmount: 713,
        hasExtensions: false,
        internalStatus: 'تم التسليم',
        priority: 'مرتفع',
        cardType: 'daily_followup',
        assignedEmployeeIds: ['EMP_AG1', 'EMP_DEV'],
        assignedEmployeeNames: ['خالد الحربي', 'المبرمج - مسؤول الموقع'],
        lastUpdateText: 'ينتهي العقد خلال ساعات — يلزم التواصل لعرض التمديد',
        lastUpdatedById: 'EMP_AG1',
        lastUpdatedByName: 'خالد الحربي',
        lastUpdatedAt: closedRecent.iso,
        hasProblem: false,
        createdAt: startMinus2d.iso,
        updatedAt: closedRecent.iso
      },
      {
        id: 'RES_1008',
        sourceReservationId: '884801',
        reservationNumber: 'RG-2026-8848',
        sourceCreatedAt: startMinus3d.iso,
        customerName: 'سلمان راشد الدوسري',
        customerPhone: '0503344558',
        customerEmail: 's.aldossary@example.sa',
        customerIdNumber: '1066881234',
        companyName: 'بدجت السعودية',
        branchName: 'مطار الملك عبدالعزيز - جدة',
        deliverBranchName: 'مطار الملك عبدالعزيز - جدة',
        carName: 'هيونداي إلنترا 2026',
        carCategory: 'سيدان اقتصادية',
        plateNumber: 'ع س ق 2408',
        startDate: startMinus3d.date,
        startTime: startMinus3d.time,
        originalEndDate: t0,
        originalEndTime: expPlus16h.time,
        endDate: expPlus16h.date,
        endTime: expPlus16h.time,
        extendedUntilDate: expPlus16h.date,
        extendedUntilTime: expPlus16h.time,
        daysCount: 2,
        extendedDaysCount: 1,
        totalDaysCount: 3,
        originalStatusCode: 'confirmed',
        originalStatusAr: 'مؤكد',
        pickupTypeAr: 'توصيل للمطار',
        returnTypeAr: 'تسليم في الفرع',
        paymentMethod: 'Apple Pay',
        paymentStatus: 'مدفوع',
        dailyPrice: 220,
        discountAmount: 0,
        vatAmount: 66,
        baseAmount: 506,
        extensionsCount: 1,
        extensionsAmount: 253,
        totalAmount: 759,
        hasExtensions: true,
        internalStatus: 'بانتظار رد العميل',
        priority: 'متوسط',
        cardType: 'customer_followup',
        assignedEmployeeIds: ['EMP_AG2', 'EMP_AG1', 'EMP_DEV'],
        assignedEmployeeNames: ['نورة القحطاني', 'خالد الحربي', 'المبرمج - مسؤول الموقع'],
        lastUpdateText: 'بانتظار رد العميل حول موعد السداد وإثبات الهوية',
        lastUpdatedById: 'EMP_AG2',
        lastUpdatedByName: 'نورة القحطاني',
        lastUpdatedAt: closedRecent.iso,
        hasProblem: false,
        createdAt: startMinus3d.iso,
        updatedAt: closedRecent.iso
      },
      {
        id: 'RES_1009',
        sourceReservationId: '884901',
        reservationNumber: 'RG-2026-8849',
        sourceCreatedAt: startMinus2d.iso,
        customerName: 'نواف حمد القحطاني',
        customerPhone: '0541199882',
        customerEmail: 'n.alqahtani@example.sa',
        customerIdNumber: '1088990044',
        companyName: 'مفتاح لتأجير السيارات',
        branchName: 'الدمام - طريق الخليج',
        deliverBranchName: 'الدمام - طريق الخليج',
        carName: 'نيسان التيما 2026',
        carCategory: 'سيدان متوسطة',
        plateNumber: 'ل م ن 7822',
        startDate: startMinus2d.date,
        startTime: startMinus2d.time,
        originalEndDate: expMinus2h.date,
        originalEndTime: expMinus2h.time,
        endDate: expMinus2h.date,
        endTime: expMinus2h.time,
        extendedUntilDate: '',
        extendedUntilTime: '',
        daysCount: 2,
        extendedDaysCount: 0,
        totalDaysCount: 2,
        originalStatusCode: 'pending',
        originalStatusAr: 'قيد الانتظار',
        pickupTypeAr: 'استلام من الفرع',
        returnTypeAr: 'تسليم في الفرع',
        paymentMethod: 'بطاقة ائتمانية',
        paymentStatus: 'مدفوع',
        dailyPrice: 260,
        discountAmount: 0,
        vatAmount: 78,
        baseAmount: 598,
        extensionsCount: 0,
        extensionsAmount: 0,
        totalAmount: 598,
        hasExtensions: false,
        internalStatus: 'جديد',
        priority: 'مرتفع',
        cardType: 'reservation_followup',
        assignedEmployeeIds: ['EMP_AG1', 'EMP_DEV'],
        assignedEmployeeNames: ['خالد الحربي', 'المبرمج - مسؤول الموقع'],
        lastUpdateText: 'تأكيد تفاصيل الحجز ومراجعة الشروط مع العميل',
        lastUpdatedById: 'EMP_SUP1',
        lastUpdatedByName: 'سارة العتيبي',
        lastUpdatedAt: closedRecent.iso,
        hasProblem: false,
        createdAt: startMinus2d.iso,
        updatedAt: closedRecent.iso
      },
      {
        id: 'RES_1010',
        sourceReservationId: '885001',
        reservationNumber: 'RG-2026-8850',
        referenceNumber: 'RG-DEC-885001',
        sourceCreatedAt: t2 + 'T09:00:00.000Z',
        customerName: 'سعيد عبدالله المالكي',
        customerPhone: '0509988112',
        customerEmail: 's.almalki@example.sa',
        customerIdNumber: '0098765432',
        companyName: 'بدجت السعودية',
        newCompanyName: 'يلو (الوفاق)',
        branchName: 'الرياض - الفرع الرئيسي',
        deliverBranchName: 'الرياض - الفرع الرئيسي',
        carName: 'هيونداي أكسنت 2026',
        carCategory: 'سيدان اقتصادية',
        plateNumber: 'ح م ط 9910',
        startDate: t2,
        startTime: '10:00',
        originalEndDate: t0,
        originalEndTime: '10:00',
        endDate: t0,
        endTime: '10:00',
        extendedUntilDate: '',
        extendedUntilTime: '',
        daysCount: 2,
        extendedDaysCount: 0,
        totalDaysCount: 2,
        originalStatusCode: 'rejected',
        originalStatusAr: 'مرفوض',
        isSourceRejected: true,
        isSourceCancelled: false,
        rejectionReason: 'عدم توفر المركبة في الفرع المطلوب',
        rejectedAt: t2 + 'T13:00:00.000Z',
        rejectedByName: 'مشرف المنصة',
        pickupTypeAr: 'استلام من الفرع',
        returnTypeAr: 'تسليم في الفرع',
        paymentMethod: 'مدى (Mada)',
        paymentStatus: 'مسترد',
        dailyPrice: 180,
        discountAmount: 0,
        vatAmount: 54,
        baseAmount: 414,
        extensionsCount: 0,
        extensionsAmount: 0,
        totalAmount: 414,
        hasExtensions: false,
        internalStatus: 'مرفوض',
        priority: 'عادي',
        assignedEmployeeIds: ['EMP_AG1'],
        assignedEmployeeNames: ['خالد الحربي'],
        lastUpdateText: 'عدم توفر المركبة في الفرع المطلوب',
        lastUpdatedById: 'EMP_SUP1',
        lastUpdatedByName: 'سارة العتيبي',
        lastUpdatedAt: t2 + 'T13:00:00.000Z',
        hasProblem: false,
        createdAt: t2 + 'T09:00:00.000Z',
        updatedAt: t2 + 'T13:00:00.000Z'
      },
      {
        id: 'RES_1011',
        sourceReservationId: '885101',
        reservationNumber: '885101',
        referenceNumber: 'RG-CAN-885101',
        sourceCreatedAt: t1 + 'T09:30:00.000Z',
        customerName: 'فهد عبدالعزيز السالم',
        customerPhone: '0507711223',
        customerEmail: 'f.alsalem@example.sa',
        customerIdNumber: '1088776655',
        companyName: 'ذيب لتأجير السيارات',
        companyNumber: 'COMP-11',
        branchName: 'جدة - طريق المدينة',
        deliverBranchName: 'جدة - طريق المدينة',
        carName: 'تويوتا يارس 2026',
        carCategory: 'سيدان اقتصادية',
        plateNumber: 'س ل و 5101',
        startDate: t1,
        startTime: '12:00',
        originalEndDate: todayIso(2),
        originalEndTime: '12:00',
        endDate: todayIso(2),
        endTime: '12:00',
        extendedUntilDate: '',
        extendedUntilTime: '',
        daysCount: 3,
        extendedDaysCount: 0,
        totalDaysCount: 3,
        originalStatusCode: 'cancelled',
        originalStatusAr: 'ملغي',
        isSourceRejected: false,
        isSourceCancelled: true,
        cancellationReason: 'تغيير خطة السفر من العميل',
        cancelledAt: t1 + 'T11:45:00.000Z',
        cancelledByName: 'خالد الحربي',
        pickupTypeAr: 'استلام من الفرع',
        returnTypeAr: 'تسليم في الفرع',
        paymentMethod: 'مدى (Mada)',
        paymentStatus: 'مسترد',
        dailyPrice: 170,
        discountAmount: 0,
        vatAmount: 76.5,
        baseAmount: 586.5,
        extensionsCount: 0,
        extensionsAmount: 0,
        totalAmount: 586.5,
        hasExtensions: false,
        internalStatus: 'تم الإلغاء',
        priority: 'عادي',
        assignedEmployeeIds: ['EMP_AG1'],
        assignedEmployeeNames: ['خالد الحربي'],
        lastUpdateText: 'تغيير خطة السفر من العميل',
        lastUpdatedById: 'EMP_AG1',
        lastUpdatedByName: 'خالد الحربي',
        lastUpdatedAt: t1 + 'T11:45:00.000Z',
        hasProblem: false,
        createdAt: t1 + 'T09:30:00.000Z',
        updatedAt: t1 + 'T11:45:00.000Z'
      },
      {
        id: 'RES_1012',
        sourceReservationId: '885201',
        reservationNumber: '885201',
        referenceNumber: '',
        sourceCreatedAt: t1 + 'T12:15:00.000Z',
        customerName: 'ماهر سعد العمري',
        customerPhone: '0552299331',
        customerEmail: 'm.alomari@example.sa',
        customerIdNumber: '1044556677',
        companyName: 'بدجت السعودية',
        companyNumber: 'COMP-12',
        newCompanyName: 'ذيب لتأجير السيارات',
        branchName: 'الرياض - الفرع الرئيسي',
        deliverBranchName: 'الرياض - الفرع الرئيسي',
        carName: 'كيا سبورتاج 2026',
        carCategory: 'SUV متوسطة',
        plateNumber: 'م س ن 5201',
        startDate: t1,
        startTime: '15:00',
        originalEndDate: todayIso(3),
        originalEndTime: '15:00',
        endDate: todayIso(3),
        endTime: '15:00',
        extendedUntilDate: '',
        extendedUntilTime: '',
        daysCount: 4,
        extendedDaysCount: 0,
        totalDaysCount: 4,
        originalStatusCode: 'rejected',
        originalStatusAr: 'مرفوض',
        isSourceRejected: true,
        isSourceCancelled: false,
        rejectionReason: 'انتهاء مهلة التأكيد من الفرع',
        rejectedAt: t1 + 'T14:10:00.000Z',
        rejectedByName: 'سارة العتيبي',
        pickupTypeAr: 'استلام من الفرع',
        returnTypeAr: 'تسليم في الفرع',
        paymentMethod: 'بطاقة ائتمانية',
        paymentStatus: 'مسترد',
        dailyPrice: 290,
        discountAmount: 0,
        vatAmount: 174,
        baseAmount: 1334,
        extensionsCount: 0,
        extensionsAmount: 0,
        totalAmount: 1334,
        hasExtensions: false,
        internalStatus: 'تم التواصل',
        priority: 'متوسط',
        cardType: 'company_followup',
        assignedEmployeeIds: ['EMP_AG2', 'EMP_AG1', 'EMP_DEV'],
        assignedEmployeeNames: ['نورة القحطاني', 'خالد الحربي', 'المبرمج - مسؤول الموقع'],
        lastUpdateText: 'متابعة تغيير الشركة البديلة وتأكيد التوافر مع ذيب',
        lastUpdatedById: 'EMP_SUP1',
        lastUpdatedByName: 'سارة العتيبي',
        lastUpdatedAt: t1 + 'T14:10:00.000Z',
        hasProblem: false,
        createdAt: t1 + 'T12:15:00.000Z',
        updatedAt: t1 + 'T14:10:00.000Z'
      },
      {
        id: 'RES_CR_9001',
        sourceReservationId: '991001',
        reservationNumber: 'RG-2026-9910',
        referenceNumber: 'RG-CRT-991001',
        sourceCreatedAt: t0 + 'T08:40:00.000Z',
        customerName: 'بدر ناصر الدوسري',
        customerPhone: '0554433221',
        customerEmail: 'b.aldossary@example.sa',
        customerIdNumber: '1092233445',
        companyName: 'بدجت السعودية',
        companyNumber: 'COMP-04',
        branchName: 'الرياض - مطار الملك خالد',
        deliverBranchName: 'الرياض - مطار الملك خالد',
        carName: 'تويوتا كامري 2026',
        carCategory: 'سيدان فاخرة',
        plateNumber: '',
        startDate: todayIso(1),
        startTime: '11:00',
        originalEndDate: todayIso(4),
        originalEndTime: '11:00',
        endDate: todayIso(4),
        endTime: '11:00',
        extendedUntilDate: '',
        extendedUntilTime: '',
        daysCount: 3,
        extendedDaysCount: 0,
        totalDaysCount: 3,
        originalStatusCode: 'created',
        originalStatusAr: 'تم الإنشاء',
        pickupTypeAr: 'استلام من الفرع',
        returnTypeAr: 'تسليم في الفرع',
        paymentMethod: 'مدى (Mada)',
        paymentStatus: 'معلق',
        dailyPrice: 280,
        discountAmount: 0,
        vatAmount: 126,
        baseAmount: 966,
        extensionsCount: 0,
        extensionsAmount: 0,
        totalAmount: 966,
        hasExtensions: false,
        internalStatus: 'تم الإنشاء',
        priority: 'مرتفع',
        assignedEmployeeIds: [],
        assignedEmployeeNames: [],
        createdWorkflowState: 'created',
        createdClaimedById: '',
        createdClaimedByName: '',
        createdClaimedAt: '',
        createdTransferredAt: '',
        createdSourceStatus: 'created',
        createdLastCheckedAt: t0 + 'T08:45:00.000Z',
        lastUpdateText: 'وارد حديثاً من Rental Gate (CREATED) — متاح للاستلام',
        lastUpdatedById: 'SYSTEM_AUTO_SYNC',
        lastUpdatedByName: 'المزامنة التلقائية',
        lastUpdatedAt: t0 + 'T08:45:00.000Z',
        hasProblem: false,
        createdAt: t0 + 'T08:40:00.000Z',
        updatedAt: t0 + 'T08:45:00.000Z'
      },
      {
        id: 'RES_CR_9002',
        sourceReservationId: '991002',
        reservationNumber: 'RG-2026-9911',
        referenceNumber: 'RG-CRT-991002',
        sourceCreatedAt: t0 + 'T07:55:00.000Z',
        customerName: 'تركي فيصل الغامدي',
        customerPhone: '0568877441',
        customerEmail: 't.alghamdi@example.sa',
        customerIdNumber: '1084455667',
        companyName: 'ذيب لتأجير السيارات',
        companyNumber: 'COMP-11',
        branchName: 'جدة - طريق الملك عبدالعزيز',
        deliverBranchName: 'جدة - طريق الملك عبدالعزيز',
        carName: 'هيونداي سوناتا 2026',
        carCategory: 'سيدان متوسطة',
        plateNumber: '',
        startDate: todayIso(0),
        startTime: '17:30',
        originalEndDate: todayIso(2),
        originalEndTime: '17:30',
        endDate: todayIso(2),
        endTime: '17:30',
        extendedUntilDate: '',
        extendedUntilTime: '',
        daysCount: 2,
        extendedDaysCount: 0,
        totalDaysCount: 2,
        originalStatusCode: 'created',
        originalStatusAr: 'تم الإنشاء',
        pickupTypeAr: 'استلام من الفرع',
        returnTypeAr: 'تسليم في الفرع',
        paymentMethod: 'Apple Pay',
        paymentStatus: 'معلق',
        dailyPrice: 240,
        discountAmount: 0,
        vatAmount: 72,
        baseAmount: 552,
        extensionsCount: 0,
        extensionsAmount: 0,
        totalAmount: 552,
        hasExtensions: false,
        internalStatus: 'تم الإنشاء',
        priority: 'عادي',
        assignedEmployeeIds: ['EMP_AG1'],
        assignedEmployeeNames: ['خالد الحربي'],
        createdWorkflowState: 'claimed',
        createdClaimedById: 'EMP_AG1',
        createdClaimedByName: 'خالد الحربي',
        createdClaimedAt: t0 + 'T08:15:00.000Z',
        createdTransferredAt: '',
        createdSourceStatus: 'created',
        createdLastCheckedAt: t0 + 'T08:45:00.000Z',
        lastUpdateText: 'تم استلام الحجز — بانتظار تأكيد الدفع من Rental Gate API',
        lastUpdatedById: 'EMP_AG1',
        lastUpdatedByName: 'خالد الحربي',
        lastUpdatedAt: t0 + 'T08:15:00.000Z',
        hasProblem: false,
        createdAt: t0 + 'T07:55:00.000Z',
        updatedAt: t0 + 'T08:15:00.000Z'
      }
    ];

    var extensions = [
      {
        id: 'EXT_501',
        sequenceNumber: 1,
        extensionNumber: 'EXT-8841-1',
        reservationId: 'RES_1001',
        reservationNumber: 'RG-2026-8841',
        sourceReservationId: '884101',
        extensionType: 'CLIENT',
        extensionTypeAr: 'تمديد بواسطة العميل',
        statusCode: 'accepted',
        statusAr: 'مقبول',
        paymentStatus: 'paid',
        paymentMethod: 'Apple Pay',
        paymentDate: t0 + 'T10:40:00.000Z',
        extendDays: 1,
        startDate: todayIso(3),
        startTime: '14:30',
        endDate: todayIso(4),
        endTime: '14:30',
        subTotal: 243.48,
        vatAmount: 36.52,
        amount: 280,
        isAcceptedAndPaid: true,
        syncedAt: t0 + 'T09:00:00.000Z'
      },
      {
        id: 'EXT_502',
        sequenceNumber: 2,
        extensionNumber: 'EXT-8841-2',
        reservationId: 'RES_1001',
        reservationNumber: 'RG-2026-8841',
        sourceReservationId: '884101',
        extensionType: 'AUTOMATIC',
        extensionTypeAr: 'تمديد تلقائي',
        statusCode: 'automatically_extended',
        statusAr: 'تم التمديد تلقائيًا',
        paymentStatus: 'paid_by_wallet',
        paymentMethod: 'المحفظة',
        paymentDate: t0 + 'T11:12:00.000Z',
        extendDays: 2,
        startDate: todayIso(4),
        startTime: '14:30',
        endDate: todayIso(6),
        endTime: '14:30',
        subTotal: 452.17,
        vatAmount: 67.83,
        amount: 520,
        isAcceptedAndPaid: true,
        syncedAt: t0 + 'T11:15:00.000Z'
      },
      {
        id: 'EXT_503',
        sequenceNumber: 1,
        extensionNumber: 'EXT-8848-1',
        reservationId: 'RES_1008',
        reservationNumber: 'RG-2026-8848',
        sourceReservationId: '884801',
        extensionType: 'CLIENT',
        extensionTypeAr: 'تمديد بواسطة العميل',
        statusCode: 'accepted',
        statusAr: 'مقبول',
        paymentStatus: 'paid',
        paymentMethod: 'Apple Pay',
        paymentDate: closedRecent.iso,
        extendDays: 1,
        startDate: t0,
        startTime: expPlus16h.time,
        endDate: expPlus16h.date,
        endTime: expPlus16h.time,
        subTotal: 220,
        vatAmount: 33,
        amount: 253,
        isAcceptedAndPaid: true,
        syncedAt: closedRecent.iso
      }
    ];

    var assignments = [
      {
        id: 'ASN_1', reservationId: 'RES_1001', reservationNumber: 'RG-2026-8841',
        employeeId: 'EMP_AG1', employeeName: 'خالد الحربي',
        assignedById: 'EMP_SUP1', assignedByName: 'سارة العتيبي',
        roleType: 'primary', status: 'active', assignedAt: t1 + 'T15:00:00.000Z', updatedAt: t1 + 'T15:00:00.000Z'
      },
      {
        id: 'ASN_2', reservationId: 'RES_1001', reservationNumber: 'RG-2026-8841',
        employeeId: 'EMP_AG2', employeeName: 'نورة القحطاني',
        assignedById: 'EMP_SUP1', assignedByName: 'سارة العتيبي',
        roleType: 'collaborator', status: 'active', assignedAt: t0 + 'T09:10:00.000Z', updatedAt: t0 + 'T09:10:00.000Z'
      },
      {
        id: 'ASN_3', reservationId: 'RES_1002', reservationNumber: 'RG-2026-8842',
        employeeId: 'EMP_AG1', employeeName: 'خالد الحربي',
        assignedById: 'EMP_SUP1', assignedByName: 'سارة العتيبي',
        roleType: 'primary', status: 'active', assignedAt: t0 + 'T08:30:00.000Z', updatedAt: t0 + 'T08:30:00.000Z'
      },
      {
        id: 'ASN_4', reservationId: 'RES_1003', reservationNumber: 'RG-2026-8843',
        employeeId: 'EMP_AG2', employeeName: 'نورة القحطاني',
        assignedById: 'EMP_SUP1', assignedByName: 'سارة العتيبي',
        roleType: 'primary', status: 'active', assignedAt: t1 + 'T17:00:00.000Z', updatedAt: t1 + 'T17:00:00.000Z'
      },
      {
        id: 'ASN_5', reservationId: 'RES_1009', reservationNumber: 'RG-2026-8849',
        employeeId: 'EMP_AG1', employeeName: 'خالد الحربي',
        assignedById: 'EMP_SUP1', assignedByName: 'سارة العتيبي',
        roleType: 'primary', status: 'active', assignedAt: t1 + 'T12:00:00.000Z', updatedAt: t1 + 'T12:00:00.000Z'
      }
    ];

    var followUps = [
      {
        id: 'FU_101',
        reservationId: 'RES_1001',
        reservationNumber: 'RG-2026-8841',
        customerName: 'عبدالله بن محمد السبيعي',
        employeeId: 'EMP_AG1',
        employeeName: 'خالد الحربي',
        status: 'تم الحجز',
        action: 'التواصل مع العميل وتأكيد موعد الوصول للمطار',
        notes: 'الرحلة تصل الساعة 4:30 عصرًا',
        followUpDate: t1,
        followUpTime: '15:20:00',
        createdAt: t1 + 'T15:20:00.000Z'
      },
      {
        id: 'FU_102',
        reservationId: 'RES_1001',
        reservationNumber: 'RG-2026-8841',
        customerName: 'عبدالله بن محمد السبيعي',
        employeeId: 'EMP_AG2',
        employeeName: 'نورة القحطاني',
        status: 'تم التمديد',
        action: 'إصدار رابط سداد التمديد ومتابعة التأكيد',
        notes: 'تم الدفع بنجاح وتحديث عقد الإيجار — للمتابعة @خالد الحربي',
        followUpDate: t0,
        followUpTime: '11:15:00',
        createdAt: t0 + 'T11:15:00.000Z'
      },
      {
        id: 'FU_103',
        reservationId: 'RES_1002',
        reservationNumber: 'RG-2026-8842',
        customerName: 'سلطان عبدالعزيز الغامدي',
        employeeId: 'EMP_AG1',
        employeeName: 'خالد الحربي',
        status: 'تم التسليم',
        action: 'تأكيد استلام العميل للمركبة من فرع العليا',
        notes: 'العميل راضٍ عن حالة المركبة',
        followUpDate: t0,
        followUpTime: '10:05:00',
        createdAt: t0 + 'T10:05:00.000Z'
      }
    ];

    var problems = [
      {
        id: 'PRB_201',
        problemNumber: 'PRB-884301',
        reservationId: 'RES_1003',
        reservationNumber: 'RG-2026-8843',
        customerName: 'ماجد ناصر الشهري',
        createdById: 'EMP_AG2',
        createdByName: 'نورة القحطاني',
        assignedEmployeeIds: ['EMP_AG2', 'EMP_SUP1'],
        assignedEmployeeNames: ['نورة القحطاني', 'سارة العتيبي'],
        description: 'السيارة المطلوبة غير متوفرة في مطار جدة حاليًا والفرع يقترح ترقية بديلة.',
        priority: 'مرتفع',
        status: 'بانتظار الشركة',
        createdAt: t0 + 'T09:15:00.000Z',
        updatedAt: t0 + 'T09:40:00.000Z'
      }
    ];

    var problemUpdates = [
      {
        id: 'PRBU_1',
        problemId: 'PRB_201',
        reservationNumber: 'RG-2026-8843',
        employeeId: 'EMP_AG2',
        employeeName: 'نورة القحطاني',
        previousStatus: '',
        newStatus: 'جديدة',
        previousPriority: '',
        newPriority: 'مرتفع',
        note: 'تم تصعيد المشكلة للفرع والمشرفة لتوفير سيارة بديلة قبل وصول الرحلة',
        createdAt: t0 + 'T09:15:00.000Z'
      },
      {
        id: 'PRBU_2',
        problemId: 'PRB_201',
        reservationNumber: 'RG-2026-8843',
        employeeId: 'EMP_SUP1',
        employeeName: 'سارة العتيبي',
        previousStatus: 'جديدة',
        newStatus: 'بانتظار الشركة',
        previousPriority: 'مرتفع',
        newPriority: 'مرتفع',
        note: 'تم التواصل مع مشرف تشغيل يلو في مطار جدة لاعتماد الترقية دون رسوم إضافية',
        createdAt: t0 + 'T09:40:00.000Z'
      }
    ];

    var activityLog = [
      {
        id: 'ACT_1', userId: 'EMP_ADMIN', userName: 'فهد الدوسري', userRole: 'general_manager',
        actionType: 'سحب بيانات', entityType: 'Sync', entityId: 'SYNC_1',
        details: 'مزامنة الحجوزات والتمديدات من Rental Gate API (6 حجوزات، 2 تمديد)',
        logDate: t0, logTime: '09:00:00', createdAt: t0 + 'T09:00:00.000Z'
      },
      {
        id: 'ACT_2', userId: 'EMP_SUP1', userName: 'سارة العتيبي', userRole: 'supervisor',
        actionType: 'إسناد حجز', entityType: 'Reservation', entityId: 'RG-2026-8841',
        details: 'إسناد إلى: خالد الحربي، نورة القحطاني',
        logDate: t0, logTime: '09:10:00', createdAt: t0 + 'T09:10:00.000Z'
      },
      {
        id: 'ACT_3', userId: 'EMP_AG2', userName: 'نورة القحطاني', userRole: 'agent',
        actionType: 'إنشاء مشكلة', entityType: 'Problem', entityId: 'PRB-884301',
        details: 'حجز RG-2026-8843 | الأولوية: مرتفع',
        logDate: t0, logTime: '09:15:00', createdAt: t0 + 'T09:15:00.000Z'
      }
    ];

    var notifications = [
      {
        id: 'NTF_1',
        recipientEmployeeId: 'EMP_SUP1',
        recipientRole: 'supervisor',
        type: 'high_priority_problem',
        title: 'تنبيه: مشكلة بأولوية مرتفعة',
        message: 'مشكلة مرتفعة الأولوية للحجز RG-2026-8843 (ماجد ناصر الشهري)',
        entityType: 'Problem',
        entityId: 'PRB_201',
        isRead: false,
        createdAt: t0 + 'T09:15:00.000Z'
      },
      {
        id: 'NTF_2',
        recipientEmployeeId: 'EMP_ADMIN',
        recipientRole: 'general_manager',
        type: 'high_priority_problem',
        title: 'تنبيه: مشكلة بأولوية مرتفعة',
        message: 'مشكلة مرتفعة الأولوية للحجز RG-2026-8843 (ماجد ناصر الشهري)',
        entityType: 'Problem',
        entityId: 'PRB_201',
        isRead: false,
        createdAt: t0 + 'T09:15:00.000Z'
      }
    ];

    var syncLog = [
      {
        id: 'SYNC_1',
        triggeredById: 'EMP_ADMIN',
        triggeredByName: 'فهد الدوسري',
        status: 'success',
        importedCount: 6,
        updatedCount: 0,
        extensionsCount: 2,
        pagesFetched: 1,
        errorMessage: '',
        durationMs: 640,
        startedAt: t0 + 'T09:00:00.000Z',
        finishedAt: t0 + 'T09:00:01.000Z'
      }
    ];

    var settings = {
      company_name: 'RENTAL GATE',
      excluded_statuses: ['draft', 'test', 'abandoned'],
      session_ttl_hours: 24,
      allow_agent_view_all: true,
      default_language: 'ar',
      auto_sync_enabled: true,
      auto_sync_interval_seconds: 43200,
      auto_sync_interval_value: 12,
      auto_sync_interval_unit: 'hours',
      auto_sync_interval_hours: 12,
      auto_sync_interval_minutes: 0,
      ui_simplification: (root.RGCrmCore && root.RGCrmCore.normalizeUiSimplificationSettings)
        ? root.RGCrmCore.normalizeUiSimplificationSettings({ preset: 'full' })
        : { preset: 'full', hideSecondaryCarMeta: false, hideCustomerContactExtras: false, hideFinancialBreakdown: false, hideDrawerCharts: false, hideDashboardRadar: false, hideDashboardHeatmap: false },
      handover_settings: (root.RGCrmCore && root.RGCrmCore.normalizeHandoverSettings)
        ? root.RGCrmCore.normalizeHandoverSettings({})
        : { defaultPreset: 'last_12h', defaultTimeFrom: '', defaultTimeTo: '', includeClosed: true, includePending: true, includeProblems: true, includeRadar: true, includeTodayMovements: true },
      customer_notes_config: (root.RGCrmCore && root.RGCrmCore.normalizeCustomerNotesConfig)
        ? root.RGCrmCore.normalizeCustomerNotesConfig({})
        : {},
      data_integrity_settings: (root.RGCrmCore && root.RGCrmCore.normalizeDataIntegritySettings)
        ? root.RGCrmCore.normalizeDataIntegritySettings({})
        : { enabled: false, paused: false, mode: 'read_only', intervalMinutes: 60 },
      job_role_presets: (root.RGCrmCore && root.RGCrmCore.JOB_ROLE_PRESETS) ? root.RGCrmCore.JOB_ROLE_PRESETS.slice() : [],
      permissions_catalog_custom: []
    };

    var announcements = [
      {
        id: 'ANN_SEED_1',
        title: 'تعميم الوردية',
        message: 'يرجى التأكيد على عملاء الاستلام والتسليم اليوم ومراجعة السيارات المتأخرة عن الإرجاع قبل نهاية الوردية.',
        tone: 'warning',
        isPinned: true,
        isActive: true,
        startsAt: '',
        expiresAt: '',
        createdById: 'EMP_SUP1',
        createdByName: 'سارة العتيبي',
        createdByRole: 'supervisor',
        createdAt: t0 + 'T08:00:00.000Z',
        updatedAt: t0 + 'T08:00:00.000Z'
      }
    ];

    var delegations = [];
    var locks = [];

    reservations = reservations.map(function (r) {
      var isSamplePinned = r.id === 'RES_1001';
      return Object.assign({}, r, {
        pinnedNote: isSamplePinned ? 'عميل VIP — يرجى تأكيد جاهزية المركبة وغسيلها قبل الموعد بساعة.' : '',
        pinnedNoteById: isSamplePinned ? 'EMP_SUP1' : '',
        pinnedNoteByName: isSamplePinned ? 'سارة العتيبي' : '',
        pinnedNoteUpdatedAt: isSamplePinned ? (t0 + 'T09:05:00.000Z') : '',
        noAnswerCount: r.id === 'RES_1002' ? 1 : 0,
        statusHistory: [
          {
            stageNumber: 1,
            source: 'api_pull',
            previousStatus: '',
            newStatus: r.originalStatusAr || r.internalStatus,
            sourceStatusCode: r.originalStatusCode || '',
            changedAt: r.createdAt,
            changedById: 'EMP_ADMIN',
            changedByName: 'Rental Gate API',
            note: 'تم السحب من Rental Gate بالحالة: ' + (r.originalStatusAr || r.internalStatus)
          }
        ].concat(
          (r.internalStatus && r.originalStatusAr && r.internalStatus !== r.originalStatusAr)
            ? [{
                stageNumber: 2,
                source: 'followup',
                previousStatus: r.originalStatusAr,
                newStatus: r.internalStatus,
                sourceStatusCode: r.originalStatusCode || '',
                changedAt: r.lastUpdatedAt,
                changedById: r.lastUpdatedById || 'EMP_ADMIN',
                changedByName: r.lastUpdatedByName || 'الموظف',
                note: r.lastUpdateText || ''
              }]
            : []
        )
      });
    });

    var seedNoteStatuses = (root.RGCrmCore && Array.isArray(root.RGCrmCore.CUSTOMER_NOTE_DEFAULT_STATUSES))
      ? root.RGCrmCore.CUSTOMER_NOTE_DEFAULT_STATUSES.map(function (st) {
          return root.RGCrmCore.normalizeCustomerNoteStatusRecord ? root.RGCrmCore.normalizeCustomerNoteStatusRecord(st) : Object.assign({}, st);
        })
      : [];

    var mkSeedCustId = function (resObj) {
      if (!resObj || !root.RGCrmCore || !root.RGCrmCore.buildCustomerCanonicalKey) return '';
      var k = root.RGCrmCore.buildCustomerCanonicalKey(resObj.customerPhone, resObj.customerIdNumber, resObj.customerName);
      return k ? ('CUST_' + k) : '';
    };
    var seedNotes = [];
    if (reservations[0]) {
      seedNotes.push({
        id: 'CNOTE_SEED_1',
        customerId: mkSeedCustId(reservations[0]),
        reservationId: reservations[0].id,
        reservationNumber: reservations[0].reservationNumber,
        problemId: '',
        problemNumber: '',
        sourceSection: 'reservations',
        noteType: 'مكالمة',
        title: 'تأكيد جاهزية التمديد للعميل',
        content: 'تم التواصل مع العميل وتأكيد تمديد العقد وإرسال تفاصيل السداد عبر الواتساب.',
        statusId: 'CNS_COMPLETED',
        statusName: 'مكتملة',
        statusColor: '#10b981',
        isInternal: false,
        assignedEmployeeId: 'EMP_AG1',
        assignedEmployeeName: 'خالد الحربي',
        attachments: [],
        createdById: 'EMP_SUP1',
        createdByName: 'سارة العتيبي',
        updatedById: 'EMP_SUP1',
        updatedByName: 'سارة العتيبي',
        deletedAt: '',
        createdAt: t0 + 'T11:20:00.000Z',
        updatedAt: t0 + 'T11:20:00.000Z'
      });
    }
    if (reservations[2]) {
      seedNotes.push({
        id: 'CNOTE_SEED_2',
        customerId: mkSeedCustId(reservations[2]),
        reservationId: reservations[2].id,
        reservationNumber: reservations[2].reservationNumber,
        problemId: 'PRB_201',
        problemNumber: 'PRB-884301',
        sourceSection: 'problems',
        noteType: 'متابعة',
        title: 'متابعة توفير المركبة البديلة في مطار جدة',
        content: 'العميل يطلب سيارة بديلة من نفس الفئة قبل موعد الوصول بساعتين — تم التنسيق مع الفرع.',
        statusId: 'CNS_PROGRESS',
        statusName: 'قيد المتابعة',
        statusColor: '#f59e0b',
        isInternal: false,
        assignedEmployeeId: 'EMP_AG2',
        assignedEmployeeName: 'نورة القحطاني',
        attachments: [],
        createdById: 'EMP_AG2',
        createdByName: 'نورة القحطاني',
        updatedById: 'EMP_SUP1',
        updatedByName: 'سارة العتيبي',
        deletedAt: '',
        createdAt: t0 + 'T09:30:00.000Z',
        updatedAt: t0 + 'T09:45:00.000Z'
      });
    }

    var seedApiRequests = [
      {
        id: 'REQ_SEED_1',
        direction: 'inbound',
        method: 'POST',
        endpoint: '/api/crm?action=getDashboard',
        action: 'getDashboard',
        statusCode: 200,
        latencyMs: 38,
        requestId: 'req_sb_1001',
        correlationId: 'cor_sb_dash',
        errorMessage: '',
        createdAt: t0 + 'T09:10:00.000Z'
      },
      {
        id: 'REQ_SEED_2',
        direction: 'outbound',
        method: 'GET',
        endpoint: 'https://api.rentalgate.net/v2/reservations?page=1&size=100',
        action: 'rg_pull_reservations',
        statusCode: 200,
        latencyMs: 214,
        requestId: 'req_sb_1002',
        correlationId: 'cor_sb_sync',
        errorMessage: '',
        createdAt: t0 + 'T09:05:00.000Z'
      }
    ];

    var seedErrorLogs = [
      {
        id: 'ERR_SEED_429',
        errorCode: 'RG_RATE_LIMIT',
        category: 'rate_limit',
        severity: 'medium',
        module: 'rgApiClient',
        action: 'fetchPage(4)',
        message: 'Rental Gate API returned HTTP 429; backed off automatically via Retry-After.',
        rootCause: 'تجاوز حد الطلبات المتزامنة (Rate Limit 429) أثناء السحب الدفعي.',
        suggestedFix: 'زيادة مهلة الفاصل بين الدفعات أو الإبقاء على Exponential Backoff.',
        occurrences: 2,
        firstSeenAt: t1 + 'T18:20:00.000Z',
        lastSeenAt: t0 + 'T08:15:00.000Z',
        resolutionStatus: 'resolved',
        resolvedByName: 'المبرمج - مسؤول الموقع',
        resolutionNote: 'تم تفعيل Retry-After التلقائي بنجاح.',
        createdAt: t1 + 'T18:20:00.000Z'
      },
      {
        id: 'ERR_SEED_OUTBOX',
        errorCode: 'SHEETS_MIRROR_RETRY',
        category: 'sync',
        severity: 'low',
        module: 'sheetsMirror',
        action: 'flushOutboxItem',
        message: 'Temporary Google Sheets Mirror webhook timeout; queued safely for retry.',
        rootCause: 'بطء استجابة Google Apps Script Webhook لنسخة المرآة الثانوية.',
        suggestedFix: 'البيانات الأساسية محفوظة في Neon PostgreSQL؛ يتم إعادة إرسال المرآة تلقائياً.',
        occurrences: 1,
        firstSeenAt: t0 + 'T09:30:00.000Z',
        lastSeenAt: t0 + 'T09:30:00.000Z',
        resolutionStatus: 'open',
        resolvedByName: '',
        resolutionNote: '',
        createdAt: t0 + 'T09:30:00.000Z'
      }
    ];

    return {
      _schemaV3ExactRg: true,
      _schemaV4Ops: true,
      _schemaV5Categories: true,
      _schemaV6Created: true,
      employees: employees,
      reservations: reservations,
      createdReservationHistory: [
        {
          id: 'CRH_SB_1',
          reservationId: 'RES_CR_9001',
          sourceReservationId: '991001',
          reservationNumber: 'RG-2026-9910',
          eventType: 'ingested',
          fromState: '',
          toState: 'created',
          apiStatusCode: 'created',
          actorId: 'SYSTEM_AUTO_SYNC',
          actorName: 'المزامنة التلقائية',
          notes: 'استيراد مبدئي لحجز بحالة CREATED من Rental Gate API',
          createdAt: t0 + 'T08:40:00.000Z'
        },
        {
          id: 'CRH_SB_2',
          reservationId: 'RES_CR_9002',
          sourceReservationId: '991002',
          reservationNumber: 'RG-2026-9911',
          eventType: 'claimed',
          fromState: 'created',
          toState: 'claimed',
          apiStatusCode: 'created',
          actorId: 'EMP_AG1',
          actorName: 'خالد الحربي',
          notes: 'تم استلام الحجز بواسطة خالد الحربي — بانتظار تأكيد الحجز من Rental Gate API',
          createdAt: t0 + 'T08:15:00.000Z'
        }
      ],
      extensions: extensions,
      assignments: assignments,
      followUps: followUps,
      followUpHistory: [],
      followupCardOrders: {},
      problems: problems,
      problemUpdates: problemUpdates,
      activityLog: activityLog,
      notifications: notifications,
      syncLog: syncLog,
      apiRequestLogs: seedApiRequests,
      errorLogs: seedErrorLogs,
      announcements: announcements,
      customers: [],
      customerNotes: seedNotes,
      customerNoteStatuses: seedNoteStatuses,
      customerNoteHistory: [],
      dataIntegrityRuns: [],
      dataIntegrityIssues: [],
      dataIntegrityActions: [],
      kbCompanies: [],
      kbBranches: [],
      kbPolicies: [],
      kbFaqs: [],
      kbQuickReplies: [],
      kbRevisions: [],
      delegations: delegations,
      locks: locks,
      settings: settings,
      sessions: []
    };
  }

  function loadSandboxDb() {
    var raw = safeStorageGet(STORAGE_DB);
    if (sandboxDbCache && raw && raw === sandboxDbRawCache) {
      return sandboxDbCache;
    }
    if (!raw) {
      var seeded = seedSandboxDb();
      saveSandboxDb(seeded);
      return sandboxDbCache;
    }
    try {
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') {
        var freshEmpty = seedSandboxDb();
        saveSandboxDb(freshEmpty);
        return sandboxDbCache;
      }
      var defaults = seedSandboxDb();
      var dirty = false;

      if (!Array.isArray(parsed.employees) || (parsed.employees.length === 0 && !Array.isArray(parsed._deletedSeedUsernames))) {
        parsed.employees = defaults.employees;
        dirty = true;
      } else {
        var deletedSeedSet = {};
        if (Array.isArray(parsed._deletedSeedUsernames)) {
          parsed._deletedSeedUsernames.forEach(function (u) {
            if (u) deletedSeedSet[String(u).toLowerCase()] = true;
          });
        }
        defaults.employees.forEach(function (defEmp) {
          if (deletedSeedSet[String(defEmp.username || '').toLowerCase()]) {
            return;
          }
          var existingEmp = parsed.employees.find(function (e) {
            return e && String(e.username || '').toLowerCase() === defEmp.username;
          });
          if (!existingEmp) {
            parsed.employees.push(defEmp);
            dirty = true;
          } else if (!existingEmp.salt || !existingEmp.passwordHash) {
            existingEmp.salt = defEmp.salt;
            existingEmp.passwordHash = defEmp.passwordHash;
            dirty = true;
          }
        });
      }

      ['reservations', 'createdReservationHistory', 'extensions', 'assignments', 'followUps', 'followUpHistory', 'problems', 'problemUpdates', 'activityLog', 'notifications', 'syncLog', 'announcements', 'customers', 'customerNotes', 'customerNoteStatuses', 'customerNoteHistory', 'dataIntegrityRuns', 'dataIntegrityIssues', 'dataIntegrityActions', 'kbCompanies', 'kbBranches', 'kbPolicies', 'kbFaqs', 'kbQuickReplies', 'kbRevisions', 'delegations', 'locks', 'sessions'].forEach(function (k) {
        if (!Array.isArray(parsed[k])) {
          parsed[k] = defaults[k] || [];
          dirty = true;
        }
      });
      if (!parsed._schemaV6Created && Array.isArray(parsed.reservations) && Array.isArray(defaults.reservations)) {
        defaults.reservations.forEach(function (defR) {
          if (defR && (defR.createdWorkflowState === 'created' || defR.createdWorkflowState === 'claimed')) {
            if (!parsed.reservations.some(function (x) { return x && x.id === defR.id; })) {
              parsed.reservations.push(defR);
            }
          }
        });
        parsed._schemaV6Created = true;
        dirty = true;
      }
      if (!parsed.customerNoteStatuses || parsed.customerNoteStatuses.length === 0) {
        parsed.customerNoteStatuses = defaults.customerNoteStatuses || [];
        dirty = true;
      }

      if (!parsed._schemaV4Ops && Array.isArray(parsed.reservations)) {
        var r1009Idx = parsed.reservations.findIndex(function (r) { return r && r.id === 'RES_1009'; });
        if (r1009Idx !== -1 && parsed.reservations[r1009Idx].internalStatus === 'قيد الانتظار') {
          parsed.reservations[r1009Idx].internalStatus = 'نشط الآن';
          if (!parsed.reservations[r1009Idx].assignedEmployeeIds || !parsed.reservations[r1009Idx].assignedEmployeeIds.length) {
            parsed.reservations[r1009Idx].assignedEmployeeIds = ['EMP_AG1'];
            parsed.reservations[r1009Idx].assignedEmployeeNames = ['خالد الحربي'];
          }
        }
        parsed._schemaV4Ops = true;
        dirty = true;
      }

      if (!parsed._schemaV3ExactRg) {
        var defResMap = {};
        defaults.reservations.forEach(function (dr) { defResMap[dr.id] = dr; });
        parsed.reservations = parsed.reservations.map(function (r) {
          var defR = defResMap[r.id];
          if (defR) {
            var patched = Object.assign({}, defR, r);
            if (r.id === 'RES_1001') {
              patched.startTime = defR.startTime;
              patched.originalEndDate = defR.originalEndDate;
              patched.originalEndTime = defR.originalEndTime;
              patched.endDate = defR.endDate;
              patched.endTime = defR.endTime;
              patched.extendedUntilDate = defR.extendedUntilDate;
              patched.extendedUntilTime = defR.extendedUntilTime;
              patched.daysCount = defR.daysCount;
              patched.extendedDaysCount = defR.extendedDaysCount;
              patched.totalDaysCount = defR.totalDaysCount;
              patched.extensionsCount = defR.extensionsCount;
              patched.extensionsAmount = defR.extensionsAmount;
              patched.totalAmount = Number(patched.baseAmount || 1120) + defR.extensionsAmount;
              patched.hasExtensions = true;
            }
            return patched;
          }
          return Object.assign({
            startTime: '',
            originalEndDate: r.originalEndDate || r.endDate || '',
            originalEndTime: '',
            endTime: '',
            extendedUntilDate: r.extendedUntilDate || '',
            extendedUntilTime: '',
            extendedDaysCount: Number(r.extendedDaysCount || 0),
            totalDaysCount: Number(r.totalDaysCount || r.daysCount || 1),
            extensionsCount: Number(r.extensionsCount || (r.hasExtensions ? 1 : 0))
          }, r);
        });
        defaults.extensions.forEach(function (defExt) {
          var idxExt = parsed.extensions.findIndex(function (ex) { return ex && ex.id === defExt.id; });
          if (idxExt === -1) parsed.extensions.push(defExt);
          else parsed.extensions[idxExt] = Object.assign({}, defExt, parsed.extensions[idxExt], {
            sequenceNumber: defExt.sequenceNumber,
            extensionType: defExt.extensionType,
            extensionTypeAr: defExt.extensionTypeAr,
            startTime: defExt.startTime,
            endTime: defExt.endTime,
            subTotal: defExt.subTotal,
            vatAmount: defExt.vatAmount,
            paymentMethod: defExt.paymentMethod,
            paymentDate: defExt.paymentDate,
            sourceReservationId: defExt.sourceReservationId
          });
        });
        parsed._schemaV3ExactRg = true;
        dirty = true;
      }

      if (!parsed.settings || typeof parsed.settings !== 'object') {
        parsed.settings = defaults.settings;
        dirty = true;
      } else {
        if (parsed.settings.auto_sync_enabled === undefined) { parsed.settings.auto_sync_enabled = true; dirty = true; }
        if (parsed.settings.auto_sync_interval_hours === undefined || parsed.settings.auto_sync_interval_hours === null || parsed.settings.auto_sync_interval_hours === '') {
          parsed.settings.auto_sync_interval_hours = 12;
          dirty = true;
        }
        if (parsed.settings.auto_sync_interval_minutes === undefined || parsed.settings.auto_sync_interval_minutes === null || parsed.settings.auto_sync_interval_minutes === '') {
          parsed.settings.auto_sync_interval_minutes = 0;
          dirty = true;
        }
        if (parsed.settings.auto_sync_interval_seconds === undefined || parsed.settings.auto_sync_interval_seconds === null || parsed.settings.auto_sync_interval_seconds === '') {
          var hydratedNorm = (root.RGCrmCore && root.RGCrmCore.normalizeAutoSyncIntervalSeconds)
            ? root.RGCrmCore.normalizeAutoSyncIntervalSeconds(parsed.settings)
            : { intervalSeconds: 43200, value: 12, unit: 'hours' };
          parsed.settings.auto_sync_interval_seconds = hydratedNorm.intervalSeconds;
          parsed.settings.auto_sync_interval_value = hydratedNorm.value;
          parsed.settings.auto_sync_interval_unit = hydratedNorm.unit;
          dirty = true;
        }
        if (!parsed.syncWorkerState || typeof parsed.syncWorkerState !== 'object') {
          var initIvSec = Number(parsed.settings.auto_sync_interval_seconds || 43200);
          parsed.syncWorkerState = {
            status: parsed.settings.auto_sync_enabled !== false ? 'running' : 'stopped',
            isSyncing: false,
            autoSyncEnabled: parsed.settings.auto_sync_enabled !== false,
            intervalSeconds: initIvSec,
            intervalValue: Number(parsed.settings.auto_sync_interval_value || 12),
            intervalUnit: parsed.settings.auto_sync_interval_unit || 'hours',
            lastRunAt: (parsed.syncLog && parsed.syncLog[0] && parsed.syncLog[0].finishedAt) || '',
            lastSuccessAt: (parsed.syncLog && parsed.syncLog[0] && parsed.syncLog[0].finishedAt) || '',
            nextRunAt: parsed.settings.auto_sync_enabled !== false ? new Date(Date.now() + initIvSec * 1000).toISOString() : null,
            lastDurationMs: (parsed.syncLog && parsed.syncLog[0] && parsed.syncLog[0].durationMs) || 120,
            importedCount: (parsed.syncLog && parsed.syncLog[0] && parsed.syncLog[0].importedCount) || 0,
            updatedCount: (parsed.syncLog && parsed.syncLog[0] && parsed.syncLog[0].updatedCount) || 0,
            extensionsCount: (parsed.syncLog && parsed.syncLog[0] && parsed.syncLog[0].extensionsCount) || 0,
            errorCount: 0,
            consecutiveErrors: 0,
            lastError: '',
            lastTriggerType: 'auto'
          };
          dirty = true;
        }
        if (!Array.isArray(parsed.settings.job_role_presets) || parsed.settings.job_role_presets.length === 0) {
          parsed.settings.job_role_presets = defaults.settings.job_role_presets;
          dirty = true;
        }
        if (!Array.isArray(parsed.settings.permissions_catalog_custom)) {
          parsed.settings.permissions_catalog_custom = [];
          dirty = true;
        }
        if (!parsed.settings.ui_simplification || typeof parsed.settings.ui_simplification !== 'object') {
          parsed.settings.ui_simplification = defaults.settings.ui_simplification;
          dirty = true;
        }
        if (!parsed.settings.handover_settings || typeof parsed.settings.handover_settings !== 'object') {
          parsed.settings.handover_settings = defaults.settings.handover_settings;
          dirty = true;
        }
        if (!parsed.settings.customer_notes_config || typeof parsed.settings.customer_notes_config !== 'object') {
          parsed.settings.customer_notes_config = defaults.settings.customer_notes_config;
          dirty = true;
        }
        if (!parsed.settings.data_integrity_settings || typeof parsed.settings.data_integrity_settings !== 'object') {
          parsed.settings.data_integrity_settings = defaults.settings.data_integrity_settings;
          dirty = true;
        }
      }

      if (!parsed.followupCardOrders || typeof parsed.followupCardOrders !== 'object') {
        parsed.followupCardOrders = {};
        dirty = true;
      }
      if (!Array.isArray(parsed.apiRequestLogs)) {
        parsed.apiRequestLogs = defaults.apiRequestLogs || [];
        dirty = true;
      }
      if (!Array.isArray(parsed.errorLogs)) {
        parsed.errorLogs = defaults.errorLogs || [];
        dirty = true;
      }

      if (!parsed._schemaV5Categories && Array.isArray(parsed.reservations)) {
        var catPatchById = {
          RES_1001: { cardType: 'extension_followup', addAssign: ['EMP_DEV'] },
          RES_1002: { cardType: 'delivery_followup', addAssign: ['EMP_DEV'] },
          RES_1003: { cardType: 'problem_followup', addAssign: ['EMP_AG1', 'EMP_DEV'] },
          RES_1004: { cardType: 'pickup_followup', addAssign: ['EMP_AG1', 'EMP_DEV'] },
          RES_1007: { cardType: 'daily_followup', addAssign: ['EMP_DEV'] },
          RES_1008: { cardType: 'customer_followup', addAssign: ['EMP_AG1', 'EMP_DEV'], internalStatus: 'بانتظار رد العميل' },
          RES_1009: { cardType: 'reservation_followup', addAssign: ['EMP_DEV'], internalStatus: 'جديد' },
          RES_1012: { cardType: 'company_followup', addAssign: ['EMP_AG1', 'EMP_DEV'], internalStatus: 'تم التواصل' }
        };
        parsed.reservations.forEach(function (resRec) {
          if (!resRec || typeof resRec !== 'object') return;
          var pSpec = catPatchById[resRec.id];
          if (pSpec) {
            if (!resRec.cardType) resRec.cardType = pSpec.cardType;
            if (pSpec.internalStatus && resRec.id !== 'RES_1008' && resRec.id !== 'RES_1009' && resRec.id !== 'RES_1012') {
              resRec.internalStatus = pSpec.internalStatus;
            } else if (pSpec.internalStatus) {
              resRec.internalStatus = pSpec.internalStatus;
            }
            var curIds = Array.isArray(resRec.assignedEmployeeIds) ? resRec.assignedEmployeeIds.slice() : [];
            (pSpec.addAssign || []).forEach(function (aid) {
              if (curIds.indexOf(aid) === -1) curIds.push(aid);
            });
            resRec.assignedEmployeeIds = curIds;
          }
        });
        parsed._schemaV5Categories = true;
        dirty = true;
      }

      if (Array.isArray(parsed.reservations)) {
        parsed.reservations.forEach(function (resRec) {
          if (!resRec || typeof resRec !== 'object') return;
          if (resRec.pinnedNote === undefined) { resRec.pinnedNote = ''; dirty = true; }
          if (resRec.pinnedNoteById === undefined) { resRec.pinnedNoteById = ''; dirty = true; }
          if (resRec.pinnedNoteByName === undefined) { resRec.pinnedNoteByName = ''; dirty = true; }
          if (resRec.pinnedNoteUpdatedAt === undefined) { resRec.pinnedNoteUpdatedAt = ''; dirty = true; }
          if (resRec.noAnswerCount === undefined) { resRec.noAnswerCount = 0; dirty = true; }
          if (resRec.cardType === undefined) { resRec.cardType = ''; dirty = true; }
          if (resRec.kanbanPosition === undefined) { resRec.kanbanPosition = 0; dirty = true; }
        });
      }

      if (dirty) saveSandboxDb(parsed);
      else {
        sandboxDbCache = parsed;
        sandboxDbRawCache = raw;
      }
      return sandboxDbCache;
    } catch (e) {
      var fresh = seedSandboxDb();
      saveSandboxDb(fresh);
      return sandboxDbCache;
    }
  }

  function saveSandboxDb(db) {
    var json = JSON.stringify(db);
    sandboxDbCache = db;
    sandboxDbRawCache = json;
    safeStorageSet(STORAGE_DB, json);
  }

  function sanitizeEmp(e) {
    var core = root.RGCrmCore;
    var resolved = (core && core.resolveEffectivePermissions)
      ? core.resolveEffectivePermissions(e)
      : (e.permissions || []);
    var normOverrides = (core && core.normalizeUiOverrides)
      ? core.normalizeUiOverrides(e.uiOverrides)
      : (e.uiOverrides && typeof e.uiOverrides === 'object' ? e.uiOverrides : {});
    return {
      id: e.id,
      name: e.name,
      username: e.username,
      phone: e.phone,
      email: e.email,
      jobTitle: e.jobTitle,
      role: e.role,
      permissions: resolved,
      uiOverrides: normOverrides,
      status: e.status,
      lastActivity: e.lastActivity,
      createdAt: e.createdAt,
      updatedAt: e.updatedAt
    };
  }

  function appendSandboxActivity(db, user, actionType, entityType, entityId, details, changes, operationSource) {
    var rpAct = toRiyadhParts();
    db.activityLog.unshift({
      id: genId('ACT'),
      userId: user ? user.id : 'system',
      userName: user ? user.name : 'النظام',
      actorName: user ? user.name : 'النظام',
      userRole: user ? user.role : 'system',
      actorRole: user ? user.role : 'system',
      actionType: actionType,
      action: actionType,
      entityType: entityType || '',
      entityId: entityId || '',
      entityLabel: entityId || entityType || '',
      details: details || '',
      changes: Array.isArray(changes) ? changes : [],
      operationSource: operationSource || 'ui',
      logDate: rpAct.date,
      logTime: rpAct.time,
      createdAt: rpAct.iso
    });
  }

  function resolveSandboxDelegatedUser(db, emp) {
    var base = sanitizeEmp(emp);
    var core = root.RGCrmCore;
    if (core && core.applyActiveDelegationsToUser) {
      return core.applyActiveDelegationsToUser(base, db.delegations || []);
    }
    return base;
  }

  function isSandboxAnnouncementActive(item, nowMs) {
    if (!item || !item.isActive) return false;
    var now = (typeof nowMs === 'number' && isFinite(nowMs)) ? nowMs : Date.now();
    if (item.startsAt) {
      var s = Date.parse(item.startsAt);
      if (!isNaN(s) && now < s) return false;
    }
    if (item.expiresAt) {
      var e = Date.parse(item.expiresAt);
      if (!isNaN(e) && now > e) return false;
    }
    return true;
  }

  function pruneSandboxLocks(db) {
    var nowMs = Date.now();
    db.locks = (Array.isArray(db.locks) ? db.locks : []).filter(function (l) {
      if (!l || !l.reservationId || !l.expiresAt) return false;
      var e = Date.parse(l.expiresAt);
      return !isNaN(e) && e > nowMs;
    });
    return db.locks;
  }

  function pushSandboxNotification(db, recipientEmployeeId, recipientRole, type, title, message, entityType, entityId, eventKey) {
    var cleanEmp = String(recipientEmployeeId || '').trim();
    var cleanRole = cleanEmp ? '' : String(recipientRole || '').trim();
    var cleanEventKey = String(eventKey || '').trim();
    if (cleanEventKey && Array.isArray(db.notifications)) {
      var existsDup = db.notifications.some(function (n) {
        return n && n.eventKey === cleanEventKey &&
          String(n.recipientEmployeeId || '') === cleanEmp &&
          String(n.recipientRole || '') === cleanRole;
      });
      if (existsDup) return;
    }
    db.notifications.unshift({
      id: genId('NTF'),
      recipientEmployeeId: cleanEmp,
      recipientRole: cleanRole,
      type: type,
      title: title,
      message: message,
      entityType: entityType || '',
      entityId: entityId || '',
      eventKey: cleanEventKey,
      isRead: false,
      dismissedBy: {},
      deletedAt: '',
      deletedById: '',
      createdAt: new Date().toISOString()
    });
  }

  function dispatchSandboxMentionNotifications(db, senderUser, texts, entityType, entityId, label) {
    var core = root.RGCrmCore;
    if (!core || !core.extractMentionedEmployees) return [];
    var combined = (texts || []).map(function (t) { return String(t || '').trim(); }).filter(Boolean).join('\n');
    if (!combined || combined.indexOf('@') === -1) return [];
    var mentioned = core.extractMentionedEmployees(combined, db.employees || [], {
      excludeEmployeeId: (senderUser && senderUser.id) || ''
    });
    if (!mentioned.length) return [];
    var snippet = combined.replace(/\s+/g, ' ').trim().slice(0, 120);
    var senderName = (senderUser && senderUser.name) || 'موظف';
    var titlePrefix = entityType === 'Problem'
      ? ('إشارة لك في المشكلة ' + (label || '')).trim()
      : ('إشارة لك في الحجز ' + (label || '')).trim();
    mentioned.forEach(function (target) {
      pushSandboxNotification(
        db,
        target.id,
        '',
        'mention',
        titlePrefix + ' (@' + senderName + ')',
        senderName + ' أشار إليك: "' + snippet + '"',
        entityType,
        entityId,
        'mention|' + entityType + '|' + entityId + '|' + ((senderUser && senderUser.id) || '') + '|' + target.id + '|' + snippet.slice(0, 40)
      );
    });
    return mentioned;
  }

  function requireSandboxSession(db, token) {
    if (!token) throw new Error('UNAUTHORIZED: جلسة غير صالحة، يرجى تسجيل الدخول.');
    var ses = null;
    for (var i = 0; i < db.sessions.length; i++) {
      if (db.sessions[i].token === token) {
        ses = db.sessions[i];
        break;
      }
    }
    if (!ses || ses.isRevoked || new Date(ses.expiresAt).getTime() <= Date.now()) {
      throw new Error('UNAUTHORIZED: انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجددًا.');
    }
    var user = null;
    for (var j = 0; j < db.employees.length; j++) {
      if (db.employees[j].id === ses.employeeId) {
        user = db.employees[j];
        break;
      }
    }
    if (!user || user.status !== 'active') {
      throw new Error('UNAUTHORIZED: الحساب غير نشط.');
    }
    var delegatedUser = resolveSandboxDelegatedUser(db, user);
    return { token: token, employeeId: user.id, role: delegatedUser.role, user: delegatedUser };
  }

  function buildSandboxCustomersView(db, user) {
    var core = root.RGCrmCore;
    var agg = (core && core.buildCustomersAggregateFromData)
      ? core.buildCustomersAggregateFromData({
          customers: db.customers || [],
          reservations: db.reservations || [],
          extensions: db.extensions || [],
          followUps: db.followUps || [],
          problems: db.problems || [],
          customerNotes: db.customerNotes || []
        })
      : { items: [], kpis: {} };

    var items = (agg.items || []).map(function (c) {
      var mapped = {
        id: c.id,
        customerKey: c.customerKey,
        fullName: c.fullName,
        phone: c.phone,
        countryCode: c.countryCode,
        normalizedPhone: c.normalizedPhone,
        email: c.email,
        idNumber: c.idNumber,
        idType: c.idType,
        status: c.status,
        statusOverride: Boolean(c.statusOverride),
        notes: c.notes || '',
        tags: Array.isArray(c.tags) ? c.tags.slice() : [],
        source: c.source || 'sync',
        lastContactAt: c.lastContactAt || '',
        createdAt: c.createdAt || '',
        updatedAt: c.updatedAt || '',
        lastActivityAt: c.lastActivityAt || c.updatedAt || c.createdAt || '',
        bookingsCount: Number(c.totalBookings || 0),
        activeBookingsCount: Number(c.activeBookingsCount || 0),
        pastBookingsCount: Number(c.pastBookingsCount || 0),
        extensionsCount: Number(c.extensionsCount || 0),
        openProblemsCount: Number(c.openProblemsCount || 0),
        openComplaintsCount: Number(c.inProgressComplaintsCount || 0),
        followUpsCount: Number(c.followUpsCount || 0),
        notesCount: Number(c.notesCount || 0),
        unfollowedActiveCount: Number(c.unfollowedActiveCount || 0),
        totalAmount: Number(c.totalSpent || 0),
        paidAmount: Number(c.paidAmount || 0),
        lastReservationNumber: c.lastBookingNumber || '',
        lastReservationDate: c.lastBookingDate || '',
        lastReservationStatus: c.lastReservationStatus || '',
        lastCompanyName: (Array.isArray(c.companies) && c.companies[0]) ? c.companies[0] : '',
        companies: Array.isArray(c.companies) ? c.companies.slice() : [],
        reservationIds: Array.isArray(c.reservationIds) ? c.reservationIds.slice() : [],
        isNew: Boolean(c.isNew),
        isRecent: Boolean(c.isRecent),
        isActiveCustomer: c.isActiveCustomer !== false,
        unfollowed: Boolean(c.unfollowed),
        isRepeat: Boolean(c.isRepeat),
        missingPhone: Boolean(c.missingPhone),
        missingEmail: Boolean(c.missingEmail),
        missingId: Boolean(c.missingId)
      };
      return (core && core.redactCustomerSensitiveFields)
        ? core.redactCustomerSensitiveFields(mapped, user)
        : mapped;
    });

    var rawK = agg.kpis || {};
    var kpis = {
      totalCustomers: Number(rawK.totalCustomers !== undefined ? rawK.totalCustomers : items.length),
      activeCustomers: Number(rawK.activeCustomers || 0),
      withReservationsCustomers: Number(rawK.withReservationsCustomers || 0),
      withoutReservationsCustomers: Number(rawK.withoutReservationsCustomers || 0),
      newCustomers: Number(rawK.newCustomers || 0),
      activeBookingCustomers: Number(rawK.activeBookingCustomers || 0),
      pastBookingCustomers: Number(rawK.pastBookingCustomers || 0),
      openProblemCustomers: Number(rawK.openProblemCustomers || 0),
      inProgressComplaintCustomers: Number(rawK.inProgressComplaintCustomers || 0),
      withExtensionsCustomers: Number(rawK.extensionCustomers || 0),
      unfollowedCustomers: Number(rawK.unfollowedCustomers || 0),
      repeatCustomers: Number(rawK.repeatCustomers || 0),
      recentCustomers: Number(rawK.recentUpdatedCustomers || 0),
      missingPhoneCustomers: Number(rawK.missingPhoneCustomers || 0),
      missingEmailCustomers: Number(rawK.missingEmailCustomers || 0),
      missingIdCustomers: Number(rawK.missingIdCustomers || 0)
    };

    return { items: items, kpis: kpis };
  }

  function ensureSandboxCustomerRecord(db, itemView) {
    if (!Array.isArray(db.customers)) db.customers = [];
    var existing = db.customers.find(function (x) {
      return x && (x.id === itemView.id || (itemView.customerKey && x.customerKey === itemView.customerKey));
    });
    if (existing) return existing;
    var created = {
      id: itemView.id,
      customerKey: itemView.customerKey,
      fullName: itemView.fullName,
      phone: itemView.phone,
      countryCode: itemView.countryCode || '',
      normalizedPhone: itemView.normalizedPhone || '',
      email: itemView.email || '',
      idNumber: itemView.idNumber || '',
      idType: itemView.idType || '',
      status: itemView.status || 'جديد',
      statusOverride: Boolean(itemView.statusOverride),
      notes: itemView.notes || '',
      tags: Array.isArray(itemView.tags) ? itemView.tags.slice() : [],
      source: itemView.source || 'sync',
      lastContactAt: itemView.lastContactAt || '',
      createdAt: itemView.createdAt || new Date().toISOString(),
      updatedAt: itemView.updatedAt || new Date().toISOString()
    };
    db.customers.push(created);
    return created;
  }

  function resolveSandboxNotesBundle(db, opts) {
    var o = opts || {};
    var core = root.RGCrmCore;
    var notesCfg = (core && core.normalizeCustomerNotesConfig)
      ? core.normalizeCustomerNotesConfig(db.settings && db.settings.customer_notes_config)
      : {};
    var statuses = (Array.isArray(db.customerNoteStatuses) ? db.customerNoteStatuses : []).map(function (st) {
      return (core && core.normalizeCustomerNoteStatusRecord) ? core.normalizeCustomerNoteStatusRecord(st) : Object.assign({}, st);
    }).sort(function (a, b) {
      return Number(a.sortOrder || 0) - Number(b.sortOrder || 0);
    });
    var statusMap = {};
    statuses.forEach(function (st) { statusMap[st.id] = st; });
    var all = (Array.isArray(db.customerNotes) ? db.customerNotes : []).filter(function (n) {
      if (!n || n.deletedAt) return false;
      if (o.customerId && String(n.customerId || '') !== String(o.customerId)) return false;
      if (o.reservationId && String(n.reservationId || '') !== String(o.reservationId)) return false;
      if (o.problemId && String(n.problemId || '') !== String(o.problemId)) return false;
      return true;
    }).map(function (n) {
      var st = n.statusId && statusMap[n.statusId];
      return Object.assign({}, n, {
        statusName: st ? st.name : (n.statusName || 'جديدة'),
        statusColor: st ? st.color : (n.statusColor || '#3b82f6'),
        statusIsActive: st ? Boolean(st.isActive) : true,
        statusIsClosed: st ? Boolean(st.isClosedStatus) : Boolean(n.statusIsClosed),
        attachments: Array.isArray(n.attachments) ? n.attachments.slice() : []
      });
    }).sort(function (a, b) {
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });
    return { items: all, statuses: statuses, config: notesCfg };
  }

  function sandboxExecute(action, token, payload) {
    var db = loadSandboxDb();
    var core = root.RGCrmCore;
    payload = payload || {};

    if (action === 'ping') {
      return { success: true, message: 'Sandbox Mode Active', data: { mode: 'sandbox' }, error: null };
    }

    if (action === 'login') {
      var uname = (core && core.normalizeLoginUsername)
        ? core.normalizeLoginUsername(payload.username)
        : String(payload.username || '').trim().toLowerCase();
      var pwd = String(payload.password || '');
      if (!uname || !pwd) return { success: false, message: 'يرجى إدخال اسم المستخدم وكلمة المرور.', data: null, error: 'VALIDATION' };

      var found = db.employees.find(function (e) { return e.username.toLowerCase() === uname; });
      if (!found) return { success: false, message: 'اسم المستخدم أو كلمة المرور غير صحيحة.', data: null, error: 'AUTH' };
      if (found.status !== 'active') return { success: false, message: 'هذا الحساب موقوف حاليًا.', data: null, error: 'DISABLED' };
      if (simpleHash(found.salt + ':' + pwd) !== found.passwordHash) {
        return { success: false, message: 'اسم المستخدم أو كلمة المرور غير صحيحة.', data: null, error: 'AUTH' };
      }

      var newToken = genId('SES');
      var ttl = Number(db.settings.session_ttl_hours || 24);
      var exp = new Date(Date.now() + ttl * 3600000).toISOString();
      var delegatedFound = resolveSandboxDelegatedUser(db, found);
      db.sessions.push({
        token: newToken,
        employeeId: found.id,
        role: delegatedFound.role,
        expiresAt: exp,
        isRevoked: false
      });
      found.lastActivity = new Date().toISOString();
      appendSandboxActivity(db, delegatedFound, 'تسجيل الدخول', 'Employee', found.id, 'تسجيل دخول ناجح للمستخدم ' + found.username);
      saveSandboxDb(db);
      var loginData = { token: newToken, expiresAt: exp, user: delegatedFound };
      if (payload.includeBootstrap !== false) {
        var bsLogin = sandboxExecute('getAppBootstrap', newToken, { range: payload.range || '30d' });
        if (bsLogin && bsLogin.success && bsLogin.data) {
          loginData.bootstrap = bsLogin.data;
        }
      }
      return { success: true, message: 'تم تسجيل الدخول بنجاح.', data: loginData, error: null };
    }

    var session;
    try {
      session = requireSandboxSession(db, token);
    } catch (authErr) {
      return { success: false, message: authErr.message, data: null, error: authErr.message };
    }

    switch (action) {
      case 'logout': {
        db.sessions.forEach(function (s) { if (s.token === token) s.isRevoked = true; });
        appendSandboxActivity(db, session.user, 'تسجيل الخروج', 'Employee', session.employeeId, 'تسجيل خروج');
        saveSandboxDb(db);
        return { success: true, message: 'تم تسجيل الخروج.', data: { loggedOut: true }, error: null };
      }
      case 'getMe': {
        var meLayout = db.settings['layout_prefs_u_' + session.employeeId];
        var meNormLayout = (core && core.normalizeUserLayoutPrefs)
          ? core.normalizeUserLayoutPrefs(meLayout)
          : { navOrder: [], hiddenRoutes: [], dashOrder: [], dashHidden: [] };
        return { success: true, message: '', data: { user: session.user, layoutPrefs: meNormLayout }, error: null };
      }

      case 'getAppBootstrap': {
        var bsDash = sandboxExecute('getDashboard', token, payload && payload.range ? payload : { range: '30d' });
        var bsNotif = sandboxExecute('getNotifications', token, {});
        var bsEmp = sandboxExecute('getEmployees', token, {});
        var bsPrb = sandboxExecute('getProblems', token, {});
        var uiSimpBoot = core && core.normalizeUiSimplificationSettings
          ? core.normalizeUiSimplificationSettings(db.settings.ui_simplification)
          : (db.settings.ui_simplification || { preset: 'full' });
        var roleUiDefaultsBoot = core && core.normalizeRoleUiDefaults
          ? core.normalizeRoleUiDefaults(db.settings.role_ui_defaults)
          : {};
        var statsControlBoot = core && core.normalizeStatsControlConfig
          ? core.normalizeStatsControlConfig(db.settings.stats_control_config)
          : { excludedFromStatsEmployeeIds: [] };
        var callShortcutsBoot = core && core.normalizeCallWrapupShortcutsConfig
          ? core.normalizeCallWrapupShortcutsConfig(db.settings.call_wrapup_shortcuts)
          : { items: (core && core.CALL_WRAPUP_OUTCOMES) || [], customized: false, updatedAt: '', updatedBy: '' };
        var rawPinnedBoot = db.settings['pinned_res_u_' + session.employeeId];
        var parsedPinnedBoot = Array.isArray(rawPinnedBoot) ? rawPinnedBoot : [];
        var rawLayoutBoot = db.settings['layout_prefs_u_' + session.employeeId];
        var layoutPrefsBoot = (core && core.normalizeUserLayoutPrefs)
          ? core.normalizeUserLayoutPrefs(rawLayoutBoot)
          : { navOrder: [], hiddenRoutes: [], dashOrder: [], dashHidden: [] };
        var handoverSettingsBoot = (core && core.normalizeHandoverSettings)
          ? core.normalizeHandoverSettings(db.settings.handover_settings)
          : (db.settings.handover_settings || {});
        var customerNotesConfigBoot = (core && core.normalizeCustomerNotesConfig)
          ? core.normalizeCustomerNotesConfig(db.settings.customer_notes_config)
          : {};
        var customerNoteStatusesBoot = (Array.isArray(db.customerNoteStatuses) ? db.customerNoteStatuses : []).map(function (st) {
          return (core && core.normalizeCustomerNoteStatusRecord) ? core.normalizeCustomerNoteStatusRecord(st) : Object.assign({}, st);
        });
        var activeAnnsBoot = (db.announcements || []).filter(function (a) { return isSandboxAnnouncementActive(a); });
        var activeLocksBoot = pruneSandboxLocks(db);
        return {
          success: true,
          message: '',
          data: {
            user: session.user,
            dashboard: bsDash.success ? bsDash.data : null,
            notifications: bsNotif.success ? bsNotif.data : { items: [], unreadCount: 0 },
            employees: bsEmp.success ? bsEmp.data : { items: [], total: 0 },
            problems: bsPrb.success ? bsPrb.data : { items: [], total: 0 },
            uiSimplification: uiSimpBoot,
            roleUiDefaults: roleUiDefaultsBoot,
            statsControlConfig: statsControlBoot,
            callWrapupShortcuts: callShortcutsBoot,
            handoverSettings: handoverSettingsBoot,
            customerNotesConfig: customerNotesConfigBoot,
            customerNoteStatuses: customerNoteStatusesBoot,
            announcements: activeAnnsBoot,
            activeLocks: activeLocksBoot,
            pinnedCriticalIds: parsedPinnedBoot.slice(0, (core && core.MAX_PINNED_CRITICAL_RESERVATIONS) || 3),
            layoutPrefs: layoutPrefsBoot
          },
          error: null
        };
      }

      case 'getDashboard': {
        var rangeKey = payload.range || payload.datePreset || '30d';
        var todayStr = /^\d{4}-\d{2}-\d{2}$/.test(String(payload.todayDate || ''))
          ? String(payload.todayDate)
          : todayIso(0);
        var start = '';
        var end = todayStr;
        if (rangeKey === 'today') start = todayStr;
        else if (rangeKey === '7d') start = todayIso(-6);
        else if (rangeKey === '30d') start = todayIso(-29);
        else if (rangeKey === 'month') start = todayStr.substring(0, 7) + '-01';
        else if (rangeKey === 'custom') {
          start = payload.dateFrom || '';
          end = payload.dateTo || todayStr;
        }
        var dashStatsCfg = core && core.normalizeStatsControlConfig
          ? core.normalizeStatsControlConfig(db.settings.stats_control_config)
          : { excludedFromStatsEmployeeIds: [] };
        var metrics = core.computeDashboardMetrics(db.reservations, db.followUps, db.problems, db.employees, { start: start, end: end }, todayStr, {
          statsControlConfig: dashStatsCfg,
          employeeId: session.employeeId,
          role: session.role,
          user: session.user
        });
        var dashTodayRadar = sandboxExecute('getTodayAndRadar', token, { summaryOnly: true, todayDate: todayStr, nowMs: payload.nowMs });
        if (dashTodayRadar && dashTodayRadar.success && dashTodayRadar.data && dashTodayRadar.data.counts) {
          metrics.todayRadarCounts = dashTodayRadar.data.counts;
        }
        if (core && typeof core.computeEmployeeLeaderboard === 'function') {
          var lbResList = (db.reservations || []).filter(function (r) {
            if (!r || (core.isCreatedWorkflowPending && core.isCreatedWorkflowPending(r))) return false;
            var dKey = String(r.startDate || r.createdAt || '').substring(0, 10);
            if (!dKey) return true;
            if (start && dKey < start) return false;
            if (end && dKey > end) return false;
            return true;
          });
          var lbFuList = (db.followUps || []).filter(function (f) {
            if (!f) return false;
            var dKey = String(f.followUpDate || f.createdAt || '').substring(0, 10);
            if (!dKey) return true;
            if (start && dKey < start) return false;
            if (end && dKey > end) return false;
            return true;
          });
          var lbPrbList = (db.problems || []).filter(function (p) {
            if (!p) return false;
            var dKey = String(p.createdAt || '').substring(0, 10);
            if (!dKey) return true;
            if (start && dKey < start) return false;
            if (end && dKey > end) return false;
            return true;
          });
          metrics.leaderboard = core.computeEmployeeLeaderboard(db.employees, lbResList, lbFuList, lbPrbList, { limit: 10, statsControlConfig: dashStatsCfg });
        }
        return { success: true, message: '', data: metrics, error: null };
      }

      case 'getTodayAndRadar': {
        var trTodayStr = /^\d{4}-\d{2}-\d{2}$/.test(String(payload.todayDate || ''))
          ? String(payload.todayDate)
          : todayIso(0);
        var trNowMs = (typeof payload.nowMs === 'number' && isFinite(payload.nowMs)) ? payload.nowMs : Date.now();
        var restrictTrAgent = session.role === 'agent' && db.settings.allow_agent_view_all === false && !core.canUserPerform(session.user, 'view_all_reservations');
        var trFollowedSet = {};
        (db.followUps || []).forEach(function (f) {
          if (f && f.reservationId) trFollowedSet[f.reservationId] = true;
        });
        var trCandidates = (db.reservations || []).filter(function (r) {
          if (!r) return false;
          if (restrictTrAgent) {
            return Array.isArray(r.assignedEmployeeIds) && r.assignedEmployeeIds.indexOf(session.employeeId) !== -1;
          }
          return true;
        }).map(function (r) {
          return Object.assign({}, r, { isFollowed: Boolean(trFollowedSet[r.id]) });
        });
        var trTodaySummary = core.computeTodayMovementsSummary(trCandidates, trNowMs, {
          todayDate: trTodayStr,
          subFilter: 'all'
        });
        var trRadarSummary = core.computeExpiryRadarSummary(trCandidates, trNowMs, {
          subFilter: 'all',
          windowHours: 24,
          gracePastHours: 12
        });
        var trCounts = {
          todayTotal: Number(trTodaySummary.totalCount || 0),
          pickupCount: Number(trTodaySummary.pickupCount || 0),
          returnCount: Number(trTodaySummary.returnCount || 0),
          pendingPickupCount: Number(trTodaySummary.pendingPickupCount || 0),
          pendingReturnCount: Number(trTodaySummary.pendingReturnCount || 0),
          overdueTodayCount: Number(trTodaySummary.overdueCount || 0),
          radarTotal: Number(trRadarSummary.totalCount || 0),
          upcoming24hCount: Number(trRadarSummary.upcoming24hCount || 0),
          critical6hCount: Number(trRadarSummary.critical6hCount || 0),
          soon24hCount: Number(trRadarSummary.soon24hCount || 0),
          expiredUnclosedCount: Number(trRadarSummary.expiredUnclosedCount || 0),
          extendedInRadarCount: Number(trRadarSummary.extendedInRadarCount || 0)
        };
        if (payload.summaryOnly) {
          return {
            success: true,
            message: '',
            data: { todayDate: trTodayStr, serverTime: new Date().toISOString(), counts: trCounts },
            error: null
          };
        }
        return {
          success: true,
          message: '',
          data: {
            todayDate: trTodayStr,
            serverTime: new Date().toISOString(),
            counts: trCounts,
            todaySummary: trTodaySummary,
            radarSummary: trRadarSummary,
            items: trCandidates
          },
          error: null
        };
      }

      case 'syncLocalCache': {
        var restrictSyncAgent = session.role === 'agent' && db.settings.allow_agent_view_all === false && !core.canUserPerform(session.user, 'view_all_reservations');
        var followedLocalSet = {};
        db.followUps.forEach(function (f) {
          if (f && f.reservationId) followedLocalSet[f.reservationId] = true;
        });
        var visibleRes = db.reservations.filter(function (r) {
          if (!restrictSyncAgent) return true;
          return Array.isArray(r.assignedEmployeeIds) && r.assignedEmployeeIds.indexOf(session.employeeId) !== -1;
        }).map(function (r) {
          return Object.assign({}, r, { isFollowed: Boolean(followedLocalSet[r.id]) });
        });
        return {
          success: true,
          message: '',
          data: {
            reservations: visibleRes,
            extensions: (db.extensions || []).slice(),
            allowAgentViewAll: db.settings.allow_agent_view_all !== false,
            followUps: db.followUps.slice(0, 400),
            problems: db.problems.slice(0, 200),
            syncedAt: new Date().toISOString()
          },
          error: null
        };
      }

      case 'getReservations': {
        var companies = {};
        var branches = {};
        db.reservations.forEach(function (r) {
          if (r.companyName) companies[r.companyName] = true;
          if (r.branchName) branches[r.branchName] = true;
        });
        var resUserCtx = {
          employeeId: session.employeeId,
          role: session.role,
          user: session.user,
          allowAgentViewAll: db.settings.allow_agent_view_all
        };
        var resFilters = Object.assign({}, payload || {}, {
          lifecycle: String(((payload || {}).lifecycle) || 'active')
        });
        var extByResIdSb = {};
        if (resFilters.overdueUnpaidOnly && Array.isArray(db.extensions) && db.extensions.length > 0) {
          db.extensions.forEach(function (ex) {
            if (!ex) return;
            var resMatch = db.reservations.find(function (cand) {
              return cand && (
                cand.id === ex.reservationId ||
                (ex.reservationNumber && cand.reservationNumber === ex.reservationNumber) ||
                (cand.sourceReservationId && ex.sourceReservationId && String(cand.sourceReservationId) === String(ex.sourceReservationId))
              );
            });
            var mapKey = (resMatch && resMatch.id) || ex.reservationId;
            if (!mapKey) return;
            if (!extByResIdSb[mapKey]) extByResIdSb[mapKey] = [];
            extByResIdSb[mapKey].push(ex);
          });
          resFilters.extensionsByResId = extByResIdSb;
        }
        var filtered = core.filterReservations(db.reservations, db.followUps, resFilters, resUserCtx);
        var isCalendarModeSb = Boolean(payload && payload.calendarMode);
        var isExportModeSb = Boolean(payload && payload.exportMode);
        var calFromSb = String((payload && payload.calendarFrom) || '').slice(0, 10);
        var calToSb = String((payload && payload.calendarTo) || '').slice(0, 10);
        if (isCalendarModeSb && /^\d{4}-\d{2}-\d{2}$/.test(calFromSb) && /^\d{4}-\d{2}-\d{2}$/.test(calToSb)) {
          filtered = filtered.filter(function (r) {
            var sD = String(r.startDate || '').slice(0, 10);
            var eD = String(r.endDate || r.originalEndDate || '').slice(0, 10);
            var xD = String(r.extendedUntilDate || '').slice(0, 10);
            return (sD >= calFromSb && sD <= calToSb) ||
              (eD >= calFromSb && eD <= calToSb) ||
              (xD && xD >= calFromSb && xD <= calToSb);
          });
        }
        var page = Math.max(1, Number(resFilters.page || 1));
        var defaultPgSz = isCalendarModeSb ? 2500 : 25;
        var maxPgSz = (isCalendarModeSb || isExportModeSb) ? 2500 : 200;
        var pageSize = Math.min(maxPgSz, Math.max(1, Number(resFilters.pageSize || defaultPgSz)));
        var startIdx = (page - 1) * pageSize;
        var pagedItems = filtered.slice(startIdx, startIdx + pageSize).map(function (r) {
          var extsForRow = extByResIdSb[r.id] || (isCalendarModeSb ? (db.extensions || []).filter(function (e) {
            return e.reservationId === r.id || e.reservationNumber === r.reservationNumber ||
              (r.sourceReservationId && String(e.sourceReservationId) === String(r.sourceReservationId));
          }) : null);
          var outRow = (extsForRow && extsForRow.length) ? Object.assign({}, r, { extensions: extsForRow }) : r;
          if (resFilters.overdueUnpaidOnly && core && typeof core.isReservationOverdueUnpaid === 'function') {
            var ovSb = core.isReservationOverdueUnpaid(outRow, extsForRow || outRow.extensions, resFilters.nowMs);
            outRow = Object.assign({}, outRow, { overdueInfo: ovSb.isOverdueUnpaid ? ovSb : null });
          }
          return outRow;
        });
        if (core && core.redactReservationSensitiveFields) {
          pagedItems = pagedItems.map(function (r) {
            return core.redactReservationSensitiveFields(r, session.user);
          });
        }
        return {
          success: true,
          message: '',
          data: {
            items: pagedItems,
            total: filtered.length,
            page: page,
            pageSize: pageSize,
            totalPages: Math.max(1, Math.ceil(filtered.length / pageSize)),
            facets: {
              companies: Object.keys(companies).sort(),
              branches: Object.keys(branches).sort()
            },
            lifecycleCounts: buildLocalLifecycleCounts(db.reservations, core, resUserCtx)
          },
          error: null
        };
      }

      case 'getReservationDetails': {
        var res = db.reservations.find(function (r) {
          return r.id === payload.reservationId || r.reservationNumber === payload.reservationNumber;
        });
        if (!res) return { success: false, message: 'الحجز غير موجود.', data: null, error: 'NOT_FOUND' };
        var resNorm = Object.assign({}, res, {
          statusHistory: core.normalizeStatusHistory ? core.normalizeStatusHistory(res.statusHistory) : (res.statusHistory || [])
        });
        var relExts = db.extensions.filter(function (e) {
          return e.reservationId === res.id || e.reservationNumber === res.reservationNumber ||
            (res.sourceReservationId && String(e.sourceReservationId) === String(res.sourceReservationId));
        }).sort(function (a, b) {
          var sa = Number(a.sequenceNumber || 0);
          var sb = Number(b.sequenceNumber || 0);
          if (sa !== sb && sa > 0 && sb > 0) return sa - sb;
          return String(a.startDate || '').localeCompare(String(b.startDate || ''));
        });
        var resNotesBundle = resolveSandboxNotesBundle(db, { reservationId: res.id });
        return {
          success: true,
          message: '',
          data: {
            reservation: resNorm,
            extensions: relExts,
            assignments: db.assignments.filter(function (a) { return a.reservationId === res.id && a.status === 'active'; }),
            followUps: db.followUps.filter(function (f) { return f.reservationId === res.id; }).sort(function (a, b) { return b.createdAt.localeCompare(a.createdAt); }),
            followUpHistory: (db.followUpHistory || []).filter(function (h) { return h.reservationId === res.id; }).sort(function (a, b) { return String(b.changedAt).localeCompare(String(a.changedAt)); }),
            createdHistory: (db.createdReservationHistory || []).filter(function (h) { return h.reservationId === res.id; }).sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); }),
            problems: db.problems.filter(function (p) { return p.reservationId === res.id; }),
            problemUpdates: db.problemUpdates.filter(function (u) { return u.reservationNumber === res.reservationNumber; }),
            customerNotes: resNotesBundle.items,
            noteStatuses: resNotesBundle.statuses,
            notesConfig: resNotesBundle.config
          },
          error: null
        };
      }

      case 'getCreatedReservations': {
        if (core.canUserViewSubSection && !core.canUserViewSubSection(session.user, 'sub_view_created_tab')) {
          return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية عرض تبويب تم الإنشاء.', data: null, error: 'FORBIDDEN' };
        }
        var crResPool = (db.reservations || []).filter(function (r) {
          return r && !r.deletedAt && core.isCreatedWorkflowPending && core.isCreatedWorkflowPending(r);
        });
        var crCompMap = {};
        var crBranchMap = {};
        var crUnclaimed = 0;
        var crClaimed = 0;
        var crMyClaimed = 0;
        crResPool.forEach(function (r) {
          if (r.companyName) crCompMap[r.companyName] = true;
          if (r.branchName) crBranchMap[r.branchName] = true;
          if (r.createdClaimedById) {
            crClaimed++;
            if (r.createdClaimedById === session.employeeId) crMyClaimed++;
          } else {
            crUnclaimed++;
          }
        });
        var crFiltered = core.filterCreatedReservations(crResPool, payload || {}, {
          employeeId: session.employeeId,
          role: session.role,
          user: session.user
        });
        var crPage = Math.max(1, Number((payload || {}).page || 1));
        var crPageSize = Math.min(200, Math.max(1, Number((payload || {}).pageSize || 25)));
        var crStart = (crPage - 1) * crPageSize;
        var crItems = crFiltered.slice(crStart, crStart + crPageSize);
        if (core && core.redactReservationSensitiveFields) {
          crItems = crItems.map(function (r) { return core.redactReservationSensitiveFields(r, session.user); });
        }
        return {
          success: true,
          message: '',
          data: {
            items: crItems,
            total: crFiltered.length,
            page: crPage,
            pageSize: crPageSize,
            totalPages: Math.max(1, Math.ceil(crFiltered.length / crPageSize)),
            facets: {
              companies: Object.keys(crCompMap).sort(),
              branches: Object.keys(crBranchMap).sort()
            },
            counts: {
              total: crResPool.length,
              unclaimedCount: crUnclaimed,
              claimedCount: crClaimed,
              myClaimedCount: crMyClaimed
            }
          },
          error: null
        };
      }

      case 'getCreatedPickupFollowUps': {
        if (core.canUserViewSubSection && !core.canUserViewSubSection(session.user, 'sub_view_myfu_created')) {
          return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية عرض تبويب استلام حجوزات تم الإنشاء.', data: null, error: 'FORBIDDEN' };
        }
        var isPrivFu = session.role === 'developer' || session.role === 'general_manager' || session.role === 'supervisor';
        var crPickupAll = (db.reservations || []).filter(function (r) {
          if (!r || r.deletedAt || !core.isCreatedWorkflowPending || !core.isCreatedWorkflowPending(r)) return false;
          if (isPrivFu) return true;
          return !r.createdClaimedById || r.createdClaimedById === session.employeeId;
        });
        var puCompMap = {};
        var puBranchMap = {};
        var puUnclaimed = 0;
        var puMine = 0;
        var puTeamClaimed = 0;
        crPickupAll.forEach(function (r) {
          if (r.companyName) puCompMap[r.companyName] = true;
          if (r.branchName) puBranchMap[r.branchName] = true;
          if (!r.createdClaimedById) puUnclaimed++;
          else {
            puTeamClaimed++;
            if (r.createdClaimedById === session.employeeId) puMine++;
          }
        });
        var puPayload = payload || {};
        var puFiltered = core.filterCreatedReservations(crPickupAll, Object.assign({}, puPayload, {
          restrictAgentPickup: !isPrivFu,
          prioritizeUnclaimed: !puPayload.sortBy
        }), {
          employeeId: session.employeeId,
          role: session.role,
          user: session.user
        }).map(function (r) {
          var relFus = (db.followUps || []).filter(function (f) { return f && f.reservationId === r.id; })
            .sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); });
          return Object.assign({}, r, {
            followUpsCount: relFus.length,
            recentFollowUps: relFus.slice(0, 5)
          });
        });
        var puPage = Math.max(1, Number(puPayload.page || 1));
        var puPageSize = Math.min(200, Math.max(1, Number(puPayload.pageSize || 50)));
        var puStart = (puPage - 1) * puPageSize;
        var puItems = puFiltered.slice(puStart, puStart + puPageSize);
        if (core && core.redactReservationSensitiveFields) {
          puItems = puItems.map(function (r) { return core.redactReservationSensitiveFields(r, session.user); });
        }
        return {
          success: true,
          message: '',
          data: {
            items: puItems,
            total: puFiltered.length,
            page: puPage,
            pageSize: puPageSize,
            totalPages: Math.max(1, Math.ceil(puFiltered.length / puPageSize)),
            isPrivilegedViewer: isPrivFu,
            facets: {
              companies: Object.keys(puCompMap).sort(),
              branches: Object.keys(puBranchMap).sort()
            },
            counts: {
              total: crPickupAll.length,
              unclaimedCount: puUnclaimed,
              myClaimedCount: puMine,
              teamClaimedCount: puTeamClaimed,
              claimedCount: puTeamClaimed
            }
          },
          error: null
        };
      }

      case 'claimCreatedReservation': {
        var crClmId = String((payload || {}).reservationId || (payload || {}).id || '').trim();
        var crClmRec = (db.reservations || []).find(function (r) { return r && !r.deletedAt && r.id === crClmId; });
        if (!crClmRec) return { success: false, message: 'NOT_FOUND: الحجز غير موجود.', data: null, error: 'NOT_FOUND' };
        if (!core.isCreatedWorkflowPending(crClmRec)) {
          return { success: false, message: 'VALIDATION_ERROR: هذا الحجز لم يعد ضمن قائمة تم الإنشاء.', data: null, error: 'VALIDATION_ERROR' };
        }
        if (crClmRec.createdClaimedById && crClmRec.createdClaimedById !== session.employeeId) {
          return {
            success: false,
            message: 'CONFLICT_ALREADY_CLAIMED: تم استلام هذا الحجز بالفعل من قِبل ' + (crClmRec.createdClaimedByName || crClmRec.createdClaimedById) + '.',
            data: null,
            error: 'CONFLICT_ALREADY_CLAIMED'
          };
        }
        var nowCrIso = new Date().toISOString();
        var noteCrTxt = 'تم استلام الحجز (تم الإنشاء) بواسطة ' + session.user.name + ' — بانتظار تأكيد الحجز من Rental Gate API';
        crClmRec.createdWorkflowState = 'claimed';
        crClmRec.createdClaimedById = session.employeeId;
        crClmRec.createdClaimedByName = session.user.name;
        crClmRec.createdClaimedAt = nowCrIso;
        if (!Array.isArray(crClmRec.assignedEmployeeIds)) crClmRec.assignedEmployeeIds = [];
        if (!Array.isArray(crClmRec.assignedEmployeeNames)) crClmRec.assignedEmployeeNames = [];
        if (crClmRec.assignedEmployeeIds.indexOf(session.employeeId) === -1) {
          crClmRec.assignedEmployeeIds.push(session.employeeId);
          crClmRec.assignedEmployeeNames.push(session.user.name);
        }
        crClmRec.lastUpdateText = noteCrTxt;
        crClmRec.lastUpdatedById = session.employeeId;
        crClmRec.lastUpdatedByName = session.user.name;
        crClmRec.lastUpdatedAt = nowCrIso;
        crClmRec.updatedAt = nowCrIso;
        if (!Array.isArray(db.createdReservationHistory)) db.createdReservationHistory = [];
        db.createdReservationHistory.unshift({
          id: genId('CRH'),
          reservationId: crClmRec.id,
          sourceReservationId: crClmRec.sourceReservationId || crClmRec.reservationNumber,
          reservationNumber: crClmRec.reservationNumber,
          eventType: 'claimed',
          fromState: 'created',
          toState: 'claimed',
          apiStatusCode: crClmRec.createdSourceStatus || 'created',
          actorId: session.employeeId,
          actorName: session.user.name,
          notes: noteCrTxt,
          createdAt: nowCrIso
        });
        appendSandboxActivity(db, session.user, 'استلام حجز تم الإنشاء', 'Reservation', crClmRec.reservationNumber, noteCrTxt);
        saveSandboxDb(db);
        return {
          success: true,
          message: 'تم استلام الحجز (تم الإنشاء) بنجاح.',
          data: { claimed: true, reservation: crClmRec },
          error: null
        };
      }

      case 'unclaimCreatedReservation': {
        var crUncId = String((payload || {}).reservationId || (payload || {}).id || '').trim();
        var crUncRec = (db.reservations || []).find(function (r) { return r && !r.deletedAt && r.id === crUncId; });
        if (!crUncRec) return { success: false, message: 'NOT_FOUND: الحجز غير موجود.', data: null, error: 'NOT_FOUND' };
        if (!core.isCreatedWorkflowPending(crUncRec)) {
          return { success: false, message: 'VALIDATION_ERROR: هذا الحجز لم يعد ضمن قائمة تم الإنشاء.', data: null, error: 'VALIDATION_ERROR' };
        }
        var curCrClaimer = String(crUncRec.createdClaimedById || '').trim();
        var curCrClaimerName = String(crUncRec.createdClaimedByName || '').trim();
        if (!curCrClaimer && String(crUncRec.createdWorkflowState || '') === 'created') {
          return {
            success: true,
            message: 'الحجز متاح بالفعل للاستلام.',
            data: { unclaimed: true, alreadyUnclaimed: true, reservation: crUncRec },
            error: null
          };
        }
        var isPrivCrUnc = session.role === 'developer' || session.role === 'general_manager' || session.role === 'supervisor';
        if (curCrClaimer && curCrClaimer !== session.employeeId && !isPrivCrUnc) {
          return {
            success: false,
            message: 'FORBIDDEN: هذا الحجز مستلم لدى ' + (curCrClaimerName || curCrClaimer) + ' ولا يمكنك إلغاء استلامه.',
            data: null,
            error: 'FORBIDDEN'
          };
        }
        var nowUncIso = new Date().toISOString();
        var noteUncTxt = curCrClaimer && curCrClaimer !== session.employeeId
          ? ('تم إلغاء استلام الحجز (' + (curCrClaimerName || curCrClaimer) + ') بواسطة ' + session.user.name + ' — متاح للاستلام مجدداً')
          : ('تم إلغاء استلام الحجز (تم الإنشاء) بواسطة ' + session.user.name + ' — متاح للاستلام مجدداً');
        var rmEmpSet = {};
        rmEmpSet[session.employeeId] = true;
        if (curCrClaimer) rmEmpSet[curCrClaimer] = true;
        var nextCrIds = [];
        var nextCrNames = [];
        (crUncRec.assignedEmployeeIds || []).forEach(function (eid, idx) {
          if (!rmEmpSet[eid]) {
            nextCrIds.push(eid);
            if (crUncRec.assignedEmployeeNames && crUncRec.assignedEmployeeNames[idx]) {
              nextCrNames.push(crUncRec.assignedEmployeeNames[idx]);
            }
          }
        });
        db.assignments.forEach(function (a) {
          if (a && a.reservationId === crUncRec.id && rmEmpSet[a.employeeId] && a.status === 'active') {
            a.status = 'inactive';
            a.updatedAt = nowUncIso;
          }
        });
        crUncRec.createdWorkflowState = 'created';
        crUncRec.createdClaimedById = '';
        crUncRec.createdClaimedByName = '';
        crUncRec.createdClaimedAt = '';
        crUncRec.assignedEmployeeIds = nextCrIds;
        crUncRec.assignedEmployeeNames = nextCrNames;
        crUncRec.lastUpdateText = noteUncTxt;
        crUncRec.lastUpdatedById = session.employeeId;
        crUncRec.lastUpdatedByName = session.user.name;
        crUncRec.lastUpdatedAt = nowUncIso;
        crUncRec.updatedAt = nowUncIso;
        if (!Array.isArray(db.createdReservationHistory)) db.createdReservationHistory = [];
        db.createdReservationHistory.unshift({
          id: genId('CRH'),
          reservationId: crUncRec.id,
          sourceReservationId: crUncRec.sourceReservationId || crUncRec.reservationNumber,
          reservationNumber: crUncRec.reservationNumber,
          eventType: 'unclaimed',
          fromState: 'claimed',
          toState: 'created',
          apiStatusCode: crUncRec.createdSourceStatus || 'created',
          actorId: session.employeeId,
          actorName: session.user.name,
          notes: noteUncTxt,
          createdAt: nowUncIso
        });
        appendSandboxActivity(db, session.user, 'إلغاء استلام حجز تم الإنشاء', 'Reservation', crUncRec.reservationNumber, noteUncTxt);
        saveSandboxDb(db);
        return {
          success: true,
          message: 'تم إلغاء استلام الحجز في قائمة تم الإنشاء.',
          data: { unclaimed: true, reservation: crUncRec },
          error: null
        };
      }

      case 'updateCreatedReservationFollowUp': {
        var crFuResId = String((payload || {}).reservationId || (payload || {}).id || '').trim();
        var crFuNotes = String((payload || {}).notes || '').trim();
        var crFuAction = String((payload || {}).action || 'متابعة حجز تم الإنشاء').trim();
        if (!crFuResId || (!crFuNotes && !String((payload || {}).action || '').trim())) {
          return { success: false, message: 'VALIDATION_ERROR: معرف الحجز ونص المتابعة مطلوبان.', data: null, error: 'VALIDATION_ERROR' };
        }
        var crFuRec = (db.reservations || []).find(function (r) { return r && !r.deletedAt && r.id === crFuResId; });
        if (!crFuRec) return { success: false, message: 'NOT_FOUND: الحجز غير موجود.', data: null, error: 'NOT_FOUND' };
        if (!core.isCreatedWorkflowPending(crFuRec)) {
          return { success: false, message: 'VALIDATION_ERROR: هذا الحجز لم يعد ضمن قائمة تم الإنشاء.', data: null, error: 'VALIDATION_ERROR' };
        }
        var isPrivFuUpd = session.role === 'developer' || session.role === 'general_manager' || session.role === 'supervisor';
        if (crFuRec.createdClaimedById && crFuRec.createdClaimedById !== session.employeeId && !isPrivFuUpd) {
          return { success: false, message: 'FORBIDDEN: هذا الحجز مستلم لدى موظف آخر.', data: null, error: 'FORBIDDEN' };
        }
        var nowFuCr = new Date();
        var nowFuCrIso = nowFuCr.toISOString();
        var crFuObj = {
          id: genId('FU'),
          reservationId: crFuRec.id,
          reservationNumber: crFuRec.reservationNumber,
          customerName: crFuRec.customerName,
          employeeId: session.employeeId,
          employeeName: session.user.name,
          status: crFuRec.internalStatus || 'تم الإنشاء',
          action: crFuAction,
          notes: crFuNotes,
          followUpDate: nowFuCrIso.slice(0, 10),
          followUpTime: nowFuCrIso.slice(11, 16),
          createdAt: nowFuCrIso,
          updatedAt: nowFuCrIso
        };
        db.followUps.unshift(crFuObj);
        var lastFuTxt = crFuAction + (crFuNotes ? ' — ' + crFuNotes : '');
        crFuRec.lastUpdateText = lastFuTxt;
        crFuRec.lastUpdatedById = session.employeeId;
        crFuRec.lastUpdatedByName = session.user.name;
        crFuRec.lastUpdatedAt = nowFuCrIso;
        crFuRec.updatedAt = nowFuCrIso;
        crFuRec.isFollowed = true;
        if (!Array.isArray(db.createdReservationHistory)) db.createdReservationHistory = [];
        db.createdReservationHistory.unshift({
          id: genId('CRH'),
          reservationId: crFuRec.id,
          sourceReservationId: crFuRec.sourceReservationId || crFuRec.reservationNumber,
          reservationNumber: crFuRec.reservationNumber,
          eventType: 'followup_logged',
          fromState: crFuRec.createdWorkflowState || 'claimed',
          toState: crFuRec.createdWorkflowState || 'claimed',
          apiStatusCode: crFuRec.createdSourceStatus || 'created',
          actorId: session.employeeId,
          actorName: session.user.name,
          notes: lastFuTxt,
          createdAt: nowFuCrIso
        });
        appendSandboxActivity(db, session.user, 'تسجيل متابعة لحجز تم الإنشاء', 'FollowUp', crFuRec.reservationNumber, lastFuTxt);
        saveSandboxDb(db);
        return {
          success: true,
          message: 'تم تسجيل ملاحظة المتابعة بنجاح (بانتظار تأكيد Rental Gate API).',
          data: { followUp: crFuObj, reservation: crFuRec },
          error: null
        };
      }

      case 'syncCreatedReservations': {
        return {
          success: true,
          message: 'تمت مزامنة قائمة تم الإنشاء (وضع المحاكاة المحلي).',
          data: {
            fetchedCount: (db.reservations || []).filter(function (r) { return r && !r.deletedAt && core.isCreatedWorkflowPending(r); }).length,
            insertedCount: 0,
            updatedCount: 0,
            skippedNonCreated: 0,
            pagesFetched: 1,
            reconcileCheckedCount: 0,
            transferredCount: 0,
            closedCount: 0,
            failedChecks: 0,
            endpointSupported: true,
            complete: true,
            syncedAt: new Date().toISOString()
          },
          error: null
        };
      }

      case 'assignEmployees': {
        if (!core.canUserPerform(session.user, 'assign_employees')) {
          return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية إسناد الحجوزات.', data: null, error: 'FORBIDDEN' };
        }
        var targetRes = db.reservations.find(function (r) { return r.id === payload.reservationId; });
        if (!targetRes) return { success: false, message: 'الحجز غير موجود.', data: null, error: 'NOT_FOUND' };
        if (core.isCreatedWorkflowPending && core.isCreatedWorkflowPending(targetRes)) {
          return {
            success: false,
            message: 'FORBIDDEN_MANUAL_ACTION: يتم تحديد المسؤول عن حجز تم الإنشاء عبر الاستلام المباشر فقط.',
            data: null,
            error: 'FORBIDDEN_MANUAL_ACTION'
          };
        }

        var prevIds = targetRes.assignedEmployeeIds || [];
        db.assignments.forEach(function (a) {
          if (a.reservationId === targetRes.id && a.status === 'active') {
            a.status = 'reassigned';
            a.updatedAt = new Date().toISOString();
          }
        });

        var nextIds = [];
        var nextNames = [];
        (payload.employeeIds || []).forEach(function (eid, idx) {
          var emp = db.employees.find(function (e) { return e.id === eid && e.status === 'active'; });
          if (emp && nextIds.indexOf(emp.id) === -1) {
            nextIds.push(emp.id);
            nextNames.push(emp.name);
            db.assignments.push({
              id: genId('ASN'),
              reservationId: targetRes.id,
              reservationNumber: targetRes.reservationNumber,
              employeeId: emp.id,
              employeeName: emp.name,
              assignedById: session.employeeId,
              assignedByName: session.user.name,
              roleType: idx === 0 ? 'primary' : 'collaborator',
              status: 'active',
              assignedAt: new Date().toISOString(),
              updatedAt: new Date().toISOString()
            });
            var isReassign = prevIds.length > 0 && prevIds.indexOf(emp.id) === -1;
            pushSandboxNotification(
              db,
              emp.id,
              emp.role,
              isReassign ? 'reassignment' : 'new_assignment',
              isReassign ? 'إعادة توزيع حجز' : 'إسناد حجز جديد',
              'تم إسناد الحجز رقم ' + targetRes.reservationNumber + ' (' + targetRes.customerName + ') إليك.',
              'Reservation',
              targetRes.id
            );
          }
        });

        targetRes.assignedEmployeeIds = nextIds;
        targetRes.assignedEmployeeNames = nextNames;
        targetRes.updatedAt = new Date().toISOString();
        appendSandboxActivity(db, session.user, prevIds.length > 0 ? 'إعادة توزيع حجز' : 'إسناد حجز', 'Reservation', targetRes.reservationNumber, 'إسناد إلى: ' + (nextNames.join('، ') || 'غير مسند'));
        saveSandboxDb(db);
        return { success: true, message: 'تم تحديث إسناد الموظفين.', data: { assignedEmployeeIds: nextIds, assignedEmployeeNames: nextNames }, error: null };
      }

      case 'removeAssignment': {
        if (!core.canUserPerform(session.user, 'assign_employees')) {
          return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية.', data: null, error: 'FORBIDDEN' };
        }
        var rRem = db.reservations.find(function (r) { return r.id === payload.reservationId; });
        if (!rRem) return { success: false, message: 'الحجز غير موجود.', data: null, error: 'NOT_FOUND' };
        db.assignments.forEach(function (a) {
          if (a.reservationId === rRem.id && a.employeeId === payload.employeeId && a.status === 'active') {
            a.status = 'removed';
            a.updatedAt = new Date().toISOString();
          }
        });
        var keptIds = [];
        var keptNames = [];
        (rRem.assignedEmployeeIds || []).forEach(function (id, idx) {
          if (id !== payload.employeeId) {
            keptIds.push(id);
            if (rRem.assignedEmployeeNames[idx]) keptNames.push(rRem.assignedEmployeeNames[idx]);
          }
        });
        rRem.assignedEmployeeIds = keptIds;
        rRem.assignedEmployeeNames = keptNames;
        appendSandboxActivity(db, session.user, 'إزالة موظف من المتابعة', 'Reservation', rRem.reservationNumber, 'إزالة موظف من المتابعة');
        saveSandboxDb(db);
        return { success: true, message: 'تمت إزالة الموظف.', data: { assignedEmployeeIds: keptIds, assignedEmployeeNames: keptNames }, error: null };
      }

      case 'claimReservation': {
        var rClm = db.reservations.find(function (r) { return r.id === payload.reservationId; });
        if (!rClm) return { success: false, message: 'الحجز غير موجود.', data: null, error: 'NOT_FOUND' };
        if (core.isCreatedWorkflowPending && core.isCreatedWorkflowPending(rClm)) {
          return sandboxExecute('claimCreatedReservation', token, payload);
        }
        var clmRes = core.claimReservationRecord(rClm, session.user);
        rClm.assignedEmployeeIds = clmRes.assignedEmployeeIds;
        rClm.assignedEmployeeNames = clmRes.assignedEmployeeNames;
        rClm.updatedAt = new Date().toISOString();
        if (clmRes.added) {
          db.assignments.push({
            id: genId('ASN'),
            reservationId: rClm.id,
            reservationNumber: rClm.reservationNumber,
            employeeId: session.employeeId,
            employeeName: session.user.name,
            assignedById: session.employeeId,
            assignedByName: session.user.name,
            roleType: rClm.assignedEmployeeIds.length === 1 ? 'primary' : 'collaborator',
            status: 'active',
            assignedAt: rClm.updatedAt,
            updatedAt: rClm.updatedAt
          });
          appendSandboxActivity(db, session.user, 'استلام حجز', 'Reservation', rClm.reservationNumber, 'استلام ذاتي بواسطة ' + session.user.name);
        }
        saveSandboxDb(db);
        return { success: true, message: 'تم استلام الحجز وإضافته لقائمتك بنجاح.', data: { assignedEmployeeIds: rClm.assignedEmployeeIds, assignedEmployeeNames: rClm.assignedEmployeeNames }, error: null };
      }

      case 'unclaimReservation': {
        var rUnc = db.reservations.find(function (r) { return r.id === payload.reservationId; });
        if (!rUnc) return { success: false, message: 'الحجز غير موجود.', data: null, error: 'NOT_FOUND' };
        if (core.isCreatedWorkflowPending && core.isCreatedWorkflowPending(rUnc)) {
          return sandboxExecute('unclaimCreatedReservation', token, payload);
        }
        var uncRes = core.unclaimReservationRecord(rUnc, session.employeeId);
        db.assignments.forEach(function (a) {
          if (a.reservationId === rUnc.id && a.employeeId === session.employeeId && a.status === 'active') {
            a.status = 'unclaimed';
            a.updatedAt = new Date().toISOString();
          }
        });
        rUnc.assignedEmployeeIds = uncRes.assignedEmployeeIds;
        rUnc.assignedEmployeeNames = uncRes.assignedEmployeeNames;
        rUnc.updatedAt = new Date().toISOString();
        appendSandboxActivity(db, session.user, 'إلغاء استلام حجز', 'Reservation', rUnc.reservationNumber, 'إلغاء الاستلام الذاتي بواسطة ' + session.user.name);
        saveSandboxDb(db);
        return { success: true, message: 'تم إلغاء استلام الحجز من حسابك.', data: { assignedEmployeeIds: rUnc.assignedEmployeeIds, assignedEmployeeNames: rUnc.assignedEmployeeNames }, error: null };
      }

      case 'quickUpdateReservationStatus': {
        var rQst = db.reservations.find(function (r) { return r.id === payload.reservationId; });
        if (!rQst) return { success: false, message: 'الحجز غير موجود.', data: null, error: 'NOT_FOUND' };
        if (core.isCreatedWorkflowPending && core.isCreatedWorkflowPending(rQst)) {
          return {
            success: false,
            message: 'FORBIDDEN_MANUAL_ACTION: لا يمكن تغيير حالة حجز في قائمة تم الإنشاء يدوياً؛ يتم التحويل تلقائياً بعد تأكيد الحالة من Rental Gate API.',
            data: null,
            error: 'FORBIDDEN_MANUAL_ACTION'
          };
        }
        if ((core.isManualBlockedWorkflowStatus && core.isManualBlockedWorkflowStatus(payload.status)) ||
            (core.isInactiveReservation && core.isInactiveReservation(rQst))) {
          return {
            success: false,
            message: 'FORBIDDEN_MANUAL_ACTION: لا يمكن رفض أو إلغاء الحجوزات أو تعديل حالة الحجوزات غير النشطة يدوياً.',
            data: null,
            error: 'FORBIDDEN_MANUAL_ACTION'
          };
        }
        if (!payload.status || !core.isValidWorkflowStatus(payload.status)) {
          return { success: false, message: 'حالة الحجز غير صالحة.', data: null, error: 'VALIDATION' };
        }
        var nowQstRp = toRiyadhParts();
        var noteQst = String(payload.note || '').trim();
        var actionQst = 'تحديث سريع للحالة إلى: ' + payload.status;
        var prevQstStatus = rQst.internalStatus || '';
        var fuQst = {
          id: genId('FU'),
          reservationId: rQst.id,
          reservationNumber: rQst.reservationNumber,
          customerName: rQst.customerName,
          employeeId: session.employeeId,
          employeeName: session.user.name,
          status: payload.status,
          action: actionQst,
          notes: noteQst,
          followUpDate: nowQstRp.date,
          followUpTime: nowQstRp.time,
          createdAt: nowQstRp.iso
        };
        db.followUps.unshift(fuQst);
        db.followUpHistory.unshift({
          id: genId('FUH'),
          followUpId: fuQst.id,
          reservationId: rQst.id,
          reservationNumber: rQst.reservationNumber,
          employeeId: session.employeeId,
          employeeName: session.user.name,
          changeType: 'quick_status_update',
          previousStatus: prevQstStatus,
          newStatus: payload.status,
          previousAction: '',
          newAction: actionQst,
          previousNotes: '',
          newNotes: noteQst,
          changedAt: fuQst.createdAt
        });
        rQst.internalStatus = payload.status;
        rQst.lastUpdateText = noteQst ? (actionQst + ' — ' + noteQst) : actionQst;
        rQst.lastUpdatedById = session.employeeId;
        rQst.lastUpdatedByName = session.user.name;
        rQst.lastUpdatedAt = fuQst.createdAt;
        rQst.updatedAt = fuQst.createdAt;
        rQst.statusHistory = core.appendStatusStageEntry(rQst.statusHistory, {
          source: 'quick_status',
          previousStatus: prevQstStatus,
          newStatus: payload.status,
          changedAt: fuQst.createdAt,
          changedById: session.employeeId,
          changedByName: session.user.name,
          note: rQst.lastUpdateText
        });
        var empQst = db.employees.find(function (e) { return e.id === session.employeeId; });
        if (empQst) empQst.lastActivity = fuQst.createdAt;
        appendSandboxActivity(
          db,
          session.user,
          'تعديل حالة',
          'Reservation',
          rQst.reservationNumber,
          'تحديث مباشر إلى: ' + payload.status + (noteQst ? ' | ' + noteQst : ''),
          prevQstStatus !== payload.status
            ? [{ field: 'internalStatus', label: 'حالة المتابعة', before: prevQstStatus || '-', after: payload.status }]
            : []
        );
        dispatchSandboxMentionNotifications(db, session.user, [noteQst], 'Reservation', rQst.id, rQst.reservationNumber);
        saveSandboxDb(db);
        return { success: true, message: 'تم تحديث حالة الحجز بنجاح.', data: { reservation: rQst, followUp: fuQst }, error: null };
      }

      case 'updateReservationDetails': {
        if (!core.canUserPerform(session.user, 'edit_reservation_details')) {
          return { success: false, message: 'FORBIDDEN: صلاحية المشرف أو المدير العام فقط.', data: null, error: 'FORBIDDEN' };
        }
        var rEdit = db.reservations.find(function (r) { return r.id === payload.reservationId; });
        if (!rEdit) return { success: false, message: 'الحجز غير موجود.', data: null, error: 'NOT_FOUND' };
        var beforeEditSnap = Object.assign({}, rEdit);
        var prevEditStatus = rEdit.internalStatus || '';
        [
          'customerName', 'customerPhone', 'customerEmail', 'customerIdNumber',
          'companyName', 'branchName', 'deliverBranchName', 'carName', 'carCategory',
          'plateNumber', 'startDate', 'startTime', 'originalEndDate', 'originalEndTime',
          'endDate', 'endTime', 'extendedUntilDate', 'extendedUntilTime',
          'pickupTypeAr', 'returnTypeAr', 'paymentMethod', 'paymentStatus', 'lastUpdateText'
        ].forEach(function (field) {
          if (payload[field] !== undefined) rEdit[field] = String(payload[field] || '').trim();
        });
        if (payload.daysCount !== undefined) rEdit.daysCount = Math.max(1, Number(payload.daysCount || 1));
        if (payload.extendedDaysCount !== undefined) rEdit.extendedDaysCount = Math.max(0, Number(payload.extendedDaysCount || 0));
        if (payload.totalDaysCount !== undefined) rEdit.totalDaysCount = Math.max(1, Number(payload.totalDaysCount || 1));
        else rEdit.totalDaysCount = Math.max(1, Number(rEdit.daysCount || 1) + Number(rEdit.extendedDaysCount || 0));
        if (payload.extensionsCount !== undefined) rEdit.extensionsCount = Math.max(0, Number(payload.extensionsCount || 0));
        if (payload.dailyPrice !== undefined) rEdit.dailyPrice = Number(payload.dailyPrice || 0);
        if (payload.discountAmount !== undefined) rEdit.discountAmount = Number(payload.discountAmount || 0);
        if (payload.vatAmount !== undefined) rEdit.vatAmount = Number(payload.vatAmount || 0);
        if (payload.baseAmount !== undefined) rEdit.baseAmount = Number(payload.baseAmount || 0);
        if (payload.extensionsAmount !== undefined) {
          rEdit.extensionsAmount = Number(payload.extensionsAmount || 0);
          rEdit.hasExtensions = rEdit.extensionsAmount > 0 || Number(rEdit.extensionsCount || 0) > 0;
        }
        if (payload.totalAmount !== undefined) rEdit.totalAmount = Number(payload.totalAmount || 0);
        if (payload.internalStatus && core.isValidWorkflowStatus(payload.internalStatus)) {
          rEdit.internalStatus = payload.internalStatus;
        }
        if (payload.priority && core.PROBLEM_PRIORITIES.indexOf(payload.priority) !== -1) {
          rEdit.priority = payload.priority;
        }
        var nowEditIso = new Date().toISOString();
        rEdit.lastUpdatedById = session.employeeId;
        rEdit.lastUpdatedByName = session.user.name;
        rEdit.lastUpdatedAt = nowEditIso;
        rEdit.updatedAt = nowEditIso;
        if (rEdit.internalStatus && rEdit.internalStatus !== prevEditStatus) {
          rEdit.statusHistory = core.appendStatusStageEntry(rEdit.statusHistory, {
            source: 'supervisor_edit',
            previousStatus: prevEditStatus,
            newStatus: rEdit.internalStatus,
            changedAt: nowEditIso,
            changedById: session.employeeId,
            changedByName: session.user.name,
            note: rEdit.lastUpdateText || ('تعديل الحالة إلى: ' + rEdit.internalStatus)
          });
        }
        var editDiffs = (core && core.computeAuditFieldDiffs) ? core.computeAuditFieldDiffs(beforeEditSnap, rEdit, [
          { field: 'customerName', label: 'العميل' },
          { field: 'customerPhone', label: 'الجوال' },
          { field: 'carName', label: 'السيارة' },
          { field: 'plateNumber', label: 'اللوحة' },
          { field: 'startDate', label: 'تاريخ الاستلام' },
          { field: 'startTime', label: 'وقت الاستلام' },
          { field: 'endDate', label: 'تاريخ التسليم' },
          { field: 'endTime', label: 'وقت التسليم' },
          { field: 'extendedUntilDate', label: 'التمديد لحد' },
          { field: 'internalStatus', label: 'حالة المتابعة' },
          { field: 'priority', label: 'الأولوية' },
          { field: 'totalAmount', label: 'المبلغ الإجمالي' },
          { field: 'paymentStatus', label: 'حالة الدفع' }
        ]) : [];
        appendSandboxActivity(db, session.user, 'تعديل تفاصيل الحجز', 'Reservation', rEdit.reservationNumber, 'تعديل تفاصيل الحجز بواسطة ' + session.user.name, editDiffs);
        saveSandboxDb(db);
        return { success: true, message: 'تم حفظ تعديلات تفاصيل الحجز.', data: rEdit, error: null };
      }

      case 'saveReservationPinnedNote': {
        if (!core.canUserPerform(session.user, 'pin_reservation_note') ||
            (!core.isPrivilegedRole(session.role) && session.role !== 'supervisor')) {
          return { success: false, message: 'FORBIDDEN: إضافة الملاحظة المثبتة متاحة للمبرمج والمشرف والمدير العام فقط.', data: null, error: 'FORBIDDEN' };
        }
        var rPinTarget = db.reservations.find(function (r) { return r.id === payload.reservationId; });
        if (!rPinTarget) return { success: false, message: 'الحجز غير موجود.', data: null, error: 'NOT_FOUND' };
        var prevPinNote = String(rPinTarget.pinnedNote || '');
        var cleanPinNote = String(payload.note || '').trim();
        var nowPinIso = new Date().toISOString();
        rPinTarget.pinnedNote = cleanPinNote;
        rPinTarget.pinnedNoteById = cleanPinNote ? session.employeeId : '';
        rPinTarget.pinnedNoteByName = cleanPinNote ? session.user.name : '';
        rPinTarget.pinnedNoteUpdatedAt = cleanPinNote ? nowPinIso : '';
        rPinTarget.updatedAt = nowPinIso;
        appendSandboxActivity(
          db,
          session.user,
          cleanPinNote ? 'تثبيت ملاحظة على الحجز' : 'إزالة الملاحظة المثبتة',
          'Reservation',
          rPinTarget.reservationNumber,
          cleanPinNote ? cleanPinNote.slice(0, 140) : 'إزالة الملاحظة المثبتة',
          prevPinNote !== cleanPinNote
            ? [{ field: 'pinnedNote', label: 'ملاحظة المشرف', before: prevPinNote || '-', after: cleanPinNote || '(تمت الإزالة)' }]
            : []
        );
        saveSandboxDb(db);
        return {
          success: true,
          message: cleanPinNote ? 'تم حفظ الملاحظة المثبتة على الحجز.' : 'تمت إزالة الملاحظة المثبتة.',
          data: { reservation: rPinTarget },
          error: null
        };
      }

      case 'recordNoAnswerFollowUp': {
        if (!core.canUserPerform(session.user, 'add_followup')) {
          return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية تسجيل المتابعة.', data: null, error: 'FORBIDDEN' };
        }
        var rNa = db.reservations.find(function (r) { return r.id === payload.reservationId; });
        if (!rNa) return { success: false, message: 'الحجز غير موجود.', data: null, error: 'NOT_FOUND' };
        var nextNaCount = Math.max(0, Math.floor(Number(rNa.noAnswerCount || 0))) + 1;
        var nowNaRp = toRiyadhParts();
        var nowNaIso = nowNaRp.iso;
        var naStatus = String(rNa.internalStatus || 'تم الإنشاء');
        var naAction = core.buildNoAnswerActionText(nextNaCount, 'ar');
        var naNotes = String(payload.note || payload.notes || '').trim();
        var naFu = {
          id: genId('FU'),
          reservationId: rNa.id,
          reservationNumber: rNa.reservationNumber,
          customerName: rNa.customerName,
          employeeId: session.employeeId,
          employeeName: session.user.name,
          status: naStatus,
          action: naAction,
          notes: naNotes,
          followUpDate: nowNaRp.date,
          followUpTime: nowNaRp.time,
          createdAt: nowNaIso
        };
        db.followUps.unshift(naFu);
        db.followUpHistory.unshift({
          id: genId('FUH'),
          followUpId: naFu.id,
          reservationId: rNa.id,
          reservationNumber: rNa.reservationNumber,
          employeeId: session.employeeId,
          employeeName: session.user.name,
          changeType: 'no_answer_attempt',
          previousStatus: naStatus,
          newStatus: naStatus,
          previousAction: '',
          newAction: naAction,
          previousNotes: '',
          newNotes: naNotes,
          changedAt: nowNaIso
        });
        rNa.noAnswerCount = nextNaCount;
        rNa.lastUpdateText = naNotes ? (naAction + ' — ' + naNotes) : naAction;
        rNa.lastUpdatedById = session.employeeId;
        rNa.lastUpdatedByName = session.user.name;
        rNa.lastUpdatedAt = nowNaIso;
        rNa.updatedAt = nowNaIso;
        rNa.isFollowed = true;
        var empNa = db.employees.find(function (e) { return e.id === session.employeeId; });
        if (empNa) empNa.lastActivity = nowNaIso;
        appendSandboxActivity(db, session.user, 'تسجيل محاولة اتصال - لم يرد', 'FollowUp', rNa.reservationNumber, rNa.lastUpdateText);
        if (naNotes) {
          dispatchSandboxMentionNotifications(db, session.user, [naNotes], 'Reservation', rNa.id, rNa.reservationNumber);
        }
        saveSandboxDb(db);
        return {
          success: true,
          message: 'تم تسجيل محاولة الاتصال (لم يرد #' + nextNaCount + ').',
          data: { reservation: rNa, followUp: naFu, noAnswerCount: nextNaCount },
          error: null
        };
      }

      case 'togglePinnedCriticalReservation': {
        var pinResId = String(payload.reservationId || '').trim();
        if (!pinResId) return { success: false, message: 'VALIDATION_ERROR: معرف الحجز مطلوب.', data: null, error: 'VALIDATION_ERROR' };
        var rPinCrit = db.reservations.find(function (r) { return r.id === pinResId; });
        if (!rPinCrit) return { success: false, message: 'NOT_FOUND: الحجز غير موجود.', data: null, error: 'NOT_FOUND' };
        var maxCriticalPins = (core && core.MAX_PINNED_CRITICAL_RESERVATIONS) || 3;
        var pinSettingKey = 'pinned_res_u_' + session.employeeId;
        var curPinArr = Array.isArray(db.settings[pinSettingKey])
          ? db.settings[pinSettingKey].map(function (x) { return String(x || '').trim(); }).filter(Boolean)
          : [];
        var alreadyPinned = curPinArr.indexOf(pinResId) !== -1;
        var shouldPinCrit = typeof payload.pin === 'boolean' ? payload.pin : (typeof payload.pinned === 'boolean' ? payload.pinned : !alreadyPinned);
        var nextPinArr;
        if (shouldPinCrit) {
          if (alreadyPinned) {
            nextPinArr = curPinArr;
          } else if (curPinArr.length >= maxCriticalPins) {
            return {
              success: false,
              message: 'VALIDATION_ERROR: الحد الأقصى لتثبيت الحجوزات الحرجة هو ' + maxCriticalPins + ' حجوزات فقط — قم بإلغاء تثبيت حجز أولاً.',
              data: null,
              error: 'VALIDATION_ERROR'
            };
          } else {
            nextPinArr = [pinResId].concat(curPinArr);
          }
        } else {
          nextPinArr = curPinArr.filter(function (id) { return id !== pinResId; });
        }
        db.settings[pinSettingKey] = nextPinArr;
        appendSandboxActivity(
          db,
          session.user,
          shouldPinCrit ? 'تثبيت حجز حرج' : 'إلغاء تثبيت حجز حرج',
          'Reservation',
          rPinCrit.reservationNumber,
          shouldPinCrit ? ('تثبيت (' + nextPinArr.length + '/' + maxCriticalPins + ')') : 'إلغاء التثبيت'
        );
        saveSandboxDb(db);
        return {
          success: true,
          message: shouldPinCrit ? 'تم تثبيت الحجز في أعلى متابعاتي.' : 'تم إلغاء تثبيت الحجز.',
          data: { pinnedCriticalIds: nextPinArr, isPinned: shouldPinCrit },
          error: null
        };
      }

      case 'addFollowUp': {
        var rFu = db.reservations.find(function (r) { return r.id === payload.reservationId; });
        if (!rFu) return { success: false, message: 'الحجز غير موجود.', data: null, error: 'NOT_FOUND' };
        if (core.isCreatedWorkflowPending && core.isCreatedWorkflowPending(rFu)) {
          return sandboxExecute('updateCreatedReservationFollowUp', token, {
            reservationId: rFu.id,
            action: String(payload.action || 'متابعة حجز تم الإنشاء').trim(),
            notes: String(payload.notes || '').trim()
          });
        }
        if (!payload.status || !core.isValidWorkflowStatus(payload.status)) {
          return { success: false, message: 'يرجى اختيار حالة متابعة صالحة.', data: null, error: 'VALIDATION' };
        }
        if (!String(payload.action || '').trim()) {
          return { success: false, message: 'يرجى كتابة الإجراء المتخذ.', data: null, error: 'VALIDATION' };
        }
        var nowFuRp = toRiyadhParts();
        var prevFuResStatus = rFu.internalStatus || '';
        var newFu = {
          id: genId('FU'),
          reservationId: rFu.id,
          reservationNumber: rFu.reservationNumber,
          customerName: rFu.customerName,
          employeeId: session.employeeId,
          employeeName: session.user.name,
          status: payload.status,
          action: String(payload.action).trim(),
          notes: String(payload.notes || '').trim(),
          followUpDate: nowFuRp.date,
          followUpTime: nowFuRp.time,
          createdAt: nowFuRp.iso
        };
        db.followUps.unshift(newFu);
        db.followUpHistory.unshift({
          id: genId('FUH'),
          followUpId: newFu.id,
          reservationId: rFu.id,
          reservationNumber: rFu.reservationNumber,
          employeeId: session.employeeId,
          employeeName: session.user.name,
          changeType: 'created',
          previousStatus: prevFuResStatus,
          newStatus: newFu.status,
          previousAction: '',
          newAction: newFu.action,
          previousNotes: '',
          newNotes: newFu.notes,
          changedAt: newFu.createdAt
        });
        var changedStatus = prevFuResStatus !== newFu.status;
        rFu.internalStatus = newFu.status;
        rFu.lastUpdateText = newFu.action + (newFu.notes ? ' — ' + newFu.notes : '');
        rFu.lastUpdatedById = session.employeeId;
        rFu.lastUpdatedByName = session.user.name;
        rFu.lastUpdatedAt = newFu.createdAt;
        rFu.updatedAt = newFu.createdAt;
        if (changedStatus || !Array.isArray(rFu.statusHistory) || rFu.statusHistory.length === 0) {
          rFu.statusHistory = core.appendStatusStageEntry(rFu.statusHistory, {
            source: 'followup',
            previousStatus: prevFuResStatus,
            newStatus: newFu.status,
            changedAt: newFu.createdAt,
            changedById: session.employeeId,
            changedByName: session.user.name,
            note: rFu.lastUpdateText
          });
        }

        var empSelf = db.employees.find(function (e) { return e.id === session.employeeId; });
        if (empSelf) empSelf.lastActivity = newFu.createdAt;

        appendSandboxActivity(db, session.user, changedStatus ? 'تعديل حالة' : 'إضافة متابعة', 'Reservation', rFu.reservationNumber, 'الحالة: ' + newFu.status + ' | ' + newFu.action);
        if (newFu.notes) {
          appendSandboxActivity(db, session.user, 'إضافة ملاحظة', 'Reservation', rFu.reservationNumber, newFu.notes);
        }
        (rFu.assignedEmployeeIds || []).forEach(function (eid) {
          if (eid !== session.employeeId) {
            pushSandboxNotification(
              db, eid, '', changedStatus ? 'status_change' : 'reservation_update',
              changedStatus ? 'تغيير حالة حجز' : 'تحديث متابعة على حجز مشترك',
              session.user.name + ' حدّث الحجز ' + rFu.reservationNumber + ' إلى: ' + newFu.status,
              'Reservation', rFu.id
            );
          }
        });
        dispatchSandboxMentionNotifications(db, session.user, [newFu.action, newFu.notes], 'Reservation', rFu.id, rFu.reservationNumber);
        saveSandboxDb(db);
        return { success: true, message: 'تم حفظ المتابعة بنجاح.', data: newFu, error: null };
      }

      case 'updateFollowUp': {
        var fuEdit = db.followUps.find(function (f) { return f.id === payload.followUpId; });
        if (!fuEdit) return { success: false, message: 'سجل المتابعة غير موجود.', data: null, error: 'NOT_FOUND' };
        if (fuEdit.employeeId !== session.employeeId && !core.canUserPerform(session.user, 'edit_any_followup')) {
          return { success: false, message: 'FORBIDDEN: لا يمكنك تعديل متابعة موظف آخر.', data: null, error: 'FORBIDDEN' };
        }
        if (payload.status && core.isValidWorkflowStatus(payload.status)) fuEdit.status = payload.status;
        if (payload.action && String(payload.action).trim()) fuEdit.action = String(payload.action).trim();
        if (payload.notes !== undefined) fuEdit.notes = String(payload.notes || '').trim();
        if (payload.syncToReservation) {
          var parentRes = db.reservations.find(function (r) { return r.id === fuEdit.reservationId; });
          if (parentRes) {
            var prevParentSt = parentRes.internalStatus || '';
            var nowUpdIso = new Date().toISOString();
            parentRes.internalStatus = fuEdit.status;
            parentRes.lastUpdateText = fuEdit.action + (fuEdit.notes ? ' — ' + fuEdit.notes : '');
            parentRes.lastUpdatedById = session.employeeId;
            parentRes.lastUpdatedByName = session.user.name;
            parentRes.lastUpdatedAt = nowUpdIso;
            parentRes.updatedAt = nowUpdIso;
            if (prevParentSt !== fuEdit.status) {
              parentRes.statusHistory = core.appendStatusStageEntry(parentRes.statusHistory, {
                source: 'followup',
                previousStatus: prevParentSt,
                newStatus: fuEdit.status,
                changedAt: nowUpdIso,
                changedById: session.employeeId,
                changedByName: session.user.name,
                note: parentRes.lastUpdateText
              });
            }
          }
        }
        appendSandboxActivity(db, session.user, 'تحديث متابعة', 'FollowUp', fuEdit.id, 'تعديل متابعة الحجز ' + fuEdit.reservationNumber);
        dispatchSandboxMentionNotifications(db, session.user, [fuEdit.action, fuEdit.notes], 'Reservation', fuEdit.reservationId, fuEdit.reservationNumber);
        saveSandboxDb(db);
        return { success: true, message: 'تم تعديل المتابعة بنجاح.', data: fuEdit, error: null };
      }

      case 'deleteFollowUp': {
        var delFuIdSb = String(payload.followUpId || payload.id || '').trim();
        if (!delFuIdSb) return { success: false, message: 'معرف المتابعة مطلوب.', data: null, error: 'VALIDATION_ERROR' };
        var fuIdx = db.followUps.findIndex(function (f) { return f.id === delFuIdSb; });
        if (fuIdx === -1) return { success: false, message: 'سجل المتابعة غير موجود.', data: null, error: 'NOT_FOUND' };
        var targetFu = db.followUps[fuIdx];
        if (targetFu.employeeId !== session.employeeId && !core.canUserPerform(session.user, 'edit_any_followup')) {
          return { success: false, message: 'FORBIDDEN: لا يمكنك حذف متابعة موظف آخر.', data: null, error: 'FORBIDDEN' };
        }
        db.followUps.splice(fuIdx, 1);
        if (Array.isArray(db.followUpHistory)) {
          db.followUpHistory = db.followUpHistory.filter(function (h) { return h && h.followUpId !== delFuIdSb; });
        }
        var remResFusSb = db.followUps
          .filter(function (f) { return f && f.reservationId === targetFu.reservationId; })
          .sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
        var latestRemFuSb = remResFusSb[0] || null;
        var parentResDel = db.reservations.find(function (r) { return r && r.id === targetFu.reservationId; });
        if (parentResDel) {
          var nowDelFuIso = new Date().toISOString();
          parentResDel.lastUpdateText = latestRemFuSb ? (String(latestRemFuSb.action || '') + (latestRemFuSb.notes ? (' — ' + latestRemFuSb.notes) : '')) : '';
          parentResDel.lastUpdatedById = latestRemFuSb ? latestRemFuSb.employeeId : '';
          parentResDel.lastUpdatedByName = latestRemFuSb ? latestRemFuSb.employeeName : '';
          parentResDel.lastUpdatedAt = latestRemFuSb ? latestRemFuSb.createdAt : '';
          parentResDel.updatedAt = nowDelFuIso;
          if (!core.isInactiveReservation || !core.isInactiveReservation(parentResDel)) {
            parentResDel.internalStatus = (latestRemFuSb && latestRemFuSb.status) ? latestRemFuSb.status : 'بانتظار المتابعة';
          }
        }
        appendSandboxActivity(db, session.user, 'حذف متابعة', 'FollowUp', targetFu.reservationNumber || delFuIdSb, (targetFu.employeeName || '-') + ' | ' + String(targetFu.action || '').slice(0, 80));
        saveSandboxDb(db);
        return {
          success: true,
          message: 'تم حذف المتابعة بنجاح.',
          data: {
            id: delFuIdSb,
            deleted: true,
            reservationId: targetFu.reservationId || '',
            reservationNumber: targetFu.reservationNumber || '',
            remainingFollowUpsCount: remResFusSb.length,
            latestFollowUp: latestRemFuSb,
            isFollowed: remResFusSb.length > 0
          },
          error: null
        };
      }

      case 'getMyFollowUps': {
        var myMentionFus = (core && core.filterMentionFollowUps)
          ? core.filterMentionFollowUps(db.followUps, session.user, db.employees)
          : [];
        var rawUserPins = db.settings['pinned_res_u_' + session.employeeId];
        var myPinnedIds = Array.isArray(rawUserPins)
          ? rawUserPins.slice(0, (core && core.MAX_PINNED_CRITICAL_RESERVATIONS) || 3)
          : [];
        var myFusList = db.followUps.filter(function (f) { return f && !f.deletedAt && f.employeeId === session.employeeId; });
        var openProbMap = {};
        (db.problems || []).forEach(function (pr) {
          if (pr && !pr.deletedAt && pr.status !== 'تم الحل' && pr.status !== 'مغلقة' && pr.reservationId) {
            openProbMap[pr.reservationId] = true;
          }
        });
        var savedOrderMap = (db.followupCardOrders && db.followupCardOrders[session.employeeId]) || {};
        var todayRef = todayIso(0);
        var myAssignedList = db.reservations
          .filter(function (r) {
            return r && !r.deletedAt &&
              !(core && core.isCreatedWorkflowPending && core.isCreatedWorkflowPending(r)) &&
              String(r.createdWorkflowState || '') !== 'closed' &&
              (r.assignedEmployeeIds || []).indexOf(session.employeeId) !== -1;
          })
          .map(function (r) {
            var ordEntry = savedOrderMap[r.id];
            var hasOpenProb = Boolean(r.hasProblem || openProbMap[r.id]);
            var catObj = (core && core.classifyFollowUpCard)
              ? core.classifyFollowUpCard(r, { hasOpenProblem: hasOpenProb, referenceDate: todayRef })
              : null;
            return Object.assign({}, r, {
              kanbanPosition: ordEntry ? Number(ordEntry.sortOrder || 0) : Number(r.kanbanPosition || 0),
              cardCategory: catObj
            });
          });
        var isPrivMyFu = session.role === 'developer' || session.role === 'general_manager' || session.role === 'supervisor';
        var myCreatedQueueCnt = db.reservations.filter(function (r) {
          return r && !r.deletedAt && core && core.isCreatedWorkflowPending && core.isCreatedWorkflowPending(r) &&
            (isPrivMyFu || !r.createdClaimedById || r.createdClaimedById === session.employeeId);
        }).length;
        if (core && core.sortKanbanCardsBySavedOrder) {
          myAssignedList = core.sortKanbanCardsBySavedOrder(myAssignedList, savedOrderMap);
        }
        return {
          success: true,
          message: '',
          data: {
            followUps: myFusList,
            followUpsTotal: myFusList.length,
            mentionFollowUps: myMentionFus,
            mentionsTotal: myMentionFus.length,
            pinnedCriticalIds: myPinnedIds,
            assignedReservations: myAssignedList,
            assignedTotal: myAssignedList.length,
            createdQueueCount: myCreatedQueueCnt
          },
          error: null
        };
      }

      case 'moveFollowUpCard': {
        var mvResId = String(payload.reservationId || '').trim();
        var mvIdx = db.reservations.findIndex(function (r) { return r && !r.deletedAt && (r.id === mvResId || r.reservationNumber === mvResId); });
        if (mvIdx === -1) {
          return { success: false, message: 'NOT_FOUND: الحجز غير موجود.', data: null, error: 'NOT_FOUND' };
        }
        var mvTarget = db.reservations[mvIdx];
        if (core.isCreatedWorkflowPending && core.isCreatedWorkflowPending(mvTarget)) {
          return {
            success: false,
            message: 'FORBIDDEN_MANUAL_ACTION: لا يمكن نقل حجز في قائمة تم الإنشاء يدوياً؛ يتم التحويل تلقائياً بعد تأكيد الحالة من Rental Gate API.',
            data: null,
            error: 'FORBIDDEN_MANUAL_ACTION'
          };
        }
        var mvExpectedAt = String(payload.expectedUpdatedAt || '').trim();
        if (mvExpectedAt && mvTarget.updatedAt && mvExpectedAt !== mvTarget.updatedAt) {
          return { success: false, message: 'CONFLICT: تم تعديل البطاقة من مستخدم آخر.', data: null, error: 'CONFLICT' };
        }
        var mvNow = new Date().toISOString();
        var mvNextStatus = String(payload.targetStatus || '').trim();
        var mvPrevStatus = mvTarget.internalStatus || 'جديد';
        if (mvNextStatus && mvNextStatus !== mvPrevStatus) {
          mvTarget.internalStatus = mvNextStatus;
          mvTarget.statusHistory = (core && core.appendStatusStageEntry)
            ? core.appendStatusStageEntry(mvTarget.statusHistory || [], {
                source: 'ui_kanban',
                previousStatus: mvPrevStatus,
                newStatus: mvNextStatus,
                changedAt: mvNow,
                changedById: session.employeeId,
                changedByName: session.user.name,
                note: 'نقل البطاقة عبر لوحة كانبان'
              })
            : (mvTarget.statusHistory || []);
        }
        var mvBucket = String(payload.targetBucket || '').trim() ||
          ((core && core.resolveFollowUpKanbanBucketKey) ? core.resolveFollowUpKanbanBucketKey(mvTarget.internalStatus) : 'new');
        var mvPos = Math.max(0, Math.round(Number(payload.targetIndex || 0)));
        mvTarget.kanbanPosition = mvPos;
        mvTarget.updatedAt = mvNow;
        mvTarget.lastUpdatedAt = mvNow;
        mvTarget.lastUpdatedById = session.employeeId;
        mvTarget.lastUpdatedByName = session.user.name;

        if (!db.followupCardOrders || typeof db.followupCardOrders !== 'object') db.followupCardOrders = {};
        if (!db.followupCardOrders[session.employeeId]) db.followupCardOrders[session.employeeId] = {};
        var orderedIdsList = Array.isArray(payload.orderedIds) ? payload.orderedIds.map(String).filter(Boolean) : [mvTarget.id];
        orderedIdsList.forEach(function (cid, iOrd) {
          db.followupCardOrders[session.employeeId][cid] = {
            bucketKey: mvBucket,
            sortOrder: iOrd,
            cardType: (cid === mvTarget.id && mvTarget.cardType) ? mvTarget.cardType : ''
          };
          var oRec = db.reservations.find(function (x) { return x && x.id === cid; });
          if (oRec) oRec.kanbanPosition = iOrd;
        });

        appendSandboxActivity(
          db,
          session.user,
          'تحريك بطاقة متابعة',
          'Reservation',
          mvTarget.reservationNumber || mvTarget.id,
          'العمود: ' + mvBucket + ' · الترتيب: #' + (mvPos + 1),
          mvNextStatus && mvNextStatus !== mvPrevStatus
            ? [{ field: 'internalStatus', label: 'الحالة', before: mvPrevStatus, after: mvNextStatus }]
            : [{ field: 'kanbanPosition', label: 'الترتيب', before: '-', after: '#' + (mvPos + 1) }],
          'ui_kanban'
        );
        saveSandboxDb(db);
        return {
          success: true,
          message: 'تم حفظ ترتيب وحالة البطاقة.',
          data: {
            reservation: mvTarget,
            bucketKey: mvBucket,
            orderedIds: orderedIdsList
          },
          error: null
        };
      }

      case 'getTeamFollowUps': {
        var teamFus = (core && core.filterTeamFollowUpsList)
          ? core.filterTeamFollowUpsList(db.followUps, payload)
          : db.followUps.filter(function (f) {
              if (payload.employeeId && f.employeeId !== payload.employeeId) return false;
              if (payload.status && f.status !== payload.status) return false;
              if (payload.date && f.followUpDate !== payload.date) return false;
              return true;
            });
        var tfuTotal = teamFus.length;
        var hasTfuPage = payload && (payload.page != null || payload.pageSize != null);
        var tfuPageSize = hasTfuPage ? Math.min(200, Math.max(1, Math.round(Number(payload.pageSize || 20)))) : tfuTotal || 20;
        var tfuTotalPages = Math.max(1, Math.ceil(tfuTotal / tfuPageSize));
        var tfuPage = hasTfuPage ? Math.min(tfuTotalPages, Math.max(1, Math.round(Number(payload.page || 1)))) : 1;
        var tfuPaged = hasTfuPage ? teamFus.slice((tfuPage - 1) * tfuPageSize, tfuPage * tfuPageSize) : teamFus;
        return {
          success: true,
          message: '',
          data: { items: tfuPaged, total: tfuTotal, page: tfuPage, pageSize: tfuPageSize, totalPages: tfuTotalPages },
          error: null
        };
      }

      case 'createProblem': {
        var rPrb = payload.reservationId
          ? db.reservations.find(function (r) { return r.id === payload.reservationId || r.reservationNumber === payload.reservationId; })
          : null;
        var custPrbId = String(payload.customerId || '').trim();
        var custPrbRec = null;
        if (!rPrb && custPrbId) {
          var vAll = buildSandboxCustomersView(db, session.user);
          var matchedView = vAll.items.find(function (c) { return c.id === custPrbId || c.customerKey === custPrbId; });
          if (matchedView) custPrbRec = ensureSandboxCustomerRecord(db, matchedView);
        }
        if (!rPrb && !custPrbRec) {
          return { success: false, message: 'الحجز أو العميل غير موجود.', data: null, error: 'NOT_FOUND' };
        }
        var desc = String(payload.description || '').trim();
        var prio = payload.priority || 'متوسط';
        var ticketType = String(payload.ticketType || 'مشكلة').trim() === 'شكوى' ? 'شكوى' : 'مشكلة';
        if (!desc) return { success: false, message: 'يرجى كتابة وصف المشكلة.', data: null, error: 'VALIDATION' };

        var assignIds = (payload.assignedEmployeeIds && payload.assignedEmployeeIds.length) ? payload.assignedEmployeeIds : [session.employeeId];
        var assignNames = assignIds.map(function (id) {
          var e = db.employees.find(function (x) { return x.id === id; });
          return e ? e.name : session.user.name;
        });

        var resolvedCustId = custPrbId || (rPrb && rPrb.customerId) || '';
        if (!resolvedCustId && rPrb) {
          var keyPrb = (core && core.buildCustomerCanonicalKey)
            ? core.buildCustomerCanonicalKey({ phone: rPrb.customerPhone, email: rPrb.customerEmail, idNumber: rPrb.customerIdNumber, name: rPrb.customerName, reservationNumber: rPrb.reservationNumber })
            : '';
          if (keyPrb) {
            var vLookup = buildSandboxCustomersView(db, session.user);
            var vMatch = vLookup.items.find(function (c) { return c.customerKey === keyPrb; });
            if (vMatch) resolvedCustId = vMatch.id;
          }
        }
        var resCustName = (rPrb && rPrb.customerName) || (custPrbRec && custPrbRec.fullName) || String(payload.customerName || 'عميل');

        var nowPrb = new Date().toISOString();
        var newProblem = {
          id: genId('PRB'),
          problemNumber: (ticketType === 'شكوى' ? 'CMP-' : 'PRB-') + String(Date.now()).slice(-6),
          reservationId: rPrb ? rPrb.id : '',
          reservationNumber: rPrb ? rPrb.reservationNumber : String(payload.reservationNumber || ''),
          customerId: resolvedCustId,
          customerName: resCustName,
          ticketType: ticketType,
          createdById: session.employeeId,
          createdByName: session.user.name,
          assignedEmployeeIds: assignIds,
          assignedEmployeeNames: assignNames,
          description: desc,
          priority: prio,
          status: 'جديدة',
          createdAt: nowPrb,
          updatedAt: nowPrb
        };
        db.problems.unshift(newProblem);
        db.problemUpdates.unshift({
          id: genId('PRBU'),
          problemId: newProblem.id,
          reservationNumber: newProblem.reservationNumber,
          employeeId: session.employeeId,
          employeeName: session.user.name,
          previousStatus: '',
          newStatus: 'جديدة',
          previousPriority: '',
          newPriority: prio,
          note: 'تم إنشاء ' + ticketType + ': ' + desc,
          createdAt: nowPrb
        });
        if (rPrb) {
          rPrb.hasProblem = true;
          if (prio === 'مرتفع') rPrb.priority = 'مرتفع';
          rPrb.updatedAt = nowPrb;
        }

        appendSandboxActivity(
          db, session.user,
          ticketType === 'شكوى' ? 'تسجيل شكوى عميل' : 'إنشاء مشكلة',
          'Problem',
          newProblem.problemNumber,
          (rPrb ? ('حجز ' + rPrb.reservationNumber) : ('عميل ' + resCustName)) + ' | الأولوية: ' + prio
        );

        assignIds.forEach(function (eid) {
          if (eid !== session.employeeId) {
            pushSandboxNotification(db, eid, '', 'new_problem', ticketType + ' جديدة مسندة إليك', (rPrb ? ('على الحجز ' + rPrb.reservationNumber) : ('للعميل ' + resCustName)) + ': ' + desc, 'Problem', newProblem.id);
          }
        });

        if (prio === 'مرتفع') {
          db.employees.forEach(function (emp) {
            if (emp.status === 'active' && (emp.role === 'supervisor' || emp.role === 'general_manager' || emp.role === 'developer')) {
              pushSandboxNotification(
                db, emp.id, emp.role, 'high_priority_problem',
                'تنبيه: ' + ticketType + ' بأولوية مرتفعة',
                'تم فتح ' + ticketType + ' مرتفعة الأولوية ' + (rPrb ? ('للحجز ' + rPrb.reservationNumber) : ('للعميل ' + resCustName)) + ' (' + resCustName + ') بواسطة ' + session.user.name,
                'Problem', newProblem.id
              );
            }
          });
        }
        dispatchSandboxMentionNotifications(db, session.user, [desc], 'Problem', newProblem.id, newProblem.problemNumber);
        saveSandboxDb(db);
        return { success: true, message: ticketType === 'شكوى' ? 'تم تسجيل شكوى العميل بنجاح.' : 'تم تحويل الحجز إلى مشكلة.', data: newProblem, error: null };
      }

      case 'updateProblem': {
        var prb = db.problems.find(function (p) { return p.id === payload.problemId; });
        if (!prb) return { success: false, message: 'المشكلة غير موجودة.', data: null, error: 'NOT_FOUND' };
        var prevStatus = prb.status;
        var prevPrio = prb.priority;
        var prevDesc = prb.description;
        prb.status = payload.status || prb.status;
        prb.priority = payload.priority || prb.priority;
        if (core.canUserPerform(session.user, 'edit_ticket_details')) {
          if (payload.description !== undefined && String(payload.description).trim()) {
            prb.description = String(payload.description).trim();
          }
          if (payload.customerName !== undefined && String(payload.customerName).trim()) {
            prb.customerName = String(payload.customerName).trim();
          }
        }
        if (Array.isArray(payload.assignedEmployeeIds)) {
          prb.assignedEmployeeIds = payload.assignedEmployeeIds;
          prb.assignedEmployeeNames = payload.assignedEmployeeIds.map(function (id) {
            var e = db.employees.find(function (x) { return x.id === id; });
            return e ? e.name : '';
          }).filter(Boolean);
        }
        prb.updatedAt = new Date().toISOString();
        var defaultPrbNote = prb.status === 'مغلقة'
          ? 'تم إغلاق المشكلة'
          : (prb.description !== prevDesc ? 'تعديل بيانات التذكرة' : ('تحديث الحالة إلى ' + prb.status));
        db.problemUpdates.unshift({
          id: genId('PRBU'),
          problemId: prb.id,
          reservationNumber: prb.reservationNumber,
          employeeId: session.employeeId,
          employeeName: session.user.name,
          previousStatus: prevStatus,
          newStatus: prb.status,
          previousPriority: prevPrio,
          newPriority: prb.priority,
          note: String(payload.note || defaultPrbNote),
          createdAt: prb.updatedAt
        });
        if (prb.description !== prevDesc) {
          appendSandboxActivity(db, session.user, 'تعديل بيانات التذكرة', 'Problem', prb.problemNumber, 'تم تحديث وصف التذكرة');
        }
        if (prevPrio !== prb.priority) {
          appendSandboxActivity(db, session.user, 'تغيير أولوية', 'Problem', prb.problemNumber, 'من ' + prevPrio + ' إلى ' + prb.priority, [{ field: 'priority', label: 'الأولوية', before: prevPrio || '-', after: prb.priority }]);
        }
        if (prevStatus !== prb.status) {
          appendSandboxActivity(db, session.user, 'تعديل حالة', 'Problem', prb.problemNumber, 'من ' + prevStatus + ' إلى ' + prb.status, [{ field: 'status', label: 'حالة المشكلة', before: prevStatus || '-', after: prb.status }]);
        }
        var linkedRes = db.reservations.find(function (r) { return r.id === prb.reservationId; });
        if (linkedRes) {
          var stillOpen = db.problems.some(function (p) {
            return p.reservationId === linkedRes.id && p.status !== 'مغلقة' && p.status !== 'تم الحل';
          });
          linkedRes.hasProblem = stillOpen;
        }
        if (prb.status === 'تم الحل' && prevStatus !== 'تم الحل') {
          var resolvedRecipients = {};
          if (linkedRes && Array.isArray(linkedRes.assignedEmployeeIds)) {
            linkedRes.assignedEmployeeIds.forEach(function (eid) { if (eid) resolvedRecipients[eid] = true; });
          }
          if (Array.isArray(prb.assignedEmployeeIds)) {
            prb.assignedEmployeeIds.forEach(function (eid) { if (eid) resolvedRecipients[eid] = true; });
          }
          if (prb.createdById) resolvedRecipients[prb.createdById] = true;
          delete resolvedRecipients[session.employeeId];
          Object.keys(resolvedRecipients).forEach(function (targetEid) {
            pushSandboxNotification(
              db,
              targetEid,
              '',
              'problem_resolved',
              'تم حل مشكلة على حجز مسند إليك',
              'تم تغيير حالة المشكلة ' + prb.problemNumber + ' (الحجز ' + (prb.reservationNumber || '-') + ') إلى "تم الحل" بواسطة ' + session.user.name + '.',
              'Problem',
              prb.id
            );
          });
        }
        dispatchSandboxMentionNotifications(db, session.user, [String(payload.note || ''), prb.description !== prevDesc ? prb.description : ''], 'Problem', prb.id, prb.problemNumber);
        saveSandboxDb(db);
        return {
          success: true,
          message: 'تم تحديث التذكرة / المشكلة بنجاح.',
          data: Object.assign({}, prb, {
            updates: db.problemUpdates.filter(function (u) { return u.problemId === prb.id; })
          }),
          error: null
        };
      }

      case 'deleteProblem': {
        if (!core.canUserPerform(session.user, 'update_problem') ||
            (core.canUserUseActionButton && !core.canUserUseActionButton(session.user, 'act_close_delete_ticket'))) {
          return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية حذف التذاكر والمشكلات.', data: null, error: 'FORBIDDEN' };
        }
        var delPrbIdSb = String(payload.problemId || payload.id || '').trim();
        if (!delPrbIdSb) {
          return { success: false, message: 'معرف المشكلة مطلوب.', data: null, error: 'VALIDATION' };
        }
        var prbDel = db.problems.find(function (p) { return p.id === delPrbIdSb; });
        if (!prbDel) {
          return { success: false, message: 'المشكلة غير موجودة.', data: null, error: 'NOT_FOUND' };
        }
        db.problems = db.problems.filter(function (p) { return p.id !== delPrbIdSb; });
        db.problemUpdates = (db.problemUpdates || []).filter(function (u) { return u.problemId !== delPrbIdSb; });
        if (Array.isArray(db.notifications)) {
          var prbDelNowIso = new Date().toISOString();
          db.notifications.forEach(function (n) {
            if (n && n.entityType === 'Problem' && n.entityId === delPrbIdSb && !n.deletedAt) {
              n.deletedAt = prbDelNowIso;
              n.deletedById = session.employeeId;
            }
          });
        }
        var stillOpenDel = false;
        if (prbDel.reservationId) {
          var linkedResDel = db.reservations.find(function (r) { return r.id === prbDel.reservationId; });
          stillOpenDel = db.problems.some(function (p) {
            return p.reservationId === prbDel.reservationId && p.status !== 'مغلقة' && p.status !== 'تم الحل';
          });
          if (linkedResDel) {
            linkedResDel.hasProblem = stillOpenDel;
            linkedResDel.updatedAt = new Date().toISOString();
          }
        }
        appendSandboxActivity(
          db,
          session.user,
          'حذف مشكلة',
          'Problem',
          prbDel.problemNumber || delPrbIdSb,
          'حجز ' + (prbDel.reservationNumber || '-') + ' | ' + (prbDel.customerName || '-')
        );
        saveSandboxDb(db);
        return {
          success: true,
          message: 'تم حذف المشكلة ' + (prbDel.problemNumber || '') + ' بنجاح.',
          data: {
            id: delPrbIdSb,
            deleted: true,
            problemNumber: prbDel.problemNumber,
            reservationId: prbDel.reservationId || '',
            hasOpenProblemsOnReservation: stillOpenDel
          },
          error: null
        };
      }

      case 'getProblems': {
        var filteredPrbs = (core && core.filterProblemsList)
          ? core.filterProblemsList(db.problems, payload)
          : db.problems.filter(function (p) {
              if (payload.status && p.status !== payload.status) return false;
              if (payload.priority && p.priority !== payload.priority) return false;
              if (payload.employeeId && (p.assignedEmployeeIds || []).indexOf(payload.employeeId) === -1) return false;
              return true;
            });
        var prbList = filteredPrbs.map(function (p) {
          return Object.assign({}, p, {
            updates: db.problemUpdates.filter(function (u) { return u.problemId === p.id; })
          });
        });
        var prbTotal = prbList.length;
        var hasPrbPage = payload && (payload.page != null || payload.pageSize != null);
        var prbPageSize = hasPrbPage ? Math.min(500, Math.max(1, Math.round(Number(payload.pageSize || 20)))) : (prbTotal || 20);
        var prbTotalPages = Math.max(1, Math.ceil(prbTotal / prbPageSize));
        var prbPage = hasPrbPage ? Math.min(prbTotalPages, Math.max(1, Math.round(Number(payload.page || 1)))) : 1;
        var prbPaged = hasPrbPage ? prbList.slice((prbPage - 1) * prbPageSize, prbPage * prbPageSize) : prbList;
        return {
          success: true,
          message: '',
          data: { items: prbPaged, total: prbTotal, page: prbPage, pageSize: prbPageSize, totalPages: prbTotalPages },
          error: null
        };
      }

      case 'getProblemDetails': {
        var pidTarget = String(payload.problemId || payload.problemNumber || '').trim();
        var foundPrb = db.problems.find(function (p) {
          return p.id === pidTarget || p.problemNumber === pidTarget;
        });
        if (!foundPrb) {
          return { success: false, message: 'المشكلة غير موجودة.', data: null, error: 'NOT_FOUND' };
        }
        var prbNotesBundle = resolveSandboxNotesBundle(db, { problemId: foundPrb.id });
        return {
          success: true,
          message: '',
          data: {
            problem: Object.assign({}, foundPrb, {
              updates: db.problemUpdates.filter(function (u) { return u.problemId === foundPrb.id; })
            }),
            customerNotes: prbNotesBundle.items,
            noteStatuses: prbNotesBundle.statuses,
            notesConfig: prbNotesBundle.config
          },
          error: null
        };
      }

      case 'getEmployees': {
        if (!core.canUserPerform(session.user, 'view_employees')) {
          var dirRows = db.employees
            .filter(function (e) { return e && String(e.status || 'active').toLowerCase() === 'active'; })
            .map(function (e) {
              return {
                id: e.id,
                name: e.name,
                username: e.username,
                role: e.role,
                jobTitle: e.jobTitle,
                status: e.status
              };
            });
          return {
            success: true,
            message: '',
            data: {
              items: dirRows,
              total: dirRows.length,
              directoryOnly: true
            },
            error: null
          };
        }
        var empRows = db.employees.map(function (e) {
          var c = sanitizeEmp(e);
          c.reservationsCount = db.reservations.filter(function (r) { return (r.assignedEmployeeIds || []).indexOf(e.id) !== -1; }).length;
          c.followUpsCount = db.followUps.filter(function (f) { return f.employeeId === e.id; }).length;
          c.problemsCount = db.problems.filter(function (p) { return (p.assignedEmployeeIds || []).indexOf(e.id) !== -1; }).length;
          return c;
        });
        return {
          success: true,
          message: '',
          data: {
            items: empRows,
            total: empRows.length,
            rolePresets: core.normalizeRolePresets(db.settings.job_role_presets),
            customPermissions: Array.isArray(db.settings.permissions_catalog_custom) ? db.settings.permissions_catalog_custom : []
          },
          error: null
        };
      }

      case 'getEmployeeDetails': {
        var targetEmpId = String(payload.employeeId || '').trim() || session.employeeId;
        if (targetEmpId !== session.employeeId && !core.canUserPerform(session.user, 'view_employees')) {
          return { success: false, message: 'FORBIDDEN: لا يمكنك استعراض ملف موظف آخر.', data: null, error: 'FORBIDDEN' };
        }
        var targetEmp = db.employees.find(function (e) { return e.id === targetEmpId; });
        if (!targetEmp) return { success: false, message: 'الموظف غير موجود.', data: null, error: 'NOT_FOUND' };

        var empFollowUps = db.followUps.filter(function (f) { return f.employeeId === targetEmpId; })
          .sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); });

        var touchedResIds = {};
        empFollowUps.forEach(function (f) { touchedResIds[f.reservationId] = true; });

        var empProblems = db.problems.filter(function (p) {
          return p.createdById === targetEmpId || (p.assignedEmployeeIds || []).indexOf(targetEmpId) !== -1;
        });

        var statusCounts = {};
        var customerSet = {};
        var empReservations = db.reservations.filter(function (r) {
          return (r.assignedEmployeeIds || []).indexOf(targetEmpId) !== -1 || touchedResIds[r.id];
        }).map(function (r) {
          customerSet[String(r.customerPhone || r.customerName || '')] = true;
          var st = r.internalStatus || 'تم الإنشاء';
          statusCounts[st] = (statusCounts[st] || 0) + 1;
          var resFus = db.followUps.filter(function (f) { return f.reservationId === r.id; })
            .sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); });
          var myResFus = resFus.filter(function (f) { return f.employeeId === targetEmpId; });
          var resPrbs = db.problems.filter(function (p) { return p.reservationId === r.id; });
          return {
            id: r.id,
            reservationNumber: r.reservationNumber,
            customerName: r.customerName,
            customerPhone: r.customerPhone,
            companyName: r.companyName,
            branchName: r.branchName,
            carName: r.carName,
            startDate: r.startDate,
            endDate: r.endDate,
            daysCount: Number(r.daysCount || 1),
            totalAmount: Number(r.totalAmount || 0),
            originalStatusAr: r.originalStatusAr,
            internalStatus: r.internalStatus,
            priority: r.priority,
            hasProblem: Boolean(r.hasProblem),
            lastUpdateText: r.lastUpdateText,
            lastUpdatedByName: r.lastUpdatedByName,
            lastUpdatedAt: r.lastUpdatedAt,
            followUpsCount: resFus.length,
            myFollowUpsCount: myResFus.length,
            problemsCount: resPrbs.length,
            latestFollowUp: resFus.length > 0 ? resFus[0] : null
          };
        }).sort(function (a, b) { return String(b.lastUpdatedAt).localeCompare(String(a.lastUpdatedAt)); });

        return {
          success: true,
          message: '',
          data: {
            employee: sanitizeEmp(targetEmp),
            assignedReservations: empReservations,
            followUps: empFollowUps,
            problems: empProblems,
            stats: {
              uniqueCustomersCount: Object.keys(customerSet).length,
              reservationsCount: empReservations.length,
              followUpsCount: empFollowUps.length,
              problemsCount: empProblems.length,
              statusCounts: statusCounts
            }
          },
          error: null
        };
      }

      case 'createEmployee': {
        if (!core.canUserPerform(session.user, 'manage_employees')) {
          return { success: false, message: 'FORBIDDEN: صلاحية المدير العام فقط.', data: null, error: 'FORBIDDEN' };
        }
        var normUserFn = (core && core.normalizeLoginUsername)
          ? core.normalizeLoginUsername
          : function (v) { return String(v || '').trim().toLowerCase(); };
        var normEmailFn = (core && core.normalizeEmployeeEmail)
          ? core.normalizeEmployeeEmail
          : function (v) { return String(v || '').trim().toLowerCase(); };
        var normPhoneFn = (core && core.normalizeEmployeePhone)
          ? core.normalizeEmployeePhone
          : function (v) { return String(v || '').replace(/\D/g, ''); };

        var reqKeyEmp = String(payload.clientRequestId || '').trim();
        if (reqKeyEmp && db._empIdempotency && db._empIdempotency[reqKeyEmp]) {
          var prevCachedEmp = db.employees.find(function (e) { return e.id === db._empIdempotency[reqKeyEmp]; });
          if (prevCachedEmp) {
            return { success: true, message: 'تم إنشاء حساب الموظف بنجاح.', data: sanitizeEmp(prevCachedEmp), error: null };
          }
        }

        var unameNew = normUserFn(payload.username);
        var emailNew = String(payload.email || '').trim();
        var phoneNew = String(payload.phone || '').trim();
        var emailNewNorm = normEmailFn(emailNew);
        var phoneNewNorm = normPhoneFn(phoneNew);
        var passNew = String(payload.password || '');
        var newRole = payload.role || 'agent';
        if (newRole === 'developer' && session.role !== 'developer') {
          return { success: false, message: 'FORBIDDEN: إنشاء حساب مبرمج متاح للمبرمج فقط.', data: null, error: 'FORBIDDEN' };
        }
        if (!payload.name || !unameNew || passNew.length < 6) {
          return { success: false, message: 'يرجى إدخال الاسم واسم المستخدم وكلمة مرور من 6 أحرف على الأقل.', data: null, error: 'VALIDATION' };
        }
        if (db.employees.some(function (e) { return normUserFn(e.username) === unameNew; })) {
          return { success: false, message: 'اسم المستخدم مسجل مسبقًا.', data: null, error: 'DUPLICATE' };
        }
        if (emailNewNorm && db.employees.some(function (e) { return normEmailFn(e.email) === emailNewNorm; })) {
          return { success: false, message: 'البريد الإلكتروني مسجل مسبقًا لموظف آخر.', data: null, error: 'DUPLICATE' };
        }
        if (phoneNewNorm && db.employees.some(function (e) { return normPhoneFn(e.phone) === phoneNewNorm; })) {
          return { success: false, message: 'رقم الجوال مسجل مسبقًا لموظف آخر.', data: null, error: 'DUPLICATE' };
        }
        var saltNew = genId('SLT');
        var newPerms = Array.isArray(payload.permissions) && payload.permissions.length
          ? payload.permissions.slice()
          : core.resolveEffectivePermissions(newRole);
        var newEmp = {
          id: genId('EMP'),
          name: String(payload.name).trim(),
          username: unameNew,
          salt: saltNew,
          passwordHash: simpleHash(saltNew + ':' + passNew),
          phone: phoneNew,
          email: emailNew,
          jobTitle: String(payload.jobTitle || 'موظف خدمة العملاء').trim(),
          role: newRole,
          permissions: newPerms,
          status: 'active',
          lastActivity: '',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        db.employees.push(newEmp);
        if (reqKeyEmp) {
          db._empIdempotency = db._empIdempotency || {};
          db._empIdempotency[reqKeyEmp] = newEmp.id;
        }
        if (Array.isArray(db._deletedSeedUsernames)) {
          db._deletedSeedUsernames = db._deletedSeedUsernames.filter(function (u) {
            return normUserFn(u) !== unameNew;
          });
        }
        appendSandboxActivity(db, session.user, 'إنشاء موظف', 'Employee', newEmp.id, 'إنشاء حساب للموظف: ' + newEmp.name);
        saveSandboxDb(db);
        return { success: true, message: 'تم إنشاء حساب الموظف بنجاح.', data: sanitizeEmp(newEmp), error: null };
      }

      case 'updateEmployee': {
        if (!core.canUserPerform(session.user, 'manage_employees')) {
          return { success: false, message: 'FORBIDDEN: صلاحية المدير العام فقط.', data: null, error: 'FORBIDDEN' };
        }
        var normUserUpd = (core && core.normalizeLoginUsername)
          ? core.normalizeLoginUsername
          : function (v) { return String(v || '').trim().toLowerCase(); };
        var normEmailUpd = (core && core.normalizeEmployeeEmail)
          ? core.normalizeEmployeeEmail
          : function (v) { return String(v || '').trim().toLowerCase(); };
        var normPhoneUpd = (core && core.normalizeEmployeePhone)
          ? core.normalizeEmployeePhone
          : function (v) { return String(v || '').replace(/\D/g, ''); };

        var empEdit = db.employees.find(function (e) { return e.id === payload.employeeId; });
        if (!empEdit) return { success: false, message: 'الموظف غير موجود.', data: null, error: 'NOT_FOUND' };
        if (empEdit.role === 'developer' && session.role !== 'developer') {
          return { success: false, message: 'FORBIDDEN: تعديل حساب المبرمج متاح للمبرمج فقط.', data: null, error: 'FORBIDDEN' };
        }
        if (payload.role === 'developer' && session.role !== 'developer') {
          return { success: false, message: 'FORBIDDEN: ترقية حساب إلى دور المبرمج متاحة للمبرمج فقط.', data: null, error: 'FORBIDDEN' };
        }
        var nextUsernameSb = normUserUpd(empEdit.username) || String(empEdit.username || '').trim().toLowerCase();
        if (payload.username !== undefined) {
          var reqUsernameSb = normUserUpd(payload.username);
          if (!reqUsernameSb) {
            return { success: false, message: 'اسم المستخدم مطلوب.', data: null, error: 'VALIDATION' };
          }
          nextUsernameSb = reqUsernameSb;
        }
        var nextEmailSb = payload.email !== undefined ? String(payload.email || '').trim() : String(empEdit.email || '').trim();
        var nextPhoneSb = payload.phone !== undefined ? String(payload.phone || '').trim() : String(empEdit.phone || '').trim();
        var nextEmailNormSb = normEmailUpd(nextEmailSb);
        var nextPhoneNormSb = normPhoneUpd(nextPhoneSb);
        var otherEmpsSb = db.employees.filter(function (e) { return e.id !== empEdit.id; });
        if (otherEmpsSb.some(function (e) { return normUserUpd(e.username) === nextUsernameSb; })) {
          return { success: false, message: 'اسم المستخدم مسجل بالفعل لموظف آخر.', data: null, error: 'CONFLICT' };
        }
        if (nextEmailNormSb && otherEmpsSb.some(function (e) { return normEmailUpd(e.email) === nextEmailNormSb; })) {
          return { success: false, message: 'البريد الإلكتروني مسجل بالفعل لموظف آخر.', data: null, error: 'CONFLICT' };
        }
        if (nextPhoneNormSb && otherEmpsSb.some(function (e) { return normPhoneUpd(e.phone) === nextPhoneNormSb; })) {
          return { success: false, message: 'رقم الجوال مسجل بالفعل لموظف آخر.', data: null, error: 'CONFLICT' };
        }

        var nextRoleSb = payload.role !== undefined ? String(payload.role || empEdit.role) : empEdit.role;
        var nextStatusSb = payload.status !== undefined ? String(payload.status || empEdit.status) : empEdit.status;
        if (empEdit.status === 'active' && (nextRoleSb !== empEdit.role || nextStatusSb !== 'active')) {
          if (empEdit.role === 'developer' && otherEmpsSb.filter(function (e) { return e.role === 'developer' && e.status === 'active'; }).length < 1) {
            return { success: false, message: 'FORBIDDEN: لا يمكن إيقاف أو تغيير دور آخر حساب مبرمج نشط في النظام.', data: null, error: 'FORBIDDEN' };
          }
          if (empEdit.role === 'general_manager' && otherEmpsSb.filter(function (e) { return e.role === 'general_manager' && e.status === 'active'; }).length < 1) {
            return { success: false, message: 'FORBIDDEN: لا يمكن إيقاف أو تغيير دور آخر مدير عام نشط في النظام.', data: null, error: 'FORBIDDEN' };
          }
        }

        var beforeEmpSnap = Object.assign({}, empEdit);
        empEdit.username = nextUsernameSb;
        if (payload.name) empEdit.name = String(payload.name).trim();
        empEdit.phone = nextPhoneSb;
        empEdit.email = nextEmailSb;
        if (payload.jobTitle !== undefined) empEdit.jobTitle = String(payload.jobTitle).trim();
        empEdit.role = nextRoleSb;
        if (Array.isArray(payload.permissions)) {
          empEdit.permissions = payload.permissions.slice();
        }
        empEdit.status = nextStatusSb;
        if (empEdit.status === 'disabled') {
          db.sessions.forEach(function (s) { if (s.employeeId === empEdit.id) s.isRevoked = true; });
        }
        if (payload.newPassword && String(payload.newPassword).length >= 6) {
          var s2 = genId('SLT');
          empEdit.salt = s2;
          empEdit.passwordHash = simpleHash(s2 + ':' + payload.newPassword);
          db.sessions.forEach(function (s) {
            if (s.employeeId === empEdit.id && (empEdit.id !== session.employeeId || s.token !== token)) {
              s.isRevoked = true;
            }
          });
        }
        empEdit.updatedAt = new Date().toISOString();
        var empDiffs = (core && core.computeAuditFieldDiffs) ? core.computeAuditFieldDiffs(beforeEmpSnap, empEdit, [
          { field: 'name', label: 'الاسم' },
          { field: 'username', label: 'اسم المستخدم' },
          { field: 'jobTitle', label: 'المسمى الوظيفي' },
          { field: 'role', label: 'الدور' },
          { field: 'status', label: 'الحالة' }
        ]) : [];
        appendSandboxActivity(db, session.user, 'تحديث موظف', 'Employee', empEdit.id, 'تحديث بيانات وصلاحيات الموظف ' + empEdit.name, empDiffs);
        saveSandboxDb(db);
        return { success: true, message: 'تم تحديث بيانات الموظف.', data: sanitizeEmp(empEdit), error: null };
      }

      case 'disableEmployee': {
        if (!core.canUserPerform(session.user, 'manage_employees')) {
          return { success: false, message: 'FORBIDDEN: صلاحية المدير العام فقط.', data: null, error: 'FORBIDDEN' };
        }
        if (payload.employeeId === session.employeeId) {
          return { success: false, message: 'لا يمكنك إيقاف حسابك الحالي.', data: null, error: 'VALIDATION' };
        }
        var empDis = db.employees.find(function (e) { return e.id === payload.employeeId; });
        if (!empDis) return { success: false, message: 'الموظف غير موجود.', data: null, error: 'NOT_FOUND' };
        if (empDis.role === 'developer' && session.role !== 'developer') {
          return { success: false, message: 'FORBIDDEN: إيقاف أو تشغيل حساب المبرمج متاح للمبرمج فقط.', data: null, error: 'FORBIDDEN' };
        }
        var expEmpDisAt = payload && payload.expectedUpdatedAt ? String(payload.expectedUpdatedAt).trim() : '';
        var curEmpDisAt = String(empDis.updatedAt || '').trim();
        if (expEmpDisAt && curEmpDisAt && expEmpDisAt !== curEmpDisAt) {
          return {
            success: false,
            message: 'CONFLICT_STALE_DATA: تم تعديل حالة الموظف من جلسة أو مستخدم آخر — تمت مزامنة أحدث حالة من الخادم.',
            data: {
              entityType: 'Employee',
              entityId: empDis.id,
              serverRecord: sanitizeEmp(empDis),
              conflictingFields: ['status']
            },
            error: 'CONFLICT_STALE_DATA'
          };
        }
        var prevDisStatus = empDis.status || 'active';
        var targetDisStatus = payload.status === 'active' ? 'active' : 'disabled';
        if (targetDisStatus !== 'active' && prevDisStatus === 'active') {
          if (empDis.role === 'developer' && db.employees.filter(function (e) { return e.id !== empDis.id && e.role === 'developer' && e.status === 'active'; }).length < 1) {
            return { success: false, message: 'FORBIDDEN: لا يمكن إيقاف آخر حساب مبرمج نشط في النظام.', data: null, error: 'FORBIDDEN' };
          }
          if (empDis.role === 'general_manager' && db.employees.filter(function (e) { return e.id !== empDis.id && e.role === 'general_manager' && e.status === 'active'; }).length < 1) {
            return { success: false, message: 'FORBIDDEN: لا يمكن إيقاف آخر مدير عام نشط في النظام.', data: null, error: 'FORBIDDEN' };
          }
        }
        empDis.status = targetDisStatus;
        empDis.updatedAt = new Date().toISOString();
        if (empDis.status === 'disabled') {
          db.sessions.forEach(function (s) { if (s.employeeId === empDis.id) s.isRevoked = true; });
        }
        appendSandboxActivity(
          db,
          session.user,
          empDis.status === 'disabled' ? 'إيقاف نشاط موظف' : 'تشغيل نشاط موظف',
          'Employee',
          empDis.id,
          empDis.name,
          [{ field: 'status', label: 'حالة الحساب', before: prevDisStatus, after: empDis.status }]
        );
        saveSandboxDb(db);
        return { success: true, message: empDis.status === 'disabled' ? 'تم إيقاف نشاط الموظف بنجاح.' : 'تم تشغيل نشاط الموظف بنجاح.', data: sanitizeEmp(empDis), error: null };
      }

      case 'deleteEmployee': {
        if (!core.canUserPerform(session.user, 'manage_employees')) {
          return { success: false, message: 'FORBIDDEN: صلاحية المدير العام فقط.', data: null, error: 'FORBIDDEN' };
        }
        var delEmpId = String(payload.employeeId || '').trim();
        if (!delEmpId) {
          return { success: false, message: 'معرف الموظف مطلوب.', data: null, error: 'VALIDATION' };
        }
        if (delEmpId === session.employeeId) {
          return { success: false, message: 'لا يمكنك حذف حسابك الشخصي أثناء تسجيل الدخول.', data: null, error: 'FORBIDDEN' };
        }
        var empDel = db.employees.find(function (e) { return e.id === delEmpId; });
        if (!empDel) return { success: false, message: 'الموظف غير موجود.', data: null, error: 'NOT_FOUND' };
        if (empDel.role === 'developer' && session.role !== 'developer') {
          return { success: false, message: 'حذف حساب المبرمج متاح للمبرمج فقط.', data: null, error: 'FORBIDDEN' };
        }
        if (empDel.role === 'developer' && empDel.status === 'active') {
          var remainingDevs = db.employees.filter(function (e) {
            return e.id !== delEmpId && e.role === 'developer' && e.status === 'active';
          });
          if (remainingDevs.length < 1) {
            return { success: false, message: 'لا يمكن حذف آخر حساب مبرمج نشط في النظام.', data: null, error: 'FORBIDDEN' };
          }
        }
        if (empDel.role === 'general_manager' && empDel.status === 'active') {
          var remainingGms = db.employees.filter(function (e) {
            return e.id !== delEmpId && e.role === 'general_manager' && e.status === 'active';
          });
          if (remainingGms.length < 1) {
            return { success: false, message: 'لا يمكن حذف آخر مدير عام نشط في النظام.', data: null, error: 'FORBIDDEN' };
          }
        }
        db.sessions.forEach(function (s) {
          if (s.employeeId === delEmpId) s.isRevoked = true;
        });
        db.employees = db.employees.filter(function (e) { return e.id !== delEmpId; });
        if (!Array.isArray(db._deletedSeedUsernames)) db._deletedSeedUsernames = [];
        var delUsername = String(empDel.username || '').toLowerCase();
        if (delUsername && db._deletedSeedUsernames.indexOf(delUsername) === -1) {
          db._deletedSeedUsernames.push(delUsername);
        }
        var scrubAssigned = function (rec) {
          if (!Array.isArray(rec.assignedEmployeeIds)) return;
          var idx = rec.assignedEmployeeIds.indexOf(delEmpId);
          if (idx === -1) return;
          var nextIds = [];
          var nextNames = [];
          for (var i = 0; i < rec.assignedEmployeeIds.length; i++) {
            if (rec.assignedEmployeeIds[i] !== delEmpId) {
              nextIds.push(rec.assignedEmployeeIds[i]);
              if (Array.isArray(rec.assignedEmployeeNames) && rec.assignedEmployeeNames[i] !== undefined) {
                nextNames.push(rec.assignedEmployeeNames[i]);
              }
            }
          }
          rec.assignedEmployeeIds = nextIds;
          rec.assignedEmployeeNames = nextNames;
        };
        (db.reservations || []).forEach(scrubAssigned);
        (db.problems || []).forEach(scrubAssigned);
        (db.customerNotes || []).forEach(function (nt) {
          if (nt && nt.assignedEmployeeId === delEmpId) {
            nt.assignedEmployeeId = '';
            nt.assignedEmployeeName = '';
          }
        });
        appendSandboxActivity(db, session.user, 'حذف موظف', 'Employee', delEmpId, empDel.name + ' (' + empDel.username + ')');
        saveSandboxDb(db);
        return { success: true, message: 'تم حذف الموظف بنجاح.', data: { id: delEmpId, deleted: true, name: empDel.name }, error: null };
      }

      case 'saveRolePreset': {
        if (!core.canUserPerform(session.user, 'manage_employees')) {
          return { success: false, message: 'FORBIDDEN: صلاحية المدير العام فقط.', data: null, error: 'FORBIDDEN' };
        }
        try {
          var resPreset = core.upsertRolePreset(db.settings.job_role_presets, payload);
          db.settings.job_role_presets = resPreset.presets;
          appendSandboxActivity(db, session.user, resPreset.isNew ? 'إضافة صلاحية جاهزة' : 'تعديل صلاحية جاهزة', 'RolePreset', resPreset.saved.id, resPreset.saved.label);
          saveSandboxDb(db);
          return {
            success: true,
            message: resPreset.isNew ? 'تمت إضافة الصلاحية الجاهزة بنجاح.' : 'تم تعديل الصلاحية الجاهزة بنجاح.',
            data: { rolePresets: resPreset.presets, savedPreset: resPreset.saved },
            error: null
          };
        } catch (errPreset) {
          return { success: false, message: errPreset.message, data: null, error: 'VALIDATION' };
        }
      }

      case 'deleteRolePreset': {
        if (!core.canUserPerform(session.user, 'manage_employees')) {
          return { success: false, message: 'FORBIDDEN: صلاحية المدير العام فقط.', data: null, error: 'FORBIDDEN' };
        }
        try {
          var delTargetId = payload.presetId || payload.id;
          var nextPresets = core.removeRolePreset(db.settings.job_role_presets, delTargetId);
          db.settings.job_role_presets = nextPresets;
          appendSandboxActivity(db, session.user, 'حذف صلاحية جاهزة', 'RolePreset', String(delTargetId), 'حذف قالب صلاحية جاهزة');
          saveSandboxDb(db);
          return { success: true, message: 'تم حذف الصلاحية الجاهزة.', data: { rolePresets: nextPresets }, error: null };
        } catch (errDel) {
          return { success: false, message: errDel.message, data: null, error: 'VALIDATION' };
        }
      }

      case 'resetRolePresets': {
        if (!core.canUserPerform(session.user, 'manage_employees')) {
          return { success: false, message: 'FORBIDDEN: صلاحية المدير العام فقط.', data: null, error: 'FORBIDDEN' };
        }
        db.settings.job_role_presets = core.JOB_ROLE_PRESETS.slice();
        appendSandboxActivity(db, session.user, 'استعادة الصلاحيات الجاهزة', 'RolePreset', 'defaults', 'استعادة القوالب الافتراضية');
        saveSandboxDb(db);
        return { success: true, message: 'تمت استعادة الصلاحيات الجاهزة الافتراضية.', data: { rolePresets: db.settings.job_role_presets }, error: null };
      }

      case 'savePermissionDefinition': {
        if (!core.canUserPerform(session.user, 'manage_employees')) {
          return { success: false, message: 'FORBIDDEN: صلاحية المدير العام فقط.', data: null, error: 'FORBIDDEN' };
        }
        try {
          var permRes = core.upsertPermissionDefinition(db.settings.permissions_catalog_custom, payload);
          db.settings.permissions_catalog_custom = permRes.customPermissions;
          appendSandboxActivity(db, session.user, 'تحديث الصلاحيات', 'Permission', permRes.saved.key, permRes.saved.label);
          saveSandboxDb(db);
          return {
            success: true,
            message: 'تم حفظ الصلاحية بنجاح.',
            data: { customPermissions: permRes.customPermissions, saved: permRes.saved },
            error: null
          };
        } catch (errPerm) {
          return { success: false, message: errPerm.message, data: null, error: 'VALIDATION' };
        }
      }

      case 'deletePermissionDefinition': {
        if (!core.canUserPerform(session.user, 'manage_employees')) {
          return { success: false, message: 'FORBIDDEN: صلاحية المدير العام فقط.', data: null, error: 'FORBIDDEN' };
        }
        try {
          var delPermRes = core.removePermissionDefinition(db.settings.permissions_catalog_custom, payload.key);
          db.settings.permissions_catalog_custom = delPermRes.customPermissions;
          if (delPermRes.removedKey) {
            db.settings.job_role_presets = core.normalizeRolePresets(db.settings.job_role_presets).map(function (p) {
              return Object.assign({}, p, {
                permissions: (p.permissions || []).filter(function (k) { return k !== delPermRes.removedKey; })
              });
            });
          }
          appendSandboxActivity(db, session.user, 'حذف / إعادة ضبط صلاحية', 'Permission', String(payload.key), '');
          saveSandboxDb(db);
          return {
            success: true,
            message: delPermRes.resetBuiltIn ? 'تمت استعادة المسمى الافتراضي للصلاحية.' : 'تم حذف الصلاحية المخصصة.',
            data: {
              customPermissions: db.settings.permissions_catalog_custom,
              rolePresets: core.normalizeRolePresets(db.settings.job_role_presets)
            },
            error: null
          };
        } catch (errDelP) {
          return { success: false, message: errDelP.message, data: null, error: 'VALIDATION' };
        }
      }

      case 'getActivityLogs': {
        var actSearch = String(payload.search || '').trim().toLowerCase();
        var actSource = String(payload.operationSource || '').trim().toLowerCase();
        var logs = db.activityLog.filter(function (l) {
          if (!core.canUserPerform(session.user, 'view_all_logs') && l.userId !== session.employeeId) return false;
          if (payload.userId && l.userId !== payload.userId) return false;
          if (payload.actionType && l.actionType !== payload.actionType) return false;
          if (payload.date && l.logDate !== payload.date) return false;
          if (actSource && String(l.operationSource || 'ui').toLowerCase() !== actSource) return false;
          if (actSearch) {
            var hay = [l.userName, l.actorName, l.actionType, l.action, l.entityId, l.entityLabel, l.details].join(' ').toLowerCase();
            if (hay.indexOf(actSearch) === -1) return false;
          }
          return true;
        });
        var logTotal = logs.length;
        var hasLogPage = payload && (payload.page != null || payload.pageSize != null);
        var logPageSize = hasLogPage ? Math.min(200, Math.max(1, Math.round(Number(payload.pageSize || 20)))) : (logTotal || 20);
        var logTotalPages = Math.max(1, Math.ceil(logTotal / logPageSize));
        var logPage = hasLogPage ? Math.min(logTotalPages, Math.max(1, Math.round(Number(payload.page || 1)))) : 1;
        var logPaged = hasLogPage ? logs.slice((logPage - 1) * logPageSize, logPage * logPageSize) : logs;
        return {
          success: true,
          message: '',
          data: { items: logPaged, total: logTotal, page: logPage, pageSize: logPageSize, totalPages: logTotalPages },
          error: null
        };
      }

      case 'getNotifications': {
        var clearBeforeRaw = db.settings && db.settings['notif_deleted_all_before_' + session.employeeId];
        var clearBeforeMs = clearBeforeRaw ? Date.parse(String(clearBeforeRaw)) : NaN;
        var myNotifs = (db.notifications || []).filter(function (n) {
          if (!n || n.deletedAt) return false;
          if (n.dismissedBy && n.dismissedBy[session.employeeId]) return false;
          if (!isNaN(clearBeforeMs) && clearBeforeMs > 0 && n.createdAt) {
            var cMs = Date.parse(String(n.createdAt));
            if (!isNaN(cMs) && cMs <= clearBeforeMs) return false;
          }
          return n.recipientEmployeeId === session.employeeId ||
            (!n.recipientEmployeeId && (n.recipientRole === session.role || n.recipientRole === 'all'));
        });
        var unread = myNotifs.filter(function (n) { return !n.isRead; }).length;
        var nTotal = myNotifs.length;
        var nPageSize = Math.min(100, Math.max(1, Math.round(Number((payload && payload.pageSize) || 20))));
        var nTotalPages = Math.max(1, Math.ceil(nTotal / nPageSize));
        var nPage = Math.min(nTotalPages, Math.max(1, Math.round(Number((payload && payload.page) || 1))));
        var nPaged = myNotifs.slice((nPage - 1) * nPageSize, nPage * nPageSize);
        return {
          success: true,
          message: '',
          data: { items: nPaged, unreadCount: unread, total: nTotal, page: nPage, pageSize: nPageSize, totalPages: nTotalPages },
          error: null
        };
      }

      case 'markNotificationRead': {
        (db.notifications || []).forEach(function (n) {
          if (!n || n.deletedAt) return;
          if (n.dismissedBy && n.dismissedBy[session.employeeId]) return;
          var mine = n.recipientEmployeeId === session.employeeId ||
            (!n.recipientEmployeeId && (n.recipientRole === session.role || n.recipientRole === 'all'));
          if (mine && (payload.markAll || n.id === payload.notificationId)) n.isRead = true;
        });
        saveSandboxDb(db);
        return { success: true, message: '', data: { updated: true }, error: null };
      }

      case 'deleteNotification': {
        var delAllNtf = Boolean(payload && payload.deleteAll);
        var delNtfId = String((payload && (payload.notificationId || payload.id)) || '').trim();
        if (!delAllNtf && !delNtfId) {
          return { success: false, message: 'VALIDATION_ERROR: معرف الإشعار مطلوب.', data: null, error: 'VALIDATION_ERROR' };
        }
        var delNowIso = new Date().toISOString();
        var deletedNtfIdsSb = [];
        (db.notifications || []).forEach(function (n) {
          if (!n || n.deletedAt) return;
          if (n.dismissedBy && n.dismissedBy[session.employeeId]) return;
          var isPersonal = n.recipientEmployeeId === session.employeeId;
          var isShared = !n.recipientEmployeeId && (n.recipientRole === session.role || n.recipientRole === 'all');
          if (!isPersonal && !isShared) return;
          if (!delAllNtf && n.id !== delNtfId) return;
          if (isPersonal) {
            n.deletedAt = delNowIso;
            n.deletedById = session.employeeId;
          } else {
            n.dismissedBy = n.dismissedBy || {};
            n.dismissedBy[session.employeeId] = delNowIso;
          }
          deletedNtfIdsSb.push(n.id);
        });
        if (delAllNtf) {
          db.settings = db.settings || {};
          db.settings['notif_deleted_all_before_' + session.employeeId] = delNowIso;
        }
        saveSandboxDb(db);
        var freshNotifRes = sandboxExecute('getNotifications', token, { page: 1, pageSize: 20 });
        var freshMyNotifs = (freshNotifRes && freshNotifRes.success && freshNotifRes.data && freshNotifRes.data.items) || [];
        var freshUnread = (freshNotifRes && freshNotifRes.success && freshNotifRes.data && Number(freshNotifRes.data.unreadCount || 0)) || 0;
        var freshTotal = (freshNotifRes && freshNotifRes.success && freshNotifRes.data && Number(freshNotifRes.data.total || 0)) || 0;
        return {
          success: true,
          message: '',
          data: {
            deleted: true,
            deletedCount: deletedNtfIdsSb.length,
            deletedIds: deletedNtfIdsSb,
            deletedAllBefore: delAllNtf ? delNowIso : '',
            deletedAllNotificationsBefore: delAllNtf ? delNowIso : '',
            items: freshMyNotifs,
            unreadCount: freshUnread,
            total: freshTotal
          },
          error: null
        };
      }

      case 'saveApiToken': {
        if (!core.canAccessApi(session.user) || !core.canUserPerform(session.user, 'sync_data')) {
          return { success: false, message: 'FORBIDDEN: صلاحيات API مخصصة للمدير العام والمشرف فقط.', data: null, error: 'FORBIDDEN' };
        }
        var rawTok = String((payload && (payload.token || payload.rgToken || payload.rentalToken)) || '').trim().replace(/^Bearer\s+/i, '');
        if (!rawTok || rawTok.length < 16 || /\s/.test(rawTok)) {
          return { success: false, message: 'صيغة التوكن غير صالحة. يرجى لصق التوكن كاملاً بدون مسافات.', data: null, error: 'VALIDATION' };
        }
        db.settings.sandbox_has_rg_token = true;
        appendSandboxActivity(db, session.user, 'تحديث توكن API', 'Settings', 'RG_TOKEN', 'تم التحقق من صيغة التوكن في وضع المعاينة');
        saveSandboxDb(db);
        return {
          success: true,
          message: 'تم التحقق من صيغة التوكن في وضع المعاينة المحلية. عند ربط رابط Google Apps Script /exec سيتم حفظ RG_TOKEN وRENTAL_TOKEN على الخادم تلقائيًا.',
          data: { saved: true, sandboxPreview: true, hasRgToken: true },
          error: null
        };
      }

      case 'testConnection': {
        if (!core.canAccessApi(session.user) || !core.canUserPerform(session.user, 'sync_data')) {
          return { success: false, message: 'FORBIDDEN: صلاحيات API مخصصة للمدير العام والمشرف فقط.', data: null, error: 'FORBIDDEN' };
        }
        return {
          success: true,
          message: 'وضع المعاينة المحلية (Sandbox): اربط رابط Google Apps Script /exec في الإعدادات للاتصال الفعلي بـ Rental Gate API.',
          data: { connected: true, hasToken: Boolean(db.settings.sandbox_has_rg_token), mode: 'sandbox', checkedAt: new Date().toISOString() },
          error: null
        };
      }

      case 'pullReservations':
      case 'syncRentalGate': {
        var isFullSyncAction = action === 'syncRentalGate';
        if (isFullSyncAction) {
          if (!core.canAccessApi(session.user) || !core.canUserPerform(session.user, 'sync_data')) {
            return { success: false, message: 'FORBIDDEN: صلاحيات API مخصصة للمدير العام والمشرف فقط.', data: null, error: 'FORBIDDEN' };
          }
        } else if (!core.canUserPerform(session.user, 'pull_reservations')) {
          return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية سحب الحجوزات.', data: null, error: 'FORBIDDEN' };
        }

        var pullRange = core.resolvePullDateRange ? core.resolvePullDateRange(payload, todayIso(0)) : { preset: 'all', dateFrom: '', dateTo: '', hasCustomRange: false };
        if (pullRange.hasCustomRange && !core.isPrivilegedRole(session.role)) {
          return {
            success: false,
            message: 'FORBIDDEN: تخصيص سحب البيانات بمدة أو من تاريخ معين متاح للمبرمج والمدير العام فقط.',
            data: null,
            error: 'FORBIDDEN'
          };
        }

        var pullIdx = db.syncLog.length;
        var pullNum = 'RG-2026-' + (8850 + pullIdx);
        var pullApiId = String(885000 + pullIdx);
        var pullNames = ['ياسر عبدالرحمن التميمي', 'سلطان فهد الشهري', 'ماجد سعد الزهراني', 'تركي ناصر العتيبي'];
        var pullCars = ['فورد تورس 2026', 'تويوتا كامري 2026', 'نيسان ألتيما 2026', 'كيا K5 2026'];
        var pullStatuses = ['hold', 'confirmed', 'started', 'completed', 'pending', 'extended'];
        var chosenPullDate = pullRange.dateFrom || todayIso(0);
        var origEndDateStr = (core.shiftIsoDateDays ? core.shiftIsoDateDays(chosenPullDate, 3) : todayIso(3)) + 'T10:30:00';
        var actualEndDateStr = (core.shiftIsoDateDays ? core.shiftIsoDateDays(chosenPullDate, 5) : todayIso(5)) + 'T10:30:00';
        var basePricePull = 1350 + (pullIdx % 3) * 150;
        var pullIncomingExt = {
          id: 'EXT_PULL_' + pullIdx,
          extensionNumber: 'EXT-' + (8850 + pullIdx) + '-1',
          reservationNumber: pullNum,
          sourceReservationId: pullApiId,
          extensionType: 'CLIENT',
          extensionTypeAr: 'تمديد بواسطة العميل',
          reservationStatus: 'paid',
          statusCode: 'paid',
          statusAr: 'مدفوع',
          paymentStatus: 'paid',
          paymentMethod: 'Apple Pay',
          paymentDate: chosenPullDate + 'T13:15:00Z',
          extendDays: 2,
          extendDate: origEndDateStr,
          newEndDate: actualEndDateStr,
          startDate: origEndDateStr.substring(0, 10),
          startTime: '10:30',
          endDate: actualEndDateStr.substring(0, 10),
          endTime: '10:30',
          subTotal: 521.74,
          vatAmount: 78.26,
          amount: 600,
          isAcceptedAndPaid: true
        };
        var pullIncoming = {
          reservationId: pullApiId,
          reservationNumber: pullNum,
          reservation_number: pullNum,
          reservationDate: chosenPullDate + 'T09:00:00Z',
          clientName: pullNames[pullIdx % pullNames.length],
          clientMobile: '05077441' + String(10 + (pullIdx % 89)),
          clientEmail: 'client' + (8850 + pullIdx) + '@example.sa',
          companyArName: pullIdx % 2 === 0 ? 'ذيب لتأجير السيارات' : 'بدجت السعودية',
          receiveBranchArName: pullIdx % 2 === 0 ? 'مطار الملك خالد - الرياض' : 'مطار الملك عبدالعزيز - جدة',
          deliverBranchArName: pullIdx % 2 === 0 ? 'مطار الملك خالد - الرياض' : 'مطار الملك عبدالعزيز - جدة',
          carNameAr: pullCars[pullIdx % pullCars.length],
          carCategoryAr: 'سيدان فاخرة',
          plateNumber: 'و هـ ي ' + String(6201 + pullIdx),
          startDate: chosenPullDate + 'T10:30:00',
          endDate: origEndDateStr,
          actualEndDate: actualEndDateStr,
          reservationDays: 3,
          reservationStatus: pullStatuses[pullIdx % pullStatuses.length],
          pickupType: 'airport',
          returnType: 'branch',
          paymentType: 'مدى (Mada)',
          paymentStatus: 'paid',
          dailyPrice: Math.round((basePricePull / 3 / 1.15) * 100) / 100,
          discount: 0,
          vat: Math.round((basePricePull - basePricePull / 1.15) * 100) / 100,
          total: basePricePull,
          extended: true
        };

        var simulatedBatch = [{ apiItem: pullIncoming, exts: [pullIncomingExt] }];
        // Also simulate a realistic Rental Gate status progression on an existing reservation on re-pull
        var progTarget = db.reservations.find(function (r) { return r.reservationNumber === 'RG-2026-8843'; }) || db.reservations[0];
        if (progTarget) {
          var progressionOrder = ['pending', 'confirmed', 'started', 'delivered', 'completed'];
          var currCode = String(progTarget.originalStatusCode || '').toLowerCase();
          var curIdx = progressionOrder.indexOf(currCode);
          var nextCode = progressionOrder[(curIdx >= 0 && curIdx < progressionOrder.length - 1) ? (curIdx + 1) : 1];
          var progExts = db.extensions.filter(function (ex) {
            return ex.reservationId === progTarget.id || ex.reservationNumber === progTarget.reservationNumber;
          });
          simulatedBatch.push({
            apiItem: {
              reservationId: progTarget.sourceReservationId || '',
              reservationNumber: progTarget.reservationNumber,
              reservation_number: progTarget.reservationNumber,
              reservationDate: progTarget.sourceCreatedAt || ((progTarget.startDate || todayIso(0)) + 'T10:00:00Z'),
              clientName: progTarget.customerName,
              clientMobile: progTarget.customerPhone,
              clientEmail: progTarget.customerEmail || '',
              customerIdNumber: progTarget.customerIdNumber || '',
              companyArName: progTarget.companyName,
              receiveBranchArName: progTarget.branchName,
              deliverBranchArName: progTarget.deliverBranchName || progTarget.branchName,
              carNameAr: progTarget.carName,
              carCategoryAr: progTarget.carCategory || '',
              plateNumber: progTarget.plateNumber,
              startDate: (progTarget.startDate || todayIso(0)) + (progTarget.startTime ? ('T' + progTarget.startTime + ':00') : 'T10:00:00'),
              endDate: (progTarget.originalEndDate || progTarget.endDate || todayIso(3)) + (progTarget.originalEndTime ? ('T' + progTarget.originalEndTime + ':00') : 'T10:00:00'),
              actualEndDate: (progTarget.extendedUntilDate || progTarget.endDate || todayIso(3)) + (progTarget.extendedUntilTime ? ('T' + progTarget.extendedUntilTime + ':00') : ''),
              reservationDays: progTarget.daysCount || 3,
              reservationStatus: nextCode,
              pickupType: progTarget.pickupTypeAr || 'airport',
              returnType: progTarget.returnTypeAr || 'branch',
              paymentType: progTarget.paymentMethod || '',
              paymentStatus: progTarget.paymentStatus || '',
              dailyPrice: progTarget.dailyPrice || 0,
              discount: progTarget.discountAmount || 0,
              vat: progTarget.vatAmount || 0,
              total: progTarget.baseAmount || progTarget.totalAmount || 960
            },
            exts: progExts
          });
        }

        var filteredBatch = pullRange.hasCustomRange && core.filterSourceReservationsByPullRange
          ? simulatedBatch.filter(function (entry) {
              return core.filterSourceReservationsByPullRange([entry.apiItem], pullRange).length > 0;
            })
          : simulatedBatch;

        var importedCnt = 0;
        var updatedCnt = 0;
        var extPulledCnt = 0;
        var changedReservations = [];
        var expectedSourceIds = [];
        var failedRecords = [];

        filteredBatch.forEach(function (entry, idxEntry) {
          try {
            var srcItem = entry.apiItem;
            var srcIdVal = String(srcItem.reservationId || srcItem.reservation_id || srcItem.id || '').trim();
            var existingMatch = (srcIdVal && db.reservations.find(function (r) { return String(r.sourceReservationId || '') === srcIdVal; })) || null;
            if (!existingMatch) {
              var numCand = db.reservations.find(function (r) { return r.reservationNumber === srcItem.reservationNumber; });
              if (numCand) {
                var numCandSrc = String(numCand.sourceReservationId || '').trim();
                if (!numCandSrc || !srcIdVal || numCandSrc === srcIdVal) {
                  existingMatch = numCand;
                } else {
                  srcItem = Object.assign({}, srcItem, {
                    reservationNumber: srcItem.reservationNumber + '-' + srcIdVal.replace(/[^A-Za-z0-9_-]/g, ''),
                    reservation_number: srcItem.reservationNumber + '-' + srcIdVal.replace(/[^A-Za-z0-9_-]/g, '')
                  });
                }
              }
            }
            var mergedItem = core.mergeSyncedReservation(existingMatch, srcItem, entry.exts || [], session.user);
            if (!existingMatch) {
              db.reservations.unshift(mergedItem);
              importedCnt++;
            } else {
              var idxInDb = db.reservations.findIndex(function (r) { return r.id === existingMatch.id; });
              if (idxInDb !== -1) db.reservations[idxInDb] = mergedItem;
              updatedCnt++;
              if (mergedItem.internalStatus !== existingMatch.internalStatus) {
                db.followUpHistory.unshift({
                  id: genId('FUH'),
                  followUpId: '',
                  reservationId: mergedItem.id,
                  reservationNumber: mergedItem.reservationNumber,
                  employeeId: session.employeeId,
                  employeeName: session.user.name,
                  changeType: 'api_status_sync',
                  previousStatus: existingMatch.internalStatus || '',
                  newStatus: mergedItem.internalStatus,
                  previousAction: existingMatch.lastUpdateText || '',
                  newAction: mergedItem.lastUpdateText || '',
                  previousNotes: existingMatch.originalStatusCode || '',
                  newNotes: mergedItem.originalStatusCode || '',
                  changedAt: new Date().toISOString()
                });
              }
            }
            expectedSourceIds.push(String(mergedItem.sourceReservationId || mergedItem.reservationNumber || '').trim());
            if (Array.isArray(entry.exts) && entry.exts.length > 0) {
              entry.exts.forEach(function (exObj, eIdx) {
                var fullExt = Object.assign({}, exObj, {
                  reservationId: mergedItem.id,
                  reservationNumber: mergedItem.reservationNumber,
                  sourceReservationId: mergedItem.sourceReservationId || exObj.sourceReservationId || '',
                  sequenceNumber: exObj.sequenceNumber || (eIdx + 1),
                  syncedAt: new Date().toISOString()
                });
                var existExtIdx = db.extensions.findIndex(function (e) {
                  return e.extensionNumber === fullExt.extensionNumber && e.reservationNumber === fullExt.reservationNumber;
                });
                if (existExtIdx === -1) {
                  db.extensions.push(fullExt);
                  extPulledCnt++;
                } else {
                  db.extensions[existExtIdx] = Object.assign({}, db.extensions[existExtIdx], fullExt);
                }
              });
            }
            changedReservations.push(mergedItem);
          } catch (sandboxErr) {
            failedRecords.push({
              identifier: String((entry && entry.apiItem && (entry.apiItem.reservationId || entry.apiItem.reservationNumber)) || ('row#' + (idxEntry + 1))),
              entityType: 'reservation',
              stage: 'normalize',
              reason: String(sandboxErr && sandboxErr.message ? sandboxErr.message : sandboxErr)
            });
          }
        });

        var missingSourceIds = expectedSourceIds.filter(function (eid) {
          return !db.reservations.some(function (r) {
            return String(r.sourceReservationId || '') === eid || String(r.reservationNumber || '') === eid;
          });
        });
        var recSummary = {
          totalInSource: filteredBatch.length,
          fetchedCount: simulatedBatch.length,
          normalizedCount: changedReservations.length,
          savedOrUpdatedCount: importedCnt + updatedCnt,
          dbTotalReservations: db.reservations.length,
          duplicateHandledCount: 0,
          excludedFilteredCount: 0,
          rangeFilteredCount: Math.max(0, simulatedBatch.length - filteredBatch.length),
          failedCount: failedRecords.length,
          missingLocalCount: missingSourceIds.length,
          unfetchedSourceGap: 0,
          syncComplete: failedRecords.length === 0 && missingSourceIds.length === 0,
          missingSourceIds: missingSourceIds,
          failedRecords: failedRecords,
          excludedSourceIds: [],
          incompleteEndpoints: [],
          backfillFailedIds: []
        };

        var rangeNote = pullRange.hasCustomRange
          ? (' | النطاق: ' + (pullRange.dateFrom || '-') + ' → ' + (pullRange.dateTo || '-'))
          : '';
        var pullSyncRec = {
          id: genId('SYNC'),
          triggeredById: session.employeeId,
          triggeredByName: session.user.name,
          status: recSummary.syncComplete ? 'success' : 'partial',
          importedCount: importedCnt,
          updatedCount: updatedCnt,
          extensionsCount: extPulledCnt,
          pagesFetched: 1,
          fetchedCount: simulatedBatch.length,
          excludedFilteredCount: 0,
          rangeFilteredCount: recSummary.rangeFilteredCount,
          totalInSource: recSummary.totalInSource,
          savedOrUpdatedCount: recSummary.savedOrUpdatedCount,
          dbTotalReservations: recSummary.dbTotalReservations,
          failedCount: recSummary.failedCount,
          missingLocalCount: recSummary.missingLocalCount,
          missingSourceIds: recSummary.missingSourceIds,
          failedRecords: recSummary.failedRecords,
          incompleteEndpoints: [],
          backfillFailedIds: [],
          unfetchedSourceGap: 0,
          syncComplete: recSummary.syncComplete,
          reconciliation: recSummary,
          errorMessage: rangeNote ? rangeNote.replace(/^\s*\|\s*/, '') : '',
          durationMs: 210,
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          appliedRange: pullRange,
          changedReservations: changedReservations
        };
        db.syncLog.unshift(pullSyncRec);
        var prevWorkerSb = db.syncWorkerState || {};
        var ivSecSb = Number(db.settings.auto_sync_interval_seconds || 43200);
        var preservedNextRunAt = (db.settings.auto_sync_enabled !== false)
          ? (prevWorkerSb.nextRunAt && Date.parse(prevWorkerSb.nextRunAt) > Date.now()
              ? prevWorkerSb.nextRunAt
              : new Date(Date.now() + ivSecSb * 1000).toISOString())
          : null;
        db.syncWorkerState = Object.assign({}, prevWorkerSb, {
          status: db.settings.auto_sync_enabled !== false ? 'running' : 'stopped',
          isSyncing: false,
          autoSyncEnabled: db.settings.auto_sync_enabled !== false,
          intervalSeconds: ivSecSb,
          intervalValue: Number(db.settings.auto_sync_interval_value || 12),
          intervalUnit: db.settings.auto_sync_interval_unit || 'hours',
          lastRunAt: pullSyncRec.startedAt,
          lastSuccessAt: pullSyncRec.finishedAt,
          nextRunAt: preservedNextRunAt,
          lastDurationMs: pullSyncRec.durationMs,
          importedCount: importedCnt,
          updatedCount: updatedCnt,
          extensionsCount: extPulledCnt,
          errorCount: Number(prevWorkerSb.errorCount || 0),
          consecutiveErrors: 0,
          lastError: '',
          lastTriggerType: 'manual'
        });
        appendSandboxActivity(
          db,
          session.user,
          isFullSyncAction ? 'سحب بيانات' : 'سحب الحجوزات',
          isFullSyncAction ? 'Sync' : 'Reservation',
          pullSyncRec.id,
          'سحب الحجوزات: جديد ' + importedCnt + '، محدث ' + updatedCnt + '، تمديدات ' + extPulledCnt + rangeNote
        );
        saveSandboxDb(db);
        if (typeof document !== 'undefined' && typeof document.dispatchEvent === 'function') {
          document.dispatchEvent(new CustomEvent('rg:deltasync', {
            detail: {
              changedReservations: changedReservations,
              syncStatusChanged: true,
              syncWorkerState: db.syncWorkerState
            }
          }));
        }
        return {
          success: true,
          message: 'تم سحب الحجوزات وتحديث الحالات بنجاح.',
          data: pullSyncRec,
          error: null
        };
      }

      case 'retryFailedSyncRecords': {
        if (!core.canUserPerform(session.user, 'pull_reservations') && !core.canUserPerform(session.user, 'sync_data')) {
          return { success: false, message: 'FORBIDDEN: صلاحية إعادة معالجة السجلات تتطلب صلاحية سحب الحجوزات.', data: null, error: 'FORBIDDEN' };
        }
        var latestLog = db.syncLog[0] || null;
        var retryRec = {
          totalInSource: latestLog ? (latestLog.totalInSource || db.reservations.length) : db.reservations.length,
          fetchedCount: latestLog ? (latestLog.fetchedCount || 0) : 0,
          normalizedCount: 0,
          savedOrUpdatedCount: 0,
          dbTotalReservations: db.reservations.length,
          duplicateHandledCount: 0,
          excludedFilteredCount: 0,
          rangeFilteredCount: 0,
          failedCount: 0,
          missingLocalCount: 0,
          unfetchedSourceGap: 0,
          syncComplete: true,
          missingSourceIds: [],
          failedRecords: [],
          excludedSourceIds: [],
          incompleteEndpoints: [],
          backfillFailedIds: []
        };
        var nowRetryIso = new Date().toISOString();
        var retrySyncLogEntry = {
          id: genId('SYNC'),
          triggeredById: session.employeeId,
          triggeredByName: session.user.name,
          status: 'success',
          importedCount: 0,
          updatedCount: 0,
          extensionsCount: 0,
          pagesFetched: 1,
          fetchedCount: retryRec.fetchedCount,
          totalInSource: retryRec.totalInSource,
          dbTotalReservations: db.reservations.length,
          failedCount: 0,
          missingLocalCount: 0,
          unfetchedSourceGap: 0,
          missingSourceIds: [],
          failedRecords: [],
          incompleteEndpoints: [],
          backfillFailedIds: [],
          syncComplete: true,
          reconciliation: retryRec,
          errorMessage: '',
          durationMs: 120,
          startedAt: nowRetryIso,
          finishedAt: nowRetryIso
        };
        db.syncLog.unshift(retrySyncLogEntry);
        saveSandboxDb(db);
        return {
          success: true,
          message: 'تم التحقق وإعادة المعالجة في وضع المعاينة بنجاح.',
          data: retrySyncLogEntry,
          error: null
        };
      }

      case 'getSyncStatus': {
        if (!core.canAccessApi(session.user) || !core.canUserPerform(session.user, 'sync_data')) {
          return { success: false, message: 'FORBIDDEN: صلاحيات API مخصصة للمدير العام والمشرف فقط.', data: null, error: 'FORBIDDEN' };
        }
        var syncIv = core.normalizeAutoSyncInterval(db.settings.auto_sync_interval_hours, db.settings.auto_sync_interval_minutes);
        var syncSecCfg = core.normalizeAutoSyncIntervalSeconds
          ? core.normalizeAutoSyncIntervalSeconds(db.settings)
          : { intervalSeconds: 300, value: 5, unit: 'minutes' };
        var lastLog = db.syncLog[0] || null;
        var sbSuccessLogs = (db.syncLog || []).filter(function (l) { return l && l.status === 'success'; });
        var sbLastSuccess = sbSuccessLogs[0] || null;
        var sbAvgDur = sbSuccessLogs.length
          ? Math.round(sbSuccessLogs.reduce(function (a, l) { return a + Number(l.durationMs || 0); }, 0) / sbSuccessLogs.length)
          : 0;
        var sbWorker = Object.assign({
          status: db.settings.auto_sync_enabled !== false ? 'running' : 'stopped',
          isSyncing: false,
          autoSyncEnabled: db.settings.auto_sync_enabled !== false,
          intervalSeconds: syncSecCfg.intervalSeconds,
          intervalValue: syncSecCfg.value,
          intervalUnit: syncSecCfg.unit,
          lastRunAt: (lastLog && lastLog.startedAt) || '',
          lastSuccessAt: (lastLog && lastLog.finishedAt) || '',
          nextRunAt: db.settings.auto_sync_enabled !== false ? new Date(Date.now() + syncSecCfg.intervalSeconds * 1000).toISOString() : null,
          lastDurationMs: (lastLog && lastLog.durationMs) || 0,
          avgDurationMs: sbAvgDur,
          apiResponseMs: (lastLog && lastLog.apiResponseMs) || 0,
          dbProcessingMs: (lastLog && lastLog.dbProcessingMs) || 0,
          currentRunId: '',
          lastSuccessfulRunId: (sbLastSuccess && (sbLastSuccess.runId || sbLastSuccess.id)) || '',
          importedCount: (lastLog && lastLog.importedCount) || 0,
          updatedCount: (lastLog && lastLog.updatedCount) || 0,
          extensionsCount: (lastLog && lastLog.extensionsCount) || 0,
          errorCount: 0,
          failedCount: (lastLog && lastLog.failedCount) || 0,
          retryCount: (lastLog && lastLog.retryCount) || 0,
          remainingCount: (lastLog && lastLog.remainingCount) || 0,
          concurrentDetectedCount: 0,
          consecutiveErrors: 0,
          lastError: '',
          lastTriggerType: 'auto',
          activePhase: 'idle',
          pausedBy: '',
          pausedAt: '',
          stopRequestedAt: '',
          dbConnected: false,
          hasDirectToken: Boolean(db.settings.sandbox_has_rg_token)
        }, db.syncWorkerState || {});
        return {
          success: true,
          message: '',
          data: {
            hasToken: Boolean(db.settings.sandbox_has_rg_token),
            hasDirectToken: Boolean(db.settings.sandbox_has_rg_token),
            dbConnected: false,
            mode: 'sandbox',
            autoSyncEnabled: db.settings.auto_sync_enabled !== false,
            autoSyncIntervalSeconds: syncSecCfg.intervalSeconds,
            autoSyncIntervalValue: syncSecCfg.value,
            autoSyncIntervalUnit: syncSecCfg.unit,
            autoSyncIntervalHours: syncIv.hours,
            autoSyncIntervalMinutes: syncIv.minutes,
            workerStatus: db.settings.auto_sync_enabled !== false ? (sbWorker.consecutiveErrors > 0 && sbWorker.lastError ? 'error' : 'running') : 'stopped',
            isSyncing: Boolean(sbWorker.isSyncing),
            lastRunAt: sbWorker.lastRunAt,
            lastSuccessAt: sbWorker.lastSuccessAt,
            nextRunAt: db.settings.auto_sync_enabled !== false ? sbWorker.nextRunAt : null,
            lastDurationMs: sbWorker.lastDurationMs,
            avgDurationMs: sbWorker.avgDurationMs,
            apiResponseMs: sbWorker.apiResponseMs,
            dbProcessingMs: sbWorker.dbProcessingMs,
            currentRunId: sbWorker.currentRunId || '',
            lastSuccessfulRunId: sbWorker.lastSuccessfulRunId || '',
            failedCount: Number(sbWorker.failedCount || 0),
            retryCount: Number(sbWorker.retryCount || 0),
            remainingCount: Number(sbWorker.remainingCount || 0),
            concurrentDetectedCount: Number(sbWorker.concurrentDetectedCount || 0),
            pausedBy: sbWorker.pausedBy || '',
            pausedAt: sbWorker.pausedAt || '',
            errorCount: sbWorker.errorCount,
            consecutiveErrors: sbWorker.consecutiveErrors,
            lastError: sbWorker.lastError,
            worker: sbWorker,
            lastSync: lastLog,
            lastReconciliation: (lastLog && lastLog.reconciliation) || {
              totalInSource: db.reservations.length,
              fetchedCount: lastLog ? (lastLog.fetchedCount || db.reservations.length) : db.reservations.length,
              savedOrUpdatedCount: lastLog ? ((lastLog.importedCount || 0) + (lastLog.updatedCount || 0)) : db.reservations.length,
              dbTotalReservations: db.reservations.length,
              failedCount: 0,
              missingLocalCount: 0,
              unfetchedSourceGap: 0,
              syncComplete: true,
              missingSourceIds: [],
              failedRecords: [],
              incompleteEndpoints: [],
              backfillFailedIds: []
            },
            logs: db.syncLog
          },
          error: null
        };
      }

      case 'pauseAutoSync': {
        if (!core.canAccessApi(session.user) || !core.canUserPerform(session.user, 'sync_data')) {
          return { success: false, message: 'FORBIDDEN: غير مصرح لك بإيقاف السحب التلقائي.', data: null, error: 'FORBIDDEN' };
        }
        db.settings.auto_sync_enabled = false;
        var pausedIso = new Date().toISOString();
        db.syncWorkerState = Object.assign(db.syncWorkerState || {}, {
          autoSyncEnabled: false,
          status: 'stopped',
          nextRunAt: null,
          pausedBy: session.user.name || session.user.username || 'المشرف',
          pausedAt: pausedIso
        });
        saveSandboxDb(db);
        return {
          success: true,
          message: 'تم إيقاف السحب التلقائي مؤقتاً.',
          data: {
            autoSyncEnabled: false,
            syncWorkerState: db.syncWorkerState
          },
          error: null
        };
      }

      case 'resumeAutoSync': {
        if (!core.canAccessApi(session.user) || !core.canUserPerform(session.user, 'sync_data')) {
          return { success: false, message: 'FORBIDDEN: غير مصرح لك باستئناف السحب التلقائي.', data: null, error: 'FORBIDDEN' };
        }
        db.settings.auto_sync_enabled = true;
        var resSecCfg = core.normalizeAutoSyncIntervalSeconds
          ? core.normalizeAutoSyncIntervalSeconds(db.settings)
          : { intervalSeconds: 300, value: 5, unit: 'minutes' };
        db.syncWorkerState = Object.assign(db.syncWorkerState || {}, {
          autoSyncEnabled: true,
          status: 'running',
          intervalSeconds: resSecCfg.intervalSeconds,
          nextRunAt: new Date(Date.now() + resSecCfg.intervalSeconds * 1000).toISOString(),
          pausedBy: '',
          pausedAt: ''
        });
        saveSandboxDb(db);
        return {
          success: true,
          message: 'تم استئناف السحب التلقائي بنجاح.',
          data: {
            autoSyncEnabled: true,
            syncWorkerState: db.syncWorkerState
          },
          error: null
        };
      }

      case 'stopCurrentSync': {
        if (!core.canAccessApi(session.user) || !core.canUserPerform(session.user, 'sync_data')) {
          return { success: false, message: 'FORBIDDEN: غير مصرح لك بإيقاف السحب الحالي.', data: null, error: 'FORBIDDEN' };
        }
        var stopIso = new Date().toISOString();
        db.syncWorkerState = Object.assign(db.syncWorkerState || {}, {
          isSyncing: false,
          stopRequestedAt: stopIso,
          activePhase: 'cancelled'
        });
        saveSandboxDb(db);
        return {
          success: true,
          message: 'لا توجد عملية سحب قيد التنفيذ حالياً (تم تأكيد حالة الإيقاف الآمن).',
          data: {
            wasRunning: false,
            stoppedAt: stopIso,
            syncWorkerState: db.syncWorkerState
          },
          error: null
        };
      }

      case 'reconcileSync': {
        if (!core.canAccessApi(session.user) || !core.canUserPerform(session.user, 'sync_data')) {
          return { success: false, message: 'FORBIDDEN: غير مصرح لك بتشغيل فحص المطابقة.', data: null, error: 'FORBIDDEN' };
        }
        var recIso = new Date().toISOString();
        var recResList = Array.isArray(db.reservations) ? db.reservations : [];
        return {
          success: true,
          message: 'تمت مراجعة ومطابقة السجلات محلياً بنجاح.',
          data: {
            reconciledAt: recIso,
            dbTotalReservations: recResList.length,
            sourceCount: recResList.length,
            missingInDbCount: 0,
            statusDriftCount: 0,
            duplicateNumberCount: 0,
            repairedCount: 0,
            syncComplete: true
          },
          error: null
        };
      }

      case 'getDeveloperSyncDiagnostics': {
        if (session.role !== 'developer' || !core.canUserPerform(session.user, 'manage_developer_tools')) {
          return { success: false, message: 'FORBIDDEN: تشخيصات المزامنة مخصصة للمبرمج (Developer) فقط.', data: null, error: 'FORBIDDEN' };
        }
        var filterRunId = String(payload.runId || '').trim().toLowerCase();
        var sbLogsAll = Array.isArray(db.syncLog) ? db.syncLog : [];
        var sbFilteredLogs = filterRunId
          ? sbLogsAll.filter(function (l) {
              return String(l.runId || l.id || '').toLowerCase().indexOf(filterRunId) !== -1;
            })
          : sbLogsAll.slice(0, 30);
        return {
          success: true,
          message: '',
          data: {
            generatedAt: new Date().toISOString(),
            worker: db.syncWorkerState || {},
            activeRun: { isRunning: false, runId: '', phase: 'idle' },
            locks: { isSyncing: false, lockStale: false, concurrentDetectedCount: 0 },
            logs: sbFilteredLogs,
            failedRuns: sbFilteredLogs.filter(function (l) { return l.status !== 'success'; }),
            slowQueries: [],
            sandboxMode: true
          },
          error: null
        };
      }

      case 'getShiftHandoverDataset': {
        var visibleRes = (db.reservations || []).filter(function (r) { return r && !r.deletedAt; }).map(function (r) {
          var rowExts = (db.extensions || []).filter(function (e) { return e.reservationId === r.id; });
          return Object.assign({}, r, { extensions: rowExts });
        });
        var visiblePrb = (db.problems || []).filter(function (p) { return p && !p.deletedAt; });
        var visibleFu = (db.followUps || []).filter(function (f) { return f && !f.deletedAt; });
        return {
          success: true,
          message: '',
          data: {
            reservations: visibleRes,
            problems: visiblePrb,
            followUps: visibleFu,
            employees: db.employees || [],
            baselineStats: {
              totalActiveAndArchivedInDb: visibleRes.length,
              totalActiveInDb: visibleRes.filter(function (r) { return !core.isInactiveReservation(r); }).length,
              totalReturnedCount: visibleRes.length,
              truncated: false
            }
          },
          error: null
        };
      }

      case 'getReports': {
        var rType = payload.reportType || 'all_reservations';
        if (payload.logExport) {
          appendSandboxActivity(db, session.user, 'تصدير تقرير', 'Report', rType, 'تصدير تقرير: ' + rType);
          saveSandboxDb(db);
        }
        var repCompanies = {};
        var repBranches = {};
        db.reservations.forEach(function (r) {
          if (r.companyName) repCompanies[r.companyName] = true;
          if (r.branchName) repBranches[r.branchName] = true;
        });
        var repFacets = { companies: Object.keys(repCompanies).sort(), branches: Object.keys(repBranches).sort() };
        var filteredRes = core.filterReservations(db.reservations, db.followUps, payload, {
          employeeId: session.employeeId,
          role: session.role,
          user: session.user,
          allowAgentViewAll: db.settings.allow_agent_view_all
        });
        var dFrom = String(payload.dateFrom || '').trim();
        var dTo = String(payload.dateTo || '').trim();
        var fEmp = String(payload.employeeId || '').trim();
        var fStatus = String(payload.status || '').trim();
        var fPrio = String(payload.priority || '').trim();

        if (rType === 'followups_log') {
          var fuFiltered = db.followUps.filter(function (x) {
            if (dFrom && String(x.followUpDate || '') < dFrom) return false;
            if (dTo && String(x.followUpDate || '') > dTo) return false;
            if (fEmp && x.employeeId !== fEmp) return false;
            if (fStatus && x.status !== fStatus) return false;
            return true;
          });
          return { success: true, message: '', data: { reportType: rType, rows: fuFiltered, facets: repFacets }, error: null };
        }
        if (rType === 'problems') {
          var prFiltered = db.problems.filter(function (pr) {
            if (fPrio && pr.priority !== fPrio) return false;
            if (fStatus && pr.status !== fStatus) return false;
            if (fEmp && (pr.assignedEmployeeIds || []).indexOf(fEmp) === -1) return false;
            if (dFrom && core.formatDisplayDate(pr.createdAt) < dFrom) return false;
            if (dTo && core.formatDisplayDate(pr.createdAt) > dTo) return false;
            return true;
          });
          return { success: true, message: '', data: { reportType: rType, rows: prFiltered, facets: repFacets }, error: null };
        }
        if (rType === 'extensions') {
          var extFiltered = db.extensions.filter(function (ex) {
            if (dFrom && core.formatDisplayDate(ex.startDate) < dFrom) return false;
            if (dTo && core.formatDisplayDate(ex.startDate) > dTo) return false;
            return true;
          });
          return { success: true, message: '', data: { reportType: rType, rows: extFiltered, facets: repFacets }, error: null };
        }
        if (rType === 'customers') {
          if (!core.canUserViewRoute(session.user, 'customers') || !core.canUserPerform(session.user, 'view_customers')) {
            return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية عرض تقارير العملاء.', data: null, error: 'FORBIDDEN' };
          }
          var custRepView = buildSandboxCustomersView(db, session.user);
          var custRepRows = custRepView.items.filter(function (c) {
            var cRes = (db.reservations || []).filter(function (r) {
              return (c.reservationIds || []).indexOf(r.id) !== -1 || r.customerId === c.id;
            });
            if (fStatus) {
              var stMatch = cRes.some(function (r) {
                return core && core.doesReservationMatchStatusFilter
                  ? core.doesReservationMatchStatusFilter(r, fStatus)
                  : (String(r.internalStatus || '') === fStatus || String(r.originalStatusAr || '') === fStatus);
              });
              if (!stMatch) return false;
            }
            if (dFrom || dTo) {
              var dtMatch = cRes.some(function (r) {
                var bd = String(r.startDate || r.sourceCreatedAt || r.createdAt || '').slice(0, 10);
                if (!bd) return false;
                if (dFrom && bd < dFrom) return false;
                if (dTo && bd > dTo) return false;
                return true;
              });
              if (!dtMatch) return false;
            }
            if (payload.company && (c.companies || []).indexOf(payload.company) === -1) return false;
            return true;
          });
          return { success: true, message: '', data: { reportType: rType, rows: custRepRows, facets: repFacets }, error: null };
        }
        if (rType === 'unfollowed') {
          var redactedUnf = core.redactReservationsList ? core.redactReservationsList(filteredRes.filter(function (r) { return !r.isFollowed; }), session.user) : filteredRes.filter(function (r) { return !r.isFollowed; });
          return { success: true, message: '', data: { reportType: rType, rows: redactedUnf, facets: repFacets }, error: null };
        }
        if (rType === 'priorities') {
          var prioRank = { 'مرتفع': 0, 'متوسط': 1, 'عادي': 2 };
          var prioSorted = filteredRes.slice().sort(function (a, b) {
            var ra = prioRank[a.priority] !== undefined ? prioRank[a.priority] : 3;
            var rb = prioRank[b.priority] !== undefined ? prioRank[b.priority] : 3;
            return ra - rb;
          });
          var redactedPrio = core.redactReservationsList ? core.redactReservationsList(prioSorted, session.user) : prioSorted;
          return { success: true, message: '', data: { reportType: rType, rows: redactedPrio, facets: repFacets }, error: null };
        }
        if (rType === 'employee_performance') {
          var statsEmpsRep = (core && core.filterEmployeesForStats)
            ? core.filterEmployeesForStats(db.employees, db.settings.stats_control_config)
            : (db.employees || []).filter(function (e) { return e && e.status !== 'disabled'; });
          var perf = statsEmpsRep.map(function (emp) {
            return {
              employeeId: emp.id,
              employeeName: emp.name,
              jobTitle: emp.jobTitle,
              role: emp.role,
              assignedReservations: db.reservations.filter(function (r) { return (r.assignedEmployeeIds || []).indexOf(emp.id) !== -1; }).length,
              followUpsCount: db.followUps.filter(function (f) { return f.employeeId === emp.id; }).length,
              problemsCount: db.problems.filter(function (p) { return (p.assignedEmployeeIds || []).indexOf(emp.id) !== -1; }).length,
              lastActivity: emp.lastActivity
            };
          });
          return { success: true, message: '', data: { reportType: rType, rows: perf, facets: repFacets }, error: null };
        }
        if (rType === 'sync_log') {
          var syncRows = db.syncLog.slice().sort(function (a, b) {
            return String(b.startedAt || '').localeCompare(String(a.startedAt || ''));
          });
          return { success: true, message: '', data: { reportType: rType, rows: syncRows, facets: repFacets }, error: null };
        }
        if (rType === 'activity_log') {
          var actRows = db.activityLog.filter(function (l) {
            if (fEmp && l.userId !== fEmp) return false;
            if (dFrom && String(l.logDate || '') < dFrom) return false;
            if (dTo && String(l.logDate || '') > dTo) return false;
            return true;
          });
          return { success: true, message: '', data: { reportType: rType, rows: actRows, facets: repFacets }, error: null };
        }
        var redactedAll = core.redactReservationsList ? core.redactReservationsList(filteredRes, session.user) : filteredRes;
        return { success: true, message: '', data: { reportType: rType, rows: redactedAll, facets: repFacets }, error: null };
      }

      case 'getSettings': {
        if (!core.canAccessApi(session.user)) {
          return { success: false, message: 'FORBIDDEN: إعدادات النظام وAPI مخصصة للمبرمج والمدير العام والمشرف فقط.', data: null, error: 'FORBIDDEN' };
        }
        var getIv = core.normalizeAutoSyncInterval(db.settings.auto_sync_interval_hours, db.settings.auto_sync_interval_minutes);
        var getSecIv = core.normalizeAutoSyncIntervalSeconds
          ? core.normalizeAutoSyncIntervalSeconds(db.settings)
          : { intervalSeconds: 43200, value: 12, unit: 'hours' };
        return {
          success: true,
          message: '',
          data: Object.assign({}, db.settings, {
            ui_simplification: core.normalizeUiSimplificationSettings(db.settings.ui_simplification),
            role_ui_defaults: core.normalizeRoleUiDefaults ? core.normalizeRoleUiDefaults(db.settings.role_ui_defaults) : {},
            stats_control_config: core.normalizeStatsControlConfig ? core.normalizeStatsControlConfig(db.settings.stats_control_config) : { excludedFromStatsEmployeeIds: [] },
            call_wrapup_shortcuts: core.normalizeCallWrapupShortcutsConfig ? core.normalizeCallWrapupShortcutsConfig(db.settings.call_wrapup_shortcuts) : { items: core.CALL_WRAPUP_OUTCOMES || [], customized: false, updatedAt: '', updatedBy: '' },
            handover_settings: core.normalizeHandoverSettings(db.settings.handover_settings),
            customer_notes_config: core.normalizeCustomerNotesConfig ? core.normalizeCustomerNotesConfig(db.settings.customer_notes_config) : {},
            auto_sync_enabled: db.settings.auto_sync_enabled !== false,
            auto_sync_mode: core.normalizeAutoSyncMode ? core.normalizeAutoSyncMode(db.settings.auto_sync_mode) : (db.settings.auto_sync_mode || 'fetch_new_and_update_existing'),
            auto_sync_interval_seconds: getSecIv.intervalSeconds,
            auto_sync_interval_value: getSecIv.value,
            auto_sync_interval_unit: getSecIv.unit,
            auto_sync_interval_hours: getIv.hours,
            auto_sync_interval_minutes: getIv.minutes,
            hasRgToken: Boolean(db.settings.sandbox_has_rg_token)
          }),
          error: null
        };
      }

      case 'updateSettings': {
        var hasSysFields = Boolean(
          payload.company_name !== undefined ||
          payload.excluded_statuses !== undefined ||
          payload.session_ttl_hours !== undefined ||
          payload.allow_agent_view_all !== undefined ||
          payload.default_language !== undefined ||
          payload.auto_sync_enabled !== undefined ||
          payload.auto_sync_mode !== undefined ||
          payload.ui_simplification !== undefined ||
          payload.role_ui_defaults !== undefined ||
          payload.stats_control_config !== undefined ||
          payload.call_wrapup_shortcuts !== undefined ||
          payload.auto_sync_interval_seconds !== undefined ||
          payload.auto_sync_interval_value !== undefined ||
          payload.auto_sync_interval_unit !== undefined ||
          payload.auto_sync_interval_hours !== undefined ||
          payload.auto_sync_interval_minutes !== undefined
        );
        if (payload.stats_control_config !== undefined && session.role !== 'developer') {
          return { success: false, message: 'FORBIDDEN: التحكم في ظهور الموظفين بالإحصائيات متاح للمبرمج فقط.', data: null, error: 'FORBIDDEN' };
        }
        if (payload.call_wrapup_shortcuts !== undefined && session.role !== 'developer') {
          return { success: false, message: 'FORBIDDEN: التحكم في اختصارات نافذة الاتصال متاح للمبرمج فقط.', data: null, error: 'FORBIDDEN' };
        }
        if (hasSysFields || payload.handover_settings === undefined) {
          if (!core.canUserPerform(session.user, 'manage_settings')) {
            return { success: false, message: 'FORBIDDEN: صلاحية المبرمج أو المدير العام فقط.', data: null, error: 'FORBIDDEN' };
          }
        } else if (!core.canAccessApi(session.user)) {
          return { success: false, message: 'FORBIDDEN: إعدادات تسليم الوردية مخصصة للمشرف والمدير العام فقط.', data: null, error: 'FORBIDDEN' };
        }
        var hasAutoSyncIvChange = Boolean(
          payload.auto_sync_interval_seconds !== undefined ||
          payload.auto_sync_interval_value !== undefined ||
          payload.auto_sync_interval_unit !== undefined ||
          payload.auto_sync_interval_hours !== undefined ||
          payload.auto_sync_interval_minutes !== undefined
        );
        if (hasAutoSyncIvChange && core.validateAutoSyncInterval) {
          var sbValRes = core.validateAutoSyncInterval({
            value: payload.auto_sync_interval_value,
            unit: payload.auto_sync_interval_unit,
            intervalSeconds: payload.auto_sync_interval_seconds,
            hours: payload.auto_sync_interval_hours,
            minutes: payload.auto_sync_interval_minutes
          });
          if (!sbValRes.valid) {
            return { success: false, message: 'VALIDATION_ERROR: ' + sbValRes.error, data: null, error: 'VALIDATION_ERROR' };
          }
        }
        var settingDiffs = [];
        if (payload.company_name && payload.company_name !== db.settings.company_name) {
          settingDiffs.push({ field: 'company_name', label: 'اسم الشركة', before: db.settings.company_name || '-', after: String(payload.company_name) });
          db.settings.company_name = String(payload.company_name);
        }
        if (Array.isArray(payload.excluded_statuses)) db.settings.excluded_statuses = payload.excluded_statuses;
        if (payload.session_ttl_hours) db.settings.session_ttl_hours = Number(payload.session_ttl_hours);
        if (typeof payload.allow_agent_view_all === 'boolean') db.settings.allow_agent_view_all = payload.allow_agent_view_all;
        if (payload.default_language) db.settings.default_language = payload.default_language;
        if (typeof payload.auto_sync_enabled === 'boolean') db.settings.auto_sync_enabled = payload.auto_sync_enabled;
        if (payload.auto_sync_mode !== undefined) {
          db.settings.auto_sync_mode = core.normalizeAutoSyncMode
            ? core.normalizeAutoSyncMode(payload.auto_sync_mode)
            : String(payload.auto_sync_mode || 'fetch_new_and_update_existing');
        }
        if (payload.ui_simplification !== undefined) {
          db.settings.ui_simplification = core.normalizeUiSimplificationSettings(payload.ui_simplification);
        }
        if (payload.role_ui_defaults !== undefined && core.normalizeRoleUiDefaults) {
          db.settings.role_ui_defaults = core.normalizeRoleUiDefaults(payload.role_ui_defaults);
        }
        if (payload.stats_control_config !== undefined && core.normalizeStatsControlConfig) {
          var nextStatsCfg = core.normalizeStatsControlConfig(payload.stats_control_config);
          nextStatsCfg.updatedAt = new Date().toISOString();
          nextStatsCfg.updatedBy = session.user ? session.user.name : '';
          db.settings.stats_control_config = nextStatsCfg;
        }
        if (payload.call_wrapup_shortcuts !== undefined && core.normalizeCallWrapupShortcutsConfig) {
          var prevSc = core.normalizeCallWrapupShortcutsConfig(db.settings.call_wrapup_shortcuts);
          var nextSc = core.normalizeCallWrapupShortcutsConfig(payload.call_wrapup_shortcuts);
          nextSc.updatedAt = new Date().toISOString();
          nextSc.updatedBy = session.user ? session.user.name : '';
          db.settings.call_wrapup_shortcuts = nextSc;
          if (JSON.stringify(prevSc.items) !== JSON.stringify(nextSc.items) || prevSc.customized !== nextSc.customized) {
            settingDiffs.push({
              field: 'call_wrapup_shortcuts',
              label: 'اختصارات نافذة الاتصال',
              before: String(prevSc.items.length) + ' اختصار',
              after: String(nextSc.items.length) + ' اختصار'
            });
          }
        }
        if (payload.handover_settings !== undefined) {
          var prevHo = core.normalizeHandoverSettings(db.settings.handover_settings);
          var nextHo = core.normalizeHandoverSettings(payload.handover_settings);
          db.settings.handover_settings = nextHo;
          if (JSON.stringify(prevHo) !== JSON.stringify(nextHo)) {
            settingDiffs.push({
              field: 'handover_settings',
              label: 'إعدادات تسليم الوردية',
              before: prevHo.defaultPreset + ' (' + (prevHo.defaultTimeFrom || '00:00') + '-' + (prevHo.defaultTimeTo || '23:59') + ')',
              after: nextHo.defaultPreset + ' (' + (nextHo.defaultTimeFrom || '00:00') + '-' + (nextHo.defaultTimeTo || '23:59') + ')'
            });
          }
        }
        if (payload.customer_notes_config !== undefined && core.normalizeCustomerNotesConfig) {
          var nextCncSet = core.normalizeCustomerNotesConfig(payload.customer_notes_config);
          nextCncSet.updatedAt = new Date().toISOString();
          nextCncSet.updatedBy = session.user ? session.user.name : '';
          db.settings.customer_notes_config = nextCncSet;
        }
        if (hasAutoSyncIvChange) {
          var nextSecCfg = core.validateAutoSyncInterval
            ? core.validateAutoSyncInterval({
                value: payload.auto_sync_interval_value,
                unit: payload.auto_sync_interval_unit,
                intervalSeconds: payload.auto_sync_interval_seconds,
                hours: payload.auto_sync_interval_hours,
                minutes: payload.auto_sync_interval_minutes
              })
            : { intervalSeconds: 43200, value: 12, unit: 'hours', hours: 12, minutes: 0 };
          db.settings.auto_sync_interval_seconds = nextSecCfg.intervalSeconds;
          db.settings.auto_sync_interval_value = nextSecCfg.value;
          db.settings.auto_sync_interval_unit = nextSecCfg.unit;
          db.settings.auto_sync_interval_hours = nextSecCfg.hours;
          db.settings.auto_sync_interval_minutes = nextSecCfg.minutes;
        }
        if (typeof payload.auto_sync_enabled === 'boolean' || hasAutoSyncIvChange) {
          var curSec = Number(db.settings.auto_sync_interval_seconds || 43200);
          var curEn = db.settings.auto_sync_enabled !== false;
          db.syncWorkerState = Object.assign({}, db.syncWorkerState || {}, {
            status: curEn ? 'running' : 'stopped',
            isSyncing: false,
            autoSyncEnabled: curEn,
            intervalSeconds: curSec,
            intervalValue: Number(db.settings.auto_sync_interval_value || 12),
            intervalUnit: db.settings.auto_sync_interval_unit || 'hours',
            nextRunAt: curEn ? new Date(Date.now() + curSec * 1000).toISOString() : null,
            consecutiveErrors: curEn ? Number((db.syncWorkerState && db.syncWorkerState.consecutiveErrors) || 0) : 0
          });
        }
        db.settings._settings_updated_at = new Date().toISOString();
        var secDesc = (core.formatAutoSyncIntervalSecondsAr && db.settings.auto_sync_interval_seconds)
          ? core.formatAutoSyncIntervalSecondsAr(db.settings.auto_sync_interval_seconds)
          : core.formatAutoSyncIntervalAr(db.settings.auto_sync_interval_hours, db.settings.auto_sync_interval_minutes);
        appendSandboxActivity(
          db,
          session.user,
          'تحديث الإعدادات',
          'Settings',
          'system',
          hasSysFields
            ? ('تحديث إعدادات النظام (المزامنة التلقائية: ' + (db.settings.auto_sync_enabled ? secDesc : 'متوقف') + ')')
            : 'تحديث إعدادات تسليم الوردية',
          settingDiffs
        );
        saveSandboxDb(db);
        if ((typeof payload.auto_sync_enabled === 'boolean' || hasAutoSyncIvChange) && typeof document !== 'undefined' && typeof document.dispatchEvent === 'function') {
          document.dispatchEvent(new CustomEvent('rg:deltasync', {
            detail: {
              changedSettings: true,
              syncStatusChanged: true,
              syncWorkerState: db.syncWorkerState
            }
          }));
        }
        return {
          success: true,
          message: 'تم حفظ الإعدادات.',
          data: Object.assign({}, db.settings, {
            ui_simplification: core.normalizeUiSimplificationSettings(db.settings.ui_simplification),
            role_ui_defaults: core.normalizeRoleUiDefaults ? core.normalizeRoleUiDefaults(db.settings.role_ui_defaults) : {},
            stats_control_config: core.normalizeStatsControlConfig ? core.normalizeStatsControlConfig(db.settings.stats_control_config) : { excludedFromStatsEmployeeIds: [] },
            call_wrapup_shortcuts: core.normalizeCallWrapupShortcutsConfig ? core.normalizeCallWrapupShortcutsConfig(db.settings.call_wrapup_shortcuts) : { items: core.CALL_WRAPUP_OUTCOMES || [], customized: false, updatedAt: '', updatedBy: '' },
            handover_settings: core.normalizeHandoverSettings(db.settings.handover_settings)
          }),
          error: null
        };
      }

      case 'saveUserLayoutPrefs': {
        var normPrefs = (core && core.normalizeUserLayoutPrefs)
          ? core.normalizeUserLayoutPrefs(payload)
          : { navOrder: [], hiddenRoutes: [], dashOrder: [], dashHidden: [] };
        db.settings['layout_prefs_u_' + session.employeeId] = normPrefs;
        saveSandboxDb(db);
        return {
          success: true,
          message: 'تم حفظ ترتيب وظهور الشاشات ولوحة التحكم.',
          data: { layoutPrefs: normPrefs },
          error: null
        };
      }

      case 'previewDeleteReservations': {
        if (!core.canUserPerform(session.user, 'manage_settings')) {
          return { success: false, message: 'FORBIDDEN: صلاحية المدير العام فقط.', data: null, error: 'FORBIDDEN' };
        }
        var pScope = (core && core.normalizeDeleteReservationsScope)
          ? core.normalizeDeleteReservationsScope(payload)
          : { scope: 'all', year: '', month: '' };
        var pTargets = (core && core.filterReservationsForDeleteScope)
          ? core.filterReservationsForDeleteScope(db.reservations || [], pScope)
          : (Array.isArray(db.reservations) ? db.reservations : []);
        return {
          success: true,
          message: '',
          data: {
            count: pTargets.length,
            totalReservations: Array.isArray(db.reservations) ? db.reservations.length : 0,
            scope: pScope
          },
          error: null
        };
      }

      case 'deleteAllReservations': {
        if (!core.canUserPerform(session.user, 'manage_settings')) {
          return { success: false, message: 'FORBIDDEN: صلاحية المدير العام فقط.', data: null, error: 'FORBIDDEN' };
        }
        var delCheck = core.validateDeleteAllReservationsConfirmation(payload);
        if (!delCheck.valid) {
          return { success: false, message: delCheck.message, data: null, error: 'VALIDATION_ERROR' };
        }
        var actorEmp = db.employees.find(function (e) { return e && e.id === session.employeeId; });
        if (!actorEmp) {
          return { success: false, message: 'UNAUTHORIZED: تعذر التحقق من حساب المستخدم الحالي.', data: null, error: 'UNAUTHORIZED' };
        }
        if (simpleHash(actorEmp.salt + ':' + String(payload.password || '')) !== actorEmp.passwordHash) {
          return { success: false, message: 'كلمة المرور المدخلة غير صحيحة.', data: null, error: 'VALIDATION_ERROR' };
        }
        var delScope = delCheck.scope || (core && core.normalizeDeleteReservationsScope
          ? core.normalizeDeleteReservationsScope(payload)
          : { scope: 'all', year: '', month: '', ym: '', periodLabelAr: 'جميع الحجوزات' });
        var allResList = Array.isArray(db.reservations) ? db.reservations : [];
        var targets = (core && core.filterReservationsForDeleteScope)
          ? core.filterReservationsForDeleteScope(allResList, delScope)
          : allResList.slice();
        var removedTotal = targets.length;
        if (delScope.scope === 'all') {
          db.reservations = [];
          db.extensions = [];
          db.assignments = [];
          db.followUps = [];
          db.followUpHistory = [];
          if (Array.isArray(db.problems)) {
            db.problems = db.problems.map(function (pr) {
              return pr && pr.reservationId ? Object.assign({}, pr, { reservationId: '' }) : pr;
            });
          }
        } else {
          var targetIdMap = {};
          targets.forEach(function (tr) { if (tr && tr.id) targetIdMap[tr.id] = true; });
          db.reservations = allResList.filter(function (r) { return !r || !targetIdMap[r.id]; });
          if (Array.isArray(db.extensions)) {
            db.extensions = db.extensions.filter(function (x) { return !x || !targetIdMap[x.reservationId]; });
          }
          if (Array.isArray(db.assignments)) {
            db.assignments = db.assignments.filter(function (x) { return !x || !targetIdMap[x.reservationId]; });
          }
          if (Array.isArray(db.followUps)) {
            db.followUps = db.followUps.filter(function (x) { return !x || !targetIdMap[x.reservationId]; });
          }
          if (Array.isArray(db.followUpHistory)) {
            db.followUpHistory = db.followUpHistory.filter(function (x) { return !x || !targetIdMap[x.reservationId]; });
          }
          if (Array.isArray(db.problems)) {
            db.problems = db.problems.map(function (pr) {
              return (pr && pr.reservationId && targetIdMap[pr.reservationId])
                ? Object.assign({}, pr, { reservationId: '' })
                : pr;
            });
          }
        }
        db._schemaV3ExactRg = true;
        var scopeText = delScope.periodLabelAr || (delScope.scope === 'month'
          ? ('شهر ' + (delScope.ym || delScope.month))
          : (delScope.scope === 'year' ? ('سنة ' + delScope.year) : 'جميع الحجوزات'));
        appendSandboxActivity(
          db,
          session.user,
          'حذف حجوزات (' + scopeText + ')',
          'Reservation',
          delScope.scope === 'all' ? 'ALL' : (delScope.ym || delScope.year || 'SCOPE'),
          'حذف ' + removedTotal + ' حجز (' + scopeText + ') مع تصدير Excel بواسطة ' + session.user.name
        );
        saveSandboxDb(db);
        return {
          success: true,
          message: 'تم حذف ' + removedTotal + ' حجز (' + scopeText + ') بنجاح.',
          data: {
            deleted: true,
            deletedReservationsCount: removedTotal,
            scope: delScope,
            exportedRows: targets
          },
          error: null
        };
      }

      case 'importReservationsFromExcel': {
        if (!core.canUserPerform(session.user, 'pull_reservations') && !core.canUserPerform(session.user, 'manage_settings')) {
          return { success: false, message: 'FORBIDDEN: لا تملك صلاحية استيراد الحجوزات.', data: null, error: 'FORBIDDEN' };
        }
        var rawImportRows = Array.isArray(payload && payload.rows) ? payload.rows : [];
        if (!rawImportRows.length) {
          return { success: false, message: 'ملف Excel فارغ أو لا يحتوي على صفوف بيانات.', data: null, error: 'VALIDATION_ERROR' };
        }
        var parsedImport = core.parseImportedReservationRows(rawImportRows, db.reservations || [], session.user);
        if (!parsedImport.validRows.length) {
          return { success: false, message: 'لا توجد صفوف صالحة للاستيراد في ملف Excel.', data: { errors: parsedImport.errors }, error: 'VALIDATION_ERROR' };
        }
        var existingByNum = {};
        if (!Array.isArray(db.reservations)) db.reservations = [];
        db.reservations.forEach(function (r, idx) {
          if (r && r.reservationNumber) {
            existingByNum[String(r.reservationNumber).trim().toLowerCase()] = idx;
          }
        });
        parsedImport.validRows.forEach(function (rec) {
          var cleanRec = Object.assign({}, rec);
          delete cleanRec._isUpdate;
          var key = String(cleanRec.reservationNumber || '').trim().toLowerCase();
          if (key && existingByNum[key] !== undefined) {
            db.reservations[existingByNum[key]] = Object.assign({}, db.reservations[existingByNum[key]], cleanRec);
          } else {
            existingByNum[key] = db.reservations.length;
            db.reservations.unshift(cleanRec);
          }
        });
        appendSandboxActivity(
          db,
          session.user,
          'استيراد حجوزات من Excel',
          'Reservation',
          'EXCEL_IMPORT',
          'استيراد ' + parsedImport.newCount + ' حجز جديد وتحديث ' + parsedImport.updateCount + ' حجز بواسطة ' + session.user.name
        );
        saveSandboxDb(db);
        return {
          success: true,
          message: 'تم استيراد ' + parsedImport.newCount + ' حجز جديد وتحديث ' + parsedImport.updateCount + ' حجز من ملف Excel.',
          data: {
            importedCount: parsedImport.newCount,
            updatedCount: parsedImport.updateCount,
            skippedRows: parsedImport.skippedRows,
            totalProcessed: parsedImport.validRows.length,
            errors: parsedImport.errors
          },
          error: null
        };
      }

      case 'getAnnouncements': {
        var annsAll = (db.announcements || []).slice().sort(function (a, b) {
          if (Boolean(b.isPinned) !== Boolean(a.isPinned)) return b.isPinned ? 1 : -1;
          return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
        });
        var annsActive = annsAll.filter(function (a) { return isSandboxAnnouncementActive(a); });
        return { success: true, message: '', data: { items: annsAll, activeItems: annsActive }, error: null };
      }

      case 'saveAnnouncement': {
        if (!core.isPrivilegedRole(session.role) && session.role !== 'supervisor') {
          return { success: false, message: 'FORBIDDEN: إدارة تعميمات الوردية متاحة للمبرمج والمشرف والمدير العام فقط.', data: null, error: 'FORBIDDEN' };
        }
        var annMsg = String(payload.message || '').trim();
        if (!annMsg) {
          return { success: false, message: 'نص التعميم أو التنبيه مطلوب.', data: null, error: 'VALIDATION_ERROR' };
        }
        var annToneRaw = String(payload.tone || 'warning').toLowerCase();
        var annTone = (annToneRaw === 'info' || annToneRaw === 'danger' || annToneRaw === 'warning') ? annToneRaw : 'warning';
        var annId = String(payload.id || '').trim() || genId('ANN');
        var annNow = new Date().toISOString();
        var existingAnnIdx = (db.announcements || []).findIndex(function (a) { return a && a.id === annId; });
        var annRecord = {
          id: annId,
          title: String(payload.title || '').trim(),
          message: annMsg,
          tone: annTone,
          isPinned: payload.isPinned !== undefined ? Boolean(payload.isPinned) : true,
          isActive: payload.isActive !== undefined ? Boolean(payload.isActive) : true,
          startsAt: String(payload.startsAt || '').trim(),
          expiresAt: String(payload.expiresAt || '').trim(),
          createdById: session.employeeId,
          createdByName: session.user.name,
          createdByRole: session.role,
          createdAt: existingAnnIdx !== -1 ? db.announcements[existingAnnIdx].createdAt : annNow,
          updatedAt: annNow
        };
        if (!Array.isArray(db.announcements)) db.announcements = [];
        if (existingAnnIdx !== -1) db.announcements[existingAnnIdx] = annRecord;
        else db.announcements.unshift(annRecord);
        appendSandboxActivity(db, session.user, 'نشر تعميم وردية', 'Announcement', annId, (annRecord.title ? (annRecord.title + ': ') : '') + annMsg.slice(0, 120));
        saveSandboxDb(db);
        var annsSorted = db.announcements.slice().sort(function (a, b) {
          if (Boolean(b.isPinned) !== Boolean(a.isPinned)) return b.isPinned ? 1 : -1;
          return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
        });
        return {
          success: true,
          message: 'تم حفظ تعميم الوردية بنجاح.',
          data: { announcement: annRecord, items: annsSorted, activeItems: annsSorted.filter(function (a) { return isSandboxAnnouncementActive(a); }) },
          error: null
        };
      }

      case 'deleteAnnouncement': {
        if (!core.isPrivilegedRole(session.role) && session.role !== 'supervisor') {
          return { success: false, message: 'FORBIDDEN: حذف تعميمات الوردية متاح للمبرمج والمشرف والمدير العام فقط.', data: null, error: 'FORBIDDEN' };
        }
        var delAnnId = String(payload.id || payload.announcementId || '').trim();
        if (!delAnnId) return { success: false, message: 'معرف التعميم مطلوب.', data: null, error: 'VALIDATION_ERROR' };
        db.announcements = (db.announcements || []).filter(function (a) { return a && a.id !== delAnnId; });
        appendSandboxActivity(db, session.user, 'حذف تعميم وردية', 'Announcement', delAnnId, 'تم حذف تعميم الوردية');
        saveSandboxDb(db);
        var remAnns = db.announcements.slice().sort(function (a, b) {
          if (Boolean(b.isPinned) !== Boolean(a.isPinned)) return b.isPinned ? 1 : -1;
          return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
        });
        return {
          success: true,
          message: 'تم حذف التعميم.',
          data: { deleted: true, items: remAnns, activeItems: remAnns.filter(function (a) { return isSandboxAnnouncementActive(a); }) },
          error: null
        };
      }

      case 'getDelegations': {
        var canManageDels = core.isPrivilegedRole(session.role) || core.canUserPerform(session.user, 'manage_employees') || core.canUserPerform(session.user, 'view_employees');
        var rawDels = Array.isArray(db.delegations) ? db.delegations : [];
        var visibleDels = canManageDels
          ? rawDels.slice()
          : rawDels.filter(function (d) { return d && d.delegateEmployeeId === session.employeeId; });
        var nowDelMs = Date.now();
        return {
          success: true,
          message: '',
          data: {
            items: visibleDels.map(function (d) {
              return Object.assign({}, d, { isActiveNow: core.isDelegationActive(d, nowDelMs) });
            })
          },
          error: null
        };
      }

      case 'saveDelegation': {
        if (!core.isPrivilegedRole(session.role) && !core.canUserPerform(session.user, 'manage_employees')) {
          return { success: false, message: 'FORBIDDEN: منح تفويض الصلاحيات المؤقت متاح للمبرمج أو المدير العام أو مسؤول إدارة الموظفين فقط.', data: null, error: 'FORBIDDEN' };
        }
        var delEmpIdTarget = String(payload.delegateEmployeeId || '').trim();
        var delStartsAt = String(payload.startsAt || '').trim() || new Date().toISOString();
        var delExpiresAt = String(payload.expiresAt || '').trim();
        var delReason = String(payload.reason || '').trim() || 'تفويض صلاحية مشرف بديل مؤقت';
        if (!delEmpIdTarget || !delExpiresAt) {
          return { success: false, message: 'يرجى تحديد الموظف البديل وتاريخ/وقت انتهاء التفويض.', data: null, error: 'VALIDATION_ERROR' };
        }
        var delStartMs = Date.parse(delStartsAt);
        var delEndMs = Date.parse(delExpiresAt);
        if (isNaN(delEndMs) || (!isNaN(delStartMs) && delEndMs <= delStartMs)) {
          return { success: false, message: 'يجب أن يكون موعد انتهاء التفويض بعد موعد البداية.', data: null, error: 'VALIDATION_ERROR' };
        }
        var delEmpObj = db.employees.find(function (e) { return e.id === delEmpIdTarget; });
        if (!delEmpObj) return { success: false, message: 'الموظف المحدد غير موجود.', data: null, error: 'NOT_FOUND' };
        if (String(delEmpObj.status || 'active') !== 'active') {
          return { success: false, message: 'لا يمكن تفويض حساب موقوف.', data: null, error: 'VALIDATION_ERROR' };
        }
        var nowDelIso = new Date().toISOString();
        var delRec = {
          id: genId('DEL'),
          delegateEmployeeId: delEmpObj.id,
          delegateEmployeeName: delEmpObj.name,
          delegatedRole: 'supervisor',
          grantedById: session.employeeId,
          grantedByName: session.user.name,
          reason: delReason,
          startsAt: delStartsAt,
          expiresAt: delExpiresAt,
          status: 'active',
          revokedAt: '',
          revokedById: '',
          revokedByName: '',
          createdAt: nowDelIso,
          updatedAt: nowDelIso
        };
        if (!Array.isArray(db.delegations)) db.delegations = [];
        db.delegations.unshift(delRec);
        pushSandboxNotification(
          db,
          delEmpObj.id,
          '',
          'delegation',
          'تم منحك صلاحية مشرف مؤقتة',
          'منحك ' + session.user.name + ' صلاحية المشرف مؤقتًا حتى ' + core.formatDisplayDateTime(delExpiresAt) + ' (' + delReason + ').',
          'Employee',
          delEmpObj.id
        );
        appendSandboxActivity(
          db,
          session.user,
          'تفويض صلاحيات مؤقت',
          'Employee',
          delEmpObj.name,
          'تفويض ' + delEmpObj.name + ' بصلاحية مشرف مؤقت حتى ' + core.formatDisplayDateTime(delExpiresAt),
          [{ field: 'delegation', label: 'الصلاحية', before: String(delEmpObj.role || 'agent'), after: 'supervisor (حتى ' + core.formatDisplayDateTime(delExpiresAt) + ')' }]
        );
        saveSandboxDb(db);
        return {
          success: true,
          message: 'تم منح تفويض المشرف المؤقت بنجاح.',
          data: { delegation: Object.assign({}, delRec, { isActiveNow: core.isDelegationActive(delRec) }) },
          error: null
        };
      }

      case 'revokeDelegation': {
        if (!core.isPrivilegedRole(session.role) && !core.canUserPerform(session.user, 'manage_employees')) {
          return { success: false, message: 'FORBIDDEN: إلغاء التفويض المؤقت متاح للمبرمج أو المدير العام أو مسؤول إدارة الموظفين فقط.', data: null, error: 'FORBIDDEN' };
        }
        var revId = String(payload.id || payload.delegationId || '').trim();
        var revTarget = (db.delegations || []).find(function (d) { return d && d.id === revId; });
        if (!revTarget) return { success: false, message: 'سجل التفويض غير موجود.', data: null, error: 'NOT_FOUND' };
        var revNow = new Date().toISOString();
        revTarget.status = 'revoked';
        revTarget.revokedAt = revNow;
        revTarget.revokedById = session.employeeId;
        revTarget.revokedByName = session.user.name;
        revTarget.updatedAt = revNow;
        appendSandboxActivity(
          db,
          session.user,
          'إلغاء تفويض مؤقت',
          'Employee',
          revTarget.delegateEmployeeName,
          'تم إلغاء التفويض المؤقت عن ' + revTarget.delegateEmployeeName,
          [{ field: 'delegation', label: 'حالة التفويض', before: 'نشط', after: 'ملغى يدويًا' }]
        );
        saveSandboxDb(db);
        return { success: true, message: 'تم إلغاء التفويض المؤقت.', data: { revoked: true }, error: null };
      }

      case 'getReservationLocks': {
        var activeLocks = pruneSandboxLocks(db);
        saveSandboxDb(db);
        return { success: true, message: '', data: { items: activeLocks }, error: null };
      }

      case 'acquireReservationLock': {
        var lockResId = String(payload.reservationId || '').trim();
        if (!lockResId) return { success: false, message: 'معرف الحجز مطلوب.', data: null, error: 'VALIDATION_ERROR' };
        pruneSandboxLocks(db);
        var existingLock = db.locks.find(function (l) { return l.reservationId === lockResId; });
        if (existingLock && existingLock.lockedById !== session.employeeId) {
          return { success: true, message: '', data: { acquired: false, lock: existingLock }, error: null };
        }
        var nowLockMs = Date.now();
        var lockObj = {
          reservationId: lockResId,
          lockedById: session.employeeId,
          lockedByName: session.user.name,
          lockedByRole: session.role,
          lockedAt: new Date(nowLockMs).toISOString(),
          expiresAt: new Date(nowLockMs + 120000).toISOString()
        };
        db.locks = db.locks.filter(function (l) { return l.reservationId !== lockResId; });
        db.locks.push(lockObj);
        saveSandboxDb(db);
        return { success: true, message: '', data: { acquired: true, lock: lockObj }, error: null };
      }

      case 'releaseReservationLock': {
        var relLockResId = String(payload.reservationId || '').trim();
        db.locks = (db.locks || []).filter(function (l) {
          if (relLockResId) {
            return !(l.reservationId === relLockResId && l.lockedById === session.employeeId);
          }
          return l.lockedById !== session.employeeId;
        });
        saveSandboxDb(db);
        return { success: true, message: '', data: { released: true }, error: null };
      }

      case 'getDeltaSync': {
        var rawSince = String(payload.updatedAfter || '').trim();
        var sinceMs = (rawSince && !isNaN(Date.parse(rawSince))) ? (Date.parse(rawSince) - 2000) : (Date.now() - 120000);
        var changedRes = (db.reservations || []).filter(function (r) {
          return Date.parse(r.updatedAt || r.lastUpdatedAt || '') > sinceMs;
        });
        var changedFu = (db.followUps || []).filter(function (f) {
          return Date.parse(f.updatedAt || f.createdAt || '') > sinceMs;
        });
        var changedPrb = (db.problems || []).filter(function (p) {
          return Date.parse(p.updatedAt || p.createdAt || '') > sinceMs;
        });
        var changedEmps = (db.employees || []).filter(function (e) {
          return Date.parse(e.updatedAt || e.createdAt || '') > sinceMs;
        }).map(function (e) {
          var copy = Object.assign({}, e);
          delete copy.passwordHash;
          delete copy.salt;
          return copy;
        });
        var myNotifDelta = sandboxExecute('getNotifications', token, {});
        var delNtfIdsDelta = [];
        (db.notifications || []).forEach(function (n) {
          if (!n) return;
          var mine = n.recipientEmployeeId === session.employeeId ||
            (!n.recipientEmployeeId && (n.recipientRole === session.role || n.recipientRole === 'all'));
          if (!mine) return;
          var dIso = n.deletedAt || (n.dismissedBy && n.dismissedBy[session.employeeId]) || '';
          if (dIso && Date.parse(dIso) > sinceMs) {
            delNtfIdsDelta.push(n.id);
          }
        });
        var activeAnnsDelta = (db.announcements || []).filter(function (a) { return isSandboxAnnouncementActive(a); });
        var activeLocksDelta = pruneSandboxLocks(db);
        var deltaTodayRadar = sandboxExecute('getTodayAndRadar', token, { summaryOnly: true, todayDate: todayIso(0) });
        var setUpdAt = String(db.settings._settings_updated_at || '');
        var settingsChangedDelta = Boolean(setUpdAt && Date.parse(setUpdAt) > sinceMs);
        var callShortcutsDelta = (settingsChangedDelta && core && core.normalizeCallWrapupShortcutsConfig)
          ? core.normalizeCallWrapupShortcutsConfig(db.settings.call_wrapup_shortcuts)
          : undefined;
        var clearAllDeltaIso = String((db.settings && db.settings['notif_deleted_all_before_' + session.employeeId]) || '');
        var clearAllDeltaBefore = (clearAllDeltaIso && Date.parse(clearAllDeltaIso) > sinceMs) ? clearAllDeltaIso : '';
        var changedCNotesDelta = (db.customerNotes || []).filter(function (n) {
          return Date.parse(n.updatedAt || n.createdAt || '') > sinceMs;
        });
        return {
          success: true,
          message: '',
          data: Object.assign({
            serverTime: new Date().toISOString(),
            syncVersion: Number(db.settings._sync_version || 1),
            changedReservations: changedRes,
            changedFollowUps: changedFu,
            changedProblems: changedPrb,
            changedEmployees: changedEmps,
            changedCustomerNotes: changedCNotesDelta,
            deletedNotificationIds: delNtfIdsDelta,
            deletedAllNotificationsBefore: clearAllDeltaBefore,
            changedSettings: settingsChangedDelta,
            settingsUpdatedAt: settingsChangedDelta ? setUpdAt : '',
            todayRadarCounts: (deltaTodayRadar && deltaTodayRadar.success && deltaTodayRadar.data) ? deltaTodayRadar.data.counts : null,
            notifications: myNotifDelta.success ? myNotifDelta.data : { items: [], unreadCount: 0 },
            announcements: activeAnnsDelta,
            locks: activeLocksDelta,
            user: session.user
          },
          callShortcutsDelta !== undefined ? { callWrapupShortcuts: callShortcutsDelta } : {},
          settingsChangedDelta ? {
            customerNotesConfig: core && core.normalizeCustomerNotesConfig ? core.normalizeCustomerNotesConfig(db.settings.customer_notes_config) : {},
            customerNoteStatuses: Array.isArray(db.customerNoteStatuses) ? db.customerNoteStatuses : []
          } : {}),
          error: null
        };
      }

      case 'bulkReassignEmployeeReservations': {
        if (!core.canUserPerform(session.user, 'assign_employees')) {
          return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية تحويل الحجوزات.', data: null, error: 'FORBIDDEN' };
        }
        var fromId = String(payload.fromEmployeeId || '').trim();
        var toId = String(payload.toEmployeeId || '').trim();
        var onlyActiveTransfer = payload.onlyActive !== false;
        if (!fromId || !toId) {
          return { success: false, message: 'يرجى تحديد الموظف المحوّل منه والموظف المستلم للوردية.', data: null, error: 'VALIDATION_ERROR' };
        }
        if (fromId === toId) {
          return { success: false, message: 'لا يمكن التحويل إلى نفس الموظف.', data: null, error: 'VALIDATION_ERROR' };
        }
        var fromEmpObj = db.employees.find(function (e) { return e.id === fromId; });
        var toEmpObj = db.employees.find(function (e) { return e.id === toId; });
        if (!fromEmpObj || !toEmpObj) return { success: false, message: 'أحد الموظفين المحددين غير موجود.', data: null, error: 'NOT_FOUND' };
        if (String(toEmpObj.status || 'active') !== 'active') {
          return { success: false, message: 'الموظف المستلم للوردية غير نشط.', data: null, error: 'VALIDATION_ERROR' };
        }
        var trNowIso = new Date().toISOString();
        var trCount = 0;
        var trNums = [];
        (db.reservations || []).forEach(function (resItem) {
          var curIds = Array.isArray(resItem.assignedEmployeeIds) ? resItem.assignedEmployeeIds : [];
          if (curIds.indexOf(fromId) === -1) return;
          if (onlyActiveTransfer && core.isReservationClosedStatus && core.isReservationClosedStatus(resItem)) return;
          var curNames = Array.isArray(resItem.assignedEmployeeNames) ? resItem.assignedEmployeeNames : [];
          var nextIds = [];
          var nextNames = [];
          var seenMap = {};
          for (var i = 0; i < curIds.length; i++) {
            var eid = String(curIds[i] || '').trim();
            if (!eid || eid === fromId || seenMap[eid]) continue;
            seenMap[eid] = true;
            nextIds.push(eid);
            nextNames.push(String(curNames[i] || eid));
          }
          if (!seenMap[toId]) {
            seenMap[toId] = true;
            nextIds.push(toId);
            nextNames.push(toEmpObj.name);
          }
          resItem.assignedEmployeeIds = nextIds;
          resItem.assignedEmployeeNames = nextNames;
          resItem.lastUpdateText = 'تحويل وردية جماعي: من ' + fromEmpObj.name + ' إلى ' + toEmpObj.name;
          resItem.lastUpdatedById = session.employeeId;
          resItem.lastUpdatedByName = session.user.name;
          resItem.lastUpdatedAt = trNowIso;
          resItem.updatedAt = trNowIso;
          (db.assignments || []).forEach(function (a) {
            if (a.reservationId === resItem.id && a.employeeId === fromId && a.status === 'active') {
              a.status = 'transferred';
              a.updatedAt = trNowIso;
            }
          });
          db.assignments.push({
            id: genId('ASN'),
            reservationId: resItem.id,
            reservationNumber: resItem.reservationNumber,
            employeeId: toEmpObj.id,
            employeeName: toEmpObj.name,
            assignedById: session.employeeId,
            assignedByName: session.user.name,
            roleType: 'shift_handover',
            status: 'active',
            assignedAt: trNowIso,
            updatedAt: trNowIso
          });
          trCount += 1;
          trNums.push(resItem.reservationNumber);
        });
        if (trCount > 0) {
          pushSandboxNotification(
            db,
            toEmpObj.id,
            toEmpObj.role,
            'assignment',
            'استلام وردية: ' + trCount + ' حجز نشط',
            'تم تحويل ' + trCount + ' حجزًا نشطًا من ' + fromEmpObj.name + ' إليك بواسطة ' + session.user.name + '.',
            'Reservation',
            trNums[0] || ''
          );
        }
        appendSandboxActivity(
          db,
          session.user,
          'تحويل جماعي للوردية',
          'Reservation',
          fromEmpObj.name + ' -> ' + toEmpObj.name,
          'تحويل ' + trCount + ' حجز نشط من ' + fromEmpObj.name + ' إلى ' + toEmpObj.name,
          [{ field: 'shiftTransfer', label: 'نقل الحجوزات النشطة', before: fromEmpObj.name, after: toEmpObj.name + ' (' + trCount + ' حجز)' }]
        );
        saveSandboxDb(db);
        return {
          success: true,
          message: 'تم تحويل ' + trCount + ' حجز نشط إلى ' + toEmpObj.name + ' بنجاح.',
          data: {
            fromEmployeeId: fromId,
            fromEmployeeName: fromEmpObj.name,
            toEmployeeId: toId,
            toEmployeeName: toEmpObj.name,
            transferredCount: trCount,
            reservationNumbers: trNums
          },
          error: null
        };
      }

      case 'bulkReassignSelectedReservations': {
        if (!core.canUserPerform(session.user, 'assign_employees')) {
          return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية إعادة توزيع الحجوزات.', data: null, error: 'FORBIDDEN' };
        }
        var selResIds = Array.isArray(payload.reservationIds)
          ? Array.from(new Set(payload.reservationIds.map(function (x) { return String(x || '').trim(); }).filter(Boolean)))
          : [];
        var targetEmpIdSel = String(payload.targetEmployeeId || payload.toEmployeeId || payload.employeeId || '').trim();
        var reassignMode = String(payload.mode || 'replace').toLowerCase() === 'add' ? 'add' : 'replace';
        if (!selResIds.length) {
          return { success: false, message: 'يرجى تحديد حجز واحد على الأقل لإعادة التوزيع.', data: null, error: 'VALIDATION_ERROR' };
        }
        if (!targetEmpIdSel) {
          return { success: false, message: 'يرجى اختيار الموظف المستلم.', data: null, error: 'VALIDATION_ERROR' };
        }
        var targetEmpSel = db.employees.find(function (e) { return e.id === targetEmpIdSel; });
        if (!targetEmpSel) return { success: false, message: 'الموظف المستلم غير موجود.', data: null, error: 'NOT_FOUND' };
        if (String(targetEmpSel.status || 'active') !== 'active') {
          return { success: false, message: 'الموظف المستلم غير نشط.', data: null, error: 'VALIDATION_ERROR' };
        }
        var selIdLookup = {};
        selResIds.forEach(function (id) { selIdLookup[id] = true; });
        var bulkNowIso = new Date().toISOString();
        var bulkUpdatedList = [];
        var bulkUpdatedNums = [];
        var bulkLastText = (reassignMode === 'add' ? 'إسناد جماعي إلى: ' : 'إعادة توزيع جماعي إلى: ') + targetEmpSel.name;

        (db.reservations || []).forEach(function (resItem) {
          if (!resItem || !selIdLookup[resItem.id]) return;
          var curIds = Array.isArray(resItem.assignedEmployeeIds) ? resItem.assignedEmployeeIds : [];
          var curNames = Array.isArray(resItem.assignedEmployeeNames) ? resItem.assignedEmployeeNames : [];
          var nextIds = [];
          var nextNames = [];
          if (reassignMode === 'add') {
            var seenB = {};
            for (var i = 0; i < curIds.length; i++) {
              var eid = String(curIds[i] || '').trim();
              if (!eid || seenB[eid]) continue;
              seenB[eid] = true;
              nextIds.push(eid);
              nextNames.push(String(curNames[i] || eid));
            }
            if (!seenB[targetEmpSel.id]) {
              nextIds.push(targetEmpSel.id);
              nextNames.push(targetEmpSel.name);
            }
          } else {
            nextIds = [targetEmpSel.id];
            nextNames = [targetEmpSel.name];
            (db.assignments || []).forEach(function (a) {
              if (a.reservationId === resItem.id && a.status === 'active') {
                a.status = 'transferred';
                a.updatedAt = bulkNowIso;
              }
            });
          }
          resItem.assignedEmployeeIds = nextIds;
          resItem.assignedEmployeeNames = nextNames;
          resItem.lastUpdateText = bulkLastText;
          resItem.lastUpdatedById = session.employeeId;
          resItem.lastUpdatedByName = session.user.name;
          resItem.lastUpdatedAt = bulkNowIso;
          resItem.updatedAt = bulkNowIso;
          db.assignments.push({
            id: genId('ASN'),
            reservationId: resItem.id,
            reservationNumber: resItem.reservationNumber,
            employeeId: targetEmpSel.id,
            employeeName: targetEmpSel.name,
            assignedById: session.employeeId,
            assignedByName: session.user.name,
            roleType: 'bulk_reassign',
            status: 'active',
            assignedAt: bulkNowIso,
            updatedAt: bulkNowIso
          });
          bulkUpdatedList.push(Object.assign({}, resItem));
          bulkUpdatedNums.push(resItem.reservationNumber);
        });

        if (bulkUpdatedList.length > 0) {
          pushSandboxNotification(
            db,
            targetEmpSel.id,
            targetEmpSel.role,
            'assignment',
            'إسناد جماعي: ' + bulkUpdatedList.length + ' حجز',
            'تم إسناد ' + bulkUpdatedList.length + ' حجزًا إليك بواسطة ' + session.user.name + ' (' + (reassignMode === 'add' ? 'إضافة للمشاركين' : 'استبدال الإسناد') + ').',
            'Reservation',
            bulkUpdatedNums[0] || ''
          );
          appendSandboxActivity(
            db,
            session.user,
            'إعادة توزيع جماعي',
            'Reservation',
            bulkUpdatedNums.slice(0, 4).join(', '),
            (reassignMode === 'add' ? 'إضافة إسناد ' : 'إعادة توزيع ') + bulkUpdatedList.length + ' حجز إلى ' + targetEmpSel.name
          );
          saveSandboxDb(db);
        }

        return {
          success: true,
          message: 'تم إعادة توزيع ' + bulkUpdatedList.length + ' حجز إلى ' + targetEmpSel.name + ' بنجاح.',
          data: {
            targetEmployeeId: targetEmpSel.id,
            targetEmployeeName: targetEmpSel.name,
            mode: reassignMode,
            updatedCount: bulkUpdatedList.length,
            reservationIds: bulkUpdatedList.map(function (r) { return r.id; }),
            reservationNumbers: bulkUpdatedNums,
            updatedReservations: bulkUpdatedList
          },
          error: null
        };
      }

      case 'rejectReservation':
      case 'cancelReservation':
      case 'restoreReservation': {
        return {
          success: false,
          message: 'FORBIDDEN_MANUAL_ACTION: تم إيقاف الرفض أو الإلغاء أو الاستعادة اليدوية؛ يتم السحب من Rental Gate تلقائياً.',
          data: null,
          error: 'FORBIDDEN_MANUAL_ACTION'
        };
      }

      case 'searchCustomerByNationalId': {
        if (!core.canUserViewCustomerId || !core.canUserViewCustomerId(session.user)) {
          return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية البحث برقم الهوية.', data: null, error: 'FORBIDDEN' };
        }
        var rawNat = String(payload.nationalId || payload.customerIdNumber || payload.query || '').trim();
        var normNat = core.normalizeNationalId ? core.normalizeNationalId(rawNat) : rawNat.replace(/\D/g, '');
        if (!normNat || normNat.length < 4) {
          return { success: false, message: 'VALIDATION_ERROR: يرجى إدخال 4 أرقام على الأقل من رقم الهوية.', data: null, error: 'VALIDATION_ERROR' };
        }
        var allowAgentAll = db.settings.allow_agent_view_all !== false;
        var matchedNat = db.reservations.filter(function (r) {
          if (!r) return false;
          if (session.role === 'agent' && !allowAgentAll && (r.assignedEmployeeIds || []).indexOf(session.employeeId) === -1) {
            return false;
          }
          var cid = core.normalizeNationalId ? core.normalizeNationalId(r.customerIdNumber || '') : String(r.customerIdNumber || '').replace(/\D/g, '');
          return cid && (cid === normNat || cid.indexOf(normNat) !== -1);
        });
        var groupedNat = core.groupCustomerLookupResults
          ? core.groupCustomerLookupResults(matchedNat, normNat)
          : { found: matchedNat.length > 0, totalMatches: matchedNat.length, customers: [] };
        return {
          success: true,
          message: '',
          data: Object.assign({}, groupedNat, { query: normNat }),
          error: null
        };
      }

      case 'saveEmployeeUiOverrides': {
        var canCustomUi = session.role === 'developer' || session.role === 'general_manager' ||
          core.canUserPerform(session.user, 'customize_ui') || core.canUserPerform(session.user, 'manage_employees');
        if (!canCustomUi) {
          return { success: false, message: 'FORBIDDEN: صلاحية تخصيص الواجهة غير متوفرة.', data: null, error: 'FORBIDDEN' };
        }
        var ovEmpId = String(payload.employeeId || '').trim();
        if (!ovEmpId) return { success: false, message: 'معرف الموظف مطلوب.', data: null, error: 'VALIDATION_ERROR' };
        var ovEmp = db.employees.find(function (e) { return e.id === ovEmpId; });
        if (!ovEmp) return { success: false, message: 'الموظف غير موجود.', data: null, error: 'NOT_FOUND' };
        if (String(ovEmp.role || '') === 'developer' && session.role !== 'developer') {
          return { success: false, message: 'FORBIDDEN: تعديل واجهة المبرمج متاح للمبرمج فقط.', data: null, error: 'FORBIDDEN' };
        }
        var normOv = core.normalizeUiOverrides ? core.normalizeUiOverrides(payload.uiOverrides) : (payload.uiOverrides || {});
        ovEmp.uiOverrides = normOv;
        ovEmp.updatedAt = new Date().toISOString();
        appendSandboxActivity(db, session.user, 'تخصيص واجهة موظف', 'Employee', ovEmp.username, 'تحديث واجهة ' + ovEmp.name);
        saveSandboxDb(db);
        return { success: true, message: 'تم حفظ تخصيص واجهة الموظف.', data: { employee: sanitizeEmp(ovEmp) }, error: null };
      }

      case 'saveRoleUiDefaults': {
        var canRoleUi = session.role === 'developer' || session.role === 'general_manager' ||
          core.canUserPerform(session.user, 'customize_ui') || core.canUserPerform(session.user, 'manage_role_ui_defaults') ||
          core.canUserPerform(session.user, 'manage_employees');
        if (!canRoleUi) {
          return { success: false, message: 'FORBIDDEN: صلاحية تخصيص الواجهة غير متوفرة.', data: null, error: 'FORBIDDEN' };
        }
        var rawRoleDef = payload.roleUiDefaults !== undefined
          ? payload.roleUiDefaults
          : (payload.role_ui_defaults !== undefined ? payload.role_ui_defaults : payload);
        var nextRoleDef = core.normalizeRoleUiDefaults ? core.normalizeRoleUiDefaults(rawRoleDef) : {};
        db.settings.role_ui_defaults = nextRoleDef;
        var rawUiSimpIn = payload.uiSimplification !== undefined ? payload.uiSimplification : payload.ui_simplification;
        if (rawUiSimpIn !== undefined) {
          db.settings.ui_simplification = core.normalizeUiSimplificationSettings(rawUiSimpIn);
        }
        saveSandboxDb(db);
        var normUiSimpOut = core.normalizeUiSimplificationSettings(db.settings.ui_simplification);
        return {
          success: true,
          message: 'تم حفظ إعدادات الواجهة الافتراضية.',
          data: {
            roleUiDefaults: nextRoleDef,
            role_ui_defaults: nextRoleDef,
            uiSimplification: normUiSimpOut,
            ui_simplification: normUiSimpOut
          },
          error: null
        };
      }

      case 'restoreUiDefaults': {
        var canRestoreUi = session.role === 'developer' || session.role === 'general_manager' ||
          core.canUserPerform(session.user, 'customize_ui') || core.canUserPerform(session.user, 'manage_role_ui_defaults') ||
          core.canUserPerform(session.user, 'manage_employees');
        if (!canRestoreUi) {
          return { success: false, message: 'FORBIDDEN: صلاحية تخصيص الواجهة غير متوفرة.', data: null, error: 'FORBIDDEN' };
        }
        var rstScope = String(payload.scope || 'all').toLowerCase();
        if (rstScope === 'employee' && payload.employeeId) {
          return sandboxExecute('saveEmployeeUiOverrides', token, { employeeId: payload.employeeId, uiOverrides: {} });
        }
        if (rstScope === 'role' && payload.role) {
          var curRoles = core.normalizeRoleUiDefaults ? core.normalizeRoleUiDefaults(db.settings.role_ui_defaults) : {};
          if (curRoles[payload.role]) curRoles[payload.role] = {};
          return sandboxExecute('saveRoleUiDefaults', token, { roleUiDefaults: curRoles });
        }
        db.settings.ui_simplification = core.normalizeUiSimplificationSettings({});
        db.settings.role_ui_defaults = {};
        if (payload.clearEmployees) {
          db.employees.forEach(function (e) {
            if (session.role === 'developer' || String(e.role || '') !== 'developer') {
              e.uiOverrides = {};
              e.updatedAt = new Date().toISOString();
            }
          });
        }
        saveSandboxDb(db);
        var defaultUiSimp = core.normalizeUiSimplificationSettings({});
        return {
          success: true,
          message: 'تمت استعادة الإعدادات الافتراضية.',
          data: {
            uiSimplification: defaultUiSimp,
            ui_simplification: defaultUiSimp,
            roleUiDefaults: {},
            role_ui_defaults: {}
          },
          error: null
        };
      }

      case 'getCustomers': {
        if (!core.canUserViewRoute(session.user, 'customers') || !core.canUserPerform(session.user, 'view_customers')) {
          return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية الوصول إلى قسم العملاء.', data: null, error: 'FORBIDDEN' };
        }
        var canViewId = core.canUserViewCustomerId ? core.canUserViewCustomerId(session.user) : false;
        var allowAllCust = db.settings.allow_agent_view_all !== false;
        var viewData = buildSandboxCustomersView(db, session.user);
        var scopedItems = (session.role === 'agent' && !allowAllCust)
          ? viewData.items.filter(function (c) {
              return (db.reservations || []).some(function (r) {
                return c.reservationIds.indexOf(r.id) !== -1 && (r.assignedEmployeeIds || []).indexOf(session.employeeId) !== -1;
              });
            })
          : viewData.items;

        var cSearch = String(payload.search || '').trim().toLowerCase();
        var cStatus = String(payload.status || '').trim();
        var cCompany = String(payload.company || '').trim();
        var cDateFrom = String(payload.dateFrom || '').trim().slice(0, 10);
        var cDateTo = String(payload.dateTo || '').trim().slice(0, 10);
        var cPrbFilter = String(payload.problemFilter || '').trim();
        var cKpi = String(payload.kpiFilter || 'all').trim();
        var cSort = String(payload.sortBy || 'last_activity').trim();

        var resByCustMap = {};
        (db.reservations || []).forEach(function (r) {
          if (!r) return;
          if (r.customerId) {
            if (!resByCustMap[r.customerId]) resByCustMap[r.customerId] = [];
            resByCustMap[r.customerId].push(r);
          }
        });

        var cFiltered = scopedItems.filter(function (c) {
          var custResListFilter = (db.reservations || []).filter(function (r) {
            return (c.reservationIds || []).indexOf(r.id) !== -1 || r.customerId === c.id;
          });
          if (cSearch) {
            var resTexts = custResListFilter.map(function (rm) {
              return (rm.reservationNumber || '') + ' ' + (rm.referenceNumber || '');
            }).join(' ');
            var hay = [
              c.fullName, c.phone, c.normalizedPhone, c.email,
              canViewId ? c.idNumber : '',
              c.lastReservationNumber, resTexts
            ].join(' ').toLowerCase();
            if (hay.indexOf(cSearch) === -1) return false;
          }
          if (cStatus) {
            var hasResStatusMatch = custResListFilter.some(function (r) {
              if (core && core.doesReservationMatchStatusFilter) {
                return core.doesReservationMatchStatusFilter(r, cStatus);
              }
              return String(r.internalStatus || '') === cStatus || String(r.originalStatusAr || '') === cStatus;
            });
            if (!hasResStatusMatch) return false;
          }
          if (cDateFrom || cDateTo) {
            var hasDateMatch = custResListFilter.some(function (r) {
              var bd = String(r.startDate || r.sourceCreatedAt || r.createdAt || '').slice(0, 10);
              if (!bd) return false;
              if (cDateFrom && bd < cDateFrom) return false;
              if (cDateTo && bd > cDateTo) return false;
              return true;
            });
            if (!hasDateMatch) return false;
          }
          if (cCompany && (c.companies || []).indexOf(cCompany) === -1) return false;
          if (cPrbFilter === 'open_problems' && c.openProblemsCount <= 0) return false;
          if (cPrbFilter === 'open_complaints' && c.openComplaintsCount <= 0) return false;
          if (cPrbFilter === 'no_problems' && c.openProblemsCount > 0) return false;

          if (cKpi === 'active_customers' && (c.status === 'غير نشط' || c.status === 'محظور')) return false;
          if (cKpi === 'with_reservations' && c.bookingsCount <= 0) return false;
          if (cKpi === 'without_reservations' && c.bookingsCount > 0) return false;
          if (cKpi === 'new' && !(c.isNew || c.status === 'جديد')) return false;
          if (cKpi === 'active' && c.activeBookingsCount <= 0) return false;
          if (cKpi === 'past' && c.pastBookingsCount <= 0) return false;
          if (cKpi === 'open_problems' && c.openProblemsCount <= 0) return false;
          if (cKpi === 'complaints' && c.openComplaintsCount <= 0) return false;
          if (cKpi === 'extensions' && c.extensionsCount <= 0) return false;
          if (cKpi === 'unfollowed' && !c.unfollowed) return false;
          if (cKpi === 'repeat' && c.bookingsCount <= 1) return false;
          if (cKpi === 'recent' && !c.isRecent) return false;
          if (cKpi === 'missing_phone' && !c.missingPhone) return false;
          if (cKpi === 'missing_email' && !c.missingEmail) return false;
          if (cKpi === 'missing_id' && !c.missingId) return false;
          return true;
        });

        cFiltered.sort(function (a, b) {
          if (cSort === 'bookings_desc') return b.bookingsCount - a.bookingsCount;
          if (cSort === 'active_desc') return b.activeBookingsCount - a.activeBookingsCount;
          if (cSort === 'amount_desc') return b.totalAmount - a.totalAmount;
          if (cSort === 'created_desc') return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
          if (cSort === 'name_asc') return String(a.fullName || '').localeCompare(String(b.fullName || ''), 'ar');
          return String(b.lastActivityAt || b.updatedAt || '').localeCompare(String(a.lastActivityAt || a.updatedAt || ''));
        });

        var cPage = Math.max(1, Math.floor(Number(payload.page || 1)));
        var rawLimit = (payload.pageSize !== undefined && payload.pageSize !== null) ? payload.pageSize : payload.limit;
        var cPageSize = Math.min(200, Math.max(1, Math.floor(Number(rawLimit || 50))));
        var cTotal = cFiltered.length;
        var cTotalPages = Math.max(1, Math.ceil(cTotal / cPageSize));
        var cSafePage = Math.min(cPage, cTotalPages);
        var cSlice = cFiltered.slice((cSafePage - 1) * cPageSize, cSafePage * cPageSize);

        var cCompaniesMap = {};
        (db.reservations || []).forEach(function (r) { if (r && r.companyName) cCompaniesMap[r.companyName] = true; });
        var cRecent = scopedItems.slice().sort(function (a, b) {
          return String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''));
        }).slice(0, 6);
        var resStatusFacetOpts = (core && Array.isArray(core.CUSTOMER_RESERVATION_STATUS_OPTIONS))
          ? core.CUSTOMER_RESERVATION_STATUS_OPTIONS.slice()
          : ['نشط', 'مكتمل', 'ملغي', 'مرفوض', 'تغيير شركة', 'ممدد', 'متأخر', 'قيد الانتظار', 'بانتظار السداد'];

        return {
          success: true,
          message: '',
          data: {
            items: cSlice,
            kpis: viewData.kpis,
            recentCustomers: cRecent,
            facets: {
              companies: Object.keys(cCompaniesMap).sort(),
              statuses: resStatusFacetOpts,
              reservationStatusOptions: resStatusFacetOpts
            },
            total: cTotal,
            page: cSafePage,
            pageSize: cPageSize,
            totalPages: cTotalPages
          },
          error: null
        };
      }

      case 'getCustomerDetails': {
        if (!core.canUserViewRoute(session.user, 'customers') || !core.canUserPerform(session.user, 'view_customers')) {
          return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية الوصول إلى قسم العملاء.', data: null, error: 'FORBIDDEN' };
        }
        var targetCid = String(payload.customerId || payload.customerKey || payload.id || '').trim();
        var lookupRes = String(payload.reservationId || payload.reservationNumber || '').trim();
        var lookupPhone = String(payload.phone || '').trim();
        if (!targetCid && !lookupRes && !lookupPhone) {
          return { success: false, message: 'معرف العميل مطلوب.', data: null, error: 'VALIDATION' };
        }

        var detView = buildSandboxCustomersView(db, session.user);
        var custObj = null;
        if (targetCid) {
          custObj = detView.items.find(function (c) { return c.id === targetCid || c.customerKey === targetCid; });
        }
        if (!custObj && lookupRes) {
          var resMatch = (db.reservations || []).find(function (r) { return r.id === lookupRes || r.reservationNumber === lookupRes; });
          if (resMatch) {
            custObj = detView.items.find(function (c) { return c.reservationIds.indexOf(resMatch.id) !== -1; });
          }
        }
        if (!custObj && lookupPhone) {
          var normDigits = lookupPhone.replace(/\D/g, '');
          var tail9 = normDigits.length >= 9 ? normDigits.slice(-9) : normDigits;
          custObj = detView.items.find(function (c) {
            var cd = String(c.normalizedPhone || c.phone || '').replace(/\D/g, '');
            return (tail9 && cd.indexOf(tail9) !== -1) || c.phone === lookupPhone;
          });
        }
        if (!custObj) {
          return { success: false, message: 'ملف العميل غير موجود.', data: null, error: 'NOT_FOUND' };
        }

        ensureSandboxCustomerRecord(db, custObj);
        var custResList = (db.reservations || []).filter(function (r) {
          return custObj.reservationIds.indexOf(r.id) !== -1 || r.customerId === custObj.id;
        }).sort(function (a, b) {
          return String(b.startDate || b.createdAt || '').localeCompare(String(a.startDate || a.createdAt || ''));
        });

        if (session.role === 'agent' && db.settings.allow_agent_view_all === false) {
          var hasAg = custResList.some(function (r) { return (r.assignedEmployeeIds || []).indexOf(session.employeeId) !== -1; });
          if (!hasAg) {
            return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية عرض ملف هذا العميل.', data: null, error: 'FORBIDDEN' };
          }
        }

        var resIdSet = {};
        var resNumSet = {};
        custResList.forEach(function (r) {
          if (r.id) resIdSet[r.id] = true;
          if (r.reservationNumber) resNumSet[r.reservationNumber] = true;
        });

        var custExts = (db.extensions || []).filter(function (e) { return resIdSet[e.reservationId] || resNumSet[e.reservationNumber]; });
        var custPrbs = (db.problems || []).filter(function (p) { return p.customerId === custObj.id || resIdSet[p.reservationId]; });
        var custFus = (db.followUps || []).filter(function (f) { return resIdSet[f.reservationId]; });
        var notesBundle = resolveSandboxNotesBundle(db, {});
        var custNotes = notesBundle.items.filter(function (n) {
          return n.customerId === custObj.id || (n.reservationId && resIdSet[n.reservationId]);
        });
        var custActs = (db.activityLog || []).filter(function (a) {
          return (a.entityType === 'Customer' && a.entityId === custObj.id) ||
                 (a.entityType === 'CustomerNote' && custNotes.some(function (cn) { return cn.id === a.entityId; })) ||
                 (a.entityType === 'Reservation' && resNumSet[a.entityId]);
        }).slice(0, 120);

        var totalAmt = 0, baseAmt = 0, extAmt = 0, paidAmt = 0, refundAmt = 0, penaltyAmt = 0;
        custResList.forEach(function (r) {
          totalAmt += Number(r.totalAmount || 0);
          baseAmt += Number(r.baseAmount || 0);
          extAmt += Number(r.extensionsAmount || 0);
          paidAmt += Number(r.paidAmount || 0);
          refundAmt += Number(r.refundAmount || 0);
          penaltyAmt += Number(r.penaltyAmount || 0);
        });

        var tl = [];
        custResList.forEach(function (r) {
          tl.push({
            id: 'TL_RES_' + r.id,
            kind: 'reservation',
            title: 'حجز ' + (r.reservationNumber || r.id) + ' — ' + (r.carName || r.companyName || ''),
            subtitle: (r.startDate || '') + ' ← ' + (r.extendedUntilDate || r.endDate || '') + ' · ' + Number(r.totalAmount || 0).toLocaleString('en-US') + ' ر.س',
            actor: r.companyName || '',
            status: r.internalStatus || '',
            at: r.sourceCreatedAt || r.createdAt || r.startDate || '',
            entityId: r.id
          });
        });
        custExts.forEach(function (e) {
          tl.push({
            id: 'TL_EXT_' + e.id,
            kind: 'extension',
            title: 'تمديد #' + (e.sequenceNumber || e.extensionNumber || '') + ' على الحجز ' + (e.reservationNumber || ''),
            subtitle: Number(e.extendDays || 0) + ' يوم · ' + Number(e.amount || 0).toLocaleString('en-US') + ' ر.س',
            actor: e.paymentMethod || e.extensionTypeAr || '',
            status: e.statusAr || e.paymentStatus || '',
            at: e.paymentDate || e.startDate || e.syncedAt || '',
            entityId: e.reservationId
          });
        });
        custPrbs.forEach(function (p) {
          tl.push({
            id: 'TL_PRB_' + p.id,
            kind: 'problem',
            title: (p.ticketType === 'شكوى' ? 'شكوى ' : 'مشكلة ') + p.problemNumber + (p.reservationNumber ? (' (' + p.reservationNumber + ')') : ''),
            subtitle: p.description || '',
            actor: p.createdByName || '',
            status: p.status || '',
            at: p.createdAt || '',
            entityId: p.id
          });
        });
        custFus.forEach(function (f) {
          tl.push({
            id: 'TL_FU_' + f.id,
            kind: 'followup',
            title: 'متابعة حجز ' + (f.reservationNumber || '') + ': ' + (f.action || f.status || ''),
            subtitle: f.notes || '',
            actor: f.employeeName || '',
            status: f.status || '',
            at: f.createdAt || '',
            entityId: f.reservationId
          });
        });
        custNotes.forEach(function (n) {
          tl.push({
            id: 'TL_NOTE_' + n.id,
            kind: 'note',
            title: (n.title || n.noteType || 'ملاحظة') + (n.reservationNumber ? (' (الحجز ' + n.reservationNumber + ')') : ''),
            subtitle: n.content || '',
            actor: n.createdByName || '',
            status: n.statusName || n.noteType || '',
            at: n.createdAt || '',
            entityId: n.id
          });
        });
        custActs.forEach(function (a) {
          tl.push({
            id: 'TL_ACT_' + a.id,
            kind: 'activity',
            title: (a.actionType || '') + (a.entityId ? (' (' + a.entityId + ')') : ''),
            subtitle: a.details || '',
            actor: a.userName || '',
            status: '',
            at: a.createdAt || ''
          });
        });
        tl.sort(function (x, y) { return String(y.at || '').localeCompare(String(x.at || '')); });

        return {
          success: true,
          message: '',
          data: {
            customer: custObj,
            reservations: core.redactReservationsList ? core.redactReservationsList(custResList, session.user) : custResList,
            extensions: custExts,
            problems: custPrbs,
            followUps: custFus,
            notes: custNotes,
            noteStatuses: notesBundle.statuses,
            notesConfig: notesBundle.config,
            financialSummary: {
              totalAmount: Number(totalAmt.toFixed(2)),
              baseAmount: Number(baseAmt.toFixed(2)),
              extensionsAmount: Number(extAmt.toFixed(2)),
              paidAmount: Number(paidAmt.toFixed(2)),
              refundAmount: Number(refundAmt.toFixed(2)),
              penaltyAmount: Number(penaltyAmt.toFixed(2)),
              outstandingAmount: Math.max(0, Number((totalAmt - paidAmt).toFixed(2))),
              bookingsCount: custResList.length,
              activeBookingsCount: custObj.activeBookingsCount,
              pastBookingsCount: custObj.pastBookingsCount,
              extensionsCount: custExts.length || custObj.extensionsCount,
              companiesCount: (custObj.companies || []).length,
              openProblemsCount: custObj.openProblemsCount,
              openComplaintsCount: custObj.openComplaintsCount
            },
            timeline: tl.slice(0, 250),
            employees: (db.employees || []).filter(function (e) { return e && e.status === 'active'; }).map(function (e) { return { id: e.id, name: e.name, role: e.role }; })
          },
          error: null
        };
      }

      case 'createCustomer': {
        if (!core.canUserPerform(session.user, 'edit_customer_details') || !core.canUserUseActionButton(session.user, 'act_edit_customer')) {
          return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية إضافة العملاء.', data: null, error: 'FORBIDDEN' };
        }
        var cName = String(payload.fullName || '').trim();
        var cPhone = String(payload.phone || '').trim();
        var cEmail = String(payload.email || '').trim();
        if (!cName) return { success: false, message: 'اسم العميل مطلوب.', data: null, error: 'VALIDATION' };
        if (!cPhone && !cEmail) return { success: false, message: 'رقم الجوال أو البريد الإلكتروني مطلوب.', data: null, error: 'VALIDATION' };

        var pMeta = core.extractPhoneCountryCode ? core.extractPhoneCountryCode(cPhone) : { countryCode: '', normalizedPhone: cPhone.replace(/\D/g, '') };
        var canIdC = core.canUserViewCustomerId ? core.canUserViewCustomerId(session.user) : false;
        var cIdNum = canIdC ? String(payload.idNumber || '').trim() : '';
        var cIdType = canIdC ? (String(payload.idType || '').trim() || (core.detectCustomerIdType ? core.detectCustomerIdType(cIdNum) : '')) : '';
        var cKey = core.buildCustomerCanonicalKey ? core.buildCustomerCanonicalKey({ phone: cPhone, email: cEmail, idNumber: cIdNum, name: cName }) : ('PH:' + pMeta.normalizedPhone);

        var curCustList = buildSandboxCustomersView(db, session.user).items;
        if (curCustList.some(function (x) { return x.customerKey === cKey; })) {
          return { success: false, message: 'يوجد عميل مسجل بنفس رقم الجوال أو الهوية بالفعل.', data: null, error: 'CONFLICT' };
        }
        var nowC = new Date().toISOString();
        var newC = {
          id: genId('CUS'),
          customerKey: cKey,
          fullName: cName,
          phone: cPhone,
          countryCode: String(payload.countryCode || pMeta.countryCode || '').trim(),
          normalizedPhone: pMeta.normalizedPhone || '',
          email: cEmail,
          idNumber: cIdNum,
          idType: cIdType,
          status: (core.CUSTOMER_STATUS_LIST || []).indexOf(payload.status) !== -1 ? payload.status : 'جديد',
          statusOverride: Boolean(payload.status && payload.status !== 'جديد'),
          notes: String(payload.notes || '').trim(),
          tags: Array.isArray(payload.tags) ? payload.tags : [],
          source: 'manual',
          lastContactAt: '',
          createdAt: nowC,
          updatedAt: nowC
        };
        if (!Array.isArray(db.customers)) db.customers = [];
        db.customers.unshift(newC);
        appendSandboxActivity(db, session.user, 'إضافة عميل', 'Customer', newC.id, cName + ' (' + (cPhone || cEmail) + ')');
        saveSandboxDb(db);
        return { success: true, message: 'تم إنشاء ملف العميل بنجاح.', data: core.redactCustomerSensitiveFields(newC, session.user), error: null };
      }

      case 'updateCustomerProfile': {
        if (!core.canUserPerform(session.user, 'edit_customer_details') || !core.canUserUseActionButton(session.user, 'act_edit_customer')) {
          return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية تعديل بيانات العملاء.', data: null, error: 'FORBIDDEN' };
        }
        var updCid = String(payload.customerId || payload.id || '').trim();
        if (!updCid) return { success: false, message: 'معرف العميل مطلوب.', data: null, error: 'VALIDATION' };
        var vBefore = buildSandboxCustomersView(db, session.user).items.find(function (c) { return c.id === updCid; });
        if (!vBefore) return { success: false, message: 'العميل غير موجود.', data: null, error: 'NOT_FOUND' };
        var recUpd = ensureSandboxCustomerRecord(db, vBefore);
        var canIdUpd = core.canUserViewCustomerId ? core.canUserViewCustomerId(session.user) : false;
        if (payload.fullName !== undefined && String(payload.fullName).trim()) recUpd.fullName = String(payload.fullName).trim();
        if (payload.phone !== undefined) {
          recUpd.phone = String(payload.phone).trim();
          var pm = core.extractPhoneCountryCode ? core.extractPhoneCountryCode(recUpd.phone) : { countryCode: '', normalizedPhone: recUpd.phone.replace(/\D/g, '') };
          recUpd.countryCode = payload.countryCode !== undefined ? String(payload.countryCode).trim() : pm.countryCode;
          recUpd.normalizedPhone = pm.normalizedPhone;
        } else if (payload.countryCode !== undefined) {
          recUpd.countryCode = String(payload.countryCode).trim();
        }
        if (payload.email !== undefined) recUpd.email = String(payload.email).trim();
        if (payload.idNumber !== undefined && canIdUpd) {
          recUpd.idNumber = String(payload.idNumber).trim();
          recUpd.idType = payload.idType !== undefined ? String(payload.idType).trim() : (core.detectCustomerIdType ? core.detectCustomerIdType(recUpd.idNumber) : '');
        }
        if (payload.status !== undefined && (core.CUSTOMER_STATUS_LIST || []).indexOf(payload.status) !== -1) {
          recUpd.status = payload.status;
          recUpd.statusOverride = true;
        }
        if (payload.notes !== undefined) recUpd.notes = String(payload.notes).trim();
        if (Array.isArray(payload.tags)) recUpd.tags = payload.tags;
        recUpd.updatedAt = new Date().toISOString();
        appendSandboxActivity(db, session.user, 'تحديث ملف عميل', 'Customer', recUpd.id, recUpd.fullName);
        saveSandboxDb(db);
        return { success: true, message: 'تم تحديث بيانات العميل.', data: { customer: core.redactCustomerSensitiveFields(recUpd, session.user) }, error: null };
      }

      case 'getCustomerNotesConfig': {
        var cfgCn = (core && core.normalizeCustomerNotesConfig)
          ? core.normalizeCustomerNotesConfig(db.settings && db.settings.customer_notes_config)
          : {};
        var stBundle = resolveSandboxNotesBundle(db, {});
        return { success: true, message: '', data: { config: cfgCn, statuses: stBundle.statuses }, error: null };
      }

      case 'saveCustomerNotesConfig': {
        if (!core.canUserPerform(session.user, 'manage_customer_notes_settings') && !core.canUserPerform(session.user, 'manage_settings')) {
          return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية تعديل إعدادات قسم ملاحظات العملاء.', data: null, error: 'FORBIDDEN' };
        }
        var nextCfgCn = (core && core.normalizeCustomerNotesConfig)
          ? core.normalizeCustomerNotesConfig(payload.config || payload)
          : {};
        nextCfgCn.updatedAt = new Date().toISOString();
        nextCfgCn.updatedBy = session.user ? session.user.name : '';
        db.settings.customer_notes_config = nextCfgCn;
        db.settings._settings_updated_at = nextCfgCn.updatedAt;
        appendSandboxActivity(db, session.user, 'تحديث إعدادات ملاحظات العملاء', 'Settings', 'customer_notes_config', 'تحديث إعدادات قسم ملاحظات العملاء والأزرار');
        saveSandboxDb(db);
        return { success: true, message: 'تم حفظ إعدادات قسم ملاحظات العملاء بنجاح.', data: { config: nextCfgCn }, error: null };
      }

      case 'getCustomerNoteStatuses': {
        var bSt = resolveSandboxNotesBundle(db, {});
        var listSt = payload.activeOnly ? bSt.statuses.filter(function (s) { return s.isActive; }) : bSt.statuses;
        return { success: true, message: '', data: { items: listSt, statuses: listSt }, error: null };
      }

      case 'saveCustomerNoteStatus': {
        if (!core.canUserPerform(session.user, 'manage_customer_note_statuses') && !core.canUserPerform(session.user, 'manage_settings')) {
          return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية إدارة حالات الملاحظات.', data: null, error: 'FORBIDDEN' };
        }
        var rawStName = String(payload.name || '').trim();
        if (!rawStName) return { success: false, message: 'اسم الحالة مطلوب.', data: null, error: 'VALIDATION_ERROR' };
        var dupSt = (db.customerNoteStatuses || []).find(function (s) {
          return s && String(s.name || '').trim().toLowerCase() === rawStName.toLowerCase() && String(s.id) !== String(payload.id || '');
        });
        if (dupSt) return { success: false, message: 'يوجد حالة ملاحظة بنفس الاسم بالفعل.', data: null, error: 'CONFLICT' };
        var normSt = core.normalizeCustomerNoteStatusRecord({
          id: payload.id || genId('CNS'),
          name: rawStName,
          description: String(payload.description || '').trim(),
          color: String(payload.color || '#3b82f6'),
          sortOrder: Number(payload.sortOrder || ((db.customerNoteStatuses || []).length + 1) * 10),
          isActive: payload.isActive !== false,
          isDefault: Boolean(payload.isDefault),
          allowAgentSelect: payload.allowAgentSelect !== false,
          isClosedStatus: Boolean(payload.isClosedStatus),
          updatedAt: new Date().toISOString()
        });
        if (normSt.isDefault) {
          (db.customerNoteStatuses || []).forEach(function (s) { if (s && s.id !== normSt.id) s.isDefault = false; });
        }
        var exIdx = (db.customerNoteStatuses || []).findIndex(function (s) { return s && s.id === normSt.id; });
        if (exIdx >= 0) db.customerNoteStatuses[exIdx] = Object.assign({}, db.customerNoteStatuses[exIdx], normSt);
        else db.customerNoteStatuses.push(normSt);
        (db.customerNotes || []).forEach(function (n) {
          if (n && n.statusId === normSt.id) {
            n.statusName = normSt.name;
            n.statusColor = normSt.color;
          }
        });
        db.settings._settings_updated_at = new Date().toISOString();
        appendSandboxActivity(db, session.user, exIdx >= 0 ? 'تعديل حالة ملاحظة' : 'إضافة حالة ملاحظة', 'CustomerNoteStatus', normSt.id, normSt.name);
        saveSandboxDb(db);
        return { success: true, message: 'تم حفظ حالة الملاحظة بنجاح.', data: { status: normSt }, error: null };
      }

      case 'toggleCustomerNoteStatus': {
        if (!core.canUserPerform(session.user, 'manage_customer_note_statuses') && !core.canUserPerform(session.user, 'manage_settings')) {
          return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية تفعيل/تعطيل الحالات.', data: null, error: 'FORBIDDEN' };
        }
        var togId = String(payload.id || '').trim();
        var togSt = (db.customerNoteStatuses || []).find(function (s) { return s && s.id === togId; });
        if (!togSt) return { success: false, message: 'الحالة غير موجودة.', data: null, error: 'NOT_FOUND' };
        togSt.isActive = typeof payload.isActive === 'boolean' ? payload.isActive : !togSt.isActive;
        togSt.updatedAt = new Date().toISOString();
        db.settings._settings_updated_at = togSt.updatedAt;
        appendSandboxActivity(db, session.user, togSt.isActive ? 'تفعيل حالة ملاحظة' : 'تعطيل حالة ملاحظة', 'CustomerNoteStatus', togSt.id, togSt.name);
        saveSandboxDb(db);
        return { success: true, message: togSt.isActive ? 'تم تفعيل الحالة.' : 'تم تعطيل الحالة.', data: { status: togSt }, error: null };
      }

      case 'deleteCustomerNoteStatus': {
        if (!core.canUserPerform(session.user, 'manage_customer_note_statuses') && !core.canUserPerform(session.user, 'manage_settings')) {
          return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية حذف حالات الملاحظات.', data: null, error: 'FORBIDDEN' };
        }
        var delStId = String(payload.id || '').trim();
        var delStObj = (db.customerNoteStatuses || []).find(function (s) { return s && s.id === delStId; });
        if (!delStObj) return { success: false, message: 'الحالة غير موجودة.', data: null, error: 'NOT_FOUND' };
        if ((db.customerNoteStatuses || []).length <= 1) {
          return { success: false, message: 'لا يمكن حذف آخر حالة متبقية في النظام.', data: null, error: 'VALIDATION_ERROR' };
        }
        var linkedNotes = (db.customerNotes || []).filter(function (n) { return n && !n.deletedAt && n.statusId === delStId; });
        var repStId = String(payload.replacementStatusId || '').trim();
        if (linkedNotes.length > 0 && (!repStId || repStId === delStId)) {
          return { success: false, message: 'توجد ' + linkedNotes.length + ' ملاحظة مرتبطة بهذه الحالة — يجب اختيار حالة بديلة لترحيل السجلات إليها قبل الحذف.', data: { linkedCount: linkedNotes.length }, error: 'VALIDATION_ERROR' };
        }
        var repStObj = repStId ? (db.customerNoteStatuses || []).find(function (s) { return s && s.id === repStId; }) : null;
        if (repStId && !repStObj) return { success: false, message: 'الحالة البديلة غير موجودة.', data: null, error: 'NOT_FOUND' };
        var migratedCnt = 0;
        if (repStObj) {
          (db.customerNotes || []).forEach(function (n) {
            if (n && n.statusId === delStId) {
              n.statusId = repStObj.id;
              n.statusName = repStObj.name;
              n.statusColor = repStObj.color;
              n.updatedAt = new Date().toISOString();
              if (!n.deletedAt) migratedCnt += 1;
            }
          });
        }
        db.customerNoteStatuses = (db.customerNoteStatuses || []).filter(function (s) { return s && s.id !== delStId; });
        if (delStObj.isDefault && db.customerNoteStatuses[0]) {
          db.customerNoteStatuses[0].isDefault = true;
        }
        db.settings._settings_updated_at = new Date().toISOString();
        appendSandboxActivity(db, session.user, 'حذف حالة ملاحظة', 'CustomerNoteStatus', delStId, delStObj.name + (migratedCnt ? (' — ترحيل ' + migratedCnt + ' ملاحظة إلى ' + repStObj.name) : ''));
        saveSandboxDb(db);
        return { success: true, message: 'تم حذف الحالة بنجاح.', data: { deleted: true, id: delStId, migratedCount: migratedCnt, replacementStatusId: repStId }, error: null };
      }

      case 'getCustomerNotes': {
        if (!core.canUserPerform(session.user, 'view_customer_notes') && !core.canUserPerform(session.user, 'view_customers')) {
          return { success: false, message: 'FORBIDDEN: ليس لديك صلاحية عرض ملاحظات العملاء.', data: null, error: 'FORBIDDEN' };
        }
        var bundleGn = resolveSandboxNotesBundle(db, {
          customerId: payload.customerId,
          reservationId: payload.reservationId,
          problemId: payload.problemId
        });
        var fNotes = bundleGn.items.filter(function (n) {
          if (payload.statusId && n.statusId !== payload.statusId) return false;
          if (payload.noteType && n.noteType !== payload.noteType) return false;
          if (payload.sourceSection && n.sourceSection !== payload.sourceSection) return false;
          if (payload.assignedEmployeeId && n.assignedEmployeeId !== payload.assignedEmployeeId) return false;
          var dStr = String(n.createdAt || '').slice(0, 10);
          if (payload.dateFrom && dStr < String(payload.dateFrom).slice(0, 10)) return false;
          if (payload.dateTo && dStr > String(payload.dateTo).slice(0, 10)) return false;
          if (payload.search) {
            var qn = String(payload.search || '').trim().toLowerCase();
            var h = [n.title, n.content, n.reservationNumber, n.problemNumber, n.createdByName, n.statusName].join(' ').toLowerCase();
            if (h.indexOf(qn) === -1) return false;
          }
          return true;
        });
        var statsGn = { total: fNotes.length, open: 0, closed: 0, internal: 0 };
        fNotes.forEach(function (n) {
          if (n.isClosed || n.statusIsClosed) statsGn.closed += 1;
          else statsGn.open += 1;
          if (n.isInternal) statsGn.internal += 1;
        });
        var sortGn = String(payload.sortBy || (bundleGn.config.general && bundleGn.config.general.defaultSort) || 'newest');
        fNotes.sort(function (a, b) {
          if (sortGn === 'oldest') return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
          if (sortGn === 'updated' || sortGn === 'updated_desc') return String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''));
          if (sortGn === 'status') return String(a.statusName || '').localeCompare(String(b.statusName || ''), 'ar');
          return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
        });
        var pgN = Math.max(1, Number(payload.page || 1));
        var psN = Math.min(200, Math.max(5, Number(payload.pageSize || (bundleGn.config.general && bundleGn.config.general.pageSize) || 50)));
        var totPagesN = Math.max(1, Math.ceil(fNotes.length / psN));
        return {
          success: true,
          message: '',
          data: {
            items: fNotes.slice((pgN - 1) * psN, pgN * psN),
            statuses: bundleGn.statuses,
            config: bundleGn.config,
            stats: statsGn,
            total: fNotes.length,
            page: pgN,
            pageSize: psN,
            totalPages: totPagesN
          },
          error: null
        };
      }

      case 'addCustomerNote': {
        var addBundle = resolveSandboxNotesBundle(db, {});
        var btnAddEval = core.evaluateCustomerNoteButtonAccess(session.user, 'add_note', null, addBundle.config, { checkConfirm: true, confirmed: Boolean(payload.confirmed) });
        if (!btnAddEval.allowed) {
          var needConfAdd = btnAddEval.reason === 'CONFIRMATION_REQUIRED';
          return { success: false, message: btnAddEval.message || btnAddEval.reason || 'FORBIDDEN: ليس لديك صلاحية إضافة ملاحظات للعميل.', data: { needsConfirmation: needConfAdd }, error: needConfAdd ? 'CONFIRM_REQUIRED' : 'FORBIDDEN' };
        }
        var vAddRes = core.validateCustomerNotePayload(payload, addBundle.config, addBundle.statuses, session.user);
        if (!vAddRes.valid) {
          return { success: false, message: vAddRes.message || 'بيانات الملاحظة غير مكتملة.', data: null, error: 'VALIDATION_ERROR' };
        }
        var noteCid = String(payload.customerId || '').trim();
        var noteResId = String(payload.reservationId || '').trim();
        var notePrbId = String(payload.problemId || '').trim();
        var rmNote = noteResId ? (db.reservations || []).find(function (r) { return r.id === noteResId || r.reservationNumber === noteResId; }) : null;
        var prbNote = notePrbId ? (db.problems || []).find(function (p) { return p.id === notePrbId || p.problemNumber === notePrbId; }) : null;
        if (!noteResId && prbNote && prbNote.reservationId) noteResId = prbNote.reservationId;
        if (!rmNote && noteResId) rmNote = (db.reservations || []).find(function (r) { return r.id === noteResId; });
        var vNote = noteCid ? buildSandboxCustomersView(db, session.user).items.find(function (c) { return c.id === noteCid; }) : null;
        if (!vNote && rmNote) {
          vNote = buildSandboxCustomersView(db, session.user).items.find(function (c) { return c.reservationIds.indexOf(rmNote.id) !== -1; });
        }
        var recNoteCust = vNote ? ensureSandboxCustomerRecord(db, vNote) : null;
        if (!recNoteCust && !noteResId && !notePrbId && !(addBundle.config.addNote && addBundle.config.addNote.allowStandalone)) {
          return { success: false, message: 'العميل أو السجل المرتبط غير موجود.', data: null, error: 'NOT_FOUND' };
        }
        var stMatchAdd = vAddRes.status || addBundle.statuses.find(function (s) { return s.isActive; }) || addBundle.statuses[0];
        var reqEmpIdAdd = String(payload.assignedEmployeeId || '').trim();
        var asgEmpAdd = reqEmpIdAdd ? (db.employees || []).find(function (e) { return e.id === reqEmpIdAdd; }) : null;
        var rawAttsAdd = Array.isArray(payload.attachments) ? payload.attachments : [];
        if (rawAttsAdd.length > 0) {
          var evalAttInit = core.evaluateCustomerNoteButtonAccess(session.user, 'attach_file', null, addBundle.config);
          if (!evalAttInit.allowed) {
            return { success: false, message: evalAttInit.message || 'FORBIDDEN: ليس لديك صلاحية إرفاق ملفات.', data: null, error: 'FORBIDDEN' };
          }
          var maxBytesAdd = Math.max(1, Number((addBundle.config.addNote && addBundle.config.addNote.maxAttachmentSizeMb) || 5)) * 1024 * 1024;
          var allowedTypesAdd = (addBundle.config.addNote && Array.isArray(addBundle.config.addNote.allowedAttachmentTypes)) ? addBundle.config.addNote.allowedAttachmentTypes : [];
          for (var ai = 0; ai < rawAttsAdd.length; ai++) {
            var attCk = rawAttsAdd[ai] || {};
            if (Number(attCk.fileSize || 0) > maxBytesAdd) {
              return { success: false, message: 'حجم المرفق يتجاوز الحد المسموح (' + ((addBundle.config.addNote && addBundle.config.addNote.maxAttachmentSizeMb) || 5) + ' MB).', data: null, error: 'VALIDATION_ERROR' };
            }
            if (allowedTypesAdd.length > 0 && attCk.mimeType && allowedTypesAdd.indexOf(String(attCk.mimeType)) === -1) {
              return { success: false, message: 'نوع المرفق "' + attCk.mimeType + '" غير مدعوم.', data: null, error: 'VALIDATION_ERROR' };
            }
          }
        }
        var nowNote = new Date().toISOString();
        var newAtts = rawAttsAdd.slice(0, 5).map(function (att) {
          var urlVal = String(att.storageUrl || att.dataUrl || '');
          return {
            id: genId('ATT'),
            fileName: String(att.fileName || 'file').trim(),
            mimeType: String(att.mimeType || 'application/octet-stream'),
            fileSize: Number(att.fileSize || 0),
            storageUrl: urlVal,
            dataUrl: urlVal,
            uploadedById: session.employeeId,
            uploadedByName: session.user.name,
            createdAt: nowNote
          };
        });
        var isClosedAdd = Boolean(stMatchAdd && stMatchAdd.isClosedStatus);
        var newNoteObj = {
          id: genId('CNOTE'),
          customerId: recNoteCust ? recNoteCust.id : noteCid,
          customerName: recNoteCust ? recNoteCust.fullName : '',
          reservationId: rmNote ? rmNote.id : noteResId,
          reservationNumber: String(payload.reservationNumber || (rmNote && rmNote.reservationNumber) || (prbNote && prbNote.reservationNumber) || '').trim(),
          problemId: prbNote ? prbNote.id : notePrbId,
          problemNumber: String(payload.problemNumber || (prbNote && prbNote.problemNumber) || '').trim(),
          sourceSection: String(payload.sourceSection || (notePrbId ? 'problems' : (noteResId ? 'reservations' : 'customers'))),
          title: vAddRes.title || '',
          content: vAddRes.content || '',
          noteType: vAddRes.noteType || 'ملاحظة',
          statusId: stMatchAdd ? stMatchAdd.id : '',
          statusName: stMatchAdd ? stMatchAdd.name : 'جديدة',
          statusColor: stMatchAdd ? stMatchAdd.color : '#3b82f6',
          statusIsActive: stMatchAdd ? Boolean(stMatchAdd.isActive) : true,
          statusIsClosed: isClosedAdd,
          isClosed: isClosedAdd,
          closedAt: isClosedAdd ? nowNote : '',
          closedById: isClosedAdd ? session.employeeId : '',
          closedByName: isClosedAdd ? session.user.name : '',
          isInternal: Boolean(vAddRes.isInternal),
          assignedEmployeeId: asgEmpAdd ? asgEmpAdd.id : '',
          assignedEmployeeName: asgEmpAdd ? asgEmpAdd.name : '',
          attachments: newAtts,
          createdById: session.employeeId,
          createdByName: session.user.name,
          updatedById: session.employeeId,
          updatedByName: session.user.name,
          deletedAt: '',
          createdAt: nowNote,
          updatedAt: nowNote
        };
        if (!Array.isArray(db.customerNotes)) db.customerNotes = [];
        db.customerNotes.unshift(newNoteObj);
        if (!Array.isArray(db.customerNoteHistory)) db.customerNoteHistory = [];
        db.customerNoteHistory.unshift({
          id: genId('CNH'),
          noteId: newNoteObj.id,
          actionType: 'إنشاء ملاحظة',
          fieldName: 'status',
          oldValue: '',
          newValue: newNoteObj.statusName + ' — ' + newNoteObj.content.slice(0, 80),
          actorId: session.employeeId,
          actorName: session.user.name,
          actorRole: session.role,
          createdAt: nowNote
        });
        if (recNoteCust) {
          if (newNoteObj.noteType !== 'ملاحظة') recNoteCust.lastContactAt = nowNote;
          recNoteCust.updatedAt = nowNote;
          dispatchSandboxMentionNotifications(db, session.user, [newNoteObj.title, newNoteObj.content], 'Customer', recNoteCust.id, recNoteCust.fullName);
        }
        var addNotifCfg = addBundle.config.notifications || {};
        if (addNotifCfg.onAdd !== false) {
          var rolesTargetAdd = Array.isArray(addNotifCfg.notifyRoles) ? addNotifCfg.notifyRoles : ['supervisor', 'general_manager'];
          rolesTargetAdd.forEach(function (rKey) {
            if (rKey && rKey !== session.role) {
              pushSandboxNotification(db, '', rKey, 'customer_note_onAdd', 'ملاحظة عميل جديدة', session.user.name + ': ' + newNoteObj.content.slice(0, 90), 'Customer', newNoteObj.customerId || newNoteObj.id);
            }
          });
        }
        if (addNotifCfg.onAssign !== false && asgEmpAdd && asgEmpAdd.id !== session.employeeId) {
          pushSandboxNotification(db, asgEmpAdd.id, '', 'customer_note_assigned', 'ملاحظة عميل مسندة إليك', session.user.name + ': ' + newNoteObj.content.slice(0, 90), 'Customer', newNoteObj.customerId || newNoteObj.id);
        }
        if (!addBundle.config.activityLog || addBundle.config.activityLog.trackAdd !== false) {
          appendSandboxActivity(db, session.user, 'إضافة ملاحظة عميل', 'Customer', newNoteObj.customerId || newNoteObj.id, (recNoteCust ? recNoteCust.fullName : newNoteObj.reservationNumber) + ': ' + newNoteObj.content.slice(0, 100));
        }
        saveSandboxDb(db);
        return { success: true, message: 'تمت إضافة الملاحظة بنجاح.', data: { note: newNoteObj }, error: null };
      }

      case 'updateCustomerNote': {
        var updBundle = resolveSandboxNotesBundle(db, {});
        var targetNoteUpd = (db.customerNotes || []).find(function (n) { return n && !n.deletedAt && n.id === String(payload.noteId || ''); });
        if (!targetNoteUpd) return { success: false, message: 'الملاحظة غير موجودة.', data: null, error: 'NOT_FOUND' };
        var evalUpd = core.evaluateCustomerNoteButtonAccess(session.user, 'edit_note', targetNoteUpd, updBundle.config, { checkConfirm: true, confirmed: Boolean(payload.confirmed) });
        if (!evalUpd.allowed) {
          var needConfUpd = evalUpd.reason === 'CONFIRMATION_REQUIRED';
          return { success: false, message: evalUpd.message || evalUpd.reason || 'FORBIDDEN: ليس لديك صلاحية تعديل هذه الملاحظة.', data: { needsConfirmation: needConfUpd }, error: needConfUpd ? 'CONFIRM_REQUIRED' : 'FORBIDDEN' };
        }
        if (payload.expectedUpdatedAt && targetNoteUpd.updatedAt && String(payload.expectedUpdatedAt) !== String(targetNoteUpd.updatedAt)) {
          return { success: false, message: 'CONFLICT: تم تعديل الملاحظة من مستخدم آخر، يرجى التحديث أولاً.', data: null, error: 'CONFLICT' };
        }
        var nextContentUpd = payload.content !== undefined ? String(payload.content).trim() : targetNoteUpd.content;
        if (!nextContentUpd) return { success: false, message: 'محتوى الملاحظة مطلوب.', data: null, error: 'VALIDATION_ERROR' };
        var prevContentUpd = targetNoteUpd.content || '';
        if (payload.title !== undefined) targetNoteUpd.title = String(payload.title).trim();
        targetNoteUpd.content = nextContentUpd;
        if (payload.noteType && (core.CUSTOMER_NOTE_TYPES || []).indexOf(payload.noteType) !== -1) {
          targetNoteUpd.noteType = payload.noteType;
        }
        if (typeof payload.isInternal === 'boolean') targetNoteUpd.isInternal = payload.isInternal;
        if (payload.statusId && payload.statusId !== targetNoteUpd.statusId) {
          var nextStUpd = updBundle.statuses.find(function (s) { return s.id === payload.statusId; });
          if (nextStUpd) {
            if (!nextStUpd.isActive) {
              return { success: false, message: 'لا يمكن اختيار حالة معطلة لملاحظة محدثة.', data: null, error: 'VALIDATION_ERROR' };
            }
            targetNoteUpd.statusId = nextStUpd.id;
            targetNoteUpd.statusName = nextStUpd.name;
            targetNoteUpd.statusColor = nextStUpd.color;
            targetNoteUpd.statusIsActive = Boolean(nextStUpd.isActive);
            targetNoteUpd.statusIsClosed = Boolean(nextStUpd.isClosedStatus);
            targetNoteUpd.isClosed = Boolean(nextStUpd.isClosedStatus);
            if (nextStUpd.isClosedStatus) {
              targetNoteUpd.closedAt = targetNoteUpd.closedAt || new Date().toISOString();
              targetNoteUpd.closedById = targetNoteUpd.closedById || session.employeeId;
              targetNoteUpd.closedByName = targetNoteUpd.closedByName || session.user.name;
            } else {
              targetNoteUpd.closedAt = '';
              targetNoteUpd.closedById = '';
              targetNoteUpd.closedByName = '';
            }
          }
        }
        targetNoteUpd.updatedById = session.employeeId;
        targetNoteUpd.updatedByName = session.user.name;
        targetNoteUpd.updatedAt = new Date().toISOString();
        if (!Array.isArray(db.customerNoteHistory)) db.customerNoteHistory = [];
        db.customerNoteHistory.unshift({
          id: genId('CNH'),
          noteId: targetNoteUpd.id,
          actionType: 'تعديل ملاحظة',
          fieldName: 'content',
          oldValue: prevContentUpd.slice(0, 120),
          newValue: nextContentUpd.slice(0, 120),
          actorId: session.employeeId,
          actorName: session.user.name,
          actorRole: session.role,
          createdAt: targetNoteUpd.updatedAt
        });
        if (!updBundle.config.activityLog || updBundle.config.activityLog.trackEdit !== false) {
          appendSandboxActivity(db, session.user, 'تعديل ملاحظة عميل', 'Customer', targetNoteUpd.customerId || targetNoteUpd.id, nextContentUpd.slice(0, 100));
        }
        saveSandboxDb(db);
        return { success: true, message: 'تم تحديث الملاحظة بنجاح.', data: { note: targetNoteUpd }, error: null };
      }

      case 'changeCustomerNoteStatus': {
        var chgBundle = resolveSandboxNotesBundle(db, {});
        var targetNoteChg = (db.customerNotes || []).find(function (n) { return n && !n.deletedAt && n.id === String(payload.noteId || ''); });
        if (!targetNoteChg) return { success: false, message: 'الملاحظة غير موجودة.', data: null, error: 'NOT_FOUND' };
        var evalChg = core.evaluateCustomerNoteButtonAccess(session.user, 'change_status', targetNoteChg, chgBundle.config, { checkConfirm: true, confirmed: Boolean(payload.confirmed) });
        if (!evalChg.allowed) {
          var needConfChg = evalChg.reason === 'CONFIRMATION_REQUIRED';
          return { success: false, message: evalChg.message || evalChg.reason || 'FORBIDDEN: ليس لديك صلاحية تغيير حالة الملاحظة.', data: { needsConfirmation: needConfChg }, error: needConfChg ? 'CONFIRM_REQUIRED' : 'FORBIDDEN' };
        }
        var targetStObj = chgBundle.statuses.find(function (s) {
          return s.id === payload.statusId || (payload.statusName && s.name === payload.statusName);
        });
        if (!targetStObj) return { success: false, message: 'الحالة المطلوبة غير موجودة.', data: null, error: 'NOT_FOUND' };
        if (!targetStObj.isActive) return { success: false, message: 'لا يمكن اختيار حالة معطلة لملاحظة.', data: null, error: 'VALIDATION_ERROR' };
        if (session.role === 'agent' && !targetStObj.allowAgentSelect) {
          return { success: false, message: 'FORBIDDEN: هذه الحالة غير متاحة لاختيار الموظف.', data: null, error: 'FORBIDDEN' };
        }
        var prevStChg = targetNoteChg.statusName || '';
        var chgNow = new Date().toISOString();
        targetNoteChg.statusId = targetStObj.id;
        targetNoteChg.statusName = targetStObj.name;
        targetNoteChg.statusColor = targetStObj.color;
        targetNoteChg.statusIsActive = Boolean(targetStObj.isActive);
        targetNoteChg.statusIsClosed = Boolean(targetStObj.isClosedStatus);
        targetNoteChg.isClosed = Boolean(targetStObj.isClosedStatus);
        targetNoteChg.closedAt = targetStObj.isClosedStatus ? chgNow : '';
        targetNoteChg.closedById = targetStObj.isClosedStatus ? session.employeeId : '';
        targetNoteChg.closedByName = targetStObj.isClosedStatus ? session.user.name : '';
        targetNoteChg.updatedById = session.employeeId;
        targetNoteChg.updatedByName = session.user.name;
        targetNoteChg.updatedAt = chgNow;
        if (!Array.isArray(db.customerNoteHistory)) db.customerNoteHistory = [];
        db.customerNoteHistory.unshift({
          id: genId('CNH'),
          noteId: targetNoteChg.id,
          actionType: 'تغيير الحالة',
          fieldName: 'status',
          oldValue: prevStChg,
          newValue: targetStObj.name,
          actorId: session.employeeId,
          actorName: session.user.name,
          actorRole: session.role,
          createdAt: chgNow
        });
        if (!chgBundle.config.activityLog || chgBundle.config.activityLog.trackStatusChange !== false) {
          appendSandboxActivity(db, session.user, 'تغيير حالة ملاحظة', 'Customer', targetNoteChg.customerId || targetNoteChg.id, prevStChg + ' ← ' + targetStObj.name);
        }
        saveSandboxDb(db);
        return { success: true, message: 'تم تغيير حالة الملاحظة إلى "' + targetStObj.name + '".', data: { note: targetNoteChg }, error: null };
      }

      case 'assignCustomerNoteEmployee': {
        var asgBundleN = resolveSandboxNotesBundle(db, {});
        var targetNoteAsg = (db.customerNotes || []).find(function (n) { return n && !n.deletedAt && n.id === String(payload.noteId || ''); });
        if (!targetNoteAsg) return { success: false, message: 'الملاحظة غير موجودة.', data: null, error: 'NOT_FOUND' };
        var evalAsgN = core.evaluateCustomerNoteButtonAccess(session.user, 'assign_note', targetNoteAsg, asgBundleN.config, { checkConfirm: true, confirmed: Boolean(payload.confirmed) });
        if (!evalAsgN.allowed) {
          var needConfAsg = evalAsgN.reason === 'CONFIRMATION_REQUIRED';
          return { success: false, message: evalAsgN.message || evalAsgN.reason || 'FORBIDDEN: ليس لديك صلاحية إسناد مهمة الملاحظة.', data: { needsConfirmation: needConfAsg }, error: needConfAsg ? 'CONFIRM_REQUIRED' : 'FORBIDDEN' };
        }
        var targetEmpIdN = String(payload.employeeId || '').trim();
        var targetEmpObjN = targetEmpIdN ? (db.employees || []).find(function (e) { return e.id === targetEmpIdN; }) : null;
        if (targetEmpIdN && !targetEmpObjN) return { success: false, message: 'الموظف غير موجود.', data: null, error: 'NOT_FOUND' };
        var oldEmpNameN = targetNoteAsg.assignedEmployeeName || 'غير معين';
        targetNoteAsg.assignedEmployeeId = targetEmpObjN ? targetEmpObjN.id : '';
        targetNoteAsg.assignedEmployeeName = targetEmpObjN ? targetEmpObjN.name : '';
        targetNoteAsg.updatedById = session.employeeId;
        targetNoteAsg.updatedByName = session.user.name;
        targetNoteAsg.updatedAt = new Date().toISOString();
        if (!Array.isArray(db.customerNoteHistory)) db.customerNoteHistory = [];
        db.customerNoteHistory.unshift({
          id: genId('CNH'),
          noteId: targetNoteAsg.id,
          actionType: 'تعيين موظف للملاحظة',
          fieldName: 'assignedEmployee',
          oldValue: oldEmpNameN,
          newValue: targetNoteAsg.assignedEmployeeName || 'غير معين',
          actorId: session.employeeId,
          actorName: session.user.name,
          actorRole: session.role,
          createdAt: targetNoteAsg.updatedAt
        });
        if (targetEmpObjN && targetEmpObjN.id !== session.employeeId) {
          pushSandboxNotification(db, targetEmpObjN.id, '', 'customer_note_assigned', 'إسناد متابعة ملاحظة عميل', session.user.name + ' أسند لك متابعة الملاحظة: ' + (targetNoteAsg.content || '').slice(0, 80), 'Customer', targetNoteAsg.customerId || targetNoteAsg.id);
        }
        if (!asgBundleN.config.activityLog || asgBundleN.config.activityLog.trackAssign !== false) {
          appendSandboxActivity(db, session.user, 'إسناد متابعة ملاحظة', 'Customer', targetNoteAsg.customerId || targetNoteAsg.id, targetNoteAsg.assignedEmployeeName || 'بدون موظف');
        }
        saveSandboxDb(db);
        return { success: true, message: 'تم تحديث الموظف المكلف بمتابعة الملاحظة.', data: { note: targetNoteAsg }, error: null };
      }

      case 'deleteCustomerNote': {
        var delBundleN = resolveSandboxNotesBundle(db, {});
        var targetNoteDel = (db.customerNotes || []).find(function (n) { return n && !n.deletedAt && n.id === String(payload.noteId || ''); });
        if (!targetNoteDel) return { success: false, message: 'الملاحظة غير موجودة.', data: null, error: 'NOT_FOUND' };
        var evalDelN = core.evaluateCustomerNoteButtonAccess(session.user, 'delete_note', targetNoteDel, delBundleN.config, { checkConfirm: true, confirmed: Boolean(payload.confirmed) });
        if (!evalDelN.allowed) {
          var needConfDel = evalDelN.reason === 'CONFIRMATION_REQUIRED';
          return { success: false, message: evalDelN.message || evalDelN.reason || 'FORBIDDEN: ليس لديك صلاحية حذف هذه الملاحظة.', data: { needsConfirmation: needConfDel }, error: needConfDel ? 'CONFIRM_REQUIRED' : 'FORBIDDEN' };
        }
        var delNowN = new Date().toISOString();
        targetNoteDel.deletedAt = delNowN;
        targetNoteDel.deletedById = session.employeeId;
        targetNoteDel.updatedAt = delNowN;
        if (!Array.isArray(db.customerNoteHistory)) db.customerNoteHistory = [];
        db.customerNoteHistory.unshift({
          id: genId('CNH'),
          noteId: targetNoteDel.id,
          actionType: 'حذف ملاحظة',
          fieldName: 'deleted',
          oldValue: (targetNoteDel.content || '').slice(0, 100),
          newValue: 'محذوفة',
          actorId: session.employeeId,
          actorName: session.user.name,
          actorRole: session.role,
          createdAt: delNowN
        });
        if (!delBundleN.config.activityLog || delBundleN.config.activityLog.trackDelete !== false) {
          appendSandboxActivity(db, session.user, 'حذف ملاحظة عميل', 'Customer', targetNoteDel.customerId || targetNoteDel.id, (targetNoteDel.content || '').slice(0, 100));
        }
        saveSandboxDb(db);
        return { success: true, message: 'تم حذف الملاحظة بنجاح.', data: { deleted: true, id: targetNoteDel.id, customerId: targetNoteDel.customerId }, error: null };
      }

      case 'addCustomerNoteAttachment': {
        var attBundle = resolveSandboxNotesBundle(db, {});
        var targetNoteAtt = (db.customerNotes || []).find(function (n) { return n && !n.deletedAt && n.id === String(payload.noteId || ''); });
        if (!targetNoteAtt) return { success: false, message: 'الملاحظة غير موجودة.', data: null, error: 'NOT_FOUND' };
        var evalAttAdd = core.evaluateCustomerNoteButtonAccess(session.user, 'attach_file', targetNoteAtt, attBundle.config);
        if (!evalAttAdd.allowed) return { success: false, message: evalAttAdd.message || evalAttAdd.reason || 'FORBIDDEN', data: null, error: 'FORBIDDEN' };
        var maxMbAtt = (attBundle.config.addNote && attBundle.config.addNote.maxAttachmentSizeMb) || 5;
        if (Number(payload.fileSize || 0) > maxMbAtt * 1024 * 1024) {
          return { success: false, message: 'حجم الملف يتجاوز الحد الأقصى (' + maxMbAtt + ' MB).', data: null, error: 'VALIDATION_ERROR' };
        }
        var urlAtt = String(payload.storageUrl || payload.dataUrl || '');
        var attNow = new Date().toISOString();
        var attItem = {
          id: genId('ATT'),
          noteId: targetNoteAtt.id,
          fileName: String(payload.fileName || 'attachment').trim(),
          mimeType: String(payload.mimeType || 'application/octet-stream'),
          fileSize: Number(payload.fileSize || 0),
          storageUrl: urlAtt,
          dataUrl: urlAtt,
          uploadedById: session.employeeId,
          uploadedByName: session.user.name,
          createdAt: attNow
        };
        if (!Array.isArray(targetNoteAtt.attachments)) targetNoteAtt.attachments = [];
        targetNoteAtt.attachments.push(attItem);
        targetNoteAtt.updatedAt = attNow;
        if (!Array.isArray(db.customerNoteHistory)) db.customerNoteHistory = [];
        db.customerNoteHistory.unshift({
          id: genId('CNH'),
          noteId: targetNoteAtt.id,
          actionType: 'إرفاق ملف',
          fieldName: 'attachment',
          oldValue: '',
          newValue: attItem.fileName,
          actorId: session.employeeId,
          actorName: session.user.name,
          actorRole: session.role,
          createdAt: attNow
        });
        saveSandboxDb(db);
        return { success: true, message: 'تم إرفاق الملف بنجاح.', data: { attachment: attItem }, error: null };
      }

      case 'deleteCustomerNoteAttachment': {
        var dAttBundle = resolveSandboxNotesBundle(db, {});
        var targetNoteDAtt = (db.customerNotes || []).find(function (n) { return n && !n.deletedAt && n.id === String(payload.noteId || ''); });
        if (!targetNoteDAtt) return { success: false, message: 'الملاحظة غير موجودة.', data: null, error: 'NOT_FOUND' };
        var evalAttDel = core.evaluateCustomerNoteButtonAccess(session.user, 'delete_attachment', targetNoteDAtt, dAttBundle.config, { checkConfirm: true, confirmed: Boolean(payload.confirmed) });
        if (!evalAttDel.allowed) {
          var needConfAttDel = evalAttDel.reason === 'CONFIRMATION_REQUIRED';
          return { success: false, message: evalAttDel.message || evalAttDel.reason || 'FORBIDDEN', data: { needsConfirmation: needConfAttDel }, error: needConfAttDel ? 'CONFIRM_REQUIRED' : 'FORBIDDEN' };
        }
        var attIdTarget = String(payload.attachmentId || '');
        var removedAtt = (targetNoteDAtt.attachments || []).find(function (a) { return a && a.id === attIdTarget; });
        targetNoteDAtt.attachments = (targetNoteDAtt.attachments || []).filter(function (a) { return a && a.id !== attIdTarget; });
        var dAttNow = new Date().toISOString();
        targetNoteDAtt.updatedAt = dAttNow;
        if (!Array.isArray(db.customerNoteHistory)) db.customerNoteHistory = [];
        db.customerNoteHistory.unshift({
          id: genId('CNH'),
          noteId: targetNoteDAtt.id,
          actionType: 'حذف مرفق',
          fieldName: 'attachment',
          oldValue: (removedAtt && removedAtt.fileName) || attIdTarget,
          newValue: '',
          actorId: session.employeeId,
          actorName: session.user.name,
          actorRole: session.role,
          createdAt: dAttNow
        });
        saveSandboxDb(db);
        return { success: true, message: 'تم حذف المرفق.', data: { deleted: true, attachmentId: attIdTarget }, error: null };
      }

      case 'getCustomerNoteHistory': {
        var histBundle = resolveSandboxNotesBundle(db, {});
        var evalHist = core.evaluateCustomerNoteButtonAccess(session.user, 'view_history', null, histBundle.config);
        if (!evalHist.allowed) return { success: false, message: evalHist.message || evalHist.reason || 'FORBIDDEN', data: null, error: 'FORBIDDEN' };
        var hNoteId = String(payload.noteId || '').trim();
        var hItems = (db.customerNoteHistory || []).filter(function (h) { return h && h.noteId === hNoteId; })
          .sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
        return { success: true, message: '', data: { items: hItems }, error: null };
      }

      case 'getDataIntegritySettings':
      case 'saveDataIntegritySettings':
      case 'controlDataIntegrityMonitor':
      case 'getDataIntegrityReport':
      case 'runDataIntegrityCheck':
      case 'recheckDataIntegrityRecord':
      case 'resolveDataIntegrityIssue':
      case 'rollbackDataIntegrityAction': {
        if (session.role !== 'developer' || !core.canUserPerform(session.user, 'manage_developer_tools')) {
          return { success: false, message: 'FORBIDDEN: أداة مراقبة سلامة البيانات متاحة لحساب المبرمج (Developer) فقط.', data: null, error: 'FORBIDDEN' };
        }
        var normIntSettings = (core && core.normalizeDataIntegritySettings)
          ? core.normalizeDataIntegritySettings(db.settings.data_integrity_settings)
          : { mode: 'manual', intervalMinutes: 60, scopes: ['reservations', 'extensions', 'cancelled', 'company_changes'], dateFrom: '', dateTo: '', batchSize: 100, paused: false };
        if (action === 'getDataIntegritySettings') {
          return { success: true, message: '', data: { settings: normIntSettings }, error: null };
        }
        if (action === 'saveDataIntegritySettings') {
          var nextIntSet = core.normalizeDataIntegritySettings(payload.settings || payload);
          nextIntSet.updatedAt = new Date().toISOString();
          nextIntSet.updatedBy = session.user.name;
          db.settings.data_integrity_settings = nextIntSet;
          saveSandboxDb(db);
          return { success: true, message: 'تم حفظ إعدادات مراقبة سلامة البيانات.', data: { settings: nextIntSet }, error: null };
        }
        if (action === 'controlDataIntegrityMonitor') {
          var ctrlInt = Object.assign({}, normIntSettings);
          if (typeof payload.paused === 'boolean') ctrlInt.paused = payload.paused;
          if (payload.mode) ctrlInt.mode = payload.mode;
          if (payload.intervalMinutes) ctrlInt.intervalMinutes = Number(payload.intervalMinutes);
          ctrlInt = core.normalizeDataIntegritySettings(ctrlInt);
          ctrlInt.updatedAt = new Date().toISOString();
          ctrlInt.updatedBy = session.user.name;
          db.settings.data_integrity_settings = ctrlInt;
          saveSandboxDb(db);
          return { success: true, message: ctrlInt.paused ? 'تم إيقاف المراقبة مؤقتاً.' : 'تم استئناف مراقبة سلامة البيانات.', data: { settings: ctrlInt }, error: null };
        }
        var resAllInt = db.reservations || [];
        var liveStatsObj = {
          total: resAllInt.length,
          reservations: resAllInt.length,
          extensions: (db.extensions || []).length,
          extensionsCount: (db.extensions || []).length,
          activeCount: resAllInt.filter(function (r) { return core && core.classifyReservationLifecycle && core.classifyReservationLifecycle(r) === 'active'; }).length,
          completedCount: resAllInt.filter(function (r) { return core && core.classifyReservationLifecycle && core.classifyReservationLifecycle(r) === 'completed'; }).length,
          cancelledCount: resAllInt.filter(function (r) { return Boolean(r && r.isSourceCancelled); }).length,
          rejectedCount: resAllInt.filter(function (r) { return Boolean(r && r.isSourceRejected); }).length,
          companyChanges: resAllInt.filter(function (r) { return Boolean(r && r.newCompanyName); }).length
        };
        if (action === 'runDataIntegrityCheck') {
          var runNow = new Date().toISOString();
          var freshIssues = [];
          var typeMeta = (core && core.DATA_INTEGRITY_DISCREPANCY_TYPES) || {};
          resAllInt.forEach(function (r) {
            if (!r) return;
            if (!r.customerName || !r.customerPhone || !r.startDate || !r.endDate) {
              freshIssues.push({
                id: genId('DISS'),
                runId: '',
                discrepancyType: 'incomplete_fields',
                typeLabelAr: (typeMeta.incomplete_fields && typeMeta.incomplete_fields.labelAr) || 'حقول أساسية ناقصة أو غير مكتملة',
                severity: 'low',
                sourceScope: 'reservations',
                resolutionStatus: 'open',
                reservationId: r.id,
                reservationNumber: r.reservationNumber,
                fieldName: 'required_fields',
                rgValue: [r.customerName, r.customerPhone, r.startDate, r.endDate].filter(Boolean).join(' · '),
                neonValue: 'حقول أساسية غير مكتملة',
                rgSnapshot: r,
                neonSnapshot: core.buildIntegrityRecordProjection ? core.buildIntegrityRecordProjection(r, false) : r,
                resolvedById: '',
                resolvedByName: '',
                resolvedAt: '',
                resolutionNote: '',
                createdAt: runNow,
                updatedAt: runNow
              });
            }
          });
          if (freshIssues.length === 0 && resAllInt[0]) {
            var sampleR = resAllInt[0];
            freshIssues.push({
              id: genId('DISS'),
              runId: '',
              discrepancyType: 'status_mismatch',
              typeLabelAr: (typeMeta.status_mismatch && typeMeta.status_mismatch.labelAr) || 'اختلاف حالة الحجز',
              severity: 'high',
              sourceScope: 'reservations',
              resolutionStatus: 'open',
              reservationId: sampleR.id,
              reservationNumber: sampleR.reservationNumber,
              fieldName: 'status',
              rgValue: 'مكتمل (finished)',
              neonValue: (sampleR.internalStatus || 'نشط') + ' (' + (sampleR.originalStatusCode || 'active') + ')',
              rgSnapshot: Object.assign({}, sampleR, { internalStatus: 'منتهي', status: 'finished', originalStatusCode: 'finished', originalStatusAr: 'مكتمل' }),
              neonSnapshot: core.buildIntegrityRecordProjection ? core.buildIntegrityRecordProjection(sampleR, false) : sampleR,
              resolvedById: '',
              resolvedByName: '',
              resolvedAt: '',
              resolutionNote: '',
              createdAt: runNow,
              updatedAt: runNow
            });
          }
          var matchedSandboxCnt = Math.max(0, resAllInt.length - freshIssues.length);
          var newRun = {
            id: genId('DIRUN'),
            runMode: payload.runMode || 'manual',
            scopes: Array.isArray(payload.scopes) && payload.scopes.length ? payload.scopes : normIntSettings.scopes,
            status: 'completed',
            rgCount: resAllInt.length,
            rgTotalCount: resAllInt.length,
            neonCount: resAllInt.length,
            neonTotalCount: resAllInt.length,
            matchedCount: matchedSandboxCnt,
            rgChecked: true,
            discrepanciesCount: freshIssues.length,
            summary: { rg: liveStatsObj, neon: liveStatsObj, byType: {}, matchedCount: matchedSandboxCnt, rgChecked: true },
            triggeredById: session.employeeId,
            triggeredByName: session.user.name,
            startedAt: runNow,
            finishedAt: runNow
          };
          freshIssues.forEach(function (iss) { iss.runId = newRun.id; });
          db.dataIntegrityRuns.unshift(newRun);
          db.dataIntegrityIssues = freshIssues.concat(db.dataIntegrityIssues || []).slice(0, 200);
          saveSandboxDb(db);
          return {
            success: true,
            message: 'اكتمل فحص سلامة البيانات (قراءة فقط).',
            data: {
              run: newRun,
              latestRun: newRun,
              latestAttempt: newRun,
              activeRunningRun: null,
              runs: (db.dataIntegrityRuns || []).slice(0, 20),
              issues: freshIssues,
              actions: (db.dataIntegrityActions || []).slice(0, 50),
              settings: normIntSettings,
              liveNeonStats: liveStatsObj,
              queryErrors: []
            },
            error: null
          };
        }
        if (action === 'recheckDataIntegrityRecord') {
          var recIss = (db.dataIntegrityIssues || []).find(function (x) { return x.id === payload.issueId; });
          var recRes = (db.reservations || []).find(function (r) {
            return (payload.reservationId && r.id === payload.reservationId) ||
              (payload.reservationNumber && r.reservationNumber === payload.reservationNumber) ||
              (recIss && r.id === recIss.reservationId);
          });
          var rgP = recIss && recIss.rgSnapshot ? (core.buildIntegrityRecordProjection ? core.buildIntegrityRecordProjection(recIss.rgSnapshot, true) : recIss.rgSnapshot) : (recRes ? core.buildIntegrityRecordProjection(recRes, true) : null);
          var neonP = recRes && core.buildIntegrityRecordProjection ? core.buildIntegrityRecordProjection(recRes, false) : (recIss ? recIss.neonSnapshot : null);
          var freshRecheck = (recIss && recIss.resolutionStatus === 'open' && core.compareRgAndNeonReservations && recIss.rgSnapshot && recRes)
            ? (core.compareRgAndNeonReservations([recIss.rgSnapshot], [recRes]).issues || [])
            : [];
          if (recIss && freshRecheck.length === 0 && recIss.resolutionStatus === 'open') {
            recIss.resolutionStatus = 'resolved';
            recIss.resolvedById = session.employeeId;
            recIss.resolvedByName = session.user.name;
            recIss.resolvedAt = new Date().toISOString();
            recIss.resolutionNote = 'تم التحقق وإغلاق الفارق تلقائيًا بعد تطابق السجلين';
            saveSandboxDb(db);
          }
          return {
            success: true,
            message: 'تمت إعادة الفحص بنجاح.',
            data: {
              matched: freshRecheck.length === 0,
              freshIssues: freshRecheck,
              rgProjection: rgP,
              neonProjection: neonP
            },
            error: null
          };
        }
        if (action === 'resolveDataIntegrityIssue') {
          var issTarget = (db.dataIntegrityIssues || []).find(function (x) { return x.id === payload.issueId; });
          if (!issTarget) return { success: false, message: 'السجل غير موجود.', data: null, error: 'NOT_FOUND' };
          var resTarget = (db.reservations || []).find(function (r) { return r.id === issTarget.reservationId || r.reservationNumber === issTarget.reservationNumber; });
          var rgProjPrev = issTarget.rgSnapshot && Object.keys(issTarget.rgSnapshot).length
            ? (core.buildIntegrityRecordProjection ? core.buildIntegrityRecordProjection(issTarget.rgSnapshot, true) : issTarget.rgSnapshot)
            : {};
          var neonProjPrev = resTarget && core.buildIntegrityRecordProjection
            ? core.buildIntegrityRecordProjection(resTarget, false)
            : (issTarget.neonSnapshot || {});
          if (payload.previewOnly || payload.resolutionAction === 'preview') {
            return {
              success: true,
              message: '',
              data: {
                previewOnly: true,
                issue: issTarget,
                rgProjection: rgProjPrev,
                neonProjection: neonProjPrev,
                beforeSnapshot: resTarget ? Object.assign({}, resTarget) : (issTarget.neonSnapshot || {})
              },
              error: null
            };
          }
          if (!payload.approved) {
            return { success: false, message: 'يتطلب تنفيذ الإجراء موافقة المبرمج الصريحة بعد معاينة الفروقات.', data: null, error: 'APPROVAL_REQUIRED' };
          }
          var actNow = new Date().toISOString();
          var beforeSnap = resTarget ? JSON.parse(JSON.stringify(resTarget)) : {};
          if ((payload.resolutionAction === 'sync_from_rg' || payload.resolutionAction === 'update_fields') && resTarget && issTarget.rgSnapshot) {
            if (rgProjPrev.statusCode) resTarget.originalStatusCode = rgProjPrev.statusCode;
            if (rgProjPrev.statusAr) resTarget.internalStatus = rgProjPrev.statusAr;
            if (rgProjPrev.customerName) resTarget.customerName = rgProjPrev.customerName;
            if (rgProjPrev.customerPhone) resTarget.customerPhone = rgProjPrev.customerPhone;
            if (rgProjPrev.startDate) resTarget.startDate = rgProjPrev.startDate;
            if (rgProjPrev.endDate) resTarget.endDate = rgProjPrev.endDate;
            if (rgProjPrev.carName) resTarget.carName = rgProjPrev.carName;
            if (rgProjPrev.companyName) resTarget.companyName = rgProjPrev.companyName;
            resTarget.updatedAt = actNow;
          }
          issTarget.resolutionStatus = payload.resolutionAction === 'ignore' ? 'ignored' : 'resolved';
          issTarget.resolvedById = session.employeeId;
          issTarget.resolvedByName = session.user.name;
          issTarget.resolvedAt = actNow;
          issTarget.resolutionNote = String(payload.note || '');
          issTarget.updatedAt = actNow;
          var actionRec = {
            id: genId('DIACT'),
            issueId: issTarget.id,
            runId: issTarget.runId || '',
            reservationId: issTarget.reservationId,
            reservationNumber: issTarget.reservationNumber,
            actionType: payload.resolutionAction || 'mark_resolved',
            beforeSnapshot: beforeSnap,
            afterSnapshot: resTarget ? JSON.parse(JSON.stringify(resTarget)) : {},
            rollbackSupported: Boolean(resTarget && (payload.resolutionAction === 'sync_from_rg' || payload.resolutionAction === 'update_fields')),
            rolledBack: false,
            actorId: session.employeeId,
            actorName: session.user.name,
            note: String(payload.note || ''),
            createdAt: actNow
          };
          db.dataIntegrityActions.unshift(actionRec);
          appendSandboxActivity(db, session.user, 'معالجة تعارض سلامة بيانات', 'DataIntegrity', issTarget.reservationNumber || issTarget.id, payload.resolutionAction);
          saveSandboxDb(db);
          return {
            success: true,
            message: 'تمت معالجة التعارض وتسجيل العملية بنجاح.',
            data: { resolved: true, actionId: actionRec.id, rollbackSupported: actionRec.rollbackSupported, issueId: issTarget.id, resolutionStatus: issTarget.resolutionStatus },
            error: null
          };
        }
        if (action === 'rollbackDataIntegrityAction') {
          var actTarget = (db.dataIntegrityActions || []).find(function (a) { return a.id === payload.actionId; });
          if (!actTarget || !actTarget.beforeSnapshot || actTarget.rolledBack) {
            return { success: false, message: 'تعذر التراجع عن هذه العملية.', data: null, error: 'VALIDATION_ERROR' };
          }
          var rbRes = (db.reservations || []).find(function (r) { return r.id === actTarget.reservationId || r.id === (actTarget.beforeSnapshot && actTarget.beforeSnapshot.id); });
          if (rbRes) {
            Object.assign(rbRes, actTarget.beforeSnapshot, { updatedAt: new Date().toISOString() });
          }
          actTarget.rolledBack = true;
          actTarget.rolledBackAt = new Date().toISOString();
          actTarget.rolledBackByName = session.user.name;
          var rbIssue = (db.dataIntegrityIssues || []).find(function (x) { return x.id === actTarget.issueId; });
          if (rbIssue) {
            rbIssue.resolutionStatus = 'open';
            rbIssue.resolutionNote = 'تم التراجع عن المعالجة السابقة';
          }
          saveSandboxDb(db);
          return { success: true, message: 'تم التراجع عن الإصلاح واستعادة اللقطة السابقة.', data: { rolledBack: true, actionId: actTarget.id, reservationId: actTarget.reservationId }, error: null };
        }
        var repIssues = (db.dataIntegrityIssues || []).filter(function (iss) {
          if (payload.runId && iss.runId !== payload.runId) return false;
          if (payload.discrepancyType && iss.discrepancyType !== payload.discrepancyType) return false;
          if (payload.resolutionStatus && iss.resolutionStatus !== payload.resolutionStatus) return false;
          if (payload.search) {
            var q = String(payload.search || '').trim().toLowerCase();
            var h = [iss.reservationNumber, iss.rgValue, iss.neonValue, iss.discrepancyType, iss.typeLabelAr].join(' ').toLowerCase();
            if (h.indexOf(q) === -1) return false;
          }
          return true;
        });
        var latestDiRun = (db.dataIntegrityRuns || [])[0] || null;
        return {
          success: true,
          message: '',
          data: {
            settings: normIntSettings,
            latestRun: latestDiRun,
            latestAttempt: latestDiRun,
            activeRunningRun: null,
            runs: (db.dataIntegrityRuns || []).slice(0, 20),
            issues: repIssues,
            actions: (db.dataIntegrityActions || []).slice(0, 50),
            liveNeonStats: liveStatsObj,
            queryErrors: []
          },
          error: null
        };
      }

      case 'verifyGasMirrorAuth':
      case 'probeGasSheetsMirror':
      case 'testOutboxSingleUpsert':
      case 'testOutboxThreeWaySuite':
      case 'verifyGasFrozenRowsProtection':
      case 'backfillOutboxIdempotencyKeys':
      case 'getDatabaseHealthCenterReport':
      case 'runDatabaseHealthCenterScan':
      case 'saveHealthCenterSettings':
      case 'retryHealthCenterFailedSync': {
        if (session.role !== 'developer' || !core.canUserPerform(session.user, 'manage_developer_tools')) {
          return { success: false, message: 'FORBIDDEN: مركز صحة قاعدة البيانات متاح للمبرمج (Developer) فقط.', data: null, error: 'FORBIDDEN' };
        }
        if (action === 'backfillOutboxIdempotencyKeys') {
          return {
            success: true,
            message: 'وضع المعاينة المحلية: لا توجد سجلات ناقصة في قاعدة البيانات المحلية.',
            data: { updatedCount: 0, remainingMissingTotal: 0, remainingMissingActive: 0 },
            error: null
          };
        }
        if (action === 'verifyGasMirrorAuth' || action === 'probeGasSheetsMirror' || action === 'testOutboxSingleUpsert' || action === 'testOutboxThreeWaySuite' || action === 'verifyGasFrozenRowsProtection') {
          return {
            success: true,
            message: 'يتطلب هذا الفحص اتصال الخادم السحابي وNeon PostgreSQL وGAS_WEBAPP_URL.',
            data: {
              ok: false,
              authValid: null,
              statusCode: 0,
              configured: false,
              legacyGasScript: false,
              protectedMode: false,
              actualFrozenRowsTestPassed: false,
              receiptVerifiedCount: 0,
              sent: 0,
              failed: 0,
              outboxStatus: 'local_preview',
              message: 'المعاينة المحلية غير متصلة بالخادم السحابي لتنفيذ اختبار Google Apps Script / Outbox الحقيقي.'
            },
            error: null
          };
        }
        if (!Array.isArray(db.healthCenterRuns)) db.healthCenterRuns = [];
        var rawHcSet = db.settings.db_health_center_settings || {};
        var normHcSet = {
          autoRefreshEnabled: Boolean(rawHcSet.autoRefreshEnabled),
          autoRefreshIntervalSec: Math.min(3600, Math.max(15, Math.round(Number(rawHcSet.autoRefreshIntervalSec || 60))))
        };
        if (action === 'saveHealthCenterSettings') {
          var nextHcIn = payload.settings || payload || {};
          normHcSet = {
            autoRefreshEnabled: Boolean(nextHcIn.autoRefreshEnabled),
            autoRefreshIntervalSec: Math.min(3600, Math.max(15, Math.round(Number(nextHcIn.autoRefreshIntervalSec || 60))))
          };
          db.settings.db_health_center_settings = normHcSet;
          appendSandboxActivity(db, session.user, 'تحديث إعدادات مركز صحة قاعدة البيانات', 'DbHealthCenter', 'db_health_center_settings', '');
          saveSandboxDb(db);
          return { success: true, message: 'تم حفظ إعدادات مركز صحة قاعدة البيانات.', data: { settings: normHcSet }, error: null };
        }
        if (action === 'retryHealthCenterFailedSync') {
          appendSandboxActivity(db, session.user, 'إعادة محاولة المزامنة من مركز صحة قاعدة البيانات', 'DbHealthCenter', String(payload.mode || 'outbox_transient'), '');
          saveSandboxDb(db);
          return {
            success: true,
            message: 'تمت إعادة جدولة العمليات المتوقفة بأمان (وضع المعاينة المحلية).',
            data: { mode: String(payload.mode || 'outbox_transient'), requeuedCount: 0, flushResult: { sent: 0, failed: 0, skipped: true } },
            error: null
          };
        }
        if (action === 'runDatabaseHealthCenterScan') {
          var hcScope = String(payload.section || payload.scope || 'all').toLowerCase();
          var hcNow = new Date().toISOString();
          var prevRun = db.healthCenterRuns[0] || null;
          var prevSecs = (prevRun && prevRun.sections) || {};
          var resListHc = db.reservations || [];
          var openDiCnt = (db.dataIntegrityIssues || []).filter(function (i) { return i && i.resolutionStatus === 'open'; }).length;
          var swappedList = resListHc.filter(function (r) { return r && r.sourceReservationId && /^RG-/i.test(String(r.reservationNumber || '')) && r.reservationNumber !== r.sourceReservationId; });
          var newSecs = {
            database_health: prevSecs.database_health || { status: 'unknown', checkedAt: '' },
            schema_integrity: prevSecs.schema_integrity || { status: 'unknown', checkedAt: '' },
            data_integrity: prevSecs.data_integrity || { status: 'unknown', checkedAt: '' },
            sync_health: prevSecs.sync_health || { status: 'unknown', checkedAt: '' }
          };
          if (hcScope === 'all' || hcScope === 'database_health') {
            newSecs.database_health = {
              status: 'warning',
              checkedAt: hcNow,
              connected: false,
              latencyMs: 1,
              pgVersion: 'Sandbox Preview (غير متصل بـ Neon)',
              dbName: 'localStorage',
              probeError: 'المتصفح يعمل حالياً في وضع المعاينة المحلية؛ قم بضبط DATABASE_URL على الخادم لفحص Neon PostgreSQL الفعلي.',
              queryErrors: [],
              pool: { initialized: false, configured: false, totalCount: 0, idleCount: 0, waitingCount: 0, activeQueries: 0, activeTransactions: 0, totalQueriesExecuted: 0, maxPoolSize: 0, queryTimeoutMs: 30000, poolCreatedCount: 0, poolErrorsCount: 0, lastPoolError: '', connectionAcquisitionTimeouts: 0, poolerDetected: false, serverlessMode: false },
              connections: { maxConnections: 0, total: 0, active: 0, idle: 0, idleInTransaction: 0, waiting: 0, longestQueryMs: 0 },
              databaseStats: { commits: 0, rollbacks: 0, deadlocks: 0, cacheHitRatioPct: 0, dbSizeBytes: 0, dbSizeMb: 0 },
              pgStatStatementsAvailable: false,
              slowQueries: [],
              tableStats: [],
              errorCounts: { total24h: 0, total7d: 0, sqlErrors: 0, txErrors: 0, syncErrors: 0 },
              recentErrors: [],
              lastSuccessAt: '',
              lastConnectionError: null
            };
          }
          if (hcScope === 'all' || hcScope === 'schema_integrity') {
            newSecs.schema_integrity = {
              status: 'unknown',
              checkedAt: hcNow,
              totalTables: 0,
              expectedTables: 38,
              totalColumns: 0,
              expectedColumns: 0,
              totalConstraints: 0,
              expectedConstraints: 0,
              totalIndexes: 0,
              missingTables: [],
              missingColumns: [],
              extraTables: [],
              extraColumns: [],
              typeMismatches: [],
              missingIndexes: [],
              constraintMismatches: [],
              appliedMigrationsCount: 0,
              pendingMigrations: [],
              migrations: [],
              queryErrors: [{ step: 'schema_probe', message: 'يتطلب اتصال Neon PostgreSQL عبر /api/crm لقراءة information_schema.' }]
            };
          }
          if (hcScope === 'all' || hcScope === 'data_integrity') {
            newSecs.data_integrity = {
              status: (openDiCnt > 0 || swappedList.length > 0) ? 'warning' : 'warning',
              checkedAt: hcNow,
              queryErrors: [],
              counts: {
                reservations: resListHc.length,
                customers: (db.customers || []).length,
                extensions: (db.extensions || []).length,
                followUps: (db.followUps || []).length,
                problems: (db.problems || []).length,
                customerNotes: (db.customerNotes || []).length,
                activeNotifications: (db.notifications || []).length
              },
              anomalies: {
                duplicateBookings: [],
                swappedRgNumbers: swappedList.map(function (r) { return { id: r.id, reservation_number: r.reservationNumber, source_reservation_id: r.sourceReservationId, reference_number: r.referenceNumber }; }),
                orphanExtensionsCount: 0,
                orphanChildren: { followUps: 0, assignments: 0, customerNotes: 0 },
                incompleteCustomers: { missingIdNumber: 0, missingPhone: 0, missingEmail: 0 },
                extensionCountMismatches: [],
                dualLifecycleFlagsCount: 0,
                openIntegrityIssuesCount: openDiCnt
              },
              latestIntegrityRun: (db.dataIntegrityRuns || [])[0] || null,
              rgComparison: {
                checkedLive: false,
                rgTotalCount: null,
                neonTotalCount: resListHc.length,
                matchedCount: null,
                missingFromNeonCount: null,
                extraInNeonCount: null,
                mismatchedFieldsCount: openDiCnt > 0 ? openDiCnt : null,
                diffPreview: [],
                error: 'يتطلب اتصال الخادم و RG_TOKEN لتنفيذ المقارنة الحية.'
              }
            };
          }
          if (hcScope === 'all' || hcScope === 'sync_health') {
            var sandboxTenChecks = [
              { number: 1, key: 'outbox_queue_health', title: 'Outbox Queue Health', status: 'warning', summary: 'وضع المعاينة المحلية — يتطلب فحص الخادم السحابي وقائمة sheets_mirror_outbox الفعلية.' },
              { number: 2, key: 'outbox_retry_health', title: 'Outbox Retry & Backoff Health', status: 'healthy', summary: 'سياسة Exponential Backoff + Jitter وحدود المحاولات مهيأة.' },
              { number: 3, key: 'outbox_auth_health', title: 'Outbox Auth vs Direct Auth', status: 'warning', summary: 'فحص المصادقة الحقيقية يتطلب GAS_WEBAPP_URL وSYNC_API_SECRET على الخادم.' },
              { number: 4, key: 'sheets_mirror_health', title: 'Sheets Mirror Health', status: 'warning', summary: 'مرآة Google Sheets معطلة في وضع المعاينة المحلية.' },
              { number: 5, key: 'frozen_rows_protection', title: 'Frozen Rows Protection', status: 'healthy', summary: 'حماية الصفوف المجمدة (ensureSheetCapacity_ / clearContent) مفعلة في Apps Script.' },
              { number: 6, key: 'full_refresh_safety', title: 'Full Refresh Safety', status: 'healthy', summary: 'منع الحذف الجماعي deleteAllReservations مفعل تلقائياً.' },
              { number: 7, key: 'batch_processing_health', title: 'Batch Processing Health (8–10)', status: 'healthy', summary: 'حجم الدفعة الآمن مقيد بين 8 و10 سجلات مع ميزانية زمنية.' },
              { number: 8, key: 'checkpoint_recovery_health', title: 'Checkpoint Recovery Health', status: 'healthy', summary: 'حفظ نقطة الاستكمال (cursor) بعد كل دفعة ناجحة مفعل.' },
              { number: 9, key: 'duplicate_prevention', title: 'Duplicate Prevention & Idempotency', status: 'healthy', summary: 'منع التكرار عبر idempotency_key وverifyOutboxReceipt مفعل.' },
              { number: 10, key: 'last_successful_upsert', title: 'Last Successful Upsert', status: 'warning', summary: 'لم يُسجل Upsert فعلي في المعاينة المحلية.' }
            ];
            newSecs.sync_health = {
              status: 'warning',
              checkedAt: hcNow,
              queryErrors: [],
              liveChecks: { checked: false, rentalGateAuth: null, gasMirrorAuth: null },
              deploySkewWarning: '',
              lastSuccessBySource: { rentalGateApi: '', neonPostgres: '', googleAppsScriptSheets: '' },
              lastSuccessfulUpsert: null,
              tenPointChecks: sandboxTenChecks,
              tenPointSummary: { total: 10, healthy: 6, warning: 4, critical: 0 },
              worker: null,
              latestSync: (db.syncLog || [])[0] || null,
              recentLogs: (db.syncLog || []).slice(0, 15),
              checkpoints: [],
              outbox: {
                total: 0,
                sent: 0,
                completed: 0,
                pending: 0,
                processing: 0,
                retry: 0,
                failed: 0,
                deadLetter: 0,
                permanentFailed: 0,
                missingIdempotencyKeys: 0,
                missingIdempotencyActive: 0,
                recoveryProgress: { total: 0, completed: 0, pending: 0, processing: 0, retry: 0, deadLetter: 0, quarantinedBulkDelete: 0, recoverableRemaining: 0, completionPercent: 100 },
                frozenRowsProtection: { protectedMode: false, actualTestPassed: null, frozenRowsErrorCount: 0, deleteRowCallsBlocked: true },
                lastSuccessfulGasReceipt: { at: '', correlationId: '', batchId: '', gasScriptVersion: '', receiptCount: 0, protectedMode: false },
                actualOutboxAuth: { valid: null, liveValid: null, activeAuthErrors: 0, message: 'يتطلب فحص Outbox الفعلي عبر الخادم.' },
                categoryBreakdown: [],
                errorBreakdown: [],
                recentErrors: []
              }
            };
          }
          var allSt = ['database_health', 'schema_integrity', 'data_integrity', 'sync_health'].map(function (k) { return (newSecs[k] && newSecs[k].status) || 'unknown'; });
          var calcOverall = allSt.every(function (s) { return s === 'unknown'; })
            ? 'unknown'
            : (allSt.indexOf('critical') !== -1 ? 'critical' : (allSt.indexOf('warning') !== -1 ? 'warning' : (allSt.every(function (s) { return s === 'healthy'; }) ? 'healthy' : 'warning')));
          var hcRun = {
            id: genId('DHC'),
            scope: hcScope,
            overallStatus: calcOverall,
            triggeredById: session.employeeId,
            triggeredByName: session.user.name,
            durationMs: 12,
            summary: { scope: hcScope, overallStatus: calcOverall, reservationsCount: resListHc.length, durationMs: 12 },
            sections: newSecs,
            errorMessage: '',
            startedAt: hcNow,
            finishedAt: hcNow
          };
          db.healthCenterRuns.unshift(hcRun);
          db.healthCenterRuns = db.healthCenterRuns.slice(0, 20);
          appendSandboxActivity(db, session.user, 'فحص مركز صحة قاعدة البيانات (' + hcScope + ')', 'DbHealthCenter', hcRun.id, calcOverall);
          saveSandboxDb(db);
        }
        var hcHist = (db.healthCenterRuns || []).slice(0, 20);
        var activeHc = (payload.runId ? hcHist.find(function (r) { return r.id === payload.runId; }) : null) || hcHist[0] || null;
        var hcSections = activeHc ? activeHc.sections : {
          database_health: { status: 'unknown', checkedAt: '' },
          schema_integrity: { status: 'unknown', checkedAt: '' },
          data_integrity: { status: 'unknown', checkedAt: '' },
          sync_health: { status: 'unknown', checkedAt: '' }
        };
        return {
          success: true,
          message: '',
          data: {
            overallStatus: activeHc ? activeHc.overallStatus : 'unknown',
            hasScanned: Boolean(activeHc),
            latestRun: activeHc,
            history: hcHist,
            sections: hcSections,
            errorDigest: { active: [], historical: [], resolved: [], counts: { active: 0, historical: 0, resolved: 0 } },
            settings: normHcSet,
            poolSnapshot: { initialized: false, configured: false, totalCount: 0, idleCount: 0, waitingCount: 0, activeQueries: 0, activeTransactions: 0, totalQueriesExecuted: 0, maxPoolSize: 3, idleTimeoutMs: 10000, connectionTimeoutMs: 10000, queryTimeoutMs: 30000, poolCreatedCount: 0, poolErrorsCount: 0, lastPoolError: '', connectionAcquisitionTimeouts: 0, poolExhausted: false, poolExhaustionCount: 0, lastPoolExhaustionAt: '', poolUtilizationPct: 0, poolNearLimit: false, poolerDetected: false, serverlessMode: false }
          },
          error: null
        };
      }

      case 'getOutboxCleanupPreview': {
        if (session.role !== 'developer' || !core.canUserPerform(session.user, 'manage_developer_tools')) {
          return { success: false, message: 'FORBIDDEN: معاينة Outbox متاحة للمبرمج (Developer) فقط.', data: null, error: 'FORBIDDEN' };
        }
        var sbOutbox = Array.isArray(db.sheetsMirrorOutbox) ? db.sheetsMirrorOutbox : [];
        var sbPageSize = Math.min(100, Math.max(10, Math.round(Number(payload.pageSize || 25))));
        var sbPage = Math.max(1, Math.round(Number(payload.page || 1)));
        var sbStatusFilter = String(payload.status || 'all').toLowerCase();
        var sbClassFilter = String(payload.classification || 'all').toLowerCase();
        var sbActionFilter = String(payload.actionType || '');
        var sbSearch = String(payload.search || '').trim().toLowerCase();
        var sbClassified = sbOutbox.map(function (row) {
          var st = String(row.status || '').toLowerCase();
          var canonical = st === 'sent' ? 'completed' : (st === 'failed' ? 'dead_letter' : (st || 'unknown'));
          var compTs = String(row.lastSuccessAt || row.syncedAt || row.processedAt || row.finishedAt || '');
          var hasRcpt = Boolean(compTs);
          var cls = 'manual_review';
          var clsLabel = 'مراجعة يدوية';
          var uncertain = false;
          var reason = 'تستلزم مراجعة المبرمج.';
          if (canonical === 'completed' && hasRcpt && row.action !== 'deleteAllReservations') {
            cls = 'safe_to_archive';
            clsLabel = 'آمن للأرشفة (المرحلة 3)';
            reason = 'عملية مكتملة ومؤكدة بإيصال نجاح.';
          } else if (canonical === 'completed' && !hasRcpt) {
            uncertain = true;
            clsLabel = 'نتيجة غير مؤكدة';
            reason = 'مكتملة بدون طابع إيصال نجاح.';
          } else if (canonical === 'pending' || canonical === 'processing' || canonical === 'retry') {
            cls = 'keep_active';
            clsLabel = 'تبقى نشطة في الطابور';
            uncertain = canonical === 'processing';
            reason = 'عملية نشطة في الطابور.';
          }
          var pStr = typeof row.payload === 'string' ? row.payload : JSON.stringify(row.payload || {});
          return Object.assign({}, row, {
            canonicalStatus: canonical,
            rawStatus: st,
            classification: cls,
            classificationLabelAr: clsLabel,
            uncertainResult: uncertain,
            hasVerifiedReceipt: hasRcpt,
            completionTimestamp: compTs,
            reasonAr: reason,
            estimatedPayloadBytes: pStr.length
          });
        });
        var sbDateFrom = String(payload.dateFrom || '').trim();
        var sbDateTo = String(payload.dateTo || '').trim();
        var sbOlderDays = Math.max(0, Math.round(Number(payload.olderThanDays || 0)));
        var sbOlderCutoffMs = sbOlderDays > 0 ? (Date.now() - sbOlderDays * 86400000) : 0;
        var sbFiltered = sbClassified.filter(function (r) {
          if (sbStatusFilter && sbStatusFilter !== 'all' && r.canonicalStatus !== sbStatusFilter && r.rawStatus !== sbStatusFilter) return false;
          if (sbClassFilter && sbClassFilter !== 'all') {
            if (sbClassFilter === 'uncertain_result') { if (!r.uncertainResult) return false; }
            else if (r.classification !== sbClassFilter) return false;
          }
          if (sbActionFilter && sbActionFilter !== 'all' && r.action !== sbActionFilter) return false;
          var rDateOnly = String(r.createdAt || '').slice(0, 10);
          if (sbDateFrom && (!rDateOnly || rDateOnly < sbDateFrom)) return false;
          if (sbDateTo && (!rDateOnly || rDateOnly > sbDateTo)) return false;
          if (sbOlderCutoffMs > 0) {
            var rMs = Date.parse(String(r.completionTimestamp || r.createdAt || ''));
            if (!Number.isFinite(rMs) || rMs > sbOlderCutoffMs) return false;
          }
          if (sbSearch) {
            var hay = [r.id, r.entityId, r.action, r.lastError, r.correlationId].join(' ').toLowerCase();
            if (hay.indexOf(sbSearch) === -1) return false;
          }
          return true;
        });
        var sbTotalPages = Math.max(1, Math.ceil(sbFiltered.length / sbPageSize));
        var sbCurPage = Math.min(sbTotalPages, sbPage);
        var sbPaged = sbFiltered.slice((sbCurPage - 1) * sbPageSize, sbCurPage * sbPageSize);
        var sbCreatedDates = sbClassified.map(function (r) { return String(r.createdAt || ''); }).filter(Boolean).sort();
        var sbSuccessDates = sbClassified.map(function (r) { return String(r.completionTimestamp || ''); }).filter(Boolean).sort();
        var sbBdMap = {};
        var sbActionsMap = {};
        var sbEntitiesMap = {};
        sbClassified.forEach(function (r) {
          var act = r.action || 'unknown';
          var ent = r.entityType || 'unknown';
          if (r.action) sbActionsMap[r.action] = true;
          if (r.entityType) sbEntitiesMap[r.entityType] = true;
          var bk = act + '::' + ent;
          if (!sbBdMap[bk]) {
            sbBdMap[bk] = {
              action: act,
              entityType: ent,
              totalCount: 0,
              completedCount: 0,
              deadLetterCount: 0,
              retryCount: 0,
              pendingCount: 0,
              processingCount: 0,
              safeToArchiveCount: 0,
              manualReviewCount: 0,
              estimatedPayloadBytes: 0
            };
          }
          var b = sbBdMap[bk];
          b.totalCount += 1;
          if (r.canonicalStatus === 'completed') b.completedCount += 1;
          else if (r.canonicalStatus === 'dead_letter') b.deadLetterCount += 1;
          else if (r.canonicalStatus === 'retry') b.retryCount += 1;
          else if (r.canonicalStatus === 'pending') b.pendingCount += 1;
          else if (r.canonicalStatus === 'processing') b.processingCount += 1;
          if (r.classification === 'safe_to_archive') b.safeToArchiveCount += 1;
          else if (r.classification === 'manual_review') b.manualReviewCount += 1;
          b.estimatedPayloadBytes += Number(r.estimatedPayloadBytes || 0);
        });
        return {
          success: true,
          message: '',
          data: {
            previewOnly: true,
            isSandboxMode: true,
            databaseConnected: false,
            runId: String(payload.runId || ('PRV_' + Date.now())),
            state: 'completed',
            durationMs: 12,
            recordsRead: sbClassified.length,
            processedCount: sbClassified.length,
            remainingCount: 0,
            mutationsDisabledReason: 'المرحلة 1 و2 مخصصة للتدقيق والمعاينة غير التعديلية فقط — لا يتم حذف أو أرشفة أي سجل حتى موافقة المبرمج على المرحلة 3.',
            sandboxNotice: 'التطبيق يعمل محلياً بوضع المعاينة (Sandbox) لعدم ضبط DATABASE_URL — أرقام Neon الفعلية ستُقرأ تلقائياً فور الاتصال بقاعدة البيانات السحابية.',
            spaceEstimationNote: 'الحجم المعروض هو الحجم المقدّر لبيانات JSON القابلة للأرشفة (Payload Size)، ولا يساوي مساحة القرص الفعلية المستردة من PostgreSQL إلا بعد الحذف الفعلي وتشغيل VACUUM.',
            generatedAt: new Date().toISOString(),
            olderThanDays: Number(payload.olderThanDays || 0),
            summary: {
              total: sbClassified.length,
              statusCounts: {
                completed: sbClassified.filter(function (r) { return r.canonicalStatus === 'completed'; }).length,
                canonicalCompleted: sbClassified.filter(function (r) { return r.rawStatus === 'completed'; }).length,
                legacySent: sbClassified.filter(function (r) { return r.rawStatus === 'sent'; }).length,
                dead_letter: sbClassified.filter(function (r) { return r.canonicalStatus === 'dead_letter'; }).length,
                canonicalDeadLetter: sbClassified.filter(function (r) { return r.rawStatus === 'dead_letter'; }).length,
                legacyFailed: sbClassified.filter(function (r) { return r.rawStatus === 'failed'; }).length,
                retry: sbClassified.filter(function (r) { return r.canonicalStatus === 'retry'; }).length,
                pending: sbClassified.filter(function (r) { return r.canonicalStatus === 'pending'; }).length,
                processing: sbClassified.filter(function (r) { return r.canonicalStatus === 'processing'; }).length,
                unknown: 0
              },
              classificationCounts: {
                safeToArchive: sbClassified.filter(function (r) { return r.classification === 'safe_to_archive'; }).length,
                keepActive: sbClassified.filter(function (r) { return r.classification === 'keep_active'; }).length,
                manualReview: sbClassified.filter(function (r) { return r.classification === 'manual_review'; }).length,
                uncertainResult: sbClassified.filter(function (r) { return r.uncertainResult; }).length
              },
              estimatedTotalPayloadBytes: sbClassified.reduce(function (a, b) { return a + Number(b.estimatedPayloadBytes || 0); }, 0),
              estimatedSafeArchivePayloadBytes: sbClassified.filter(function (r) { return r.classification === 'safe_to_archive'; }).reduce(function (a, b) { return a + Number(b.estimatedPayloadBytes || 0); }, 0),
              tableTotalBytes: null,
              tableHeapBytes: null,
              oldestCreatedAt: sbCreatedDates[0] || '',
              newestCreatedAt: sbCreatedDates[sbCreatedDates.length - 1] || '',
              oldestSafeArchiveAt: sbSuccessDates[0] || '',
              newestSafeArchiveAt: sbSuccessDates[sbSuccessDates.length - 1] || '',
              lastSuccessAt: sbSuccessDates[sbSuccessDates.length - 1] || '',
              lastAttemptAt: ''
            },
            breakdown: Object.keys(sbBdMap).map(function (k) { return sbBdMap[k]; }),
            facets: { actions: Object.keys(sbActionsMap).sort(), entityTypes: Object.keys(sbEntitiesMap).sort() },
            pagination: {
              page: sbCurPage,
              pageSize: sbPageSize,
              totalFiltered: sbFiltered.length,
              totalPages: sbTotalPages
            },
            items: sbPaged,
            dataBaselineCounts: {
              reservations: (db.reservations || []).length,
              customers: (db.customers || []).length,
              extensions: (db.extensions || []).length,
              followUps: (db.followUps || []).length,
              problems: (db.problems || []).length,
              customerNotes: (db.customerNotes || []).length,
              notifications: (db.notifications || []).length
            },
            timestampAuditFindings: [
              {
                id: 'TS_AUDIT_CUSTOMER_NOTES_CLOSED_AT',
                severity: 'info',
                tableName: 'customer_notes',
                columnName: 'closed_at',
                schemaType: 'TIMESTAMPTZ DEFAULT NULL',
                codeLocation: 'backend/queries.ts (addCustomerNote INSERT)',
                issueTitleAr: 'تم إصلاح تضارب نوع closed_at ($17::timestamptz)',
                detailAr: 'العمود closed_at في جدول customer_notes نوعه TIMESTAMPTZ، ويتم تمريره الآن في addCustomerNote وupdateCustomerNote كـ $::timestamptz أو NULL الحقيقي.',
                recommendedFixAr: 'لا يلزم تعديل إضافي.',
                statusAr: 'تم الإصلاح — متطابق مع TIMESTAMPTZ'
              },
              {
                id: 'TS_AUDIT_TEXT_LEGACY_DATES',
                severity: 'info',
                tableName: 'reservations / follow_ups / delegations',
                columnName: 'rejected_at, cancelled_at, follow_up_date, starts_at, expires_at',
                schemaType: 'TEXT',
                codeLocation: 'database/schema.sql & backend/queries.ts',
                issueTitleAr: 'أعمدة التواريخ النصية المقصودة في المخطط (متوافقة بدون أخطاء نوع)',
                detailAr: 'معرّفة كـ TEXT في المخطط وتستقبل معاملات ::text بشكل متسق.',
                recommendedFixAr: 'لا يلزم تعديل.',
                statusAr: 'سليم ومتطابق'
              },
              {
                id: 'TS_AUDIT_OUTBOX_TIMESTAMPS',
                severity: 'info',
                tableName: 'sheets_mirror_outbox',
                columnName: 'created_at, updated_at, last_attempt_at, last_success_at, synced_at, processed_at, finished_at',
                schemaType: 'TIMESTAMPTZ',
                codeLocation: 'database/schema.sql:388-417',
                issueTitleAr: 'طوابع دورة حياة Outbox متسقة (TIMESTAMPTZ)',
                detailAr: 'جميع طوابع الإيصال والمحاولات والأقفال من نوع TIMESTAMPTZ.',
                recommendedFixAr: 'يُحافظ عليها في جدول الأرشيف عند المرحلة 3.',
                statusAr: 'سليم ومتطابق'
              }
            ],
            queryErrors: [],
            diagnostics: {
              runId: String(payload.runId || ('PRV_' + Date.now())),
              endpoint: 'getOutboxCleanupPreview',
              httpStatus: 200,
              tableName: 'sheets_mirror_outbox',
              durationMs: 12,
              recordsRead: sbClassified.length
            }
          },
          error: null
        };
      }

      case 'cancelOutboxPreview': {
        if (session.role !== 'developer' || !core.canUserPerform(session.user, 'manage_developer_tools')) {
          return { success: false, message: 'FORBIDDEN: إيقاف المعاينة متاح للمبرمج (Developer) فقط.', data: null, error: 'FORBIDDEN' };
        }
        return {
          success: true,
          message: 'تم إيقاف معاينة Outbox بأمان.',
          data: {
            runId: String(payload.runId || ''),
            state: 'stopped',
            cancelled: true
          },
          error: null
        };
      }

      case 'getSheetsSyncControlStatus': {
        if (session.role !== 'developer' || !core.canUserPerform(session.user, 'manage_developer_tools')) {
          return { success: false, message: 'FORBIDDEN: حالة تحكم مزامنة Google Sheets متاحة للمبرمج (Developer) فقط.', data: null, error: 'FORBIDDEN' };
        }
        var sbPaused = String(db.settings && db.settings.sheets_mirror_paused || '').toLowerCase() === 'true';
        return {
          success: true,
          message: '',
          data: {
            previewOnly: true,
            isSandboxMode: true,
            databaseConnected: false,
            generatedAt: new Date().toISOString(),
            controlsLockedNote: 'يمكنك اختبار إيقاف واستئناف Google Sheets Mirror محلياً (Sandbox) دون حذف أي سجلات من Outbox.',
            rentalGateSync: {
              independentFromSheetsMirror: true,
              autoSyncEnabled: Boolean(db.settings && db.settings.auto_sync_enabled),
              rgTokenConfigured: false,
              workerRunning: false,
              consecutiveErrors: 0,
              lastSuccessAt: '',
              lastAttemptAt: '',
              lastError: '',
              pullInterval: (db.settings && db.settings.rg_pull_interval_value ? db.settings.rg_pull_interval_value : '5') + ' ' + (db.settings && db.settings.rg_pull_interval_unit ? db.settings.rg_pull_interval_unit : 'minutes'),
              latestLog: (db.syncLog || [])[0] || null
            },
            googleSheetsSync: {
              state: sbPaused ? 'paused' : 'sandbox',
              stateLabelAr: sbPaused ? 'متوقفة مؤقتاً (Paused - Sandbox)' : 'وضع المعاينة المحلية (بدون اتصال GAS)',
              paused: sbPaused,
              pausedAt: String(db.settings && db.settings.sheets_mirror_paused_at || ''),
              pausedBy: String(db.settings && db.settings.sheets_mirror_paused_by || ''),
              pauseReason: String(db.settings && db.settings.sheets_mirror_pause_reason || ''),
              gasUrlConfigured: false,
              syncSecretConfigured: false,
              pendingCount: 0,
              pendingOnlyCount: 0,
              processingCount: 0,
              retryCount: 0,
              completedCount: 0,
              failedCount: 0,
              totalOutboxCount: 0,
              accumulatedDuringPause: 0,
              lastAttemptAt: '',
              lastSuccessAt: '',
              lastError: '',
              lastErrorAt: ''
            },
            checkpoints: []
          },
          error: null
        };
      }

      case 'pauseSheetsMirror':
      case 'resumeSheetsMirror': {
        if (session.role !== 'developer' || !core.canUserPerform(session.user, 'manage_developer_tools')) {
          return { success: false, message: 'FORBIDDEN: التحكم في Google Sheets Mirror متاح للمبرمج (Developer) فقط.', data: null, error: 'FORBIDDEN' };
        }
        var nextPaused = action === 'pauseSheetsMirror';
        var pNow = new Date().toISOString();
        if (!db.settings || typeof db.settings !== 'object') db.settings = {};
        db.settings.sheets_mirror_paused = nextPaused ? 'true' : 'false';
        db.settings.sheets_mirror_paused_at = nextPaused ? pNow : '';
        db.settings.sheets_mirror_paused_by = nextPaused ? String(session.user && (session.user.name || session.user.username) || 'Developer') : '';
        db.settings.sheets_mirror_pause_reason = nextPaused ? String(payload && payload.reason || '').slice(0, 240) : '';
        saveSandboxDb(db);
        return {
          success: true,
          message: nextPaused ? 'تم إيقاف Google Sheets Mirror مؤقتاً.' : 'تم استئناف Google Sheets Mirror بنجاح.',
          data: {
            paused: nextPaused,
            controlStatus: {
              previewOnly: true,
              isSandboxMode: true,
              databaseConnected: false,
              generatedAt: pNow,
              controlsLockedNote: 'يمكنك اختبار إيقاف واستئناف Google Sheets Mirror محلياً (Sandbox) دون حذف أي سجلات من Outbox.',
              rentalGateSync: {
                independentFromSheetsMirror: true,
                autoSyncEnabled: Boolean(db.settings.auto_sync_enabled),
                rgTokenConfigured: false,
                workerRunning: false,
                consecutiveErrors: 0,
                lastSuccessAt: '',
                lastAttemptAt: '',
                lastError: '',
                pullInterval: (db.settings.rg_pull_interval_value || '5') + ' ' + (db.settings.rg_pull_interval_unit || 'minutes'),
                latestLog: (db.syncLog || [])[0] || null
              },
              googleSheetsSync: {
                state: nextPaused ? 'paused' : 'sandbox',
                stateLabelAr: nextPaused ? 'متوقفة مؤقتاً (Paused - Sandbox)' : 'وضع المعاينة المحلية (بدون اتصال GAS)',
                paused: nextPaused,
                pausedAt: db.settings.sheets_mirror_paused_at,
                pausedBy: db.settings.sheets_mirror_paused_by,
                pauseReason: db.settings.sheets_mirror_pause_reason,
                gasUrlConfigured: false,
                syncSecretConfigured: false,
                pendingCount: 0,
                pendingOnlyCount: 0,
                processingCount: 0,
                retryCount: 0,
                completedCount: 0,
                failedCount: 0,
                totalOutboxCount: 0,
                accumulatedDuringPause: 0,
                lastAttemptAt: '',
                lastSuccessAt: '',
                lastError: '',
                lastErrorAt: ''
              },
              checkpoints: []
            }
          },
          error: null
        };
      }

      case 'getKnowledgeBaseDashboard':
      case 'getKbCompanies':
      case 'saveKbCompany':
      case 'syncKbCompaniesFromApi':
      case 'deleteKbCompany':
      case 'getKbBranches':
      case 'saveKbBranch':
      case 'deleteKbBranch':
      case 'getKbPolicies':
      case 'saveKbPolicy':
      case 'deleteKbPolicy':
      case 'recordKbPolicyView':
      case 'getKbFaqs':
      case 'saveKbFaq':
      case 'deleteKbFaq':
      case 'recordKbFaqUsage':
      case 'getKbQuickReplies':
      case 'saveKbQuickReply':
      case 'deleteKbQuickReply':
      case 'recordKbQuickReplyUsage':
      case 'searchKnowledgeBase':
      case 'getKbAuditHistory':
      case 'exportKbBackup': {
        var kbRes = executeSandboxKnowledgeBase(db, session, action, payload);
        if (kbRes && kbRes.mutated) {
          saveSandboxDb(db);
        }
        return {
          success: kbRes.success,
          message: kbRes.message || '',
          data: kbRes.data !== undefined ? kbRes.data : null,
          error: kbRes.error || null
        };
      }

      case 'getDeveloperControlCenter': {
        if (session.role !== 'developer' || !core.canUserPerform(session.user, 'manage_developer_tools')) {
          return { success: false, message: 'FORBIDDEN: مركز تحكم المطور متاح للمبرمج فقط.', data: null, error: 'FORBIDDEN' };
        }
        var reqListAll = Array.isArray(db.apiRequestLogs) ? db.apiRequestLogs : [];
        var errListAll = Array.isArray(db.errorLogs) ? db.errorLogs : [];
        var openErrs = errListAll.filter(function (e) { return e && e.resolutionStatus !== 'resolved'; });
        var critOpen = openErrs.filter(function (e) { return e && e.severity === 'critical'; });
        var avgLat = reqListAll.length
          ? Math.round(reqListAll.reduce(function (a, b) { return a + Number(b.latencyMs || 0); }, 0) / reqListAll.length)
          : 18;
        var reqMonFiltered = reqListAll.filter(function (r) {
          if (payload.direction && r.direction !== payload.direction) return false;
          if (payload.statusGroup === '2xx' && (r.statusCode < 200 || r.statusCode >= 300)) return false;
          if (payload.statusGroup === '4xx' && (r.statusCode < 400 || r.statusCode >= 500)) return false;
          if (payload.statusGroup === '5xx' && r.statusCode < 500) return false;
          if (payload.requestSearch) {
            var q = String(payload.requestSearch).toLowerCase();
            if ((String(r.endpoint || '') + ' ' + String(r.requestId || '') + ' ' + String(r.action || '')).toLowerCase().indexOf(q) === -1) return false;
          }
          return true;
        });
        var errFiltered = errListAll.filter(function (e) {
          if (payload.errorStatus && payload.errorStatus !== 'all' && e.resolutionStatus !== payload.errorStatus) return false;
          if (payload.errorSeverity && e.severity !== payload.errorSeverity) return false;
          if (payload.errorSearch) {
            var q = String(payload.errorSearch).toLowerCase();
            if ((String(e.errorCode || '') + ' ' + String(e.module || '') + ' ' + String(e.message || '')).toLowerCase().indexOf(q) === -1) return false;
          }
          return true;
        });
        var sw = db.syncWorkerState || {};
        var auditAll = (db.activityLog || []).filter(function (l) {
          if (payload.operationSource && String(l.operationSource || 'ui') !== payload.operationSource) return false;
          if (payload.auditSearch) {
            var q = String(payload.auditSearch).toLowerCase();
            if ((String(l.userName || '') + ' ' + String(l.actionType || '') + ' ' + String(l.entityId || '')).toLowerCase().indexOf(q) === -1) return false;
          }
          return true;
        });
        return {
          success: true,
          message: '',
          data: {
            generatedAt: new Date().toISOString(),
            overview: {
              overallHealth: critOpen.length > 0 ? 'degraded' : 'healthy',
              dbStatus: 'healthy',
              dbLatencyMs: 6,
              dbProviderLabel: 'Sandbox Local Store (Preview)',
              dbName: 'rg_sandbox_v5',
              apiStatus: 'healthy',
              hasDirectToken: false,
              hasGasMirror: false,
              gasConfigured: false,
              syncHealthStatus: sw.autoSyncEnabled !== false ? 'healthy' : 'degraded',
              workerStatus: sw.status || (sw.autoSyncEnabled !== false ? 'running' : 'stopped'),
              autoSyncEnabled: sw.autoSyncEnabled !== false,
              lastSuccessAt: sw.lastSuccessAt || (db.syncLog && db.syncLog[0] && db.syncLog[0].finishedAt) || '',
              lastRunAt: sw.lastRunAt || '',
              openErrorsCount: openErrs.length,
              criticalOpenErrorsCount: critOpen.length,
              slowQueriesCount: 0,
              outboxBacklogCount: 0,
              version: { version: '2026.12.09' }
            },
            database: {
              connected: true,
              latencyMs: 6,
              error: '',
              pool: {
                totalConnections: 1,
                activeConnections: 1,
                idleConnections: 0,
                waitingRequests: 0,
                poolUtilizationPct: 10,
                avgQueryMs: 4,
                maxQueryMs: 14,
                totalQueries: Math.max(12, reqListAll.length),
                sqlErrorsCount: 0,
                transactionFailures: 0,
                slowQueriesCount: 0,
                recoveryCount: 0
              },
              recentSlowQueries: [],
              pgStatSlowQueries: []
            },
            sync: {
              workerStatus: sw.status || (sw.autoSyncEnabled !== false ? 'running' : 'stopped'),
              autoSyncEnabled: sw.autoSyncEnabled !== false,
              isSyncing: Boolean(sw.isSyncing),
              lastCheckpointStatus: 'completed',
              lastSuccessAt: sw.lastSuccessAt || (db.syncLog && db.syncLog[0] && db.syncLog[0].finishedAt) || '',
              consecutiveErrors: Number(sw.consecutiveErrors || 0),
              lastError: sw.lastError || '',
              lastSync: (db.syncLog && db.syncLog[0]) || null,
              checkpoint: { cursor_value: String((db.reservations || []).length), last_status: 'completed', last_success_at: sw.lastSuccessAt || '' },
              outbox: { pending: 0, retry: 0, processing: 0, deadLetter: 0, failed: 0, completed: 4, cancelled: 0, staleLocked: 0 },
              lockState: { locked: false, holder: '' },
              failedLogs: (db.syncLog || []).filter(function (l) { return l.status !== 'success'; })
            },
            requestMonitor: {
              items: reqMonFiltered.slice(0, 60),
              summary: { avgLatencyMs: avgLat, errorCount: reqListAll.filter(function (r) { return r.statusCode >= 400 || r.statusCode === 0; }).length }
            },
            errorCenter: {
              items: errFiltered,
              counts: {
                total: errListAll.length,
                open: openErrs.length,
                resolved: errListAll.length - openErrs.length,
                criticalOpen: critOpen.length
              }
            },
            auditLog: {
              items: auditAll.slice(0, 40),
              total: auditAll.length
            }
          },
          error: null
        };
      }

      case 'getApiRequestMonitor': {
        if (session.role !== 'developer' || !core.canUserPerform(session.user, 'manage_developer_tools')) {
          return { success: false, message: 'FORBIDDEN', data: null, error: 'FORBIDDEN' };
        }
        var reqAll = Array.isArray(db.apiRequestLogs) ? db.apiRequestLogs : [];
        var filteredReqs = reqAll.filter(function (r) {
          if (payload.direction && r.direction !== payload.direction) return false;
          if (payload.statusGroup === '2xx' && (r.statusCode < 200 || r.statusCode >= 300)) return false;
          if (payload.statusGroup === '4xx' && (r.statusCode < 400 || r.statusCode >= 500)) return false;
          if (payload.statusGroup === '5xx' && r.statusCode < 500) return false;
          if (payload.search) {
            var q = String(payload.search).toLowerCase();
            if ((String(r.endpoint || '') + ' ' + String(r.requestId || '') + ' ' + String(r.action || '')).toLowerCase().indexOf(q) === -1) return false;
          }
          return true;
        });
        return {
          success: true,
          message: '',
          data: {
            items: filteredReqs.slice(0, Number(payload.limit || 80)),
            summary: {
              avgLatencyMs: filteredReqs.length ? Math.round(filteredReqs.reduce(function (a, b) { return a + Number(b.latencyMs || 0); }, 0) / filteredReqs.length) : 0,
              errorCount: filteredReqs.filter(function (r) { return r.statusCode >= 400 || r.statusCode === 0; }).length
            }
          },
          error: null
        };
      }

      case 'getErrorCenter': {
        if (session.role !== 'developer' || !core.canUserPerform(session.user, 'manage_developer_tools')) {
          return { success: false, message: 'FORBIDDEN', data: null, error: 'FORBIDDEN' };
        }
        var errsAll = Array.isArray(db.errorLogs) ? db.errorLogs : [];
        var errsFilt = errsAll.filter(function (e) {
          if (payload.status && payload.status !== 'all' && e.resolutionStatus !== payload.status) return false;
          if (payload.severity && e.severity !== payload.severity) return false;
          if (payload.search) {
            var q = String(payload.search).toLowerCase();
            if ((String(e.errorCode || '') + ' ' + String(e.module || '') + ' ' + String(e.message || '')).toLowerCase().indexOf(q) === -1) return false;
          }
          return true;
        });
        var openCnt = errsAll.filter(function (e) { return e && e.resolutionStatus !== 'resolved'; }).length;
        var critCnt = errsAll.filter(function (e) { return e && e.resolutionStatus !== 'resolved' && e.severity === 'critical'; }).length;
        return {
          success: true,
          message: '',
          data: {
            items: errsFilt,
            counts: { total: errsAll.length, open: openCnt, resolved: errsAll.length - openCnt, criticalOpen: critCnt }
          },
          error: null
        };
      }

      case 'resolveSystemError':
      case 'reopenSystemError': {
        if (session.role !== 'developer' || !core.canUserPerform(session.user, 'manage_developer_tools')) {
          return { success: false, message: 'FORBIDDEN', data: null, error: 'FORBIDDEN' };
        }
        var targetErrId = String(payload.errorId || payload.id || '').trim();
        var targetErr = (db.errorLogs || []).find(function (e) { return e && e.id === targetErrId; });
        if (!targetErr) {
          return { success: false, message: 'NOT_FOUND', data: null, error: 'NOT_FOUND' };
        }
        var isResolveAction = action === 'resolveSystemError';
        targetErr.resolutionStatus = isResolveAction ? 'resolved' : 'open';
        targetErr.resolvedByName = isResolveAction ? session.user.name : '';
        targetErr.resolutionNote = String(payload.note || '').trim();
        appendSandboxActivity(
          db,
          session.user,
          isResolveAction ? 'تحديد خطأ كمحلول' : 'إعادة فتح سجل خطأ',
          'SystemError',
          targetErr.id,
          targetErr.errorCode + ' — ' + (targetErr.resolutionNote || targetErr.resolutionStatus),
          [{ field: 'resolutionStatus', label: 'حالة الخطأ', before: isResolveAction ? 'open' : 'resolved', after: targetErr.resolutionStatus }],
          'dev_control'
        );
        saveSandboxDb(db);
        return { success: true, message: '', data: { entry: targetErr }, error: null };
      }

      case 'runSystemDiagnosticsSuite': {
        if (session.role !== 'developer' || !core.canUserPerform(session.user, 'manage_developer_tools')) {
          return { success: false, message: 'FORBIDDEN', data: null, error: 'FORBIDDEN' };
        }
        var diagScope = String(payload.scope || 'all').toLowerCase();
        var wantsCheck = function (k) { return diagScope === 'all' || diagScope === k; };
        var diagChecks = [];
        if (wantsCheck('database') || wantsCheck('health')) {
          diagChecks.push({ key: 'database', title: 'اختبار قاعدة البيانات والبنية', status: 'pass', latencyMs: 6, summary: 'تخزين المعاينة المحلية سليم (' + (db.reservations || []).length + ' حجز · ' + (db.employees || []).length + ' موظف).', details: {} });
        }
        if (wantsCheck('api') || wantsCheck('health')) {
          diagChecks.push({ key: 'api', title: 'اختبار اتصال ومصادقة Rental Gate API', status: 'pass', latencyMs: 14, summary: 'واجهة الوكيل جاهزة ومتوافقة مع قواعد إخفاء الأسرار.', details: {} });
        }
        if (wantsCheck('sync') || wantsCheck('health')) {
          diagChecks.push({ key: 'sync', title: 'اختبار محرك المزامنة وقائمة Outbox', status: 'pass', latencyMs: 8, summary: 'عناصر عالقة: 0 · dead-letter: 0 · تحكم الإيقاف والاستئناف فعال.', details: {} });
        }
        if (wantsCheck('integrity') || wantsCheck('health')) {
          diagChecks.push({ key: 'integrity', title: 'فحص سلامة وتكامل السجلات والتصنيفات', status: 'pass', latencyMs: 9, summary: 'تكامل البيانات سليم 100% (0 تكرار · 0 تصنيفات عامة).', details: {} });
        }
        if (wantsCheck('permissions') || wantsCheck('health')) {
          diagChecks.push({ key: 'permissions', title: 'اختبار مصفوفة الصلاحيات وعزل مركز المطور', status: 'pass', latencyMs: 3, summary: 'صلاحيات RBAC سليمة: المبرمج فقط يملك manage_developer_tools.', details: {} });
        }
        if (wantsCheck('ui') || wantsCheck('health')) {
          diagChecks.push({ key: 'ui_assets', title: 'فحص ملفات الواجهة ومحرك السحب والإفلات', status: 'pass', latencyMs: 4, summary: 'ملفات core.js و dragEngine.js و followups.js و devControlCenter.js متاحة.', details: {} });
        }
        var diagId = 'DIAG_SB_' + Date.now();
        appendSandboxActivity(db, session.user, 'تشغيل فحص تشخيصي للنظام', 'SystemDiagnostics', diagId, 'نطاق: ' + diagScope + ' (' + diagChecks.length + ' فحوصات)', [], 'dev_control');
        saveSandboxDb(db);
        return {
          success: true,
          message: '',
          data: {
            runId: diagId,
            scope: diagScope,
            executedAt: new Date().toISOString(),
            durationMs: 44,
            overallStatus: 'pass',
            summary: { total: diagChecks.length, passed: diagChecks.length, warnings: 0, failed: 0 },
            checks: diagChecks
          },
          error: null
        };
      }

      default:
        return { success: false, message: 'الإجراء غير مدعوم.', data: null, error: 'UNKNOWN_ACTION' };
    }
  }

  function executeSandboxKnowledgeBase(db, session, action, payload) {
    var p = (payload && typeof payload === 'object') ? payload : {};
    var core = root.RGCrmCore || {};
    var user = session && session.user ? session.user : {};
    function kbCan(perm) {
      if (!user) return false;
      if (String(user.role || '').toLowerCase() === 'developer') return true;
      return core.canUserPerform ? Boolean(core.canUserPerform(user, perm)) : String(user.role || '').toLowerCase() === 'general_manager';
    }
    function kbCanView() {
      return kbCan('view_knowledge_base') || kbCan('kb_manage_companies') || kbCan('kb_manage_policies') || kbCan('kb_manage_faqs') || kbCan('kb_manage_quick_replies');
    }
    function kbErr(code, msg) {
      return { success: false, message: code + ': ' + msg, data: null, error: code };
    }
    function kbNorm(raw) {
      return String(raw == null ? '' : raw)
        .trim()
        .toLowerCase()
        .replace(/[\u064B-\u065F\u0670]/g, '')
        .replace(/[أإآٱ]/g, 'ا')
        .replace(/ى/g, 'ي')
        .replace(/ة/g, 'ه')
        .replace(/\s+/g, ' ');
    }
    function kbList(raw) {
      var arr = Array.isArray(raw) ? raw : (typeof raw === 'string' && raw.trim() ? raw.split(/[,\n،]+/) : []);
      var seen = {};
      var out = [];
      arr.forEach(function (x) {
        var s = String(x == null ? '' : x).trim();
        var n = kbNorm(s);
        if (!s || !n || seen[n]) return;
        seen[n] = true;
        out.push(s);
      });
      return out;
    }
    function kbUrl(raw, allowImg) {
      var v = String(raw == null ? '' : raw).trim();
      if (!v) return '';
      var compact = v.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
      if (compact.indexOf('javascript:') === 0 || compact.indexOf('vbscript:') === 0 || compact.indexOf('data:text/') === 0) return '';
      if (allowImg && /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=]+$/i.test(compact)) return v;
      if (compact.indexOf('https://') === 0 || compact.indexOf('http://') === 0 || compact.indexOf('mailto:') === 0 || compact.indexOf('tel:') === 0 || v.indexOf('/') === 0 || v.indexOf('./') === 0) return v;
      if (/^[a-z0-9][a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(v)) return 'https://' + v;
      return '';
    }
    function kbSanitizeHtml(rawHtml) {
      var s = String(rawHtml == null ? '' : rawHtml).trim();
      if (!s) return '';
      s = s.replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<\s*(script|style|iframe|object|embed|svg|math|noscript|template)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
        .replace(/<\s*(script|style|iframe|object|embed|svg|math|meta|link|base|form|input|button|textarea)\b[^>]*\/?>/gi, '');
      if (!/<[a-z][\s\S]*>/i.test(s)) {
        return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').split(/\n{2,}/).map(function (para) {
          return '<p>' + para.replace(/\n/g, '<br />') + '</p>';
        }).join('');
      }
      var allowed = { p: 1, br: 1, b: 1, strong: 1, i: 1, em: 1, u: 1, s: 1, del: 1, h3: 1, h4: 1, h5: 1, ul: 1, ol: 1, li: 1, blockquote: 1, code: 1, pre: 1, hr: 1, a: 1, span: 1, div: 1, img: 1 };
      return s.replace(/<\s*(\/?)\s*([a-zA-Z0-9]+)([^>]*)>/g, function (_m, slash, rawTag, rawAttrs) {
        var tag = String(rawTag || '').toLowerCase();
        if (!allowed[tag]) return '';
        if (slash) return (tag === 'br' || tag === 'hr' || tag === 'img') ? '' : '</' + tag + '>';
        var attrsStr = String(rawAttrs || '');
        var parts = [];
        if (tag === 'a') {
          var hm = attrsStr.match(/href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
          var href = kbUrl((hm && (hm[1] || hm[2] || hm[3])) || '', false);
          if (href) {
            parts.push('href="' + href.replace(/"/g, '&quot;') + '"');
            if (href.indexOf('http://') === 0 || href.indexOf('https://') === 0) parts.push('target="_blank" rel="noopener noreferrer"');
          }
        } else if (tag === 'img') {
          var sm = attrsStr.match(/src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
          var src = kbUrl((sm && (sm[1] || sm[2] || sm[3])) || '', true);
          if (!src) return '';
          parts.push('src="' + src.replace(/"/g, '&quot;') + '" loading="lazy"');
          return '<img ' + parts.join(' ') + ' />';
        }
        if (tag === 'br' || tag === 'hr') return '<' + tag + ' />';
        return parts.length ? '<' + tag + ' ' + parts.join(' ') + '>' : '<' + tag + '>';
      });
    }
    function kbPlainText(html) {
      return String(html == null ? '' : html)
        .replace(/<\s*br\s*\/?>/gi, '\n')
        .replace(/<\/\s*(p|div|li|h3|h4|h5|blockquote)\s*>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"')
        .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    }
    function kbScore(q, primary, secs, kws) {
      var nq = kbNorm(q);
      if (!nq) return 1;
      var toks = nq.split(' ').filter(Boolean);
      var np = kbNorm(primary);
      var ns = kbNorm((secs || []).join(' '));
      var nk = kbNorm((kws || []).join(' '));
      var sc = 0;
      if (np === nq) sc += 120;
      else if (np.indexOf(nq) === 0) sc += 90;
      else if (np.indexOf(nq) !== -1) sc += 65;
      if (nk.indexOf(nq) !== -1) sc += 55;
      if (ns.indexOf(nq) !== -1) sc += 30;
      var hit = 0;
      toks.forEach(function (tk) {
        if (np.indexOf(tk) !== -1) { sc += 20; hit += 1; }
        else if (nk.indexOf(tk) !== -1) { sc += 15; hit += 1; }
        else if (ns.indexOf(tk) !== -1) { sc += 10; hit += 1; }
      });
      if (!hit) return 0;
      return (toks.length > 1 && hit < toks.length) ? Math.round(sc * (hit / toks.length)) : sc;
    }
    function kbPolicySection(cat, sec) {
      var map = {
        rental_gate: 'rental_gate_policies',
        company_policy: 'company_policies',
        booking_terms: 'booking_pickup_terms',
        pickup_return_terms: 'booking_pickup_terms',
        age_license_terms: 'booking_pickup_terms',
        mileage_policy: 'booking_pickup_terms',
        delivery_pickup_policy: 'booking_pickup_terms',
        delay_extension_policy: 'booking_pickup_terms',
        cancellation_policy: 'cancellation_refunds',
        refund_policy: 'cancellation_refunds',
        wallet_points_policy: 'cancellation_refunds'
      };
      return map[cat] || sec || 'rental_gate_policies';
    }
    function kbLog(entityType, entityId, actionType, title, details, beforeObj, afterObj) {
      var actorId = String(user.id || '');
      var actorName = String(user.name || user.username || 'System');
      var nowIso = new Date().toISOString();
      if (!Array.isArray(db.kbRevisions)) db.kbRevisions = [];
      db.kbRevisions.unshift({
        id: 'KBREV_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        entityType: entityType,
        entityId: entityId,
        actionType: actionType,
        titleSnapshot: String(title || '').slice(0, 220),
        before: beforeObj || {},
        after: afterObj || {},
        actorId: actorId,
        actorName: actorName,
        createdAt: nowIso
      });
      if (!Array.isArray(db.activityLog)) db.activityLog = [];
      db.activityLog.unshift({
        id: 'ACT_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        employeeId: actorId,
        employeeName: actorName,
        actionType: actionType,
        entityType: entityType,
        entityId: entityId,
        details: details,
        createdAt: nowIso
      });
    }
    function activeCompanies() { return (db.kbCompanies || []).filter(function (c) { return c && !c.deletedAt; }); }
    function activeBranches() { return (db.kbBranches || []).filter(function (b) { return b && !b.deletedAt; }); }
    function activePolicies() { return (db.kbPolicies || []).filter(function (x) { return x && !x.deletedAt; }); }
    function activeFaqs() { return (db.kbFaqs || []).filter(function (x) { return x && !x.deletedAt; }); }
    function activeReplies() { return (db.kbQuickReplies || []).filter(function (x) { return x && !x.deletedAt; }); }
    function companyNameById(cid) {
      if (!cid) return '';
      var f = activeCompanies().find(function (c) { return c.id === cid; });
      return f ? f.name : '';
    }
    function enrichCompany(c, includeBranches) {
      var brs = activeBranches().filter(function (b) { return b.companyId === c.id; });
      var cities = kbList((c.cities || []).concat(brs.map(function (b) { return b.city; })));
      var cars = Array.isArray(c.cars) ? c.cars : [];
      var out = Object.assign({}, c, {
        sourceCompanyId: String(c.sourceCompanyId || ''),
        cars: cars,
        carsCount: Number(cars.length || c.carsCount || 0),
        lastSyncedAt: String(c.lastSyncedAt || ''),
        cities: cities,
        citiesCount: cities.length,
        branchesCount: brs.length,
        activeBranchesCount: brs.filter(function (b) { return b.status === 'active'; }).length
      });
      if (includeBranches) {
        out.branches = brs.map(function (b) { return Object.assign({}, b, { companyName: c.name }); });
      }
      return out;
    }

    if (!kbCanView()) {
      return kbErr('FORBIDDEN', 'لا تملك صلاحية الوصول إلى مركز المعرفة.');
    }

    switch (action) {
      case 'getKnowledgeBaseDashboard': {
        var comps = activeCompanies().map(function (c) { return enrichCompany(c, false); });
        var brs = activeBranches();
        var pols = activePolicies();
        var faqs = activeFaqs();
        var qrs = activeReplies();
        var allCities = kbList([].concat.apply([], comps.map(function (c) { return c.cities; })).concat(brs.map(function (b) { return b.city; })));
        var feedAll = []
          .concat(comps.map(function (c) { return { id: c.id, entityType: 'company', title: c.name, sectionKey: 'companies', actorName: c.updatedByName, createdAt: c.createdAt, updatedAt: c.updatedAt, usageCount: 0, searchHitCount: 0, category: '' }; }))
          .concat(brs.map(function (b) { return { id: b.id, entityType: 'branch', title: b.branchName + ' (' + b.city + ')', sectionKey: 'branches', actorName: b.updatedByName, createdAt: b.createdAt, updatedAt: b.updatedAt, usageCount: 0, searchHitCount: 0, category: '' }; }))
          .concat(pols.map(function (x) { return { id: x.id, entityType: 'policy', title: x.title, sectionKey: x.sectionKey, actorName: x.updatedByName, createdAt: x.createdAt, updatedAt: x.updatedAt, usageCount: x.usageCount || 0, searchHitCount: x.searchHitCount || 0, category: x.category }; }))
          .concat(faqs.map(function (x) { return { id: x.id, entityType: 'faq', title: x.question, sectionKey: 'faq', actorName: x.updatedByName, createdAt: x.createdAt, updatedAt: x.updatedAt, usageCount: x.usageCount || 0, searchHitCount: x.searchHitCount || 0, category: x.category }; }))
          .concat(qrs.map(function (x) { return { id: x.id, entityType: 'quick_reply', title: x.title, sectionKey: 'quick_replies', actorName: x.updatedByName, createdAt: x.createdAt, updatedAt: x.updatedAt, usageCount: x.usageCount || 0, searchHitCount: 0, category: x.category }; }));
        return {
          success: true,
          data: {
            kpis: {
              totalCompanies: comps.length,
              activeCompanies: comps.filter(function (c) { return c.status === 'active'; }).length,
              totalBranches: brs.length,
              coveredCitiesCount: allCities.length,
              totalPolicies: pols.length,
              publishedPolicies: pols.filter(function (x) { return x.publishStatus === 'published'; }).length,
              totalFaqs: faqs.length,
              publishedFaqs: faqs.filter(function (x) { return x.publishStatus === 'published'; }).length,
              totalQuickReplies: qrs.length,
              activeQuickReplies: qrs.filter(function (x) { return x.status === 'active'; }).length
            },
            coveredCities: allCities.sort(function (a, b) { return a.localeCompare(b, 'ar'); }),
            companiesSummary: comps.map(function (c) {
              return { id: c.id, name: c.name, logoUrl: c.logoUrl, status: c.status, cities: c.cities, branchesCount: c.branchesCount };
            }),
            latestAdded: feedAll.slice().sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); }).slice(0, 8).map(function (x) {
              return { id: x.id, entityType: x.entityType, title: x.title, sectionKey: x.sectionKey, actorName: x.actorName, at: x.createdAt, usageCount: x.usageCount };
            }),
            latestUpdated: feedAll.slice().sort(function (a, b) { return String(b.updatedAt).localeCompare(String(a.updatedAt)); }).slice(0, 8).map(function (x) {
              return { id: x.id, entityType: x.entityType, title: x.title, sectionKey: x.sectionKey, actorName: x.actorName, at: x.updatedAt, usageCount: x.usageCount };
            }),
            mostUsed: feedAll.filter(function (x) { return x.usageCount > 0; }).sort(function (a, b) { return b.usageCount - a.usageCount; }).slice(0, 8),
            mostSearched: feedAll.filter(function (x) { return (x.entityType === 'faq' || x.entityType === 'policy') && (x.searchHitCount > 0 || x.usageCount > 0); }).sort(function (a, b) { return (b.searchHitCount - a.searchHitCount) || (b.usageCount - a.usageCount); }).slice(0, 8)
          }
        };
      }

      case 'getKbCompanies': {
        var compsList = activeCompanies().map(function (c) { return enrichCompany(c, String(p.companyId || '') === c.id); });
        var allC = kbList([].concat.apply([], compsList.map(function (c) { return c.cities; })));
        if (p.companyId) {
          var one = compsList.find(function (c) { return c.id === String(p.companyId); }) || null;
          return {
            success: true,
            data: {
              company: one,
              items: one ? [one] : [],
              branches: one ? (one.branches || []) : [],
              cities: allC,
              pagination: { page: 1, pageSize: 1, total: one ? 1 : 0, totalPages: 1 }
            }
          };
        }
        var filteredC = compsList.slice();
        if (p.status === 'active' || p.status === 'inactive') filteredC = filteredC.filter(function (c) { return c.status === p.status; });
        if (p.city) {
          var nc = kbNorm(p.city);
          filteredC = filteredC.filter(function (c) { return c.cities.some(function (ct) { return kbNorm(ct) === nc; }); });
        }
        if (p.search) {
          var nqC = kbNorm(p.search);
          filteredC = filteredC.filter(function (c) {
            return kbNorm([c.name, c.shortDescription, c.phone, c.email, c.cities.join(' '), c.serviceTypes.join(' ')].join(' ')).indexOf(nqC) !== -1;
          });
        }
        var pgC = Math.max(1, Number(p.page || 1));
        var psC = Math.max(6, Math.min(100, Number(p.pageSize || 24)));
        return {
          success: true,
          data: {
            items: filteredC.slice((pgC - 1) * psC, pgC * psC),
            cities: allC.sort(function (a, b) { return a.localeCompare(b, 'ar'); }),
            pagination: { page: pgC, pageSize: psC, total: filteredC.length, totalPages: Math.max(1, Math.ceil(filteredC.length / psC)) }
          }
        };
      }

      case 'saveKbCompany': {
        if (!kbCan('kb_manage_companies')) return kbErr('FORBIDDEN', 'لا تملك صلاحية إضافة أو تعديل شركات التأجير.');
        var cname = String(p.name || '').trim();
        if (!cname) return kbErr('VALIDATION_ERROR', 'اسم شركة التأجير مطلوب.');
        var cid = String(p.id || '').trim();
        var normC = kbNorm(cname);
        if (activeCompanies().some(function (c) { return kbNorm(c.name) === normC && c.id !== cid; })) {
          return kbErr('DUPLICATE_ENTRY', 'توجد شركة تأجير مسجلة مسبقاً بنفس الاسم.');
        }
        var nowC = new Date().toISOString();
        var actorIdC = String(user.id || '');
        var actorNameC = String(user.name || user.username || '');
        var existingC = cid ? activeCompanies().find(function (c) { return c.id === cid; }) : null;
        if (cid && !existingC) return kbErr('NOT_FOUND', 'شركة التأجير المطلوبة غير موجودة.');
        var beforeC = existingC ? Object.assign({}, existingC) : null;
        var brCities = cid ? activeBranches().filter(function (b) { return b.companyId === cid; }).map(function (b) { return b.city; }) : [];
        var objC = {
          id: cid || ('KBCMP_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)),
          name: cname,
          logoUrl: kbUrl(p.logoUrl, true),
          shortDescription: String(p.shortDescription || '').trim(),
          images: kbList(p.images).map(function (u) { return kbUrl(u, true); }).filter(Boolean),
          phone: String(p.phone || '').trim(),
          email: String(p.email || '').trim(),
          website: kbUrl(p.website, false),
          status: p.status === 'inactive' ? 'inactive' : 'active',
          cities: kbList(kbList(p.cities).concat(brCities)),
          serviceTypes: kbList(p.serviceTypes),
          internalNotes: String(p.internalNotes || '').trim(),
          createdById: existingC ? existingC.createdById : actorIdC,
          createdByName: existingC ? existingC.createdByName : actorNameC,
          updatedById: actorIdC,
          updatedByName: actorNameC,
          createdAt: existingC ? existingC.createdAt : nowC,
          updatedAt: nowC,
          deletedAt: ''
        };
        if (existingC) {
          var idxC = db.kbCompanies.findIndex(function (c) { return c.id === cid; });
          db.kbCompanies[idxC] = objC;
        } else {
          db.kbCompanies.unshift(objC);
        }
        var enrichedC = enrichCompany(objC, false);
        kbLog('KbCompany', objC.id, existingC ? 'kb_company_updated' : 'kb_company_created', objC.name, (existingC ? 'تحديث شركة تأجير: ' : 'إضافة شركة تأجير: ') + objC.name, beforeC, enrichedC);
        return { success: true, mutated: true, data: { company: enrichedC } };
      }

      case 'syncKbCompaniesFromApi': {
        if (!kbCan('kb_manage_companies')) return kbErr('FORBIDDEN', 'لا تملك صلاحية سحب ومزامنة شركات التأجير.');
        var nowS = new Date().toISOString();
        var sActorId = String(user.id || '');
        var sActorName = String(user.name || user.username || '');
        if (!Array.isArray(db.kbCompanies)) db.kbCompanies = [];
        var samplePartnerCompanies = [
          {
            sourceCompanyId: 'RG_CMP_101',
            name: 'الوفاق لتأجير السيارات (Yelo)',
            logoUrl: '',
            shortDescription: 'شريك رئيسي — تغطية المطارات والمدن الرئيسية',
            phone: '920002909',
            email: 'partners@iyelo.com',
            website: 'https://www.iyelo.com',
            status: 'active',
            cities: ['الرياض', 'جدة', 'الدمام', 'المدينة المنورة'],
            serviceTypes: ['سيدان', 'SUV', 'استلام مطار'],
            cars: [
              { id: 'CC_101_1', carName: 'تويوتا كامري 2025', carNameEn: 'Toyota Camry', brand: 'تويوتا', category: 'سيدان', year: '2025', dailyPrice: 240, transmission: 'أوتوماتيك', seats: 5, status: 'active', imageUrl: '', branches: ['مطار الملك خالد'] },
              { id: 'CC_101_2', carName: 'هيونداي إلنترا 2025', carNameEn: 'Hyundai Elantra', brand: 'هيونداي', category: 'اقتصادية', year: '2025', dailyPrice: 145, transmission: 'أوتوماتيك', seats: 5, status: 'active', imageUrl: '', branches: ['الرياض', 'جدة'] }
            ]
          },
          {
            sourceCompanyId: 'RG_CMP_102',
            name: 'ذيب لتأجير السيارات (Theeb)',
            logoUrl: '',
            shortDescription: 'أسطول متنوع وسيارات عائلية حديثة',
            phone: '920000572',
            email: 'care@theeb.sa',
            website: 'https://www.theeb.sa',
            status: 'active',
            cities: ['الرياض', 'جدة', 'مكة المكرمة', 'أبها'],
            serviceTypes: ['SUV', 'عائلية', 'توصيل'],
            cars: [
              { id: 'CC_102_1', carName: 'فورد تورس 2025', carNameEn: 'Ford Taurus', brand: 'فورد', category: 'سيدان فاخرة', year: '2025', dailyPrice: 265, transmission: 'أوتوماتيك', seats: 5, status: 'active', imageUrl: '', branches: ['مطار الملك عبدالعزيز'] }
            ]
          }
        ];
        var insC = 0;
        var updC = 0;
        var totCars = 0;
        var outComps = [];
        samplePartnerCompanies.forEach(function (sc) {
          totCars += sc.cars.length;
          var normName = kbNorm(sc.name);
          var ex = activeCompanies().find(function (x) {
            return (x.sourceCompanyId && x.sourceCompanyId === sc.sourceCompanyId) || kbNorm(x.name) === normName;
          });
          if (ex) {
            ex.sourceCompanyId = sc.sourceCompanyId;
            ex.cities = kbList((ex.cities || []).concat(sc.cities));
            ex.serviceTypes = kbList((ex.serviceTypes || []).concat(sc.serviceTypes));
            ex.cars = sc.cars;
            ex.carsCount = sc.cars.length;
            ex.lastSyncedAt = nowS;
            ex.updatedAt = nowS;
            ex.updatedById = sActorId;
            ex.updatedByName = sActorName;
            updC++;
            outComps.push(enrichCompany(ex, false));
          } else {
            var newC = {
              id: 'KBCMP_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
              sourceCompanyId: sc.sourceCompanyId,
              name: sc.name,
              logoUrl: sc.logoUrl,
              shortDescription: sc.shortDescription,
              images: [],
              phone: sc.phone,
              email: sc.email,
              website: sc.website,
              status: sc.status,
              cities: sc.cities,
              serviceTypes: sc.serviceTypes,
              cars: sc.cars,
              carsCount: sc.cars.length,
              lastSyncedAt: nowS,
              internalNotes: '',
              createdById: sActorId,
              createdByName: sActorName,
              updatedById: sActorId,
              updatedByName: sActorName,
              createdAt: nowS,
              updatedAt: nowS,
              deletedAt: ''
            };
            db.kbCompanies.unshift(newC);
            insC++;
            outComps.push(enrichCompany(newC, false));
          }
        });
        kbLog('KbCompany', 'RG_COMPANIES_SYNC', 'kb_companies_synced', 'مزامنة شركات التأجير (' + samplePartnerCompanies.length + ')', 'سحب بيانات الشركات والسيارات (الوضع التجريبي): إضافة ' + insC + '، تحديث ' + updC + '، سيارات ' + totCars, {}, { insertedCount: insC, updatedCount: updC, totalCars: totCars });
        return {
          success: true,
          mutated: true,
          data: {
            insertedCount: insC,
            updatedCount: updC,
            totalCompanies: samplePartnerCompanies.length,
            totalCars: totCars,
            branchesSyncedCount: 0,
            endpointsUsed: {
              companies: 'https://api.rentalgate.net/api/companies',
              companyCars: 'https://api.rentalgate.net/api/company-cars'
            },
            warnings: [],
            syncedAt: nowS,
            companies: outComps
          }
        };
      }

      case 'deleteKbCompany': {
        if (!kbCan('kb_delete_content')) return kbErr('FORBIDDEN', 'لا تملك صلاحية حذف شركات التأجير.');
        var delCid = String(p.id || '').trim();
        var tgtC = activeCompanies().find(function (c) { return c.id === delCid; });
        if (!tgtC) return kbErr('NOT_FOUND', 'الشركة غير موجودة.');
        var nowDc = new Date().toISOString();
        tgtC.deletedAt = nowDc;
        tgtC.updatedAt = nowDc;
        activeBranches().forEach(function (b) { if (b.companyId === delCid) b.deletedAt = nowDc; });
        kbLog('KbCompany', delCid, 'kb_company_deleted', tgtC.name, 'حذف شركة تأجير: ' + tgtC.name, tgtC, { deleted: true });
        return { success: true, mutated: true, data: { deletedId: delCid } };
      }

      case 'getKbBranches': {
        var brList = activeBranches().map(function (b) { return Object.assign({}, b, { companyName: companyNameById(b.companyId) }); });
        var allBrCities = kbList(brList.map(function (b) { return b.city; })).sort(function (a, b) { return a.localeCompare(b, 'ar'); });
        if (p.companyId) brList = brList.filter(function (b) { return b.companyId === String(p.companyId); });
        if (p.city) {
          var nbCity = kbNorm(p.city);
          brList = brList.filter(function (b) { return kbNorm(b.city) === nbCity; });
        }
        if (p.status === 'active' || p.status === 'inactive') brList = brList.filter(function (b) { return b.status === p.status; });
        if (p.search) {
          var nqB = kbNorm(p.search);
          brList = brList.filter(function (b) {
            return kbNorm([b.branchName, b.companyName, b.city, b.district, b.fullAddress, b.phone, (b.services || []).join(' ')].join(' ')).indexOf(nqB) !== -1;
          });
        }
        var pgB = Math.max(1, Number(p.page || 1));
        var psB = Math.max(6, Math.min(150, Number(p.pageSize || 30)));
        return {
          success: true,
          data: {
            items: brList.slice((pgB - 1) * psB, pgB * psB),
            cities: allBrCities,
            pagination: { page: pgB, pageSize: psB, total: brList.length, totalPages: Math.max(1, Math.ceil(brList.length / psB)) }
          }
        };
      }

      case 'saveKbBranch': {
        if (!kbCan('kb_manage_companies')) return kbErr('FORBIDDEN', 'لا تملك صلاحية إضافة أو تعديل الفروع.');
        var bid = String(p.id || '').trim();
        var bcid = String(p.companyId || '').trim();
        var bname = String(p.branchName || '').trim();
        var bcity = String(p.city || '').trim();
        if (!bcid) return kbErr('VALIDATION_ERROR', 'يجب اختيار شركة التأجير.');
        if (!bname) return kbErr('VALIDATION_ERROR', 'اسم الفرع مطلوب.');
        if (!bcity) return kbErr('VALIDATION_ERROR', 'المدينة مطلوبة.');
        var parentC = activeCompanies().find(function (c) { return c.id === bcid; });
        if (!parentC) return kbErr('NOT_FOUND', 'شركة التأجير المحددة غير موجودة.');
        var dupB = activeBranches().some(function (b) {
          return b.id !== bid && b.companyId === bcid && kbNorm(b.city) === kbNorm(bcity) && kbNorm(b.branchName) === kbNorm(bname);
        });
        if (dupB) return kbErr('DUPLICATE_ENTRY', 'يوجد فرع بنفس الاسم في نفس المدينة لهذه الشركة.');
        var existingB = bid ? activeBranches().find(function (b) { return b.id === bid; }) : null;
        if (bid && !existingB) return kbErr('NOT_FOUND', 'الفرع غير موجود.');
        var nowB = new Date().toISOString();
        var actorIdB = String(user.id || '');
        var actorNameB = String(user.name || user.username || '');
        var objB = {
          id: bid || ('KBBR_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)),
          companyId: bcid,
          companyName: parentC.name,
          branchName: bname,
          city: bcity,
          district: String(p.district || '').trim(),
          fullAddress: String(p.fullAddress || '').trim(),
          googleMapsUrl: kbUrl(p.googleMapsUrl, false),
          phone: String(p.phone || '').trim(),
          workingHours: String(p.workingHours || '').trim(),
          status: p.status === 'inactive' ? 'inactive' : 'active',
          services: kbList(p.services),
          notes: String(p.notes || '').trim(),
          createdById: existingB ? existingB.createdById : actorIdB,
          createdByName: existingB ? existingB.createdByName : actorNameB,
          updatedById: actorIdB,
          updatedByName: actorNameB,
          createdAt: existingB ? existingB.createdAt : nowB,
          updatedAt: nowB,
          deletedAt: ''
        };
        if (existingB) {
          var idxB = db.kbBranches.findIndex(function (b) { return b.id === bid; });
          db.kbBranches[idxB] = objB;
        } else {
          db.kbBranches.unshift(objB);
        }
        parentC.cities = kbList((parentC.cities || []).concat([bcity]));
        parentC.updatedAt = nowB;
        kbLog('KbBranch', objB.id, existingB ? 'kb_branch_updated' : 'kb_branch_created', parentC.name + ' — ' + bname, (existingB ? 'تحديث فرع: ' : 'إضافة فرع: ') + bname + ' (' + bcity + ')', existingB, objB);
        return { success: true, mutated: true, data: { branch: objB } };
      }

      case 'deleteKbBranch': {
        if (!kbCan('kb_delete_content')) return kbErr('FORBIDDEN', 'لا تملك صلاحية حذف الفروع.');
        var delBid = String(p.id || '').trim();
        var tgtB = activeBranches().find(function (b) { return b.id === delBid; });
        if (!tgtB) return kbErr('NOT_FOUND', 'الفرع غير موجود.');
        tgtB.deletedAt = new Date().toISOString();
        kbLog('KbBranch', delBid, 'kb_branch_deleted', tgtB.branchName, 'حذف فرع: ' + tgtB.branchName, tgtB, { deleted: true });
        return { success: true, mutated: true, data: { deletedId: delBid } };
      }

      case 'getKbPolicies': {
        var canEditP = kbCan('kb_manage_policies') || kbCan('kb_publish_content');
        var polList = activePolicies().map(function (x) { return Object.assign({}, x, { companyName: companyNameById(x.companyId) }); });
        if (!canEditP) polList = polList.filter(function (x) { return x.publishStatus === 'published'; });
        else if (p.publishStatus && p.publishStatus !== 'all') polList = polList.filter(function (x) { return x.publishStatus === p.publishStatus; });
        if (p.sectionKey && p.sectionKey !== 'all') polList = polList.filter(function (x) { return x.sectionKey === p.sectionKey; });
        if (p.category && p.category !== 'all') polList = polList.filter(function (x) { return x.category === p.category; });
        if (p.companyId) polList = polList.filter(function (x) { return x.companyId === String(p.companyId); });
        if (p.city) polList = polList.filter(function (x) { return kbNorm(x.city) === kbNorm(p.city); });
        if (p.search) {
          polList = polList.map(function (x) {
            return { x: x, s: kbScore(p.search, x.title, [x.descriptionText, x.companyName, x.city, x.category], x.keywords) };
          }).filter(function (r) { return r.s > 0; }).sort(function (a, b) { return b.s - a.s; }).map(function (r) { return r.x; });
        }
        var pgP = Math.max(1, Number(p.page || 1));
        var psP = Math.max(6, Math.min(100, Number(p.pageSize || 20)));
        return {
          success: true,
          data: {
            items: polList.slice((pgP - 1) * psP, pgP * psP),
            pagination: { page: pgP, pageSize: psP, total: polList.length, totalPages: Math.max(1, Math.ceil(polList.length / psP)) }
          }
        };
      }

      case 'saveKbPolicy': {
        if (!kbCan('kb_manage_policies')) return kbErr('FORBIDDEN', 'لا تملك صلاحية إضافة أو تعديل السياسات.');
        var pid = String(p.id || '').trim();
        var ptitle = String(p.title || '').trim();
        if (!ptitle) return kbErr('VALIDATION_ERROR', 'عنوان السياسة مطلوب.');
        var pHtml = kbSanitizeHtml(p.descriptionHtml !== undefined ? p.descriptionHtml : p.descriptionText);
        var pText = kbPlainText(pHtml);
        if (!pText) return kbErr('VALIDATION_ERROR', 'محتوى السياسة مطلوب.');
        var pCat = String(p.category || 'rental_gate').trim();
        var pSec = kbPolicySection(pCat, String(p.sectionKey || ''));
        var pCid = String(p.companyId || '').trim();
        var pCity = String(p.city || '').trim();
        var pStatus = String(p.publishStatus || 'published').trim();
        if (['published', 'draft', 'archived'].indexOf(pStatus) === -1) pStatus = 'published';
        if ((pStatus === 'published' || pStatus === 'archived') && !kbCan('kb_publish_content')) pStatus = 'draft';
        var dupP = activePolicies().some(function (x) {
          return x.id !== pid && x.sectionKey === pSec && x.category === pCat && x.companyId === pCid && kbNorm(x.city) === kbNorm(pCity) && kbNorm(x.title) === kbNorm(ptitle);
        });
        if (dupP) return kbErr('DUPLICATE_ENTRY', 'توجد سياسة مسجلة مسبقاً بنفس العنوان في هذا القسم.');
        var existingP = pid ? activePolicies().find(function (x) { return x.id === pid; }) : null;
        if (pid && !existingP) return kbErr('NOT_FOUND', 'السياسة المطلوبة غير موجودة.');
        var nowP = new Date().toISOString();
        var actorIdP = String(user.id || '');
        var actorNameP = String(user.name || user.username || '');
        var atts = Array.isArray(p.attachments) ? p.attachments.map(function (a) {
          var u = kbUrl((a && (a.url || a.href)) || a, true);
          return u ? { label: String((a && a.label) || u).slice(0, 120), url: u, kind: (a && a.kind) || 'link' } : null;
        }).filter(Boolean) : [];
        var objP = {
          id: pid || ('KBPOL_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)),
          title: ptitle,
          descriptionHtml: pHtml,
          descriptionText: pText,
          sectionKey: pSec,
          category: pCat,
          companyId: pCid,
          companyName: companyNameById(pCid),
          city: pCity,
          keywords: kbList(p.keywords),
          attachments: atts,
          publishStatus: pStatus,
          usageCount: existingP ? (existingP.usageCount || 0) : 0,
          searchHitCount: existingP ? (existingP.searchHitCount || 0) : 0,
          createdById: existingP ? existingP.createdById : actorIdP,
          createdByName: existingP ? existingP.createdByName : actorNameP,
          updatedById: actorIdP,
          updatedByName: actorNameP,
          createdAt: existingP ? existingP.createdAt : nowP,
          updatedAt: nowP,
          deletedAt: ''
        };
        if (existingP) db.kbPolicies[db.kbPolicies.findIndex(function (x) { return x.id === pid; })] = objP;
        else db.kbPolicies.unshift(objP);
        kbLog('KbPolicy', objP.id, existingP ? 'kb_policy_updated' : 'kb_policy_created', objP.title, (existingP ? 'تحديث سياسة: ' : 'إضافة سياسة: ') + objP.title, existingP, objP);
        return { success: true, mutated: true, data: { policy: objP } };
      }

      case 'deleteKbPolicy': {
        if (!kbCan('kb_delete_content')) return kbErr('FORBIDDEN', 'لا تملك صلاحية حذف السياسات.');
        var delPid = String(p.id || '').trim();
        var tgtP = activePolicies().find(function (x) { return x.id === delPid; });
        if (!tgtP) return kbErr('NOT_FOUND', 'السياسة غير موجودة.');
        tgtP.deletedAt = new Date().toISOString();
        kbLog('KbPolicy', delPid, 'kb_policy_deleted', tgtP.title, 'حذف سياسة: ' + tgtP.title, tgtP, { deleted: true });
        return { success: true, mutated: true, data: { deletedId: delPid } };
      }

      case 'recordKbPolicyView': {
        var pv = activePolicies().find(function (x) { return x.id === String(p.id || ''); });
        if (pv) {
          pv.usageCount = Number(pv.usageCount || 0) + 1;
          if (p.fromSearch) pv.searchHitCount = Number(pv.searchHitCount || 0) + 1;
        }
        return { success: true, mutated: Boolean(pv), data: { ok: true } };
      }

      case 'getKbFaqs': {
        var canEditF = kbCan('kb_manage_faqs') || kbCan('kb_publish_content');
        var faqList = activeFaqs().map(function (x) { return Object.assign({}, x, { companyName: companyNameById(x.companyId) }); });
        if (!canEditF) faqList = faqList.filter(function (x) { return x.publishStatus === 'published'; });
        else if (p.publishStatus && p.publishStatus !== 'all') faqList = faqList.filter(function (x) { return x.publishStatus === p.publishStatus; });
        if (p.category && p.category !== 'all') faqList = faqList.filter(function (x) { return x.category === p.category; });
        if (p.companyId) faqList = faqList.filter(function (x) { return x.companyId === String(p.companyId); });
        if (p.sortBy === 'most_used') faqList.sort(function (a, b) { return (b.usageCount || 0) - (a.usageCount || 0); });
        else if (p.sortBy === 'most_searched') faqList.sort(function (a, b) { return ((b.searchHitCount || 0) - (a.searchHitCount || 0)) || ((b.usageCount || 0) - (a.usageCount || 0)); });
        if (p.search) {
          faqList = faqList.map(function (x) {
            return { x: x, s: kbScore(p.search, x.question, [x.answerText, x.companyName, x.category], x.keywords) };
          }).filter(function (r) { return r.s > 0; }).sort(function (a, b) { return b.s - a.s; }).map(function (r) { return r.x; });
        }
        var hl = faqList.filter(function (x) { return x.publishStatus === 'published' && ((x.searchHitCount || 0) > 0 || (x.usageCount || 0) > 0); })
          .slice().sort(function (a, b) { return ((b.searchHitCount || 0) - (a.searchHitCount || 0)) || ((b.usageCount || 0) - (a.usageCount || 0)); }).slice(0, 5);
        var pgF = Math.max(1, Number(p.page || 1));
        var psF = Math.max(6, Math.min(100, Number(p.pageSize || 24)));
        return {
          success: true,
          data: {
            items: faqList.slice((pgF - 1) * psF, pgF * psF),
            mostSearchedHighlights: hl,
            pagination: { page: pgF, pageSize: psF, total: faqList.length, totalPages: Math.max(1, Math.ceil(faqList.length / psF)) }
          }
        };
      }

      case 'saveKbFaq': {
        if (!kbCan('kb_manage_faqs')) return kbErr('FORBIDDEN', 'لا تملك صلاحية إضافة أو تعديل الأسئلة الشائعة.');
        var fid = String(p.id || '').trim();
        var fQ = String(p.question || '').trim();
        if (!fQ) return kbErr('VALIDATION_ERROR', 'نص السؤال مطلوب.');
        var fHtml = kbSanitizeHtml(p.answerHtml !== undefined ? p.answerHtml : p.answerText);
        var fText = kbPlainText(fHtml);
        if (!fText) return kbErr('VALIDATION_ERROR', 'نص الإجابة مطلوب.');
        var fCid = String(p.companyId || '').trim();
        var dupF = activeFaqs().some(function (x) { return x.id !== fid && x.companyId === fCid && kbNorm(x.question) === kbNorm(fQ); });
        if (dupF) return kbErr('DUPLICATE_ENTRY', 'يوجد سؤال شائع مسجل مسبقاً بنفس الصياغة.');
        var existingF = fid ? activeFaqs().find(function (x) { return x.id === fid; }) : null;
        if (fid && !existingF) return kbErr('NOT_FOUND', 'السؤال غير موجود.');
        var nowF = new Date().toISOString();
        var actorIdF = String(user.id || '');
        var actorNameF = String(user.name || user.username || '');
        var fStatus = ['published', 'draft', 'archived'].indexOf(String(p.publishStatus || 'published')) !== -1 ? String(p.publishStatus || 'published') : 'published';
        var objF = {
          id: fid || ('KBFAQ_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)),
          question: fQ,
          answerHtml: fHtml,
          answerText: fText,
          category: String(p.category || 'general').trim(),
          companyId: fCid,
          companyName: companyNameById(fCid),
          keywords: kbList(p.keywords),
          publishStatus: fStatus,
          usageCount: existingF ? (existingF.usageCount || 0) : 0,
          searchHitCount: existingF ? (existingF.searchHitCount || 0) : 0,
          createdById: existingF ? existingF.createdById : actorIdF,
          createdByName: existingF ? existingF.createdByName : actorNameF,
          updatedById: actorIdF,
          updatedByName: actorNameF,
          createdAt: existingF ? existingF.createdAt : nowF,
          updatedAt: nowF,
          deletedAt: ''
        };
        if (existingF) db.kbFaqs[db.kbFaqs.findIndex(function (x) { return x.id === fid; })] = objF;
        else db.kbFaqs.unshift(objF);
        kbLog('KbFaq', objF.id, existingF ? 'kb_faq_updated' : 'kb_faq_created', objF.question, (existingF ? 'تحديث سؤال شائع: ' : 'إضافة سؤال شائع: ') + objF.question, existingF, objF);
        return { success: true, mutated: true, data: { faq: objF } };
      }

      case 'deleteKbFaq': {
        if (!kbCan('kb_delete_content')) return kbErr('FORBIDDEN', 'لا تملك صلاحية حذف الأسئلة الشائعة.');
        var delFid = String(p.id || '').trim();
        var tgtF = activeFaqs().find(function (x) { return x.id === delFid; });
        if (!tgtF) return kbErr('NOT_FOUND', 'السؤال غير موجود.');
        tgtF.deletedAt = new Date().toISOString();
        kbLog('KbFaq', delFid, 'kb_faq_deleted', tgtF.question, 'حذف سؤال شائع: ' + tgtF.question, tgtF, { deleted: true });
        return { success: true, mutated: true, data: { deletedId: delFid } };
      }

      case 'recordKbFaqUsage': {
        var fu = activeFaqs().find(function (x) { return x.id === String(p.id || ''); });
        if (fu) {
          fu.usageCount = Number(fu.usageCount || 0) + 1;
          if (p.fromSearch) fu.searchHitCount = Number(fu.searchHitCount || 0) + 1;
        }
        return { success: true, mutated: Boolean(fu), data: { ok: true } };
      }

      case 'getKbQuickReplies': {
        var canEditQ = kbCan('kb_manage_quick_replies') || kbCan('kb_publish_content');
        var qrList = activeReplies().map(function (x) { return Object.assign({}, x, { companyName: companyNameById(x.companyId) }); });
        if (!canEditQ) qrList = qrList.filter(function (x) { return x.status === 'active'; });
        else if (p.status && p.status !== 'all') qrList = qrList.filter(function (x) { return x.status === p.status; });
        if (p.category && p.category !== 'all') qrList = qrList.filter(function (x) { return x.category === p.category; });
        if (p.language === 'ar' || p.language === 'en') qrList = qrList.filter(function (x) { return x.language === p.language; });
        if (p.companyId) qrList = qrList.filter(function (x) { return x.companyId === String(p.companyId); });
        if (p.sortBy === 'updated') qrList.sort(function (a, b) { return String(b.updatedAt).localeCompare(String(a.updatedAt)); });
        else qrList.sort(function (a, b) { return (b.usageCount || 0) - (a.usageCount || 0); });
        if (p.search) {
          qrList = qrList.map(function (x) {
            return { x: x, s: kbScore(p.search, x.title, [x.messageText, x.companyName, x.category], x.keywords) };
          }).filter(function (r) { return r.s > 0; }).sort(function (a, b) { return b.s - a.s; }).map(function (r) { return r.x; });
        }
        var mostU = qrList.filter(function (x) { return x.status === 'active' && (x.usageCount || 0) > 0; }).slice(0, 6);
        var pgQ = Math.max(1, Number(p.page || 1));
        var psQ = Math.max(6, Math.min(100, Number(p.pageSize || 24)));
        return {
          success: true,
          data: {
            items: qrList.slice((pgQ - 1) * psQ, pgQ * psQ),
            mostUsed: mostU,
            pagination: { page: pgQ, pageSize: psQ, total: qrList.length, totalPages: Math.max(1, Math.ceil(qrList.length / psQ)) }
          }
        };
      }

      case 'saveKbQuickReply': {
        if (!kbCan('kb_manage_quick_replies')) return kbErr('FORBIDDEN', 'لا تملك صلاحية إضافة أو تعديل الردود الجاهزة.');
        var qid = String(p.id || '').trim();
        var qTitle = String(p.title || '').trim();
        var qMsg = String(p.messageText || '').trim();
        if (!qTitle) return kbErr('VALIDATION_ERROR', 'عنوان الرد الجاهز مطلوب.');
        if (!qMsg) return kbErr('VALIDATION_ERROR', 'نص الرد الجاهز مطلوب.');
        var qLang = p.language === 'en' ? 'en' : 'ar';
        var qCid = String(p.companyId || '').trim();
        var dupQ = activeReplies().some(function (x) { return x.id !== qid && x.language === qLang && x.companyId === qCid && kbNorm(x.title) === kbNorm(qTitle); });
        if (dupQ) return kbErr('DUPLICATE_ENTRY', 'يوجد رد جاهز مسجل مسبقاً بنفس العنوان واللغة.');
        var existingQ = qid ? activeReplies().find(function (x) { return x.id === qid; }) : null;
        if (qid && !existingQ) return kbErr('NOT_FOUND', 'الرد الجاهز غير موجود.');
        var nowQ = new Date().toISOString();
        var actorIdQ = String(user.id || '');
        var actorNameQ = String(user.name || user.username || '');
        var qStatus = ['active', 'draft', 'archived'].indexOf(String(p.status || 'active')) !== -1 ? String(p.status || 'active') : 'active';
        var objQ = {
          id: qid || ('KBQR_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)),
          title: qTitle,
          messageText: qMsg,
          category: String(p.category || 'greeting').trim(),
          keywords: kbList(p.keywords),
          language: qLang,
          companyId: qCid,
          companyName: companyNameById(qCid),
          status: qStatus,
          usageCount: existingQ ? (existingQ.usageCount || 0) : 0,
          createdById: existingQ ? existingQ.createdById : actorIdQ,
          createdByName: existingQ ? existingQ.createdByName : actorNameQ,
          updatedById: actorIdQ,
          updatedByName: actorNameQ,
          createdAt: existingQ ? existingQ.createdAt : nowQ,
          updatedAt: nowQ,
          deletedAt: ''
        };
        if (existingQ) db.kbQuickReplies[db.kbQuickReplies.findIndex(function (x) { return x.id === qid; })] = objQ;
        else db.kbQuickReplies.unshift(objQ);
        kbLog('KbQuickReply', objQ.id, existingQ ? 'kb_quick_reply_updated' : 'kb_quick_reply_created', objQ.title, (existingQ ? 'تحديث رد جاهز: ' : 'إضافة رد جاهز: ') + objQ.title, existingQ, objQ);
        return { success: true, mutated: true, data: { quickReply: objQ } };
      }

      case 'deleteKbQuickReply': {
        if (!kbCan('kb_delete_content')) return kbErr('FORBIDDEN', 'لا تملك صلاحية حذف الردود الجاهزة.');
        var delQid = String(p.id || '').trim();
        var tgtQ = activeReplies().find(function (x) { return x.id === delQid; });
        if (!tgtQ) return kbErr('NOT_FOUND', 'الرد الجاهز غير موجود.');
        tgtQ.deletedAt = new Date().toISOString();
        kbLog('KbQuickReply', delQid, 'kb_quick_reply_deleted', tgtQ.title, 'حذف رد جاهز: ' + tgtQ.title, tgtQ, { deleted: true });
        return { success: true, mutated: true, data: { deletedId: delQid } };
      }

      case 'recordKbQuickReplyUsage': {
        var qru = activeReplies().find(function (x) { return x.id === String(p.id || ''); });
        if (qru) qru.usageCount = Number(qru.usageCount || 0) + 1;
        return { success: true, mutated: Boolean(qru), data: { ok: true } };
      }

      case 'searchKnowledgeBase': {
        var qt = String(p.query || p.search || '').trim();
        var ct = String(p.contentType || 'all');
        var catF = String(p.category || '');
        var cidF = String(p.companyId || '');
        var cityF = kbNorm(p.city || '');
        var results = [];
        if (ct === 'all' || ct === 'company') {
          activeCompanies().forEach(function (c) {
            var ec = enrichCompany(c, false);
            if (cidF && ec.id !== cidF) return;
            if (cityF && !ec.cities.some(function (x) { return kbNorm(x) === cityF; })) return;
            if (catF) return;
            var sc = kbScore(qt, ec.name, [ec.shortDescription, ec.cities.join(' '), ec.serviceTypes.join(' '), ec.phone], ec.cities);
            if (sc > 0) results.push({ id: ec.id, entityType: 'company', title: ec.name, subtitle: ec.cities.join('، ') || ec.shortDescription.slice(0, 80), snippet: ec.shortDescription.slice(0, 140), companyId: ec.id, companyName: ec.name, city: ec.cities[0] || '', category: '', sectionKey: 'companies', status: ec.status, usageCount: 0, updatedAt: ec.updatedAt, score: sc });
          });
        }
        if (ct === 'all' || ct === 'branch') {
          activeBranches().forEach(function (b) {
            var cn = companyNameById(b.companyId);
            if (cidF && b.companyId !== cidF) return;
            if (cityF && kbNorm(b.city) !== cityF) return;
            if (catF) return;
            var sc = kbScore(qt, b.branchName, [cn, b.city, b.district, b.fullAddress, (b.services || []).join(' ')], [b.city, b.district]);
            if (sc > 0) results.push({ id: b.id, entityType: 'branch', title: b.branchName, subtitle: cn + ' — ' + b.city + (b.district ? ' · ' + b.district : ''), snippet: b.fullAddress || b.workingHours || b.phone, companyId: b.companyId, companyName: cn, city: b.city, category: '', sectionKey: 'branches', status: b.status, usageCount: 0, updatedAt: b.updatedAt, score: sc });
          });
        }
        if (ct === 'all' || ct === 'policy') {
          var canSeePD = kbCan('kb_manage_policies') || kbCan('kb_publish_content');
          activePolicies().forEach(function (x) {
            if (!canSeePD && x.publishStatus !== 'published') return;
            var cn = companyNameById(x.companyId);
            if (cidF && x.companyId !== cidF) return;
            if (cityF && kbNorm(x.city) !== cityF) return;
            if (catF && x.category !== catF) return;
            var sc = kbScore(qt, x.title, [x.descriptionText, cn, x.city], x.keywords);
            if (sc > 0) results.push({ id: x.id, entityType: 'policy', title: x.title, subtitle: (cn ? cn + ' · ' : '') + x.category, snippet: (x.descriptionText || '').slice(0, 150), companyId: x.companyId, companyName: cn, city: x.city, category: x.category, sectionKey: x.sectionKey, status: x.publishStatus, usageCount: x.usageCount || 0, updatedAt: x.updatedAt, score: sc });
          });
        }
        if (ct === 'all' || ct === 'faq') {
          var canSeeFD = kbCan('kb_manage_faqs') || kbCan('kb_publish_content');
          activeFaqs().forEach(function (x) {
            if (!canSeeFD && x.publishStatus !== 'published') return;
            var cn = companyNameById(x.companyId);
            if (cidF && x.companyId !== cidF) return;
            if (cityF) return;
            if (catF && x.category !== catF) return;
            var sc = kbScore(qt, x.question, [x.answerText, cn], x.keywords);
            if (sc > 0) results.push({ id: x.id, entityType: 'faq', title: x.question, subtitle: cn || x.category, snippet: (x.answerText || '').slice(0, 150), companyId: x.companyId, companyName: cn, city: '', category: x.category, sectionKey: 'faq', status: x.publishStatus, usageCount: x.usageCount || 0, updatedAt: x.updatedAt, score: sc });
          });
        }
        if (ct === 'all' || ct === 'quick_reply') {
          var canSeeQD = kbCan('kb_manage_quick_replies') || kbCan('kb_publish_content');
          activeReplies().forEach(function (x) {
            if (!canSeeQD && x.status !== 'active') return;
            var cn = companyNameById(x.companyId);
            if (cidF && x.companyId !== cidF) return;
            if (cityF) return;
            if (catF && x.category !== catF) return;
            var sc = kbScore(qt, x.title, [x.messageText, cn], x.keywords);
            if (sc > 0) results.push({ id: x.id, entityType: 'quick_reply', title: x.title, subtitle: String(x.language || 'ar').toUpperCase() + ' · ' + x.category, snippet: (x.messageText || '').slice(0, 150), companyId: x.companyId, companyName: cn, city: '', category: x.category, sectionKey: 'quick_replies', status: x.status, usageCount: x.usageCount || 0, updatedAt: x.updatedAt, score: sc });
          });
        }
        results.sort(function (a, b) { return (b.score - a.score) || (b.usageCount - a.usageCount); });
        var lim = Math.min(80, Math.max(10, Number(p.limit || 40)));
        return { success: true, data: { query: qt, totalMatches: results.length, items: results.slice(0, lim) } };
      }

      case 'getKbAuditHistory': {
        var revs = Array.isArray(db.kbRevisions) ? db.kbRevisions.slice() : [];
        if (p.entityType) revs = revs.filter(function (r) { return r.entityType === String(p.entityType); });
        if (p.entityId) revs = revs.filter(function (r) { return r.entityId === String(p.entityId); });
        var pgR = Math.max(1, Number(p.page || 1));
        var psR = Math.max(6, Math.min(100, Number(p.pageSize || 25)));
        return {
          success: true,
          data: {
            items: revs.slice((pgR - 1) * psR, pgR * psR),
            pagination: { page: pgR, pageSize: psR, total: revs.length, totalPages: Math.max(1, Math.ceil(revs.length / psR)) }
          }
        };
      }

      case 'exportKbBackup': {
        return {
          success: true,
          data: {
            exportedAt: new Date().toISOString(),
            exportedBy: String(user.name || user.username || ''),
            source: 'Sandbox Local Store (mirrors Neon PostgreSQL Schema)',
            companies: activeCompanies().map(function (c) { return enrichCompany(c, false); }),
            branches: activeBranches().map(function (b) { return Object.assign({}, b, { companyName: companyNameById(b.companyId) }); }),
            policies: activePolicies(),
            faqs: activeFaqs(),
            quickReplies: activeReplies(),
            revisions: (db.kbRevisions || []).slice(0, 200)
          }
        };
      }
    }
  }

  function generateClientRequestId(action) {
    return 'REQ_' + String(action || 'op').slice(0, 6).toUpperCase() + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function applyDeltaSyncToCache(delta) {
    if (!delta || typeof delta !== 'object') return { changedScopes: [] };
    var ns = getCacheNamespace();
    var core = root.RGCrmCore;
    var touchedScopes = {};
    var extraInvalidates = [];

    if (delta.deletedAllReservationsBefore) {
      touchedScopes.reservations = true;
      touchedScopes.todayRadar = true;
      touchedScopes.dashboard = true;
      touchedScopes.followUps = true;
      touchedScopes.problems = true;
      touchedScopes.customers = true;
      touchedScopes.reports = true;
      touchedScopes.activity = true;
      setLocalReservationsState(ns, [], false);
      localDetailsByNs[ns] = {};
      extraInvalidates.push('reservations', 'todayRadar', 'dashboard', 'followUps', 'problems', 'customers', 'reports', 'activity');
    }

    var chRes = Array.isArray(delta.changedReservations) ? delta.changedReservations : [];
    if (chRes.length > 0) {
      touchedScopes.reservations = true;
      touchedScopes.todayRadar = true;
      touchedScopes.dashboard = true;
      touchedScopes.customers = true;
      touchedScopes.reports = true;
      touchedScopes.employees = true;
      touchedScopes.sync = true;
      writeLocalReservationsState(ns, chRes, false);
      chRes.forEach(function (cr) {
        if (cr && cr.id && localDetailsByNs[ns] && localDetailsByNs[ns][cr.id]) {
          localDetailsByNs[ns][cr.id] = Object.assign({}, localDetailsByNs[ns][cr.id], {
            reservation: cr,
            cachedAt: Date.now()
          });
          if (root.RGIdbCache) {
            root.RGIdbCache.upsertReservationDetail(ns, localDetailsByNs[ns][cr.id]).catch(function () {});
          }
        }
      });
      if (core && core.mergeDeltaRecords) {
        patchCachedScopes(['reservations'], function (data, actName, entryKey) {
          if (actName === 'getReservations' && Array.isArray(data.items)) {
            return patchReservationCachedQuery(data, entryKey, chRes, []);
          }
          if (actName === 'getReservationDetails' && data.reservation) {
            var m = chRes.find(function (x) { return x && x.id === data.reservation.id; });
            if (m) return Object.assign({}, data, { reservation: Object.assign({}, data.reservation, m) });
          }
          return undefined;
        });
      }
    }

    var chFu = Array.isArray(delta.changedFollowUps) ? delta.changedFollowUps : [];
    var delFuIds = Array.isArray(delta.deletedFollowUpIds) ? delta.deletedFollowUpIds : [];
    if (chFu.length > 0 || delFuIds.length > 0) {
      var delFuMap = {};
      delFuIds.forEach(function (id) { if (id) delFuMap[String(id)] = true; });
      touchedScopes.followUps = true;
      touchedScopes.dashboard = true;
      touchedScopes.todayRadar = true;
      touchedScopes.customers = true;
      if (localReservationsByNs[ns] && localReservationsByNs[ns].byId) {
        var fuResPatch = [];
        chFu.forEach(function (f) {
          if (f && f.reservationId && !delFuMap[String(f.id)] && localReservationsByNs[ns].byId[f.reservationId]) {
            fuResPatch.push(Object.assign({}, localReservationsByNs[ns].byId[f.reservationId], { isFollowed: true }));
          }
        });
        if (fuResPatch.length) writeLocalReservationsState(ns, fuResPatch, false);
      }
      if (localDetailsByNs[ns] && core && core.mergeDeltaRecords) {
        var fuByRes = {};
        chFu.forEach(function (f) {
          if (!f || !f.reservationId || delFuMap[String(f.id)]) return;
          if (!fuByRes[f.reservationId]) fuByRes[f.reservationId] = [];
          fuByRes[f.reservationId].push(f);
        });
        var touchedFuDetailIds = {};
        Object.keys(fuByRes).forEach(function (rid) {
          touchedFuDetailIds[rid] = true;
          var detEntry = localDetailsByNs[ns][rid];
          if (detEntry) {
            var cleanExisting = (Array.isArray(detEntry.followUps) ? detEntry.followUps : []).filter(function (f) {
              return f && String(f.id || '').indexOf('FU_OPT_') !== 0 && !delFuMap[String(f.id)];
            });
            detEntry.followUps = core.mergeDeltaRecords(cleanExisting, fuByRes[rid], 'id');
            detEntry.cachedAt = Date.now();
            if (root.RGIdbCache) {
              root.RGIdbCache.upsertReservationDetail(ns, detEntry).catch(function () {});
            }
          }
        });
        if (delFuIds.length > 0) {
          Object.keys(localDetailsByNs[ns]).forEach(function (rid) {
            var detEntry = localDetailsByNs[ns][rid];
            if (!detEntry || !Array.isArray(detEntry.followUps)) return;
            var hadRemoved = detEntry.followUps.some(function (f) { return f && delFuMap[String(f.id)]; });
            if (!hadRemoved) return;
            detEntry.followUps = detEntry.followUps.filter(function (f) { return f && !delFuMap[String(f.id)]; });
            detEntry.cachedAt = Date.now();
            if (!touchedFuDetailIds[rid] && root.RGIdbCache) {
              root.RGIdbCache.upsertReservationDetail(ns, detEntry).catch(function () {});
            }
          });
        }
      }
      if (core && core.mergeDeltaRecords) {
        patchCachedScopes(['followUps', 'reservations'], function (data, actName, entryKey) {
          if (actName === 'getTeamFollowUps' && Array.isArray(data.items)) {
            return patchFollowUpCachedQuery(data, entryKey, chFu, [], delFuIds);
          }
          if (actName === 'getMyFollowUps' && Array.isArray(data.items)) {
            var nextMyItems = chFu.length > 0 ? core.mergeDeltaRecords(data.items, chFu, 'id') : data.items.slice();
            if (delFuIds.length > 0) nextMyItems = nextMyItems.filter(function (f) { return f && !delFuMap[String(f.id)]; });
            return Object.assign({}, data, { items: nextMyItems });
          }
          if (actName === 'getMyFollowUps' && Array.isArray(data.followUps)) {
            var curActUser = (root.RGAuth && root.RGAuth.getUser) ? root.RGAuth.getUser() : null;
            var curActEmpId = curActUser && curActUser.id ? String(curActUser.id) : '';
            var ownFuChanges = curActEmpId
              ? chFu.filter(function (f) { return f && String(f.employeeId) === curActEmpId && !delFuMap[String(f.id)]; })
              : chFu.filter(function (f) { return f && !delFuMap[String(f.id)]; });
            var existingMyFus = data.followUps.filter(function (f) { return f && !delFuMap[String(f.id)]; });
            var nextMyMentions = Array.isArray(data.mentionFollowUps)
              ? data.mentionFollowUps.filter(function (f) { return f && !delFuMap[String(f.id)]; })
              : data.mentionFollowUps;
            if (ownFuChanges.length > 0 || delFuIds.length > 0) {
              return Object.assign({}, data, {
                followUps: ownFuChanges.length > 0 ? core.mergeDeltaRecords(existingMyFus, ownFuChanges, 'id') : existingMyFus,
                mentionFollowUps: nextMyMentions
              });
            }
          }
          if (actName === 'getReservationDetails' && data.reservation && data.reservation.id) {
            var resFus = chFu.filter(function (f) { return f && f.reservationId === data.reservation.id && !delFuMap[String(f.id)]; });
            var existingFus = Array.isArray(data.followUps) ? data.followUps : [];
            var removedSomeFu = existingFus.some(function (f) { return f && delFuMap[String(f.id)]; });
            if (resFus.length > 0 || removedSomeFu) {
              var cleanedFus = existingFus.filter(function (f) {
                return f && String(f.id || '').indexOf('FU_OPT_') !== 0 && !delFuMap[String(f.id)];
              });
              return Object.assign({}, data, {
                followUps: resFus.length > 0 ? core.mergeDeltaRecords(cleanedFus, resFus, 'id') : cleanedFus
              });
            }
          }
          return undefined;
        });
      }
    }

    var chPrb = Array.isArray(delta.changedProblems) ? delta.changedProblems : [];
    var delPrbIds = Array.isArray(delta.deletedProblemIds) ? delta.deletedProblemIds : [];
    if (chPrb.length > 0 || delPrbIds.length > 0) {
      var delPrbMap = {};
      delPrbIds.forEach(function (id) { if (id) delPrbMap[String(id)] = true; });
      touchedScopes.problems = true;
      touchedScopes.dashboard = true;
      touchedScopes.customers = true;
      touchedScopes.reports = true;
      if (delPrbIds.length > 0) {
        touchedScopes.todayRadar = true;
        touchedScopes.notifications = true;
      }
      if (localReservationsByNs[ns] && localReservationsByNs[ns].byId) {
        var prbResPatch = [];
        chPrb.forEach(function (p) {
          if (p && p.reservationId && !delPrbMap[String(p.id)] && localReservationsByNs[ns].byId[p.reservationId]) {
            prbResPatch.push(Object.assign({}, localReservationsByNs[ns].byId[p.reservationId], { hasProblem: true }));
          }
        });
        if (prbResPatch.length) writeLocalReservationsState(ns, prbResPatch, false);
      }
      if (localDetailsByNs[ns] && core && core.mergeDeltaRecords) {
        var prbByRes = {};
        chPrb.forEach(function (p) {
          if (!p || !p.reservationId || delPrbMap[String(p.id)]) return;
          if (!prbByRes[p.reservationId]) prbByRes[p.reservationId] = [];
          prbByRes[p.reservationId].push(p);
        });
        var touchedDetailIds = {};
        Object.keys(prbByRes).forEach(function (rid) {
          touchedDetailIds[rid] = true;
          var detEntry = localDetailsByNs[ns][rid];
          if (detEntry) {
            var cleanExistingPrb = (Array.isArray(detEntry.problems) ? detEntry.problems : []).filter(function (p) {
              return p && String(p.id || '').indexOf('PRB_OPT_') !== 0 && !delPrbMap[String(p.id)];
            });
            detEntry.problems = core.mergeDeltaRecords(cleanExistingPrb, prbByRes[rid], 'id');
            detEntry.cachedAt = Date.now();
            if (root.RGIdbCache) {
              root.RGIdbCache.upsertReservationDetail(ns, detEntry).catch(function () {});
            }
          }
        });
        if (delPrbIds.length > 0) {
          Object.keys(localDetailsByNs[ns]).forEach(function (rid) {
            var detEntry = localDetailsByNs[ns][rid];
            if (!detEntry || !Array.isArray(detEntry.problems)) return;
            var hadRemoved = detEntry.problems.some(function (p) { return p && delPrbMap[String(p.id)]; });
            if (!hadRemoved) return;
            detEntry.problems = detEntry.problems.filter(function (p) { return p && !delPrbMap[String(p.id)]; });
            if (Array.isArray(detEntry.problemUpdates)) {
              detEntry.problemUpdates = detEntry.problemUpdates.filter(function (u) { return u && !delPrbMap[String(u.problemId)]; });
            }
            if (detEntry.reservation) {
              detEntry.reservation = Object.assign({}, detEntry.reservation, {
                hasProblem: detEntry.problems.some(function (p) { return !core.isProblemClosedStatus(p.status); })
              });
            }
            detEntry.cachedAt = Date.now();
            if (!touchedDetailIds[rid] && root.RGIdbCache) {
              root.RGIdbCache.upsertReservationDetail(ns, detEntry).catch(function () {});
            }
          });
        }
      }
      if (core && core.mergeDeltaRecords) {
        patchCachedScopes(['problems', 'reservations'], function (data, actName, entryKey) {
          if (actName === 'getProblems' && Array.isArray(data.items)) {
            return patchProblemCachedQuery(data, entryKey, chPrb, [], delPrbIds);
          }
          if (actName === 'getProblemDetails' && data.problem) {
            if (delPrbMap[String(data.problem.id)]) {
              return { __rgDeleteCacheEntry: true };
            }
            var mp = chPrb.find(function (x) { return x && x.id === data.problem.id; });
            if (mp) return Object.assign({}, data, { problem: Object.assign({}, data.problem, mp) });
          }
          if (actName === 'getReservationDetails' && data.reservation && data.reservation.id) {
            var resPrbs = chPrb.filter(function (p) { return p && p.reservationId === data.reservation.id && !delPrbMap[String(p.id)]; });
            var existingPrbs = Array.isArray(data.problems) ? data.problems : [];
            var removedSome = existingPrbs.some(function (p) { return p && delPrbMap[String(p.id)]; });
            if (resPrbs.length > 0 || removedSome) {
              var cleanedPrbs = existingPrbs.filter(function (p) {
                return p && String(p.id || '').indexOf('PRB_OPT_') !== 0 && !delPrbMap[String(p.id)];
              });
              var mergedResPrbs = resPrbs.length > 0 ? core.mergeDeltaRecords(cleanedPrbs, resPrbs, 'id') : cleanedPrbs;
              return Object.assign({}, data, {
                problems: mergedResPrbs,
                problemUpdates: Array.isArray(data.problemUpdates)
                  ? data.problemUpdates.filter(function (u) { return u && !delPrbMap[String(u.problemId)]; })
                  : data.problemUpdates,
                reservation: Object.assign({}, data.reservation, {
                  hasProblem: mergedResPrbs.some(function (p) { return !core.isProblemClosedStatus(p.status); })
                })
              });
            }
          }
          return undefined;
        });
      }
    }

    var chEmp = Array.isArray(delta.changedEmployees) ? delta.changedEmployees : [];
    var delEmpIds = Array.isArray(delta.deletedEmployeeIds) ? delta.deletedEmployeeIds : [];
    if (chEmp.length > 0 || delEmpIds.length > 0) {
      touchedScopes.employees = true;
      var delEmpMap = {};
      delEmpIds.forEach(function (id) { if (id) delEmpMap[String(id)] = true; });
      if (core && core.mergeDeltaRecords) {
        patchCachedScopes(['employees'], function (data, actName) {
          if (actName === 'getEmployees' && Array.isArray(data.items)) {
            var nextItems = chEmp.length > 0 ? core.mergeDeltaRecords(data.items, chEmp, 'id') : data.items.slice();
            if (delEmpIds.length > 0) {
              nextItems = nextItems.filter(function (emp) { return emp && !delEmpMap[String(emp.id)]; });
            }
            return Object.assign({}, data, { items: nextItems });
          }
          return undefined;
        });
      }
    }

    var delNtfIds = Array.isArray(delta.deletedNotificationIds) ? delta.deletedNotificationIds : [];
    var delAllNtfBefore = delta.deletedAllNotificationsBefore || '';
    if (delNtfIds.length > 0 || delAllNtfBefore) {
      recordNotifTombstones(ns, delNtfIds, delAllNtfBefore, { confirmed: true });
      touchedScopes.notifications = true;
    }

    var notifStDelta = getNotifMutationState(ns);
    if (!delta._staleNotificationsSkipped && notifStDelta.inFlightCount === 0 && delta.notifications && Array.isArray(delta.notifications.items)) {
      touchedScopes.notifications = true;
      primeCache('getNotifications', {}, sanitizeNotificationsForNs(ns, delta.notifications));
    } else if (delNtfIds.length > 0 || delAllNtfBefore) {
      patchCachedScopes(['notifications'], function (data, actName) {
        if (actName !== 'getNotifications' || !Array.isArray(data.items)) return undefined;
        return sanitizeNotificationsForNs(ns, data);
      });
      schedulePersistApiCache(true);
    }

    if (Array.isArray(delta.announcements)) {
      touchedScopes.announcements = true;
      patchCachedScopes(['announcements'], function (data) {
        return Object.assign({}, data, { activeItems: delta.announcements });
      });
    }

    if (Array.isArray(delta.deletedAnnouncementIds) && delta.deletedAnnouncementIds.length > 0) {
      touchedScopes.announcements = true;
      extraInvalidates.push('announcements');
    }

    if (delta.changedDelegations || delta.changedRoles) {
      touchedScopes.employees = true;
      extraInvalidates.push('employees');
    }
    if (delta.changedSettings) {
      touchedScopes.settings = true;
      touchedScopes.dashboard = true;
      touchedScopes.sync = true;
      extraInvalidates.push('settings', 'dashboard', 'employees', 'sync');
    }
    if (delta.syncStatusChanged || delta.syncWorkerState) {
      touchedScopes.sync = true;
      extraInvalidates.push('sync');
    }

    var delResIds = Array.isArray(delta.deletedReservationIds) ? delta.deletedReservationIds : [];
    if (delResIds.length > 0) {
      var delResMap = {};
      delResIds.forEach(function (id) { if (id) delResMap[String(id)] = true; });
      touchedScopes.reservations = true;
      touchedScopes.todayRadar = true;
      touchedScopes.followUps = true;
      touchedScopes.problems = true;
      touchedScopes.dashboard = true;
      touchedScopes.reports = true;
      if (localReservationsByNs[ns] && Array.isArray(localReservationsByNs[ns].list)) {
        var remainingRes = localReservationsByNs[ns].list.filter(function (r) { return r && !delResMap[String(r.id)]; });
        setLocalReservationsState(ns, remainingRes, true);
      }
      delResIds.forEach(function (did) {
        if (localDetailsByNs[ns]) delete localDetailsByNs[ns][did];
      });
      patchCachedScopes(['reservations', 'todayRadar', 'followUps', 'problems'], function (data, actName, entryKey) {
        if (actName === 'getReservations' && Array.isArray(data.items)) {
          return patchReservationCachedQuery(data, entryKey, [], delResIds);
        }
        if (actName === 'getTodayAndRadar' && Array.isArray(data.items)) {
          return Object.assign({}, data, { items: data.items.filter(function (r) { return r && !delResMap[String(r.id)]; }) });
        }
        if (actName === 'getTeamFollowUps' && Array.isArray(data.items)) {
          return Object.assign({}, data, { items: data.items.filter(function (f) { return f && !delResMap[String(f.reservationId)]; }) });
        }
        if (actName === 'getMyFollowUps' && Array.isArray(data.assignedReservations)) {
          return Object.assign({}, data, { assignedReservations: data.assignedReservations.filter(function (r) { return r && !delResMap[String(r.id)]; }) });
        }
        if (actName === 'getProblems' && Array.isArray(data.items)) {
          return patchProblemCachedQuery(data, entryKey, [], delResIds);
        }
        return undefined;
      });
    }

    var chCust = Array.isArray(delta.changedCustomers) ? delta.changedCustomers : [];
    if (chCust.length > 0) {
      touchedScopes.customers = true;
      customersDirtyByNs[ns] = true;
      if (localCustomersByNs[ns] && core && core.mergeDeltaRecords) {
        localCustomersByNs[ns].list = core.mergeDeltaRecords(localCustomersByNs[ns].list || [], chCust, 'id');
      }
      if (core && core.mergeDeltaRecords) {
        patchCachedScopes(['customers'], function (data, actName) {
          if (actName === 'getCustomers' && Array.isArray(data.items)) {
            return Object.assign({}, data, { items: core.mergeDeltaRecords(data.items, chCust, 'id') });
          }
          if (actName === 'getCustomerDetails' && data.customer && data.customer.id) {
            var matchedC = chCust.find(function (c) { return c && c.id === data.customer.id; });
            if (matchedC) return Object.assign({}, data, { customer: Object.assign({}, data.customer, matchedC) });
          }
          return undefined;
        });
      }
      extraInvalidates.push('customers');
    }

    var chCustNotes = Array.isArray(delta.changedCustomerNotes) ? delta.changedCustomerNotes : [];
    if (chCustNotes.length > 0) {
      touchedScopes.customers = true;
      extraInvalidates.push('customers', 'reservations', 'problems');
      if (core && core.mergeDeltaRecords) {
        patchCachedScopes(['customers', 'reservations'], function (data, actName) {
          if (actName === 'getCustomerDetails' && data.customer && data.customer.id) {
            var notesForCust = chCustNotes.filter(function (n) { return n && n.customerId === data.customer.id; });
            if (notesForCust.length > 0) {
              return Object.assign({}, data, { notes: core.mergeDeltaRecords(data.notes || [], notesForCust, 'id') });
            }
          }
          return undefined;
        });
      }
    }

    var chFuHist = Array.isArray(delta.changedFollowUpHistory) ? delta.changedFollowUpHistory : [];
    if (chFuHist.length > 0) {
      touchedScopes.followUps = true;
      touchedScopes.reservations = true;
      extraInvalidates.push('followUps', 'reservations');
      if (localDetailsByNs[ns] && core && core.mergeDeltaRecords) {
        chFuHist.forEach(function (fh) {
          if (fh && fh.reservationId && localDetailsByNs[ns][fh.reservationId]) {
            var det = localDetailsByNs[ns][fh.reservationId];
            det.followUpHistory = core.mergeDeltaRecords(det.followUpHistory || [], [fh], 'id');
          }
        });
      }
    }

    var chPrbUpd = Array.isArray(delta.changedProblemUpdates) ? delta.changedProblemUpdates : [];
    if (chPrbUpd.length > 0) {
      touchedScopes.problems = true;
      extraInvalidates.push('problems', 'reservations');
      if (core && core.mergeDeltaRecords) {
        patchCachedScopes(['problems'], function (data, actName) {
          if (actName === 'getProblemDetails' && data.problem && data.problem.id) {
            var ups = chPrbUpd.filter(function (u) { return u && u.problemId === data.problem.id; });
            if (ups.length > 0) {
              return Object.assign({}, data, { updates: core.mergeDeltaRecords(data.updates || [], ups, 'id') });
            }
          }
          return undefined;
        });
      }
    }

    var chExts = Array.isArray(delta.changedExtensions) ? delta.changedExtensions : [];
    if (chExts.length > 0) {
      touchedScopes.reservations = true;
      touchedScopes.dashboard = true;
      extraInvalidates.push('reservations', 'dashboard', 'reports');
      if (localDetailsByNs[ns] && core && core.mergeDeltaRecords) {
        chExts.forEach(function (ex) {
          if (ex && ex.reservationId && localDetailsByNs[ns][ex.reservationId]) {
            var det = localDetailsByNs[ns][ex.reservationId];
            det.extensions = core.mergeDeltaRecords(det.extensions || [], [ex], 'id');
          }
        });
      }
    }

    var chActivity = Array.isArray(delta.changedActivityLogs) ? delta.changedActivityLogs : [];
    if (chActivity.length > 0) {
      touchedScopes.activity = true;
      extraInvalidates.push('activity');
    }

    if (delta.hasMoreReservations) extraInvalidates.push('reservations', 'todayRadar');
    if (delta.hasMoreFollowUps) extraInvalidates.push('followUps');
    if (delta.hasMoreProblems) extraInvalidates.push('problems');

    var invalidateList = extraInvalidates.slice();
    if (touchedScopes.dashboard) invalidateList.push('dashboard');
    if (touchedScopes.todayRadar) invalidateList.push('todayRadar');
    if (touchedScopes.customers) invalidateList.push('customers');
    if (touchedScopes.reports) invalidateList.push('reports');
    if (invalidateList.length > 0) {
      var dedupInv = [];
      invalidateList.forEach(function (sc) { if (sc && dedupInv.indexOf(sc) === -1) dedupInv.push(sc); });
      if (delta.deletedAllReservationsBefore) {
        clearCache(dedupInv);
      } else {
        markScopesStale(dedupInv);
      }
    }

    if (typeof delta.latestSeq === 'number' && delta.latestSeq > 0) {
      setDeltaCursor(delta.latestSeq, ns);
    }

    lastDeltaSyncCountsByNs[ns] = {
      reservations: chRes.length,
      followUps: chFu.length,
      problems: chPrb.length,
      customers: chCust.length,
      customerNotes: chCustNotes.length,
      followUpHistory: chFuHist.length,
      problemUpdates: chPrbUpd.length,
      extensions: chExts.length,
      activityLogs: chActivity.length,
      events: Array.isArray(delta.events) ? delta.events.length : 0,
      latestSeq: Number(delta.latestSeq || getDeltaCursor(ns) || 0),
      at: Date.now()
    };

    if (delta.syncVersion && root.RGIdbCache && typeof root.RGIdbCache.recordServerSyncState === 'function') {
      root.RGIdbCache.recordServerSyncState(ns, {
        syncEpoch: 'v' + String(delta.syncVersion),
        lastSyncAt: delta.serverTime || new Date().toISOString()
      }).catch(function () {});
    }

    return { changedScopes: Object.keys(touchedScopes), latestSeq: getDeltaCursor(ns) };
  }

  var clientSpamStateByToken = {};
  var syncProgressSeq = 0;
  var mutationOutcomeSeq = 0;
  var lastMutationOutcome = null;
  var FOREGROUND_SYNC_ACTIONS = {
    syncRentalGate: true,
    pullReservations: true,
    resumeCurrentSync: true,
    syncKbCompaniesFromApi: true,
    retryFailedSyncRecords: true,
    syncLocalCache: true,
    applyUnifiedConnectionSetup: true,
    importReservationsFromExcel: true,
    deleteAllReservations: true,
    syncOfflineQueue: true
  };

  function getSpamStateForToken(token) {
    var tKey = token ? ('tok_' + String(token).slice(-24)) : 'anon';
    if (!clientSpamStateByToken[tKey]) {
      clientSpamStateByToken[tKey] = { timestamps: [], signatures: {} };
    }
    return clientSpamStateByToken[tKey];
  }

  function buildClientSpamSignature(action, payload, token) {
    var obj = (payload && typeof payload === 'object') ? payload : {};
    var clone = {};
    Object.keys(obj).sort().forEach(function (k) {
      if (k === 'clientRequestId' || k === 'expectedUpdatedAt' || k === 'nowMs' || k === '_keepOptimisticCache' || k === '_replayingOfflineQueue' || k === 'originTabId') return;
      clone[k] = obj[k];
    });
    var serialized = '';
    try { serialized = JSON.stringify(clone); } catch (_e) { serialized = ''; }
    var tokScope = token ? String(token).slice(-12) : 'anon';
    return tokScope + ':' + String(action || '').trim() + ':' + serialized.slice(0, 320);
  }

  function isTrackedSyncProcess(action, payload) {
    var clean = String(action || '').trim();
    if (!clean) return false;
    if (payload && (payload.silentRefresh || payload.backgroundSync)) return false;
    if (FOREGROUND_SYNC_ACTIONS[clean]) return true;
    return Boolean(payload && payload.showGlobalLoading === true);
  }

  function emitSyncProgress(phase, detail) {
    try {
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        window.dispatchEvent(new CustomEvent('rg:syncprogress', {
          detail: Object.assign({ phase: phase }, detail || {})
        }));
      }
    } catch (_eSync) {}
  }

  async function callApi(action, payload) {
    await probeBackendHealth();
    var backendUrl = getBackendApiUrl();
    var gasUrl = backendUrl ? '' : getGasUrl();
    var useServerGasFallback = Boolean(!backendUrl && !gasUrl && getConfiguredMode() === 'gas' && detectedBackendProxyAvailable && detectedEnvGasConfigured);
    var transportUrl = backendUrl || gasUrl || (useServerGasFallback ? 'vercel://gas-proxy' : '');
    var token = getToken();
    var core = root.RGCrmCore;
    var ns = getCacheNamespace();

    var reqPayload = payload && typeof payload === 'object' ? Object.assign({}, payload) : {};
    var isReplay = Boolean(reqPayload._replayingOfflineQueue);
    var alreadySpamChecked = Boolean(reqPayload._spamChecked);
    if (reqPayload._spamChecked !== undefined) delete reqPayload._spamChecked;
    var spamState = null;
    var spamSig = '';
    if (core && typeof core.evaluateSpamGuard === 'function' && !isReplay && !alreadySpamChecked) {
      var policyPre = (core.getApiCachePolicy) ? core.getApiCachePolicy(action) : { cacheable: false };
      if (!policyPre.cacheable) {
        spamState = getSpamStateForToken(token);
        spamSig = buildClientSpamSignature(action, reqPayload, token);
        var spamRes = core.evaluateSpamGuard(spamState, action, spamSig, {
          duplicateWindowMs: 1200,
          burstWindowMs: 10000,
          maxBurst: 25
        });
        if (!spamRes.allowed) {
          return {
            success: false,
            spamBlocked: true,
            waitMs: spamRes.waitMs || 1200,
            message: spamRes.message || 'تم إرسال نفس العملية قبل لحظات، تم منع التكرار التلقائي.',
            data: null,
            error: spamRes.reason || 'DUPLICATE_SUBMISSION'
          };
        }
      }
    }
    if (!reqPayload.clientRequestId && !(core && core.SPAM_GUARD_EXEMPT_ACTIONS && core.SPAM_GUARD_EXEMPT_ACTIONS[action])) {
      reqPayload.clientRequestId = generateClientRequestId(action);
    }
    var policy = (core && core.getApiCachePolicy) ? core.getApiCachePolicy(action) : { cacheable: false, ttlMs: 0, scope: '' };
    if (!policy.cacheable && !reqPayload.originTabId && root.__RG_TAB_ID__) {
      reqPayload.originTabId = String(root.__RG_TAB_ID__);
    }
    payload = reqPayload;
    var isSilentRefresh = Boolean(payload && payload.silentRefresh);
    var isForceRefresh = Boolean(payload && payload.forceRefresh);
    var abortKey = payload && payload.abortKey ? String(payload.abortKey).trim() : '';
    var skipCache = Boolean((payload && (isForceRefresh || payload.logExport)) || isSilentRefresh);
    var shouldWriteCache = Boolean(policy.cacheable && !(payload && payload.logExport));
    var cacheKey = (policy.cacheable && core && core.buildApiCacheKey)
      ? core.buildApiCacheKey(transportUrl, token, action, payload)
      : '';

    // Instant local IndexedDB query path for reservations & today/radar filtering/sorting/pagination
    if ((action === 'getReservations' || action === 'getTodayAndRadar') && !skipCache) {
      var activeUser = root.RGAuth && root.RGAuth.getUser ? root.RGAuth.getUser() : null;
      var fastUserCtx = activeUser ? {
        employeeId: activeUser.id,
        role: activeUser.role,
        user: activeUser,
        allowAgentViewAll: !(localMetaByNs[ns] && localMetaByNs[ns].allowAgentViewAll === false)
      } : null;
      if (action === 'getReservations') {
        var fastLocalRes = queryLocalReservationsFast(payload, fastUserCtx);
        if (fastLocalRes) {
          return fastLocalRes.response;
        }
      } else if (action === 'getTodayAndRadar') {
        var fastTodayRadar = queryLocalTodayAndRadarFast(payload, fastUserCtx);
        if (fastTodayRadar) {
          return fastTodayRadar.response;
        }
      }
    }

    // Coalesce identical cacheable in-flight requests even if abortKey is provided with identical params
    if (policy.cacheable && !isForceRefresh && cacheKey && inFlightRequests[cacheKey]) {
      var existingCtrl = abortKey ? activeAbortControllers[abortKey] : null;
      if (!abortKey || !existingCtrl || existingCtrl.cacheKey === cacheKey) {
        return inFlightRequests[cacheKey];
      }
    }

    var callerController = null;
    var myAbortSeq = 0;
    if (abortKey && typeof AbortController !== 'undefined') {
      if (activeAbortControllers[abortKey]) {
        try { activeAbortControllers[abortKey].controller.abort(); } catch (_eAbort) {}
      }
      callerController = new AbortController();
      myAbortSeq = ++abortRequestSeq;
      activeAbortControllers[abortKey] = { controller: callerController, seq: myAbortSeq, cacheKey: cacheKey };
    }

    var startNetworkOrSandbox = function () {
      var promise = executeCall().finally(function () {
        if (cacheKey) delete inFlightRequests[cacheKey];
        if (abortKey && activeAbortControllers[abortKey] && activeAbortControllers[abortKey].seq === myAbortSeq) {
          delete activeAbortControllers[abortKey];
        }
      });
      if (cacheKey) {
        inFlightRequests[cacheKey] = promise;
      }
      return promise;
    };

    if (policy.cacheable && !skipCache && cacheKey && apiResponseCache[cacheKey]) {
      var cachedEntry = apiResponseCache[cacheKey];
      var nowTs = Date.now();
      var isPageValidated = !transportUrl || Boolean(revalidatedInPage[cacheKey]);
      var forceFreshNotifReload = Boolean(transportUrl && action === 'getNotifications' && !isPageValidated);
      if (isPageValidated && nowTs < cachedEntry.expiresAt) {
        return cachedEntry.response;
      }
      if (!forceFreshNotifReload && (isPageValidated || cachedEntry.swrValidInPage) && nowTs < (cachedEntry.staleUntil || 0)) {
        if (!inFlightRequests[cacheKey]) {
          startNetworkOrSandbox().catch(function () {});
        }
        return cachedEntry.response;
      }
      if (nowTs >= (cachedEntry.staleUntil || 0)) {
        delete apiResponseCache[cacheKey];
      }
    }

    var mutLockKey = (!policy.cacheable && core && core.buildMutationLockKey)
      ? core.buildMutationLockKey(action, payload)
      : (!policy.cacheable ? String(action || '') : '');

    if (!policy.cacheable && mutLockKey && inFlightMutations[mutLockKey]) {
      return inFlightMutations[mutLockKey];
    }

    var OFFLINE_QUEUEABLE = {
      addFollowUp: 'إضافة متابعة',
      updateFollowUp: 'تعديل متابعة',
      quickUpdateReservationStatus: 'تحديث حالة حجز',
      recordNoAnswerFollowUp: 'تسجيل محاولة اتصال',
      saveReservationPinnedNote: 'حفظ ملاحظة المشرف',
      updateProblem: 'تحديث مشكلة'
    };

    function isOfflineNow() {
      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
        if (typeof localStorage !== 'undefined' && localStorage.getItem('rg_crm_force_offline') === '1') return true;
      } catch (_e) {}
      return false;
    }

    async function enqueueAndApplyOffline(errReason) {
      var actUser = (root.RGAuth && root.RGAuth.getUser && root.RGAuth.getUser()) || { id: '', name: 'الموظف' };
      try {
        applyOptimisticMutation(action, payload, actUser);
      } catch (_optErr) {}
      var queuedItem = null;
      if (root.RGIdbCache && typeof root.RGIdbCache.enqueueOfflineAction === 'function') {
        queuedItem = await root.RGIdbCache.enqueueOfflineAction({
          ns: ns,
          action: action,
          payload: Object.assign({}, payload || {}, { _keepOptimisticCache: true }),
          label: OFFLINE_QUEUEABLE[action] || action,
          createdAt: Date.now()
        });
      }
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('rg:offlinequeuechange', {
          detail: { reason: errReason || 'offline', item: queuedItem }
        }));
      }
      var updatedRes = (localReservationsByNs[ns] && payload && payload.reservationId && localReservationsByNs[ns].byId[payload.reservationId]) || null;
      return {
        success: true,
        queuedOffline: true,
        message: 'تم حفظ الإجراء محلياً في قائمة الانتظار وسيُرفع تلقائياً فور عودة الاتصال.',
        data: { queuedOffline: true, reservation: updatedRes, offlineItem: queuedItem },
        error: null
      };
    }

    function isCallerAborted() {
      return Boolean(callerController && callerController.signal && callerController.signal.aborted);
    }

    function isRetryableReadFailure(resObj, hadNetworkFailure) {
      if (!policy.cacheable || isCallerAborted()) return false;
      if (hadNetworkFailure) return true;
      if (!resObj || resObj.success) return false;
      var errCode = String(resObj.error || '').toUpperCase();
      return errCode === 'GATEWAY_ERROR' || errCode === 'TIMEOUT' || errCode === 'EMPTY_RESPONSE' ||
        errCode === 'HTTP_429' || errCode === 'HTTP_502' || errCode === 'HTTP_503' || errCode === 'HTTP_504';
    }

    function waitRetryJitter(attemptIdx) {
      var base = attemptIdx === 0 ? 180 : 480;
      var jitter = Math.floor(Math.random() * 140);
      return new Promise(function (resolve) { setTimeout(resolve, base + jitter); });
    }

    var isForegroundSync = isTrackedSyncProcess(action, payload);
    var syncReqId = isForegroundSync ? ('SYNC_' + (++syncProgressSeq) + '_' + Date.now()) : '';

    async function executeCall() {
      if (!isForegroundSync) {
        return runExecuteCall();
      }
      var syncOk = false;
      var syncOutData = null;
      var syncErrMsg = '';
      emitSyncProgress('start', {
        requestId: syncReqId,
        action: action,
        timestamp: Date.now()
      });
      try {
        var outRes = await runExecuteCall();
        syncOk = Boolean(outRes && outRes.success);
        syncOutData = outRes && outRes.data ? outRes.data : null;
        if (!syncOk && outRes) {
          syncErrMsg = String(outRes.message || outRes.error || '');
        }
        return outRes;
      } catch (execErr) {
        syncErrMsg = String(execErr && execErr.message ? execErr.message : execErr || '');
        throw execErr;
      } finally {
        emitSyncProgress('end', {
          requestId: syncReqId,
          action: action,
          timestamp: Date.now(),
          success: syncOk,
          result: syncOutData,
          errorMessage: syncErrMsg
        });
      }
    }

    var callNotifSt = getNotifMutationState(ns);
    var callStartNotifEpoch = callNotifSt.epoch;

    async function runExecuteCall() {
      if (isCallerAborted()) {
        return { success: false, aborted: true, message: '', data: null, error: 'ABORTED' };
      }
      if (OFFLINE_QUEUEABLE[action] && isOfflineNow() && !(payload && payload._replayingOfflineQueue)) {
        return enqueueAndApplyOffline('offline');
      }
      var isNotifMutAction = action === 'deleteNotification' || action === 'markNotificationRead';
      if (isNotifMutAction) callNotifSt.inFlightCount += 1;
      try {
      var parsed = null;
      var networkFailed = false;
      var maxAttempts = (policy.cacheable && transportUrl) ? 3 : 1;

      for (var attempt = 0; attempt < maxAttempts; attempt++) {
        if (isCallerAborted()) {
          return { success: false, aborted: true, message: '', data: null, error: 'ABORTED' };
        }
        parsed = null;
        networkFailed = false;

        if (!transportUrl) {
          var sbT0 = Date.now();
          parsed = sandboxExecute(action, token, payload);
          if (
            action !== 'getDeveloperControlCenter' &&
            action !== 'getApiRequestMonitor' &&
            action !== 'getNotifications' &&
            action !== 'heartbeat'
          ) {
            try {
              var sbDbLog = loadSandboxDb();
              if (!Array.isArray(sbDbLog.apiRequestLogs)) sbDbLog.apiRequestLogs = [];
              sbDbLog.apiRequestLogs.unshift({
                id: 'REQ_SB_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
                direction: 'inbound',
                method: 'POST',
                endpoint: '/api/crm?action=' + action,
                action: action,
                statusCode: (parsed && parsed.success) ? 200 : 400,
                latencyMs: Math.max(2, Date.now() - sbT0),
                requestId: 'req_sb_' + Math.random().toString(36).slice(2, 9),
                correlationId: '',
                errorMessage: (parsed && !parsed.success) ? String(parsed.message || '') : '',
                createdAt: new Date().toISOString()
              });
              if (sbDbLog.apiRequestLogs.length > 90) sbDbLog.apiRequestLogs.length = 90;
              saveSandboxDb(sbDbLog);
            } catch (_eLogReq) {}
          }
        } else if (backendUrl) {
          var bTimeoutId = null;
          var bTimedOut = false;
          var onCallerAbortB = null;
          try {
            var bPayload = (core && core.compactGasPayload) ? core.compactGasPayload(payload) : (payload || {});
            var bOpts = {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              cache: 'no-store',
              body: JSON.stringify({ action: action, token: token || '', payload: bPayload })
            };
            if (typeof AbortController !== 'undefined') {
              var bController = new AbortController();
              var bTimeoutMs = (core && core.getGasActionTimeoutMs) ? core.getGasActionTimeoutMs(action) : 35000;
              bOpts.signal = bController.signal;
              if (callerController) {
                onCallerAbortB = function () { try { bController.abort(); } catch (_e) {} };
                if (callerController.signal.aborted) onCallerAbortB();
                else callerController.signal.addEventListener('abort', onCallerAbortB, { once: true });
              }
              bTimeoutId = setTimeout(function () {
                bTimedOut = true;
                try { bController.abort(); } catch (e) {}
              }, bTimeoutMs);
            }
            var bResponse = await fetch(backendUrl, bOpts);
            if (bResponse) {
              detectVersionHeader(bResponse);
              notifyNetworkState(true, 'api_ok', action);
            }
            var bContentType = bResponse.headers && bResponse.headers.get ? (bResponse.headers.get('content-type') || '') : '';
            var bText = await bResponse.text();
            if (bTimeoutId) clearTimeout(bTimeoutId);
            if (callerController && onCallerAbortB) callerController.signal.removeEventListener('abort', onCallerAbortB);
            parsed = (core && core.parseBackendResponseText)
              ? core.parseBackendResponseText(bText, bResponse.status, bContentType)
              : (bText ? JSON.parse(bText) : { success: false, message: 'استجابة فارغة من خادم قاعدة البيانات السحابية.', data: null, error: 'EMPTY_RESPONSE' });
            if ((action === 'pullReservations' || action === 'syncRentalGate' || action === 'testConnection' || action === 'getSyncStatus') && typeof console !== 'undefined' && typeof console.info === 'function') {
              var bRawJson = null;
              try { bRawJson = bText ? JSON.parse(bText) : null; } catch (bJsonErr) { bRawJson = { _parseError: String(bJsonErr && bJsonErr.message ? bJsonErr.message : bJsonErr) }; }
              var bRawData = bRawJson && typeof bRawJson === 'object' ? bRawJson.data : null;
              console.info('[RGApi:SyncBackendDiag]', {
                action: action,
                endpoint: backendUrl,
                status: bResponse.status,
                statusText: bResponse.statusText,
                ok: bResponse.ok,
                contentType: bContentType,
                rawTextLength: bText ? bText.length : 0,
                rawTopLevelKeys: bRawJson && typeof bRawJson === 'object' ? Object.keys(bRawJson) : typeof bRawJson,
                rawDataKeys: bRawData && typeof bRawData === 'object' ? Object.keys(bRawData) : typeof bRawData,
                rawDataStructure: bRawData || bRawJson,
                parsedSuccess: Boolean(parsed && parsed.success),
                parsedError: parsed && parsed.error ? parsed.error : null
              });
            }
            if (!parsed.success && String(parsed.error || '').indexOf('UNAUTHORIZED') === 0) {
              setToken('');
              document.dispatchEvent(new CustomEvent('rg:unauthorized'));
            }
          } catch (bErr) {
            if (bTimeoutId) clearTimeout(bTimeoutId);
            if (callerController && onCallerAbortB) callerController.signal.removeEventListener('abort', onCallerAbortB);
            if (isCallerAborted()) {
              return { success: false, aborted: true, message: '', data: null, error: 'ABORTED' };
            }
            var isBAbort = bTimedOut || (bErr && (bErr.name === 'AbortError' || String(bErr.message || '').indexOf('abort') !== -1));
            networkFailed = true;
            notifyNetworkState(false, isBAbort ? 'timeout' : 'network_error', action);
            parsed = {
              success: false,
              message: isBAbort
                ? 'انتهت مهلة الاتصال بخادم قاعدة البيانات السحابية. يرجى المحاولة مرة أخرى.'
                : ('تعذر الاتصال بخادم قاعدة البيانات السحابية: ' + (bErr.message || bErr)),
              data: null,
              error: isBAbort ? 'TIMEOUT' : (bErr.message || 'NETWORK_ERROR')
            };
          }
        } else {
          if (gasUrl && core && core.validateGasUrl) {
            var check = core.validateGasUrl(gasUrl);
            if (!check.valid) {
              return {
                success: false,
                message: check.message,
                data: null,
                error: 'INVALID_GAS_URL'
              };
            }
          }

          var isGasSyncDiag = action === 'pullReservations' || action === 'syncRentalGate' || action === 'testConnection' || action === 'getSyncStatus';
          var timeoutId = null;
          var gasTimedOut = false;
          var onCallerAbortG = null;
          var cleanGasUrl = (gasUrl && core && core.validateGasUrl) ? core.validateGasUrl(gasUrl).normalized : (gasUrl || '');
          var compactPayload = (core && core.compactGasPayload) ? core.compactGasPayload(payload) : (payload || {});

          var tryGasProxyFallback = async function () {
            if (typeof callBackendSetupEndpoint !== 'function') return null;
            var proxyRes = await callBackendSetupEndpoint('gasProxy', {
              gasUrl: cleanGasUrl,
              action: action,
              token: token || '',
              payload: compactPayload
            });
            if (!proxyRes || proxyRes.staticHostOnly) return null;
            if (cleanGasUrl && (proxyRes.success || (proxyRes.error && proxyRes.error !== 'NETWORK_ERROR' && proxyRes.error !== 'BACKEND_NOT_FOUND'))) {
              gasServerProxyUrls[cleanGasUrl] = true;
            }
            return proxyRes;
          };

          try {
            if (detectedBackendProxyAvailable || !cleanGasUrl || gasServerProxyUrls[cleanGasUrl]) {
              var directProxyRes = await tryGasProxyFallback();
              if (directProxyRes) {
                parsed = directProxyRes;
              }
            }
            if (!parsed && !cleanGasUrl) {
              return {
                success: false,
                message: 'رابط Google Apps Script غير مضبوط على وسيط Vercel بعد.',
                data: null,
                error: 'MISSING_GAS_URL'
              };
            }
            if (!parsed) {
              var opts = (core && core.buildGasFetchOptions)
                ? core.buildGasFetchOptions(action, token, payload)
                : {
                    method: 'POST',
                    redirect: 'follow',
                    credentials: 'omit',
                    cache: 'no-store',
                    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                    body: JSON.stringify({ action: action, token: token, payload: compactPayload })
                  };
              if (opts && opts.keepalive) {
                opts = Object.assign({}, opts);
                delete opts.keepalive;
              }

              if (typeof AbortController !== 'undefined') {
                var controller = new AbortController();
                var timeoutMs = (core && core.getGasActionTimeoutMs) ? core.getGasActionTimeoutMs(action) : 35000;
                opts.signal = controller.signal;
                if (callerController) {
                  onCallerAbortG = function () { try { controller.abort(); } catch (_e) {} };
                  if (callerController.signal.aborted) onCallerAbortG();
                  else callerController.signal.addEventListener('abort', onCallerAbortG, { once: true });
                }
                timeoutId = setTimeout(function () {
                  gasTimedOut = true;
                  try { controller.abort(); } catch (e) {}
                }, timeoutMs);
              }

              var response = await fetch(cleanGasUrl, opts);
              var text = await response.text();
              if (timeoutId) clearTimeout(timeoutId);
              if (callerController && onCallerAbortG) callerController.signal.removeEventListener('abort', onCallerAbortG);
              parsed = (core && core.parseGasResponseText)
                ? core.parseGasResponseText(text, response.status)
                : JSON.parse(text);

              if (isGasSyncDiag && typeof console !== 'undefined' && typeof console.info === 'function') {
                var gasContentType = response.headers && response.headers.get ? (response.headers.get('content-type') || '') : '';
                var rawJsonStruct = null;
                try {
                  rawJsonStruct = text ? JSON.parse(text) : null;
                } catch (jsonDiagErr) {
                  rawJsonStruct = {
                    _parseError: jsonDiagErr && jsonDiagErr.message ? jsonDiagErr.message : String(jsonDiagErr)
                  };
                }
                var rawDataObj = rawJsonStruct && typeof rawJsonStruct === 'object' ? rawJsonStruct.data : null;
                console.info('[RGApi:GasSyncDiag]', {
                  action: action,
                  gasUrl: cleanGasUrl,
                  status: response.status,
                  statusText: response.statusText,
                  ok: response.ok,
                  redirected: Boolean(response.redirected),
                  finalUrl: response.url || '',
                  contentType: gasContentType,
                  rawTextLength: text ? text.length : 0,
                  rawTextPreview: text ? text.slice(0, 1200) : '',
                  rawTopLevelKeys: rawJsonStruct && typeof rawJsonStruct === 'object' ? Object.keys(rawJsonStruct) : typeof rawJsonStruct,
                  rawDataKeys: rawDataObj && typeof rawDataObj === 'object' ? Object.keys(rawDataObj) : typeof rawDataObj,
                  rawDataStructure: rawDataObj !== undefined && rawDataObj !== null ? rawDataObj : rawJsonStruct,
                  parsedSuccess: Boolean(parsed && parsed.success),
                  parsedError: parsed && parsed.error ? parsed.error : null,
                  parsedMessage: parsed && parsed.message ? parsed.message : ''
                });
              }
            }

            if (!parsed.success && String(parsed.error || '').indexOf('UNAUTHORIZED') === 0) {
              setToken('');
              document.dispatchEvent(new CustomEvent('rg:unauthorized'));
            }
          } catch (err) {
            if (timeoutId) clearTimeout(timeoutId);
            if (callerController && onCallerAbortG) callerController.signal.removeEventListener('abort', onCallerAbortG);
            if (isCallerAborted()) {
              return { success: false, aborted: true, message: '', data: null, error: 'ABORTED' };
            }
            var isAbort = gasTimedOut || (err && (err.name === 'AbortError' || String(err.message || '').indexOf('abort') !== -1));
            if (!isAbort) {
              var proxiedErrFallback = await tryGasProxyFallback();
              if (proxiedErrFallback) {
                parsed = proxiedErrFallback;
                if (!parsed.success && String(parsed.error || '').indexOf('UNAUTHORIZED') === 0) {
                  setToken('');
                  document.dispatchEvent(new CustomEvent('rg:unauthorized'));
                }
              }
            }
            if (!parsed) {
              if (isGasSyncDiag && typeof console !== 'undefined' && typeof console.error === 'function') {
                console.error('[RGApi:GasSyncDiag] Fetch error:', {
                  action: action,
                  gasUrl: cleanGasUrl,
                  errorName: err && err.name ? err.name : '',
                  errorMessage: err && err.message ? err.message : String(err)
                });
              }
              networkFailed = true;
              parsed = {
                success: false,
                message: isAbort
                  ? 'انتهت مهلة الاتصال بخادم Google Apps Script. يرجى المحاولة مرة أخرى.'
                  : ('تعذر الاتصال بخادم Google Apps Script. تأكد من صحة رابط /exec واتصالك بالإنترنت وصلاحيات النشر (Anyone): ' + (err.message || err)),
                data: null,
                error: isAbort ? 'TIMEOUT' : (err.message || 'NETWORK_ERROR')
              };
            }
          }
        }

        if (attempt + 1 < maxAttempts && isRetryableReadFailure(parsed, networkFailed)) {
          await waitRetryJitter(attempt);
          continue;
        }
        break;
      }

      if (isCallerAborted()) {
        return { success: false, aborted: true, message: '', data: null, error: 'ABORTED' };
      }

      if (networkFailed && OFFLINE_QUEUEABLE[action] && !(payload && payload._replayingOfflineQueue)) {
        return enqueueAndApplyOffline('network_error');
      }

      if (networkFailed && !skipCache && policy.cacheable && cacheKey && apiResponseCache[cacheKey]) {
        var offlineEntry = apiResponseCache[cacheKey];
        if (offlineEntry && offlineEntry.response && Date.now() < (offlineEntry.staleUntil || 0)) {
          return offlineEntry.response;
        }
      }

      if (parsed && parsed.success) {
        if (action === 'login' && parsed.data && parsed.data.token) {
          setToken(parsed.data.token);
        } else if (action === 'logout') {
          setToken('');
        }
        var postMutNs = getCacheNamespace();
        var postMutSt = getNotifMutationState(postMutNs);
        var staleNotifSnapshot = Boolean(postMutSt.inFlightCount > 0 || postMutSt.epoch !== callStartNotifEpoch);
        if (action === 'getNotifications' && parsed.data) {
          parsed = Object.assign({}, parsed, { data: sanitizeNotificationsForNs(postMutNs, parsed.data) });
        } else if (action === 'getDeltaSync' && parsed.data && parsed.data.notifications) {
          var nextDeltaNotifs = sanitizeNotificationsForNs(postMutNs, parsed.data.notifications);
          parsed = Object.assign({}, parsed, {
            data: Object.assign({}, parsed.data, {
              notifications: nextDeltaNotifs,
              _staleNotificationsSkipped: staleNotifSnapshot
            })
          });
        } else if (action === 'getAppBootstrap' && parsed.data && parsed.data.notifications) {
          parsed = Object.assign({}, parsed, {
            data: Object.assign({}, parsed.data, {
              notifications: sanitizeNotificationsForNs(postMutNs, parsed.data.notifications)
            })
          });
        }
        var pendingIdbOps = [];
        if (action === 'getDashboard' && parsed.data && parsed.data.kpis && root.RGIdbCache && typeof root.RGIdbCache.recordServerSyncState === 'function') {
          var dashSyncAt = (parsed.data.lastSync && parsed.data.lastSync.finishedAt) || (detectedServerSyncMeta && detectedServerSyncMeta.lastSyncAt) || '';
          pendingIdbOps.push(root.RGIdbCache.recordServerSyncState(ns, {
            syncEpoch: (detectedServerSyncMeta && detectedServerSyncMeta.syncEpoch) || '',
            reservationsCount: (detectedServerSyncMeta && detectedServerSyncMeta.reservationsCount !== undefined) ? detectedServerSyncMeta.reservationsCount : undefined,
            lastResUpdatedAt: (detectedServerSyncMeta && detectedServerSyncMeta.lastResUpdatedAt) || '',
            lastSyncAt: dashSyncAt
          }).catch(function () {}));
        } else if (action === 'getAppBootstrap' && parsed.data && parsed.data.dashboard && parsed.data.dashboard.kpis && root.RGIdbCache && typeof root.RGIdbCache.recordServerSyncState === 'function') {
          var bootSyncAt = (parsed.data.dashboard.lastSync && parsed.data.dashboard.lastSync.finishedAt) || (detectedServerSyncMeta && detectedServerSyncMeta.lastSyncAt) || '';
          pendingIdbOps.push(root.RGIdbCache.recordServerSyncState(ns, {
            syncEpoch: (detectedServerSyncMeta && detectedServerSyncMeta.syncEpoch) || '',
            reservationsCount: (detectedServerSyncMeta && detectedServerSyncMeta.reservationsCount !== undefined) ? detectedServerSyncMeta.reservationsCount : undefined,
            lastResUpdatedAt: (detectedServerSyncMeta && detectedServerSyncMeta.lastResUpdatedAt) || '',
            lastSyncAt: bootSyncAt
          }).catch(function () {}));
        } else if (action === 'getReservationDetails' && parsed.data && parsed.data.reservation) {
          setLocalDetailState(ns, parsed.data);
        } else if (action === 'getReservations' && parsed.data && Array.isArray(parsed.data.items) && parsed.data.items.length > 0) {
          pendingIdbOps.push(writeLocalReservationsState(ns, parsed.data.items, false).idbPromise);
        } else if ((action === 'pullReservations' || action === 'syncRentalGate' || action === 'retryFailedSyncRecords' || action === 'resumeCurrentSync' || action === 'reconcileSync') && parsed.data) {
          localReservationsFreshInPage[ns] = false;
          if (localMetaByNs[ns]) localMetaByNs[ns].allReservationsHydrated = false;
          if (Array.isArray(parsed.data.changedReservations) && parsed.data.changedReservations.length > 0) {
            pendingIdbOps.push(writeLocalReservationsState(ns, parsed.data.changedReservations, false, {
              allReservationsHydrated: false,
              lastSyncAt: parsed.data.finishedAt || new Date().toISOString()
            }).idbPromise);
            parsed.data.changedReservations.forEach(function (cr) {
              if (localDetailsByNs[ns] && localDetailsByNs[ns][cr.id]) {
                localDetailsByNs[ns][cr.id] = Object.assign({}, localDetailsByNs[ns][cr.id], {
                  reservation: cr,
                  cachedAt: Date.now()
                });
                if (root.RGIdbCache) pendingIdbOps.push(root.RGIdbCache.upsertReservationDetail(ns, localDetailsByNs[ns][cr.id]).catch(function () {}));
              }
            });
          } else if (root.RGIdbCache) {
            pendingIdbOps.push(root.RGIdbCache.upsertMeta(ns, Object.assign({}, localMetaByNs[ns] || {}, {
              allReservationsHydrated: false,
              lastSyncAt: parsed.data.finishedAt || new Date().toISOString()
            })).catch(function () {}));
          }
          if (root.RGIdbCache && typeof root.RGIdbCache.recordServerSyncState === 'function') {
            pendingIdbOps.push(root.RGIdbCache.recordServerSyncState(ns, {
              lastSyncAt: parsed.data.finishedAt || new Date().toISOString(),
              lastResUpdatedAt: new Date().toISOString()
            }).catch(function () {}));
          }
          if (!transportUrl) syncSandboxSnapshotToIdb(ns);
        } else if (
          parsed.data &&
          ((parsed.data.reservation && parsed.data.reservation.id) ||
            (action === 'updateReservationDetails' && parsed.data.id))
        ) {
          var srvRes = parsed.data.reservation || parsed.data;
          var srvFu = parsed.data.followUp || null;
          pendingIdbOps.push(writeLocalReservationsState(ns, [srvRes], false).idbPromise);
          if (localDetailsByNs[ns] && localDetailsByNs[ns][srvRes.id]) {
            var curDetSrv = localDetailsByNs[ns][srvRes.id];
            var nextFuSrv = curDetSrv.followUps || [];
            if (srvFu && srvFu.id) {
              nextFuSrv = [srvFu].concat(nextFuSrv.filter(function (f) {
                return f && f.id !== srvFu.id && String(f.id || '').indexOf('FU_OPT_') !== 0;
              }));
            }
            setLocalDetailState(ns, Object.assign({}, curDetSrv, {
              reservation: Object.assign({}, curDetSrv.reservation || {}, srvRes),
              followUps: nextFuSrv
            }));
          }
          patchCachedScopes(['reservations', 'followUps'], function (data, actName, entryKey) {
            if (actName === 'getReservations' && Array.isArray(data.items)) {
              return patchReservationCachedQuery(data, entryKey, [srvRes], []);
            }
            if (actName === 'getReservationDetails' && data.reservation && data.reservation.id === srvRes.id) {
              var nextCachedFus = data.followUps || [];
              if (srvFu && srvFu.id) {
                nextCachedFus = [srvFu].concat(nextCachedFus.filter(function (f) {
                  return f && f.id !== srvFu.id && String(f.id || '').indexOf('FU_OPT_') !== 0;
                }));
              }
              return Object.assign({}, data, {
                reservation: Object.assign({}, data.reservation, srvRes),
                followUps: nextCachedFus
              });
            }
            if (actName === 'getMyFollowUps' && Array.isArray(data.assignedReservations)) {
              var replacedAssigned = data.assignedReservations.map(function (ar) {
                return ar && ar.id === srvRes.id ? Object.assign({}, ar, srvRes) : ar;
              });
              var nextMyFus = data.followUps || [];
              if (srvFu && srvFu.id) {
                nextMyFus = [srvFu].concat(nextMyFus.filter(function (f) {
                  return f && f.id !== srvFu.id && String(f.id || '').indexOf('FU_OPT_') !== 0;
                }));
              }
              return Object.assign({}, data, { assignedReservations: replacedAssigned, followUps: nextMyFus });
            }
            return undefined;
          });
          patchTodayRadarCaches(function (rr) {
            return rr && rr.id === srvRes.id ? Object.assign({}, rr, srvRes) : rr;
          });
        } else if (action === 'bulkReassignSelectedReservations' && parsed.data && Array.isArray(parsed.data.updatedReservations) && parsed.data.updatedReservations.length > 0) {
          pendingIdbOps.push(writeLocalReservationsState(ns, parsed.data.updatedReservations, false).idbPromise);
          parsed.data.updatedReservations.forEach(function (ur) {
            if (ur && ur.id && localDetailsByNs[ns] && localDetailsByNs[ns][ur.id]) {
              setLocalDetailState(ns, Object.assign({}, localDetailsByNs[ns][ur.id], { reservation: ur }));
            }
          });
        } else if (action === 'deleteAllReservations' || action === 'importReservationsFromExcel') {
          pendingIdbOps.push(clearCache(['*']));
          if (root.RGIdbCache && typeof root.RGIdbCache.resetBootSyncState === 'function') {
            root.RGIdbCache.resetBootSyncState(ns);
          }
          if (!transportUrl) syncSandboxSnapshotToIdb(ns);
        } else if (!transportUrl && (action === 'addFollowUp' || action === 'updateFollowUp' || action === 'deleteFollowUp' || action === 'recordNoAnswerFollowUp' || action === 'saveReservationPinnedNote' || action === 'togglePinnedCriticalReservation' || action === 'claimReservation' || action === 'unclaimReservation' || action === 'assignEmployees' || action === 'removeAssignment' || action === 'bulkReassignSelectedReservations' || action === 'bulkReassignEmployeeReservations' || action === 'createProblem' || action === 'updateProblem' || action === 'deleteProblem' || action === 'deleteNotification')) {
          var dObj = (parsed && parsed.data) || {};
          var pObj = payload || {};
          var tResId = dObj.reservationId || (dObj.reservation && dObj.reservation.id) || pObj.reservationId || '';
          var tResNum = dObj.reservationNumber || (dObj.reservation && dObj.reservation.reservationNumber) || pObj.reservationNumber || '';
          if (tResId || tResNum) {
            syncSandboxReservationToIdb(ns, tResId, tResNum);
          } else {
            syncSandboxSnapshotToIdb(ns);
          }
        } else if (!transportUrl && action === 'deleteEmployee') {
          syncSandboxSnapshotToIdb(ns);
        }

        if (shouldWriteCache && cacheKey && !(action === 'getNotifications' && staleNotifSnapshot)) {
          var wasRevalidated = Boolean(revalidatedInPage[cacheKey]);
          revalidatedInPage[cacheKey] = true;
          var writeTs = Date.now();
          apiResponseCache[cacheKey] = {
            key: cacheKey,
            ns: ns,
            scope: policy.scope,
            storedAt: writeTs,
            expiresAt: writeTs + policy.ttlMs,
            staleUntil: writeTs + Math.max(policy.ttlMs, IDB_KV_MAX_AGE_MS),
            response: parsed
          };
          schedulePersistApiCache(!wasRevalidated || action === 'getReservations' || action === 'getDashboard' || action === 'getEmployees' || action === 'getTodayAndRadar' || action === 'getNotifications');
        } else if (core && core.getCacheInvalidationScopes) {
          var invScopes = core.getCacheInvalidationScopes(action);
          var skipOptimisticClear = payload && payload._keepOptimisticCache;
          if (action === 'deleteNotification') {
            var confIds = (parsed.data && Array.isArray(parsed.data.deletedIds))
              ? parsed.data.deletedIds
              : (payload && (payload.notificationId || payload.id) ? [payload.notificationId || payload.id] : []);
            var confDelAll = (parsed.data && (parsed.data.deletedAllNotificationsBefore || parsed.data.deletedAllBefore)) || (payload && payload.deleteAll ? Date.now() : 0);
            recordNotifTombstones(ns, confIds, confDelAll, { confirmed: true });
            var confirmedNotifs = (parsed.data && Array.isArray(parsed.data.items))
              ? sanitizeNotificationsForNs(ns, { items: parsed.data.items, unreadCount: Number(parsed.data.unreadCount || 0) })
              : sanitizeNotificationsForNs(ns, getCachedData('getNotifications', {}, true) || { items: [], unreadCount: 0 });
            primeCache('getNotifications', {}, confirmedNotifs);
            pendingIdbOps.push(flushPersistApiCache());
          } else if (skipOptimisticClear) {
            var secondaryOnly = invScopes.filter(function (s) {
              return s === 'dashboard' || s === 'todayRadar' || s === 'reports' || s === 'activity' || s === 'employees' || (action === 'deleteProblem' && s === 'notifications');
            });
            if (secondaryOnly.length > 0) pendingIdbOps.push(clearCache(secondaryOnly));
            if (action === 'createProblem' && parsed.data && parsed.data.id) {
              patchCachedScopes(['problems'], function (data, actName, entryKey) {
                if (actName === 'getProblems' && Array.isArray(data.items)) {
                  var hasTemp = data.items.some(function (it) {
                    return String(it.id || '').indexOf('PRB_OPT_') === 0 && it.reservationId === parsed.data.reservationId;
                  });
                  if (hasTemp) {
                    var replaced = data.items.filter(function (it) {
                      return !(String(it.id || '').indexOf('PRB_OPT_') === 0 && it.reservationId === parsed.data.reservationId);
                    });
                    return patchProblemCachedQuery(Object.assign({}, data, { items: replaced }), entryKey, [parsed.data], []);
                  }
                  return patchProblemCachedQuery(data, entryKey, [parsed.data], []);
                }
                return undefined;
              });
            }
            if (action === 'updateProblem' && parsed.data && parsed.data.id) {
              patchCachedScopes(['problems', 'reservations'], function (data, actName, entryKey) {
                if (actName === 'getProblems' && Array.isArray(data.items)) {
                  return patchProblemCachedQuery(data, entryKey, [parsed.data], []);
                }
                if (actName === 'getProblemDetails' && data.problem && data.problem.id === parsed.data.id) {
                  return Object.assign({}, data, { problem: Object.assign({}, data.problem, parsed.data) });
                }
                if (actName === 'getReservationDetails' && Array.isArray(data.problems)) {
                  var hasPrbInDet = data.problems.some(function (it) { return it && it.id === parsed.data.id; });
                  if (hasPrbInDet) {
                    return Object.assign({}, data, {
                      problems: data.problems.map(function (it) {
                        return it && it.id === parsed.data.id ? Object.assign({}, it, parsed.data) : it;
                      })
                    });
                  }
                }
                return undefined;
              });
              if (parsed.data.reservationId && localDetailsByNs[ns] && localDetailsByNs[ns][parsed.data.reservationId]) {
                var curPrbDet = localDetailsByNs[ns][parsed.data.reservationId];
                setLocalDetailState(ns, Object.assign({}, curPrbDet, {
                  problems: (curPrbDet.problems || []).map(function (it) {
                    return it && it.id === parsed.data.id ? Object.assign({}, it, parsed.data) : it;
                  })
                }));
              }
            }
            if (action === 'deleteProblem' && parsed.data && parsed.data.id) {
              var confirmedDelId = String(parsed.data.id);
              patchCachedScopes(['problems'], function (data, actName, entryKey) {
                if (actName === 'getProblems' && Array.isArray(data.items)) {
                  return patchProblemCachedQuery(data, entryKey, [], [], [confirmedDelId]);
                }
                if (actName === 'getProblemDetails' && data.problem && data.problem.id === confirmedDelId) {
                  return { __rgDeleteCacheEntry: true };
                }
                return undefined;
              });
            }
          } else if (invScopes.length > 0) {
            pendingIdbOps.push(clearCache(invScopes));
          }
        }
        if (pendingIdbOps.length > 0) {
          await Promise.all(pendingIdbOps).catch(function () {});
        }
        if (!policy.cacheable && action !== 'ping' && action !== 'getAppBootstrap' && action !== 'getDeltaSync' && action !== 'getReservationLocks') {
          try {
            if (typeof document !== 'undefined' && typeof document.dispatchEvent === 'function') {
              var mutScopes = (core && core.getCacheInvalidationScopes) ? core.getCacheInvalidationScopes(action) : [];
              var mutReservation = (parsed.data && parsed.data.reservation) ||
                (action === 'updateReservationDetails' && parsed.data && parsed.data.id ? parsed.data : null);
              document.dispatchEvent(new CustomEvent('rg:mutationcomplete', {
                detail: {
                  action: action,
                  scopes: mutScopes,
                  reservation: mutReservation,
                  reservationId: (payload && payload.reservationId) || (parsed.data && (parsed.data.reservationId || (parsed.data.reservation && parsed.data.reservation.id))) || '',
                  at: Date.now()
                }
              }));
            }
          } catch (_mEvErr) {}
        }
      } else {
        if (spamState && spamSig && spamState.signatures && !(parsed && parsed.spamBlocked)) {
          delete spamState.signatures[spamSig];
        }
        var conflictInfo = parsed && parsed.data && typeof parsed.data === 'object' ? parsed.data : null;
        var conflictSrvRec = conflictInfo && conflictInfo.serverRecord && conflictInfo.serverRecord.id ? conflictInfo.serverRecord : null;
        var isStaleConflictErr = Boolean(parsed && parsed.error === 'CONFLICT_STALE_DATA');
        if ((payload && payload._keepOptimisticCache) || isStaleConflictErr) {
          var rolledBack = (payload && payload._keepOptimisticCache) ? restoreLatestOptimisticSnapshot(action) : null;
          if (conflictSrvRec) {
            if (conflictInfo.entityType === 'Problem') {
              patchCachedScopes(['problems'], function (data, actName, entryKey) {
                if (actName === 'getProblems' && Array.isArray(data.items)) {
                  return patchProblemCachedQuery(data, entryKey, [conflictSrvRec], []);
                }
                if (actName === 'getProblemDetails' && data.problem && data.problem.id === conflictSrvRec.id) {
                  return Object.assign({}, data, { problem: conflictSrvRec });
                }
                return undefined;
              });
            } else if (conflictInfo.entityType === 'Reservation' || conflictSrvRec.reservationNumber) {
              await writeLocalReservationsState(ns, [conflictSrvRec], false).idbPromise.catch(function () {});
              if (localDetailsByNs[ns] && localDetailsByNs[ns][conflictSrvRec.id]) {
                setLocalDetailState(ns, Object.assign({}, localDetailsByNs[ns][conflictSrvRec.id], {
                  reservation: Object.assign({}, localDetailsByNs[ns][conflictSrvRec.id].reservation || {}, conflictSrvRec)
                }));
              }
              patchCachedScopes(['reservations', 'followUps'], function (data, actName, entryKey) {
                if (actName === 'getReservations' && Array.isArray(data.items)) {
                  return patchReservationCachedQuery(data, entryKey, [conflictSrvRec], []);
                }
                if (actName === 'getReservationDetails' && data.reservation && data.reservation.id === conflictSrvRec.id) {
                  return Object.assign({}, data, { reservation: Object.assign({}, data.reservation, conflictSrvRec) });
                }
                if (actName === 'getMyFollowUps' && Array.isArray(data.assignedReservations)) {
                  return Object.assign({}, data, {
                    assignedReservations: data.assignedReservations.map(function (ar) {
                      return ar && ar.id === conflictSrvRec.id ? Object.assign({}, ar, conflictSrvRec) : ar;
                    })
                  });
                }
                return undefined;
              });
              patchTodayRadarCaches(function (rr) {
                return rr && rr.id === conflictSrvRec.id ? Object.assign({}, rr, conflictSrvRec) : rr;
              });
            }
          }
          try {
            if (typeof document !== 'undefined' && typeof document.dispatchEvent === 'function') {
              document.dispatchEvent(new CustomEvent('rg:optimisticrollback', {
                detail: {
                  action: action,
                  rolledBack: rolledBack,
                  localDraft: cloneForRollback(payload || {}),
                  expectedRowVersion: (payload && payload.expectedRowVersion !== undefined) ? payload.expectedRowVersion : null,
                  expectedUpdatedAt: (payload && payload.expectedUpdatedAt) || '',
                  entityType: (conflictInfo && conflictInfo.entityType) || '',
                  entityId: (conflictInfo && conflictInfo.entityId) || (conflictSrvRec && conflictSrvRec.id) || '',
                  serverRowVersion: (conflictInfo && conflictInfo.serverRowVersion !== undefined) ? conflictInfo.serverRowVersion : (conflictSrvRec && conflictSrvRec.rowVersion !== undefined ? conflictSrvRec.rowVersion : null),
                  serverUpdatedAt: (conflictInfo && conflictInfo.serverUpdatedAt) || (conflictSrvRec && conflictSrvRec.updatedAt) || '',
                  serverRecord: conflictSrvRec,
                  conflictingFields: (conflictInfo && Array.isArray(conflictInfo.conflictingFields)) ? conflictInfo.conflictingFields : [],
                  message: (parsed && parsed.message) || '',
                  error: (parsed && parsed.error) || '',
                  at: Date.now()
                }
              }));
            }
          } catch (_rbErr) {}
          if (core && core.getCacheInvalidationScopes && !conflictSrvRec) {
            await clearCache(core.getCacheInvalidationScopes(action));
          }
        }
      }
      if (!policy.cacheable && action !== 'reportClientError' && action !== 'heartbeat' && action !== 'getDeltaSync' && action !== 'ping') {
        mutationOutcomeSeq += 1;
        lastMutationOutcome = {
          seq: mutationOutcomeSeq,
          action: action,
          success: Boolean(parsed && parsed.success),
          error: (parsed && !parsed.success) ? String(parsed.error || parsed.message || 'ERROR') : '',
          at: Date.now()
        };
      }
      return parsed;
      } finally {
        if (isNotifMutAction && callNotifSt.inFlightCount > 0) {
          callNotifSt.inFlightCount -= 1;
        }
      }
    }

    if (policy.cacheable && cacheKey) {
      return startNetworkOrSandbox();
    }

    if (mutLockKey) {
      var mutPromise = executeCall().finally(function () {
        delete inFlightMutations[mutLockKey];
      });
      inFlightMutations[mutLockKey] = mutPromise;
      return mutPromise;
    }

    return executeCall();
  }

  var gasServerProxyUrls = {};

  async function pingGasUrl(url) {
    var clean = String(url || '').trim();
    var core = root.RGCrmCore;

    if (!clean) {
      try {
        var autoServerPing = await callBackendSetupEndpoint('pingGasUrl', {});
        if (autoServerPing && !autoServerPing.staticHostOnly) {
          return autoServerPing;
        }
      } catch (_autoErr) {}
      clean = getGasUrl();
      if (!clean) {
        return {
          success: false,
          message: 'رابط Google Apps Script (/exec) غير مضبوط في إعدادات بيئة الخادم.',
          data: null,
          error: 'MISSING_GAS_URL'
        };
      }
    }

    if (core && core.validateGasUrl) {
      var check = core.validateGasUrl(clean);
      if (!check.valid) {
        return { success: false, message: check.message, data: null, error: 'INVALID_GAS_URL' };
      }
      if (check.isSandbox) {
        return { success: false, message: 'رابط Google Apps Script (/exec) غير مضبوط.', data: null, error: 'EMPTY_URL' };
      }
      clean = check.normalized;
    }

    // 1) Fast, CORS-free server-side probe & diagnosis on Node/Vercel/Cloud Run origins
    try {
      var serverPing = await callBackendSetupEndpoint('pingGasUrl', { gasUrl: clean });
      if (serverPing && !serverPing.staticHostOnly) {
        if (serverPing.success) {
          return {
            success: true,
            message: serverPing.message || 'RENTAL GATE CRM API متصل ويعمل بنجاح.',
            data: Object.assign({}, serverPing.data || {}, { normalizedUrl: clean }),
            error: null
          };
        }
        if (serverPing.message) {
          return serverPing;
        }
      }
    } catch (proxyErr) {}

    // 2) Pure static hosting fallback (e.g. GitHub Pages): Direct POST then GET ?action=ping
    var directError = null;
    var pingTimer = null;
    try {
      var opts = (core && core.buildGasFetchOptions)
        ? core.buildGasFetchOptions('ping', '', {})
        : {
            method: 'POST',
            redirect: 'follow',
            credentials: 'omit',
            cache: 'no-store',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ action: 'ping', payload: {} })
          };
      // Prevent Chromium from rejecting cross-origin 302 redirects due to keepalive
      if (opts && opts.keepalive) {
        opts = Object.assign({}, opts);
        delete opts.keepalive;
      }
      if (typeof AbortController !== 'undefined') {
        var pingCtrl = new AbortController();
        opts.signal = pingCtrl.signal;
        pingTimer = setTimeout(function () {
          try { pingCtrl.abort(); } catch (e) {}
        }, 16000);
      }
      var res = await fetch(clean, opts);
      var text = await res.text();
      if (pingTimer) clearTimeout(pingTimer);
      var postParsed = (core && core.parseGasResponseText)
        ? core.parseGasResponseText(text, res.status)
        : JSON.parse(text);
      if (postParsed && postParsed.success) {
        return postParsed;
      }
      directError = postParsed;
    } catch (err) {
      if (pingTimer) clearTimeout(pingTimer);
      directError = err;
    }

    var getTimer = null;
    try {
      var sep = clean.indexOf('?') === -1 ? '?' : '&';
      var getOpts = {
        method: 'GET',
        redirect: 'follow',
        credentials: 'omit',
        cache: 'no-store'
      };
      if (typeof AbortController !== 'undefined') {
        var getCtrl = new AbortController();
        getOpts.signal = getCtrl.signal;
        getTimer = setTimeout(function () {
          try { getCtrl.abort(); } catch (e) {}
        }, 12000);
      }
      var getRes = await fetch(clean + sep + 'action=ping', getOpts);
      var getText = await getRes.text();
      if (getTimer) clearTimeout(getTimer);
      var getParsed = (core && core.parseGasResponseText)
        ? core.parseGasResponseText(getText, getRes.status)
        : JSON.parse(getText);
      if (getParsed && getParsed.success) {
        return getParsed;
      }
      if (
        getParsed &&
        getParsed.success === false &&
        getParsed.message &&
        (!directError || !directError.error || getParsed.error === 'GAS_MISSING_HANDLER' || getParsed.error === 'GAS_AUTH_REQUIRED')
      ) {
        directError = getParsed;
      }
    } catch (getErr) {
      if (getTimer) clearTimeout(getTimer);
    }

    if (directError && directError.success === false && directError.message) {
      return directError;
    }
    var errMsg = (directError && directError.message) ? directError.message : String(directError || 'Failed to fetch');
    return {
      success: false,
      message: 'فشل الاتصال بالرابط (' + errMsg + '). تأكد من محرر Apps Script أن: (1) النشر من نوع Web App وينتهي بـ /exec، (2) خيار Who has access مضبوط على Anyone، (3) Execute as مضبوط على Me، و(4) الرابط لا يحتوي على /u/1/ أو /dev.',
      data: null,
      error: 'NETWORK_ERROR'
    };
  }

  async function callBackendSetupEndpoint(actionName, payload) {
    if (typeof window === 'undefined' || typeof fetch !== 'function') {
      return { success: false, staticHostOnly: true, message: 'غير مدعوم في هذه البيئة.' };
    }
    var proto = window.location ? window.location.protocol : '';
    var host = window.location ? window.location.hostname : '';
    if ((proto !== 'http:' && proto !== 'https:') || /github\.io$/i.test(host)) {
      return { success: false, staticHostOnly: true, message: 'استضافة ثابتة بدون خادم Node/Vercel.' };
    }
    try {
      var resp = await fetch('/api/crm', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: actionName,
          token: getToken() || '',
          payload: payload || {}
        })
      });
      if (resp) detectVersionHeader(resp);
      if (resp.status === 404 || resp.status === 405) {
        return { success: false, staticHostOnly: true, message: 'الخادم الخلفي غير متاح على هذه الاستضافة.' };
      }
      var contentType = resp.headers && resp.headers.get ? (resp.headers.get('content-type') || '') : '';
      var text = await resp.text();
      var core = root.RGCrmCore;
      var parsed = (core && core.parseBackendResponseText)
        ? core.parseBackendResponseText(text, resp.status, contentType)
        : (text ? JSON.parse(text) : { success: false, message: 'استجابة فارغة من الخادم (HTTP ' + resp.status + ').', data: null, error: 'EMPTY_RESPONSE' });
      if (parsed && (parsed.error === 'HTML_RESPONSE' || parsed.error === 'BACKEND_NOT_FOUND')) {
        if (parsed.error === 'HTML_RESPONSE') detectedHtmlFallback = true;
        return Object.assign({ staticHostOnly: true, htmlFallback: parsed.error === 'HTML_RESPONSE' }, parsed);
      }
      return Object.assign({ staticHostOnly: false }, parsed);
    } catch (err) {
      return {
        success: false,
        staticHostOnly: true,
        message: 'تعذر الوصول إلى نقطة الربط الخلفية: ' + (err.message || err)
      };
    }
  }

  async function getSetupCapabilities() {
    return callBackendSetupEndpoint('getSetupCapabilities', {});
  }

  async function testServerHealth() {
    var startedAt = Date.now();
    if (typeof window === 'undefined' || typeof fetch !== 'function') {
      return { success: false, message: 'غير مدعوم في هذه البيئة.', data: null };
    }
    var proto = window.location ? window.location.protocol : '';
    var host = window.location ? window.location.hostname : '';
    if ((proto !== 'http:' && proto !== 'https:') || /github\.io$/i.test(host)) {
      return {
        success: false,
        message: 'استضافة ثابتة بدون خادم خلفي (Static Host).',
        data: { staticHostOnly: true, latencyMs: Date.now() - startedAt }
      };
    }
    try {
      var resp = await fetch('/api/health', { method: 'GET', cache: 'no-store' });
      if (resp) detectVersionHeader(resp);
      var latencyMs = Math.max(1, Date.now() - startedAt);
      var cType = resp.headers && resp.headers.get ? String(resp.headers.get('content-type') || '').toLowerCase() : '';
      var text = await resp.text();
      var trimmed = String(text || '').trim();
      if ((trimmed && (trimmed.charAt(0) === '<' || /^<!doctype/i.test(trimmed))) || cType.indexOf('text/html') !== -1) {
        return {
          success: false,
          message: 'أعاد الخادم صفحة HTML من /api/health بدلاً من JSON (HTTP ' + resp.status + '). تأكد من توجيه مسارات /api/* إلى Serverless Functions وليس إلى index.html.',
          data: { latencyMs: latencyMs, statusCode: resp.status, htmlFallback: true, staticHostOnly: true },
          error: 'HTML_RESPONSE'
        };
      }
      var json = null;
      if (trimmed) {
        try {
          json = JSON.parse(trimmed);
        } catch (_parseErr) {
          return {
            success: false,
            message: 'تعذر قراءة استجابة نقطة فحص الخادم (/api/health) كـ JSON (HTTP ' + resp.status + ').',
            data: { latencyMs: latencyMs, statusCode: resp.status },
            error: 'INVALID_JSON'
          };
        }
      }
      if (resp.ok && json && json.ok) {
        var isUnconfiguredNeon = !json.databaseConfigured && (!json.mode || json.mode === 'neon');
        var healthMsg = isUnconfiguredNeon
          ? ('الخادم يعمل بنجاح (' + latencyMs + 'ms) — قاعدة البيانات السحابية غير مهيأة بعد (DATABASE_URL غير مضبوط؛ وضع المعاينة متاح).')
          : ('الخادم يعمل بنجاح (' + latencyMs + 'ms) — الوضع: ' + (json.mode || 'neon') + (json.serverlessProxyAvailable ? ' · وسيط Vercel مفعّل' : ''));
        return {
          success: true,
          message: healthMsg,
          data: Object.assign({ latencyMs: latencyMs, statusCode: resp.status }, json)
        };
      }
      return {
        success: false,
        message: 'استجابة غير متوقعة من نقطة فحص الخادم (HTTP ' + resp.status + ').',
        data: { latencyMs: latencyMs, statusCode: resp.status }
      };
    } catch (err) {
      return {
        success: false,
        message: 'تعذر الوصول إلى نقطة فحص الخادم (/api/health): ' + (err && err.message ? err.message : err),
        data: { latencyMs: Date.now() - startedAt }
      };
    }
  }

  async function testDatabaseHealth() {
    var startedAt = Date.now();
    var res = await callBackendSetupEndpoint('testDatabaseHealth', {});
    var latencyMs = Math.max(1, Date.now() - startedAt);
    if (res && res.staticHostOnly) {
      if (res.error === 'HTML_RESPONSE') {
        return {
          success: false,
          message: res.message || 'أعاد الخادم صفحة HTML بدلاً من JSON من /api/crm.',
          data: { connected: false, configured: false, htmlFallback: true, latencyMs: latencyMs },
          error: 'HTML_RESPONSE'
        };
      }
      return {
        success: false,
        message: 'لا يوجد خادم متصل باختبار قاعدة البيانات على هذه الاستضافة.',
        data: { connected: false, configured: false, latencyMs: latencyMs }
      };
    }
    if (res && res.success && res.data) {
      return {
        success: Boolean(res.data.connected),
        message: res.data.message || (res.data.connected ? 'اتصال Neon PostgreSQL ناجح.' : 'قاعدة البيانات غير متصلة.'),
        data: Object.assign({ latencyMs: res.data.latencyMs || latencyMs }, res.data)
      };
    }
    return {
      success: false,
      message: (res && res.message) || 'تعذر اختبار قاعدة بيانات Neon PostgreSQL.',
      data: { connected: false, latencyMs: latencyMs }
    };
  }

  async function applyUnifiedSetup() {
    return {
      success: false,
      message: 'تم إلغاء الربط عبر الموقع — يتم ضبط متغيرات الاتصال من إعدادات بيئة الخادم فقط.',
      data: null,
      error: 'WEB_SETUP_DISABLED'
    };
  }

  async function wipeAllBrowserCaches(options) {
    var opts = options || {};
    apiResponseCache = {};
    inFlightRequests = {};
    inFlightWarm = {};
    revalidatedInPage = {};
    localReservationsFreshInPage = {};
    localReservationsByNs = {};
    localCustomersByNs = {};
    customersDirtyByNs = {};
    localDetailsByNs = {};
    localExtensionsByResNs = {};
    localMetaByNs = {};
    hydratedNamespaces = {};
    hydrationPromises = {};
    detectedServerSyncMeta = null;
    _cachedConnInfo = null;
    deltaSeqByNs = {};
    lastDeltaSyncCountsByNs = {};
    safeStorageSet('rg_crm_delta_seq_' + getCacheNamespace(), '');

    var report = {
      indexedDb: false,
      cacheStorage: 0,
      serviceWorkers: 0,
      sessionStorage: true,
      localStorageKeys: []
    };

    try {
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(SESSION_CACHE_KEY);
    } catch (_e) {}

    if (root.RGIdbCache && typeof root.RGIdbCache.wipeAllCaches === 'function') {
      report = await root.RGIdbCache.wipeAllCaches(Object.assign({ preserveAuth: true }, opts));
    }

    await refreshGlobalConnection().catch(function () {});
    await ensureHydrated(getCacheNamespace()).catch(function () {});
    return report;
  }

  function getSyncCheckStatus() {
    if (root.RGIdbCache && typeof root.RGIdbCache.getSyncState === 'function') {
      return root.RGIdbCache.getSyncState(getCacheNamespace());
    }
    return { verified: true, status: 'synchronized' };
  }

  var _offlineSyncPromise = null;
  var OFFLINE_QUEUEABLE_SET = {
    addFollowUp: true,
    updateFollowUp: true,
    quickUpdateReservationStatus: true,
    recordNoAnswerFollowUp: true,
    saveReservationPinnedNote: true,
    updateProblem: true
  };

  function isOfflineQueueableAction(action) {
    return Boolean(OFFLINE_QUEUEABLE_SET[String(action || '')]);
  }

  async function getOfflineQueueStatus() {
    var ns = getCacheNamespace();
    if (!root.RGIdbCache || typeof root.RGIdbCache.getOfflineQueue !== 'function') {
      return { count: 0, items: [] };
    }
    var items = await root.RGIdbCache.getOfflineQueue(ns);
    return { count: items.length, items: items };
  }

  async function syncOfflineQueue() {
    if (_offlineSyncPromise) return _offlineSyncPromise;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { synced: 0, remaining: (await getOfflineQueueStatus()).count, offline: true };
    }
    if (typeof localStorage !== 'undefined' && localStorage.getItem('rg_crm_force_offline') === '1') {
      return { synced: 0, remaining: (await getOfflineQueueStatus()).count, offline: true };
    }

    _offlineSyncPromise = (async function () {
      var ns = getCacheNamespace();
      if (!root.RGIdbCache || typeof root.RGIdbCache.getOfflineQueue !== 'function') {
        return { synced: 0, remaining: 0 };
      }
      var queue = await root.RGIdbCache.getOfflineQueue(ns);
      var queueSyncId = queue.length > 0 ? ('SYNC_' + (++syncProgressSeq) + '_' + Date.now()) : '';
      if (queueSyncId) {
        emitSyncProgress('start', {
          requestId: queueSyncId,
          action: 'syncOfflineQueue',
          total: queue.length,
          timestamp: Date.now()
        });
      }
      var synced = 0;
      var failed = 0;
      try {
        for (var i = 0; i < queue.length; i++) {
          var item = queue[i];
          if (!item || !item.action) continue;
          try {
            var replayPayload = Object.assign({}, item.payload || {}, { _replayingOfflineQueue: true });
            var resp = await callApi(item.action, replayPayload);
            if (resp && resp.success && !resp.queuedOffline) {
              await root.RGIdbCache.removeOfflineQueueItem(item.id);
              synced += 1;
            } else {
              failed += 1;
              break;
            }
          } catch (_err) {
            failed += 1;
            break;
          }
        }
      } finally {
        if (queueSyncId) {
          emitSyncProgress('end', {
            requestId: queueSyncId,
            action: 'syncOfflineQueue',
            timestamp: Date.now(),
            success: failed === 0,
            result: { synced: synced, failed: failed },
            errorMessage: failed > 0 ? 'تعذر رفع بعض العمليات من قائمة الانتظار.' : ''
          });
        }
      }
      var remaining = await root.RGIdbCache.getOfflineQueueCount(ns);
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('rg:offlinequeuechange', {
          detail: { synced: synced, remaining: remaining, failed: failed }
        }));
      }
      return { synced: synced, remaining: remaining, failed: failed };
    })().finally(function () {
      _offlineSyncPromise = null;
    });

    return _offlineSyncPromise;
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('online', function () {
      syncOfflineQueue().catch(function () {});
    });
  }

  function abortRequest(abortKey) {
    var key = String(abortKey || '').trim();
    if (!key) return false;
    var entry = activeAbortControllers[key];
    if (!entry) return false;
    delete activeAbortControllers[key];
    try {
      if (entry.controller && typeof entry.controller.abort === 'function') {
        entry.controller.abort();
        return true;
      }
    } catch (_e) {}
    return false;
  }

  root.RGApi = {
    ready: ready,
    getGasUrl: getGasUrl,
    getBackendApiUrl: getBackendApiUrl,
    getActiveMode: getConfiguredMode,
    isBackendConnected: function () { return Boolean(getBackendApiUrl()); },
    isVercelProxyAvailable: function () { return Boolean(detectedBackendProxyAvailable); },
    refreshGlobalConnection: refreshGlobalConnection,
    getSetupCapabilities: getSetupCapabilities,
    applyUnifiedSetup: applyUnifiedSetup,
    testServerHealth: testServerHealth,
    testDatabaseHealth: testDatabaseHealth,
    getConnectionInfo: getConnectionInfo,
    setGasUrl: setGasUrl,
    getToken: getToken,
    setToken: setToken,
    isLiveMode: isLiveMode,
    warmUpGas: warmUpGas,
    clearCache: clearCache,
    invalidateScopes: clearCache,
    markScopesStale: markScopesStale,
    wipeAllBrowserCaches: wipeAllBrowserCaches,
    enforceBootSyncCheck: function (force) { return runBootSyncCheck(getCacheNamespace(), force !== false); },
    getSyncCheckStatus: getSyncCheckStatus,
    primeCache: primeCache,
    hasCached: hasCached,
    getCachedData: getCachedData,
    patchCachedScopes: patchCachedScopes,
    findCachedProblem: findCachedProblem,
    getInstantReservationDetails: getInstantReservationDetails,
    getCustomersDirectory: getCustomersDirectory,
    warmLocalReservationsCache: warmLocalReservationsCache,
    prefetchReservationDetails: prefetchReservationDetails,
    getLocalCacheStats: getLocalCacheStats,
    applyOptimisticMutation: applyOptimisticMutation,
    restoreLatestOptimisticSnapshot: restoreLatestOptimisticSnapshot,
    getNotificationMutationEpoch: function () { return getNotifMutationState(getCacheNamespace()).epoch; },
    isNotificationMutationInFlight: function () { return getNotifMutationState(getCacheNamespace()).inFlightCount > 0; },
    filterActiveNotifications: function (payload) { return sanitizeNotificationsForNs(getCacheNamespace(), payload); },
    hasInFlightMutations: function () { return Object.keys(inFlightMutations).length > 0; },
    isOfflineQueueableAction: isOfflineQueueableAction,
    getOfflineQueueStatus: getOfflineQueueStatus,
    syncOfflineQueue: syncOfflineQueue,
    applyDeltaSyncToCache: applyDeltaSyncToCache,
    getDeltaCursor: getDeltaCursor,
    setDeltaCursor: setDeltaCursor,
    getLastDeltaSyncCounts: getLastDeltaSyncCounts,
    abortRequest: abortRequest,
    getMutationSeq: function () { return mutationOutcomeSeq; },
    getLastMutationOutcome: function (afterSeq) {
      if (!lastMutationOutcome || (afterSeq !== undefined && lastMutationOutcome.seq <= afterSeq)) return null;
      return Object.assign({}, lastMutationOutcome);
    },
    call: callApi,
    callApi: callApi,
    pingGasUrl: pingGasUrl
  };
})(window);
