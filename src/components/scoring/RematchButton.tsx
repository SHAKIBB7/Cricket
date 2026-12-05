'use client';

/**
 * RematchButton (Wave U1, audit #14) — one behaviour, per-surface
 * styling: stash a typed rematch prefill (same teams + squads,
 * overs/format, venue/ground, playing conditions — never the
 * tournament linkage) and route to the New Match page, which
 * consumes it once via `?prefill=rematch`. Toss and the playing
 * XI stay fresh on the normal flow.
 *
 * Surfaces pass either the full `match` record or a `loadMatch`
 * loader (history list items hold summaries only — the full
 * record is fetched on tap, mirroring the history PDF button).
 */
import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { RefreshCw } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { showAppToast } from '@/components/common/AppToast';
import type { MatchScorecard } from '@/domain/cricket/types';
import {
  REMATCH_NEW_MATCH_PATH,
  buildRematchPrefill,
  stashRematchPrefill,
} from '@/features/scoring/rematch/rematchPrefill';

interface RematchButtonProps {
  match?: MatchScorecard;
  loadMatch?: () => Promise<MatchScorecard | null>;
  className?: string;
  /** Icon-only rendering (dense list rows); the label remains
   *  the accessible name and the title tooltip. */
  iconOnly?: boolean;
  onNavigate?: () => void;
}

export function RematchButton({
  match,
  loadMatch,
  className = '',
  iconOnly = false,
  onNavigate,
}: RematchButtonProps) {
  const router = useRouter();
  const { t } = useLanguage();
  const [busy, setBusy] = useState(false);

  const label = t('rematch', 'Rematch');
  const isTournamentSource = Boolean(match?.advancedSettings?.tournamentId);
  const title = isTournamentSource
    ? `${label} — ${t('rematch_free_note', 'Starts a new free match with the same teams and setup — not linked to the tournament.')}`
    : label;

  const handleClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (busy) return;
    setBusy(true);
    try {
      const full = match ?? (loadMatch ? await loadMatch() : null);
      if (!full) {
        showAppToast(t('rematch_load_failed', 'Could not load that match for a rematch.'), {
          variant: 'error',
        });
        return;
      }
      stashRematchPrefill(buildRematchPrefill(full));
      onNavigate?.();
      router.push(REMATCH_NEW_MATCH_PATH);
    } catch {
      showAppToast(t('rematch_load_failed', 'Could not load that match for a rematch.'), {
        variant: 'error',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={busy}
      title={title}
      aria-label={label}
      data-testid="rematch-button"
      className={className}
    >
      <RefreshCw className="w-4 h-4 shrink-0" />
      {!iconOnly && <span className="leading-none">{label}</span>}
    </button>
  );
}
