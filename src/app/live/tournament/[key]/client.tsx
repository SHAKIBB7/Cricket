'use client';

/**
 * LiveTournamentHubPage — the public tournament hub (Live
 * improvement programme Phase 6, 2026-12-02). One screen for
 * everything live about ONE tournament: its matches broadcasting
 * right now, the current points table, and its most recent
 * results.
 *
 * Keying: snapshots carry no tournamentId — `tournamentName` is
 * the only tournament key on the published document — so the hub
 * is keyed by the exact tournament name (URL-encoded in the
 * route). The Firestore query filters on that single field only
 * (no composite index); live/completed splitting, staleness and
 * the points-table freshness pick all happen client-side.
 *
 * Completed docs vanish ~30 minutes after full time (the
 * publisher's self-delete), so RECENT RESULTS is inherently a
 * recent window, capped at 10 rows.
 *
 * Layout mirrors the broadcast page: the deep-green header zone
 * (brand-925 → brand-900) over one continuous sheet with rounded top
 * corners; the live cards mirror Home's LIVE NOW cards.
 *
 * Hydration-safe: the first render is always the loading state;
 * the Firestore subscription starts in an effect.
 */

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Eye, Share2 } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { useShellRouteParam } from '@/lib/useShellRouteParam';
import {
  subscribeLiveMatchesByTournament,
  subscribeLiveTournament,
} from '@/infrastructure/live/LiveWatchService';
import {
  isLiveVisible,
  liveCapMs,
  liveDocOvers,
  liveFreshness,
  liveMinutesAgo,
} from '@/domain/live/liveFreshness';
import { useLiveViewerCount } from '@/infrastructure/live/LivePresenceService';
import { useFollowedTournaments } from '@/infrastructure/live/followedTournaments';
import type {
  LiveMatchDocument,
  LiveTournamentDocument,
  LiveTournamentFixture,
  LiveTournamentPlayer,
  LiveTournamentSquad,
} from '@/domain/live/types';
import { playerNameKey } from '@/domain/cricket/formatters';

type TFn = (key: string, fallback: string) => string;

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <p className="mb-1.5 text-md font-semibold text-slate-400">{children}</p>;
}

/** Viewer count for one hub live card (count-only, no heartbeat —
 * the same reuse as Home's LIVE NOW cards). */
function CardViewerCount({ matchId }: { matchId: string }) {
  const count = useLiveViewerCount(matchId, { register: false });
  if (count == null || count <= 0) return null;
  return (
    <span className="flex shrink-0 items-center gap-1 text-sm font-bold tabular-nums text-[var(--muted-foreground)]">
      <Eye className="h-3.5 w-3.5" aria-hidden="true" />
      {count}
    </span>
  );
}

/**
 * Score lines for a hub live card. Bug Hunt 5 (C5-3): this is the
 * same claiming logic as LiveNowSection.teamScoreLines, which the
 * hub never received in Bug Hunt 4 — its name-only find() showed
 * the first innings on BOTH rows of a same-named match (both
 * claiming BAT) and could not show a super-over innings at all.
 * The two implementations are deliberately kept in step: Home
 * cards and hub cards must agree about a match. Rules: distinct
 * names claim the LATEST innings with that name; identical names
 * claim positionally in array order; the BAT badge belongs to
 * the row whose claimed innings is the doc's current (latest)
 * innings.
 */
function teamScoreLines(
  doc: LiveMatchDocument,
): [{ text: string; batting: boolean }, { text: string; batting: boolean }] {
  const used = new Set<number>();
  const claim = (team: string): number => {
    if (doc.teamA === doc.teamB) {
      const idx = doc.innings.findIndex((inn, i) => inn.team === team && !used.has(i));
      if (idx >= 0) used.add(idx);
      return idx;
    }
    for (let i = doc.innings.length - 1; i >= 0; i -= 1) {
      if (doc.innings[i].team === team && !used.has(i)) {
        used.add(i);
        return i;
      }
    }
    return -1;
  };
  const lineFor = (team: string): { text: string; batting: boolean } => {
    const idx = claim(team);
    if (idx < 0) return { text: 'Yet to bat', batting: false };
    const inn = doc.innings[idx];
    return {
      text: `${inn.runs}/${inn.wickets} (${inn.oversText} ov)`,
      batting:
        doc.status === 'live' &&
        doc.current?.battingTeam === team &&
        idx === doc.innings.length - 1,
    };
  };
  return [lineFor(doc.teamA), lineFor(doc.teamB)];
}

function LiveCard({ doc, t }: { doc: LiveMatchDocument; t: TFn }) {
  const tier = liveFreshness(doc, Date.now());
  const [a, b] = teamScoreLines(doc);
  return (
    <Link
      href={`/live/${doc.matchId}`}
      className="block rounded-[20px] border border-[var(--border)] bg-[var(--card)] p-3.5 shadow-[0_6px_18px_rgba(15,23,42,0.05)] transition-transform active:scale-[0.99]"
    >
      <div className="mb-2 flex items-center gap-2">
        {tier === 'live' ? (
          <span className="flex items-center gap-1.5 rounded-full bg-red-500 px-2 py-0.5 text-xs font-extrabold tracking-[0.08em] text-white">
            <span className="h-1.5 w-1.5 rounded-full bg-white" />
            LIVE
          </span>
        ) : (
          <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-slate-500 px-2 py-0.5 text-xs font-extrabold tracking-[0.08em] text-white">
            <span className="h-1.5 w-1.5 rounded-full bg-white/80" />
            {t('live_paused_badge', 'PAUSED')}
          </span>
        )}
        <span className="truncate text-sm font-bold uppercase tracking-wide text-[var(--muted-foreground)]">
          {doc.formatLabel}
        </span>
        <CardViewerCount matchId={doc.matchId} />
        <span className="ml-auto shrink-0 text-xs font-bold text-emerald-600 dark:text-emerald-400">
          {t('live_watch', 'Watch')} ›
        </span>
      </div>

      {[doc.teamA, doc.teamB].map((team, i) => {
        const line = i === 0 ? a : b;
        return (
          // C5-3: key by position too — the two rows can carry
          // the same team display name.
          <div key={`${team}-${i}`} className="flex items-baseline gap-2 py-0.5">
            <span
              className={`truncate text-xl font-bold ${line.batting ? 'text-[var(--foreground)]' : 'text-slate-600 dark:text-slate-300'}`}
            >
              {team}
            </span>
            {line.batting && (
              <span className="shrink-0 text-xs font-extrabold tracking-wide text-emerald-600 dark:text-emerald-400">
                ● BAT
              </span>
            )}
            <span className="ml-auto shrink-0 text-xl font-extrabold tabular-nums text-[var(--foreground)]">
              {line.text}
            </span>
          </div>
        );
      })}

      <div className="mt-2 rounded-[10px] bg-emerald-50 px-2.5 py-1.5 text-md font-bold text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
        {doc.statusLine}
      </div>
      {tier === 'paused' && (
        <p className="mt-1.5 px-0.5 text-sm font-semibold text-[var(--muted-foreground)]">
          {t('live_paused_line', 'Paused — scorer offline · last update {n} min ago').replace(
            '{n}',
            String(liveMinutesAgo(doc, Date.now())),
          )}
        </p>
      )}
    </Link>
  );
}

function PointsTable({ doc, t }: { doc: LiveMatchDocument; t: TFn }) {
  if (!doc.pointsTable || doc.pointsTable.length === 0) return null;
  return (
    <div className="pt-5">
      <SectionLabel>{t('live_points_table', 'Points table')}</SectionLabel>
      <div className="grid grid-cols-[16px_1fr_24px_24px_24px_24px_30px_44px] items-baseline border-b border-slate-200/80 pb-1.5 text-xs font-bold uppercase tracking-wide text-slate-400 dark:border-white/10">
        <span>#</span>
        <span>{t('live_team', 'Team')}</span>
        <span className="text-right">P</span>
        <span className="text-right">W</span>
        <span className="text-right">L</span>
        <span className="text-right">T</span>
        <span className="text-right">Pts</span>
        <span className="text-right">NRR</span>
      </div>
      {doc.pointsTable.map((row, i) => (
        <div
          // C5-3: two table rows can carry the same team name —
          // key by position as well.
          key={`${row.team}-${i}`}
          className="grid grid-cols-[16px_1fr_24px_24px_24px_24px_30px_44px] items-baseline border-b border-slate-100 py-1.5 text-md last:border-none dark:border-white/5"
        >
          <span className="tabular-nums text-slate-400">{i + 1}</span>
          <span className="truncate font-bold text-[var(--foreground)]">{row.team}</span>
          <span className="text-right tabular-nums text-slate-500 dark:text-slate-400">{row.played}</span>
          <span className="text-right tabular-nums text-slate-500 dark:text-slate-400">{row.won}</span>
          <span className="text-right tabular-nums text-slate-500 dark:text-slate-400">{row.lost}</span>
          <span className="text-right tabular-nums text-slate-500 dark:text-slate-400">{row.tied}</span>
          <span className="text-right font-extrabold tabular-nums text-[var(--foreground)]">{row.points}</span>
          <span className="text-right tabular-nums text-slate-500 dark:text-slate-400">
            {row.nrr.toFixed(3)}
          </span>
        </div>
      ))}
    </div>
  );
}


/* ===== Tournament Centre Phase 1 (2026-12-13) =====
 * When the route key is a published tournamentId, the snapshot at
 * live_tournaments/{id} drives a full Tournament Centre: header,
 * live strip, and Fixtures / Results / Points Table / Stats tabs
 * (TAIMUR-approved mockup). When no snapshot exists (old
 * name-keyed links, unpublished tournaments, rules not yet
 * deployed) the page falls back to the original name-keyed hub
 * below — graceful degradation by design. */

type CentreTab = 'fixtures' | 'results' | 'table' | 'stats' | 'teams';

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

function CentreFixtureCard({
  fixture,
  language,
  t,
}: {
  fixture: LiveTournamentFixture;
  language: string;
  t: TFn;
}) {
  const cardClass =
    'block rounded-2xl border border-[var(--border)] bg-[var(--card)] p-3.5 shadow-[0_6px_18px_rgba(15,23,42,0.05)]';
  const inner = (
    <>
      {fixture.scheduledAt && (
        <p className="text-sm font-bold text-emerald-700 dark:text-emerald-300">
          {formatFixtureDate(fixture.scheduledAt, language)}
        </p>
      )}
      <p className="mt-0.5 truncate text-lg font-bold text-[var(--foreground)]">
        {fixture.homeTeam} {t('tc_vs', 'vs')} {fixture.awayTeam ?? t('tc_bye', 'BYE')}
      </p>
      {fixture.venue && (
        <p className="mt-0.5 truncate text-md font-medium text-[var(--muted-foreground)]">
          {fixture.venue}
        </p>
      )}
      {fixture.status === 'completed' && fixture.resultText && (
        <p className="mt-1 truncate text-md font-bold text-emerald-700 dark:text-emerald-300">
          {fixture.resultText}
        </p>
      )}
    </>
  );
  // Dead-click fix (2026-12-19): a fixture with a linked match
  // opens its live page; without one it stays a plain card.
  return fixture.matchId ? (
    <Link href={`/live/${fixture.matchId}`} className={`${cardClass} transition-transform active:scale-[0.99]`}>
      {inner}
    </Link>
  ) : (
    <div className={cardClass}>{inner}</div>
  );
}

function CentreStandings({
  snapshot,
  t,
}: {
  snapshot: LiveTournamentDocument;
  t: TFn;
}) {
  if (snapshot.standings.length === 0) {
    return (
      <p className="py-8 text-center text-md font-semibold text-slate-400">
        {t('tc_no_table', 'Points table will appear after the first match')}
      </p>
    );
  }
  return (
    <div>
      <div className="grid grid-cols-[16px_1fr_24px_24px_24px_24px_30px_52px] items-baseline border-b border-slate-200/80 pb-1.5 text-xs font-bold uppercase text-slate-400 dark:border-white/10">
        <span>#</span>
        <span>{t('live_team', 'Team')}</span>
        <span className="text-right">P</span>
        <span className="text-right">W</span>
        <span className="text-right">L</span>
        <span className="text-right">T</span>
        <span className="text-right">Pts</span>
        <span className="text-right">NRR</span>
      </div>
      {snapshot.standings.map((row, i) => (
        <div
          key={`${row.team}-${i}`}
          className="grid grid-cols-[16px_1fr_24px_24px_24px_24px_30px_52px] items-baseline border-b border-slate-100 py-2 text-md last:border-none dark:border-white/5"
        >
          <span className={`tabular-nums font-bold ${i < 2 ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}`}>
            {i + 1}
          </span>
          <span className="truncate font-bold text-[var(--foreground)]">{row.team}</span>
          <span className="text-right tabular-nums text-slate-500 dark:text-slate-400">{row.played}</span>
          <span className="text-right tabular-nums text-slate-500 dark:text-slate-400">{row.wins}</span>
          <span className="text-right tabular-nums text-slate-500 dark:text-slate-400">{row.losses}</span>
          <span className="text-right tabular-nums text-slate-500 dark:text-slate-400">{row.ties}</span>
          <span className="text-right font-extrabold tabular-nums text-[var(--foreground)]">{row.points}</span>
          <span className="text-right tabular-nums text-slate-500 dark:text-slate-400">
            {row.netRunRate >= 0 ? '+' : ''}
            {row.netRunRate.toFixed(3)}
          </span>
        </div>
      ))}
    </div>
  );
}

function CentreLeaders({
  title,
  rows,
  onPlayer,
  hasPlayer,
}: {
  title: string;
  rows: LiveTournamentDocument['leaders']['batting'];
  onPlayer?: (team: string, name: string) => void;
  hasPlayer?: (team: string, name: string) => boolean;
}) {
  if (rows.length === 0) return null;
  return (
    <div className="pt-4 first:pt-0">
      <SectionLabel>{title}</SectionLabel>
      <div className="flex flex-col gap-2">
        {rows.map((row, i) => {
          // Dead-click fix (2026-12-19): press feedback only when
          // a squad profile actually exists for this leader.
          const openable = hasPlayer ? hasPlayer(row.team, row.name) : !!onPlayer;
          const RowTag = openable ? 'button' : 'div';
          return (
          <RowTag
            key={`${row.name}-${i}`}
            {...(openable
              ? { type: 'button' as const, onClick: () => onPlayer?.(row.team, row.name) }
              : {})}
            className={`flex w-full items-baseline gap-2 rounded-2xl border border-[var(--border)] bg-[var(--card)] px-3.5 py-2.5 text-left shadow-[0_6px_18px_rgba(15,23,42,0.05)] ${openable ? 'transition-transform active:scale-[0.99]' : ''}`}
          >
            <span className="w-5 shrink-0 tabular-nums font-bold text-slate-400">{i + 1}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-bold text-[var(--foreground)]">{row.name}</span>
              <span className="block truncate text-sm font-medium text-[var(--muted-foreground)]">
                {row.team} · {row.detail}
              </span>
            </span>
            <span className="shrink-0 text-xl font-extrabold tabular-nums text-emerald-700 dark:text-emerald-300">
              {row.value}
            </span>
          </RowTag>
          );
        })}
      </div>
    </div>
  );
}


/* ===== Tournament Centre Phase 4 (2026-12-13): squads + player
 * profiles, rendered from the snapshot's optional squads list.
 * Absent squads (pre-Phase-4 snapshot, unpublished squads, rules
 * not yet deployed) render the graceful empty state. */

function CentreSquads({
  squads,
  t,
  onPlayer,
}: {
  squads: LiveTournamentSquad[] | undefined;
  t: TFn;
  onPlayer: (team: string, player: LiveTournamentPlayer) => void;
}) {
  if (!squads || squads.length === 0) {
    return (
      <p className="py-8 text-center text-md font-semibold text-slate-400">
        {t('tc_no_squads', 'Squads will appear once the scorer publishes them')}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {squads.map((squad) => (
        <div key={squad.team}>
          <div className="flex items-baseline gap-2">
            <h3 className="min-w-0 flex-1 truncate text-lg font-extrabold text-[var(--foreground)]">
              {squad.team}
            </h3>
            <span className="shrink-0 text-sm font-semibold tabular-nums text-[var(--muted-foreground)]">
              {squad.players.length} {t('tc_players_count', 'players')}
            </span>
          </div>
          {(squad.captain || squad.manager) && (
            <p className="mt-0.5 truncate text-sm font-medium text-[var(--muted-foreground)]">
              {squad.captain
                ? `${t('tc_captain', 'Captain')}: ${squad.captain}`
                : ''}
              {squad.captain && squad.manager ? ' · ' : ''}
              {squad.manager
                ? `${t('tc_manager', 'Manager')}: ${squad.manager}`
                : ''}
            </p>
          )}
          <div className="mt-2 flex flex-col gap-2">
            {squad.players.map((player, i) => (
              <button
                key={`${player.name}-${i}`}
                type="button"
                onClick={() => onPlayer(squad.team, player)}
                className="flex w-full items-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--card)] px-3.5 py-2.5 text-left shadow-[0_6px_18px_rgba(15,23,42,0.05)] transition-transform active:scale-[0.99]"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-bold text-[var(--foreground)]">
                    {player.name}
                    {player.captain ? (
                      <span className="ml-1.5 rounded-full bg-emerald-100 px-1.5 py-0.5 text-xs font-extrabold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                        C
                      </span>
                    ) : null}
                  </span>
                  <span className="block truncate text-sm font-medium tabular-nums text-[var(--muted-foreground)]">
                    {player.matches} {t('tc_profile_matches', 'Matches')}
                    {player.batting
                      ? ` · ${player.batting.runs} ${t('tc_profile_runs', 'Runs')}`
                      : ''}
                    {player.bowling
                      ? ` · ${player.bowling.wickets} ${t('tc_profile_wickets', 'Wickets')}`
                      : ''}
                  </span>
                </span>
                <span className="shrink-0 font-bold text-emerald-600 dark:text-emerald-400">
                  ›
                </span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function StatTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] px-3 py-2.5 text-center shadow-[0_6px_18px_rgba(15,23,42,0.05)]">
      <p className="truncate text-xl font-extrabold tabular-nums text-[var(--foreground)]">
        {value}
      </p>
      <p className="mt-0.5 truncate text-sm font-semibold text-[var(--muted-foreground)]">
        {label}
      </p>
    </div>
  );
}

function CentrePlayerProfile({
  team,
  player,
  t,
  onBack,
}: {
  team: string;
  player: LiveTournamentPlayer;
  t: TFn;
  onBack: () => void;
}) {
  const hasStats = !!player.batting || !!player.bowling || !!player.momAwards;
  return (
    <div>
      <button
        type="button"
        onClick={onBack}
        className="mb-3 rounded-full border border-[var(--border)] px-3 py-1.5 text-sm font-bold text-emerald-700 transition-transform active:scale-95 dark:text-emerald-300"
      >
        ← {t('tc_profile_back', 'Back')}
      </button>
      <h3 className="truncate text-2xl font-extrabold text-[var(--foreground)]">
        {player.name}
        {player.captain ? (
          <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 align-middle text-sm font-extrabold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
            {t('tc_captain', 'Captain')}
          </span>
        ) : null}
      </h3>
      <p className="mt-0.5 truncate text-md font-semibold text-[var(--muted-foreground)]">
        {team}
      </p>

      <div className="mt-4 grid grid-cols-3 gap-2">
        <StatTile
          label={t('tc_profile_matches', 'Matches')}
          value={String(player.matches)}
        />
        <StatTile
          label={t('tc_profile_runs', 'Runs')}
          value={String(player.batting?.runs ?? 0)}
        />
        <StatTile
          label={t('tc_profile_wickets', 'Wickets')}
          value={String(player.bowling?.wickets ?? 0)}
        />
      </div>

      {!hasStats && (
        <p className="py-6 text-center text-md font-semibold text-slate-400">
          {t('tc_profile_not_played', 'Has not played a match in this tournament yet')}
        </p>
      )}

      {player.batting && (
        <div className="pt-5">
          <SectionLabel>{t('tc_profile_batting', 'Batting')}</SectionLabel>
          <div className="grid grid-cols-3 gap-2">
            <StatTile label={t('tc_profile_innings', 'Innings')} value={String(player.batting.innings)} />
            <StatTile label={t('tc_profile_high_score', 'Highest')} value={String(player.batting.highScore)} />
            <StatTile label={t('tc_profile_average', 'Average')} value={player.batting.average.toFixed(2)} />
            <StatTile label={t('tc_profile_strike_rate', 'Strike Rate')} value={player.batting.strikeRate.toFixed(1)} />
            <StatTile label={t('tc_profile_fifties', '50s')} value={String(player.batting.fifties)} />
            <StatTile label={t('tc_profile_hundreds', '100s')} value={String(player.batting.hundreds)} />
            <StatTile label={t('tc_profile_fours', '4s')} value={String(player.batting.fours)} />
            <StatTile label={t('tc_profile_sixes', '6s')} value={String(player.batting.sixes)} />
          </div>
        </div>
      )}

      {player.bowling && (
        <div className="pt-5">
          <SectionLabel>{t('tc_profile_bowling', 'Bowling')}</SectionLabel>
          <div className="grid grid-cols-3 gap-2">
            <StatTile label={t('tc_profile_innings', 'Innings')} value={String(player.bowling.innings)} />
            <StatTile label={t('tc_profile_best', 'Best')} value={player.bowling.bestFigures} />
            <StatTile label={t('tc_profile_economy', 'Economy')} value={player.bowling.economy.toFixed(2)} />
            <StatTile label={t('tc_profile_average', 'Average')} value={player.bowling.average.toFixed(2)} />
          </div>
        </div>
      )}

      {!!player.momAwards && (
        <p className="pt-5 text-center text-md font-extrabold tabular-nums text-emerald-700 dark:text-emerald-300">
          {t('tc_profile_mom', 'Player of the Match awards')}: {player.momAwards}
        </p>
      )}
    </div>
  );
}

function TournamentCentre({
  snapshot,
  liveDocs,
  language,
  t,
}: {
  snapshot: LiveTournamentDocument;
  liveDocs: LiveMatchDocument[];
  language: string;
  t: TFn;
}) {
  const [tab, setTab] = useState<CentreTab>('fixtures');
  const [copied, setCopied] = useState(false);
  // Phase 4: selected player profile sub-view (snapshot-only).
  const [selectedPlayer, setSelectedPlayer] = useState<{
    team: string;
    player: LiveTournamentPlayer;
  } | null>(null);
  const openPlayerByName = (team: string, name: string) => {
    const squad = snapshot.squads?.find(
      (sq) => playerNameKey(sq.team) === playerNameKey(team),
    );
    const player = squad?.players.find(
      (p) => playerNameKey(p.name) === playerNameKey(name),
    );
    if (squad && player) setSelectedPlayer({ team: squad.team, player });
  };
  const hasSquadPlayer = (team: string, name: string): boolean => {
    const squad = snapshot.squads?.find(
      (sq) => playerNameKey(sq.team) === playerNameKey(team),
    );
    return !!squad?.players.some(
      (p) => playerNameKey(p.name) === playerNameKey(name),
    );
  };
  // Phase 2: device-local follow. Only snapshot-keyed Centre
  // pages get the button — legacy name-keyed hub pages have no
  // stable tournamentId to follow or read a snapshot by, so
  // they keep no button (documented Phase 2 decision).
  const { isFollowing, toggleFollow } = useFollowedTournaments();
  const following = isFollowing(snapshot.tournamentId);

  const upcoming = snapshot.fixtures
    .filter((f) => f.status === 'scheduled' && f.awayTeam)
    .sort((a, b) => {
      // Future-dated first (soonest first), undated next,
      // past-dated unrecorded last — a stale fixture must not
      // pin to the top (2026-12-14 audit). Instants compared
      // numerically; ISO string order breaks across offsets.
      const rank = (f: (typeof snapshot.fixtures)[number]): [number, number] => {
        if (!f.scheduledAt) return [1, 0];
        const at = Date.parse(f.scheduledAt);
        if (Number.isNaN(at)) return [1, 0];
        return at >= Date.now() ? [0, at] : [2, at];
      };
      const ra = rank(a);
      const rb = rank(b);
      if (ra[0] !== rb[0]) return ra[0] - rb[0];
      if (ra[1] !== rb[1]) return ra[1] - rb[1];
      return a.round - b.round;
    });
  const completed = snapshot.fixtures
    .filter((f) => f.status === 'completed')
    .sort((a, b) => b.round - a.round);
  const hasStats =
    snapshot.leaders.batting.length > 0 ||
    snapshot.leaders.bowling.length > 0 ||
    snapshot.leaders.mvp.length > 0;

  const handleShare = async () => {
    const url = window.location.href;
    try {
      if (navigator.share) {
        await navigator.share({ title: snapshot.name, url });
        return;
      }
      throw new Error('no-share');
    } catch {
      try {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      } catch {
        /* clipboard unavailable — link is in the address bar */
      }
    }
  };

  const tabs: { id: CentreTab; label: string }[] = [
    { id: 'fixtures', label: t('tc_tab_fixtures', 'Fixtures') },
    { id: 'results', label: t('tc_tab_results', 'Results') },
    { id: 'table', label: t('tc_tab_table', 'Points Table') },
    { id: 'stats', label: t('tc_tab_stats', 'Stats') },
    { id: 'teams', label: t('tc_tab_teams', 'Teams') },
  ];

  return (
    <div className="mx-auto w-full max-w-xl pb-28">
      <div
        className="-mx-4 px-4 pb-6 pt-2"
        style={{ background: 'linear-gradient(180deg, var(--brand-925) 0%, var(--brand-900) 100%)' }}
      >
        <div className="flex items-center gap-2.5 py-1.5">
          <Link
            href="/"
            aria-label={t('live_back_home', 'Back to home')}
            className="flex-none text-2xl font-bold leading-none text-white"
          >
            ←
          </Link>
          <h1 className="min-w-0 flex-1 truncate text-xl font-bold text-white">{snapshot.name}</h1>
          {liveDocs.some((d) => liveFreshness(d, Date.now()) === 'live') && (
            <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-rose-600 px-2.5 py-1 text-xs font-extrabold tracking-[0.08em] text-white">
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute h-full w-full animate-ping rounded-full bg-white opacity-75" />
                <span className="relative h-1.5 w-1.5 rounded-full bg-white" />
              </span>
              LIVE
            </span>
          )}
          <button
            type="button"
            aria-pressed={following}
            onClick={() => {
              if (toggleFollow({ id: snapshot.tournamentId, name: snapshot.name }) === 'cap') {
                void import('@/components/common/AppToast').then(({ showAppToast }) =>
                  showAppToast(t('tc_follow_cap', 'Follow limit reached (20 tournaments). Unfollow one to follow another.')),
                );
              }
            }}
            className={`shrink-0 rounded-full px-3 py-1.5 text-sm font-bold transition-transform active:scale-95 ${
              following
                ? 'border border-white bg-white text-emerald-800'
                : 'border border-white/70 text-white'
            }`}
          >
            {following ? `✓ ${t('tc_following', 'Following')}` : `+ ${t('tc_follow', 'Follow')}`}
          </button>
          <button
            type="button"
            onClick={handleShare}
            className="flex shrink-0 items-center gap-1.5 rounded-full border border-white/50 px-3 py-1.5 text-sm font-bold text-white transition-transform active:scale-95"
          >
            <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
            {copied ? t('tc_link_copied', 'Link copied') : t('tc_share', 'Share')}
          </button>
        </div>
        <p className="truncate pb-1 pl-[30px] text-sm font-medium text-live-sage">
          {snapshot.matchOvers} {t('overs', 'Overs')} · {snapshot.teams.length}{' '}
          {t('tc_teams_count', 'teams')} · {snapshot.format}
        </p>
        {snapshot.champion && (
          <p className="pb-1 pl-[30px] text-md font-extrabold text-white">
            {t('tc_champion', 'Champion')}: {snapshot.champion}
          </p>
        )}
      </div>

      <div className="relative z-10 -mx-4 -mt-[14px] min-h-[46vh] rounded-t-[18px] bg-[var(--card)] px-4 pb-8 pt-3 shadow-[0_-6px_18px_rgba(0,0,0,0.18)]">
        {liveDocs.length > 0 && (
          <div className="pb-4">
            <SectionLabel>
              {t('live_now', 'Live now')} · {liveDocs.length}
            </SectionLabel>
            <div className="flex flex-col gap-2.5">
              {liveDocs.map((doc) => (
                <LiveCard key={doc.matchId} doc={doc} t={t} />
              ))}
            </div>
          </div>
        )}

        {selectedPlayer ? (
          <div className="pt-1">
            <CentrePlayerProfile
              team={selectedPlayer.team}
              player={selectedPlayer.player}
              t={t}
              onBack={() => setSelectedPlayer(null)}
            />
          </div>
        ) : (
          <>
        <div className="flex overflow-x-auto border-b border-slate-200/80 dark:border-white/10" role="tablist">
          {tabs.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`flex-1 whitespace-nowrap px-2 py-2.5 text-md transition-colors ${
                tab === id
                  ? 'border-b-[3px] border-emerald-500 font-extrabold text-emerald-700 dark:text-emerald-300'
                  : 'border-b-[3px] border-transparent font-semibold text-slate-400'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="pt-4">
          {tab === 'fixtures' &&
            (upcoming.length === 0 ? (
              <p className="py-8 text-center text-md font-semibold text-slate-400">
                {t('tc_no_fixtures', 'No upcoming fixtures')}
              </p>
            ) : (
              <div className="flex flex-col gap-2.5">
                {upcoming.map((f) => (
                  <CentreFixtureCard key={f.id} fixture={f} language={language} t={t} />
                ))}
              </div>
            ))}

          {tab === 'results' &&
            (completed.length === 0 ? (
              <p className="py-8 text-center text-md font-semibold text-slate-400">
                {t('tc_no_results', 'No results yet')}
              </p>
            ) : (
              <div className="flex flex-col gap-2.5">
                {completed.map((f) => (
                  <CentreFixtureCard key={f.id} fixture={f} language={language} t={t} />
                ))}
              </div>
            ))}

          {tab === 'table' && <CentreStandings snapshot={snapshot} t={t} />}

          {tab === 'stats' &&
            (hasStats ? (
              <div>
                <CentreLeaders title={t('tc_most_runs', 'Most Runs')} rows={snapshot.leaders.batting} onPlayer={openPlayerByName} hasPlayer={hasSquadPlayer} />
                <CentreLeaders title={t('tc_most_wickets', 'Most Wickets')} rows={snapshot.leaders.bowling} onPlayer={openPlayerByName} hasPlayer={hasSquadPlayer} />
                <CentreLeaders
                  title={t('tc_mvp', 'MVP — Player of the Tournament')}
                  rows={snapshot.leaders.mvp}
                  onPlayer={openPlayerByName}
                  hasPlayer={hasSquadPlayer}
                />
              </div>
            ) : (
              <p className="py-8 text-center text-md font-semibold text-slate-400">
                {t('tc_no_stats', 'Stats will appear after the first match')}
              </p>
            ))}

          {tab === 'teams' && (
            <CentreSquads
              squads={snapshot.squads}
              t={t}
              onPlayer={(team, player) => setSelectedPlayer({ team, player })}
            />
          )}
        </div>
          </>
        )}

        {/* Tournament Discovery (2026-12-14): onward link so a
            spectator who arrived by shared link can find every
            other public tournament too. */}
        <Link
          href="/live/tournaments"
          className="mt-6 flex items-center justify-center gap-1.5 rounded-full border border-emerald-700 px-4 py-2.5 text-md font-bold text-emerald-700 transition-transform active:scale-95 dark:border-emerald-400 dark:text-emerald-300"
        >
          {t('tc_browse_public', 'Browse public tournaments')} ›
        </Link>
      </div>
    </div>
  );
}

export default function LiveTournamentHubPage() {
  const { t, language } = useLanguage();
  const key = useShellRouteParam('key', 2);
  const tournamentName = key ?? '';
  const [docs, setDocs] = useState<LiveMatchDocument[]>([]);
  const [resolved, setResolved] = useState(false);
  // Tournament Centre Phase 1: undefined = still resolving,
  // null = no published snapshot (legacy name-keyed hub).
  const [snapshot, setSnapshot] = useState<LiveTournamentDocument | null | undefined>(undefined);

  useEffect(() => {
    if (!key) return;
    setSnapshot(undefined);
    return subscribeLiveTournament(key, (next) => setSnapshot(next));
  }, [key]);

  // Live strip keys off the tournament NAME on live documents:
  // the snapshot's name when published, else the route key
  // (old name-keyed links).
  const liveName = snapshot?.name ?? key;
  useEffect(() => {
    if (!liveName) return;
    setResolved(false);
    return subscribeLiveMatchesByTournament(liveName, (next) => {
      setDocs(next);
      setResolved(true);
    });
  }, [liveName]);

  // Re-evaluate staleness every minute, like the other live
  // surfaces: a dead broadcast must stop presenting as live even
  // when no new snapshot ever arrives.
  const [, setStaleTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setStaleTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);

  if (!key || !resolved || snapshot === undefined) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <p className="animate-pulse text-sm font-bold text-[var(--muted-foreground)]">
          {t('live_loading', 'Loading live match…')}
        </p>
      </div>
    );
  }

  const now = Date.now();
  const liveDocs = docs.filter((d) => isLiveVisible(d, now));
  const anyLiveNow = liveDocs.some((d) => liveFreshness(d, now) === 'live');
  // The freshest doc carrying a table wins — docs arrive sorted by
  // updatedAtMs descending, so the first hit is the freshest.
  // Bug hunt 4 D-LOW-3: the table obeys the SAME staleness window
  // as the live cards — a broadcast abandoned mid-match must not
  // keep the hub populated with a hours-old table after every
  // other surface has aged the match out.
  const tableDoc =
    docs.find(
      (d) =>
        // Live/paused docs, plus a fresh completed doc inside the
        // same cap window (its table is the recent-results table).
        (isLiveVisible(d, now) ||
          (d.status === 'completed' && now - (d.updatedAtMs ?? 0) < liveCapMs(liveDocOvers(d)))) &&
        d.pointsTable &&
        d.pointsTable.length > 0,
    ) ??
    null;
  const results = docs
    .filter((d) => d.status === 'completed')
    .sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0))
    .slice(0, 10);
  const hasAnything = liveDocs.length > 0 || tableDoc != null || results.length > 0;

  if (snapshot) {
    return (
      <TournamentCentre snapshot={snapshot} liveDocs={liveDocs} language={language} t={t} />
    );
  }

  return (
    <div className="mx-auto w-full max-w-xl pb-28">
      {/* ===== Green header zone (mirrors the broadcast page) ===== */}
      <div
        className="-mx-4 px-4 pb-6 pt-2"
        style={{ background: 'linear-gradient(180deg, var(--brand-925) 0%, var(--brand-900) 100%)' }}
      >
        <div className="flex items-center gap-2.5 py-1.5">
          <Link
            href="/"
            aria-label={t('live_back_home', 'Back to home')}
            className="flex-none text-2xl font-bold leading-none text-white"
          >
            ←
          </Link>
          <h1 className="min-w-0 flex-1 truncate text-xl font-bold text-white">
            {tournamentName}
          </h1>
          {anyLiveNow && (
            <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-rose-600 px-2.5 py-1 text-xs font-extrabold tracking-[0.08em] text-white">
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute h-full w-full animate-ping rounded-full bg-white opacity-75" />
                <span className="relative h-1.5 w-1.5 rounded-full bg-white" />
              </span>
              LIVE
            </span>
          )}
        </div>
        <p className="truncate pb-1 pl-[30px] text-sm font-medium text-live-sage">
          {t('live_tournament_hub', 'Tournament hub')}
        </p>
      </div>

      {/* ===== Sheet ===== */}
      <div className="relative z-10 -mx-4 -mt-[14px] min-h-[46vh] rounded-t-[18px] bg-[var(--card)] px-4 pb-8 pt-3 shadow-[0_-6px_18px_rgba(0,0,0,0.18)]">
        {!hasAnything ? (
          <div className="flex flex-col items-center justify-center gap-2 px-2 py-14 text-center">
            <p className="text-xl font-extrabold text-[var(--foreground)]">
              {t('live_hub_no_live', 'No live matches for this tournament right now')}
            </p>
            <p className="text-md font-medium text-[var(--muted-foreground)]">
              {t(
                'live_hub_no_live_hint',
                'Live matches, the points table and results from this tournament will appear here.',
              )}
            </p>
          </div>
        ) : (
          <>
            <div>
              <SectionLabel>
                {t('live_now', 'Live now')}
                {liveDocs.length > 0 ? ` · ${liveDocs.length}` : ''}
              </SectionLabel>
              {liveDocs.length === 0 ? (
                <p className="pb-1 text-md font-semibold text-slate-400">
                  {t('live_hub_no_live', 'No live matches for this tournament right now')}
                </p>
              ) : (
                <div className="flex flex-col gap-2.5">
                  {liveDocs.map((doc) => (
                    <LiveCard key={doc.matchId} doc={doc} t={t} />
                  ))}
                </div>
              )}
            </div>

            {tableDoc && <PointsTable doc={tableDoc} t={t} />}

            {results.length > 0 && (
              <div className="pt-5">
                <SectionLabel>{t('live_recent_results', 'Recent results')}</SectionLabel>
                {results.map((doc) => (
                  <Link
                    key={doc.matchId}
                    href={`/live/${doc.matchId}`}
                    className="block border-b border-slate-100 py-2.5 last:border-none dark:border-white/5"
                  >
                    <p className="truncate text-lg font-bold text-[var(--foreground)]">
                      {doc.teamA} vs {doc.teamB}
                    </p>
                    <p className="mt-0.5 truncate text-md font-semibold text-emerald-700 dark:text-emerald-300">
                      {doc.resultText ?? doc.statusLine}
                    </p>
                  </Link>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
