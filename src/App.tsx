import { useEffect, useMemo, useReducer, useState } from 'react';
import {
  INITIAL_SYNC_OVERLAY_STATE,
  SyncLang,
  SyncProgressDetail,
  formatElapsedSeconds,
  isSyncOverlayVisible,
  reduceSyncOverlayState,
} from './utils/syncOverlayState';
import {
  SyncRuntimeSnapshot,
  createInitialSyncSnapshot,
  isSyncActiveLifecycle,
  mapBackendPhaseToSyncState,
} from './utils/syncState';
import { RentalGateCarLoader } from './components/RentalGateCarLoader';

function readDocumentPrefs(): { lang: SyncLang; isDark: boolean } {
  if (typeof document === 'undefined') {
    return { lang: 'ar', isDark: false };
  }
  const html = document.documentElement;
  const langAttr = html.getAttribute('lang');
  const themeAttr = html.getAttribute('data-theme');
  const lang: SyncLang = langAttr === 'en' ? 'en' : 'ar';
  const isDark = themeAttr === 'dark' || html.classList.contains('dark');
  return { lang, isDark };
}

export function GlobalLoadingOverlay() {
  const [overlayState, dispatch] = useReducer(
    reduceSyncOverlayState,
    INITIAL_SYNC_OVERLAY_STATE
  );
  const [bridgeSnap, setBridgeSnap] = useState<SyncRuntimeSnapshot>(() => {
    const bridge = (window as any).RGSyncState;
    if (bridge && typeof bridge.getSnapshot === 'function') {
      return { ...createInitialSyncSnapshot(), ...bridge.getSnapshot() };
    }
    return createInitialSyncSnapshot();
  });
  const [prefs, setPrefs] = useState<{ lang: SyncLang; isDark: boolean }>(() =>
    readDocumentPrefs()
  );
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const bridge = (window as any).RGSyncState;
    let unsub: (() => void) | null = null;
    if (bridge && typeof bridge.subscribe === 'function') {
      unsub = bridge.subscribe((nextSnap: SyncRuntimeSnapshot) => {
        setBridgeSnap({ ...createInitialSyncSnapshot(), ...nextSnap });
      });
    }

    const handleSyncProgress = (ev: Event) => {
      const detail = (ev as CustomEvent<SyncProgressDetail>).detail;
      if (!detail || !detail.requestId) return;
      const ts = typeof detail.timestamp === 'number' ? detail.timestamp : Date.now();
      if (detail.phase === 'start') {
        setNowMs(ts);
        dispatch({
          type: 'start',
          requestId: detail.requestId,
          action: detail.action || 'sync',
          nowMs: ts,
          total: detail.total,
        });
      } else if (detail.phase === 'end') {
        dispatch({
          type: 'end',
          requestId: detail.requestId,
          nowMs: ts,
        });
      }
    };

    window.addEventListener('rg:syncprogress', handleSyncProgress);
    return () => {
      window.removeEventListener('rg:syncprogress', handleSyncProgress);
      if (unsub) unsub();
    };
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
      return;
    }
    const syncDocPrefs = () => setPrefs(readDocumentPrefs());
    syncDocPrefs();
    const observer = new MutationObserver(syncDocPrefs);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['lang', 'dir', 'data-theme', 'class'],
    });
    return () => observer.disconnect();
  }, []);

  const hasBridgeVisible =
    !bridgeSnap.isCollapsed &&
    (bridgeSnap.isSyncing ||
      isSyncActiveLifecycle(bridgeSnap.lifecycleState) ||
      bridgeSnap.lifecycleState === 'PAUSED' ||
      bridgeSnap.lifecycleState === 'FAILED' ||
      bridgeSnap.lifecycleState === 'STOPPED' ||
      bridgeSnap.lifecycleState === 'COMPLETED');

  const hasFallbackOverlayVisible = isSyncOverlayVisible(overlayState);
  const visible = hasBridgeVisible || hasFallbackOverlayVisible;

  const isClockActive =
    visible &&
    (!hasBridgeVisible || bridgeSnap.isSyncing || isSyncActiveLifecycle(bridgeSnap.lifecycleState));

  useEffect(() => {
    if (!visible) return;
    setNowMs(Date.now());
    if (!isClockActive) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 250);
    return () => window.clearInterval(timer);
  }, [visible, isClockActive]);

  const handleCollapse = () => {
    const bridge = (window as any).RGSyncState;
    if (bridge && typeof bridge.collapse === 'function') {
      bridge.collapse();
    }
    dispatch({ type: 'dismiss', nowMs: Date.now() });
  };

  useEffect(() => {
    if (!visible || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleCollapse();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible]);

  const effectiveSnapshot = useMemo<SyncRuntimeSnapshot>(() => {
    if (hasBridgeVisible) return bridgeSnap;
    const primary = overlayState.activeTasks[0];
    if (!primary) return bridgeSnap;
    const mapped = mapBackendPhaseToSyncState('fetching_bookings', true, '');
    return {
      ...createInitialSyncSnapshot(),
      requestId: primary.requestId,
      action: primary.action,
      lifecycleState: mapped.lifecycleState,
      stageOrder: mapped.stageOrder,
      isSyncing: true,
      startedAtMs: primary.startedAt,
      totalExpected: primary.total || 0,
    };
  }, [hasBridgeVisible, bridgeSnap, overlayState.activeTasks]);

  if (!visible) return null;

  const lang = prefs.lang;
  const bridge = (window as any).RGSyncState;
  const rgApi = (window as any).RGApi;

  return (
    <div
      data-testid="global-sync-overlay"
      data-sync-action={effectiveSnapshot.action}
      data-sync-state={effectiveSnapshot.lifecycleState}
      style={{ position: 'fixed', inset: 0, zIndex: 9999 }}
    >
      <RentalGateCarLoader
        snapshot={effectiveSnapshot}
        lang={lang}
        nowMs={nowMs}
        onCollapse={handleCollapse}
        onPause={() => {
          if (bridge && typeof bridge.pauseRunningSync === 'function') {
            void bridge.pauseRunningSync();
          }
        }}
        onResume={() => {
          if (bridge && typeof bridge.resumePausedSync === 'function') {
            void bridge.resumePausedSync();
          }
        }}
        onStop={() => {
          if (bridge && typeof bridge.stopRunningSync === 'function') {
            void bridge.stopRunningSync();
          }
        }}
        onCloseFinished={() => {
          if (bridge && typeof bridge.closeFinished === 'function') {
            bridge.closeFinished();
          }
          dispatch({ type: 'reset' });
        }}
        onRetry={() => {
          if (bridge && typeof bridge.closeFinished === 'function') {
            bridge.closeFinished();
          }
          if (rgApi && typeof rgApi.callApi === 'function') {
            void rgApi.callApi(effectiveSnapshot.action || 'pullReservations', {});
          }
        }}
      />
    </div>
  );
}

export { formatElapsedSeconds };

export default function App() {
  return <GlobalLoadingOverlay />;
}
