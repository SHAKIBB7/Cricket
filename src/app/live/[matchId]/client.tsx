'use client';

/**
 * LiveMatchPage — the public broadcast view for one live match (Live
 * Spectating, 2026-11-25; Live Pro rebuild 2026-12-01; CREX-style
 * redesign in the main app's colours 2026-12-01, mockup v3 approved
 * by TAIMUR). Read-only and sign-in-free: it renders the published
 * LiveMatchDocument and updates in realtime as the scorer's phone
 * publishes each ball.
 *
 * Layout follows the CREX app: a deep-green header zone (app bar,
 * plain-text tabs with an emerald underline, one translucent score
 * card, a CRR/Toss strip) over ONE continuous white sheet with
 * rounded top corners — this-over chips, the batting pair in the
 * R (B) format, the bowler in W-R format, and a continuous
 * ball-by-ball feed closed by "End of over" summary bars. Colours
 * are Cricket Scorer Pro's own: deep green brand-925 → brand-900,
 * emerald brand-500 / brand-400, primary green brand-700.
 *
 * BACKWARD COMPATIBILITY: v1 documents (schemaVersion 1) lack every
 * v2 field (per-innings extras/feed/overs, squads, pointsTable,
 * sr/econ). Every v2 section is guarded on data presence and the
 * page degrades to the v1 experience instead of crashing.
 */

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { motion } from 'framer-motion';
import { MotionNumber } from '@/components/common/MotionNumber';
import { WicketFlashNumber } from '@/components/scoring/WicketFlashNumber';
import { EASINGS } from '@/lib/animations';
import { Bell, Eye, Share2 } from 'lucide-react';
import { useLanguage } from '@/context/LanguageContext';
import { useShellRouteParam } from '@/lib/useShellRouteParam';
import { subscribeLiveMatch } from '@/infrastructure/live/LiveWatchService';
import { liveFreshness, liveMinutesAgo } from '@/domain/live/liveFreshness';
import { toBnDigits } from '@/domain/live/commentary';
import { useLiveViewerCount } from '@/infrastructure/live/LivePresenceService';
import { useFollowedTeams, useMatchNotify } from '@/infrastructure/live/livePushHooks';
import { crrRrrSeries, dlsParSeries, manhattanSeries, wormSeries } from '@/domain/live/chartSeries';
import { dlsParScore } from '@/domain/live/dlsPar';
import { strongestZone } from '@/domain/cricket/wagonWheel';
import { playerNameKey } from '@/domain/cricket/formatters';
import { WagonWheelFigure, WagonZoneBars } from '@/components/wagon/WagonWheel';
import type {
  LiveBatterLine,
  LiveBatterOvers,
  LiveBowlerLine,
  LiveFeedItem,
  LiveInningsSummary,
  LiveKeyMoment,
  LiveMatchDocument,
  LiveOverSummary,
  LiveWagonBatter,
} from '@/domain/live/types';
import { LIVE_CHART_COLORS, BRAND_HEX, LIVE_HEX } from '@/lib/theme/palette-constants';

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

/** CREX ball chip: 0/1/2/3/wd/nb = white fill, grey outline, dark
 * text; 4 = solid deep emerald, 6 = solid emerald, W = solid red. */
function chipClass(token: string): string {
  let tone =
    'border-slate-300 bg-white text-slate-700 dark:border-slate-500 dark:bg-transparent dark:text-slate-200';
  if (token === 'W') tone = 'border-transparent bg-live-wicket text-white';
  else if (token === '4') tone = 'border-transparent bg-brand-800 text-white';
  else if (token === '6') tone = 'border-transparent bg-brand-600 text-white';
  return `flex h-[28px] w-[28px] flex-none items-center justify-center rounded-full border-[1.5px] text-base font-bold ${tone}`;
}

function BallChip({ token }: { token: string }) {
  return <span className={chipClass(token)}>{token}</span>;
}

/** A row of ball chips; `padToSix` appends empty outline circles
 * for the legal balls still to come in the over (CREX style). */
function BallTokens({ tokens, padToSix = false }: { tokens: string[]; padToSix?: boolean }) {
  const legal = tokens.filter((tok) => !tok.includes('wd') && !tok.includes('nb')).length;
  const empties = padToSix ? Math.max(0, 6 - legal) : 0;
  return (
    <span className="flex flex-wrap items-center gap-2">
      {tokens.map((token, i) => (
        <BallChip key={i} token={token} />
      ))}
      {Array.from({ length: empties }, (_, i) => (
        <span
          key={`empty-${i}`}
          className="flex h-[28px] w-[28px] flex-none items-center justify-center rounded-full border-[1.5px] border-slate-200 dark:border-slate-600"
        />
      ))}
    </span>
  );
}

/** Chip label for a feed row, derived from the item kind and its
 * factual text (the feed carries no separate token). */
function feedChipLabel(item: LiveFeedItem): string {
  if (item.kind === 'wicket') return 'W';
  if (item.kind === 'six') return '6';
  if (item.kind === 'four') return '4';
  const lead = item.text.match(/^(\d+)/);
  if (lead) return lead[1];
  if (/^dot ball/i.test(item.text)) return '0';
  if (/^wide/i.test(item.text)) return 'wd';
  if (/^no ball/i.test(item.text)) return 'nb';
  const pen = item.text.match(/—\s*(\d+)\s*awarded/);
  if (pen) return `+${pen[1]}`;
  return '•';
}

/** Small grey section label on the white sheet (CREX: no bands). */
function SheetLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="mb-1.5 text-md font-semibold text-slate-400">{children}</p>
  );
}

/** The batting pair at the crease (Live tab): CREX columns —
 * name (🏏 for the striker), one bold combined R (B), 4s, 6s, SR. */
function CreaseTable({
  lines,
  creaseName,
  creasePlayerId,
  t,
}: {
  lines: LiveBatterLine[];
  /** Striker's name — gets the 🏏 marker. */
  creaseName?: string | null;
  /** Phase 1 (Player ID): the striker's stable id when the
   * snapshot carries one — matched BEFORE the name so two
   * same-named crease batters mark the right row. */
  creasePlayerId?: string | null;
  t: TFn;
}) {
  // Live Pro bug hunt L4: duplicate names are legal (two players
  // sharing a name) — the striker marker belongs to the FIRST row
  // carrying the crease name, not every row with that name.
  // Phase 1: an id match wins over the name match; the name path
  // (legacy / id-less snapshots) is exactly the L4 behaviour.
  const creaseIdx = (() => {
    if (creasePlayerId) {
      const byId = lines.findIndex((b) => b.playerId === creasePlayerId);
      if (byId >= 0) return byId;
    }
    return creaseName ? lines.findIndex((b) => playerNameKey(b.name) === playerNameKey(creaseName)) : -1;
  })();
  return (
    <div>
      <div className="grid grid-cols-[1fr_64px_30px_30px_52px] items-baseline border-b border-slate-200/80 pb-1.5 text-md font-semibold text-slate-400 dark:border-white/10">
        <span>{t('live_batter', 'Batter')}</span>
        <span className="text-right">R (B)</span>
        <span className="text-right">4s</span>
        <span className="text-right">6s</span>
        <span className="text-right">SR</span>
      </div>
      {lines.map((bat, i) => (
        <div
          key={`${bat.name}-${i}`}
          className="grid grid-cols-[1fr_64px_30px_30px_52px] items-baseline border-b border-slate-100 py-2 text-lg last:border-none dark:border-white/5"
        >
          <span className="min-w-0 truncate text-lg font-semibold text-[var(--foreground)]">
            {bat.name}
            {i === creaseIdx && <span> 🏏</span>}
          </span>
          <span className="text-right font-extrabold tabular-nums text-[var(--foreground)]">
            {bat.runs} ({bat.balls})
          </span>
          <span className="text-right tabular-nums text-slate-600 dark:text-slate-300">{bat.fours}</span>
          <span className="text-right tabular-nums text-slate-600 dark:text-slate-300">{bat.sixes}</span>
          <span className="text-right tabular-nums text-slate-600 dark:text-slate-300">
            {srOf(bat).toFixed(1)}
          </span>
        </div>
      ))}
    </div>
  );
}

/** Full batting table (Scorecard tab): name + dismissal sub-line,
 * then R B 4s 6s SR right-aligned, header in the app green. */
function BattingTable({
  lines,
  creaseName,
  creasePlayerId,
  t,
}: {
  lines: LiveBatterLine[];
  /** Striker's name — gets the 🏏 marker (current innings only). */
  creaseName?: string | null;
  /** Phase 1 (Player ID): the striker's stable id when the
   * snapshot carries one — matched BEFORE the name (see
   * CreaseTable). */
  creasePlayerId?: string | null;
  t: TFn;
}) {
  // Live Pro bug hunt L4: duplicate names are legal — the striker
  // marker belongs to the FIRST row carrying the crease name.
  // Phase 1: id match first, name fallback (legacy behaviour).
  const creaseIdx = (() => {
    if (creasePlayerId) {
      const byId = lines.findIndex((b) => b.playerId === creasePlayerId);
      if (byId >= 0) return byId;
    }
    return creaseName ? lines.findIndex((b) => playerNameKey(b.name) === playerNameKey(creaseName)) : -1;
  })();
  return (
    <div>
      <div className="grid grid-cols-[1fr_38px_30px_30px_30px_52px] items-baseline border-b border-slate-200/80 pb-1.5 text-md font-semibold text-slate-400 dark:border-white/10">
        <span className="font-bold text-brand-700 dark:text-emerald-400">
          {t('live_batter', 'Batter')} ↓
        </span>
        <span className="text-right">R</span>
        <span className="text-right">B</span>
        <span className="text-right">4s</span>
        <span className="text-right">6s</span>
        <span className="text-right">SR</span>
      </div>
      {lines.map((bat, i) => (
        <div
          key={`${bat.name}-${i}`}
          className="grid grid-cols-[1fr_38px_30px_30px_30px_52px] items-baseline border-b border-slate-100 py-2 text-lg last:border-none dark:border-white/5"
        >
          <span className="min-w-0">
            <span className="block truncate text-lg font-semibold text-[var(--foreground)]">
              {bat.name}
              {i === creaseIdx && <span> 🏏</span>}
            </span>
            <span className="block truncate text-sm font-medium text-slate-400">
              {bat.out ? (bat.dismissalText ?? 'out') : t('live_not_out', 'not out')}
            </span>
          </span>
          <span className="text-right font-extrabold tabular-nums text-[var(--foreground)]">{bat.runs}</span>
          <span className="text-right tabular-nums text-slate-600 dark:text-slate-300">{bat.balls}</span>
          <span className="text-right tabular-nums text-slate-600 dark:text-slate-300">{bat.fours}</span>
          <span className="text-right tabular-nums text-slate-600 dark:text-slate-300">{bat.sixes}</span>
          <span className="text-right tabular-nums text-slate-600 dark:text-slate-300">
            {srOf(bat).toFixed(1)}
          </span>
        </div>
      ))}
    </div>
  );
}

/** Bowling table (Scorecard tab): name, O M R W Econ. */
function BowlingTable({ lines, t }: { lines: LiveBowlerLine[]; t: TFn }) {
  return (
    <div>
      <div className="grid grid-cols-[1fr_38px_30px_30px_30px_46px] items-baseline border-b border-slate-200/80 pb-1.5 text-md font-semibold text-slate-400 dark:border-white/10">
        <span>{t('live_bowler', 'Bowler')}</span>
        <span className="text-right">O</span>
        <span className="text-right">M</span>
        <span className="text-right">R</span>
        <span className="text-right">W</span>
        <span className="text-right">{t('center_econ', 'Econ')}</span>
      </div>
      {lines.map((bowl, i) => (
        <div
          key={`${bowl.name}-${i}`}
          className="grid grid-cols-[1fr_38px_30px_30px_30px_46px] items-baseline border-b border-slate-100 py-2 text-lg last:border-none dark:border-white/5"
        >
          <span className="truncate text-lg font-semibold text-[var(--foreground)]">{bowl.name}</span>
          <span className="text-right tabular-nums text-slate-600 dark:text-slate-300">{bowl.oversText}</span>
          <span className="text-right tabular-nums text-slate-600 dark:text-slate-300">{bowl.maidens}</span>
          <span className="text-right tabular-nums text-slate-600 dark:text-slate-300">{bowl.runs}</span>
          <span className="text-right font-extrabold tabular-nums text-[var(--foreground)]">{bowl.wickets}</span>
          <span className="text-right tabular-nums text-slate-600 dark:text-slate-300">
            {econOf(bowl).toFixed(1)}
          </span>
        </div>
      ))}
    </div>
  );
}

/** Current bowler (Live tab): CREX columns — name, W-R, Over, ER. */
function LiveBowlerBlock({ bowler, t }: { bowler: LiveBowlerLine; t: TFn }) {
  return (
    <div>
      <div className="grid grid-cols-[1fr_52px_46px_40px] items-baseline border-b border-slate-200/80 pb-1.5 text-md font-semibold text-slate-400 dark:border-white/10">
        <span>{t('live_bowler', 'Bowler')}</span>
        <span className="text-right">W-R</span>
        <span className="text-right">{t('live_over', 'Over')}</span>
        <span className="text-right">ER</span>
      </div>
      <div className="grid grid-cols-[1fr_52px_46px_40px] items-baseline py-2 text-lg">
        <span className="truncate text-lg font-semibold text-[var(--foreground)]">{bowler.name}</span>
        <span className="text-right font-extrabold tabular-nums text-[var(--foreground)]">
          {bowler.wickets}-{bowler.runs}
        </span>
        <span className="text-right tabular-nums text-slate-600 dark:text-slate-300">{bowler.oversText}</span>
        <span className="text-right tabular-nums text-slate-600 dark:text-slate-300">
          {econOf(bowler).toFixed(1)}
        </span>
      </div>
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

/** One ball-by-ball row: bold over.ball, circular chip, description. */
function BallRow({ item }: { item: LiveFeedItem }) {
  return (
    <div className="flex items-start gap-3 border-b border-slate-100 py-2 last:border-none dark:border-white/5">
      <span className="w-[30px] flex-none pt-[3px] text-lg font-extrabold tabular-nums text-[var(--foreground)]">
        {item.overText}
      </span>
      <BallChip token={feedChipLabel(item)} />
      <span
        className={`min-w-0 flex-1 pt-[3px] text-lg leading-snug ${
          item.kind === 'wicket'
            ? 'font-semibold text-red-700 dark:text-red-300'
            : 'font-medium text-slate-600 dark:text-slate-300'
        }`}
      >
        {item.text}
      </span>
    </div>
  );
}

const CHART_COLORS = LIVE_CHART_COLORS;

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

/** Manhattan: per-over runs as grouped vertical bars. */
function ManhattanChart({ doc, t }: { doc: LiveMatchDocument; t: TFn }) {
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
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={t('live_chart_manhattan', 'Manhattan')}>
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

/** Phase 2: DLS par points for the chase innings of a document
 * (empty when the target, allocation or first-innings total is
 * unknown, and on pre-Phase-2 documents without over detail). */
function chaseParPoints(doc: LiveMatchDocument): { over: number; par: number }[] {
  const innings = inningsWithOvers(doc);
  const chaseInn = innings.find((i) => i.inningsNumber === 2);
  const firstInn = doc.innings.find((i) => i.inningsNumber === 1);
  const totalOvers = totalOversFromFormat(doc.formatLabel);
  if (!chaseInn || !firstInn || totalOvers == null) return [];
  return dlsParSeries(chaseInn, firstInn.runs, totalOvers);
}

/** Worm: cumulative runs lines, one per innings. Phase 2 overlays
 * the DLS par of the chase as a dashed amber line. */
function WormChart({ doc, t }: { doc: LiveMatchDocument; t: TFn }) {
  const series = wormSeries(inningsWithOvers(doc));
  if (series.length === 0) return null;
  const parPoints = chaseParPoints(doc);
  const W = 340;
  const H = 132;
  const padB = 16;
  const padT = 10;
  const padR = 6;
  const maxOver = Math.max(...series.flatMap((s) => s.points.map((p) => p.over)));
  const maxRuns = Math.max(
    10,
    ...series.flatMap((s) => s.points.map((p) => p.cumulative)),
    ...parPoints.map((p) => p.par),
  );
  const x = (over: number) => (over / Math.max(1, maxOver)) * (W - padR);
  const y = (runs: number) => H - padB - (runs / maxRuns) * (H - padT - padB);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={t('live_chart_worm', 'Worm')}>
      <line x1={0} y1={H - padB} x2={W} y2={H - padB} stroke="currentColor" strokeOpacity={0.15} />
      {parPoints.length > 0 && (
        <polyline
          points={parPoints.map((p) => `${x(p.over)},${y(p.par)}`).join(' ')}
          fill="none"
          stroke={LIVE_HEX.amber}
          strokeWidth={1.5}
          strokeDasharray="4 3"
          strokeLinejoin="round"
        />
      )}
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
        <span key={s.inningsNumber} className="flex items-center gap-2 text-sm font-bold text-[var(--foreground)]">
          <span
            className="h-2.5 w-2.5 rounded-sm"
            style={{ background: CHART_COLORS[si % CHART_COLORS.length] }}
          />
          {s.team} — {s.points.length > 0 ? s.points[s.points.length - 1].cumulative : 0}
        </span>
      ))}
    </div>
  );
}

/** Phase 2: Win % worm — the chasing team's win probability at
 * each completed over end (builder-published series; the section
 * is absent on pre-Phase-2 documents). */
function WinPctSection({ doc, t }: { doc: LiveMatchDocument; t: TFn }) {
  const chaseInn = inningsWithOvers(doc).find((i) => i.inningsNumber === 2);
  const values = chaseInn?.winPctByOver ?? null;
  if (!chaseInn || !values || values.length === 0) return null;
  const W = 340;
  const H = 132;
  const padB = 16;
  const padT = 10;
  const padR = 6;
  const maxOver = Math.max(1, values.length);
  const x = (over: number) => (over / maxOver) * (W - padR);
  const y = (pct: number) => H - padB - (pct / 100) * (H - padT - padB);
  const line = values.map((v, i) => `${x(i + 1)},${y(v)}`).join(' ');
  const area = `${x(0)},${y(values[0])} ${line} ${x(values.length)},${y(0)} ${x(0)},${y(0)}`;
  const last = values[values.length - 1];
  return (
    <div className="pt-4">
      <SheetLabel>
        {t('live_win_worm', 'Win %')} · {chaseInn.team}
      </SheetLabel>
      <div className="text-slate-500 dark:text-slate-400">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={t('live_chart_win_probability', 'Win probability')}>
          <line x1={0} y1={H - padB} x2={W} y2={H - padB} stroke="currentColor" strokeOpacity={0.15} />
          <line
            x1={0}
            y1={y(50)}
            x2={W - padR}
            y2={y(50)}
            stroke="currentColor"
            strokeOpacity={0.35}
            strokeDasharray="3 3"
          />
          <text x={2} y={y(50) - 3} fontSize={8} fill="currentColor" opacity={0.45}>
            50
          </text>
          <polygon points={area} fill={BRAND_HEX[700]} opacity={0.12} />
          <polyline points={line} fill="none" stroke={BRAND_HEX[700]} strokeWidth={2} strokeLinejoin="round" />
          {values.map((v, i) => (
            <circle key={i} cx={x(i + 1)} cy={y(v)} r={2} fill={BRAND_HEX[700]} />
          ))}
          <text
            x={Math.min(x(values.length) + 4, W - 30)}
            y={y(last) - 3}
            fontSize={8.5}
            fontWeight={700}
            fill={BRAND_HEX[700]}
          >
            {last}%
          </text>
          <text x={2} y={9} fontSize={8} fill="currentColor" opacity={0.45}>
            100
          </text>
        </svg>
      </div>
    </div>
  );
}

/** Phase 2: CRR vs RRR across the chase (viewer-derived from the
 * over summaries + target; innings 1 has no required rate). */
function RatesSection({ doc, t }: { doc: LiveMatchDocument; t: TFn }) {
  const innings = inningsWithOvers(doc);
  const chaseInn = innings.find((i) => i.inningsNumber === 2);
  const firstInn = doc.innings.find((i) => i.inningsNumber === 1);
  const totalOvers = totalOversFromFormat(doc.formatLabel);
  const target = doc.current?.target ?? (firstInn ? firstInn.runs + 1 : null);
  if (!chaseInn || target == null || totalOvers == null) return null;
  const points = crrRrrSeries(chaseInn, target, totalOvers);
  if (points.length === 0) return null;
  const W = 340;
  const H = 132;
  const padB = 16;
  const padT = 10;
  const padR = 6;
  const maxOver = Math.max(1, ...points.map((p) => p.over));
  const maxRate = Math.max(10, ...points.flatMap((p) => [p.crr, p.rrr ?? 0]));
  const x = (over: number) => (over / maxOver) * (W - padR);
  const y = (rate: number) => H - padB - (rate / maxRate) * (H - padT - padB);
  const crrLine = points.map((p) => `${x(p.over)},${y(p.crr)}`).join(' ');
  const rrrPoints = points.filter((p) => p.rrr != null);
  const rrrLine = rrrPoints.map((p) => `${x(p.over)},${y(p.rrr as number)}`).join(' ');
  return (
    <div className="pt-4">
      <SheetLabel>{t('live_crr_rrr', 'CRR vs RRR')}</SheetLabel>
      <div className="mb-1.5 flex flex-wrap gap-x-4 gap-y-1">
        <span className="flex items-center gap-2 text-sm font-bold text-[var(--foreground)]">
          <span className="h-2.5 w-2.5 rounded-sm bg-brand-600" />
          CRR
        </span>
        <span className="flex items-center gap-2 text-sm font-bold text-[var(--foreground)]">
          <span className="h-2.5 w-2.5 rounded-sm bg-live-amber" />
          RRR
        </span>
      </div>
      <div className="text-slate-500 dark:text-slate-400">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={t('live_chart_run_rates', 'Run rates')}>
          <line x1={0} y1={H - padB} x2={W} y2={H - padB} stroke="currentColor" strokeOpacity={0.15} />
          {rrrLine && (
            <polyline points={rrrLine} fill="none" stroke={LIVE_HEX.amber} strokeWidth={2} strokeLinejoin="round" />
          )}
          <polyline points={crrLine} fill="none" stroke={BRAND_HEX[600]} strokeWidth={2} strokeLinejoin="round" />
          {points.map((p) => (
            <circle key={`c-${p.over}`} cx={x(p.over)} cy={y(p.crr)} r={2} fill={BRAND_HEX[600]} />
          ))}
          {rrrPoints.map((p) => (
            <circle key={`r-${p.over}`} cx={x(p.over)} cy={y(p.rrr as number)} r={2} fill={LIVE_HEX.amber} />
          ))}
          <text x={2} y={9} fontSize={8} fill="currentColor" opacity={0.45}>
            {maxRate.toFixed(0)}
          </text>
        </svg>
      </div>
    </div>
  );
}

/** Phase 2: Batsman Manhattan — one batter's runs per over, with
 * innings pills (when both innings carry the data) and batter
 * chips. Defaults to the innings' top scorer. Absent on
 * pre-Phase-2 documents. */
function BatsmanManhattan({ doc, t }: { doc: LiveMatchDocument; t: TFn }) {
  const [innIdx, setInnIdx] = useState<number | null>(null);
  // Phase 1 (Player ID): the selection state holds the entry's
  // stable key (`playerId ?? name`), never the bare name — two
  // same-named batters stay independently selectable and the
  // chart shows the SELECTED person's overs. Id-less entries key
  // by name, exactly the pre-Phase-1 behaviour.
  const [batKey, setBatKey] = useState<string | null>(null);
  const innings = inningsWithOvers(doc).filter((i) => i.batterOvers && i.batterOvers.length > 0);
  if (innings.length === 0) return null;
  const sel =
    innIdx != null && innIdx >= 0 && innIdx < innings.length ? innIdx : innings.length - 1;
  const inn = innings[sel];
  const batters = inn.batterOvers ?? [];
  const keyOf = (b: LiveBatterOvers) => b.playerId ?? b.name;
  const totalOf = (b: { runsByOver: number[] }) => b.runsByOver.reduce((s, r) => s + r, 0);
  const topScorer = batters.reduce((a, b) => (totalOf(b) > totalOf(a) ? b : a), batters[0]);
  const batter = batters.find((b) => keyOf(b) === batKey) ?? topScorer;
  if (!batter) return null;
  const W = 340;
  const H = 132;
  const padB = 16;
  const padT = 10;
  const maxRuns = Math.max(6, ...batter.runsByOver);
  const groupW = W / Math.max(1, batter.runsByOver.length);
  const barW = Math.max(3, groupW - 6);
  const y = (runs: number) => H - padB - (runs / maxRuns) * (H - padT - padB);
  return (
    <div className="pt-4">
      <SheetLabel>
        {t('live_batsman_manhattan', 'Batsman Manhattan')} · {inn.team}
      </SheetLabel>
      {innings.length > 1 && (
        <div className="flex gap-2 pb-2">
          {innings.map((innOption, i) => (
            <button
              key={innOption.inningsNumber}
              type="button"
              onClick={() => {
                setInnIdx(i);
                setBatKey(null);
              }}
              className={`rounded-full border-[1.5px] px-3 py-1 text-base font-bold transition-all active:scale-95 ${
                i === sel
                  ? 'border-brand-700 bg-brand-700 text-white'
                  : 'border-slate-300 bg-transparent text-slate-600 dark:border-slate-600 dark:text-slate-300'
              }`}
            >
              {innOption.team}
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2 pb-2">
        {batters.map((b) => (
          <button
            key={keyOf(b)}
            type="button"
            onClick={() => setBatKey(keyOf(b))}
            className={`rounded-full border-[1.5px] px-2.5 py-1 text-base font-bold transition-all active:scale-95 ${
              keyOf(b) === keyOf(batter)
                ? 'border-brand-700 bg-brand-700 text-white'
                : 'border-slate-300 bg-transparent text-slate-600 dark:border-slate-600 dark:text-slate-300'
            }`}
          >
            {b.name} · {totalOf(b)}
          </button>
        ))}
      </div>
      <div className="text-slate-500 dark:text-slate-400">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={t('live_chart_batsman_manhattan', 'Batsman Manhattan')}>
          <line x1={0} y1={H - padB} x2={W} y2={H - padB} stroke="currentColor" strokeOpacity={0.15} />
          {batter.runsByOver.map((runs, i) => (
            <rect
              key={i}
              x={i * groupW + 3}
              y={y(runs)}
              width={barW}
              height={H - padB - y(runs)}
              rx={1.5}
              fill={BRAND_HEX[700]}
              opacity={runs > 0 ? 0.9 : 0.25}
            />
          ))}
          {batter.runsByOver.map((_, i) => (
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
      </div>
    </div>
  );
}

/** Phase 4: Wagon Wheel — one batter's shot-zone runs for the
 * innings, with the same innings-pill + batter-chip selector
 * pattern as the Batsman Manhattan above (each section keeps its
 * own selection state; the two sections filter on different data).
 * Defaults to the innings' most-zoned batter. Absent on documents
 * published before Phase 4 and on innings with no zoned shot. */
function LiveWagonWheel({ doc, t }: { doc: LiveMatchDocument; t: TFn }) {
  const [innIdx, setInnIdx] = useState<number | null>(null);
  // Phase 1 (Player ID): selection keyed by `playerId ?? name`,
  // as in BatsmanManhattan above — same-named batters stay
  // independently selectable; id-less entries key by name.
  const [batKey, setBatKey] = useState<string | null>(null);
  const innings = inningsWithOvers(doc).filter((i) => i.wagon && i.wagon.length > 0);
  if (innings.length === 0) return null;
  const sel =
    innIdx != null && innIdx >= 0 && innIdx < innings.length ? innIdx : innings.length - 1;
  const inn = innings[sel];
  const batters = inn.wagon ?? [];
  const keyOf = (b: LiveWagonBatter) => b.playerId ?? b.name;
  const totalOf = (b: { runsByZone: number[] }) => b.runsByZone.reduce((s, r) => s + r, 0);
  const topBatter = batters.reduce((a, b) => (totalOf(b) > totalOf(a) ? b : a), batters[0]);
  const batter = batters.find((b) => keyOf(b) === batKey) ?? topBatter;
  if (!batter) return null;
  const totalRuns = totalOf(batter);
  const strongest = strongestZone({
    runsByZone: batter.runsByZone,
    shotsByZone: batter.shotsByZone,
    totalRuns,
  });
  return (
    <div className="pt-4">
      <SheetLabel>
        {t('live_wagon_wheel', 'Wagon Wheel')} · {inn.team}
      </SheetLabel>
      {innings.length > 1 && (
        <div className="flex gap-2 pb-2">
          {innings.map((innOption, i) => (
            <button
              key={innOption.inningsNumber}
              type="button"
              onClick={() => {
                setInnIdx(i);
                setBatKey(null);
              }}
              className={`rounded-full border-[1.5px] px-3 py-1 text-base font-bold transition-all active:scale-95 ${
                i === sel
                  ? 'border-brand-700 bg-brand-700 text-white'
                  : 'border-slate-300 bg-transparent text-slate-600 dark:border-slate-600 dark:text-slate-300'
              }`}
            >
              {innOption.team}
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2 pb-2">
        {batters.map((b) => (
          <button
            key={keyOf(b)}
            type="button"
            onClick={() => setBatKey(keyOf(b))}
            className={`rounded-full border-[1.5px] px-2.5 py-1 text-base font-bold transition-all active:scale-95 ${
              keyOf(b) === keyOf(batter)
                ? 'border-brand-700 bg-brand-700 text-white'
                : 'border-slate-300 bg-transparent text-slate-600 dark:border-slate-600 dark:text-slate-300'
            }`}
          >
            {b.name} · {totalOf(b)}
          </button>
        ))}
      </div>
      <WagonWheelFigure runsByZone={batter.runsByZone} label={t('live_wagon_wheel', 'Wagon Wheel')} />
      <div className="pt-3">
        <WagonZoneBars runsByZone={batter.runsByZone} shotsByZone={batter.shotsByZone} />
      </div>
      {strongest && (
        <p className="pt-2 text-base font-semibold text-slate-500 dark:text-slate-400">
          {t('wagon_insight_strongest', 'Strongest zone')}:{' '}
          <span className="font-extrabold text-brand-700">
            {strongest.name} — {strongest.pct}%
          </span>
        </p>
      )}
    </div>
  );
}

/** Dot colour per key-moment kind (Live tab timeline). */
function momentDotClass(kind: LiveKeyMoment['kind']): string {
  switch (kind) {
    case 'wicket':
      return 'bg-live-wicket';
    case 'fifty':
      return 'bg-brand-400';
    case 'hundred':
      return 'bg-brand-800';
    case 'team100':
    case 'team200':
      return 'bg-live-amber';
    case 'fivefer':
      return 'bg-violet-600';
    default:
      return 'bg-slate-400';
  }
}

/** Phase 2.3: chip tone per commentary kind — the ball-token
 * conventions of this page (4 deep green, 6 emerald, W red) with
 * the milestone kind in amber. Other kinds fall back to the
 * default ball chip. */
function commentaryChipClass(kind: LiveFeedItem['commentaryKind']): string {
  switch (kind) {
    case 'four':
      return 'bg-brand-800 text-white';
    case 'six':
      return 'bg-brand-600 text-white';
    case 'wicket':
      return 'bg-live-wicket text-white';
    case 'milestone':
      return 'bg-amber-600 text-white';
    default:
      return 'bg-white text-slate-700 ring-1 ring-slate-300';
  }
}

/**
 * Phase 2.3: auto commentary for the current innings (approved
 * mockup 2026-12-04) — per-ball EN/BN lines with a language
 * toggle, newest first, kind chips coloured like the ball tokens,
 * over-end summaries as divider lines and milestone lines
 * emphasised. Renders nothing when no feed item carries
 * commentary (snapshots published before Phase 2.3).
 */
function CommentarySection({
  items,
  lang,
  onLangChange,
  t,
}: {
  /** Current innings' feed, chronological, commentary-carrying
   * items only. */
  items: LiveFeedItem[];
  lang: 'en' | 'bn';
  onLangChange: (lang: 'en' | 'bn') => void;
  t: (key: string, fallback?: string) => string;
}) {
  if (items.length === 0) return null;
  const newestFirst = [...items].reverse();
  return (
    <div className="mt-5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-md font-extrabold uppercase tracking-wide text-slate-500">
          💬 {t('live_commentary', 'Commentary')}
        </h3>
        <div
          className="flex overflow-hidden rounded-full ring-1 ring-slate-300"
          role="group"
          aria-label={t('live_commentary', 'Commentary')}
        >
          <button
            type="button"
            onClick={() => onLangChange('bn')}
            aria-pressed={lang === 'bn'}
            className={`px-2.5 py-1 text-sm font-bold ${
              lang === 'bn' ? 'bg-brand-700 text-white' : 'bg-white text-slate-500'
            }`}
          >
            বাংলা
          </button>
          <button
            type="button"
            onClick={() => onLangChange('en')}
            aria-pressed={lang === 'en'}
            className={`px-2.5 py-1 text-sm font-bold ${
              lang === 'en' ? 'bg-brand-700 text-white' : 'bg-white text-slate-500'
            }`}
          >
            EN
          </button>
        </div>
      </div>
      <div>
        {newestFirst.map((item, i) => {
          const kind = item.commentaryKind;
          const chipLabel =
            kind === 'four'
              ? '4'
              : kind === 'six'
                ? '6'
                : kind === 'wicket'
                  ? 'W'
                  : kind === 'milestone'
                    ? '★'
                    : feedChipLabel(item);
          const overEnd = lang === 'bn' ? item.commentaryOverEndBn : item.commentaryOverEndEn;
          const rowTint =
            kind === 'wicket'
              ? 'bg-red-50 dark:bg-red-950/40'
              : kind === 'milestone'
                ? 'bg-amber-50 dark:bg-amber-950/40'
                : '';
          return (
            <React.Fragment key={`${item.ts}-${item.overText}-${i}`}>
              {/* Newest-first: the over-end summary chronologically
                  FOLLOWS this ball, so its divider renders above
                  the ball's row, separating it from the next
                  over's balls listed above. */}
              {overEnd && (
                <div className="-mx-4 bg-slate-100 px-4 py-[5px] text-center text-sm font-bold text-slate-500 dark:bg-white/5">
                  {overEnd}
                </div>
              )}
              <div
                className={`-mx-4 flex items-start gap-2 px-4 py-[7px] ${rowTint}`}
              >
                <span className="w-[30px] shrink-0 pt-[3px] text-sm font-semibold text-slate-400">
                  {item.overText}
                </span>
                <span
                  className={`flex h-[22px] min-w-[22px] shrink-0 items-center justify-center rounded-full px-1 text-xs font-extrabold ${commentaryChipClass(kind)}`}
                >
                  {chipLabel}
                </span>
                <span
                  className={`min-w-0 flex-1 text-md leading-snug text-[var(--foreground)] ${
                    kind === 'milestone' ? 'font-semibold' : ''
                  }`}
                >
                  {lang === 'bn' ? item.commentaryBn : item.commentaryEn}
                </span>
              </div>
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Phase 5 (2026-12-01): the notification bell in the app bar.
 * Hidden entirely when push is not configured in this build (no
 * VAPID key — local dev / shell). On platforms without PushManager
 * (an iOS Safari tab) it stays visible but tapping explains the
 * installed-app requirement instead of dead-ending; where push
 * works it toggles this match's wicket/result alerts.
 */
function PushBell({
  matchId,
  status,
  t,
}: {
  matchId: string;
  status: LiveMatchDocument['status'];
  t: TFn;
}) {
  const notify = useMatchNotify(matchId);
  const [hint, setHint] = useState<string | null>(null);

  if (notify.support === 'unconfigured') return null;
  // Bug Hunt 4 (C-LOW-5) hid the bell on completed matches so no
  // NEW subscription could be created there — it could never
  // fire. Bug Hunt 5 (C5-5): the conditional render also UNMOUNTED
  // the bell the moment a match flipped live → completed, so a
  // toggle already in flight completed invisibly and left the
  // device subscribed with no UI anywhere to undo it. The bell
  // therefore stays mounted and hides ITSELF on a completed match
  // only while NOT subscribed; a subscribed viewer keeps the bell
  // (showing the on state) and can switch it off.
  if (status !== 'live' && !notify.subscribed) return null;

  const showHint = (text: string): void => {
    setHint(text);
    window.setTimeout(() => setHint(null), 4000);
  };

  const handleClick = (): void => {
    if (notify.support === 'unsupported' || notify.support === 'pending') {
      showHint(t('live_notify_unsupported_hint', 'Notifications need the installed app — add Cricket Scorer Pro to your Home Screen, then open it from there'));
      return;
    }
    if (notify.permissionDenied) {
      showHint(t('live_notify_permission_denied', 'Notification permission was denied'));
      return;
    }
    notify.toggle();
  };

  const label = notify.subscribed
    ? t('live_notify_on', 'Notifications on')
    : t('live_notify_me', 'Notify me');

  return (
    <span className="relative flex shrink-0 items-center">
      <button
        type="button"
        onClick={handleClick}
        disabled={notify.busy}
        aria-label={label}
        title={label}
        className="flex items-center justify-center rounded-full p-1 text-white transition-all active:scale-95 disabled:opacity-60"
      >
        <Bell
          className="h-[18px] w-[18px]"
          aria-hidden="true"
          fill={notify.subscribed ? 'currentColor' : 'none'}
        />
      </button>
      {hint && (
        <span className="absolute right-0 top-full z-10 mt-1 w-56 whitespace-normal rounded-md bg-slate-900 px-2 py-1.5 text-xs font-bold leading-snug text-white shadow-lg">
          {hint}
        </span>
      )}
    </span>
  );
}

export default function LiveMatchPage() {
  const { t, language } = useLanguage();
  const matchId = useShellRouteParam('matchId', 1);
  const [doc, setDoc] = useState<LiveMatchDocument | null>(null);
  const [resolved, setResolved] = useState(false);
  // Bug Hunt 7 (2026-12-08): a stalled subscription (neither the
  // data nor the error callback ever fires — the silent class
  // behind the 2026-12-07 outage) must not leave the viewer on
  // "Loading live match…" forever; after a grace period the
  // loading screen says so and offers a retry.
  const [slowLoad, setSlowLoad] = useState(false);
  const [tab, setTab] = useState<Tab>('live');
  // Phase 2.3: commentary language override — null follows the
  // app language; the section's toggle sets an explicit choice
  // (client state after mount; no browser globals are read at
  // first render).
  const [commLangOverride, setCommLangOverride] = useState<'en' | 'bn' | null>(null);
  // Scorecard innings pill selection; null = the current (or last)
  // innings.
  const [scIndex, setScIndex] = useState<number | null>(null);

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

  // Bug hunt 2026-11-26 D-M2: re-evaluate staleness every minute so
  // an abandoned broadcast stops presenting as live even when no new
  // snapshot ever arrives.
  const [, setStaleTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setStaleTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);

  // Phase 1 (2026-12-01): viewer presence — this tab heartbeats
  // into live_matches/{id}/viewers while the broadcast is actually
  // live, and the header shows how many are watching. Presence is
  // failure-silent by design (LivePresenceService); the count is
  // null whenever it is unavailable and the chip hides.
  const docIsLive = !!doc && liveFreshness(doc, Date.now()) === 'live';
  const viewerCount = useLiveViewerCount(matchId ?? null, { register: docIsLive });
  // Phase 5: followed teams (device-local; drives the Info tab
  // toggles and, via LivePushService, team: push topics).
  const { followedTeams, toggleFollow } = useFollowedTeams();
  const [linkCopied, setLinkCopied] = useState(false);
  const [linkCopyFailed, setLinkCopyFailed] = useState(false);

  if (!matchId || !resolved) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3 px-4 text-center">
        <p className="animate-pulse text-sm font-bold text-[var(--muted-foreground)]">
          {t('live_loading', 'Loading live match…')}
        </p>
        {slowLoad && matchId && (
          <>
            <p className="text-sm font-medium text-[var(--muted-foreground)]">
              {t('live_loading_slow', 'This is taking longer than usual — the connection may be slow.')}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-full bg-brand-600 px-5 py-2 text-sm font-bold text-white"
            >
              {t('live_retry', 'Retry')}
            </button>
          </>
        )}
      </div>
    );
  }

  if (!doc) {
    return (
      <div className="mx-auto flex min-h-[50vh] w-full max-w-xl flex-col items-center justify-center gap-3 text-center">
        <p className="text-base font-extrabold text-[var(--foreground)]">
          {t('live_not_available', 'This live match is not available')}
        </p>
        <p className="text-sm font-medium text-[var(--muted-foreground)]">
          {t('live_not_available_hint', 'It may have ended or the broadcast was stopped.')}
        </p>
        <Link href="/" className="mt-1 rounded-full bg-brand-700 px-4 py-2 text-sm font-bold text-white active:scale-95">
          {t('live_back_home', 'Back to home')}
        </Link>
      </div>
    );
  }

  // Live expiry tiers (2026-12-20): <45 min live, 45 min..cap
  // paused (scorer offline), past cap ended. isLive drives the
  // gold badge/projection/presence; paused keeps the status line.
  const freshness = liveFreshness(doc, Date.now());
  const isLive = freshness === 'live';
  const isPaused = freshness === 'paused';
  const broadcastEnded = freshness === 'ended' && doc.status === 'live';
  const cur = doc.current;
  // The innings summary the `current` state belongs to (the last
  // summary of the batting team). v1 docs: present, but without the
  // v2 detail fields.
  const curInn: LiveInningsSummary | undefined = cur
    ? (doc.innings.filter((i) => i.team === cur.battingTeam).pop() ??
      doc.innings[doc.innings.length - 1])
    : undefined;

  // Hero: the innings in progress (or the last one played) is the
  // headline; the other side sits on the right of the card.
  const heroInn: LiveInningsSummary | undefined =
    curInn ?? doc.innings[doc.innings.length - 1];
  const heroTeam = heroInn?.team ?? doc.teamA;
  const oppTeam = heroTeam === doc.teamA ? doc.teamB : doc.teamA;
  const oppInn: LiveInningsSummary | undefined = doc.innings.find((i) => i.team === oppTeam);
  // CREX tints the score card maroon while the latest ball is a
  // wicket; the published feed is newest-first.
  const wicketNow = isLive && !!cur && cur.feed.length > 0 && cur.feed[0].kind === 'wicket';

  // Projected first-innings score: current runs + CRR over the
  // overs remaining (needs the format's total overs).
  const totalOvers = totalOversFromFormat(doc.formatLabel);
  let projected: number | null = null;
  if (cur && isLive && curInn && curInn.inningsNumber === 1 && totalOvers != null) {
    const ballsLeft = totalOvers * 6 - cur.ballsBowled;
    // Live Pro bug hunt L3: before a ball is bowled (or with a 0
    // CRR) the projection is just the current score dressed up as
    // "Projected 0" — hide the chip until there is a rate to
    // project from.
    if (ballsLeft > 0 && cur.ballsBowled > 0 && cur.crr > 0) {
      projected = Math.round(cur.runs + (cur.crr * ballsLeft) / 6);
    }
  }

  // Phase 2: DLS par at the current chase position (broadcast
  // par — the innings began with the full allocation and was
  // never interrupted). Hidden whenever the target, the match
  // allocation or the first-innings total is unknown.
  const firstInn = doc.innings.find((i) => i.inningsNumber === 1);
  let dlsPar: { par: number; delta: number } | null = null;
  if (
    cur &&
    cur.target != null &&
    curInn &&
    curInn.inningsNumber === 2 &&
    cur.ballsBowled > 0 &&
    firstInn &&
    totalOvers != null
  ) {
    const par = dlsParScore({
      team1Runs: firstInn.runs,
      totalOvers,
      ballsBowled: cur.ballsBowled,
      wicketsLost: cur.wickets,
    });
    if (par != null) dlsPar = { par, delta: cur.runs - par };
  }

  const thisOver: LiveOverSummary | undefined =
    cur && cur.overs && cur.overs.length > 0 ? cur.overs[cur.overs.length - 1] : undefined;
  const prevOver: LiveOverSummary | undefined =
    cur && cur.overs && cur.overs.length > 1 ? cur.overs[cur.overs.length - 2] : undefined;

  const feedGroups: OverGroup[] =
    curInn && curInn.feed ? groupFeedByOver(curInn.feed, curInn.overs ?? []) : [];
  const latestOver = feedGroups.length > 0 ? feedGroups[0].over : null;

  // Partnership / last-wicket sub-row under the batting pair.
  const activePship = curInn?.partnerships
    ? (curInn.partnerships.find((p) => p.active) ?? curInn.partnerships[curInn.partnerships.length - 1])
    : undefined;
  const lastWkt = curInn?.fallOfWickets?.[curInn.fallOfWickets.length - 1];
  // Phase 1 (Player ID): the FoW entry carries the dismissed
  // batter's stable id — match the batting line by id first so a
  // same-named pair shows the RIGHT batter's figures; name
  // fallback keeps legacy documents behaving as before.
  const lastWktBat = lastWkt
    ? (curInn?.batting.find((b) => lastWkt.playerId != null && b.playerId === lastWkt.playerId) ??
      curInn?.batting.find((b) => playerNameKey(b.name) === playerNameKey(lastWkt.player)))
    : undefined;

  // Toss winner for the strip ("Toss: TEAM") — the published
  // tossText is a full sentence ("X won the toss & elected to …");
  // fall back to the format label when it does not parse.
  const tossWinner = doc.tossText?.match(/^(.+?) won the toss/)?.[1] ?? null;

  const headline = isLive || isPaused ? doc.statusLine : (doc.resultText ?? doc.statusLine);

  // Scorecard pill selection (default: current / last innings).
  const defaultSc = curInn ? doc.innings.indexOf(curInn) : doc.innings.length - 1;
  const selSc =
    scIndex != null && scIndex >= 0 && scIndex < doc.innings.length ? scIndex : defaultSc;
  const scInn: LiveInningsSummary | undefined = doc.innings[selSc];

  const tabs: [Tab, string][] = [
    ['live', t('live_tab_live', 'Live')],
    ['scorecard', t('live_tab_scorecard', 'Scorecard')],
    ['overs', t('live_tab_overs', 'Overs')],
    ['graphs', t('live_tab_graphs', 'Graphs')],
    ['info', t('live_tab_info', 'Info')],
  ];

  const stripScore = (inn: LiveInningsSummary) => `${inn.runs}-${inn.wickets} (${inn.oversText})`;

  // Phase 1: share this broadcast — native share sheet where the
  // platform offers one, clipboard otherwise. The shared link's
  // preview is the dynamic OG card (opengraph-image.tsx).
  const handleShare = async (): Promise<void> => {
    const url = window.location.href;
    const nav = navigator as Navigator & {
      share?: (data: { title: string; text: string; url: string }) => Promise<void>;
    };
    if (typeof nav.share === 'function') {
      try {
        await nav.share({
          title: `${doc.teamA} vs ${doc.teamB}`,
          text: headline,
          url,
        });
      } catch {
        // User dismissed the share sheet — nothing to fall back to.
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setLinkCopied(true);
      window.setTimeout(() => setLinkCopied(false), 2000);
    } catch {
      // Dead-click fix (2026-12-19): clipboard failure was silent.
      setLinkCopyFailed(true);
      window.setTimeout(() => setLinkCopyFailed(false), 2500);
    }
  };

  // Wave U2 (#19): the five tab bodies are defined ONCE here as
  // panel elements. The white sheet renders the active one (the
  // original mobile behaviour, unchanged), and the desktop side
  // column renders the Scorecard and Graphs panels alongside —
  // same elements, no forked copies.
  const livePanel = (
    <>
{cur && (
          <>
            {/* This over (with the previous over's summary at left) */}
            {thisOver && thisOver.balls.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-2 border-b border-slate-100 py-3 dark:border-white/5">
                {prevOver && (
                  <span className="mr-1 text-md font-bold text-[var(--foreground)]">
                    {prevOver.over} <span className="font-semibold text-slate-400">= {prevOver.runs}</span>
                  </span>
                )}
                <span className="ml-1 text-lg font-semibold text-slate-600 dark:text-slate-300">
                  {t('live_this_over', 'This over')}:
                </span>
                <BallTokens tokens={thisOver.balls} padToSix={isLive} />
                <span className="ml-0.5 text-lg font-bold text-[var(--foreground)]">
                  = {thisOver.runs}
                </span>
              </div>
            )}

            {/* Realtime Win % — chase model in innings 2,
                innings-1 model in innings 1 (Phase 2.3); renders
                whenever the builder supplied a value. */}
            {cur.winPct != null && (
              <div className="border-b border-slate-100 py-3 dark:border-white/5">
                <div className="flex items-end">
                  <div className="w-[86px] min-w-0">
                    <p className="truncate text-sm font-bold uppercase tracking-[0.04em] text-slate-400">
                      {cur.battingTeam}
                    </p>
                    <p className="mt-0.5 text-2xl font-extrabold leading-none text-[var(--foreground)]">
                      {cur.winPct}%
                    </p>
                  </div>
                  <p className="flex-1 pb-0.5 text-center text-base font-semibold text-slate-400">
                    {t('live_win_predictor', 'Realtime Win %')}
                  </p>
                  <div className="w-[86px] min-w-0 text-right">
                    <p className="truncate text-sm font-bold uppercase tracking-[0.04em] text-slate-400">
                      {cur.bowlingTeam}
                    </p>
                    <p className="mt-0.5 text-2xl font-extrabold leading-none text-[var(--foreground)]">
                      {100 - cur.winPct}%
                    </p>
                  </div>
                </div>
                <div className="mt-2.5 flex h-[7px] overflow-hidden rounded-full bg-brand-400">
                  <div
                    className="h-full bg-brand-700 transition-all duration-500"
                    style={{ width: `${cur.winPct}%` }}
                  />
                </div>
              </div>
            )}

            {/* DLS par at the current chase position (Phase 2) */}
            {dlsPar && (
              <div className="flex items-baseline justify-between border-b border-slate-100 py-2.5 dark:border-white/5">
                <span className="text-md font-semibold text-slate-400">
                  {t('live_dls_par', 'DLS Par')}
                </span>
                <span className="text-lg font-extrabold tabular-nums text-[var(--foreground)]">
                  {dlsPar.par}
                  {dlsPar.delta > 0 && (
                    <span className="ml-2 text-emerald-600 dark:text-emerald-400">
                      +{dlsPar.delta} {t('live_ahead', 'ahead')}
                    </span>
                  )}
                  {dlsPar.delta < 0 && (
                    <span className="ml-2 text-rose-600 dark:text-rose-400">
                      {dlsPar.delta} {t('live_behind', 'behind')}
                    </span>
                  )}
                  {dlsPar.delta === 0 && (
                    <span className="ml-2 font-semibold text-slate-400">
                      {t('live_level_par', 'Level with par')}
                    </span>
                  )}
                </span>
              </div>
            )}

            {/* Batting pair + partnership / last wicket */}
            <div className="pt-2.5">
              <CreaseTable
                lines={[cur.striker, cur.nonStriker].filter((b): b is LiveBatterLine => b !== null)}
                creaseName={cur.striker?.name}
                creasePlayerId={cur.strikerPlayerId ?? cur.striker?.playerId ?? null}
                t={t}
              />
              {(activePship || lastWkt) && (
                <div className="flex items-baseline justify-between gap-3 pt-2 text-md font-semibold text-slate-400">
                  <span>
                    {activePship &&
                      `P'Ship: ${activePship.runs} (${activePship.balls})`}
                  </span>
                  <span className="text-right">
                    {lastWkt &&
                      `Last wkt: ${lastWkt.player}${lastWktBat ? ` ${lastWktBat.runs} (${lastWktBat.balls})` : ''}`}
                  </span>
                </div>
              )}
            </div>

            {/* Current bowler */}
            {cur.bowler && (
              <div className="pt-3">
                <LiveBowlerBlock bowler={cur.bowler} t={t} />
              </div>
            )}

            {/* Ball by ball — continuous feed, "End of over" bars */}
            {(feedGroups.length > 0 || cur.feed.length > 0) && (
              <div className="pt-2">
                <h3 className="pb-1 pt-2 text-xl font-extrabold text-[var(--foreground)]">
                  {t('live_ball_by_ball', 'Ball by ball')}
                </h3>
                {feedGroups.length > 0
                  ? feedGroups.map((group) => {
                      const oversAsc = [...(curInn?.overs ?? [])].sort((a, b) => a.over - b.over);
                      const cumRuns = oversAsc
                        .filter((o) => o.over <= group.over)
                        .reduce((s, o) => s + o.runs, 0);
                      const cumWkts = oversAsc
                        .filter((o) => o.over <= group.over)
                        .reduce((s, o) => s + o.wickets, 0);
                      const overComplete =
                        group.over !== latestOver || !isLive || (curInn?.wickets ?? 0) >= 10;
                      return (
                        <div key={`${curInn?.inningsNumber ?? 0}:${group.over}`}>
                          {group.items.map((item, i) => (
                            <BallRow key={`${item.ts}-${i}`} item={item} />
                          ))}
                          {overComplete && group.summary && (
                            <p className="-mx-4 mt-1 bg-slate-100 px-4 py-2 text-md font-bold text-slate-500 dark:bg-white/5 dark:text-slate-400">
                              {t('live_end_of_over', 'End of over')} {group.over} — {group.summary.runs}{' '}
                              {t('live_runs', 'runs')} · {group.summary.wickets}{' '}
                              {group.summary.wickets === 1 ? 'wicket' : 'wickets'} · {curInn?.team}{' '}
                              {cumRuns}/{cumWkts}
                              {group.summary.bowler ? ` · ${group.summary.bowler}` : ''}
                            </p>
                          )}
                        </div>
                      );
                    })
                  : cur.feed.map((item, i) => <BallRow key={`${item.ts}-${i}`} item={item} />)}
                {isLive && (
                  <p className="pt-3 text-center text-sm font-semibold text-slate-400">
                    {t('live_auto_update', 'Auto-updates after every ball · no refresh needed')}
                  </p>
                )}
              </div>
            )}

            {/* Key moments of the current innings (Phase 2;
                absent on pre-Phase-2 documents) */}
            {/* Phase 2.3: auto commentary (current innings only —
                the builder attaches it to that innings' feed;
                hidden entirely for pre-Phase-2.3 snapshots). */}
            <CommentarySection
              items={(curInn?.feed ?? []).filter((f) => f.commentaryEn && f.commentaryBn)}
              lang={commLangOverride ?? language}
              onLangChange={setCommLangOverride}
              t={t}
            />

            {curInn?.keyMoments && curInn.keyMoments.length > 0 && (
              <div className="pt-2">
                <h3 className="pb-1 pt-2 text-xl font-extrabold text-[var(--foreground)]">
                  {t('live_key_moments', 'Key moments')}
                </h3>
                {curInn.keyMoments.map((moment, i) => (
                  <div
                    key={`${moment.overText}-${i}`}
                    className="flex items-start gap-3 border-b border-slate-100 py-2 last:border-none dark:border-white/5"
                  >
                    <span className="w-[30px] flex-none pt-[3px] text-lg font-extrabold tabular-nums text-[var(--foreground)]">
                      {moment.overText}
                    </span>
                    <span
                      className={`mt-[7px] h-2.5 w-2.5 flex-none rounded-full ${momentDotClass(moment.kind)}`}
                    />
                    <span className="min-w-0 flex-1 pt-[3px] text-lg font-medium leading-snug text-slate-600 dark:text-slate-300">
                      {moment.text}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {!cur && (
          <p className="py-6 text-center text-sm font-semibold text-slate-400">
            {t('live_yet_to_start', 'Yet to start')}
          </p>
        )}
    </>
  );

  const scorecardPanel = (
          <>
            {doc.innings.length === 0 && (
              <p className="py-6 text-center text-sm font-semibold text-slate-400">
                {t('live_yet_to_start', 'Yet to start')}
              </p>
            )}
            {doc.innings.length > 0 && (
              <>
                {/* Innings pills */}
                <div className="flex gap-3 pb-1 pt-2.5">
                  {doc.innings.map((inn, i) => (
                    <button
                      key={inn.inningsNumber}
                      type="button"
                      onClick={() => setScIndex(i)}
                      className={`flex-1 rounded-lg border-[1.5px] px-2 py-2.5 text-center text-md font-bold transition-all active:scale-95 ${
                        i === selSc
                          ? 'border-brand-700 bg-brand-700 text-white'
                          : 'border-slate-300 bg-transparent text-slate-600 dark:border-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {inn.team} {inn.runs}-{inn.wickets}{' '}
                      <span className="font-semibold opacity-75">({inn.oversText})</span>
                    </button>
                  ))}
                  {doc.innings.length === 1 && (
                    <span aria-disabled="true" className="flex-1 rounded-lg border-[1.5px] border-dashed border-slate-300 px-2 py-2.5 text-center text-md font-bold text-slate-500 opacity-70 dark:border-slate-600 dark:text-slate-400">
                      {oppTeam}{' '}
                      <span className="font-semibold opacity-75">
                        {t('live_yet_to_bat', 'Yet to bat')}
                      </span>
                    </span>
                  )}
                </div>

                {scInn &&
                  (() => {
                    const rr =
                      scInn.ballsBowled > 0 ? round2((scInn.runs * 6) / scInn.ballsBowled) : 0;
                    const extras = scInn.extras;
                    const extrasParts = extras
                      ? [
                          extras.byes > 0 ? `b ${extras.byes}` : null,
                          extras.legByes > 0 ? `lb ${extras.legByes}` : null,
                          extras.wides > 0 ? `w ${extras.wides}` : null,
                          extras.noBalls > 0 ? `nb ${extras.noBalls}` : null,
                          extras.penalties > 0 ? `pen ${extras.penalties}` : null,
                        ].filter((p): p is string => p !== null)
                      : [];
                    const isCurrentInn = !!curInn && scInn.inningsNumber === curInn.inningsNumber;
                    return (
                      <div className="pt-1.5">
                        <BattingTable
                          lines={scInn.batting}
                          creaseName={isCurrentInn ? (cur?.striker?.name ?? null) : null}
                          creasePlayerId={
                            isCurrentInn
                              ? (cur?.strikerPlayerId ?? cur?.striker?.playerId ?? null)
                              : null
                          }
                          t={t}
                        />
                        {extras && (
                          <div className="flex items-baseline justify-between py-2 text-md">
                            <span className="font-bold text-[var(--foreground)]">
                              {t('live_extras', 'Extras')}
                            </span>
                            <span className="tabular-nums text-slate-500 dark:text-slate-400">
                              {extras.total}
                              {extrasParts.length > 0 ? ` (${extrasParts.join(', ')})` : ''}
                            </span>
                          </div>
                        )}
                        <div className="flex items-baseline justify-between border-t border-slate-200/80 py-2 text-lg font-extrabold text-[var(--foreground)] dark:border-white/10">
                          <span>{t('live_total', 'Total')}</span>
                          <span className="tabular-nums">
                            {scInn.runs}/{scInn.wickets} ({scInn.oversText} ov) · RR {rr.toFixed(2)}
                          </span>
                        </div>
                        {scInn.yetToBat && scInn.yetToBat.length > 0 && (
                          <p className="py-1.5 text-md leading-relaxed text-slate-500 dark:text-slate-400">
                            <b className="text-[var(--foreground)]">
                              {t('live_yet_to_bat', 'Yet to bat')}:
                            </b>{' '}
                            {scInn.yetToBat.join(', ')}
                          </p>
                        )}
                        {scInn.fallOfWickets && scInn.fallOfWickets.length > 0 && (
                          <p className="py-1.5 text-md font-medium leading-relaxed text-slate-500 dark:text-slate-400">
                            <b className="text-[var(--foreground)]">
                              {t('live_fall_of_wickets', 'Fall of wickets')}:
                            </b>{' '}
                            {scInn.fallOfWickets.map((f, i) => (
                              <span key={i}>
                                {i > 0 && ' · '}
                                {f.wicket}-{f.score} ({f.player}, {f.overText} ov)
                              </span>
                            ))}
                          </p>
                        )}
                        {scInn.partnerships && scInn.partnerships.length > 0 && (
                          <p className="py-1.5 text-md font-medium leading-relaxed text-slate-500 dark:text-slate-400">
                            <b className="text-[var(--foreground)]">
                              {t('live_partnerships', 'Partnerships')}:
                            </b>{' '}
                            {scInn.partnerships.map((p, i) => (
                              <span key={i}>
                                {i > 0 && ' · '}
                                {p.batter1}–{p.batter2} {p.runs} ({p.balls}){p.active ? '*' : ''}
                              </span>
                            ))}
                          </p>
                        )}
                        <div className="pt-3">
                          <BowlingTable lines={scInn.bowling} t={t} />
                        </div>
                      </div>
                    );
                  })()}
              </>
            )}
          </>
        );

  const oversPanel = (
          <>
            {doc.innings.map((inn) => {
              const overs = inn.overs ?? (cur && inn.team === cur.battingTeam ? (cur.overs ?? []) : []);
              if (overs.length === 0) return null;
              return (
                <div key={inn.inningsNumber} className="pt-3">
                  <SheetLabel>
                    {inn.team} · {t('live_tab_overs', 'Overs')}
                  </SheetLabel>
                  {[...overs].reverse().map((over) => (
                    <div
                      key={over.over}
                      className="flex items-center gap-3 border-b border-slate-100 py-2 last:border-none dark:border-white/5"
                    >
                      <span className="min-w-[52px] max-w-[180px] truncate text-md font-extrabold text-[var(--foreground)]">
                        {t('live_over', 'Over')} {over.over}
                        {/* Bowler of the over (snapshot field added
                            2026-12-01); absent/null on documents
                            published before it shipped — render the
                            row without a name then. */}
                        {over.bowler ? ` · ${over.bowler}` : ''}
                      </span>
                      <span className="flex flex-1 flex-wrap gap-1">
                        <BallTokens tokens={over.balls} />
                      </span>
                      <span className="shrink-0 text-md font-extrabold tabular-nums text-[var(--foreground)]">
                        {over.runs} {t('live_runs', 'runs')}
                        {over.wickets > 0 ? ` · ${over.wickets}W` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              );
            })}
            {!doc.innings.some((inn) => (inn.overs ?? []).length > 0) &&
              !(cur && cur.overs && cur.overs.length > 0) && (
                <p className="py-6 text-center text-sm font-semibold text-slate-400">
                  {t('live_yet_to_start', 'Yet to start')}
                </p>
              )}
          </>
        );

  const graphsPanel = (
          <>
            {manhattanSeries(inningsWithOvers(doc)).length > 0 ? (
              <>
                <div className="pt-3">
                  <SheetLabel>{t('live_manhattan', 'Manhattan')}</SheetLabel>
                  <ChartLegend doc={doc} />
                  <div className="text-slate-500 dark:text-slate-400">
                    <ManhattanChart doc={doc} t={t} />
                  </div>
                </div>
                <div className="pt-4">
                  <SheetLabel>{t('live_worm', 'Worm')}</SheetLabel>
                  <ChartLegend doc={doc} />
                  <div className="text-slate-500 dark:text-slate-400">
                    <WormChart doc={doc} t={t} />
                  </div>
                  {chaseParPoints(doc).length > 0 && (
                    <p className="pt-1 text-sm font-semibold text-slate-400">
                      <span className="mr-1.5 inline-block h-0 w-4 border-t-2 border-dashed border-live-amber align-middle" />
                      {t('live_dls_par', 'DLS Par')}
                    </p>
                  )}
                </div>
                <WinPctSection doc={doc} t={t} />
                <RatesSection doc={doc} t={t} />
                <BatsmanManhattan doc={doc} t={t} />
                <LiveWagonWheel doc={doc} t={t} />
              </>
            ) : (
              <p className="py-6 text-center text-sm font-semibold text-slate-400">
                {t('live_yet_to_start', 'Yet to start')}
              </p>
            )}
          </>
        );

  const infoPanel = (
          <>
            {/* Phase 5: follow a team on this device — local state
                badges its matches on Home, and where Web Push is
                available the follow also subscribes this browser
                to the team's match-start notifications. */}
            <div className="pt-3">
              <SheetLabel>{t('live_follow_teams', 'Follow teams')}</SheetLabel>
              {/* Bug Hunt 4 (C-LOW-4): two user teams can share one
                  display name — the same name is the same follow
                  topic, so render a single row (also avoids a
                  duplicate React key). */}
              {[...new Set([doc.teamA, doc.teamB])].map((team) => {
                const following = followedTeams.includes(team);
                return (
                  <div
                    key={team}
                    className="flex items-center gap-3 border-b border-slate-100 py-2 last:border-none dark:border-white/5"
                  >
                    <span className="min-w-0 flex-1 truncate text-md font-semibold text-[var(--foreground)]">
                      {team}
                    </span>
                    <button
                      type="button"
                      onClick={() => toggleFollow(team)}
                      aria-pressed={following}
                      className={`shrink-0 rounded-full px-3 py-1 text-sm font-extrabold transition-all active:scale-95 ${
                        following
                          ? 'bg-brand-700 text-white'
                          : 'border border-brand-700 text-brand-700 dark:text-emerald-400 dark:border-emerald-500'
                      }`}
                    >
                      {following ? t('live_following_team', 'Following') : t('live_follow', 'Follow')}
                    </button>
                  </div>
                );
              })}
              <p className="pt-1.5 text-sm font-semibold text-slate-400">
                {t('live_follow_hint', 'Get notified when a followed team goes live')}
              </p>
            </div>

            <div className="pt-2">
              {[
                [t('live_info_teams', 'Teams'), `${doc.teamA} vs ${doc.teamB}`],
                ...(doc.tournamentName
                  ? [[t('live_info_tournament', 'Tournament'), doc.tournamentName] as [string, string]]
                  : []),
                [t('live_info_format', 'Format'), doc.formatLabel],
                ...(doc.tossText ? [[t('live_info_toss', 'Toss'), doc.tossText] as [string, string]] : []),
                ...(doc.venue ? [[t('live_info_venue', 'Venue'), doc.venue] as [string, string]] : []),
                [t('live_info_status', 'Status'), headline],
                [t('live_info_started', 'Started'), new Date(doc.startedAt).toLocaleString()],
              ].map(([label, value]) => (
                <div
                  key={label}
                  className="flex gap-3 border-b border-slate-100 py-2 text-md last:border-none dark:border-white/5"
                >
                  <span className="min-w-[92px] pt-0.5 text-sm font-extrabold uppercase tracking-wide text-slate-400">
                    {label}
                  </span>
                  <span className="font-semibold text-[var(--foreground)]">{value}</span>
                </div>
              ))}
            </div>

            {/* Phase 6: the tournament hub collects every live
                match, the points table and recent results of this
                tournament on one public page. */}
            {doc.tournamentName && (
              <Link
                href={`/live/tournament/${encodeURIComponent(doc.tournamentName)}`}
                className="mt-1 flex items-center gap-2 rounded-xl border border-brand-700/40 px-3 py-2.5 text-md font-extrabold text-brand-700 transition-all active:scale-[0.99] dark:text-emerald-400"
              >
                <span className="min-w-0 flex-1 truncate">
                  {t('live_tournament_hub', 'Tournament hub')} · {doc.tournamentName}
                </span>
                <span aria-hidden="true">›</span>
              </Link>
            )}

            {/* Umpire view entry (dead-click fix 2026-12-19): the
                /live/[matchId]/umpire route had no inbound link. */}
            <Link
              href={`/live/${doc.matchId}/umpire`}
              className="mt-1 flex items-center gap-2 rounded-xl border border-brand-700/40 px-3 py-2.5 text-md font-extrabold text-brand-700 transition-all active:scale-[0.99] dark:text-emerald-400"
            >
              <span className="min-w-0 flex-1 truncate">
                {t('live_umpire_title', 'Umpire View')}
              </span>
              <span aria-hidden="true">›</span>
            </Link>

            {doc.squads && (
              <div className="pt-4">
                <SheetLabel>{t('live_playing_xi', 'Playing XI')}</SheetLabel>
                {(
                  [
                    [doc.teamA, doc.squads.teamA],
                    [doc.teamB, doc.squads.teamB],
                  ] as [string, string[]][]
                ).map(([team, names], squadIndex) => (
                  // C-LOW-4: key by position too — two squads can
                  // carry the same team display name.
                  <div key={`${team}-${squadIndex}`} className="mb-3 last:mb-0">
                    <p className="mb-1 text-md font-extrabold text-[var(--foreground)]">{team}</p>
                    <div className="grid grid-cols-2 gap-x-3">
                      {names.map((name, i) => (
                        <p key={`${name}-${i}`} className="py-0.5 text-md font-medium text-slate-600 dark:text-slate-300">
                          <span className="mr-1.5 tabular-nums text-slate-400">{i + 1}.</span>
                          {name}
                        </p>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {doc.pointsTable && doc.pointsTable.length > 0 && (
              <div className="pt-4">
                <SheetLabel>{t('live_points_table', 'Points table')}</SheetLabel>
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
                    // C-LOW-4: two rows can share a team name.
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
            )}
          </>
        );

  return (
    <div className="mx-auto w-full max-w-xl pb-28 lg:max-w-6xl">
      {/* ===== Green header zone ===== */}
      <div
        className="-mx-4 px-4 pb-6 pt-2"
        style={{ background: 'linear-gradient(180deg, var(--brand-925) 0%, var(--brand-900) 100%)' }}
      >
        {/* App bar */}
        <div className="flex items-center gap-3 py-1.5">
          <Link
            href="/"
            aria-label={t('live_back_home', 'Back to home')}
            className="flex-none text-2xl font-bold leading-none text-white"
          >
            ←
          </Link>
          <h1 className="min-w-0 flex-1 truncate text-xl font-bold text-white">
            {doc.teamA} vs {doc.teamB}
          </h1>
          {isLive && viewerCount != null && viewerCount > 0 && (
            <span
              className="flex shrink-0 items-center gap-1 text-sm font-bold tabular-nums text-live-sage-soft"
              aria-label={`${viewerCount} ${t('live_watching', 'watching')}`}
            >
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              {viewerCount}
            </span>
          )}
          {isLive ? (
            <span className="flex shrink-0 items-center gap-2 rounded-full bg-gold px-2.5 py-1 text-xs font-extrabold tracking-[0.08em] text-gold-foreground">
              <span className="relative flex h-1.5 w-1.5">
                <span className="absolute h-full w-full animate-ping rounded-full bg-gold-foreground opacity-75" />
                <span className="relative h-1.5 w-1.5 rounded-full bg-gold-foreground" />
              </span>
              LIVE
            </span>
          ) : isPaused ? (
            <span className="shrink-0 rounded-full bg-slate-500 px-2.5 py-1 text-xs font-extrabold tracking-[0.08em] text-white">
              {t('live_paused_badge', 'PAUSED')}
            </span>
          ) : (
            <span className="shrink-0 rounded-full bg-slate-700 px-2.5 py-1 text-xs font-extrabold tracking-[0.08em] text-white">
              {broadcastEnded ? t('live_ended_badge', 'ENDED') : t('live_result_badge', 'RESULT')}
            </span>
          )}
          {/* The bell stays mounted across the live → completed
              flip (Bug Hunt 5, C5-5) and hides itself there unless
              the viewer is subscribed — see PushBell. */}
          <PushBell matchId={doc.matchId} status={doc.status} t={t} />
          <span className="relative flex shrink-0 items-center">
            <button
              type="button"
              onClick={() => void handleShare()}
              aria-label={t('live_share', 'Share')}
              className="flex items-center justify-center rounded-full p-1 text-white transition-all active:scale-95"
            >
              <Share2 className="h-[18px] w-[18px]" aria-hidden="true" />
            </button>
            {linkCopied && (
              <span className="chip-pop absolute right-0 top-full z-10 mt-1 whitespace-nowrap rounded-md bg-slate-900 px-2 py-1 text-xs font-bold text-white shadow-lg">
                {t('live_link_copied', 'Link copied')}
              </span>
            )}
            {linkCopyFailed && (
              <span role="alert" className="chip-pop absolute right-0 top-full z-10 mt-1 whitespace-nowrap rounded-md bg-rose-700 px-2 py-1 text-xs font-bold text-white shadow-lg">
                {t('live_link_copy_failed', 'Could not copy link')}
              </span>
            )}
          </span>
        </div>
        {(doc.tournamentName || doc.venue) && (
          <p className="truncate pb-1 pl-[30px] text-sm font-medium text-live-sage">
            {[doc.tournamentName, doc.venue].filter(Boolean).join(' · ')}
          </p>
        )}
        {(isPaused || broadcastEnded) && (
          <p className="pb-1 pl-[30px] text-sm font-semibold text-live-sage">
            {t(
              isPaused ? 'live_paused_line' : 'live_ended_line',
              isPaused
                ? 'Paused — scorer offline · last update {n} min ago'
                : 'Broadcast ended · last update {n} min ago',
            ).replace(
              '{n}',
              language === 'bn'
                ? toBnDigits(liveMinutesAgo(doc, Date.now()))
                : String(liveMinutesAgo(doc, Date.now())),
            )}
          </p>
        )}

        {/* Tabs — plain text, emerald underline on the active one */}
        <div className="flex gap-6 overflow-x-auto border-b border-live-pine px-1">
          {tabs.map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`relative whitespace-nowrap pb-2 pt-1.5 text-xl transition-all active:scale-95 ${
                tab === key ? 'font-bold text-white' : 'font-semibold text-live-sage'
              }`}
            >
              {label}
              {tab === key && (
                <motion.span
                  layoutId="live-tab-underline"
                  transition={{ duration: 0.25, ease: EASINGS.ios }}
                  className="absolute inset-x-0 bottom-0 h-[2.5px] bg-brand-500"
                />
              )}
            </button>
          ))}
        </div>

        {tab === 'scorecard' ? (
          <>
            {/* Scorecard header strip: both scores around a ⚡ */}
            <div className="flex items-center px-1 pb-1 pt-3.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-base font-bold uppercase tracking-[0.06em] text-live-sage-soft">
                  {doc.innings[0]?.team ?? doc.teamA}
                </p>
                <p className="mt-0.5 text-2xl font-extrabold leading-none text-white">
                  {doc.innings[0] ? (
                    <>
                      {doc.innings[0].runs}-{doc.innings[0].wickets}{' '}
                      <span className="text-md font-semibold text-live-sage">
                        ({doc.innings[0].oversText})
                      </span>
                    </>
                  ) : (
                    <span className="text-md font-semibold text-live-sage">
                      {t('live_yet_to_bat', 'Yet to bat')}
                    </span>
                  )}
                </p>
              </div>
              <span className="flex-none px-2 text-2xl text-amber-400">⚡</span>
              <div className="min-w-0 flex-1 text-right">
                <p className="truncate text-base font-bold uppercase tracking-[0.06em] text-live-sage-soft">
                  {doc.innings[1]?.team ??
                    (doc.innings[0]
                      ? doc.innings[0].team === doc.teamA
                        ? doc.teamB
                        : doc.teamA
                      : doc.teamB)}
                </p>
                <p className="mt-0.5 text-2xl font-extrabold leading-none text-white">
                  {doc.innings[1] ? (
                    <>
                      {doc.innings[1].runs}-{doc.innings[1].wickets}{' '}
                      <span className="text-md font-semibold text-live-sage">
                        ({doc.innings[1].oversText})
                      </span>
                    </>
                  ) : (
                    <span className="text-md font-semibold text-live-sage">
                      {t('live_yet_to_bat', 'Yet to bat')}
                    </span>
                  )}
                </p>
              </div>
            </div>
            <p className="px-2 pb-1 pt-2 text-center text-lg font-bold text-amber-500">
              {doc.resultText ?? doc.tossText ?? doc.statusLine}
            </p>
          </>
        ) : (
          <>
            {/* Score hero — one translucent emerald card */}
            <div
              className="mt-3.5 rounded-[14px] border p-4"
              style={
                wicketNow
                  ? {
                      background: 'linear-gradient(120deg, rgb(var(--live-wicket-rgb) / .30), rgb(var(--live-wicket-deep-rgb) / .40))',
                      borderColor: 'rgb(var(--live-wicket-bright-rgb) / .55)',
                    }
                  : {
                      background: 'linear-gradient(120deg, rgb(var(--brand-500-rgb) / .22), rgb(var(--brand-800-rgb) / .28))',
                      borderColor: 'rgb(var(--brand-500-rgb) / .5)',
                    }
              }
            >
              <div className="flex items-center gap-3">
                <span
                  className="flex h-[46px] w-[46px] flex-none items-center justify-center rounded-full border-2 border-brand-500 text-xl font-extrabold text-brand-300"
                  style={{ background: 'var(--live-abyss)' }}
                >
                  {heroTeam.charAt(0)}
                </span>
                <div className="min-w-0">
                  <p className="truncate text-md font-bold uppercase tracking-[0.08em] text-live-sage-soft">
                    {heroTeam}
                  </p>
                  <p className="text-[31px] font-extrabold leading-[1.05] text-brand-400">
                    {heroInn ? (
                      <>
                        <MotionNumber value={heroInn.runs} />-<WicketFlashNumber key={`${matchId}-${heroInn.inningsNumber}`} testId="live-score-wickets" value={heroInn.wickets} />
                      </>
                    ) : (
                      '—'
                    )}
                    {wicketNow && (
                      <span className="ml-2 align-middle text-[17px] font-extrabold uppercase tracking-wide text-rose-400">
                        {t('live_wicket_word', 'Wicket')}
                      </span>
                    )}
                  </p>
                </div>
                <span className="mx-0.5 h-[44px] w-px flex-none rotate-[14deg] bg-white/30" />
                <div className="flex-none">
                  <p className="text-xl font-semibold leading-none text-live-mist">
                    {heroInn ? heroInn.oversText : '0.0'}
                  </p>
                  <p className="mt-1 text-sm font-semibold uppercase tracking-wide text-live-sage">
                    {t('overs', 'Overs')}
                  </p>
                </div>
                <div className="ml-auto min-w-0 text-right">
                  <p className="truncate text-md font-bold uppercase tracking-[0.06em] text-live-fog">
                    {oppTeam}
                  </p>
                  <p className="mt-0.5 text-lg font-bold leading-tight text-white">
                    {oppInn ? (
                      <>
                        {oppInn.runs}-{oppInn.wickets}{' '}
                        <span className="text-base font-semibold text-live-sage">
                          ({oppInn.oversText})
                        </span>
                      </>
                    ) : (
                      t('live_yet_to_bat', 'Yet to bat')
                    )}
                  </p>
                </div>
              </div>
              <p className="mt-3 border-t border-white/10 pt-2 text-md font-semibold text-white/85">
                {headline}
              </p>
            </div>

            {/* Meta strip: CRR / Projected / chase math · Toss */}
            <div className="flex items-baseline justify-between gap-3 px-1 pb-1 pt-2.5 text-md font-semibold text-live-sage-pale">
              <span className="min-w-0 truncate">
                {cur ? (
                  <>
                    CRR: <b className="text-live-mist">{cur.crr.toFixed(2)}</b>
                    {projected != null && (
                      <>
                        {' · '}
                        {t('live_projected', 'Projected')}: <b className="text-live-mist">{projected}</b>
                      </>
                    )}
                    {cur.target != null && (
                      <>
                        {' · '}
                        {t('live_target', 'Target')} <b className="text-live-mist">{cur.target}</b>
                      </>
                    )}
                    {cur.reqRate != null && (
                      <>
                        {' · REQ '}
                        <b className="text-live-mist">{cur.reqRate.toFixed(2)}</b>
                      </>
                    )}
                  </>
                ) : (
                  doc.formatLabel
                )}
              </span>
              <span className="flex-none">
                {tossWinner ? (
                  <>
                    {t('live_info_toss', 'Toss')}: <b className="text-live-mist">{tossWinner}</b>
                  </>
                ) : (
                  doc.formatLabel
                )}
              </span>
            </div>
          </>
        )}
      </div>

      {/* ===== Content row =====
          Mobile (<lg): exactly the original single column — the
          white sheet overlaps the green header as before and the
          aside is not rendered (hidden). Desktop (lg+): a
          two-column grid — the sheet keeps the active tab in the
          main column while the Scorecard and Graphs panels stay
          visible alongside in the side column (Wave U2, #19).
          Both columns render the SAME panel elements defined
          above; nothing is forked. */}
      <div className="lg:relative lg:z-10 lg:-mt-[14px] lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,380px)] lg:items-start lg:gap-5">
        {/* ===== White sheet (main column) ===== */}
        <div className="relative z-10 -mx-4 -mt-[14px] min-h-[46vh] rounded-t-[18px] bg-[var(--card)] px-4 pb-8 pt-2 shadow-[0_-6px_18px_rgba(0,0,0,0.18)] lg:mx-0 lg:mt-0 lg:rounded-[18px]">
          {tab === 'live' && livePanel}
          {tab === 'scorecard' && scorecardPanel}
          {tab === 'overs' && oversPanel}
          {tab === 'graphs' && graphsPanel}
          {tab === 'info' && infoPanel}
        </div>

        {/* ===== Side column (desktop only) ===== */}
        <aside className="hidden lg:flex lg:flex-col lg:gap-5" data-testid="live-side-panels">
          <section className="rounded-[18px] bg-[var(--card)] px-4 pb-6 pt-3 shadow-[0_-6px_18px_rgba(0,0,0,0.18)]">
            <SheetLabel>{t('live_tab_scorecard', 'Scorecard')}</SheetLabel>
            {scorecardPanel}
          </section>
          <section className="rounded-[18px] bg-[var(--card)] px-4 pb-6 pt-3 shadow-[0_-6px_18px_rgba(0,0,0,0.18)]">
            <SheetLabel>{t('live_tab_graphs', 'Graphs')}</SheetLabel>
            {graphsPanel}
          </section>
        </aside>
      </div>
    </div>
  );
}
