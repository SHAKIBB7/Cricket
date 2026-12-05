'use client';

/**
 * Multi-scorer sharing UI (Phase 3.1b, 2026-12-04) — the
 * user-facing layer over the 3.1a backend
 * (MatchSharingService + domain/cricket/matchSharing).
 *
 * Two surfaces were born here (Phase 5.2b split them by
 * paint-need):
 *
 *  - MatchScorersPanel: the "Scorers" section inside the score
 *    page's Match Info modal — modal-only, so it now lives in
 *    MatchScorersPanelBody.tsx and the score page
 *    dynamic-imports it. This module keeps the shared
 *    sharingReasonKey helper it and the score page both use.
 *
 *  - ScoringClaimBanner: the score-page gate banner (below,
 *    still statically imported — it is a first-paint element
 *    for shared scorers). A listed scorer WITHOUT the claim
 *    sees who holds scoring plus a "Take over scoring" button
 *    (the hand-off); the claim holder sees a small "You're
 *    scoring" indicator. The owner and ordinary (unshared /
 *    local) matches render nothing.
 *
 * Scorers are identified by Firebase uid only — the users
 * collection is owner-read-only under the rules, so there is
 * no name/email lookup; uids are shown truncated with a copy
 * affordance, exactly like the profile screen's UID row.
 */
import React, { useState } from 'react';
import { useLanguage } from '@/context/LanguageContext';
import { truncateUid } from '@/components/profile/ScorerIdRow';
import type { MatchScorecard } from '@/domain/cricket/types';
import {
  isSharedWithUser,
  scoringClaimHolder,
} from '@/domain/cricket/matchSharing';
import type { MatchSharingResult } from '@/infrastructure/storage/MatchSharingService';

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
    case 'unavailable':
      return 'share_err_unavailable';
  }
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
