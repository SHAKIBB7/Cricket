'use client';

import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Wifi,
  WifiOff,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Clock,
  HardDrive,
  Download,
  X,
  Sparkles,
  ArrowUpCircle,
} from 'lucide-react';
import { useSyncStatus } from '@/context/SyncContext';
import { useLanguage } from '@/context/LanguageContext';
import { usePathname } from 'next/navigation';
import { motion, AnimatePresence } from 'framer-motion';

interface SyncIndicatorProps {
  variant?: 'full' | 'compact';
}

export type CloudSyncState = 'OFFLINE' | 'SYNCING' | 'PENDING' | 'SYNCED' | 'ERROR';

/**
 * Status-dot colour for the header cloud-sync icon (TAIMUR,
 * 2026-12-14). The dot carries the same meaning the old plain
 * header dot did: emerald = synced/active, blue = syncing,
 * amber = pending / offline / held for another sign-in,
 * rose = failed/retrying. Held ops downgrade a SYNCED dot to
 * amber so the waiting state is visible without opening the
 * panel; an active sync or an error outranks held.
 */
export function syncStatusDotClass(state: CloudSyncState, heldCount = 0): string {
  switch (state) {
    case 'SYNCING':
      return 'bg-blue-500 animate-pulse motion-reduce:animate-none';
    case 'PENDING':
    case 'OFFLINE':
      return 'bg-amber-500';
    case 'ERROR':
      return 'bg-rose-500';
    case 'SYNCED':
    default:
      return heldCount > 0 ? 'bg-amber-500' : 'bg-emerald-500';
  }
}

/**
 * Live Cloud Sync & Telemetry header icon (TAIMUR, 2026-12-14):
 * minimalist outline cloud — same stroke weight as the moon /
 * profile header icons — with circular sync arrows inside and a
 * small status dot at the top-right. The arrows rotate only
 * while a sync is actually running (and never under
 * prefers-reduced-motion); the dot colour encodes the state.
 */
export function CloudSyncIcon({
  state,
  spinning = false,
  heldCount = 0,
  updateAvailable = false,
}: {
  state: CloudSyncState;
  spinning?: boolean;
  heldCount?: number;
  updateAvailable?: boolean;
}) {
  return (
    <span className="relative inline-flex shrink-0" data-testid="cloud-sync-icon" data-sync-state={state}>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="w-[18px] h-[18px]"
      >
        <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
        <g
          data-testid="cloud-sync-arrows"
          className={spinning ? 'animate-spin motion-reduce:animate-none' : undefined}
          style={spinning ? { transformOrigin: '12px 14px', animationDuration: '1.6s' } : undefined}
        >
          <path d="M14.8 12.9A2.9 2.9 0 0 0 9.2 12.9" strokeWidth={1.75} />
          <path d="M14.8 10.8v2.1h-2.1" strokeWidth={1.75} />
          <path d="M9.2 15.1A2.9 2.9 0 0 0 14.8 15.1" strokeWidth={1.75} />
          <path d="M9.2 17.2v-2.1h2.1" strokeWidth={1.75} />
        </g>
      </svg>
      <span
        data-testid="cloud-sync-status-dot"
        aria-hidden="true"
        className={`absolute -top-[1.5px] -right-[1.5px] w-[7px] h-[7px] rounded-full ring-2 ring-[var(--card)] ${syncStatusDotClass(state, heldCount)}${updateAvailable && state === 'SYNCED' ? ' animate-bounce motion-reduce:animate-none' : ''}`}
      />
    </span>
  );
}

export function SyncIndicator({ variant = 'full' }: SyncIndicatorProps) {
  // F4-i18n: the sync modal was fully hardcoded English; it now goes
  // through t() with the English string as fallback (the pattern the
  // profile page uses), so provider-less renders are unchanged.
  const { t } = useLanguage();
  const pathname = usePathname();
  // P4 (R3): on a live scoring screen the update affordance says
  // plainly that it applies after the match; tapping it opens the
  // SyncProvider confirmation dialog instead of reloading.
  const onScoringRoute = (pathname ?? '').startsWith('/matches/score/');
  const {
    syncState,
    pendingCount,
    failedCount,
    heldCount,
    lastSyncedAt,
    errorMessage,
    isOnline,
    isServerReachable,
    triggerSync,
    storageEstimate,
    refreshStorage,
    isOfflineReady,
    isUpdateAvailable,
    applyUpdate,
    offlineSetup,
    retryOfflineSetup,
  } = useSyncStatus();

  const [showModal, setShowModal] = useState(false);
  const [syncingManual, setSyncingManual] = useState(false);
  const [retryingSetup, setRetryingSetup] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (showModal && refreshStorage) {
      refreshStorage();
    }
  }, [showModal, refreshStorage]);

  const touchStartY = useRef<number | null>(null);
  const touchStartX = useRef<number | null>(null);
  const touchStartTime = useRef<number>(0);

  const toggleModal = (e?: React.MouseEvent) => {
    if (e) {
      e.stopPropagation();
    }
    setShowModal((prev) => !prev);
  };

  useEffect(() => {
    if (!showModal) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowModal(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [showModal]);

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      touchStartY.current = e.touches[0].clientY;
      touchStartX.current = e.touches[0].clientX;
      touchStartTime.current = Date.now();
    }
  };

  const handleTouchMove = (_e: React.TouchEvent) => {
    // Keep touch tracking active
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartY.current === null || touchStartX.current === null) {
      return;
    }
    const endY = e.changedTouches[0].clientY;
    const endX = e.changedTouches[0].clientX;
    const deltaY = endY - touchStartY.current;
    const deltaX = endX - touchStartX.current;
    const deltaTime = Date.now() - touchStartTime.current;

    touchStartY.current = null;
    touchStartX.current = null;

    // Guard against scrolling down inside the modal
    const targetElement = e.currentTarget as HTMLElement;
    if (targetElement && targetElement.scrollTop > 5) {
      return;
    }

    // Swipe-Up gesture validation:
    // - Upward displacement: deltaY is negative (finger moved up towards top of screen)
    // - Minimum distance: moved up at least 40px, or 25px with fast flick (deltaTime < 300ms)
    // - Predominantly vertical: |deltaY| > |deltaX| * 1.3 to avoid mistaking horizontal gestures
    // - Tap rejection: taps have negligible displacement (|deltaY| < 10px) and won't satisfy distance threshold
    const isUpward = deltaY < -40 || (deltaY < -25 && deltaTime < 300);
    const isVertical = Math.abs(deltaY) > Math.abs(deltaX) * 1.3;

    if (isUpward && isVertical) {
      setShowModal(false);
    }
  };

  const handleManualSync = async () => {
    setSyncingManual(true);
    try {
      await triggerSync();
    } finally {
      setSyncingManual(false);
    }
  };

  const handleRetryOfflineSetup = async () => {
    setRetryingSetup(true);
    try {
      await retryOfflineSetup();
    } finally {
      setRetryingSetup(false);
    }
  };

  // Status configuration mapping
  const statusConfig = {
    OFFLINE: {
      label: t('sync_status_offline_label', 'Offline (Saved Locally)'),
      dotColor: 'bg-amber-500',
      textColor: 'text-amber-500 dark:text-amber-400',
      bgColor: 'bg-amber-500/10 border-amber-500/20',
      icon: <WifiOff className="w-3.5 h-3.5 text-amber-500 shrink-0" />,
      description: t('sync_status_offline_desc', 'Working offline. Scoring and match events are saved immediately to IndexedDB and will sync automatically when connected.'),
    },
    SYNCING: {
      label: t('sync_status_syncing_label', 'Syncing Changes...'),
      dotColor: 'bg-blue-500 animate-pulse',
      textColor: 'text-blue-500 dark:text-blue-400',
      bgColor: 'bg-blue-500/10 border-blue-500/20',
      icon: <RefreshCw className="w-3.5 h-3.5 text-blue-500 animate-spin shrink-0" />,
      description: t('sync_status_syncing_desc', 'Synchronizing pending match updates and scorecards with the cloud backend.'),
    },
    PENDING: {
      label: pendingCount === 1 ? t('sync_one_change_pending', '1 Change Pending') : `${pendingCount} ${t('sync_changes_pending_suffix', 'Changes Pending')}`,
      dotColor: 'bg-amber-500 animate-ping',
      textColor: 'text-amber-600 dark:text-amber-400',
      bgColor: 'bg-amber-500/10 border-amber-500/20',
      icon: <Clock className="w-3.5 h-3.5 text-amber-500 shrink-0" />,
      description: `${pendingCount} ${t('sync_pending_desc', 'scoring operation(s) queued safely in local outbox waiting for server acknowledgment.')}`,
    },
    SYNCED: {
      label: isOfflineReady ? t('sync_status_synced_ready_label', 'Offline Ready • Synced') : t('sync_status_synced_label', 'Cloud Synced'),
      dotColor: 'bg-emerald-500',
      textColor: 'text-emerald-700 dark:text-emerald-400',
      bgColor: 'bg-emerald-500/10 border-emerald-500/20',
      icon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />,
      description: isOfflineReady
        ? t('sync_status_synced_ready_desc', 'Application is 100% prepared for offline scoring. All data is backed up.')
        : t('sync_status_synced_desc', 'All local scoring data and match records are backed up in the cloud.'),
    },
    ERROR: {
      // Phase B4 (label taxonomy): the engine's ERROR state
      // covers two different realities. With parked FAILED ops
      // (failedCount > 0) the failure is terminal — attempts
      // are exhausted and the ops wait for a manual/profile
      // retry — so the label names it: "Sync Failed". With no
      // parked ops, ERROR is a transient failure whose
      // automatic backoff retry is already scheduled, and the
      // label keeps saying so: "Sync Retrying".
      label: failedCount > 0
        ? t('sync_status_failed_label', 'Sync Failed')
        : t('sync_status_error_label', 'Sync Retrying'),
      dotColor: 'bg-rose-500',
      textColor: 'text-rose-500 dark:text-rose-400',
      bgColor: 'bg-rose-500/10 border-rose-500/20',
      icon: <AlertCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />,
      description: errorMessage || (failedCount > 0
        ? t('sync_status_failed_desc', 'Some changes failed to sync after repeated attempts. They remain saved on this device and can be retried from your profile.')
        : t('sync_status_error_desc', 'Transient network error. Automatic retry scheduled with backoff.')),
    },
  };

  // If offline setup is in progress, adjust label
  const isSetupInProgress = offlineSetup.status === 'in_progress';
  const isSetupFailed = offlineSetup.status === 'failed';

  let current = statusConfig[syncState];
  if (isSetupInProgress && isOnline) {
    current = {
      ...current,
      label: `${t('sync_preparing_offline_label', 'Preparing Offline')} (${offlineSetup.progress}%)`,
      description: offlineSetup.message || t('sync_setup_default_desc', 'Caching application shell and storing starter squads for offline use.'),
    };
  } else if (isSetupFailed && isOnline && syncState === 'SYNCED') {
    current = {
      ...current,
      label: t('sync_setup_incomplete_label', 'Offline Setup Incomplete'),
      textColor: 'text-amber-500 dark:text-amber-400',
      bgColor: 'bg-amber-500/10 border-amber-500/20',
      icon: <AlertCircle className="w-3.5 h-3.5 text-amber-500 shrink-0" />,
      description: offlineSetup.error || t('sync_setup_incomplete_desc', 'Essential offline resources could not be cached. Click to retry setup.'),
    };
  }

  if (variant === 'compact') {
    return (
      <>
        <button
          type="button"
          onClick={toggleModal}
          aria-expanded={showModal}
          aria-haspopup="dialog"
          aria-label={current.label}
          suppressHydrationWarning
          className={`relative flex items-center justify-center gap-1.5 bg-[var(--muted)] hover:text-[var(--foreground)] transition-all active:scale-95 duration-150 p-2 sm:p-2.5 rounded-xl text-[var(--muted-foreground)] min-w-[40px] sm:min-w-[44px] min-h-[40px] sm:min-h-[44px] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 before:content-[''] before:absolute before:-inset-1 before:min-w-[44px] before:min-h-[44px] ${showModal ? 'z-[60]' : ''}`}
          title={`${current.label} — ${t('sync_click_for_details', 'Click to toggle details')}`}
          data-testid="sync-indicator-toggle"
        >
          <CloudSyncIcon
            state={syncState}
            spinning={syncState === 'SYNCING' || syncingManual || isSetupInProgress}
            heldCount={heldCount}
            updateAvailable={isUpdateAvailable}
          />
          <span className="hidden sm:inline text-sm truncate" suppressHydrationWarning>{current.label}</span>
        </button>

        {renderModal()}
      </>
    );
  }

  return (
    <>
      <div className="space-y-1.5">
        <button
          type="button"
          onClick={toggleModal}
          aria-expanded={showModal}
          aria-haspopup="dialog"
          suppressHydrationWarning
          className={`flex items-center justify-between w-full px-2.5 py-1.5 rounded-lg border text-caption font-semibold transition-all hover:opacity-90 cursor-pointer shadow-elev1 ${current.bgColor} ${current.textColor} ${showModal ? 'z-[60] relative' : ''}`}
        >
          <span className="flex items-center gap-1.5 truncate">
            <span className={`w-2 h-2 rounded-full shrink-0 ${current.dotColor}`} />
            <span className="truncate" suppressHydrationWarning>{current.label}</span>
          </span>
          {current.icon}
        </button>

        {isUpdateAvailable && (
          <>
            <button
              type="button"
              onClick={applyUpdate}
              className="flex items-center justify-between w-full px-2 py-1 bg-emerald-600/15 hover:bg-emerald-600/25 border border-emerald-500/30 text-emerald-700 dark:text-emerald-400 rounded-lg text-sm font-bold transition-all cursor-pointer"
            >
              <span className="flex items-center gap-1">
                <ArrowUpCircle className="w-3 h-3 text-emerald-500" />
                <span>{t('sync_update_ready', 'Update Ready')}</span>
              </span>
              <span className="underline">{t('sync_apply', 'Apply')}</span>
            </button>
            {onScoringRoute && (
              <p className="px-1 text-xs leading-tight text-muted-foreground">
                {t('sync_applies_after_match', 'Applies after this match — your data is safe.')}
              </p>
            )}
          </>
        )}
      </div>

      {renderModal()}
    </>
  );

  function renderModal() {
    const modalContent = (
      <AnimatePresence>
        {showModal && (
          <div
            className="fixed inset-0 !m-0 z-50 overflow-y-auto overscroll-contain flex justify-center items-start sm:items-center p-2.5 sm:p-4 min-h-full bg-black/60 backdrop-blur-xs select-none"
            onClick={() => setShowModal(false)}
            data-testid="sync-modal-backdrop"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 0 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: -40 }}
              transition={{ duration: 0.2, ease: [0.0, 0.0, 0.2, 1] }}
              drag="y"
              dragConstraints={{ top: 0, bottom: 0 }}
              dragElastic={{ top: 0.6, bottom: 0.05 }}
              onDragEnd={(_, info) => {
                // Swipe-up threshold on drag release: at least 40px upward or velocity < -250
                if (info.offset.y < -40 || (info.offset.y < -20 && info.velocity.y < -250)) {
                  setShowModal(false);
                }
              }}
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchMove}
              onTouchEnd={handleTouchEnd}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm max-h-[calc(100dvh-2rem)] sm:max-h-[90vh] overflow-y-auto bg-[var(--card)] border border-[var(--border)] rounded-2xl p-5 shadow-elev3 space-y-4 text-left touch-pan-y my-auto pb-safe"
              data-testid="sync-modal-content"
            >
              {/* Header */}
              <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
                <div className="flex items-center gap-2">
                  <div className={`p-1.5 rounded-lg ${current.bgColor}`}>{current.icon}</div>
                  <div>
                    <h3 className="font-bold text-sm text-[var(--foreground)]">{t('sync_storage_status', 'Sync & Storage Status')}</h3>
                    <p className="text-xs text-[var(--muted-foreground)]">{t('sync_modal_subtitle', 'Enterprise Offline-First')}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  onPointerDown={(e) => e.stopPropagation()}
                  className="p-1 rounded-lg hover:bg-[var(--muted)] text-[var(--muted-foreground)] transition-colors cursor-pointer"
                  aria-label={t('sync_close_panel', 'Close Information Panel')}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Status Banner */}
              <div className={`p-3 rounded-xl border ${current.bgColor} space-y-1`}>
                <div className="flex items-center gap-2 font-bold text-xs">
                  <span className={`w-2 h-2 rounded-full ${current.dotColor}`} />
                  <span className={current.textColor}>{current.label}</span>
                </div>
                <p className="text-xs text-[var(--muted-foreground)] leading-snug">
                  {current.description}
                </p>
              </div>

              {/* Diagnostic Grid */}
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between p-2 rounded-lg bg-muted/50">
                  <span className="text-[var(--muted-foreground)]">{t('sync_network_adapter', 'Network Adapter:')}</span>
                  <span className="font-semibold flex items-center gap-1">
                    {isOnline ? (
                      <>
                        <Wifi className="w-3.5 h-3.5 text-emerald-500" />
                        <span className="text-emerald-500">{t('sync_connected', 'Connected')}</span>
                      </>
                    ) : (
                      <>
                        <WifiOff className="w-3.5 h-3.5 text-amber-500" />
                        <span className="text-amber-500">{t('sync_disconnected', 'Disconnected')}</span>
                      </>
                    )}
                  </span>
                </div>

                <div className="flex items-center justify-between p-2 rounded-lg bg-muted/50">
                  <span className="text-[var(--muted-foreground)]">{t('sync_pending_outbox', 'Pending Outbox:')}</span>
                  <span className="font-bold text-[var(--foreground)]">
                    {pendingCount} {pendingCount === 1 ? t('sync_operation_one', 'operation') : t('sync_operations', 'operations')}
                  </span>
                </div>

                {heldCount > 0 && (
                  <div className="p-2 rounded-lg bg-muted/50 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--muted-foreground)]">{t('sync_waiting_owner', 'Waiting for another sign-in:')}</span>
                      <span className="font-bold text-[var(--foreground)]">
                        {heldCount} {heldCount === 1 ? t('sync_operation_one', 'operation') : t('sync_operations', 'operations')}
                      </span>
                    </div>
                    <p className="text-caption text-[var(--muted-foreground)]">
                      {t('sync_held_note', 'These belong to a different account used on this device, or could not be accepted under this sign-in. They stay safe on this device and sync when that account is signed in.')}
                    </p>
                  </div>
                )}

                {lastSyncedAt && (
                  <div className="flex items-center justify-between p-2 rounded-lg bg-muted/50">
                    <span className="text-[var(--muted-foreground)]">{t('sync_last_acknowledged', 'Last Acknowledged:')}</span>
                    <span className="text-[var(--foreground)] font-mono text-sm" suppressHydrationWarning>
                      {lastSyncedAt.toLocaleTimeString()}
                    </span>
                  </div>
                )}

                <div className="p-2 rounded-lg bg-muted/50 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--muted-foreground)] flex items-center gap-1">
                      <HardDrive className="w-3.5 h-3.5 text-slate-400" />
                      {t('sync_indexeddb_storage', 'IndexedDB Storage:')}
                    </span>
                    <span className="font-semibold text-[var(--foreground)]">
                      {storageEstimate?.persisted ? t('sync_persisted', 'Persisted') : t('sync_best_effort', 'Best-Effort')}
                    </span>
                  </div>
                  <div className="text-sm text-[var(--muted-foreground)]">
                    {storageEstimate && storageEstimate.quotaMB > 0
                      ? `${storageEstimate.usageMB} ${t('sync_mb_used_of', 'MB used of')} ${storageEstimate.quotaMB} ${t('sync_mb_limit', 'MB limit')}`
                      : t('sync_storage_monitoring', 'Offline database active (monitoring quota)')}
                  </div>
                  {storageEstimate?.isLowSpace && (
                    <div className="text-sm font-semibold text-amber-500">
                      {t('sync_low_space', 'Low storage space — consider exporting a backup.')}
                    </div>
                  )}
                </div>

                <div className="p-2 rounded-lg bg-muted/50 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--muted-foreground)] flex items-center gap-1">
                      <Sparkles className="w-3.5 h-3.5 text-emerald-500" />
                      {t('sync_offline_readiness', 'Offline Readiness:')}
                    </span>
                    <span className={`font-semibold ${isOfflineReady ? 'text-emerald-500' : 'text-amber-500'}`}>
                      {isOfflineReady ? t('sync_verified_ready', 'Verified & Ready') : isSetupInProgress ? `${offlineSetup.progress}%` : t('sync_incomplete', 'Incomplete')}
                    </span>
                  </div>
                  <div className="text-sm text-[var(--muted-foreground)]">
                    {isOfflineReady
                      ? t('sync_readiness_ready_desc', 'App shell, starter squads, and match engine are locally stored for offline use.')
                      : offlineSetup.message || t('sync_readiness_preparing_desc', 'Connecting to prepare offline resources.')}
                  </div>
                </div>
              </div>

              {/* Actions */}
              <div className="pt-2 space-y-2">
                {isSetupFailed && isOnline && (
                  <button
                    type="button"
                    onClick={handleRetryOfflineSetup}
                    onPointerDown={(e) => e.stopPropagation()}
                    disabled={retryingSetup}
                    className="w-full flex items-center justify-center gap-2 py-2 px-3 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs transition-all cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${retryingSetup ? 'animate-spin' : ''}`} />
                    <span>{retryingSetup ? t('sync_retrying_setup', 'Retrying Setup...') : t('sync_retry_setup', 'Retry Offline Setup')}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleManualSync}
                  onPointerDown={(e) => e.stopPropagation()}
                  disabled={!isOnline || syncingManual}
                  className="w-full flex items-center justify-center gap-2 py-2 px-3 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs transition-all cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingManual ? 'animate-spin' : ''}`} />
                  <span>{syncingManual ? t('syncing', 'Syncing...') : t('sync_now', 'Sync Now')}</span>
                </button>

                {isUpdateAvailable && (
                  <button
                    type="button"
                    onClick={applyUpdate}
                    onPointerDown={(e) => e.stopPropagation()}
                    className="w-full flex items-center justify-center gap-2 py-2 px-3 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-all cursor-pointer"
                  >
                    <ArrowUpCircle className="w-3.5 h-3.5" />
                    <span>{onScoringRoute ? t('sync_apply_update_after_match', 'Apply App Update After This Match') : t('sync_apply_update', 'Apply App Update')}</span>
                  </button>
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    );

    if (mounted && typeof document !== 'undefined') {
      return createPortal(modalContent, document.body);
    }
    return modalContent;
  }
}
