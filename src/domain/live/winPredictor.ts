/**
 * Chase win predictor for Live Spectating — a resource-based model
 * in the WASP / DLS family, not an ML black box and no longer the
 * old par-run-rate logistic heuristic:
 *
 * - The chase is anchored on the first innings' scoring rate per
 *   unit of DLS resource. With S = first-innings total and
 *   R(balls, wickets) the Standard Edition resource % remaining
 *   (the app's DlsEngine table — the same one dlsPar.ts adapts),
 *   the expected additional runs from the current state are
 *       S × R(ballsLeft, wicketsLost) / R(totalBalls, 0).
 *   Dividing by R(totalBalls, 0) normalises the table (a 20-over
 *   innings starts at 56.6% of the 50-over-anchored table, a
 *   50-over innings at 100%).
 * - Expected final score E = current score + expected additional.
 *   The win margin M = E − (target − 0.5): the half-run continuity
 *   correction means a side sitting exactly on the DLS par score
 *   (E = S) lands just under 50%, because a tie is not a win.
 * - The standard deviation of the remaining scoring grows with
 *   the expected remaining runs: sd = max(6, 0.32 × expected
 *   additional). Win probability = Φ(M / sd), returned on the
 *   long-standing 2..98 integer scale.
 *
 * Because the anchor is the match's own first-innings total, two
 * chases at the same required rate no longer score identically:
 * needing 100 off 30 in a 320 game (a high-scoring environment,
 * where the resource table expects steep late scoring) is a
 * genuinely different proposition from needing 100 off 30 in a
 * 160 game, and the model says so. The old RRR-vs-par table could
 * not express that at all.
 *
 * Terminal states are exact, not modelled: target reached → 98;
 * innings over (no balls left or all out) with the scores level
 * (runsNeeded == 1) → 50, a tie; innings over further short → 2.
 *
 * Two Bug Hunt 4 corrections bound the model's range:
 *
 * - Matches longer than 50 overs return null for live states.
 *   The resource table ends at 50 overs and clamps beyond it, so
 *   in a 60-over chase no resource was ever consumed while ≥300
 *   balls remained (50/0 after 10 overs chasing 301 read 70%, UP
 *   from 50% at the start, despite scoring below the required
 *   rate). Rescaling the ball counts into the 50-over frame was
 *   probed and rejected: it still read 60% for that position,
 *   because the table prices the preserved wickets in the
 *   compressed frame. dlsPar.ts already declines >50-over matches
 *   for the same reason; the predictor now does the same, and the
 *   viewer hides the estimate instead of showing a wrong one.
 *   Terminal states above stay exact at any match length.
 *
 * - The environment anchor is floored (MIN_ANCHOR_TOTAL). A
 *   first-innings total under 15 is a freak collapse, not a
 *   scoring environment: taken literally it claims a side with
 *   its full resource expects ~1 more run than the total itself,
 *   so the margin sat ~0.5 against the sd floor of 6 and every
 *   tiny-target chase read as a coin flip (target 2 off 120 balls
 *   with 10 wickets in hand → 47%), and a total of 0 (target 1)
 *   could not be estimated at all. The floor binds only below
 *   15, so every calibrated mid-range position is untouched.
 *
 * Returns the BATTING team's win percentage (2..98), or null when
 * the inputs cannot support a chase estimate (no valid target /
 * first-innings total to anchor on, no balls in the innings, or a
 * live state in a match longer than 50 overs).
 */

import { DlsEngine } from '../cricket/dls/DlsEngine';

export interface WinPredictorInput {
  runsNeeded: number;
  ballsLeft: number;
  ballsBowled: number;
  wicketsLeft: number;
  /** Retained for call-site compatibility. The resource model
   * derives the allocation from ballsLeft + ballsBowled, so this
   * no longer feeds the calculation (the old heuristic used it to
   * rescale its T20 par table by format). */
  totalOvers?: number;
  /** The score the chasing side needs to WIN (first-innings total
   * + 1). The resource model's anchor — without it there is no
   * scoring-rate reference and the predictor returns null for any
   * live (non-terminal) state. Both builder call sites pass it. */
  target?: number;
  /** Wickets the chasing side has LOST (the resource table is
   * indexed by wickets lost). The builder passes the true figure,
   * which also keeps Super Overs (2-wicket limit) honest; when
   * omitted it is derived as 10 − wicketsLeft, the standard
   * 11-a-side reading. */
  wicketsLost?: number;
}

/** DLS resource % remaining with `balls` balls left and
 * `wicketsLost` wickets down, from the app's Standard Edition
 * engine — the same table dlsPar.ts adapts. Ball counts go
 * through ballsToOversNotation: the engine's parser reads a bare
 * .5 fraction as notation, so raw decimal overs must never be
 * passed (the audit M1 trap). */
function resourcePct(balls: number, wicketsLost: number): number {
  return DlsEngine.getResourcePercentage(
    DlsEngine.ballsToOversNotation(Math.max(0, Math.floor(balls))),
    Math.max(0, Math.min(10, Math.floor(wicketsLost))),
  );
}

/** The resource table's frame: 50 overs. Live estimates are not
 * offered for longer innings (Bug Hunt 4). */
const MAX_RESOURCE_BALLS = 300;

/** Lowest first-innings total used as the scoring-environment
 * anchor; below it the observed total is a freak collapse and is
 * floored to this (Bug Hunt 4). Binds only under 15, far below
 * any calibrated position. */
const MIN_ANCHOR_TOTAL = 15;

/** Standard normal CDF (Abramowitz & Stegun 26.2.17 polynomial,
 * absolute error < 7.5e-8) — precise enough that the rounded
 * integer output never differs from an erf-based evaluation. */
function normalCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const poly =
    t *
    (0.31938153 +
      t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const upperTail = 1 - (Math.exp(-(z * z) / 2) / Math.sqrt(2 * Math.PI)) * poly;
  return z >= 0 ? upperTail : 1 - upperTail;
}

export function predictChaseWinPct(input: WinPredictorInput): number | null {
  const { runsNeeded, ballsLeft, ballsBowled, wicketsLeft } = input;
  if (
    !Number.isFinite(runsNeeded) ||
    !Number.isFinite(ballsLeft) ||
    !Number.isFinite(ballsBowled) ||
    !Number.isFinite(wicketsLeft)
  ) {
    return null;
  }

  // Terminal states first — they need no model and no anchor.
  if (runsNeeded <= 0) return 98;
  if (ballsLeft <= 0 || wicketsLeft <= 0) {
    // Innings over: scores level is a tie, anything further
    // short is a loss.
    return runsNeeded === 1 ? 50 : 2;
  }

  const target = input.target;
  if (target == null || !Number.isFinite(target) || target < 1) return null;
  const firstInningsTotal = target - 1;
  // Bug Hunt 4 (tiny targets): floor the environment anchor — see
  // the header note. A first-innings total of 0 (target 1) is a
  // valid, estimable chase, not a missing anchor.
  const anchorTotal = Math.max(firstInningsTotal, MIN_ANCHOR_TOTAL);

  const totalBalls = ballsLeft + ballsBowled;
  if (totalBalls <= 0) return null;
  // Bug Hunt 4 (>50-over matches): the resource table clamps at
  // 50 overs, so a longer innings would never consume resource —
  // decline live estimates beyond it, exactly as dlsPar does.
  if (totalBalls > MAX_RESOURCE_BALLS) return null;

  const wicketsLost =
    input.wicketsLost != null && Number.isFinite(input.wicketsLost)
      ? input.wicketsLost
      : 10 - wicketsLeft;

  const resourceAtStart = resourcePct(totalBalls, 0);
  if (resourceAtStart <= 0) return null;
  const resourceRemaining = resourcePct(ballsLeft, wicketsLost);

  const expectedAdditional =
    (anchorTotal * resourceRemaining) / resourceAtStart;
  const currentScore = target - runsNeeded;
  const expectedFinal = currentScore + expectedAdditional;
  const margin = expectedFinal - (target - 0.5);
  const sd = Math.max(6, 0.32 * expectedAdditional);

  const pct = Math.round(normalCdf(margin / sd) * 100);
  return Math.max(2, Math.min(98, pct));
}
