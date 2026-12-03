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
 * - The environment anchor is floored for tiny totals. A
 *   first-innings total under ~15 is a freak collapse, not a
 *   scoring environment: taken literally it claims a side with
 *   its full resource expects ~1 more run than the total itself,
 *   so the margin sat ~0.5 against the sd floor of 6 and every
 *   tiny-target chase read as a coin flip (target 2 off 120 balls
 *   with 10 wickets in hand → 47%), and a total of 0 (target 1)
 *   could not be estimated at all.
 *
 * Bug Hunt 5 refined that floor twice:
 *
 * - For full-length innings (≥ 60 balls) the hard floor became a
 *   smooth blend, anchor = S + 14·exp(−S/9): the step from a
 *   floored total to an unfloored one made chase-start win% drop
 *   6 points between targets 15 and 16 and rated a chase of 16
 *   HARDER than a chase of 300, though nothing had happened in
 *   either. The blend decays to S itself, so every calibrated
 *   mid-range position is untouched, while tiny targets keep
 *   the Bug Hunt 4 behaviour. (The decay constant is 9, not the
 *   8 first specified: at /8 the continuous step between targets
 *   7 and 8 is 3.3 points and integer rounding turns it into a
 *   4-point jump; /9 keeps every adjacent step ≤ 3 with all
 *   other calibrated values bit-identical.)
 *
 * - For short innings (< 60 balls) the floor must not be the
 *   full-innings 15: a Super Over total under 15 is NORMAL, and
 *   flooring it to 15 modelled the side that scored 8 off 6 as
 *   a 15-run environment (chase of 9 off 6 read 86% before a
 *   ball). Short innings anchor on the observed total with only
 *   a minimal-environment floor of ~1 run per over — plus, for
 *   shootout lengths (≤ 12 balls), a floor of 8, a typical
 *   6-ball yield: with the observed total alone the margin is
 *   pinned at −0.5 by construction, so a chase of 4 off 6 could
 *   never read above ~50% no matter how likely it is (~77% with
 *   the floor), while a chase of 9 — a par Super Over score —
 *   stays a coin flip either way.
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

/** Bug Hunt 5 anchor shaping (see the header note). For
 * full-length innings the floored anchor blends smoothly back
 * to the observed total: anchor = S + BLEND_RUNS·exp(−S/DECAY).
 * The bump is worth ~14 runs for a total of 0 and ~0 for any
 * calibrated total. */
const ANCHOR_BLEND_RUNS = 14;
const ANCHOR_BLEND_DECAY = 9;
/** Innings at least this long use the blend; shorter innings
 * use the short-innings floor below. */
const FULL_INNINGS_BALLS = 60;
/** A shootout-length innings (Super Over and similar, ≤ 12
 * balls) anchors on at least a typical 6-ball yield — the
 * observed total alone pins the margin at −0.5 by construction
 * and cannot express that chasing 4 off 6 is likely while
 * chasing 9 off 6 is a coin flip. */
const SHOOTOUT_MAX_BALLS = 12;
const SHOOTOUT_ANCHOR = 8;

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

  const totalBalls = ballsLeft + ballsBowled;
  if (totalBalls <= 0) return null;
  // Bug Hunt 4 (>50-over matches): the resource table clamps at
  // 50 overs, so a longer innings would never consume resource —
  // decline live estimates beyond it, exactly as dlsPar does.
  if (totalBalls > MAX_RESOURCE_BALLS) return null;

  // The environment anchor (Bug Hunt 4, reshaped by Bug Hunt 5 —
  // see the header note). A first-innings total of 0 (target 1)
  // is a valid, estimable chase, not a missing anchor.
  let anchorTotal: number;
  if (totalBalls >= FULL_INNINGS_BALLS) {
    // Smooth blend: S + 14·exp(−S/9) — ≈ S + 14 for a freak
    // collapse, ≈ S for every calibrated total, and no cliff
    // where the old hard floor stopped binding.
    anchorTotal =
      firstInningsTotal + ANCHOR_BLEND_RUNS * Math.exp(-firstInningsTotal / ANCHOR_BLEND_DECAY);
  } else {
    // Short innings: the observed total with only a minimal
    // scoring-environment floor (~1 run per over), so a normal
    // Super Over total is taken at face value; shootout lengths
    // additionally floor at a typical 6-ball yield.
    anchorTotal = Math.max(firstInningsTotal, Math.ceil(totalBalls / 6));
    if (totalBalls <= SHOOTOUT_MAX_BALLS) {
      anchorTotal = Math.max(anchorTotal, SHOOTOUT_ANCHOR);
    }
  }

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
