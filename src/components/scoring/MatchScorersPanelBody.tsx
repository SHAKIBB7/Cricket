'use client';

/**
 * MatchScorersPanel — the "Scorers" section inside the score
 * page's Match Info modal (Phase 3.1b, 2026-12-04). The OWNER gets
 * the full panel — co-scorer list with truncated uids + copy,
 * paste-a-Scorer-ID add form with friendly failure reasons, remove
 * buttons, and the claim row with Release. A listed scorer opening
 * the same modal sees only the claim status. Anyone else (and
 * signed-out / unsynced records with no owner uid) sees nothing.
 *
 * Phase 5.2b (performance trims): split out of MatchScorersPanel
 * so the score page can dynamic-import it — it renders only inside
 * a modal, yet it (and the MatchSharingService chain behind it)
 * sat in the score route's initial bundle, the app's largest
 * (Phase 5.2a baseline §5.4). The always-visible ScoringClaimBanner
 * and the sharingReasonKey helper stay in MatchScorersPanel,
 * statically imported as before. Scorers are identified by
 * Firebase uid only — the users collection is owner-read-only
 * under the rules, so there is no name/email lookup; uids are
 * shown truncated with a copy affordance, exactly like the
 * profile screen's UID row.
 */
import React, { useState } from 'react';
import { Check, Copy, Link2, RefreshCw, UserMinus, Users } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { showAppToast } from '@/components/common/AppToast';
import { ConfirmationDialog } from '@/components/overlay/ConfirmationDialog';
import { truncateUid } from '@/components/profile/ScorerIdRow';
import type { MatchScorecard } from '@/domain/cricket/types';
import {
  isListedScorer,
  isMatchOwner,
  listedScorerUids,
  matchOwnerUid,
  scoringClaimHolder,
} from '@/domain/cricket/matchSharing';
import {
  MatchSharingService,
  type MatchSharingResult,
} from '@/infrastructure/storage/MatchSharingService';
import { sharingReasonKey } from './MatchScorersPanel';

function claimHolderText(
  holder: string | null,
  currentUid: string,
  t: (key: string, fallback: string) => string,
): string {
  if (holder === null) return t('share_claim_nobody', 'Nobody — any listed scorer can take over scoring');
  if (holder === currentUid) return t('share_claim_you', 'You hold the scoring claim');
  return truncateUid(holder);
}

interface MatchScorersPanelProps {
  matchId: string;
  match: MatchScorecard;
  currentUid: string | null;
  onSharingChange: (match: MatchScorecard) => void;
}

export function MatchScorersPanel({
  matchId,
  match,
  currentUid,
  onSharingChange,
}: MatchScorersPanelProps) {
  const { t } = useLanguage();
  const [newScorerUid, setNewScorerUid] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedUid, setCopiedUid] = useState<string | null>(null);
  // Invite link (Wave U1, audit #12): the token lives ONLY in
  // the cloud sharing state (Wave R2) — the panel asks the
  // service for it on demand and keeps the built link in local
  // component state. Creation is a direct cloud write, so an
  // offline owner gets a retryable error instead of a dead link.
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteError, setInviteError] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [showRegenConfirm, setShowRegenConfirm] = useState(false);

  const ownerUid = matchOwnerUid(match);
  if (!ownerUid || !currentUid) return null;

  const iAmOwner = isMatchOwner(match, currentUid);
  const iAmScorer = isListedScorer(match, currentUid);
  if (!iAmOwner && !iAmScorer) return null;

  const scorers = listedScorerUids(match);
  const holder = scoringClaimHolder(match);

  const copyUid = async (uid: string) => {
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(uid);
      setCopiedUid(uid);
      setTimeout(() => setCopiedUid(null), 2000);
    } catch {
      showAppToast(t('share_copy_failed', 'Could not copy. Please try again.'), { variant: 'error' });
    }
  };

  const runOp = async (op: () => Promise<MatchSharingResult>, successKey: string, successFallback: string) => {
    setBusy(true);
    setError(null);
    try {
      const result = await op();
      if (result.ok) {
        onSharingChange(result.match);
        showAppToast(t(successKey, successFallback));
      } else {
        setError(t(sharingReasonKey(result.reason), result.reason));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleAdd = () => {
    const uid = newScorerUid.trim();
    if (!uid || busy) return;
    void runOp(
      () => MatchSharingService.addScorer(matchId, uid, currentUid),
      'share_added',
      'Scorer added',
    ).then(() => setNewScorerUid(''));
  };

  const buildInviteLink = (token: string): string =>
    `${window.location.origin}/matches/join/${matchId}?t=${token}`;

  const runInviteOp = async (rotate: boolean) => {
    setInviteBusy(true);
    setInviteError(false);
    try {
      const result = rotate
        ? await MatchSharingService.rotateInviteToken(matchId, currentUid)
        : await MatchSharingService.ensureInviteToken(matchId, currentUid);
      if (result.ok) {
        setInviteLink(buildInviteLink(result.token));
      } else {
        setInviteError(true);
      }
    } catch {
      setInviteError(true);
    } finally {
      setInviteBusy(false);
    }
  };

  const copyInviteLink = async () => {
    try {
      if (!inviteLink || typeof navigator === 'undefined' || !navigator.clipboard) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(inviteLink);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      showAppToast(t('share_copy_failed', 'Could not copy. Please try again.'), { variant: 'error' });
    }
  };

  return (
    <div
      data-testid="match-scorers-panel"
      className="rounded-xl border border-[var(--border)] bg-muted/60 p-3 space-y-2.5"
    >
      <div>
        <p className="flex items-center gap-1.5 text-md font-extrabold leading-tight text-[var(--foreground)]">
          <Users className="w-4 h-4 shrink-0" aria-hidden="true" />
          {t('share_scorers_title', 'Scorers')}
        </p>
        {iAmOwner && (
          <p className="pt-0.5 text-sm font-semibold leading-snug text-[var(--muted-foreground)]">
            {t(
              'share_scorers_subtitle',
              'Add co-scorers by their Scorer ID — only one person scores at a time, using the claim below.',
            )}
          </p>
        )}
      </div>

      {iAmOwner && (
        <>
          {scorers.length === 0 ? (
            <p className="text-sm font-semibold text-[var(--muted-foreground)]">
              {t('share_no_scorers', 'No scorers added yet')}
            </p>
          ) : (
            <ul className="space-y-1.5">
              {scorers.map((uid) => (
                <li
                  key={uid}
                  data-testid="scorer-row"
                  className="flex items-center gap-2 rounded-lg bg-[var(--card)] border border-[var(--border)] px-2.5 py-1.5"
                >
                  <span className="min-w-0 flex-1 truncate text-sm font-mono text-[var(--foreground)]">
                    {truncateUid(uid)}
                  </span>
                  <button
                    type="button"
                    onClick={() => copyUid(uid)}
                    className="shrink-0 inline-flex items-center gap-1 text-sm font-bold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                  >
                    {copiedUid === uid ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedUid === uid ? t('copied', 'Copied!') : t('share_copy_id', 'Copy ID')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runOp(
                        () => MatchSharingService.removeScorer(matchId, uid, currentUid),
                        'share_removed',
                        'Scorer removed',
                      )
                    }
                    aria-label={t('share_remove_scorer', 'Remove scorer')}
                    className="shrink-0 inline-flex items-center justify-center rounded-lg p-1 text-red-500 hover:bg-red-500/10 disabled:opacity-40 cursor-pointer"
                  >
                    <UserMinus className="w-3.5 h-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="flex items-center gap-2">
            <input
              type="text"
              value={newScorerUid}
              onChange={(e) => setNewScorerUid(e.target.value)}
              placeholder={t('share_add_placeholder', 'Paste a Scorer ID (UID)')}
              aria-label={t('share_add_placeholder', 'Paste a Scorer ID (UID)')}
              className="min-w-0 flex-1 rounded-lg border border-[var(--input-border)] bg-[var(--card)] px-2.5 py-2 text-sm font-mono text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
            />
            <button
              type="button"
              disabled={busy || newScorerUid.trim().length === 0}
              onClick={handleAdd}
              className="shrink-0 rounded-lg bg-[var(--primary)] px-3 py-2 text-sm font-extrabold text-[var(--primary-foreground)] transition-all active:scale-95 disabled:opacity-40 cursor-pointer"
            >
              {t('share_add_button', 'Add')}
            </button>
          </div>

          {/* Invite link (Wave U1, audit #12): the low-friction
              path — the UID form above stays as the advanced
              alternative. */}
          <div className="space-y-1.5 border-t border-[var(--border)] pt-2.5" data-testid="invite-link-block">
            <p className="flex items-center gap-1.5 text-sm font-extrabold leading-tight text-[var(--foreground)]">
              <Link2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              {t('share_invite_title', 'Invite link')}
            </p>
            <p className="text-sm font-semibold leading-snug text-[var(--muted-foreground)]">
              {t('share_invite_desc', 'Anyone with this link can join as a scorer after signing in.')}
            </p>
            {inviteLink ? (
              <>
                <div className="flex items-center gap-2">
                  <span
                    data-testid="invite-link-text"
                    className="min-w-0 flex-1 truncate rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-2 text-sm font-mono text-[var(--foreground)]"
                  >
                    {inviteLink}
                  </span>
                  <button
                    type="button"
                    onClick={copyInviteLink}
                    className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 py-2 text-sm font-extrabold text-[var(--primary-foreground)] transition-all active:scale-95 cursor-pointer"
                  >
                    {copiedLink ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedLink ? t('copied', 'Copied!') : t('share_copy_id', 'Copy ID')}</span>
                  </button>
                </div>
                <button
                  type="button"
                  disabled={inviteBusy}
                  onClick={() => setShowRegenConfirm(true)}
                  className="inline-flex items-center gap-1 text-sm font-bold text-[var(--muted-foreground)] hover:text-[var(--foreground)] disabled:opacity-40 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>{t('share_invite_regenerate', 'Regenerate link')}</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={inviteBusy}
                onClick={() => void runInviteOp(false)}
                className="rounded-lg bg-[var(--primary)] px-3 py-2 text-sm font-extrabold text-[var(--primary-foreground)] transition-all active:scale-95 disabled:opacity-40 cursor-pointer"
              >
                {t('share_invite_create', 'Create invite link')}
              </button>
            )}
            {inviteError && (
              <p role="alert" className="flex flex-wrap items-center gap-2 text-sm font-bold leading-snug text-red-600 dark:text-red-400">
                <span>{t('share_invite_error', 'Could not create the invite link — check your connection and try again.')}</span>
                <button
                  type="button"
                  disabled={inviteBusy}
                  onClick={() => void runInviteOp(false)}
                  className="underline underline-offset-2 disabled:opacity-40 cursor-pointer"
                >
                  {t('share_invite_retry', 'Try again')}
                </button>
              </p>
            )}
          </div>
        </>
      )}

      {error && (
        <p role="alert" className="text-sm font-bold leading-snug text-red-600 dark:text-red-400">
          {error}
        </p>
      )}

      {/* Claim row — visible to owner and listed scorers alike;
          only the owner gets the Release action. */}
      <div className="flex items-center gap-2 border-t border-[var(--border)] pt-2.5">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-extrabold leading-tight text-[var(--foreground)]">
            {t('share_claim_label', 'Scoring claim')}
          </p>
          <p className="truncate text-sm font-semibold leading-tight text-[var(--muted-foreground)]">
            {claimHolderText(holder, currentUid, t)}
          </p>
        </div>
        {iAmOwner && (
          <button
            type="button"
            disabled={busy || holder === null}
            onClick={() =>
              void runOp(
                () => MatchSharingService.releaseScoringClaim(matchId, currentUid),
                'share_claim_released',
                'Scoring claim released',
              )
            }
            className="btn-secondary shrink-0 text-sm !py-1.5 disabled:opacity-40"
          >
            {t('share_release_claim', 'Release claim')}
          </button>
        )}
      </div>

      {/* Regenerating retires the old link (existing scorers
          keep their access) — confirm before the token rotates. */}
      <ConfirmationDialog
        open={showRegenConfirm}
        title={t('share_invite_regen_title', 'Regenerate invite link?')}
        description={t(
          'share_invite_regen_desc',
          'The old link will stop working. Scorers who already joined keep their access.',
        )}
        confirmLabel={t('share_invite_regen_confirm', 'Regenerate')}
        onConfirm={() => {
          setShowRegenConfirm(false);
          void runInviteOp(true);
        }}
        onCancel={() => setShowRegenConfirm(false)}
      />
    </div>
  );
}
