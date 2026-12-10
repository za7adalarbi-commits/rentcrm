/*
From Uiverse.io by FazlahmadHotaki - https://uiverse.io/FazlahmadHotaki/foolish-cheetah-12
MIT License, Copyright (c) FazlahmadHotaki (Fazlahmad)
*/
import styles from './RentalGateCarLoader.module.css';
import {
  SyncLang,
  SyncRuntimeSnapshot,
  computeSyncStagesProgress,
  formatElapsedSeconds,
  getSyncStageSubtitle,
  isSyncActiveLifecycle,
} from '../utils/syncState';

export { formatElapsedSeconds };

export interface RentalGateCarLoaderProps {
  snapshot: SyncRuntimeSnapshot;
  lang: SyncLang;
  nowMs: number;
  wrapperTestId?: string;
  onCollapse: () => void;
  onRetry?: () => void;
  onPause?: () => void;
  onResume?: () => void;
  onStop?: () => void;
  onCloseFinished?: () => void;
}

export function RentalGateCarLoader({
  snapshot,
  lang,
  nowMs,
  wrapperTestId,
  onCollapse,
  onRetry,
  onPause,
  onResume,
  onStop,
  onCloseFinished,
}: RentalGateCarLoaderProps) {
  const isEn = lang === 'en';
  const isRtl = !isEn;
  const active = snapshot.isSyncing || isSyncActiveLifecycle(snapshot.lifecycleState);
  const isPaused = snapshot.lifecycleState === 'PAUSED';
  const isStopping = snapshot.lifecycleState === 'STOPPING';
  const isFailed = snapshot.lifecycleState === 'FAILED';
  const isStopped = snapshot.lifecycleState === 'STOPPED';
  const isCompleted = snapshot.lifecycleState === 'COMPLETED';
  const progress = computeSyncStagesProgress(snapshot);
  const showIndeterminate = Boolean(progress.isIndeterminate && active);
  const subtitle = getSyncStageSubtitle(snapshot, lang);
  const elapsed = snapshot.startedAtMs > 0
    ? (() => {
        const diff = Math.max(0, ((snapshot.finishedAtMs || nowMs) - snapshot.startedAtMs) / 1000);
        const rounded = diff < 10 ? diff.toFixed(1) : String(Math.floor(diff));
        return isEn ? `${rounded}s` : `${rounded} ث`;
      })()
    : '';

  const percentBadgeText = progress.isIndeterminate && (active || isPaused)
    ? (isEn ? 'Loading...' : 'جاري التحميل...')
    : `${progress.percent}%`;

  const titleText = isFailed
    ? isEn
      ? 'Bookings Sync Failed'
      : 'تعذر إكمال سحب الحجوزات'
    : isPaused
      ? isEn
        ? 'Bookings Sync Paused'
        : 'تم إيقاف سحب الحجوزات مؤقتاً'
      : isStopped
        ? isEn
          ? 'Bookings Sync Stopped'
          : 'تم إيقاف سحب الحجوزات'
        : isCompleted
          ? isEn
            ? 'Bookings Sync Complete'
            : 'اكتمل سحب الحجوزات بنجاح'
          : isEn
            ? 'Pulling Bookings from Rental Gate'
            : 'جاري سحب الحجوزات';

  return (
    <div
      data-testid={wrapperTestId}
      data-sync-action={snapshot.action}
      data-sync-state={snapshot.lifecycleState}
      role="status"
      aria-live="polite"
      aria-busy={active ? 'true' : 'false'}
      dir={isEn ? 'ltr' : 'rtl'}
      className={[styles.backdrop, isRtl ? styles.isRtl : ''].filter(Boolean).join(' ')}
    >
      <div className={styles.card}>
        <div className={styles.topAccent} aria-hidden="true" />

        <div className={styles.headerRow}>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span className={styles.badge}>Rental Gate API</span>
              {snapshot.runId ? (
                <span className={[styles.badge, styles.badgeBrand].join(' ')} dir="ltr">
                  {snapshot.runId}
                </span>
              ) : null}
            </div>
            <h2 className={styles.title} data-testid="car-loader-title">
              {titleText}
            </h2>
            <p className={styles.subtitle} data-testid="car-loader-subtitle">
              {subtitle}
            </p>
          </div>

          <div className={styles.chipsRow}>
            {elapsed ? (
              <span className={styles.chip} data-testid="global-sync-elapsed">
                {elapsed}
              </span>
            ) : null}
            <span className={styles.chip} data-testid="car-loader-percent">
              {percentBadgeText}
            </span>
          </div>
        </div>

        {/* Animated Car Scene */}
        <div className={styles.roadScene} aria-hidden="true">
          {active ? (
            <div className={styles.speedLines}>
              <span className={[styles.speedLine, styles.speedLine1].join(' ')} />
              <span className={[styles.speedLine, styles.speedLine2].join(' ')} />
              <span className={[styles.speedLine, styles.speedLine3].join(' ')} />
            </div>
          ) : null}

          <svg
            className={[styles.carRig, !active ? styles.carRigPaused : ''].filter(Boolean).join(' ')}
            viewBox="0 0 200 88"
            fill="none"
          >
            <defs>
              <linearGradient id="rgCarBodyGrad" x1="20" y1="18" x2="178" y2="60" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#18181B" />
                <stop offset="52%" stopColor="#8E1736" />
                <stop offset="100%" stopColor="#DC2626" />
              </linearGradient>
              <linearGradient id="rgHeadBeamGrad" x1="176" y1="45" x2="200" y2="48" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.92" />
                <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
              </linearGradient>
            </defs>

            {/* Headlight Beam */}
            <polygon
              className={styles.headlight}
              points="174,44 200,36 200,60 174,52"
              fill="url(#rgHeadBeamGrad)"
            />

            {/* Car Shadow */}
            <ellipse cx="100" cy="70" rx="68" ry="6" fill="rgba(0,0,0,0.55)" />

            {/* Car Chassis */}
            <path
              d="M24 54 L28 38 L52 34 L72 19 C78 15 86 14 96 14 L126 14 C135 14 143 18 149 25 L162 35 L175 40 C179 42 181 46 180 52 L176 58 L24 58 Z"
              fill="url(#rgCarBodyGrad)"
              stroke="rgba(255,255,255,0.45)"
              strokeWidth="1.5"
            />

            {/* Windows */}
            <path
              d="M75 21 L123 21 C130 21 136 24 142 32 L68 32 Z"
              fill="#09090B"
              stroke="rgba(255,255,255,0.55)"
              strokeWidth="1.2"
            />
            <line x1="103" y1="21" x2="103" y2="32" stroke="rgba(255,255,255,0.35)" strokeWidth="1.4" />

            {/* Headlight & Taillight */}
            <rect x="171" y="42" width="7" height="5" rx="2" fill="#FFFFFF" />
            <rect x="24" y="42" width="6" height="6" rx="1.5" fill="#EF4444" />

            {/* Rear Wheel */}
            <g className={styles.wheelSpin}>
              <circle cx="56" cy="59" r="13" fill="#09090B" stroke="#F8FAFC" strokeWidth="2.5" />
              <circle cx="56" cy="59" r="6" fill="#DC2626" />
              <line x1="56" y1="49" x2="56" y2="69" stroke="#FFFFFF" strokeWidth="1.5" />
              <line x1="46" y1="59" x2="66" y2="59" stroke="#FFFFFF" strokeWidth="1.5" />
            </g>

            {/* Front Wheel */}
            <g className={styles.wheelSpin}>
              <circle cx="146" cy="59" r="13" fill="#09090B" stroke="#F8FAFC" strokeWidth="2.5" />
              <circle cx="146" cy="59" r="6" fill="#DC2626" />
              <line x1="146" y1="49" x2="146" y2="69" stroke="#FFFFFF" strokeWidth="1.5" />
              <line x1="136" y1="59" x2="156" y2="59" stroke="#FFFFFF" strokeWidth="1.5" />
            </g>
          </svg>

          <div className={styles.roadTrack}>
            <div className={[styles.roadStripes, !active ? styles.roadStripesPaused : ''].filter(Boolean).join(' ')}>
              <span className={styles.roadStripe} />
              <span className={styles.roadStripe} />
              <span className={styles.roadStripe} />
              <span className={styles.roadStripe} />
              <span className={styles.roadStripe} />
              <span className={styles.roadStripe} />
              <span className={styles.roadStripe} />
              <span className={styles.roadStripe} />
            </div>
          </div>
        </div>

        {/* Real Progress Bar */}
        <div className={styles.progressWrap}>
          <div className={styles.progressMeta}>
            <span>
              {isEn ? 'Synced / Pulled:' : 'السجلات المسحوبة:'}{' '}
              <strong data-testid="car-loader-pulled-count">
                {snapshot.fetchedCount || snapshot.processedCount || 0}
              </strong>
              {snapshot.totalExpected > 0 ? ` / ${snapshot.totalExpected}` : ''}
              {snapshot.savedCount > 0
                ? isEn
                  ? ` · Saved ${snapshot.savedCount}`
                  : ` · المحفوظة ${snapshot.savedCount}`
                : ''}
            </span>
            <span>{percentBadgeText}</span>
          </div>
          <div className={styles.progressTrack}>
            <div
              className={[
                styles.progressFill,
                showIndeterminate ? styles.progressFillIndeterminate : '',
                isFailed ? styles.progressFillError : '',
              ].filter(Boolean).join(' ')}
              style={showIndeterminate ? undefined : { width: `${progress.percent}%` }}
            />
          </div>
        </div>

        {/* 7 Verified Stages */}
        <div className={styles.stagesGrid} data-testid="car-loader-stages">
          {progress.stages.map((st, idx) => {
            const stClass =
              st.status === 'done'
                ? styles.stageDone
                : st.status === 'active'
                  ? styles.stageActive
                  : st.status === 'error'
                    ? styles.stageError
                    : '';
            return (
              <div
                key={st.key}
                className={[styles.stageItem, stClass].filter(Boolean).join(' ')}
                data-stage-key={st.key}
                data-stage-status={st.status}
              >
                <span className={styles.stageDot}>
                  {st.status === 'done' ? '✓' : st.status === 'error' ? '!' : idx + 1}
                </span>
                <span>{isEn ? st.labelEn : st.labelAr}</span>
              </div>
            );
          })}
        </div>

        {isFailed && snapshot.errorMessage ? (
          <div className={styles.errorBox} role="alert" data-testid="car-loader-error">
            {snapshot.errorMessage}
          </div>
        ) : null}

        <div className={styles.footerRow}>
          <div className={styles.metricsText}>
            {isEn
              ? `Imported: ${snapshot.importedCount} · Updated: ${snapshot.updatedCount} · Skipped: ${snapshot.skippedCount}`
              : `جديد: ${snapshot.importedCount} · محدث: ${snapshot.updatedCount} · متخطى: ${snapshot.skippedCount}`}
          </div>

          <div className={styles.actionsRow}>
            {active && !isStopping && onPause ? (
              <button
                type="button"
                className={styles.actionBtn}
                onClick={onPause}
                data-testid="car-loader-pause"
              >
                {isEn ? 'Pause Safely' : 'إيقاف مؤقت'}
              </button>
            ) : null}

            {isPaused && onResume ? (
              <button
                type="button"
                className={[styles.actionBtn, styles.actionBtnPrimary].join(' ')}
                onClick={onResume}
                data-testid="car-loader-resume"
              >
                {isEn ? 'Resume Sync' : 'استئناف المزامنة'}
              </button>
            ) : null}

            {(active || isPaused) && onStop ? (
              <button
                type="button"
                className={styles.actionBtn}
                onClick={onStop}
                disabled={isStopping}
                data-testid="car-loader-stop"
              >
                {isEn ? 'Stop Safely' : 'إيقاف آمن'}
              </button>
            ) : null}

            {active || isPaused ? (
              <button
                type="button"
                className={[styles.actionBtn, !isPaused ? styles.actionBtnPrimary : ''].filter(Boolean).join(' ')}
                onClick={onCollapse}
                data-testid="global-sync-dismiss"
              >
                {isEn ? 'Hide Sync Screen' : 'إخفاء شاشة السحب'}
              </button>
            ) : (
              <>
                {(isFailed || isStopped || snapshot.missingCount > 0 || snapshot.failedCount > 0) && onRetry ? (
                  <button
                    type="button"
                    className={[styles.actionBtn, styles.actionBtnPrimary].join(' ')}
                    onClick={onRetry}
                    data-testid="car-loader-retry"
                  >
                    {isEn ? 'Retry Sync' : 'إعادة المحاولة'}
                  </button>
                ) : null}
                {onCloseFinished ? (
                  <button
                    type="button"
                    className={styles.actionBtn}
                    onClick={onCloseFinished}
                    data-testid="car-loader-close"
                  >
                    {isEn ? 'Close' : 'إغلاق'}
                  </button>
                ) : null}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default RentalGateCarLoader;
