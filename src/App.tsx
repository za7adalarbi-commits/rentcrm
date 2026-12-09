import { useEffect, useMemo, useReducer, useState } from 'react';
import {
  INITIAL_SYNC_OVERLAY_STATE,
  SyncLang,
  SyncProgressDetail,
  formatElapsedSeconds,
  getSyncActionCopy,
  isSyncOverlayVisible,
  reduceSyncOverlayState,
} from './utils/syncOverlayState';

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
  const [state, dispatch] = useReducer(
    reduceSyncOverlayState,
    INITIAL_SYNC_OVERLAY_STATE
  );
  const [prefs, setPrefs] = useState<{ lang: SyncLang; isDark: boolean }>(() =>
    readDocumentPrefs()
  );
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const visible = isSyncOverlayVisible(state);
  const primaryTask = state.activeTasks[0] || null;
  const earliestStartedAt = useMemo(() => {
    if (state.activeTasks.length === 0) return Date.now();
    return state.activeTasks.reduce(
      (minVal, task) => Math.min(minVal, task.startedAt),
      state.activeTasks[0].startedAt
    );
  }, [state.activeTasks]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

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

  useEffect(() => {
    if (!visible) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 250);
    return () => window.clearInterval(timer);
  }, [visible]);

  useEffect(() => {
    if (!visible || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        dispatch({ type: 'dismiss', nowMs: Date.now() });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible]);

  if (!visible || !primaryTask) return null;

  const lang = prefs.lang;
  const isEn = lang === 'en';
  const copy = getSyncActionCopy(primaryTask.action, lang);
  const elapsedLabel = formatElapsedSeconds(earliestStartedAt, nowMs, lang);
  const extraCount = Math.max(0, state.activeTasks.length - 1);

  return (
    <div
      data-testid="global-sync-overlay"
      data-sync-action={primaryTask.action}
      role="status"
      aria-live="polite"
      aria-busy="true"
      dir={isEn ? 'ltr' : 'rtl'}
      className="rg-sync-backdrop-enter fixed inset-0 z-[9999] flex items-center justify-center bg-black/55 p-4 backdrop-blur-md dark:bg-black/75"
    >
      <div className="rg-sync-overlay-surface rg-sync-card-enter relative w-full max-w-md overflow-hidden rounded-[22px] border p-6">
        {/* Top Burgundy accent bar */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-[#8E1736] via-[#B81D46] to-[#580A1F]" />

        <div className="flex items-start gap-4">
          {/* Brand Burgundy spinner emblem */}
          <div className="relative flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[#8E1736]/10 text-[#8E1736] dark:bg-[#C81E4C]/20 dark:text-[#FB7185]">
            <svg
              className="h-5 w-5 animate-spin"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
              <path d="M3 3v5h5" />
              <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
              <path d="M16 16h5v5" />
            </svg>
            <span className="sr-only">
              {isEn ? 'Synchronizing' : 'جاري المزامنة'}
            </span>
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-bold tracking-wide text-[#8E1736] uppercase dark:text-[#FB7185]">
                <svg
                  className="h-3.5 w-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10" />
                  <path d="m9 12 2 2 4-4" />
                </svg>
                {isEn ? 'Rental Gate Sync' : 'مزامنة النظام الفورية'}
              </span>
              {elapsedLabel ? (
                <span
                  data-testid="global-sync-elapsed"
                  className="rg-sync-overlay-chip rounded-md px-2 py-0.5 text-xs font-semibold"
                >
                  {elapsedLabel}
                </span>
              ) : null}
            </div>

            <h2 className="mt-1.5 text-base font-bold leading-snug">
              {copy.title}
            </h2>
            <p className="rg-sync-overlay-sub mt-1 text-xs leading-relaxed">
              {copy.subtitle}
            </p>
          </div>
        </div>

        {/* Subtle animated progress track */}
        <div className="mt-5 h-1.5 w-full overflow-hidden rounded-full bg-black/8 dark:bg-white/10">
          <div
            className={`h-full w-2/5 rounded-full bg-[#8E1736] dark:bg-[#C81E4C] ${
              isEn ? 'rg-sync-bar-ltr' : 'rg-sync-bar-rtl'
            }`}
          />
        </div>

        <div className="mt-4 flex items-center justify-between gap-3">
          <div className="rg-sync-overlay-muted text-xs font-medium">
            {primaryTask.total ? (
              <span className="tabular-nums">
                {isEn
                  ? `${primaryTask.total} pending operations`
                  : `${primaryTask.total} عمليات معلقة`}
              </span>
            ) : extraCount > 0 ? (
              <span className="tabular-nums">
                {isEn
                  ? `+${extraCount} active sync task(s)`
                  : `+${extraCount} مهام مزامنة نشطة`}
              </span>
            ) : (
              <span>
                {isEn
                  ? 'Please wait until updates settle...'
                  : 'يرجى الانتظار حتى اكتمال التحديث...'}
              </span>
            )}
          </div>

          <button
            type="button"
            data-testid="global-sync-dismiss"
            onClick={() => dispatch({ type: 'dismiss', nowMs: Date.now() })}
            className="rg-sync-overlay-dismiss inline-flex cursor-pointer items-center gap-1.5 rounded-[11px] px-3 py-1.5 text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#8E1736]"
          >
            <svg
              className="h-3.5 w-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
              <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
              <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
              <line x1="2" x2="22" y1="2" y2="22" />
            </svg>
            <span>{isEn ? 'Run in background' : 'إخفاء في الخلفية'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  return <GlobalLoadingOverlay />;
}
