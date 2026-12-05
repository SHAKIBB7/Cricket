'use client';

import React, { useState } from 'react';
import { UserX } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { ConfirmationDialog } from '@/components/overlay/ConfirmationDialog';
import { UnifiedModal } from '@/components/overlay/UnifiedModal';
import { DangerZoneClearButton } from './DangerZoneClearButton';
import type { AccountDeletionResult } from '@/infrastructure/auth/AccountDeletionService';

interface DeleteAccountSectionProps {
  onNotify?: (message: { type: 'success' | 'error' | 'info'; text: string }) => void;
  /** Called after a successful deletion (the service has
   * already signed the user out) — the page redirects home. */
  onDeleted?: () => void;
}

type Stage =
  | 'idle'
  | 'confirm'
  | 'hold'
  | 'deleting'
  | 'failed'
  | 'recent-login'
  | 'error';

/** Machine collection name → i18n key for the failure summary. */
const COLLECTION_LABEL_KEYS: Record<string, string> = {
  matches: 'profile_delete_col_matches',
  liveMatches: 'profile_delete_col_live',
  teams: 'profile_delete_col_teams',
  tournaments: 'profile_delete_col_tournaments',
  grounds: 'profile_delete_col_grounds',
  profile: 'profile_delete_col_profile',
};

/**
 * Wave Y1 (audit #25): the danger zone's account-deletion
 * block. Two-step confirmation, escalated one notch over the
 * local wipe: a destructive ConfirmationDialog first, then a
 * 5-second hold-to-confirm (the local wipe's 3-second hold
 * button, reused with deletion copy) before
 * AccountDeletionService runs. Failure states are honest and
 * specific: a partial cloud failure names the collections and
 * states the account was NOT deleted; a
 * requires-recent-login rejection asks for a fresh sign-in
 * instead of pretending a retry will work.
 */
export function DeleteAccountSection({ onNotify, onDeleted }: DeleteAccountSectionProps) {
  const { t } = useLanguage();
  const [stage, setStage] = useState<Stage>('idle');
  const [failedCollections, setFailedCollections] = useState<string[]>([]);

  const runDeletion = async () => {
    setStage('deleting');
    let result: AccountDeletionResult;
    try {
      // Dynamic import: the service pulls the Firestore SDK —
      // keep it out of the profile route's initial bundle, the
      // same discipline as UserProfileService on this page.
      const { AccountDeletionService } = await import(
        '@/infrastructure/auth/AccountDeletionService'
      );
      result = await AccountDeletionService.deleteAccount();
    } catch {
      result = { status: 'error', message: 'Account deletion failed.' };
    }

    switch (result.status) {
      case 'deleted':
        onNotify?.({
          type: 'success',
          text: t('profile_delete_account_success', 'Your account and cloud data have been permanently deleted.'),
        });
        // Wave Y2: the account IS deleted, but the Supabase
        // mirror cleanup failed — say so honestly instead of
        // letting the success copy claim a clean sweep.
        if (result.warnings?.includes('supabaseMirror')) {
          onNotify?.({
            type: 'info',
            text: t(
              'profile_delete_account_mirror_warning',
              'Note: the backup mirror copy of your data could not be reached, so those mirrored copies may be removed later.',
            ),
          });
        }
        // Bug Hunt 6 BH6-46/BH6-47: same honesty for the push
        // subscription cleanup — the account IS deleted, but a
        // subscription document may have survived as an orphan.
        if (result.warnings?.includes('pushSubscription')) {
          onNotify?.({
            type: 'info',
            text: t(
              'profile_delete_account_push_warning',
              'Note: your push notification subscription could not be fully removed, so an orphaned subscription record may remain.',
            ),
          });
        }
        onDeleted?.();
        break;
      case 'cloud-delete-failed': {
        setFailedCollections(result.failedCollections);
        setStage('failed');
        const names = result.failedCollections
          .map((name) => t(COLLECTION_LABEL_KEYS[name] ?? name, name))
          .join(', ');
        onNotify?.({
          type: 'error',
          text: t(
            'profile_delete_account_failed',
            'Some cloud data could not be deleted ({collections}). Your account was NOT deleted — check your connection and try again.',
          ).replace('{collections}', names),
        });
        break;
      }
      case 'requires-recent-login':
        setStage('recent-login');
        onNotify?.({
          type: 'error',
          text: t(
            'profile_delete_account_recent_login',
            'For security, Firebase needs a recent sign-in before an account can be deleted. Sign out, sign in again, then retry the deletion.',
          ),
        });
        break;
      default:
        setStage('error');
        onNotify?.({
          type: 'error',
          text: t('profile_delete_account_error', 'Account deletion failed. Please try again.'),
        });
    }
  };

  return (
    <div className="pt-3 mt-1 border-t border-red-500/20 space-y-3">
      <p className="font-medium text-[var(--foreground)] text-[12px]">
        {t(
          'profile_delete_account_details',
          'Unlike the local clear above, this also deletes your cloud data and the account itself. It is permanent and cannot be undone.',
        )}
      </p>
      <ul className="list-disc list-inside space-y-1 text-[11px] opacity-90 pl-1 text-red-600/90 dark:text-red-400/90">
        <li>
          {t(
            'profile_delete_account_item_cloud',
            'All cloud records in Firebase: matches, live broadcasts, teams, tournaments, grounds, and your profile',
          )}
        </li>
        <li>
          {t(
            'profile_delete_account_item_local',
            'Everything on this device, exactly like the local clear above',
          )}
        </li>
        <li>
          {t(
            'profile_delete_account_item_login',
            'Your sign-in itself — the account will no longer exist',
          )}
        </li>
      </ul>

      {stage === 'failed' && (
        <p className="text-[11px] font-medium text-red-600 dark:text-red-400" role="alert">
          {t(
            'profile_delete_account_failed',
            'Some cloud data could not be deleted ({collections}). Your account was NOT deleted — check your connection and try again.',
          ).replace(
            '{collections}',
            failedCollections
              .map((name) => t(COLLECTION_LABEL_KEYS[name] ?? name, name))
              .join(', '),
          )}
        </p>
      )}
      {stage === 'recent-login' && (
        <p className="text-[11px] font-medium text-amber-600 dark:text-amber-400" role="alert">
          {t(
            'profile_delete_account_recent_login',
            'For security, Firebase needs a recent sign-in before an account can be deleted. Sign out, sign in again, then retry the deletion.',
          )}
        </p>
      )}

      <div className="pt-1">
        <button
          type="button"
          onClick={() => setStage('confirm')}
          disabled={stage === 'deleting'}
          className="inline-flex items-center gap-2 px-4 py-2 min-h-[38px] rounded-xl border border-red-500/50 text-red-600 dark:text-red-400 font-bold text-caption hover:bg-red-500/10 transition-colors disabled:opacity-60"
        >
          <UserX className="w-4 h-4" />
          {stage === 'failed' || stage === 'recent-login' || stage === 'error'
            ? t('profile_delete_account_retry', 'Try again')
            : t('profile_delete_account', 'Delete account & cloud data')}
        </button>
      </div>

      {/* Step 1: the standard destructive confirmation dialog. */}
      <ConfirmationDialog
        open={stage === 'confirm'}
        destructive
        title={t('profile_delete_account_confirm_title', 'Delete your account permanently?')}
        description={t(
          'profile_delete_account_confirm_desc',
          'This is permanent and cannot be undone. Your local data, every cloud record, and your sign-in itself will be deleted. There is no recovery after this.',
        )}
        confirmLabel={t('profile_delete_account_confirm_cta', 'Continue to final step')}
        onConfirm={() => setStage('hold')}
        onCancel={() => setStage('idle')}
      />

      {/* Step 2: hold-to-confirm, escalated (5 s vs the local
          wipe's 3 s) because this erases the account itself. */}
      <UnifiedModal
        open={stage === 'hold' || stage === 'deleting'}
        onClose={() => stage !== 'deleting' && setStage('idle')}
        tier="critical"
        ariaLabel={t('profile_delete_account_hold_title', 'Final step — hold to delete')}
        dismissOnBackdrop={stage !== 'deleting'}
      >
        <div className="p-5 space-y-4">
          <h2 className="text-lg font-semibold">
            {t('profile_delete_account_hold_title', 'Final step — hold to delete')}
          </h2>
          <p className="text-sm text-[var(--muted-foreground)]">
            {t(
              'profile_delete_account_hold_desc',
              'Press and hold the button for 5 seconds to permanently delete your account and all of its cloud data.',
            )}
          </p>
          <DangerZoneClearButton
            onConfirm={runDeletion}
            isClearing={stage === 'deleting'}
            holdDurationMs={5000}
            label={t('profile_delete_account_hold_label', 'Delete My Account')}
            busyLabel={t('profile_delete_account_busy', 'Deleting account...')}
            className="w-full"
          />
          <button
            type="button"
            onClick={() => setStage('idle')}
            disabled={stage === 'deleting'}
            className="min-h-[44px] w-full rounded-xl border border-[var(--border)] px-4 font-medium disabled:opacity-60"
          >
            {t('cancel', 'Cancel')}
          </button>
        </div>
      </UnifiedModal>
    </div>
  );
}
