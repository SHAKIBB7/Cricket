/**
 * Chart series builders for the Live Pro viewer page (schema v2).
 *
 * Pure functions over the snapshot's per-over summaries so the
 * Graphs tab (Manhattan + Worm) stays a thin SVG renderer and the
 * series math is unit-testable. Innings without over data (v1
 * documents, or an innings that has not faced a ball) are skipped.
 */

import type { LiveInningsSummary } from './types';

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
