/**
 * DLS par score for the Live viewer (Phase 2) — the broadcast par:
 * the score the chasing team must have reached at a given point to
 * be exactly level, assuming the innings began with the full
 * allocation and was never interrupted.
 *
 * This is a thin adapter over the app's DLS Standard Edition engine
 * (DlsEngine), using the exact call pattern the scorer's own live
 * par display uses (EventSourcedMatchEngine.autoCalculateDlsTarget):
 * no interruptions, team 2's available overs = the match's full
 * allocation, current overs bowled converted from a ball count via
 * ballsToOversNotation (the engine's parser reads bare .5 fractions
 * as notation, so raw decimal overs must never be passed).
 */

import { DlsEngine } from '../cricket/dls/DlsEngine';

export interface DlsParInput {
  /** First-innings total (the par is a share of this score). */
  team1Runs: number;
  /** The match's full over allocation (also team 2's availability). */
  totalOvers: number;
  /** Legal balls bowled in the chase at the point of interest. */
  ballsBowled: number;
  /** Wickets lost in the chase at the point of interest. */
  wicketsLost: number;
}

/** Par score at the given chase position, or null when the inputs
 * cannot support one (no allocation, overs beyond the published
 * resource table's 50-over range, negative state). At 0 balls the
 * par is 0 — no resource has been used yet. */
export function dlsParScore(input: DlsParInput): number | null {
  const { team1Runs, totalOvers, ballsBowled, wicketsLost } = input;
  if (
    !Number.isFinite(team1Runs) ||
    !Number.isFinite(totalOvers) ||
    !Number.isFinite(ballsBowled) ||
    !Number.isFinite(wicketsLost) ||
    team1Runs < 0 ||
    totalOvers < 1 ||
    totalOvers > 50 ||
    ballsBowled < 0 ||
    wicketsLost < 0
  ) {
    return null;
  }
  const result = DlsEngine.calculate({
    originalOvers: totalOvers,
    team1TotalRuns: team1Runs,
    team2OversAvailable: totalOvers,
    team2WicketsLost: Math.min(10, Math.floor(wicketsLost)),
    team2CurrentOversBowled: DlsEngine.ballsToOversNotation(ballsBowled),
    team2CurrentRuns: 0,
    matchType: totalOvers <= 20 ? 'T20' : 'ODI',
  });
  return result.parScore;
}
