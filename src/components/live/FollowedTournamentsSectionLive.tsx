'use client';

/**
 * FollowedTournamentsSectionLive — Home cards for tournaments
 * followed on this device (Tournament Centre Phase 2,
 * 2026-12-13). One card per followed tournament: name, LIVE
 * badge when a match of it is broadcasting, next fixture,
 * mini points table (top 4); tap opens the Tournament Centre.
 *
 * Reads: one snapshot-doc listener per followed tournament
 * (capped list, typically 1–3) plus the shared live-matches
 * query filtered by tournament name for the LIVE badge — the
 * same query LiveNowSection runs, served from Firestore's
 * local cache when both sections are mounted.
 *
 * Split from the shell so the Firestore SDK stays off Home's
 * critical path (Phase 5.2b idiom). Hydration-safe: first
 * render is the empty state; subscriptions start in effects.
 */

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Trophy, X } from 'lucide-react';
import { Entrance } from '@/components/motion/Entrance';
import { useLanguage } from '@/context/LanguageContext';
import {
  subscribeLiveMatches,
  subscribeLiveTournament,
} from '@/infrastructure/live/LiveWatchService';
import {
  liveSinceTimeLabel,
  tournamentFreshness,
  tournamentLiveSinceMs,
} from '@/domain/live/liveFreshness';
import {
  useFollowedTournaments,
  type FollowedTournament,
} from '@/infrastructure/live/followedTournaments';
import {
  miniTableRows,
  pickLatestResult,
  pickNextFixture,
} from '@/domain/live/followedTournamentCard';
import type { LiveMatchDocument, LiveTournamentDocument } from '@/domain/live/types';

type TFn = (key: string, fallback: string) => string;

function formatFixtureDate(iso: string, language: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(language === 'bn' ? 'bn-BD' : 'en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
    }).format(d);
  } catch {
    return d.toLocaleString();
  }
}

function FollowedCard({
  entry,
  snapshot,
  freshness,
  liveSinceMs,
  language,
  t,
  onUnfollow,
}: {
  entry: FollowedTournament;
  /** undefined = still loading, null = unpublished/missing. */
  snapshot: LiveTournamentDocument | null | undefined;
  freshness: 'live' | null;
  liveSinceMs: number | null;
  language: string;
  t: TFn;
  onUnfollow: () => void;
}) {
  const name = snapshot?.name ?? entry.name;
  const next = snapshot ? pickNextFixture(snapshot, Date.now()) : null;
  const latest = snapshot && !next ? pickLatestResult(snapshot) : null;
  const rows = snapshot ? miniTableRows(snapshot) : [];

  return (
    <div className="relative rounded-[20px] border border-[var(--border)] bg-[var(--card)] p-3.5 shadow-[0_6px_18px_rgba(15,23,42,0.05)]">
      <Link
        href={`/live/tournament/${encodeURIComponent(entry.id)}`}
        className="block transition-transform active:scale-[0.99]"
        aria-label={name}
      >
        <div className="flex items-center gap-2 pr-8">
          <Trophy className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          <span className="truncate text-lg font-extrabold text-[var(--foreground)]">{name}</span>
          {freshness === 'live' && (
            <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-gold px-2 py-0.5 text-xs font-extrabold tracking-[0.08em] text-gold-foreground">
              <span className="h-1.5 w-1.5 rounded-full bg-gold-foreground" />
              LIVE
            </span>
          )}
          <span className="ml-auto shrink-0 text-xs font-bold text-emerald-600 dark:text-emerald-400">
            ›
          </span>
        </div>

        {freshness === 'live' && liveSinceTimeLabel(liveSinceMs, language, Date.now()) && (
          <p className="pt-1 text-sm font-semibold text-[var(--muted-foreground)]">
            {t('live_since', 'Live since {time}').replace(
              '{time}',
              liveSinceTimeLabel(liveSinceMs, language, Date.now()) ?? '',
            )}
          </p>
        )}
        {snapshot === undefined && (
          <div className="animate-pulse pt-2.5" aria-hidden="true">
            <div className="h-3.5 w-2/3 rounded bg-slate-200/80 dark:bg-white/10" />
            <div className="mt-2 h-3.5 w-1/2 rounded bg-slate-200/80 dark:bg-white/10" />
          </div>
        )}

        {snapshot === null && (
          <p className="pt-1.5 text-md font-medium text-[var(--muted-foreground)]">
            {t('tc_page_unavailable', 'Public page is not available right now')}
          </p>
        )}

        {snapshot && snapshot.champion && (
          <p className="pt-1.5 text-md font-extrabold text-emerald-700 dark:text-emerald-300">
            {t('tc_champion', 'Champion')}: {snapshot.champion}
          </p>
        )}

        {snapshot && !snapshot.champion && next && (
          <div className="pt-2">
            <p className="text-sm font-bold text-emerald-700 dark:text-emerald-300">
              {t('tc_next_match', 'Next match')}
              {next.scheduledAt ? ` · ${formatFixtureDate(next.scheduledAt, language)}` : ''}
            </p>
            <p className="truncate text-md font-bold text-[var(--foreground)]">
              {next.homeTeam} {t('tc_vs', 'vs')} {next.awayTeam}
              {next.venue ? (
                <span className="font-medium text-[var(--muted-foreground)]"> · {next.venue}</span>
              ) : null}
            </p>
          </div>
        )}

        {snapshot && !snapshot.champion && !next && latest?.resultText && (
          <div className="pt-2">
            <p className="text-sm font-bold text-[var(--muted-foreground)]">
              {t('tc_latest_result', 'Latest result')}
            </p>
            <p className="truncate text-md font-bold text-[var(--foreground)]">
              {latest.homeTeam} {t('tc_vs', 'vs')} {latest.awayTeam}
            </p>
            <p className="truncate text-md font-semibold text-emerald-700 dark:text-emerald-300">
              {latest.resultText}
            </p>
          </div>
        )}

        {rows.length > 0 && (
          <div className="mt-2.5 border-t border-slate-100 pt-2 dark:border-white/5">
            {rows.map((row, i) => (
              <div
                key={`${row.team}-${i}`}
                className="grid grid-cols-[16px_1fr_28px_32px] items-baseline py-0.5 text-md"
              >
                <span
                  className={`tabular-nums font-bold ${i < 2 ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}`}
                >
                  {i + 1}
                </span>
                <span className="truncate font-bold text-[var(--foreground)]">{row.team}</span>
                <span className="text-right tabular-nums text-[var(--muted-foreground)]">
                  {row.played}
                </span>
                <span className="text-right font-extrabold tabular-nums text-[var(--foreground)]">
                  {row.points}
                </span>
              </div>
            ))}
          </div>
        )}
      </Link>

      <button
        type="button"
        onClick={onUnfollow}
        aria-label={`${t('tc_unfollow', 'Unfollow')} ${name}`}
        className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full text-slate-400 transition-transform active:scale-90"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}

export function FollowedTournamentsSectionLive() {
  const { t, language } = useLanguage();
  const { followed, toggleFollow } = useFollowedTournaments();
  const [snapshots, setSnapshots] = useState<
    Record<string, LiveTournamentDocument | null | undefined>
  >({});
  const [liveDocs, setLiveDocs] = useState<LiveMatchDocument[]>([]);

  const followedKey = followed.map((f) => f.id).join('|');
  useEffect(() => {
    if (followed.length === 0) return;
    const unsubs = followed.map((entry) =>
      subscribeLiveTournament(entry.id, (doc) => {
        setSnapshots((prev) => ({ ...prev, [entry.id]: doc }));
      }),
    );
    return () => unsubs.forEach((u) => u());
    // followedKey captures the id set; name snapshots don't
    // need resubscription.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followedKey]);

  useEffect(() => subscribeLiveMatches(setLiveDocs), []);

  // Re-evaluate LIVE staleness every minute (P-F3 idiom).
  const [, setStaleTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setStaleTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);

  if (followed.length === 0) return null;

  const now = Date.now();

  return (
    <Entrance>
      <section
        aria-label={t('tc_followed_tournaments', 'Followed Tournaments')}
        className="flex flex-col gap-2.5"
      >
        <div className="flex items-center gap-2 px-0.5">
          <Trophy className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          <h2 className="text-md font-extrabold uppercase tracking-[0.08em] text-emerald-700 dark:text-emerald-300">
            {t('tc_followed_tournaments', 'Followed Tournaments')}
          </h2>
        </div>
        {followed.map((entry) => {
          const snapshot = snapshots[entry.id];
          const liveName = snapshot?.name ?? entry.name;
          return (
            <FollowedCard
              key={entry.id}
              entry={entry}
              snapshot={snapshot}
              freshness={tournamentFreshness(liveDocs, liveName, now)}
              liveSinceMs={tournamentLiveSinceMs(liveDocs, liveName, now)}
              language={language}
              t={t}
              onUnfollow={() => toggleFollow(entry)}
            />
          );
        })}
      </section>
    </Entrance>
  );
}
