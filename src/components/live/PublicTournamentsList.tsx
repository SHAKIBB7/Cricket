'use client';

/**
 * PublicTournamentsList — shared discovery list (2026-12-14).
 * Extracted from the /live/tournaments page so the same list
 * (search, cards, Follow, gold LIVE badge) renders inside the
 * Tournaments & Leagues screen's Public tab (TAIMUR: public
 * browsing belongs with the existing Tournaments option, not a
 * separate Home box) and on the standalone /live/tournaments
 * route, which stays for shared links. One bounded
 * subscription over live_tournaments plus the shared
 * live-matches query; hydration-safe (first render = loading).
 */

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Search, Trophy } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import {
  subscribeLiveMatches,
  subscribePublicTournaments,
} from '@/infrastructure/live/LiveWatchService';
import {
  liveSinceTimeLabel,
  tournamentFreshness,
  tournamentLiveSinceMs,
} from '@/domain/live/liveFreshness';
import { useFollowedTournaments } from '@/infrastructure/live/followedTournaments';
import {
  discoveryCardState,
  filterTournamentsByQuery,
  recencyBucket,
} from '@/domain/live/tournamentDiscovery';
import { toBnDigits } from '@/domain/live/commentary';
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

function num(value: number, language: string): string {
  return language === 'bn' ? toBnDigits(value) : String(value);
}

function recencyText(updatedAtMs: number, nowMs: number, language: string, t: TFn): string {
  const bucket = recencyBucket(updatedAtMs, nowMs);
  if (bucket.unit === 'now') return t('tc_updated_just_now', 'Updated just now');
  const key =
    bucket.unit === 'minutes'
      ? 'tc_updated_minutes_ago'
      : bucket.unit === 'hours'
        ? 'tc_updated_hours_ago'
        : 'tc_updated_days_ago';
  const fallback =
    bucket.unit === 'minutes'
      ? 'Updated {n} min ago'
      : bucket.unit === 'hours'
        ? 'Updated {n}h ago'
        : 'Updated {n}d ago';
  return t(key, fallback).replace('{n}', num(bucket.value, language));
}

function DiscoveryCard({
  snapshot,
  freshness,
  liveSinceMs,
  following,
  language,
  t,
  onToggleFollow,
}: {
  snapshot: LiveTournamentDocument;
  freshness: 'live' | null;
  liveSinceMs: number | null;
  following: boolean;
  language: string;
  t: TFn;
  onToggleFollow: () => void;
}) {
  const now = Date.now();
  const state = discoveryCardState(snapshot, now);

  return (
    <div className="rounded-[20px] border border-[var(--border)] bg-[var(--card)] p-3.5 shadow-[0_6px_18px_rgba(15,23,42,0.05)]">
      <Link
        href={`/live/tournament/${encodeURIComponent(snapshot.tournamentId)}`}
        className="block transition-transform active:scale-[0.99]"
        aria-label={snapshot.name}
      >
        <div className="flex items-center gap-2">
          <Trophy
            className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400"
            aria-hidden="true"
          />
          <span className="truncate text-lg font-extrabold text-[var(--foreground)]">
            {snapshot.name}
          </span>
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
        <p className="truncate pt-1 text-sm font-medium text-[var(--muted-foreground)]">
          {num(snapshot.matchOvers, language)} {t('overs', 'Overs')} ·{' '}
          {num(snapshot.teams.length, language)} {t('tc_teams_count', 'teams')}
          {snapshot.format ? ` · ${snapshot.format}` : ''}
        </p>

        {freshness === 'live' && liveSinceTimeLabel(liveSinceMs, language, Date.now()) && (
          <p className="pt-1 text-sm font-semibold text-[var(--muted-foreground)]">
            {t('live_since', 'Live since {time}').replace(
              '{time}',
              liveSinceTimeLabel(liveSinceMs, language, Date.now()) ?? '',
            )}
          </p>
        )}
        {state.kind === 'champion' && (
          <p className="pt-1.5 text-md font-extrabold text-emerald-700 dark:text-emerald-300">
            {t('tc_champion', 'Champion')}: {state.champion}
          </p>
        )}
        {state.kind === 'next' && (
          <div className="pt-1.5">
            <p className="text-sm font-bold text-emerald-700 dark:text-emerald-300">
              {t('tc_next_match', 'Next match')}
              {state.fixture.scheduledAt
                ? ` · ${formatFixtureDate(state.fixture.scheduledAt, language)}`
                : ''}
            </p>
            <p className="truncate text-md font-bold text-[var(--foreground)]">
              {state.fixture.homeTeam} {t('tc_vs', 'vs')} {state.fixture.awayTeam}
              {state.fixture.venue ? (
                <span className="font-medium text-[var(--muted-foreground)]">
                  {' '}
                  · {state.fixture.venue}
                </span>
              ) : null}
            </p>
          </div>
        )}
        {state.kind === 'latest' && (
          <div className="pt-1.5">
            <p className="text-sm font-bold text-[var(--muted-foreground)]">
              {t('tc_latest_result', 'Latest result')}
            </p>
            <p className="truncate text-md font-bold text-[var(--foreground)]">
              {state.fixture.homeTeam} {t('tc_vs', 'vs')} {state.fixture.awayTeam}
            </p>
            <p className="truncate text-md font-semibold text-emerald-700 dark:text-emerald-300">
              {state.fixture.resultText}
            </p>
          </div>
        )}
        <p className="truncate pt-2.5 text-sm font-medium text-[var(--muted-foreground)]">
          {recencyText(snapshot.updatedAtMs, now, language, t)}
        </p>
      </Link>

      <div className="flex items-center justify-end gap-2 pt-2">
        <button
          type="button"
          aria-pressed={following}
          aria-label={`${following ? t('tc_unfollow', 'Unfollow') : t('tc_follow', 'Follow')} ${snapshot.name}`}
          onClick={onToggleFollow}
          className={`shrink-0 rounded-full px-3 py-1.5 text-sm font-bold transition-transform active:scale-95 ${
            following
              ? 'bg-emerald-700 text-white dark:bg-emerald-600'
              : 'border border-emerald-700 text-emerald-700 dark:border-emerald-400 dark:text-emerald-300'
          }`}
        >
          {following ? `✓ ${t('tc_following', 'Following')}` : `+ ${t('tc_follow', 'Follow')}`}
        </button>
      </div>
    </div>
  );
}

function SkeletonCards() {
  return (
    <div className="flex flex-col gap-2.5" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          className="animate-pulse rounded-[20px] border border-[var(--border)] bg-[var(--card)] p-3.5"
        >
          <div className="h-4 w-2/3 rounded bg-slate-200/80 dark:bg-white/10" />
          <div className="mt-2.5 h-3.5 w-1/2 rounded bg-slate-200/80 dark:bg-white/10" />
          <div className="mt-2 h-3.5 w-1/3 rounded bg-slate-200/80 dark:bg-white/10" />
        </div>
      ))}
    </div>
  );
}


export function PublicTournamentsList() {
  const { t, language } = useLanguage();
  const { isFollowing, toggleFollow } = useFollowedTournaments();
  const [tournaments, setTournaments] = useState<LiveTournamentDocument[] | undefined>(undefined);
  const [liveDocs, setLiveDocs] = useState<LiveMatchDocument[]>([]);
  const [query, setQuery] = useState('');

  useEffect(() => subscribePublicTournaments(setTournaments), []);
  useEffect(() => subscribeLiveMatches(setLiveDocs), []);

  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);

  const now = Date.now();
  const visible = tournaments ? filterTournamentsByQuery(tournaments, query) : [];

  return (
    <div>
      <div className="relative pb-3">
        <Search
          className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
          aria-hidden="true"
        />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('tc_discovery_search', 'Search by tournament or team name')}
          aria-label={t('tc_discovery_search', 'Search by tournament or team name')}
          autoComplete="off"
          className="w-full rounded-full border border-[var(--input-border)] bg-[var(--background)] py-2.5 pl-10 pr-4 text-md font-medium text-[var(--foreground)] outline-none placeholder:text-[var(--muted-foreground)] focus:border-emerald-600 dark:focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
        />
      </div>

      {tournaments === undefined ? (
        <SkeletonCards />
      ) : tournaments.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 px-2 py-14 text-center">
          <Trophy className="h-8 w-8 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          <p className="text-xl font-extrabold text-[var(--foreground)]">
            {t('tc_discovery_empty', 'No public tournaments yet')}
          </p>
          <p className="text-md font-medium text-[var(--muted-foreground)]">
            {t(
              'tc_discovery_empty_hint',
              'When a scorer turns on the Public Tournament Page, it will appear here for everyone to find.',
            )}
          </p>
        </div>
      ) : visible.length === 0 ? (
        <p className="px-2 py-10 text-center text-md font-semibold text-[var(--muted-foreground)]">
          {t('tc_discovery_no_results', 'No tournaments match your search')}
        </p>
      ) : (
        <div className="flex flex-col gap-2.5">
          {visible.map((snapshot) => (
            <DiscoveryCard
              key={snapshot.tournamentId}
              snapshot={snapshot}
              freshness={tournamentFreshness(liveDocs, snapshot.name, now)}
              liveSinceMs={tournamentLiveSinceMs(liveDocs, snapshot.name, now)}
              following={isFollowing(snapshot.tournamentId)}
              language={language}
              t={t}
              onToggleFollow={() => {
                if (toggleFollow({ id: snapshot.tournamentId, name: snapshot.name }) === 'cap') {
                  void import('@/components/common/AppToast').then(({ showAppToast }) =>
                    showAppToast(t('tc_follow_cap', 'Follow limit reached (20 tournaments). Unfollow one to follow another.')),
                  );
                }
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
