/**
 * Chart series builders for the Live Pro viewer page (schema v2).
 *
 * Pure functions over the snapshot's per-over summaries so the
 * Graphs tab (Manhattan + Worm) stays a thin SVG renderer and the
 * series math is unit-testable. Innings without over data (v1
 * documents, or an innings that has not faced a ball) are skipped.
 */

import type { LiveInningsSummary, LiveOverSummary } from './types';
import { dlsParScore } from './dlsPar';

export interface LiveOverPoint {
  /** 1-based over number within the innings. */
  over: number;
  runs: number;
  wickets: number;
  /** Cumulative team runs at the end of this over. */
  cumulative: number;
}

export interface LiveInningsSeries {
  inningsNumber: number;
  team: string;
  points: LiveOverPoint[];
}

function seriesFor(inn: LiveInningsSummary): LiveInningsSeries | null {
  const overs = inn.overs ?? [];
  if (overs.length === 0) return null;
  let cumulative = 0;
  const points = [...overs]
    .sort((a, b) => a.over - b.over)
    .map((o) => {
      cumulative += o.runs;
      return { over: o.over, runs: o.runs, wickets: o.wickets, cumulative };
    });
  return { inningsNumber: inn.inningsNumber, team: inn.team, points };
}

/** Manhattan data: runs per over (the renderer draws the bars),
 * with the running total attached to each point. A partial final
 * over (innings still in progress) is included as-is. */
export function manhattanSeries(innings: LiveInningsSummary[]): LiveInningsSeries[] {
  return innings
    .map(seriesFor)
    .filter((s): s is LiveInningsSeries => s !== null);
}

export interface LiveWormPoint {
  over: number;
  cumulative: number;
}

export interface LiveWormSeries {
  inningsNumber: number;
  team: string;
  points: LiveWormPoint[];
}

/** Worm data: cumulative runs after each over, anchored at
 * (0, 0) so the line starts at the origin. */
export function wormSeries(innings: LiveInningsSummary[]): LiveWormSeries[] {
  return manhattanSeries(innings).map((s) => ({
    inningsNumber: s.inningsNumber,
    team: s.team,
    points: [
      { over: 0, cumulative: 0 },
      ...s.points.map((p) => ({ over: p.over, cumulative: p.cumulative })),
    ],
  }));
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Per-over legal-ball counts aligned with `overs`.
 *
 * Bug Hunt 4: token counting miscounts any over where a wicket
 * fell on a wide or a no-ball. ballToken checks the wicket
 * before the extra, so a stumping off a wide (or a run-out off
 * a no-ball) emits a bare "W" that the token heuristic reads as
 * a legal delivery — the over counts 7 balls and every CRR/RRR
 * and DLS-par point from it on is computed on the wrong ball
 * count. The display tokens cannot change (the viewer's chips
 * render them verbatim), so the counts are derived structurally
 * from the innings' true legal-ball total instead: every over
 * row before the last is a completed over — exactly 6 legal
 * balls, or 0 for a penalty-only row with no ball tokens — and
 * the last row takes whatever of the total remains, which also
 * keeps a partial final over exact.
 *
 * Bug Hunt 5 (B5-5): the old token-counting FALLBACK for a
 * missing/zero total revived exactly that miscount, and the
 * structural derivation silently misattributed when the rows
 * and the total disagreed. There is no honest count without a
 * trustworthy total, so an innings whose total is missing,
 * zero, or inconsistent with its ball-bearing rows now yields
 * NO counts at all (all zeros — the series builders skip
 * zero-ball points, so the rate/par graphs simply have no
 * points for that innings) rather than wrong numbers — the
 * same hide-don't-guess stance as the >50-over win%.
 * Consistency bounds, over the rows that carry balls (a
 * token-less penalty row legitimately holds 0 legal balls, so
 * it must not raise the minimum): the total cannot be below
 * (ballRows − 1) completed overs plus one ball, nor above
 * ballRows full overs plus a generous extras allowance (the
 * legal count itself never exceeds 6 per row; the headroom
 * only keeps the guard from firing on documents whose rows
 * under-report their extras). */
function legalBallsPerOver(inn: LiveInningsSummary, overs: LiveOverSummary[]): number[] {
  const none = overs.map(() => 0);
  const total = inn.ballsBowled;
  if (!(total > 0)) return none;
  const ballRows = overs.filter((o) => (o.balls ?? []).length > 0).length;
  if (ballRows === 0) return none;
  if (total < (ballRows - 1) * 6 + 1 || total > ballRows * 6 + 30) return none;
  let used = 0;
  return overs.map((o, i) => {
    if ((o.balls ?? []).length === 0) return 0;
    if (i < overs.length - 1) {
      used += 6;
      return 6;
    }
    return Math.max(0, Math.min(6, total - used));
  });
}

export interface LiveRatePoint {
  /** 1-based over number within the chase innings. */
  over: number;
  /** Cumulative run rate at the end of this over. */
  crr: number;
  /** Required run rate from this point; 0 once the target is
   * reached, null when no balls remain to compute it from. */
  rrr: number | null;
}

/** Phase 2: CRR vs RRR across a chase, one point per over row.
 * CRR uses balls actually bowled (a partial final over rates on
 * its legal balls so far); RRR is what is still needed from what
 * remains. Overs with no legal ball yet (a row created only by a
 * penalty award) are skipped — there is no rate to draw. */
export function crrRrrSeries(
  inn: LiveInningsSummary,
  target: number,
  totalOvers: number,
): LiveRatePoint[] {
  const overs = [...(inn.overs ?? [])].sort((a, b) => a.over - b.over);
  const legal = legalBallsPerOver(inn, overs);
  const points: LiveRatePoint[] = [];
  let cumRuns = 0;
  let cumBalls = 0;
  for (let idx = 0; idx < overs.length; idx++) {
    const o = overs[idx];
    cumRuns += o.runs;
    cumBalls += legal[idx];
    if (cumBalls === 0) continue;
    const needed = target - cumRuns;
    const ballsLeft = totalOvers * 6 - cumBalls;
    points.push({
      over: o.over,
      crr: round2((cumRuns * 6) / cumBalls),
      rrr: needed <= 0 ? 0 : ballsLeft > 0 ? round2((needed * 6) / ballsLeft) : null,
    });
  }
  return points;
}

export interface LiveParPoint {
  /** 1-based over number within the chase innings. */
  over: number;
  /** DLS par score at the end of this over. */
  par: number;
}

/** Phase 2: DLS par at each over end of a chase, for the worm
 * overlay. The final point uses the balls actually bowled when
 * the last over is still in progress, so the dashed line tracks
 * the live position rather than jumping a full over ahead. */
export function dlsParSeries(
  inn: LiveInningsSummary,
  team1Runs: number,
  totalOvers: number,
): LiveParPoint[] {
  const overs = [...(inn.overs ?? [])].sort((a, b) => a.over - b.over);
  const legal = legalBallsPerOver(inn, overs);
  const points: LiveParPoint[] = [];
  let cumBalls = 0;
  let cumWickets = 0;
  for (let idx = 0; idx < overs.length; idx++) {
    const o = overs[idx];
    cumBalls += legal[idx];
    cumWickets += o.wickets;
    if (cumBalls === 0) continue;
    const par = dlsParScore({ team1Runs, totalOvers, ballsBowled: cumBalls, wicketsLost: cumWickets });
    if (par != null) points.push({ over: o.over, par });
  }
  return points;
}
