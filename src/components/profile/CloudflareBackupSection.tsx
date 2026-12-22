'use client';

import React, { useContext, useState } from 'react';
import { CloudUpload, CloudDownload, AlertCircle, X, RefreshCw } from 'lucide-react';
import { StorageManagerService } from '@/infrastructure/storage/StorageManagerService';
import {
  fetchBackupFromCloudflare,
  getCloudflareBackupUrl,
  saveBackupToCloudflare,
} from '@/infrastructure/storage/CloudflareBackupService';
import { useLanguage } from '@/context/LanguageContext';
import { AuthContext } from '@/context/AuthContext';
import { Entrance } from '@/components/motion/Entrance';

interface CloudflareBackupSectionProps {
  /** Grouped-list mode: parent card owns border/padding. */
  embedded?: boolean;
  onRestoreComplete?: () => void;
  onNotify?: (message: { type: 'success' | 'error' | 'info'; text: string }) => void;
}

interface PendingImport {
  jsonString: string;
  exportedAt?: string;
  dropped: number;
  counts: { matches: number; matchEvents: number; teams: number; tournaments: number; grounds: number };
}

/**
 * Cloudflare KV backup & restore (2026-12-20). Same portable
 * payload and same restore dialog idioms as the local-file
 * section; the copy lives in KV under the signed-in uid, so it
 * survives a lost phone without a Drive account. Firestore
 * remains the live database — this is a snapshot, not sync.
 */
export function CloudflareBackupSection({ onRestoreComplete, onNotify, embedded = false }: CloudflareBackupSectionProps) {
  const { t } = useLanguage();
  const user = useContext(AuthContext)?.user ?? null;
  const [errorNotice, setErrorNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'fetch' | 'restore' | null>(null);
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  const [restoreMode, setRestoreMode] = useState<'merge' | 'replace'>('merge');
  const configured = getCloudflareBackupUrl() !== null;

  const handleNotify = (type: 'success' | 'error' | 'info', text: string) => {
    onNotify?.({ type, text });
    if (type === 'error') setErrorNotice(text);
  };

  const errorText = (error?: string): string => {
    switch (error) {
      case 'no-backup':
        return t('cf_err_no_backup', 'No Cloudflare backup found for this account yet. Save one first.');
      case 'unauthorized':
        return t('cf_err_unauthorized', 'Sign-in expired. Sign in again, then retry.');
      case 'too-large':
        return t('fb_err_too_large', 'That backup file is too large (over 25 MB) to restore.');
      case 'not-configured':
        return t('cf_err_not_configured', 'Cloudflare backup is not available in this deployment.');
      default:
        return t('cf_err_failed', 'Cloudflare backup failed. Check your connection and retry.');
    }
  };

  const handleSave = async () => {
    if (!user) return;
    setBusy('save');
    setErrorNotice(null);
    try {
      const result = await saveBackupToCloudflare(() => user.getIdToken());
      if (!result.ok || !result.stats) {
        handleNotify('error', errorText(result.error));
        return;
      }
      handleNotify(
        'success',
        `${t('cf_saved', 'Backup saved to Cloudflare:')} ${result.stats.matches} ${t('fb_matches', 'matches')}, ${result.stats.teams} ${t('fb_squads', 'squads')}, ${result.stats.tournaments} ${t('fb_tournaments', 'tournaments')}, ${result.stats.grounds} ${t('fb_venues', 'venues')}`,
      );
    } finally {
      setBusy(null);
    }
  };

  const handleFetch = async () => {
    if (!user) return;
    setBusy('fetch');
    setErrorNotice(null);
    try {
      const result = await fetchBackupFromCloudflare(() => user.getIdToken());
      if (!result.ok || !result.jsonString) {
        handleNotify('error', errorText(result.error));
        return;
      }
      const peek = StorageManagerService.peekBackupEnvelope(result.jsonString);
      if (!peek.ok || !peek.counts) {
        handleNotify('error', peek.error || t('fb_err_invalid', 'That file is not a valid Cric Scorer Pro backup.'));
        return;
      }
      setRestoreMode('merge');
      setPendingImport({
        jsonString: result.jsonString,
        exportedAt: peek.exportedAt ?? result.exportedAt,
        dropped: peek.dropped ?? 0,
        counts: peek.counts,
      });
    } finally {
      setBusy(null);
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingImport || !user) return;
    setBusy('restore');
    try {
      // D6: never erase the only copy unprotected.
      if (restoreMode === 'replace') {
        const snapshot = await StorageManagerService.downloadBackupSnapshot('pre-restore-snapshot');
        if (!snapshot.ok) {
          handleNotify(
            'error',
            t('fb_err_snapshot', 'Could not download a safety snapshot of your current data, so the replace restore was cancelled. Your local data was not changed.'),
          );
          setPendingImport(null);
          return;
        }
      }
      const result = await StorageManagerService.importDatabase(pendingImport.jsonString, restoreMode, user.uid);
      if (!result.success) {
        handleNotify('error', result.error || t('fb_err_restore', 'Failed to restore that backup file.'));
        return;
      }
      const { restored, detail } = result;
      const countsText = `${restored.matches} ${t('fb_matches', 'matches')}, ${restored.teams} ${t('fb_squads', 'squads')}, ${restored.tournaments} ${t('fb_tournaments', 'tournaments')}, ${restored.grounds} ${t('fb_venues', 'venues')}`;
      handleNotify(
        'success',
        restoreMode === 'replace'
          ? `${t('fb_restore_replaced', 'Restore completed (replaced):')} ${countsText}. ${t('fb_restore_replaced_suffix', 'A snapshot of your previous data was downloaded to this device first.')}`
          : `${t('fb_restore_merged', 'Restore completed (merged):')} ${countsText} — ${detail.added} ${t('fb_added', 'added')}, ${detail.updated} ${t('fb_updated', 'updated')}, ${detail.skipped} ${t('fb_kept_newer', 'kept as newer local copies')}`,
      );
      setPendingImport(null);
      onRestoreComplete?.();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      data-testid="cloudflare-backup-section"
      className={embedded ? "space-y-2.5" : "bg-[var(--card)] rounded-2xl border border-[var(--hairline)] p-4 shadow-elev1 space-y-2.5"}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <div className="w-9 h-9 rounded-lg bg-orange-500/15 flex items-center justify-center shrink-0">
            <CloudUpload className="w-5 h-5 text-orange-600 dark:text-orange-400 stroke-[1.75]" />
          </div>
          <div className="min-w-0">
            <h3 className="font-bold text-base text-[var(--foreground)] leading-tight break-words">{t('cf_title', 'Backup & Restore (Cloudflare)')}</h3>
            <p className="text-caption text-[var(--muted-foreground)] leading-snug line-clamp-2">
              {t('cf_desc', 'Your backup snapshot stored in Cloudflare under your account — restore it on any device you sign in on.')}
            </p>
          </div>
        </div>
        <div className="shrink-0">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-caption font-semibold bg-orange-500/15 text-orange-600 dark:text-orange-400 border border-orange-500/30">
            {t('cf_badge', 'Cloudflare')}
          </span>
        </div>
      </div>

      {errorNotice && (
        <div className="p-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-caption text-red-600 dark:text-red-400 flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="flex-1 text-base leading-relaxed">{errorNotice}</div>
          <button
            type="button"
            onClick={() => setErrorNotice(null)}
            className="text-red-500 hover:text-red-700 transition-colors p-0.5"
            aria-label={t('dismiss_error', 'Dismiss error')}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {!user ? (
        <p className="text-caption text-[var(--muted-foreground)]">
          {t('cf_sign_in_first', 'Sign in to save or restore a Cloudflare backup.')}
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            data-testid="cloudflare-backup-save-button"
            onClick={handleSave}
            disabled={busy !== null || !configured}
            className="px-2 py-2 min-h-[44px] justify-center rounded-lg bg-orange-600 hover:bg-orange-700 active:bg-orange-800 disabled:opacity-50 text-white font-semibold text-caption inline-flex items-center gap-2 transition-colors shadow-elev2"
          >
            {busy === 'save' ? <RefreshCw className="w-4 h-4 animate-spin" /> : <CloudUpload className="w-4 h-4" />}
            <span>{busy === 'save' ? t('cf_saving', 'Saving…') : t('cf_save', 'Save to Cloudflare')}</span>
          </button>
          <button
            type="button"
            data-testid="cloudflare-backup-restore-button"
            onClick={handleFetch}
            disabled={busy !== null || !configured}
            className="px-2 py-2 min-h-[44px] justify-center rounded-lg bg-[var(--card)] hover:bg-[var(--muted)] border border-[var(--hairline)] disabled:opacity-50 text-[var(--foreground)] font-semibold text-caption inline-flex items-center gap-2 transition-colors shadow-elev1"
          >
            {busy === 'fetch' ? <RefreshCw className="w-4 h-4 animate-spin" /> : <CloudDownload className="w-4 h-4" />}
            <span>{busy === 'fetch' ? t('cf_fetching', 'Fetching…') : t('cf_restore', 'Restore from Cloudflare')}</span>
          </button>
        </div>
      )}
      {user && !configured && (
        <p className="text-caption text-[var(--muted-foreground)]">{errorText('not-configured')}</p>
      )}

      {pendingImport && (
        <Entrance fadeOnly
          data-testid="cloudflare-restore-confirmation-modal"
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-[var(--card)] border border-[var(--hairline)] rounded-xl max-w-md w-full p-4 shadow-elev3 space-y-3">
            <div className="flex items-center justify-between pb-3">
              <h4 className="font-bold text-base text-[var(--foreground)]">{t('cf_restore_title', 'Restore from Cloudflare Backup')}</h4>
              <button
                type="button"
                onClick={() => busy !== 'restore' && setPendingImport(null)}
                className="p-1 rounded-md text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
                aria-label={t('close_dialog', 'Close dialog')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3 text-caption text-[var(--muted-foreground)]">
              {pendingImport.exportedAt && (
                <p className="text-base">
                  {t('fb_exported', 'Exported')} {new Date(pendingImport.exportedAt).toLocaleString()}
                </p>
              )}
              <p className="text-base leading-relaxed">
                {pendingImport.counts.matches} {t('fb_matches', 'matches')} · {pendingImport.counts.matchEvents} {t('fb_ball_events', 'ball-by-ball events')} ·{' '}
                {pendingImport.counts.teams} {t('fb_squads', 'squads')} · {pendingImport.counts.tournaments} {t('fb_tournaments', 'tournaments')} ·{' '}
                {pendingImport.counts.grounds} {t('fb_venues', 'venues')}
              </p>
              {pendingImport.dropped > 0 && (
                <p className="text-base leading-relaxed text-amber-600 dark:text-amber-400">
                  {pendingImport.dropped} {t('fb_dropped_invalid', 'invalid record(s) in the file were dropped as unsafe')}
                </p>
              )}
              <div className="space-y-2 pt-1">
                <label className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${restoreMode === 'merge' ? 'border-blue-500 bg-blue-500/10' : 'border-[var(--hairline)] bg-[var(--background)] hover:bg-muted/40'}`}>
                  <input type="radio" name="cloudflareRestoreMode" value="merge" checked={restoreMode === 'merge'} onChange={() => setRestoreMode('merge')} className="mt-0.5 text-blue-600 focus-visible:ring-blue-500" />
                  <div>
                    <span className="font-bold text-md text-[var(--foreground)] block">{t('fb_merge_title', 'Merge with Local Data (Recommended)')}</span>
                    <span className="text-sm text-[var(--muted-foreground)]">{t('fb_merge_desc', 'Adds new records and updates only where the file copy is newer — newer local records are never overwritten.')}</span>
                  </div>
                </label>
                <label className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${restoreMode === 'replace' ? 'border-amber-500 bg-amber-500/10' : 'border-[var(--hairline)] bg-[var(--background)] hover:bg-muted/40'}`}>
                  <input type="radio" name="cloudflareRestoreMode" value="replace" checked={restoreMode === 'replace'} onChange={() => setRestoreMode('replace')} className="mt-0.5 text-amber-600 focus-visible:ring-amber-500" />
                  <div>
                    <span className="font-bold text-md text-amber-600 dark:text-amber-400 block">{t('fb_replace_title', 'Replace Local Data Completely')}</span>
                    <span className="text-sm text-[var(--muted-foreground)]">{t('fb_replace_desc', 'Clears current local database tables and replaces them entirely with this file. A snapshot of your current data is downloaded to this device before anything is erased.')}</span>
                  </div>
                </label>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2.5 pt-3">
              <button
                type="button"
                onClick={() => setPendingImport(null)}
                disabled={busy === 'restore'}
                className="px-3.5 py-1.5 rounded-xl border border-[var(--hairline)] bg-[var(--background)] hover:bg-[var(--muted)] text-[var(--foreground)] text-md font-medium transition-colors"
              >
                {t('cancel', 'Cancel')}
              </button>
              <button
                type="button"
                data-testid="cloudflare-confirm-restore-button"
                onClick={handleConfirmRestore}
                disabled={busy === 'restore'}
                className={`px-4 py-1.5 rounded-xl text-white font-semibold text-caption inline-flex items-center gap-1.5 transition-colors shadow-elev2 disabled:opacity-50 ${restoreMode === 'replace' ? 'bg-amber-600 hover:bg-amber-700' : 'bg-emerald-600 hover:bg-emerald-700'}`}
              >
                {busy === 'restore' ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : null}
                <span>{busy === 'restore' ? t('fb_restoring', 'Restoring…') : restoreMode === 'replace' ? t('fb_replace_restore', 'Replace & Restore') : t('fb_restore_merge', 'Restore (Merge)')}</span>
              </button>
            </div>
          </div>
        </Entrance>
      )}
    </div>
  );
}
