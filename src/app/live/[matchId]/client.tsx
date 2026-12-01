'use client';

/**
 * LiveMatchPage — the public broadcast view for one live match (Live
 * Spectating, 2026-11-25; Live Pro rebuild 2026-12-01). Read-only
 * and sign-in-free: it renders the published LiveMatchDocument and
 * updates in realtime as the scorer's phone publishes each ball.
 *
 * Live Pro follows the approved Cricbuzz/CREX-style mockup: a sticky
 * dark-green hero, then Live / Scorecard / Overs / Graphs / Info
 * tabs with full detail — complete ball-by-ball history grouped by
 * over, fall of wickets, partnerships, yet-to-bat, Manhattan/Worm
 * graphs, squads and the tournament points table.
 *
 * BACKWARD COMPATIBILITY: v1 documents (schemaVersion 1) lack every
 * v2 field (per-innings extras/feed/overs, squads, pointsTable,
 * sr/econ). Every v2 section is guarded on data presence and the
 * page degrades to the v1 experience instead of crashing.
 */

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useLanguage } from '@/context/LanguageContext';
import { useShellRouteParam } from '@/lib/useShellRouteParam';
import { LIVE_STALE_AFTER_MS, subscribeLiveMatch } from '@/infrastructure/live/LiveWatchService';
import { manhattanSeries, wormSeries } from '@/domain/live/chartSeries';
import type {
  LiveBatterLine,
  LiveBowlerLine,
  LiveFeedItem,
  LiveInningsSummary,
  LiveMatchDocument,
  LiveOverSummary,
} from '@/domain/live/types';

type Tab = 'live' | 'scorecard' | 'overs' | 'graphs' | 'info';
type TFn = (key: string, fallback: string) => string;

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Strike rate of a batter line; v1 lines carry no sr — derive it. */
function srOf(bat: LiveBatterLine): number {
  if (typeof bat.sr === 'number') return bat.sr;
  return bat.balls > 0 ? round2((bat.runs * 100) / bat.balls) : 0;
}

/** Economy of a bowler line; v1 lines carry no econ — derive it. */
function econOf(bowl: LiveBowlerLine): number {
  if (typeof bowl.econ === 'number') return bowl.econ;
  return bowl.ballsBowled > 0 ? round2((bowl.runs * 6) / bowl.ballsBowled) : 0;
}

/** Total overs of the match parsed from the format label
 * ("T20", "T10", "ODI · 50 overs", "6 overs"); null when the label
 * carries no number (the projected-score chip then hides). */
function totalOversFromFormat(formatLabel: string): number | null {
  const withOvers = formatLabel.match(/(\d+)\s*overs/i);
  if (withOvers) return parseInt(withOvers[1], 10);
  const tMatch = formatLabel.match(/^T(\d+)$/i);
  if (tMatch) return parseInt(tMatch[1], 10);
  return null;
}

function ballTokenClass(token: string, isLast: boolean): string {
  let base = 'bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-300';
  if (token === 'W') base = 'bg-rose-600 text-white';
  else if (token === '4') base = 'bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300';
  else if (token === '6') base = 'bg-emerald-600 text-white';
  else if (token.includes('wd') || token.includes('nb'))
    base = 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300';
  return `flex h-[27px] min-w-[27px] items-center justify-center rounded-full px-1 text-[11.5px] font-extrabold ${base} ${
    isLast ? 'ring-2 ring-emerald-500 ring-offset-1 dark:ring-offset-slate-900' : ''
  }`;
}

function BallTokens({ tokens, lastLive = false }: { tokens: string[]; lastLive?: boolean }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {tokens.map((token, i) => (
        <span key={i} className={ballTokenClass(token, lastLive && i === tokens.length - 1)}>
          {token}
        </span>
      ))}
    </span>
  );
}

function CardTitle({ children }: { children: React.ReactNode }) {
  return (
    <p className="mb-2 text-[11px] font-extrabold uppercase tracking-[0.07em] text-slate-400">
      {children}
    </p>
  );
}

function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`rounded-[18px] border border-[var(--border)] bg-[var(--card)] p-3.5 ${className}`}>
      {children}
    </div>
  );
}

/** Batting table (mockup columns): name + dismissal sub-line, then
 * R B 4s 6s SR right-aligned. Used by the Live pair card and the
 * Scorecard tab. */
function BattingTable({
  lines,
  creaseName,
  t,
}: {
  lines: LiveBatterLine[];
  /** Striker's name — gets the * marker. */
  creaseName?: string | null;
  t: TFn;
}) {
  return (
    <div>
      <div className="grid grid-cols-[1fr_30px_30px_24px_24px_46px] items-baseline text-[10.5px] font-bold uppercase tracking-wide text-slate-400">
        <span>{t('live_batter', 'Batter')}</span>
        <span className="text-right">R</span>
        <span className="text-right">B</span>
        <span className="text-right">4s</span>
        <span className="text-right">6s</span>
        <span className="text-right">SR</span>
      </div>
      {lines.map((bat) => (
        <div
          key={bat.name}
          className="grid grid-cols-[1fr_30px_30px_24px_24px_46px] items-baseline border-b border-slate-50 py-1.5 text-[13px] last:border-none dark:border-white/5"
        >
          <span className="min-w-0">
            <span className="block truncate font-bold text-slate-800 dark:text-slate-100">
              {bat.name}
              {creaseName === bat.name && <span className="text-emerald-600 dark:text-emerald-400"> *</span>}
            </span>
            <span className="block truncate text-[11px] font-medium text-slate-400">
              {bat.out ? (bat.dismissalText ?? 'out') : t('live_not_out', 'not out')}
            </span>
          </span>
          <span className="text-right font-extrabold tabular-nums text-[var(--foreground)]">{bat.runs}</span>
          <span className="text-right font-semibold tabular-nums text-slate-500 dark:text-slate-400">{bat.balls}</span>
          <span className="text-right font-semibold tabular-nums text-slate-500 dark:text-slate-400">{bat.fours}</span>
          <span className="text-right font-semibold tabular-nums text-slate-500 dark:text-slate-400">{bat.sixes}</span>
          <span className="text-right font-semibold tabular-nums text-slate-500 dark:text-slate-400">
            {srOf(bat).toFixed(1)}
          </span>
        </div>
      ))}
    </div>
  );
}

/** Bowling table (mockup columns): name, O M R W Econ. */
function BowlingTable({ lines, t }: { lines: LiveBowlerLine[]; t: TFn }) {
  return (
    <div>
      <div className="grid grid-cols-[1fr_36px_24px_30px_24px_46px] items-baseline text-[10.5px] font-bold uppercase tracking-wide text-slate-400">
        <span>{t('live_bowler', 'Bowler')}</span>
        <span className="text-right">O</span>
        <span className="text-right">M</span>
        <span className="text-right">R</span>
        <span className="text-right">W</span>
        <span className="text-right">Econ</span>
      </div>
      {lines.map((bowl) => (
        <div
          key={bowl.name}
          className="grid grid-cols-[1fr_36px_24px_30px_24px_46px] items-baseline border-b border-slate-50 py-1.5 text-[13px] last:border-none dark:border-white/5"
        >
          <span className="truncate font-bold text-slate-800 dark:text-slate-100">{bowl.name}</span>
          <span className="text-right font-extrabold tabular-nums text-[var(--foreground)]">{bowl.oversText}</span>
          <span className="text-right font-semibold tabular-nums text-slate-500 dark:text-slate-400">{bowl.maidens}</span>
          <span className="text-right font-semibold tabular-nums text-slate-500 dark:text-slate-400">{bowl.runs}</span>
          <span className="text-right font-semibold tabular-nums text-slate-500 dark:text-slate-400">{bowl.wickets}</span>
          <span className="text-right font-semibold tabular-nums text-slate-500 dark:text-slate-400">
            {econOf(bowl).toFixed(1)}
          </span>
        </div>
      ))}
    </div>
  );
}

interface OverGroup {
  over: number;
  summary: LiveOverSummary | undefined;
  /** Feed items of this over, newest first. */
  items: LiveFeedItem[];
}

/** Group an innings' full feed by over (newest over first). The
 * over of a feed item comes from its broadcast notation ("16.3" is
 * a ball of over 17). */
function groupFeedByOver(feed: LiveFeedItem[], overs: LiveOverSummary[]): OverGroup[] {
  const byOver = new Map<number, LiveFeedItem[]>();
  for (const item of feed) {
    const parsed = parseFloat(item.overText);
    if (!Number.isFinite(parsed)) continue;
    const over = Math.floor(parsed) + 1;
    const arr = byOver.get(over);
    if (arr) arr.push(item);
    else byOver.set(over, [item]);
  }
  const overNums = new Set<number>([...byOver.keys(), ...overs.map((o) => o.over)]);
  return [...overNums]
    .sort((a, b) => b - a)
    .map((over) => ({
      over,
      summary: overs.find((o) => o.over === over),
      items: (byOver.get(over) ?? []).slice().reverse(),
    }));
}

function FeedItemRow({ item }: { item: LiveFeedItem }) {
  return (
    <div className="flex gap-3 border-b border-slate-100 py-2 last:border-none dark:border-white/5">
      <span className="min-w-[34px] pt-px text-[12px] font-extrabold tabular-nums text-emerald-600 dark:text-emerald-400">
        {item.overText}
      </span>
      <span
        className={`text-[13px] leading-snug ${item.kind === 'wicket' ? 'font-semibold text-red-700 dark:text-red-300' : 'text-slate-600 dark:text-slate-300'}`}
      >
        {item.text}
      </span>
    </div>
  );
}

const CHART_COLORS = ['#059669', '#F59E0B', '#3B82F6', '#E11D48'];

/** Manhattan: per-over runs as grouped vertical bars. */
/** v1 documents carry over summaries only on `current`; lend them
 * to the current batting team's innings so the graphs still draw. */
function inningsWithOvers(doc: LiveMatchDocument): LiveInningsSummary[] {
  const cur = doc.current;
  if (!cur || cur.overs.length === 0) return doc.innings;
  return doc.innings.map((inn) =>
    inn.overs && inn.overs.length > 0
      ? inn
      : inn.team === cur.battingTeam
        ? { ...inn, overs: cur.overs }
        : inn,
  );
}

function ManhattanChart({ doc }: { doc: LiveMatchDocument }) {
  const series = manhattanSeries(inningsWithOvers(doc));
  if (series.length === 0) return null;
  const W = 340;
  const H = 132;
  const padB = 16;
  const padT = 10;
  const maxOvers = Math.max(...series.map((s) => s.points.length));
  const maxRuns = Math.max(6, ...series.flatMap((s) => s.points.map((p) => p.runs)));
  const groupW = W / maxOvers;
  const barW = Math.max(3, groupW / series.length - 3);
  const y = (runs: number) => H - padB - (runs / maxRuns) * (H - padT - padB);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Manhattan">
      <line x1={0} y1={H - padB} x2={W} y2={H - padB} stroke="currentColor" strokeOpacity={0.15} />
      {series.map((s, si) =>
        s.points.map((p) => {
          const x = (p.over - 1) * groupW + si * (barW + 3) + 1.5;
          return (
            <rect
              key={`${s.inningsNumber}-${p.over}`}
              x={x}
              y={y(p.runs)}
              width={barW}
              height={H - padB - y(p.runs)}
              rx={1.5}
              fill={CHART_COLORS[si % CHART_COLORS.length]}
              opacity={p.wickets > 0 ? 1 : 0.75}
            />
          );
        }),
      )}
      {Array.from({ length: maxOvers }, (_, i) => (
        <text
          key={i}
          x={i * groupW + groupW / 2}
          y={H - 4}
          textAnchor="middle"
          fontSize={8}
          fill="currentColor"
          opacity={0.45}
        >
          {i + 1}
        </text>
      ))}
      <text x={2} y={9} fontSize={8} fill="currentColor" opacity={0.45}>
        {maxRuns}
      </text>
    </svg>
  );
}

/** Worm: cumulative runs lines, one per innings. */
function WormChart({ doc }: { doc: LiveMatchDocument }) {
  const series = wormSeries(inningsWithOvers(doc));
  if (series.length === 0) return null;
  const W = 340;
  const H = 132;
  const padB = 16;
  const padT = 10;
  const padR = 6;
  const maxOver = Math.max(...series.flatMap((s) => s.points.map((p) => p.over)));
  const maxRuns = Math.max(10, ...series.flatMap((s) => s.points.map((p) => p.cumulative)));
  const x = (over: number) => (over / Math.max(1, maxOver)) * (W - padR);
  const y = (runs: number) => H - padB - (runs / maxRuns) * (H - padT - padB);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Worm">
      <line x1={0} y1={H - padB} x2={W} y2={H - padB} stroke="currentColor" strokeOpacity={0.15} />
      {series.map((s, si) => {
        const color = CHART_COLORS[si % CHART_COLORS.length];
        const pts = s.points.map((p) => `${x(p.over)},${y(p.cumulative)}`).join(' ');
        const last = s.points[s.points.length - 1];
        return (
          <g key={s.inningsNumber}>
            <polyline points={pts} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" />
            {s.points.slice(1).map((p) => (
              <circle key={p.over} cx={x(p.over)} cy={y(p.cumulative)} r={2} fill={color} />
            ))}
            {last && (
              <text x={Math.min(x(last.over) + 4, W - 26)} y={y(last.cumulative) - 3} fontSize={8.5} fontWeight={700} fill={color}>
                {last.cumulative}
              </text>
            )}
          </g>
        );
      })}
      <text x={2} y={9} fontSize={8} fill="currentColor" opacity={0.45}>
        {maxRuns}
      </text>
    </svg>
  );
}

function ChartLegend({ doc }: { doc: LiveMatchDocument }) {
  const series = manhattanSeries(inningsWithOvers(doc));
  if (series.length === 0) return null;
  return (
    <div className="mb-1.5 flex flex-wrap gap-x-4 gap-y-1">
      {series.map((s, si) => (
        <span key={s.inningsNumber} className="flex items-center gap-1.5 text-[11.5px] font-bold text-[var(--foreground)]">
          <span
            className="h-2.5 w-2.5 rounded-[3px]"
            style={{ background: CHART_COLORS[si % CHART_COLORS.length] }}
          />
          {s.team} — {s.points.length > 0 ? s.points[s.points.length - 1].cumulative : 0}
        </span>
      ))}
    </div>
  );
}

export default function LiveMatchPage() {
  const { t } = useLanguage();
  const matchId = useShellRouteParam('matchId', 1);
  const [doc, setDoc] = useState<LiveMatchDocument | null>(null);
  const [resolved, setResolved] = useState(false);
  const [tab, setTab] = useState<Tab>('live');
  // Explicit open/closed choices for feed over-groups, keyed
  // "innings:over"; absent = default (latest over open).
  const [openOvers, setOpenOvers] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!matchId) return;
    setResolved(false);
    return subscribeLiveMatch(matchId, (next) => {
      setDoc(next);
      setResolved(true);
    });
  }, [matchId]);

  // Bug hunt 2026-11-26 D-M2: re-evaluate staleness every minute so
  // an abandoned broadcast stops presenting as live even when no new
  // snapshot ever arrives.
  const [, setStaleTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setStaleTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);

  if (!matchId || !resolved) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <p className="animate-pulse text-sm font-bold text-[var(--muted-foreground)]">
          {t('live_loading', 'Loading live match…')}
        </p>
      </div>
    );
  }

  if (!doc) {
    return (
      <div className="mx-auto flex min-h-[50vh] w-full max-w-xl flex-col items-center justify-center gap-3 px-4 text-center">
        <p className="text-base font-extrabold text-slate-800 dark:text-slate-100">
          {t('live_not_available', 'This live match is not available')}
        </p>
        <p className="text-sm font-medium text-[var(--muted-foreground)]">
          {t('live_not_available_hint', 'It may have ended or the broadcast was stopped.')}
        </p>
        <Link href="/" className="mt-1 rounded-full bg-emerald-600 px-4 py-2 text-sm font-bold text-white active:scale-95">
          {t('live_back_home', 'Back to home')}
        </Link>
      </div>
    );
  }

  // D-M2: a doc with no update for LIVE_STALE_AFTER_MS is ended,
  // not live — the scorer's app is gone (see LivePublishService's
  // unpublish queue for the delete side of this).
  const isLive =
    doc.status === 'live' && Date.now() - (doc.updatedAtMs ?? 0) < LIVE_STALE_AFTER_MS;
  const cur = doc.current;
  // The innings summary the `current` state belongs to (the last
  // summary of the batting team). v1 docs: present, but without the
  // v2 detail fields.
  const curInn: LiveInningsSummary | undefined = cur
    ? (doc.innings.filter((i) => i.team === cur.battingTeam).pop() ??
      doc.innings[doc.innings.length - 1])
    : undefined;

  // Hero team rows: one per innings played, plus a "yet to bat"
  // row for the side that has not batted.
  const heroRows: { team: string; score: string | null; overs: string | null; active: boolean }[] =
    doc.innings.length > 0
      ? doc.innings.map((inn) => ({
          team: inn.team,
          score: `${inn.runs}/${inn.wickets}`,
          overs: inn.oversText,
          active: !!cur && inn.team === cur.battingTeam,
        }))
      : [
          { team: doc.teamA, score: null, overs: null, active: false },
          { team: doc.teamB, score: null, overs: null, active: false },
        ];
  if (doc.innings.length === 1) {
    const batted = doc.innings[0].team;
    const other = batted === doc.teamA ? doc.teamB : doc.teamA;
    heroRows.push({ team: other, score: null, overs: null, active: false });
  }

  // Projected first-innings score: current runs + CRR over the
  // overs remaining (needs the format's total overs).
  const totalOvers = totalOversFromFormat(doc.formatLabel);
  let projected: number | null = null;
  if (cur && isLive && curInn && curInn.inningsNumber === 1 && totalOvers != null) {
    const ballsLeft = totalOvers * 6 - cur.ballsBowled;
    if (ballsLeft > 0) projected = Math.round(cur.runs + (cur.crr * ballsLeft) / 6);
  }

  const thisOver: LiveOverSummary | undefined =
    cur && cur.overs && cur.overs.length > 0 ? cur.overs[cur.overs.length - 1] : undefined;

  const feedGroups: OverGroup[] =
    curInn && curInn.feed ? groupFeedByOver(curInn.feed, curInn.overs ?? []) : [];
  const latestOver = feedGroups.length > 0 ? feedGroups[0].over : null;

  const tabs: [Tab, string][] = [
    ['live', t('live_tab_live', 'Live')],
    ['scorecard', t('live_tab_scorecard', 'Scorecard')],
    ['overs', t('live_tab_overs', 'Overs')],
    ['graphs', t('live_tab_graphs', 'Graphs')],
    ['info', t('live_tab_info', 'Info')],
  ];

  return (
    <div className="mx-auto w-full max-w-xl px-4 pb-28">
      {/* Sticky header: top bar + hero + win probability + tabs */}
      <div className="sticky top-0 z-20 -mx-4 bg-[var(--background)] px-4 pb-2 pt-2">
        <div className="flex flex-col gap-3">
          {/* Top bar */}
          <div className="flex items-center gap-2 rounded-[18px] px-3 py-2.5 text-white" style={{ background: '#0B3D2E' }}>
            <Link
              href="/"
              aria-label={t('live_back_home', 'Back to home')}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/10 text-lg font-bold text-white"
            >
              ‹
            </Link>
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-[13.5px] font-extrabold tracking-wide">
                {doc.tournamentName || `${doc.teamA} vs ${doc.teamB}`}
              </h1>
              {doc.venue && <p className="truncate text-[11px] font-medium text-white/70">{doc.venue}</p>}
            </div>
            {isLive ? (
              <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-rose-600 px-2.5 py-1 text-[10.5px] font-extrabold tracking-[0.08em] text-white">
                <span className="relative flex h-1.5 w-1.5">
                  <span className="absolute h-full w-full animate-ping rounded-full bg-white opacity-75" />
                  <span className="relative h-1.5 w-1.5 rounded-full bg-white" />
                </span>
                LIVE
              </span>
            ) : (
              <span className="shrink-0 rounded-full bg-slate-700 px-2.5 py-1 text-[10.5px] font-extrabold tracking-[0.08em] text-white">
                {t('live_result_badge', 'RESULT')}
              </span>
            )}
          </div>

          {/* Score hero */}
          <div
            className="overflow-hidden rounded-[22px] p-4 text-white shadow-[0_12px_26px_rgba(4,60,40,0.35)]"
            style={{ background: 'linear-gradient(160deg, #0B3D2E 0%, #065F46 100%)' }}
          >
            {heroRows.map((row) => (
              <div key={row.team} className="flex items-baseline gap-2 py-0.5">
                <span
                  className={`truncate text-[15.5px] font-extrabold tracking-wide ${row.active || row.score ? '' : 'text-white/50'}`}
                >
                  {row.team}
                  {row.active && isLive && <span className="ml-1.5 text-[11px] text-amber-300">🏏</span>}
                </span>
                {row.score ? (
                  <span className="ml-auto shrink-0 text-[19px] font-extrabold tabular-nums leading-none">
                    {row.score}{' '}
                    <span className="text-[12.5px] font-semibold text-white/80">({row.overs} ov)</span>
                  </span>
                ) : (
                  <span className="ml-auto shrink-0 text-[12.5px] font-semibold text-white/50">
                    {doc.innings.length > 0 ? t('live_yet_to_bat', 'Yet to bat') : ''}
                  </span>
                )}
              </div>
            ))}
            <div className="mt-2.5 rounded-[10px] bg-white/15 px-2.5 py-1.5 text-[12.5px] font-bold">
              {isLive ? doc.statusLine : (doc.resultText ?? doc.statusLine)}
            </div>
            {cur && (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                <span className="rounded-full bg-white/15 px-2.5 py-1 text-[10.5px] font-bold tabular-nums">
                  CRR {cur.crr.toFixed(2)}
                </span>
                {cur.target != null && (
                  <span className="rounded-full bg-white/15 px-2.5 py-1 text-[10.5px] font-bold tabular-nums">
                    {t('live_target', 'Target')} {cur.target}
                  </span>
                )}
                {cur.reqRate != null && (
                  <span className="rounded-full bg-white/15 px-2.5 py-1 text-[10.5px] font-bold tabular-nums">
                    REQ {cur.reqRate.toFixed(2)}
                  </span>
                )}
                {projected != null && (
                  <span className="rounded-full bg-white/15 px-2.5 py-1 text-[10.5px] font-bold tabular-nums">
                    {t('live_projected', 'Projected')} {projected}
                  </span>
                )}
                <span className="rounded-full bg-amber-500 px-2.5 py-1 text-[10.5px] font-extrabold text-emerald-950">
                  {doc.formatLabel}
                </span>
                {doc.tossText && (
                  <span className="max-w-full truncate rounded-full bg-white/15 px-2.5 py-1 text-[10.5px] font-bold">
                    {doc.tossText}
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Win probability (chase) */}
          {cur && cur.winPct != null && (
            <div>
              <div className="mb-1 flex items-baseline justify-between text-[11px] font-extrabold tracking-wide text-[var(--muted-foreground)]">
                <span>
                  {cur.battingTeam} {cur.winPct}%
                </span>
                <span className="tracking-[0.07em]">{t('live_win_predictor', 'WIN PREDICTOR')}</span>
                <span>
                  {cur.bowlingTeam} {100 - cur.winPct}%
                </span>
              </div>
              <div className="flex h-2 overflow-hidden rounded-full">
                <div className="bg-emerald-500 transition-all duration-500" style={{ width: `${cur.winPct}%` }} />
                <div className="flex-1 bg-slate-300 dark:bg-slate-600" />
              </div>
            </div>
          )}

          {/* Tabs */}
          <div className="flex rounded-[14px] border border-[var(--border)] bg-[var(--card)]">
            {tabs.map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`flex-1 border-b-[2.5px] px-1 py-2.5 text-[12.5px] font-bold transition-all active:scale-95 ${
                  tab === key
                    ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                    : 'border-transparent text-[var(--muted-foreground)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-3 pt-1">
        {tab === 'live' && cur && (
          <>
            {/* Batting / bowling now */}
            <Card>
              <BattingTable
                lines={[cur.striker, cur.nonStriker].filter((b): b is LiveBatterLine => b !== null)}
                creaseName={cur.striker?.name}
                t={t}
              />
              {cur.bowler && (
                <div className="mt-3">
                  <BowlingTable lines={[cur.bowler]} t={t} />
                </div>
              )}
              {thisOver && thisOver.balls.length > 0 && (
                <div className="mt-3 flex items-center gap-2.5 border-t border-slate-100 pt-3 dark:border-white/5">
                  <span className="text-[10.5px] font-extrabold uppercase tracking-[0.06em] text-slate-400">
                    {t('live_this_over', 'This over')}
                  </span>
                  <BallTokens tokens={thisOver.balls} lastLive={isLive} />
                  <span className="ml-auto text-[11px] font-semibold tabular-nums text-slate-400">
                    {thisOver.runs} {t('live_runs', 'runs')}
                    {thisOver.wickets > 0 ? ` · ${thisOver.wickets}W` : ''}
                  </span>
                </div>
              )}
            </Card>

            {/* Full ball-by-ball, grouped by over */}
            {feedGroups.length > 0 ? (
              <Card>
                <CardTitle>{t('live_ball_by_ball', 'Ball by ball')}</CardTitle>
                {feedGroups.map((group) => {
                  const key = `${curInn?.inningsNumber ?? 0}:${group.over}`;
                  const isDefault = group.over === latestOver;
                  const open = openOvers[key] ?? isDefault;
                  return (
                    <div key={key} className="border-b border-slate-100 last:border-none dark:border-white/5">
                      {open ? (
                        <>
                          <button
                            type="button"
                            onClick={() => setOpenOvers((prev) => ({ ...prev, [key]: false }))}
                            className="flex w-full items-center gap-2 py-2 text-left"
                          >
                            <span className="text-[12px] font-extrabold text-[var(--foreground)]">
                              {t('live_over', 'Over')} {group.over}
                            </span>
                            {group.summary && (
                              <span className="text-[11.5px] font-semibold tabular-nums text-slate-400">
                                {group.summary.runs} {t('live_runs', 'runs')}
                                {group.summary.wickets > 0 ? ` · ${group.summary.wickets}W` : ''}
                              </span>
                            )}
                            <span className="ml-auto text-slate-400">▾</span>
                          </button>
                          {group.items.map((item, i) => (
                            <FeedItemRow key={`${item.ts}-${i}`} item={item} />
                          ))}
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setOpenOvers((prev) => ({ ...prev, [key]: true }))}
                          className="flex w-full items-center gap-2.5 py-2 text-left"
                        >
                          <span className="min-w-[52px] text-[12px] font-extrabold text-[var(--foreground)]">
                            {t('live_over', 'Over')} {group.over}
                          </span>
                          {group.summary ? (
                            <BallTokens tokens={group.summary.balls} />
                          ) : (
                            <span className="flex-1" />
                          )}
                          <span className="ml-auto shrink-0 text-[11.5px] font-semibold tabular-nums text-slate-400">
                            {group.summary
                              ? `${group.summary.runs} ${t('live_runs', 'runs')}${group.summary.wickets > 0 ? ` · ${group.summary.wickets}W` : ''}`
                              : ''}
                          </span>
                          <span className="text-slate-400">▸</span>
                        </button>
                      )}
                    </div>
                  );
                })}
                {isLive && (
                  <p className="pt-2 text-center text-[11px] font-semibold text-slate-400">
                    {t('live_auto_update', 'Auto-updates after every ball · no refresh needed')}
                  </p>
                )}
              </Card>
            ) : (
              cur.feed.length > 0 && (
                <Card>
                  <CardTitle>{t('live_ball_by_ball', 'Ball by ball')}</CardTitle>
                  {cur.feed.map((item, i) => (
                    <FeedItemRow key={`${item.ts}-${i}`} item={item} />
                  ))}
                  {isLive && (
                    <p className="pt-2 text-center text-[11px] font-semibold text-slate-400">
                      {t('live_auto_update', 'Auto-updates after every ball · no refresh needed')}
                    </p>
                  )}
                </Card>
              )
            )}
          </>
        )}

        {tab === 'live' && !cur && (
          <Card>
            <p className="py-4 text-center text-sm font-semibold text-slate-400">
              {t('live_yet_to_start', 'Yet to start')}
            </p>
          </Card>
        )}

        {tab === 'scorecard' && (
          <div className="flex flex-col gap-3">
            {doc.innings.map((inn) => {
              const rr = inn.ballsBowled > 0 ? round2((inn.runs * 6) / inn.ballsBowled) : 0;
              const extras = inn.extras;
              const extrasParts = extras
                ? [
                    extras.byes > 0 ? `b ${extras.byes}` : null,
                    extras.legByes > 0 ? `lb ${extras.legByes}` : null,
                    extras.wides > 0 ? `w ${extras.wides}` : null,
                    extras.noBalls > 0 ? `nb ${extras.noBalls}` : null,
                    extras.penalties > 0 ? `pen ${extras.penalties}` : null,
                  ].filter((p): p is string => p !== null)
                : [];
              return (
                <Card key={inn.inningsNumber}>
                  <div className="mb-2 flex items-baseline">
                    <span className="text-[14.5px] font-extrabold text-[var(--foreground)]">{inn.team}</span>
                    <span className="ml-auto text-[14.5px] font-extrabold tabular-nums text-[var(--foreground)]">
                      {inn.runs}/{inn.wickets}{' '}
                      <span className="text-[12px] font-semibold text-slate-400">({inn.oversText} ov)</span>
                    </span>
                  </div>
                  <BattingTable lines={inn.batting} t={t} />
                  {extras && (
                    <div className="flex items-baseline justify-between py-1.5 text-[12.5px]">
                      <span className="font-semibold text-slate-500 dark:text-slate-400">
                        {t('live_extras', 'Extras')}
                      </span>
                      <span className="font-bold tabular-nums text-[var(--foreground)]">
                        {extras.total}
                        {extrasParts.length > 0 ? ` (${extrasParts.join(', ')})` : ''}
                      </span>
                    </div>
                  )}
                  <div className="flex items-baseline justify-between border-t border-slate-100 py-1.5 text-[12.5px] dark:border-white/5">
                    <span className="font-semibold text-slate-500 dark:text-slate-400">
                      {t('live_total', 'Total')}
                    </span>
                    <span className="font-extrabold tabular-nums text-[var(--foreground)]">
                      {inn.runs}/{inn.wickets} ({inn.oversText} ov · RR {rr.toFixed(2)})
                    </span>
                  </div>
                  {inn.yetToBat && inn.yetToBat.length > 0 && (
                    <div className="flex items-baseline justify-between gap-3 py-1.5 text-[12.5px]">
                      <span className="shrink-0 font-semibold text-slate-500 dark:text-slate-400">
                        {t('live_yet_to_bat', 'Yet to bat')}
                      </span>
                      <span className="text-right font-bold text-[var(--foreground)]">
                        {inn.yetToBat.join(', ')}
                      </span>
                    </div>
                  )}
                  {inn.fallOfWickets && inn.fallOfWickets.length > 0 && (
                    <div className="mt-2">
                      <CardTitle>{t('live_fall_of_wickets', 'Fall of wickets')}</CardTitle>
                      <p className="text-[12.5px] font-medium leading-relaxed text-slate-600 dark:text-slate-300">
                        {inn.fallOfWickets.map((f, i) => (
                          <span key={i}>
                            {i > 0 && ' · '}
                            <b className="text-[var(--foreground)]">
                              {f.wicket}-{f.score}
                            </b>{' '}
                            ({f.player}, {f.overText} ov)
                          </span>
                        ))}
                      </p>
                    </div>
                  )}
                  {inn.partnerships && inn.partnerships.length > 0 && (
                    <div className="mt-3">
                      <CardTitle>{t('live_partnerships', 'Partnerships')}</CardTitle>
                      {inn.partnerships.map((p, i) => (
                        <div
                          key={i}
                          className="flex items-baseline justify-between border-b border-slate-50 py-1 text-[12.5px] last:border-none dark:border-white/5"
                        >
                          <span className="font-semibold text-slate-600 dark:text-slate-300">
                            {p.batter1} – {p.batter2}
                            {p.active && <span className="text-emerald-600 dark:text-emerald-400"> *</span>}
                          </span>
                          <span className="font-bold tabular-nums text-[var(--foreground)]">
                            {p.runs} {t('live_runs', 'runs')} ({p.balls})
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="mt-3">
                    <CardTitle>
                      {t('live_bowling', 'Bowling')} · {inn.bowlingTeam}
                    </CardTitle>
                    <BowlingTable lines={inn.bowling} t={t} />
                  </div>
                </Card>
              );
            })}
            {doc.innings.length === 0 && (
              <Card>
                <p className="py-4 text-center text-sm font-semibold text-slate-400">
                  {t('live_yet_to_start', 'Yet to start')}
                </p>
              </Card>
            )}
          </div>
        )}

        {tab === 'overs' && (
          <div className="flex flex-col gap-3">
            {doc.innings.map((inn) => {
              const overs = inn.overs ?? (cur && inn.team === cur.battingTeam ? (cur.overs ?? []) : []);
              if (overs.length === 0) return null;
              return (
                <Card key={inn.inningsNumber}>
                  <CardTitle>
                    {inn.team} · {t('live_tab_overs', 'Overs')}
                  </CardTitle>
                  {[...overs].reverse().map((over) => (
                    <div
                      key={over.over}
                      className="flex items-center gap-3 border-b border-slate-100 py-2 last:border-none dark:border-white/5"
                    >
                      <span className="min-w-[52px] text-[12.5px] font-extrabold text-[var(--foreground)]">
                        {t('live_over', 'Over')} {over.over}
                      </span>
                      <span className="flex flex-1 flex-wrap gap-1">
                        <BallTokens tokens={over.balls} />
                      </span>
                      <span className="shrink-0 text-[12.5px] font-extrabold tabular-nums text-[var(--foreground)]">
                        {over.runs} {t('live_runs', 'runs')}
                        {over.wickets > 0 ? ` · ${over.wickets}W` : ''}
                      </span>
                    </div>
                  ))}
                </Card>
              );
            })}
            {!doc.innings.some((inn) => (inn.overs ?? []).length > 0) &&
              !(cur && cur.overs && cur.overs.length > 0) && (
                <Card>
                  <p className="py-4 text-center text-sm font-semibold text-slate-400">
                    {t('live_yet_to_start', 'Yet to start')}
                  </p>
                </Card>
              )}
          </div>
        )}

        {tab === 'graphs' && (
          <div className="flex flex-col gap-3">
            {manhattanSeries(inningsWithOvers(doc)).length > 0 ? (
              <>
                <Card>
                  <CardTitle>{t('live_manhattan', 'Manhattan')}</CardTitle>
                  <ChartLegend doc={doc} />
                  <div className="text-slate-500 dark:text-slate-400">
                    <ManhattanChart doc={doc} />
                  </div>
                </Card>
                <Card>
                  <CardTitle>{t('live_worm', 'Worm')}</CardTitle>
                  <ChartLegend doc={doc} />
                  <div className="text-slate-500 dark:text-slate-400">
                    <WormChart doc={doc} />
                  </div>
                </Card>
              </>
            ) : (
              <Card>
                <p className="py-4 text-center text-sm font-semibold text-slate-400">
                  {t('live_yet_to_start', 'Yet to start')}
                </p>
              </Card>
            )}
          </div>
        )}

        {tab === 'info' && (
          <div className="flex flex-col gap-3">
            <Card>
              {[
                [t('live_info_teams', 'Teams'), `${doc.teamA} vs ${doc.teamB}`],
                ...(doc.tournamentName
                  ? [[t('live_info_tournament', 'Tournament'), doc.tournamentName] as [string, string]]
                  : []),
                [t('live_info_format', 'Format'), doc.formatLabel],
                ...(doc.tossText ? [[t('live_info_toss', 'Toss'), doc.tossText] as [string, string]] : []),
                ...(doc.venue ? [[t('live_info_venue', 'Venue'), doc.venue] as [string, string]] : []),
                [
                  t('live_info_status', 'Status'),
                  isLive ? doc.statusLine : (doc.resultText ?? doc.statusLine),
                ],
                [t('live_info_started', 'Started'), new Date(doc.startedAt).toLocaleString()],
              ].map(([label, value]) => (
                <div
                  key={label}
                  className="flex gap-3 border-b border-slate-100 py-2 text-[13px] last:border-none dark:border-white/5"
                >
                  <span className="min-w-[92px] pt-0.5 text-[11px] font-extrabold uppercase tracking-wide text-slate-400">
                    {label}
                  </span>
                  <span className="font-semibold text-[var(--foreground)]">{value}</span>
                </div>
              ))}
            </Card>

            {doc.squads && (
              <Card>
                <CardTitle>{t('live_playing_xi', 'Playing XI')}</CardTitle>
                {(
                  [
                    [doc.teamA, doc.squads.teamA],
                    [doc.teamB, doc.squads.teamB],
                  ] as [string, string[]][]
                ).map(([team, names]) => (
                  <div key={team} className="mb-3 last:mb-0">
                    <p className="mb-1 text-[12.5px] font-extrabold text-[var(--foreground)]">{team}</p>
                    <div className="grid grid-cols-2 gap-x-3">
                      {names.map((name, i) => (
                        <p key={`${name}-${i}`} className="py-0.5 text-[12.5px] font-medium text-slate-600 dark:text-slate-300">
                          <span className="mr-1.5 tabular-nums text-slate-400">{i + 1}.</span>
                          {name}
                        </p>
                      ))}
                    </div>
                  </div>
                ))}
              </Card>
            )}

            {doc.pointsTable && doc.pointsTable.length > 0 && (
              <Card>
                <CardTitle>{t('live_points_table', 'Points table')}</CardTitle>
                <div className="grid grid-cols-[16px_1fr_24px_24px_24px_24px_30px_44px] items-baseline text-[10.5px] font-bold uppercase tracking-wide text-slate-400">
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
                    key={row.team}
                    className="grid grid-cols-[16px_1fr_24px_24px_24px_24px_30px_44px] items-baseline border-b border-slate-50 py-1.5 text-[12.5px] last:border-none dark:border-white/5"
                  >
                    <span className="tabular-nums text-slate-400">{i + 1}</span>
                    <span className="truncate font-bold text-slate-800 dark:text-slate-100">{row.team}</span>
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
              </Card>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
