'use client';

/**
 * Multi-scorer sharing UI (Phase 3.1b, 2026-12-04) — the
 * user-facing layer over the 3.1a backend
 * (MatchSharingService + domain/cricket/matchSharing).
 *
 * Two surfaces live here:
 *
 *  - MatchScorersPanel: the "Scorers" section inside the score
 *    page's Match Info modal (next to the Go Live switch). The
 *    OWNER gets the full panel — co-scorer list with truncated
 *    uids + copy, paste-a-Scorer-ID add form with friendly
 *    failure reasons, remove buttons, and the claim row with
 *    Release. A listed scorer opening the same modal sees only
 *    the claim status. Anyone else (and signed-out / unsynced
 *    records with no owner uid) sees nothing.
 *
 *  - ScoringClaimBanner: the score-page gate banner. A listed
 *    scorer WITHOUT the claim sees who holds scoring plus a
 *    "Take over scoring" button (the hand-off); the claim
 *    holder sees a small "You're scoring" indicator. The owner
 *    and ordinary (unshared / local) matches render nothing.
 *
 * Scorers are identified by Firebase uid only — the users
 * collection is owner-read-only under the rules, so there is
 * no name/email lookup; uids are shown truncated with a copy
 * affordance, exactly like the profile screen's UID row.
 */
import React, { useState } from 'react';
import { Check, Copy, UserMinus, Users } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { showAppToast } from '@/components/common/AppToast';
import { truncateUid } from '@/components/profile/ScorerIdRow';
import type { MatchScorecard } from '@/domain/cricket/types';
import {
  isListedScorer,
  isMatchOwner,
  isSharedWithUser,
  listedScorerUids,
  matchOwnerUid,
  scoringClaimHolder,
} from '@/domain/cricket/matchSharing';
import {
  MatchSharingService,
  type MatchSharingResult,
} from '@/infrastructure/storage/MatchSharingService';

type SharingFailureReason = Extract<MatchSharingResult, { ok: false }>['reason'];

/** Map a MatchSharingService failure reason to its i18n key. */
export function sharingReasonKey(reason: SharingFailureReason): string {
  switch (reason) {
    case 'match-not-found':
      return 'share_err_match_not_found';
    case 'not-owner':
      return 'share_err_not_owner';
    case 'not-listed':
      return 'share_err_not_listed';
    case 'invalid-scorer':
      return 'share_err_invalid_scorer';
    case 'already-listed':
      return 'share_err_already_listed';
    case 'list-full':
      return 'share_err_list_full';
  }
}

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

  const ownerUid = matchOwnerUid(match);
  if (!ownerUid || !currentUid) return null;

  const iAmOwner = isMatchOwner(match, currentUid);
  const iAmScorer = isListedScorer(match, currentUid);
  if (!iAmOwner && !iAmScorer) return null;

  const scorers = listedScorerUids(match);
  const holder = scoringClaimHolder(match);

  const copyUid = (uid: string) => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    void navigator.clipboard.writeText(uid);
    setCopiedUid(uid);
    setTimeout(() => setCopiedUid(null), 2000);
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

  return (
    <div
      data-testid="match-scorers-panel"
      className="rounded-xl border border-[var(--border)] bg-muted/60 p-3 space-y-2.5"
    >
      <div>
        <p className="flex items-center gap-1.5 text-[13px] font-extrabold leading-tight text-[var(--foreground)]">
          <Users className="w-4 h-4 shrink-0" aria-hidden="true" />
          {t('share_scorers_title', 'Scorers')}
        </p>
        {iAmOwner && (
          <p className="pt-0.5 text-[11px] font-semibold leading-snug text-[var(--muted-foreground)]">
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
            <p className="text-[11px] font-semibold text-[var(--muted-foreground)]">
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
                  <span className="min-w-0 flex-1 truncate text-[11px] font-mono text-[var(--foreground)]">
                    {truncateUid(uid)}
                  </span>
                  <button
                    type="button"
                    onClick={() => copyUid(uid)}
                    className="shrink-0 inline-flex items-center gap-1 text-[11px] font-bold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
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
              className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--card)] px-2.5 py-2 text-[11px] font-mono text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
            />
            <button
              type="button"
              disabled={busy || newScorerUid.trim().length === 0}
              onClick={handleAdd}
              className="shrink-0 rounded-lg bg-[var(--primary)] px-3 py-2 text-[11px] font-extrabold text-[var(--primary-foreground)] transition-all active:scale-95 disabled:opacity-40 cursor-pointer"
            >
              {t('share_add_button', 'Add')}
            </button>
          </div>
        </>
      )}

      {error && (
        <p role="alert" className="text-[11px] font-bold leading-snug text-red-600 dark:text-red-400">
          {error}
        </p>
      )}

      {/* Claim row — visible to owner and listed scorers alike;
          only the owner gets the Release action. */}
      <div className="flex items-center gap-2 border-t border-[var(--border)] pt-2.5">
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-extrabold leading-tight text-[var(--foreground)]">
            {t('share_claim_label', 'Scoring claim')}
          </p>
          <p className="truncate text-[11px] font-semibold leading-tight text-[var(--muted-foreground)]">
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
            className="btn-secondary shrink-0 text-[11px] !py-1.5 disabled:opacity-40"
          >
            {t('share_release_claim', 'Release claim')}
          </button>
        )}
      </div>
    </div>
  );
}

interface ScoringClaimBannerProps {
  match: MatchScorecard;
  currentUid: string | null;
  onTakeOver: () => Promise<void>;
}

export function ScoringClaimBanner({ match, currentUid, onTakeOver }: ScoringClaimBannerProps) {
  const { t } = useLanguage();
  const [busy, setBusy] = useState(false);

  if (!isSharedWithUser(match, currentUid)) return null;

  const holder = scoringClaimHolder(match);
  if (holder !== null && holder === currentUid) {
    return (
      <div
        data-testid="you-are-scoring"
        className="mx-4 mt-3 flex items-center gap-2.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5"
      >
        <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
        <p className="min-w-0 flex-1 text-xs font-bold leading-snug text-emerald-700 dark:text-emerald-400">
          {t('share_you_are_scoring', "You're scoring this match")}
        </p>
      </div>
    );
  }

  return (
    <div
      role="alert"
      data-testid="scoring-claim-banner"
      className="mx-4 mt-3 flex items-center gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5"
    >
      <p className="min-w-0 flex-1 text-xs font-bold leading-snug text-amber-700 dark:text-amber-300">
        {t(
          'share_locked_banner',
          'Another scorer holds the scoring claim for this match — scoring is paused for you',
        )}
        {holder ? ` (${truncateUid(holder)})` : ''}
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void onTakeOver().finally(() => setBusy(false));
        }}
        className="shrink-0 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-extrabold text-white transition-all active:scale-95 disabled:opacity-40 cursor-pointer"
      >
        {t('share_take_over', 'Take over scoring')}
      </button>
    </div>
  );
}
