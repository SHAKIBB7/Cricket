'use client';

/**
 * LiveNowSectionLive — the Home screen "LIVE NOW" list (Live
 * Spectating, 2026-11-25). Shows every match currently being
 * broadcast publicly; tapping a card opens the broadcast view at
 * /live/{matchId}.
 *
 * Phase 5.2b (performance trims): this is the Firestore-backed
 * implementation, split out of LiveNowSection so the wrapper can
 * dynamic-import it on idle. Its static imports of the live
 * services are what pulled the ~71 KB gz Firestore SDK chunk into
 * Home's initial bundle; Home's own data is local (Dexie), so the
 * SDK now arrives with this module, a beat after first paint. The
 * live viewer routes import the services directly and are
 * unchanged — Firestore is load-bearing there.
 *
 * Hydration-safe: the first render (server + client) is always the
 * empty state; the Firestore subscription starts in an effect and the
 * section simply does not exist when nothing is live. Stale docs
 * (scorer's app closed mid-match without ending the broadcast) age
 * out through the freshness tiers (paused at 45 min, gone past
 * the format cap — domain/live/liveFreshness).
 */

import React, { useEffect, useState } from 'react';
import { Entrance } from '@/components/motion/Entrance';
import Link from 'next/link';
import { Eye } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { subscribeLiveMatches } from '@/infrastructure/live/LiveWatchService';
import { isLiveVisible, liveFreshness, liveMinutesAgo } from '@/domain/live/liveFreshness';
import { toBnDigits } from '@/domain/live/commentary';
import { useLiveViewerCount } from '@/infrastructure/live/LivePresenceService';
import { readFollowedTeams } from '@/infrastructure/live/LivePushService';
import type { LiveMatchDocument } from '@/domain/live/types';

/** Phase 1 (2026-12-01): live viewer count for one LIVE NOW card.
 * Count-only presence poll (no heartbeat from Home; Phase 5.1b —
 * the count is polled server-side, never streamed); the card list
 * itself is already capped by subscribeLiveMatches' limit(50).
 * Renders nothing while the count is unknown or zero. */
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

function teamScoreLines(
  doc: LiveMatchDocument,
): [{ text: string; batting: boolean }, { text: string; batting: boolean }] {
  // Bug Hunt 4 (C-LOW-4): rows are matched to innings by name, but
  // two user teams can share a name. Claiming innings as they are
  // matched makes the second same-named row fall through to the
  // next innings with that name instead of repeating the first
  // innings' score on both rows.
  //
  // Bug Hunt 5 (C5-2): with DISTINCT names each row claims the
  // LATEST innings carrying its name. A side that bats twice
  // (a super over after a tie) has two innings in the array; the
  // first-match claim showed the stale first-innings score as if
  // it were live and the super-over innings appeared nowhere.
  // Identical names keep the positional claim below: the two
  // rows are indistinguishable by name, so order is the only
  // honest mapping. Either way the BAT badge belongs to the row
  // whose claimed innings is the doc's current (latest) innings.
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

export function LiveNowSectionLive() {
  const { t, language } = useLanguage();
  const [docs, setDocs] = useState<LiveMatchDocument[]>([]);
  // Phase 5 (2026-12-01): teams followed on this device (local
  // state from the live page's Follow toggles) sort their matches
  // first and carry a marker. Loaded in an effect — the first
  // render stays the plain list (hydration-safe).
  const [followedTeams, setFollowedTeams] = useState<string[]>([]);

  useEffect(() => {
    return subscribeLiveMatches((next) => {
      setDocs(next);
    });
  }, []);

  useEffect(() => {
    setFollowedTeams(readFollowedTeams());
  }, []);

  // Bug hunt 2026-11-26 P-F3: the staleness filter used to run only
  // inside the snapshot callback, so on an idle Home screen a dead
  // match (scorer's app closed, no further doc changes anywhere)
  // stayed "LIVE NOW" forever. Re-evaluate every minute.
  const [, setStaleTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setStaleTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);

  const now = Date.now();
  const isFollowedMatch = (d: LiveMatchDocument): boolean =>
    followedTeams.includes(d.teamA) || followedTeams.includes(d.teamB);
  // Stable sort: followed teams' matches first, the rest keep
  // the subscription's order.
  // Live expiry tiers (2026-12-20): paused docs (45 min..cap) stay
  // listed muted; past-cap docs drop out entirely.
  const visibleDocs = docs
    .filter((d) => isLiveVisible(d, now))
    .sort((x, y) => Number(isFollowedMatch(y)) - Number(isFollowedMatch(x)));

  if (visibleDocs.length === 0) return null;

  return (
    <Entrance>
    <section aria-label={t('live_now', 'Live now')} className="flex flex-col gap-2.5">
      <div className="flex items-center gap-2 px-0.5">
        <span className="relative flex h-2.5 w-2.5">
          {visibleDocs.some((d) => liveFreshness(d, now) === 'live') ? (
            <>
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-75" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-red-500" />
            </>
          ) : (
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-slate-400" />
          )}
        </span>
        <h2 className="text-md font-extrabold uppercase tracking-[0.08em] text-red-600 dark:text-red-400">
          {t('live_now', 'Live now')}
        </h2>
        <span className="ml-auto text-xs font-semibold text-[var(--muted-foreground)]">
          {visibleDocs.length} {visibleDocs.length === 1 ? t('live_match', 'match') : t('live_matches', 'matches')}
        </span>
      </div>

      {visibleDocs.map((doc) => {
        const tier = liveFreshness(doc, now);
        const [a, b] = teamScoreLines(doc);
        const striker = doc.current?.striker;
        const bowler = doc.current?.bowler;
        return (
          <Link
            key={doc.matchId}
            href={`/live/${doc.matchId}`}
            className="block rounded-[20px] border border-[var(--border)] bg-[var(--card)] p-3.5 shadow-[0_6px_18px_rgba(15,23,42,0.05)] transition-transform active:scale-[0.99]"
          >
            <div className="mb-2 flex items-center gap-2">
              {tier === 'live' ? (
                <span className="flex items-center gap-1.5 rounded-full bg-gold px-2 py-0.5 text-xs font-extrabold tracking-[0.08em] text-gold-foreground">
                  <span className="h-1.5 w-1.5 rounded-full bg-gold-foreground" />
                  LIVE
                </span>
              ) : (
                <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-slate-500 px-2 py-0.5 text-xs font-extrabold tracking-[0.08em] text-white">
                  <span className="h-1.5 w-1.5 rounded-full bg-white/80" />
                  {t('live_paused_badge', 'PAUSED')}
                </span>
              )}
              <span className="truncate text-sm font-bold uppercase tracking-wide text-[var(--muted-foreground)]">
                {[doc.tournamentName, doc.formatLabel].filter(Boolean).join(' · ')}
              </span>
              {isFollowedMatch(doc) && (
                <span className="shrink-0 rounded-full bg-emerald-600 px-2 py-0.5 text-xs font-extrabold tracking-[0.08em] text-white">
                  {t('live_following_badge', 'Following')}
                </span>
              )}
              <CardViewerCount matchId={doc.matchId} />
              <span className="ml-auto shrink-0 text-xs font-bold text-emerald-600 dark:text-emerald-400">
                {t('live_watch', 'Watch')} ›
              </span>
            </div>

            {[doc.teamA, doc.teamB].map((team, i) => {
              const line = i === 0 ? a : b;
              return (
                // C-LOW-4: key by position too — the two rows can
                // carry the same team display name.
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
                  language === 'bn' ? toBnDigits(liveMinutesAgo(doc, now)) : String(liveMinutesAgo(doc, now)),
                )}
              </p>
            )}

            {(striker || bowler) && (
              <p className="mt-1.5 truncate px-0.5 text-sm font-semibold text-[var(--muted-foreground)]">
                {striker && (
                  <>
                    {t('live_batting', 'Batting')}:{' '}
                    <span className="font-bold text-[var(--foreground)]">
                      {striker.name} {striker.runs}* ({striker.balls})
                    </span>
                  </>
                )}
                {striker && bowler && ' · '}
                {bowler && (
                  <>
                    {t('live_bowling', 'Bowling')}: {bowler.name} {bowler.wickets}/{bowler.runs}
                  </>
                )}
              </p>
            )}
          </Link>
        );
      })}
    </section>
    </Entrance>
  );
}
