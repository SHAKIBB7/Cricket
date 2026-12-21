/**
 * Over timeline builder for the full scoreboard view
 * (TAIMUR, 2026-12-21): every over of the selected innings with
 * its total runs, ball-by-ball log and the bowler's short name.
 *
 * Data source is the same recorded history the charts use:
 * each bowler's `overHistory` (completed overs) plus the
 * innings' `thisOverLog` for the over still in progress.
 * A split over (mid-over bowler change) is recorded as one
 * segment per bowler under the same over number — the segments
 * are merged into a single timeline row listing every bowler.
 */

import type { InningsData } from '@/domain/cricket/types';
import { cleanPlayerName } from '@/domain/cricket/formatters';
import {
  overLogTokenRuns,
  overLogTokenIsWicket,
  type OverSeriesSettings,
} from './charts/overSeries';

export interface OverTimelineEntry {
  /** 1-based over number within the innings. */
  over: number;
  /** Full bowler name(s) for the over (two on a split over). */
  bowlerNames: string[];
  /** First-3-letters short name per bowler, same order. */
  bowlerShorts: string[];
  /** Ball-by-ball log tokens, in bowled order. */
  balls: string[];
  /** Team runs scored in the over (all extras included). */
  runs: number;
  /** Wickets fallen in the over. */
  wickets: number;
  /** True for the over still being bowled. */
  isCurrent: boolean;
}

/**
 * Bowler short name: the first three letters of the name
 * (TAIMUR's rule), grapheme-safe so Bengali conjuncts and
 * vowel signs are never split. Latin names are uppercased.
 * Only the first word is used ("MD RAKIB" -> "MD",
 * "ALAMIN" -> "ALA", "আলামিন" -> "আলামি").
 */
export function bowlerShortName(name: string): string {
  const firstWord = cleanPlayerName(name || '').split(/\s+/)[0] || '';
  if (!firstWord) return '—';
  let graphemes: string[];
  const Segmenter = (Intl as unknown as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (typeof Segmenter === 'function') {
    graphemes = Array.from(
      new Segmenter(undefined, { granularity: 'grapheme' }).segment(firstWord),
      (s) => s.segment
    );
  } else {
    graphemes = Array.from(firstWord);
  }
  return graphemes.slice(0, 3).join('').toUpperCase();
}

interface Segment {
  bowlerName: string;
  log: string[];
}

export function buildOverTimeline(
  innings: InningsData | undefined,
  settings: OverSeriesSettings = {},
  options: { isLiveInnings?: boolean } = {}
): OverTimelineEntry[] {
  if (!innings) return [];

  const byOver = new Map<number, Segment[]>();
  for (const bowler of innings.bowlers || []) {
    for (const rec of bowler.overHistory || []) {
      if (!rec || !Array.isArray(rec.log) || rec.log.length === 0) continue;
      const overNo = rec.overNumber;
      if (!overNo || overNo < 1) continue;
      const segments = byOver.get(overNo) || [];
      // Legacy data can duplicate an identical segment; keep one.
      const duplicate = segments.some(
        (s) =>
          s.bowlerName === bowler.name &&
          s.log.length === rec.log.length &&
          s.log.every((token, i) => token === rec.log[i])
      );
      if (!duplicate) {
        segments.push({ bowlerName: bowler.name, log: [...rec.log] });
        byOver.set(overNo, segments);
      }
    }
  }

  // The in-progress over lives only in thisOverLog. At an exact
  // over boundary it duplicates the last completed over (already
  // in overHistory) and must not be double-counted; an
  // extras-only start to the next over (e.g. a wide before any
  // legal ball) has a different log and IS the current over.
  const partial = innings.thisOverLog;
  let currentOverNo: number | null = null;
  if (Array.isArray(partial) && partial.length > 0) {
    const totalBalls = innings.totalBalls || 0;
    const overNo = Math.floor(totalBalls / 6) + 1;
    const completed = byOver.get(overNo);
    const completedBalls = completed ? completed.flatMap((s) => s.log) : null;
    const duplicatesCompleted =
      completedBalls !== null &&
      completedBalls.length === partial.length &&
      completedBalls.every((token, i) => token === partial[i]);
    if (!duplicatesCompleted && !innings.isOverComplete) {
      currentOverNo = overNo;
      // Attribute each ball to its bowler when the parallel
      // stamp array exists (split over in progress); otherwise
      // the whole over belongs to the current bowler.
      const stamps = innings.thisOverBowlerIdxs;
      const segments: Segment[] = [];
      partial.forEach((token, i) => {
        const stamped = stamps?.[i];
        const bowler =
          typeof stamped === 'number' && innings.bowlers?.[stamped]
            ? innings.bowlers[stamped]
            : innings.bowlers?.[innings.currentBowlerIdx];
        const bowlerName = bowler?.name || '';
        const last = segments[segments.length - 1];
        if (last && last.bowlerName === bowlerName) last.log.push(token);
        else segments.push({ bowlerName, log: [token] });
      });
      byOver.set(overNo, segments);
    }
  }

  return [...byOver.keys()]
    .sort((a, b) => a - b)
    .map((over) => {
      const segments = byOver.get(over) || [];
      const balls = segments.flatMap((s) => s.log);
      let runs = 0;
      let wickets = 0;
      for (const token of balls) {
        runs += overLogTokenRuns(token, settings);
        if (overLogTokenIsWicket(token)) wickets += 1;
      }
      const bowlerNames = segments.map((s) => s.bowlerName).filter(Boolean);
      return {
        over,
        bowlerNames,
        bowlerShorts: bowlerNames.map(bowlerShortName),
        balls,
        runs,
        wickets,
        isCurrent: over === currentOverNo && options.isLiveInnings !== false,
      };
    });
}
