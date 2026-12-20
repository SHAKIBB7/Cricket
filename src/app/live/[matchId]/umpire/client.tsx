'use client';

/**
 * UmpireMatchPage — the chromeless umpire view (International
 * programme Phase 3.2, 2026-12-04): a big-type, glanceable second
 * screen for the on-field umpire at /live/[matchId]/umpire. It
 * reads the SAME public LiveMatchDocument as the broadcast page
 * (sign-in-free, no new backend) and keeps only what an umpire
 * needs at arm's length: the score, overs, chase math or balls
 * remaining, the pair at the crease, the bowler, this over's
 * balls, win% and the DLS par. No tabs, no commentary, no graphs.
 *
 * Design: the broadcast page's deep-green header zone (brand-925 →
 * brand-900, emerald brand-400 score) stretched to the full screen —
 * the deliberate dark "broadcast" surface, like the profile modals.
 *
 * Data notes: innings-1 balls remaining needs the match's over
 * allocation — Phase 3.2 publishes it inside the snapshot as
 * current.totalOvers; documents published before that fall back
 * to parsing the format label (the broadcast page's own trick),
 * and when neither exists the figure simply hides. The projected
 * score is derived viewer-side exactly as the broadcast page
 * derives it. DLS par reuses domain/live/dlsPar (innings 2 only).
 */

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { MotionNumber } from '@/components/common/MotionNumber';
import { useLanguage } from '@/context/LanguageContext';
import { useShellRouteParam } from '@/lib/useShellRouteParam';
import { subscribeLiveMatch } from '@/infrastructure/live/LiveWatchService';
import { liveFreshness, liveMinutesAgo } from '@/domain/live/liveFreshness';
import { toBnDigits } from '@/domain/live/commentary';
import { dlsParScore } from '@/domain/live/dlsPar';
import type { LiveMatchDocument, LiveOverSummary } from '@/domain/live/types';

/** Total overs of the match parsed from the format label
 * ("T20", "T10", "ODI · 50 overs", "6 overs"); the fallback for
 * documents published before current.totalOvers existed. */
function totalOversFromFormat(formatLabel: string): number | null {
  const withOvers = formatLabel.match(/(\d+)\s*overs/i);
  if (withOvers) return parseInt(withOvers[1], 10);
  const tMatch = formatLabel.match(/^T(\d+)$/i);
  if (tMatch) return parseInt(tMatch[1], 10);
  return null;
}

/** Big ball chip — the broadcast page's token tones at umpire
 * size: 0/1/2/3/wd/nb = white fill, dark text; 4 = solid deep
 * emerald, 6 = solid emerald, W = solid red. */
function bigChipClass(token: string): string {
  let tone = 'border-white/40 bg-white text-slate-800';
  if (token === 'W') tone = 'border-transparent bg-live-wicket text-white';
  else if (token === '4') tone = 'border-transparent bg-brand-800 text-white';
  else if (token === '6') tone = 'border-transparent bg-brand-600 text-white';
  return `flex h-11 w-11 flex-none items-center justify-center rounded-full border-2 text-xl font-extrabold ${tone}`;
}

function BigBallTokens({ tokens, padToSix = false }: { tokens: string[]; padToSix?: boolean }) {
  const legal = tokens.filter((tok) => !tok.includes('wd') && !tok.includes('nb')).length;
  const empties = padToSix ? Math.max(0, 6 - legal) : 0;
  return (
    <span className="flex flex-wrap items-center gap-2">
      {tokens.map((token, i) => (
        <span key={i} className={bigChipClass(token)}>
          {token}
        </span>
      ))}
      {Array.from({ length: empties }, (_, i) => (
        <span
          key={`empty-${i}`}
          className="flex h-11 w-11 flex-none items-center justify-center rounded-full border-2 border-white/25"
        />
      ))}
    </span>
  );
}

/** One glanceable figure: huge value, small uppercase label. */
function BigStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl bg-white/10 px-4 py-3">
      <p className="text-6xl font-black leading-none tabular-nums text-white">{value}</p>
      <p className="mt-1.5 text-base font-bold uppercase tracking-[0.08em] text-emerald-100/70">
        {label}
      </p>
    </div>
  );
}

export default function UmpireMatchPage() {
  const { t, language } = useLanguage();
  const matchId = useShellRouteParam('matchId', 1);
  const [doc, setDoc] = useState<LiveMatchDocument | null>(null);
  const [resolved, setResolved] = useState(false);
  // Bug Hunt 7 (2026-12-08): same slow-load guard as the broadcast
  // page — a stalled subscription must not spin "Loading…" forever.
  const [slowLoad, setSlowLoad] = useState(false);

  useEffect(() => {
    if (!matchId) return;
    setResolved(false);
    setSlowLoad(false);
    const slowTimer = setTimeout(() => setSlowLoad(true), 15_000);
    const unsubscribe = subscribeLiveMatch(matchId, (next) => {
      setDoc(next);
      setResolved(true);
    });
    return () => {
      clearTimeout(slowTimer);
      unsubscribe();
    };
  }, [matchId]);

  // Same staleness discipline as the broadcast page (D-M2): an
  // abandoned broadcast stops presenting as live even when no new
  // snapshot ever arrives.
  const [, setStaleTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setStaleTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);

  const shell = (children: React.ReactNode) => (
    <div className="min-h-screen bg-gradient-to-b from-brand-925 to-brand-900 text-white">
      <div className="mx-auto flex min-h-screen w-full max-w-2xl flex-col py-4">{children}</div>
    </div>
  );

  if (!matchId || !resolved) {
    return shell(
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center">
        <p className="animate-pulse text-base font-bold text-emerald-100/80">
          {t('live_loading', 'Loading live match…')}
        </p>
        {slowLoad && matchId && (
          <>
            <p className="text-sm font-medium text-emerald-100/70">
              {t('live_loading_slow', 'This is taking longer than usual — the connection may be slow.')}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-full bg-emerald-500 px-5 py-2 text-sm font-bold text-white"
            >
              {t('live_retry', 'Retry')}
            </button>
          </>
        )}
      </div>,
    );
  }

  if (!doc) {
    return shell(
      <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
        <p className="text-xl font-extrabold">
          {t('live_not_available', 'This live match is not available')}
        </p>
        <p className="text-sm font-medium text-emerald-100/70">
          {t('live_not_available_hint', 'It may have ended or the broadcast was stopped.')}
        </p>
        <Link
          href={`/live/${matchId}`}
          className="mt-1 rounded-full bg-brand-700 px-4 py-2 text-sm font-bold text-white active:scale-95"
        >
          {t('live_umpire_full_view', 'Full live view')}
        </Link>
      </div>,
    );
  }

  const freshness = liveFreshness(doc, Date.now());
  const isLive = freshness === 'live';
  const isPaused = freshness === 'paused';
  const finished = freshness === 'ended';
  const cur = doc.current;
  const curInn = cur
    ? (doc.innings.filter((i) => i.team === cur.battingTeam).pop() ??
      doc.innings[doc.innings.length - 1])
    : undefined;
  const isChase = !!cur && (curInn?.inningsNumber === 2 || cur.target != null);
  // Phase 3.2: the snapshot's own allocation wins; the format
  // label is only the pre-3.2 fallback.
  const totalOvers = cur?.totalOvers ?? totalOversFromFormat(doc.formatLabel);

  const header = (
    <div className="flex items-start justify-between gap-3">
      <Link
        href={`/live/${matchId}`}
        className="text-sm font-bold text-emerald-100/70 active:scale-95"
      >
        ← {t('live_umpire_full_view', 'Full live view')}
      </Link>
      <div className="text-right">
        {isLive ? (
          <p className="flex items-center justify-end gap-2 text-sm font-black tracking-[0.14em]">
            <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-brand-400" />
            LIVE
          </p>
        ) : isPaused ? (
          <p className="text-sm font-black uppercase tracking-[0.14em] text-emerald-100/70">
            {t('live_paused_badge', 'PAUSED')}
          </p>
        ) : (
          <p className="text-sm font-black uppercase tracking-[0.14em] text-emerald-100/70">
            {t('live_umpire_match_finished', 'Match finished')}
          </p>
        )}
        {isPaused && (
          <p className="mt-0.5 text-sm font-semibold text-emerald-100/50">
            {t('live_paused_line', 'Paused — scorer offline · last update {n} min ago').replace(
              '{n}',
              language === 'bn'
                ? toBnDigits(liveMinutesAgo(doc, Date.now()))
                : String(liveMinutesAgo(doc, Date.now())),
            )}
          </p>
        )}
        {(doc.updatedAtMs ?? 0) > 0 && (
          <p className="mt-0.5 text-sm font-semibold text-emerald-100/50">
            {t('score_live_last_published', 'Last published')}{' '}
            {new Date(doc.updatedAtMs).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            })}
          </p>
        )}
      </div>
    </div>
  );

  const titleBlock = (
    <div className="mt-3">
      <p className="text-base font-black uppercase tracking-[0.22em] text-brand-400">
        {t('live_umpire_title', 'Umpire View')}
      </p>
      <p className="mt-1 truncate text-xl font-bold text-emerald-50/90">
        {doc.teamA} vs {doc.teamB} · {doc.formatLabel}
      </p>
    </div>
  );

  // Finished (or the scorer's broadcast has gone stale): the
  // result is the whole story — show it big, with the innings
  // lines under it.
  if (finished) {
    return shell(
      <>
        {header}
        {titleBlock}
        <div className="flex flex-1 flex-col justify-center py-8">
          <p className="text-5xl font-black leading-tight">
            {doc.resultText ?? doc.statusLine}
          </p>
          <div className="mt-6 space-y-3">
            {doc.innings.map((inn) => (
              <div
                key={inn.inningsNumber}
                className="flex items-baseline justify-between rounded-2xl bg-white/10 px-4 py-3"
              >
                <span className="truncate text-2xl font-extrabold uppercase">{inn.team}</span>
                <span className="text-[24px] font-black tabular-nums">
                  {inn.runs}/{inn.wickets}{' '}
                  <span className="text-xl font-bold text-emerald-100/70">
                    ({inn.oversText} ov)
                  </span>
                </span>
              </div>
            ))}
          </div>
        </div>
      </>,
    );
  }

  // Live document but no innings yet: the broadcast exists, the
  // match has not started.
  if (!cur) {
    return shell(
      <>
        {header}
        {titleBlock}
        <div className="flex flex-1 items-center justify-center py-8 text-center">
          <p className="text-[26px] font-extrabold">
            {t('live_umpire_waiting', 'Waiting for the match to start')}
          </p>
        </div>
      </>,
    );
  }

  // Innings-1 figures: balls remaining from the allocation, and
  // the projected score derived exactly as the broadcast page
  // derives it (hidden until there is a rate to project from).
  const ballsRemaining =
    !isChase && totalOvers != null ? Math.max(0, totalOvers * 6 - cur.ballsBowled) : null;
  let projected: number | null = null;
  if (!isChase && ballsRemaining != null && ballsRemaining > 0 && cur.ballsBowled > 0 && cur.crr > 0) {
    projected = Math.round(cur.runs + (cur.crr * ballsRemaining) / 6);
  }

  // DLS par at the current chase position (broadcast par — the
  // innings began with the full allocation, never interrupted).
  const firstInn = doc.innings.find((i) => i.inningsNumber === 1);
  let dlsPar: { par: number; delta: number } | null = null;
  if (isChase && cur.ballsBowled > 0 && firstInn && totalOvers != null) {
    const par = dlsParScore({
      team1Runs: firstInn.runs,
      totalOvers,
      ballsBowled: cur.ballsBowled,
      wicketsLost: cur.wickets,
    });
    if (par != null) dlsPar = { par, delta: cur.runs - par };
  }

  const thisOver: LiveOverSummary | undefined =
    cur.overs && cur.overs.length > 0 ? cur.overs[cur.overs.length - 1] : undefined;

  return shell(
    <>
      {header}
      {titleBlock}

      {/* Score — the one thing that must read from the middle of
          the pitch. */}
      <div className="mt-4">
        <p className="truncate text-[24px] font-extrabold uppercase tracking-wide">
          {cur.battingTeam}
        </p>
        <p className="text-[88px] font-black leading-none tabular-nums text-brand-400">
          <MotionNumber value={cur.runs} />/<MotionNumber value={cur.wickets} />
        </p>
        <p className="mt-1 text-4xl font-bold tabular-nums text-emerald-50">
          {cur.oversText} ov{totalOvers != null ? ` / ${totalOvers}` : ''}
        </p>
      </div>

      {/* The math the umpire actually checks. */}
      <div className="mt-5 grid grid-cols-2 gap-3">
        {isChase ? (
          <>
            {cur.target != null && (
              <BigStat label={t('live_target', 'Target')} value={String(cur.target)} />
            )}
            {cur.runsNeeded != null && (
              <BigStat
                label={t('live_umpire_runs_needed', 'runs needed')}
                value={String(cur.runsNeeded)}
              />
            )}
            {cur.ballsLeft != null && (
              <BigStat
                label={t('live_umpire_balls_remaining', 'Balls remaining')}
                value={String(cur.ballsLeft)}
              />
            )}
            {cur.reqRate != null && <BigStat label="RRR" value={cur.reqRate.toFixed(2)} />}
            <BigStat label="CRR" value={cur.crr.toFixed(2)} />
          </>
        ) : (
          <>
            {ballsRemaining != null && (
              <BigStat
                label={t('live_umpire_balls_remaining', 'Balls remaining')}
                value={String(ballsRemaining)}
              />
            )}
            <BigStat label="CRR" value={cur.crr.toFixed(2)} />
            {projected != null && (
              <BigStat label={t('live_projected', 'Projected')} value={String(projected)} />
            )}
          </>
        )}
      </div>

      {/* Win % mini-bar (same model + colours as the broadcast
          page; renders whenever the builder supplied a value). */}
      {cur.winPct != null && (
        <div className="mt-5">
          <div className="flex items-end justify-between gap-3">
            <p className="min-w-0">
              <span className="block truncate text-base font-bold uppercase tracking-[0.06em] text-emerald-100/70">
                {cur.battingTeam}
              </span>
              <span className="text-[26px] font-black leading-none">{cur.winPct}%</span>
            </p>
            <p className="pb-0.5 text-center text-base font-semibold text-emerald-100/60">
              {t('live_win_predictor', 'Realtime Win %')}
            </p>
            <p className="min-w-0 text-right">
              <span className="block truncate text-base font-bold uppercase tracking-[0.06em] text-emerald-100/70">
                {cur.bowlingTeam}
              </span>
              <span className="text-[26px] font-black leading-none">{100 - cur.winPct}%</span>
            </p>
          </div>
          <div className="mt-2 flex h-3 overflow-hidden rounded-full bg-brand-400">
            <div
              className="h-full bg-brand-700 transition-all duration-500"
              style={{ width: `${cur.winPct}%` }}
            />
          </div>
        </div>
      )}

      {/* DLS par (innings 2, rain situations). */}
      {dlsPar && (
        <div className="mt-5 flex items-baseline justify-between rounded-2xl bg-white/10 px-4 py-3">
          <span className="text-xl font-bold text-emerald-100/80">
            {t('live_dls_par', 'DLS Par')}
          </span>
          <span className="text-[24px] font-black tabular-nums">
            {dlsPar.par}
            {dlsPar.delta > 0 && (
              <span className="ml-2 text-[17px] font-extrabold text-brand-400">
                +{dlsPar.delta} {t('live_ahead', 'ahead')}
              </span>
            )}
            {dlsPar.delta < 0 && (
              <span className="ml-2 text-[17px] font-extrabold text-rose-300">
                {dlsPar.delta} {t('live_behind', 'behind')}
              </span>
            )}
            {dlsPar.delta === 0 && (
              <span className="ml-2 text-[17px] font-bold text-emerald-100/70">
                {t('live_level_par', 'Level with par')}
              </span>
            )}
          </span>
        </div>
      )}

      {/* Pair at the crease + the bowler. */}
      {(cur.striker || cur.nonStriker || cur.bowler) && (
        <div className="mt-5 space-y-3 rounded-2xl bg-white/10 px-4 py-4">
          {cur.striker && (
            <div className="flex items-baseline justify-between gap-3">
              <span className="truncate text-[23px] font-extrabold">
                {cur.striker.name} <span className="text-brand-400">*</span>
              </span>
              <span className="text-[23px] font-black tabular-nums">
                {cur.striker.runs}{' '}
                <span className="text-[17px] font-bold text-emerald-100/70">
                  ({cur.striker.balls})
                </span>
              </span>
            </div>
          )}
          {cur.nonStriker && (
            <div className="flex items-baseline justify-between gap-3">
              <span className="truncate text-[23px] font-bold text-emerald-50/90">
                {cur.nonStriker.name}
              </span>
              <span className="text-[23px] font-black tabular-nums">
                {cur.nonStriker.runs}{' '}
                <span className="text-[17px] font-bold text-emerald-100/70">
                  ({cur.nonStriker.balls})
                </span>
              </span>
            </div>
          )}
          {cur.bowler && (
            <>
              <div className="border-t border-white/15" />
              <div className="flex items-baseline justify-between gap-3">
                <span className="truncate text-3xl font-bold text-emerald-50/90">
                  {cur.bowler.name}
                </span>
                <span className="text-3xl font-black tabular-nums">
                  {cur.bowler.wickets}-{cur.bowler.runs}{' '}
                  <span className="text-xl font-bold text-emerald-100/70">
                    ({cur.bowler.oversText} ov)
                  </span>
                </span>
              </div>
            </>
          )}
        </div>
      )}

      {/* This over, ball by ball. */}
      {thisOver && (
        <div className="mt-5">
          <p className="mb-2 text-md font-bold uppercase tracking-[0.08em] text-emerald-100/70">
            {t('live_this_over', 'This over')} · {t('live_over', 'Over')} {thisOver.over}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <BigBallTokens tokens={thisOver.balls} padToSix={isLive} />
            <span className="ml-1 text-[20px] font-black tabular-nums">= {thisOver.runs}</span>
          </div>
        </div>
      )}
    </>,
  );
}
