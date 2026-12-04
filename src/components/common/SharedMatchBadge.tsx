'use client';

/**
 * Multi-scorer list badge (Phase 3.1b, 2026-12-04).
 *
 * One badge component for every match-list surface (Match
 * Archive, Matches panel):
 *  - a match shared WITH the signed-in user (they are a listed
 *    scorer on someone else's match) gets a visible "Shared"
 *    pill;
 *  - a match the owner has shared OUT (scorerUids non-empty)
 *    gets a subtle scorers indicator (Users icon + count) —
 *    visible only to the owner, since a scorer's own view of
 *    the same record already carries the "Shared" pill.
 * Anything else renders nothing, so unshared matches and
 * signed-out lists are byte-identical to before.
 */
import React from 'react';
import { Users } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import {
  isMatchOwner,
  isSharedWithUser,
  listedScorerUids,
  type MatchSharingView,
} from '@/domain/cricket/matchSharing';

interface SharedMatchBadgeProps {
  match: MatchSharingView;
  currentUid: string | null | undefined;
}

export function SharedMatchBadge({ match, currentUid }: SharedMatchBadgeProps) {
  const { t } = useLanguage();

  if (isSharedWithUser(match, currentUid)) {
    return (
      <span
        data-testid="shared-match-badge"
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-extrabold uppercase bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20"
      >
        <Users className="w-3 h-3" aria-hidden="true" />
        {t('share_badge_shared', 'Shared')}
      </span>
    );
  }

  const scorers = listedScorerUids(match);
  if (isMatchOwner(match, currentUid) && scorers.length > 0) {
    return (
      <span
        data-testid="shared-out-indicator"
        title={t('share_badge_shared_out', 'Shared with scorers')}
        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-extrabold uppercase bg-[var(--muted)] text-[var(--muted-foreground)] border border-[var(--border)]"
      >
        <Users className="w-3 h-3" aria-hidden="true" />
        {scorers.length}
      </span>
    );
  }

  return null;
}
