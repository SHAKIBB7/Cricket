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
 * (#0B3D2E → #065F46) over one continuous sheet with rounded top
 * corners; the live cards mirror Home's LIVE NOW cards.
 *
 * Hydration-safe: the first render is always the loading state;
 * the Firestore subscription starts in an effect.
 */

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Eye } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { useShellRouteParam } from '@/lib/useShellRouteParam';
import {
  LIVE_STALE_AFTER_MS,
  subscribeLiveMatchesByTournament,
} from '@/infrastructure/live/LiveWatchService';
import { useLiveViewerCount } from '@/infrastructure/live/LivePresenceService';
import type { LiveMatchDocument } from '@/domain/live/types';

type TFn = (key: string, fallback: string) => string;

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <p className="mb-1.5 text-[12.5px] font-semibold text-slate-400">{children}</p>;
}

/** Viewer count for one hub live card (count-only, no heartbeat —
 * the same reuse as Home's LIVE NOW cards). */
function CardViewerCount({ matchId }: { matchId: string }) {
  const count = useLiveViewerCount(matchId, { register: false });
  if (count == null || count <= 0) return null;
  return (
    <span className="flex shrink-0 items-center gap-1 text-[11px] font-bold tabular-nums text-[var(--muted-foreground)]">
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
  const [a, b] = teamScoreLines(doc);
  return (
    <Link
      href={`/live/${doc.matchId}`}
      className="block rounded-[20px] border border-[var(--border)] bg-[var(--card)] p-3.5 shadow-[0_6px_18px_rgba(15,23,42,0.05)] transition-transform active:scale-[0.99]"
    >
      <div className="mb-2 flex items-center gap-2">
        <span className="flex items-center gap-1.5 rounded-full bg-red-500 px-2 py-0.5 text-[10px] font-extrabold tracking-[0.08em] text-white">
          <span className="h-1.5 w-1.5 rounded-full bg-white" />
          LIVE
        </span>
        <span className="truncate text-[11.5px] font-bold uppercase tracking-wide text-[var(--muted-foreground)]">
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
              className={`truncate text-[15px] font-bold ${line.batting ? 'text-[var(--foreground)]' : 'text-slate-600 dark:text-slate-300'}`}
            >
              {team}
            </span>
            {line.batting && (
              <span className="shrink-0 text-[10px] font-extrabold tracking-wide text-emerald-600 dark:text-emerald-400">
                ● BAT
              </span>
            )}
            <span className="ml-auto shrink-0 text-[15px] font-extrabold tabular-nums text-[var(--foreground)]">
              {line.text}
            </span>
          </div>
        );
      })}

      <div className="mt-2 rounded-[10px] bg-emerald-50 px-2.5 py-1.5 text-[12.5px] font-bold text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300">
        {doc.statusLine}
      </div>
    </Link>
  );
}

function PointsTable({ doc, t }: { doc: LiveMatchDocument; t: TFn }) {
  if (!doc.pointsTable || doc.pointsTable.length === 0) return null;
  return (
    <div className="pt-5">
      <SectionLabel>{t('live_points_table', 'Points table')}</SectionLabel>
      <div className="grid grid-cols-[16px_1fr_24px_24px_24px_24px_30px_44px] items-baseline border-b border-slate-200/80 pb-1.5 text-[10.5px] font-bold uppercase tracking-wide text-slate-400 dark:border-white/10">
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
          className="grid grid-cols-[16px_1fr_24px_24px_24px_24px_30px_44px] items-baseline border-b border-slate-100 py-1.5 text-[12.5px] last:border-none dark:border-white/5"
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

export default function LiveTournamentHubPage() {
  const { t } = useLanguage();
  const key = useShellRouteParam('key', 2);
  const tournamentName = key ?? '';
  const [docs, setDocs] = useState<LiveMatchDocument[]>([]);
  const [resolved, setResolved] = useState(false);

  useEffect(() => {
    if (!key) return;
    setResolved(false);
    return subscribeLiveMatchesByTournament(key, (next) => {
      setDocs(next);
      setResolved(true);
    });
  }, [key]);

  // Re-evaluate staleness every minute, like the other live
  // surfaces: a dead broadcast must stop presenting as live even
  // when no new snapshot ever arrives.
  const [, setStaleTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setStaleTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);

  if (!key || !resolved) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <p className="animate-pulse text-sm font-bold text-[var(--muted-foreground)]">
          {t('live_loading', 'Loading live match…')}
        </p>
      </div>
    );
  }

  const now = Date.now();
  const liveDocs = docs.filter(
    (d) => d.status === 'live' && now - (d.updatedAtMs ?? 0) < LIVE_STALE_AFTER_MS,
  );
  // The freshest doc carrying a table wins — docs arrive sorted by
  // updatedAtMs descending, so the first hit is the freshest.
  // Bug hunt 4 D-LOW-3: the table obeys the SAME staleness window
  // as the live cards — a broadcast abandoned mid-match must not
  // keep the hub populated with a hours-old table after every
  // other surface has aged the match out.
  const tableDoc =
    docs.find(
      (d) =>
        now - (d.updatedAtMs ?? 0) < LIVE_STALE_AFTER_MS &&
        d.pointsTable &&
        d.pointsTable.length > 0,
    ) ?? null;
  const results = docs
    .filter((d) => d.status === 'completed')
    .sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0))
    .slice(0, 10);
  const hasAnything = liveDocs.length > 0 || tableDoc != null || results.length > 0;

  return (
    <div className="mx-auto w-full max-w-xl px-4 pb-28">
      {/* ===== Green header zone (mirrors the broadcast page) ===== */}
      <div
        className="-mx-4 px-4 pb-6 pt-2"
        style={{ background: 'linear-gradient(180deg, #0B3D2E 0%, #065F46 100%)' }}
      >
        <div className="flex items-center gap-2.5 py-1.5">
          <Link
            href="/"
            aria-label={t('live_back_home', 'Back to home')}
            className="flex-none text-[19px] font-bold leading-none text-white"
          >
            ←
          </Link>
          <h1 className="min-w-0 flex-1 truncate text-[15.5px] font-bold text-white">
            {tournamentName}
          </h1>
          {liveDocs.length > 0 && (
            <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-rose-600 px-2.5 py-1 text-[10.5px] font-extrabold tracking-[0.08em] text-white">
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute h-full w-full animate-ping rounded-full bg-white opacity-75" />
                <span className="relative h-1.5 w-1.5 rounded-full bg-white" />
              </span>
              LIVE
            </span>
          )}
        </div>
        <p className="truncate pb-1 pl-[30px] text-[11.5px] font-medium text-[#9DB8A9]">
          {t('live_tournament_hub', 'Tournament hub')}
        </p>
      </div>

      {/* ===== Sheet ===== */}
      <div className="relative z-10 -mx-4 -mt-[14px] min-h-[46vh] rounded-t-[18px] bg-[var(--card)] px-4 pb-8 pt-3 shadow-[0_-6px_18px_rgba(0,0,0,0.18)]">
        {!hasAnything ? (
          <div className="flex flex-col items-center justify-center gap-2 px-2 py-14 text-center">
            <p className="text-[15px] font-extrabold text-[var(--foreground)]">
              {t('live_hub_no_live', 'No live matches for this tournament right now')}
            </p>
            <p className="text-[13px] font-medium text-[var(--muted-foreground)]">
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
                <p className="pb-1 text-[13px] font-semibold text-slate-400">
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
                    <p className="truncate text-[13.5px] font-bold text-[var(--foreground)]">
                      {doc.teamA} vs {doc.teamB}
                    </p>
                    <p className="mt-0.5 truncate text-[12.5px] font-semibold text-emerald-700 dark:text-emerald-300">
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
