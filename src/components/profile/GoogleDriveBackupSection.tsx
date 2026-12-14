'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  GoogleDriveService,
  DriveBackupFile,
  BackupPayload,
  DriveRestoreSummary,
} from '@/infrastructure/storage/GoogleDriveService';
import { useLanguage } from '@/context/LanguageContext';
import { StorageManagerService } from '@/infrastructure/storage/StorageManagerService';
import { ConfirmationDialog } from '@/components/overlay/ConfirmationDialog';
import { Entrance } from '@/components/motion/Entrance';
import {
  HardDrive,
  RefreshCw,
  Upload,
  Download,
  Trash2,
  CheckCircle2,
  AlertCircle,
  FileText,
  Calendar,
  ShieldCheck,
  ChevronRight,
  Database,
  X,
} from 'lucide-react';

interface GoogleDriveBackupSectionProps {
  userUid?: string | null;
  onRestoreComplete?: () => void;
  onNotify?: (message: { type: 'success' | 'error' | 'info'; text: string }) => void;
}

export function GoogleDriveBackupSection({
  userUid,
  onRestoreComplete,
  onNotify,
}: GoogleDriveBackupSectionProps) {
  const { t } = useLanguage();

  const [isDriveConfigured, setIsDriveConfigured] = useState<boolean>(false);
  const [backups, setBackups] = useState<DriveBackupFile[]>([]);
  const [isLoadingBackups, setIsLoadingBackups] = useState<boolean>(false);
  const [isBackingUp, setIsBackingUp] = useState<boolean>(false);
  const [isRestoringId, setIsRestoringId] = useState<string | null>(null);
  const [isDeletingId, setIsDeletingId] = useState<string | null>(null);
  const [backupToDelete, setBackupToDelete] = useState<DriveBackupFile | null>(null);
  const [lastBackupTime, setLastBackupTime] = useState<string | null>(null);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);

  // Restore Modal State
  const [selectedBackupForRestore, setSelectedBackupForRestore] = useState<DriveBackupFile | null>(null);
  const [restoreMode, setRestoreMode] = useState<'merge' | 'replace'>('merge');

  // Check configuration on mount
  useEffect(() => {
    setIsDriveConfigured(GoogleDriveService.isDriveConfigured());
  }, []);

  const handleNotify = useCallback(
    (type: 'success' | 'error' | 'info', text: string) => {
      if (type === 'error') {
        setErrorNotice(text);
      } else {
        setErrorNotice(null);
      }
      onNotify?.({ type, text });
    },
    [onNotify]
  );

  /**
   * Refreshes the list of backups stored in Google Drive.
   */
  const handleListBackups = useCallback(async () => {
    setIsLoadingBackups(true);
    setErrorNotice(null);
    try {
      const token = await GoogleDriveService.requestAccessToken();
      const files = await GoogleDriveService.listBackups(token);
      setBackups(files);
      if (files.length > 0 && files[0].createdTime) {
        setLastBackupTime(files[0].createdTime);
      }
    } catch (err: any) {
      console.warn('[GoogleDriveBackupSection] List backups error:', err);
      handleNotify('error', err?.message || t('gd_err_list', 'Failed to list Google Drive backups.'));
    } finally {
      setIsLoadingBackups(false);
    }
  }, [handleNotify]);

  /**
   * Creates a snapshot of all local data and uploads it to Google Drive.
   */
  const handleCreateBackup = async () => {
    setIsBackingUp(true);
    setErrorNotice(null);
    try {
      const token = await GoogleDriveService.requestAccessToken();
      const payload: BackupPayload = await GoogleDriveService.createBackupPayload(userUid || undefined);
      const uploaded = await GoogleDriveService.uploadBackup(token, payload);

      setLastBackupTime(new Date().toISOString());
      handleNotify('success', `${t('gd_backup_word', 'Backup')} "${uploaded.name}" ${t('gd_saved_suffix', 'successfully saved to Google Drive.')}`);
      // Refresh list immediately
      await handleListBackups();
    } catch (err: any) {
      console.error('[GoogleDriveBackupSection] Backup creation failed:', err);
      handleNotify('error', err?.message || t('gd_err_save', 'Failed to save backup to Google Drive.'));
    } finally {
      setIsBackingUp(false);
    }
  };

  /**
   * Restores data from the selected backup file into IndexedDB.
   */
  const handleConfirmRestore = async () => {
    if (!selectedBackupForRestore) return;

    setIsRestoringId(selectedBackupForRestore.id);
    setErrorNotice(null);
    try {
      // D6: before a replace restore erases the local tables,
      // download a snapshot of the current data to this device.
      // If the snapshot cannot be created, abort — never erase
      // the only copy unprotected.
      if (restoreMode === 'replace') {
        const snapshot = await StorageManagerService.downloadBackupSnapshot('pre-restore-snapshot');
        if (!snapshot.ok) {
          throw new Error(
            t('fb_err_snapshot', 'Could not download a safety snapshot of your current data, so the replace restore was cancelled. Your local data was not changed.'),
          );
        }
      }

      const token = await GoogleDriveService.requestAccessToken();
      const knownSize = selectedBackupForRestore.size
        ? Number(selectedBackupForRestore.size)
        : NaN;
      const backupData = await GoogleDriveService.downloadBackup(
        token,
        selectedBackupForRestore.id,
        Number.isFinite(knownSize) && knownSize > 0 ? knownSize : undefined,
      );

      const summary: DriveRestoreSummary = await GoogleDriveService.restoreToIndexedDb(backupData, {
        mode: restoreMode,
        expectedUserUid: userUid || undefined,
      });

      setSelectedBackupForRestore(null);
      onRestoreComplete?.();

      const details = [
        `${summary.matchesCount} ${t('fb_matches', 'matches')}`,
        `${summary.teamsCount} ${t('fb_squads', 'squads')}`,
        `${summary.tournamentsCount} ${t('fb_tournaments', 'tournaments')}`,
        `${summary.groundsCount ?? 0} ${t('fb_venues', 'venues')}`,
      ].join(', ');

      handleNotify(
        'success',
        restoreMode === 'replace'
          ? `${t('fb_restore_replaced', 'Restore completed (replaced):')} ${details}. ${t('fb_restore_replaced_suffix', 'A snapshot of your previous data was downloaded to this device first.')}`
          : `${t('fb_restore_merged', 'Restore completed (merged):')} ${details}`,
      );
      // Bug Hunt 6 BH6-23: records validation dropped are
      // surfaced, exactly like the file restore — a trimmed
      // import is never a silent surprise.
      if (summary.dropped > 0) {
        handleNotify('info', `${summary.dropped} ${t('gd_dropped_invalid', 'invalid record(s) in the backup were dropped as unsafe')}`);
      }
    } catch (err: any) {
      console.error('[GoogleDriveBackupSection] Restore failed:', err);
      handleNotify('error', err?.message || t('gd_err_restore', 'Failed to restore backup from Google Drive.'));
    } finally {
      setIsRestoringId(null);
    }
  };

  /**
   * Permanently deletes a backup file from Google Drive.
   */
  const handleDeleteBackup = (file: DriveBackupFile) => {
    setBackupToDelete(file);
  };

  const executeDeleteBackup = async () => {
    if (!backupToDelete) return;
    const file = backupToDelete;
    setBackupToDelete(null);

    setIsDeletingId(file.id);
    setErrorNotice(null);
    try {
      const token = await GoogleDriveService.requestAccessToken();
      await GoogleDriveService.deleteBackup(token, file.id);
      setBackups((prev) => prev.filter((b) => b.id !== file.id));
      handleNotify('info', `${t('gd_backup_word', 'Backup')} "${file.name}" ${t('gd_deleted_suffix', 'deleted from Google Drive.')}`);
    } catch (err: any) {
      console.error('[GoogleDriveBackupSection] Delete failed:', err);
      handleNotify('error', err?.message || t('gd_err_delete', 'Failed to delete backup from Google Drive.'));
    } finally {
      setIsDeletingId(null);
    }
  };

  /**
   * Helper to format file size in human-readable units.
   */
  const formatFileSize = (bytesStr?: string) => {
    if (!bytesStr) return t('gd_json_archive', 'JSON Archive');
    const bytes = Number(bytesStr);
    if (isNaN(bytes) || bytes <= 0) return t('gd_json_archive', 'JSON Archive');
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  /**
   * Helper to format date strings.
   */
  const formatDate = (dateStr?: string) => {
    if (!dateStr) return t('gd_unknown_date', 'Unknown date');
    try {
      const d = new Date(dateStr);
      return d.toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return dateStr;
    }
  };

  return (
    <div
      data-testid="google-drive-backup-section"
      className="bg-[var(--card)] rounded-xl border border-[var(--border)] p-2.5 sm:p-3 shadow-elev1 space-y-2.5"
    >
      <ConfirmationDialog
        open={!!backupToDelete}
        destructive
        title={backupToDelete ? `${t('gd_delete_confirm_pre', 'Permanently delete backup')} "${backupToDelete.name}"?` : ''}
        description={t('gd_delete_desc', 'This backup will be removed from Google Drive. This cannot be undone.')}
        confirmLabel={t('delete', 'Delete')}
        onConfirm={executeDeleteBackup}
        onCancel={() => setBackupToDelete(null)}
      />
      {/* ── CARD HEADER ── */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <div className="w-9 h-9 rounded-lg bg-blue-500/15 border border-blue-500/30 flex items-center justify-center shrink-0">
            <HardDrive className="w-5 h-5 text-blue-600 dark:text-blue-400 stroke-[1.75]" />
          </div>
          <div className="min-w-0">
            <h3 className="font-bold text-base text-[var(--foreground)] leading-tight break-words">
              {t('google_drive_backup_title', 'Google Drive Archive & Disaster Recovery')}
            </h3>
            <p className="text-caption text-[var(--muted-foreground)] line-clamp-2">
              {t(
                'google_drive_backup_desc',
                'Create disaster-recovery snapshots and restore your cricket history on any device'
              )}
            </p>
          </div>
        </div>

        {/* Status Badge */}
        <div className="shrink-0">
          {isDriveConfigured ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-caption font-semibold bg-blue-500/15 text-blue-600 dark:text-blue-400 border border-blue-500/30">
              <CheckCircle2 className="w-3.5 h-3.5 text-blue-500" />
              <span>{t('gd_drive_ready', 'Drive Ready')}</span>
            </span>
          ) : (
            <span
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-caption font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30"
              title={t('gd_oauth_title', 'Set NEXT_PUBLIC_GOOGLE_CLIENT_ID to enable Google Drive OAuth')}
            >
              <AlertCircle className="w-3.5 h-3.5 text-amber-500" />
              <span>{t('gd_oauth_notice', 'OAuth Client Notice')}</span>
            </span>
          )}
        </div>
      </div>

      {/* ── INLINE ERROR ALERT ── */}
      {errorNotice && (
        <div
          data-testid="drive-error-notice"
          className="p-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-caption text-red-600 dark:text-red-400 flex items-start gap-2"
        >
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

      {/* ── ACTION BUTTONS ── */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          data-testid="backup-now-button"
          onClick={handleCreateBackup}
          disabled={isBackingUp || isRestoringId !== null}
          className="px-2 py-2 min-h-[44px] justify-center rounded-lg bg-blue-600 hover:bg-blue-700 active:bg-blue-800 disabled:opacity-50 text-white font-semibold text-caption inline-flex items-center gap-2 transition-colors shadow-elev2"
        >
          {isBackingUp ? (
            <>
              <RefreshCw className="w-4 h-4 animate-spin" />
              <span>{t('gd_saving', 'Saving to Drive...')}</span>
            </>
          ) : (
            <>
              <Upload className="w-4 h-4" />
              <span>{t('gd_save_snapshot', 'Save Snapshot to Drive')}</span>
            </>
          )}
        </button>

        <button
          type="button"
          data-testid="refresh-backups-button"
          onClick={handleListBackups}
          disabled={isLoadingBackups || isBackingUp}
          className="px-2 py-2 min-h-[44px] justify-center rounded-lg border border-[var(--border)] bg-[var(--background)] hover:bg-[var(--muted)] text-[var(--foreground)] text-caption font-medium inline-flex items-center gap-1.5 transition-colors"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoadingBackups ? 'animate-spin' : ''}`} />
          <span>{backups.length > 0 ? t('gd_refresh_archives', 'Refresh Archives') : t('gd_view_archives', 'View Drive Archives')}</span>
        </button>
      </div>

      {/* ── BACKUPS LIST ── */}
      {backups.length > 0 ? (
        <div data-testid="backups-list" className="space-y-2 pt-2 border-t border-[var(--border)]">
          <div className="flex items-center justify-between text-caption text-[var(--muted-foreground)] px-1">
            <span className="font-semibold text-base text-[var(--foreground)]">
              {t('gd_available_snapshots', 'Available Drive Snapshots')} ({backups.length})
            </span>
            {lastBackupTime && (
              <span className="text-sm">{t('gd_latest', 'Latest:')} {formatDate(lastBackupTime)}</span>
            )}
          </div>

          <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
            {backups.map((file) => (
              <div
                key={file.id}
                data-testid={`backup-item-${file.id}`}
                className="p-2.5 rounded-lg bg-muted/40 border border-[var(--border)] flex items-center justify-between gap-3 transition-colors hover:bg-muted/60"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <FileText className="w-4 h-4 text-blue-500 shrink-0" />
                    <p className="font-semibold text-md text-[var(--foreground)] truncate">
                      {file.name}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 text-sm text-[var(--muted-foreground)] mt-1 ml-6">
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="w-3 h-3 text-[var(--muted-foreground)]" />
                      {formatDate(file.createdTime)}
                    </span>
                    <span>•</span>
                    <span>{formatFileSize(file.size)}</span>
                  </div>
                </div>

                {/* Actions */}
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    data-testid={`restore-backup-button-${file.id}`}
                    onClick={() => setSelectedBackupForRestore(file)}
                    disabled={isRestoringId !== null || isDeletingId === file.id}
                    className="px-2.5 py-1.5 rounded-lg border border-blue-500/30 bg-blue-500/10 hover:bg-blue-500/20 text-blue-600 dark:text-blue-400 text-base font-semibold inline-flex items-center gap-1 transition-colors disabled:opacity-50"
                  >
                    {isRestoringId === file.id ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        <span>{t('gd_restoring', 'Restoring...')}</span>
                      </>
                    ) : (
                      <>
                        <Download className="w-3.5 h-3.5" />
                        <span>{t('gd_restore', 'Restore')}</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    data-testid={`delete-backup-button-${file.id}`}
                    onClick={() => handleDeleteBackup(file)}
                    disabled={isDeletingId !== null || isRestoringId === file.id}
                    className="p-1.5 rounded-lg hover:bg-red-500/10 text-[var(--muted-foreground)] hover:text-red-500 transition-colors disabled:opacity-50"
                    title={t('gd_delete_title', 'Delete backup from Google Drive')}
                    aria-label={t('gd_delete_aria', 'Delete backup')}
                  >
                    {isDeletingId === file.id ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin text-red-500" />
                    ) : (
                      <Trash2 className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <details className="group bg-muted/20 rounded-lg px-2.5 py-1.5 border border-[var(--border)] text-caption text-[var(--muted-foreground)]">
          <summary className="font-medium text-[var(--foreground)] text-caption flex items-center gap-1.5 cursor-pointer select-none min-h-[32px]">
            <ShieldCheck className="w-4 h-4 text-blue-500 shrink-0" />
            <span className="truncate">{t('gd_recovery_title', 'Disaster Recovery & Independent Snapshot Archive')}</span>
          </summary>
          <p className="text-sm leading-relaxed pb-1">
            {t('gd_recovery_desc', 'Google Drive backups are self-contained JSON archives stored directly in your Google Drive under least-privilege permissions. You can restore your complete database on any device or browser even without server connectivity.')}
          </p>
        </details>
      )}

      {/* ── RESTORE CONFIRMATION MODAL ── */}
      {selectedBackupForRestore && (
        <Entrance fadeOnly
          data-testid="restore-confirmation-modal"
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-[var(--card)] border border-[var(--border)] rounded-xl max-w-md w-full p-4 shadow-elev3 space-y-3">
            <div className="flex items-center justify-between pb-3 border-b border-[var(--border)]">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-blue-500/15 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                  <Database className="w-4 h-4" />
                </div>
                <h4 className="font-bold text-base text-[var(--foreground)]">{t('gd_restore_title', 'Restore from Google Drive')}</h4>
              </div>
              <button
                type="button"
                onClick={() => setSelectedBackupForRestore(null)}
                className="p-1 rounded-md text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
                aria-label={t('close_dialog', 'Close dialog')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-caption text-[var(--muted-foreground)]">
              <p className="text-md text-[var(--foreground)] font-medium">
                {t('gd_restore_snapshot_label', 'Restore snapshot:')} <span className="font-semibold">{selectedBackupForRestore.name}</span>
              </p>
              <p className="text-base leading-relaxed">
                {t('fb_choose_restore', 'Choose how you want to restore this archive into your local IndexedDB storage:')}
              </p>

              {/* Mode Selection */}
              <div className="space-y-2 pt-1">
                <label
                  className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${
                    restoreMode === 'merge'
                      ? 'border-blue-500 bg-blue-500/10'
                      : 'border-[var(--border)] bg-[var(--background)] hover:bg-muted/40'
                  }`}
                >
                  <input
                    type="radio"
                    name="restoreMode"
                    value="merge"
                    checked={restoreMode === 'merge'}
                    onChange={() => setRestoreMode('merge')}
                    className="mt-0.5 text-blue-600 focus-visible:ring-blue-500"
                  />
                  <div>
                    <span className="font-bold text-md text-[var(--foreground)] block">
                      {t('fb_merge_title', 'Merge with Local Data (Recommended)')}
                    </span>
                    <span className="text-sm text-[var(--muted-foreground)]">
                      {t('gd_merge_desc', 'Upserts matches, squads, and tournaments from the backup without deleting newer local records.')}
                    </span>
                  </div>
                </label>

                <label
                  className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${
                    restoreMode === 'replace'
                      ? 'border-amber-500 bg-amber-500/10'
                      : 'border-[var(--border)] bg-[var(--background)] hover:bg-muted/40'
                  }`}
                >
                  <input
                    type="radio"
                    name="restoreMode"
                    value="replace"
                    checked={restoreMode === 'replace'}
                    onChange={() => setRestoreMode('replace')}
                    className="mt-0.5 text-amber-600 focus-visible:ring-amber-500"
                  />
                  <div>
                    <span className="font-bold text-md text-amber-600 dark:text-amber-400 block">
                      {t('fb_replace_title', 'Replace Local Data Completely')}
                    </span>
                    <span className="text-sm text-[var(--muted-foreground)]">
                      {t('gd_replace_desc', 'Clears current local database tables and replaces them entirely with the exact snapshot from this backup.')}
                    </span>
                  </div>
                </label>
              </div>
            </div>

            {/* Modal Actions */}
            <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[var(--border)]">
              <button
                type="button"
                onClick={() => setSelectedBackupForRestore(null)}
                disabled={isRestoringId !== null}
                className="px-3.5 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--background)] hover:bg-[var(--muted)] text-[var(--foreground)] text-md font-medium transition-colors"
              >
                {t('cancel', 'Cancel')}
              </button>
              <button
                type="button"
                data-testid="confirm-restore-button"
                onClick={handleConfirmRestore}
                disabled={isRestoringId !== null}
                className="px-4 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold text-caption inline-flex items-center gap-1.5 transition-colors shadow-elev2 disabled:opacity-50"
              >
                {isRestoringId ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>{t('gd_restoring_data', 'Restoring Data...')}</span>
                  </>
                ) : (
                  <>
                    <Download className="w-3.5 h-3.5" />
                    <span>{t('gd_confirm_restore', 'Confirm Restore')}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </Entrance>
      )}
    </div>
  );
}
