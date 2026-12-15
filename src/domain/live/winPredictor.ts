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
 *   the expected remaining runs: sd = max(6, 0.28 × expected
 *   additional). Win probability = Φ(M / sd), returned on the
 *   long-standing 2..98 integer scale.
 *
 * Calibration (2026-12-08): the sd coefficient was 0.32 from the
 * model's construction until a Monte Carlo calibration study
 * (24,000 simulated matches per format across par and
 * high-scoring environments, ~650k sampled live states, two
 * generator variance regimes) found the chase predictions
 * systematically underconfident — favourites won more often
 * than stated, underdogs less — with Brier score improving
 * monotonically as the coefficient fell through 0.32 → 0.26 in
 * every configuration. 0.28 is the shipped value: it takes most
 * of the measured gain while staying a half-step back from the
 * study's optimum, because a simulator's death-overs shape is
 * not real cricket's. Revisit when a real match archive is
 * available for direct calibration.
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
  /** Bug Hunt 8 W3: the side's wickets limit (players − 1, or
   * 2 in a Super Over). Wickets lost are scaled into the
   * 10-wicket resource-table frame — 1 down in a Super Over is
   * half the wickets gone, not one-tenth. Omitted = 10. */
  maxWickets?: number;
}

/** Chase sd coefficient (2026-12-08 calibration — see the
 * header note). The innings-1 model keeps its own coefficient
 * for the remaining-innings term; the two are tuned separately
 * because the innings-1 construction carries an additional
 * opponent-variance term the chase does not need. */
const CHASE_SD_COEFF = 0.28;

/** DLS resource % remaining with `balls` balls left and
 * `wicketsLost` wickets down, from the app's Standard Edition
 * engine — the same table dlsPar.ts adapts. Ball counts go
 * through ballsToOversNotation: the engine's parser reads a bare
 * .5 fraction as notation, so raw decimal overs must never be
 * passed (the audit M1 trap). */
function resourcePct(balls: number, wicketsLost: number): number {
  const wkts = Math.max(0, Math.min(10, wicketsLost));
  const lo = Math.floor(wkts);
  const hi = Math.min(10, lo + 1);
  const notation = DlsEngine.ballsToOversNotation(
    Math.max(0, Math.floor(balls)),
  );
  const loPct = DlsEngine.getResourcePercentage(notation, lo);
  if (hi === lo || wkts === lo) return loPct;
  // Fractional wickets (scaled small-side states) interpolate.
  const hiPct = DlsEngine.getResourcePercentage(notation, hi);
  return loPct + (hiPct - loPct) * (wkts - lo);
}

/** Scale wickets lost into the 10-wicket resource frame. */
function scaledWicketsLost(wicketsLost: number, maxWickets?: number): number {
  const max =
    maxWickets != null && Number.isFinite(maxWickets) && maxWickets > 0
      ? maxWickets
      : 10;
  return Math.max(0, Math.min(10, (wicketsLost * 10) / max));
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
  const resourceRemaining = resourcePct(
    ballsLeft,
    scaledWicketsLost(wicketsLost, input.maxWickets),
  );

  const expectedAdditional =
    (anchorTotal * resourceRemaining) / resourceAtStart;
  const currentScore = target - runsNeeded;
  const expectedFinal = currentScore + expectedAdditional;
  const margin = expectedFinal - (target - 0.5);
  const sd = Math.max(6, CHASE_SD_COEFF * expectedAdditional);

  const pct = Math.round(normalCdf(margin / sd) * 100);
  return Math.max(2, Math.min(98, pct));
}

/* ------------------------------------------------------------------ */
/* Innings-1 win probability (Phase 2.2)                               */
/* ------------------------------------------------------------------ */

/**
 * Innings-1 win predictor — the batting team's win probability
 * while the FIRST innings is still being built, on the same
 * 2..98 integer scale as the chase predictor, or null when no
 * estimate should be shown.
 *
 * Construction — the projection half follows the DLS family
 * exactly as specified:
 *
 * - The full-resource par for an innings of this length is the
 *   DLS Standard Edition reference total scaled by the resource
 *   table: par = G50 × R(totalBalls, 0) / 100, with G50 = 245 —
 *   the same constant DlsEngine.calculate uses (its T20 G50 of
 *   ~138.7 is this formula at 120 balls: 245 × 56.6 / 100).
 * - The projected final total is the DLS projection against
 *   that par: projected = runs + par × R(ballsLeft, wicketsLost)
 *   / R(totalBalls, 0) (exported as projectInnings1FinalTotal).
 *
 * The probability mapping is where the chase model's shape
 * forces a documented deviation from the naive composition
 * "100 − chaseWinPct(projected + 1 at chase start)". The chase
 * model anchors on its own target (anchor = target − 1), so at
 * chase start its expected final score IS the anchor and the
 * margin is pinned at ~−0.5 for every target: measured, chase
 * start returns 49–50 for targets 58, 100, 139, 160, 200, 234,
 * 300 and 350 alike. Composing through it would compress every
 * innings-1 state into 50–51 — and, because the sd grows with
 * the anchor, it would be anti-monotonic in the projection
 * (a bigger projected total would read as a LOWER batting win%).
 * No innings-1 information survives that mapping.
 *
 * The first construction evaluated the live state through the
 * SAME chase machinery (target = par + 1, the innings-1 state
 * as the chase state), which made the returned value
 * Φ((projected − par − 0.5) / sd) under the chase model's sd
 * rule. The 2026-12-08 Monte Carlo calibration study (see the
 * chase header) showed that construction is mis-shaped for
 * innings 1: it prices only the REMAINING innings' uncertainty,
 * but the result also depends on the opponent's innings, whose
 * total is centred on par yet uncertain by a full innings'
 * spread. Written-off states read 2–4% yet still won ~1 in 5
 * simulated matches, and crossing the par line mid-innings hit
 * the chase terminal rule and slammed to a flat 98 with the
 * opponent still to bat. The live branch now evaluates the
 * projection directly with the two uncertainties combined in
 * quadrature: sd = sqrt(sdRemaining² + (0.18 × par)²), where
 * sdRemaining keeps the 0.32 coefficient on the projected
 * additional runs. In par environments the study's reliability
 * bins land within ~4 points of empirical at every decile
 * (Brier −5% vs the composed construction); the opponent term
 * is deliberately a fraction of par, not the full total spread,
 * because the projection already conditions on this innings'
 * observed scoring. Consequences, all intended: at 0/0 the
 * value is 49–50 across formats (no hard-coded 50 and no clamp
 * needed); it rises with runs, falls with wickets, and the
 * projection converges to the current score as balls run out.
 *
 * Completed innings (overs exhausted or all out) follow the
 * specified edge rule instead: evaluate at the ACTUAL final
 * total — batting win% = 100 − chaseWinPct(target = total + 1
 * at chase start). That is exactly the defending team's number
 * the chase model shows when innings 2 begins, so the two
 * models agree at the innings break by construction (the
 * continuity property). It inherits the chase model's known
 * break behaviour (~50 for any total, the price of the
 * match-anchored philosophy): the innings-1 figure is a live
 * in-innings estimate, and at the break the display hands over
 * to the chase model, whose start value this is.
 *
 * Null cases, matching shipped decisions: matches longer than
 * 50 overs (the resource table's frame, Bug Hunt 4), Super
 * Over innings (the integration layer flags them; a 6-ball
 * shootout is decided by the chase model's own shootout
 * anchors in innings 2, and no par projection is meaningful
 * for it here), and invalid inputs.
 */

export interface Innings1WinPredictorInput {
  /** Current first-innings score. */
  runs: number;
  /** Wickets lost so far (0..maxWickets). */
  wicketsLost: number;
  /** Legal balls bowled so far in the innings. */
  ballsBowled: number;
  /** The innings length in overs (the match's full allocation). */
  totalOvers: number;
  /** Super Over innings return null (see the header note). The
   * snapshot builder knows when an innings is a Super Over;
   * the model cannot infer it from the numbers alone. */
  isSuperOver?: boolean;
  /** Bug Hunt 6 BH6-32: the match's wickets limit (players − 1).
   * The innings is complete when this many wickets have fallen,
   * which is NOT always 10 — an 8-a-side innings ends at 7. The
   * snapshot builder passes maxWicketsFor(scorecard); omitted
   * means the standard 10. */
  maxWickets?: number;
}

/** The DLS Standard Edition reference total for a 50-over
 * innings — the same G50 constant DlsEngine.calculate uses
 * (245, scaled there to ~138.7 for T20 by exactly the resource
 * ratio parForInnings applies to any length). */
const G50_RUNS = 245;

/** Innings-1 sd terms (2026-12-08 calibration): the remaining
 * innings keeps the historical 0.32 coefficient on its expected
 * additional runs; the opponent innings contributes an
 * independent spread of 0.18 × par. Combined in quadrature in
 * predictInnings1WinPct. */
const INNINGS1_SD_COEFF = 0.32;
const OPPONENT_SD_FRACTION = 0.18;

/** Full-resource par for an innings of `totalBalls` balls:
 * G50 scaled by the resource table's full-allocation share,
 * rounded to 1 decimal as DlsEngine rounds its G50. */
function parForInnings(totalBalls: number): number {
  return Number(((G50_RUNS * resourcePct(totalBalls, 0)) / 100).toFixed(1));
}

interface Innings1State {
  runs: number;
  wicketsLost: number;
  ballsBowled: number;
  ballsLeft: number;
  totalBalls: number;
  parFull: number;
  completed: boolean;
  /** The match's wickets limit (BH6-32); 10 for a standard match. */
  maxWickets: number;
}

/** Shared input resolution for the innings-1 model: validates
 * and normalises, or returns null when the inputs cannot
 * support an estimate (non-finite or negative state, no balls
 * in the innings, an allocation beyond the resource table's
 * 50-over frame, or a Super Over). */
function resolveInnings1(input: Innings1WinPredictorInput): Innings1State | null {
  const { runs, wicketsLost, ballsBowled, totalOvers } = input;
  if (
    !Number.isFinite(runs) ||
    !Number.isFinite(wicketsLost) ||
    !Number.isFinite(ballsBowled) ||
    !Number.isFinite(totalOvers) ||
    runs < 0 ||
    ballsBowled < 0 ||
    totalOvers <= 0
  ) {
    return null;
  }
  // BH6-32: the wickets limit is the match's own (players − 1),
  // not a hardcoded 10 — an 8-a-side side is all out at 7, and a
  // 12-a-side side at 10 down still has a wicket in hand.
  const maxWickets =
    input.maxWickets != null && Number.isFinite(input.maxWickets)
      ? Math.max(1, Math.floor(input.maxWickets))
      : 10;
  const wkts = Math.floor(wicketsLost);
  if (wkts < 0 || wkts > maxWickets) return null;
  if (input.isSuperOver) return null;

  const totalBalls = Math.round(totalOvers * 6);
  if (totalBalls <= 0 || totalBalls > MAX_RESOURCE_BALLS) return null;

  const bowled = Math.floor(ballsBowled);
  const ballsLeft = Math.max(0, totalBalls - bowled);
  return {
    runs,
    wicketsLost: wkts,
    ballsBowled: bowled,
    ballsLeft,
    totalBalls,
    parFull: parForInnings(totalBalls),
    completed: ballsLeft <= 0 || wkts >= maxWickets,
    maxWickets,
  };
}

/** The DLS-style projected final total for a live innings-1
 * state: current runs plus the par-scaled value of the
 * resources remaining. A completed innings projects to its
 * actual total. Null under the same conditions as
 * predictInnings1WinPct. */
export function projectInnings1FinalTotal(
  input: Innings1WinPredictorInput,
): number | null {
  const s = resolveInnings1(input);
  if (s == null) return null;
  if (s.completed) return s.runs;
  const resourceAtStart = resourcePct(s.totalBalls, 0);
  if (resourceAtStart <= 0) return null;
  return (
    s.runs +
    (s.parFull * resourcePct(s.ballsLeft, scaledWicketsLost(s.wicketsLost, s.maxWickets))) / resourceAtStart
  );
}

/** The BATTING team's win percentage (2..98) during innings 1,
 * or null when no estimate should be shown. See the section
 * header for the model and its one documented deviation. */
export function predictInnings1WinPct(
  input: Innings1WinPredictorInput,
): number | null {
  const s = resolveInnings1(input);
  if (s == null) return null;

  if (s.completed) {
    // Edge rule: the actual final total, evaluated exactly as
    // the chase model will see it when innings 2 begins — the
    // defending team's share of that number. This is the
    // continuity anchor between the two models.
    const chaseAtStart = predictChaseWinPct({
      runsNeeded: s.runs + 1,
      ballsLeft: s.totalBalls,
      ballsBowled: 0,
      wicketsLeft: s.maxWickets,
      totalOvers: input.totalOvers,
      target: s.runs + 1,
      wicketsLost: 0,
      maxWickets: s.maxWickets,
    });
    return chaseAtStart == null ? null : 100 - chaseAtStart;
  }

  // Live state: the projection against par, with the remaining
  // innings' spread and the opponent innings' spread combined
  // in quadrature (see the header note for the calibration
  // evidence). NOT routed through predictChaseWinPct any more:
  // its terminal rule (target reached → 98) is meaningless
  // before the opponent has batted.
  const resourceAtStart = resourcePct(s.totalBalls, 0);
  if (resourceAtStart <= 0) return null;
  const expectedAdditional =
    (s.parFull * resourcePct(s.ballsLeft, scaledWicketsLost(s.wicketsLost, s.maxWickets))) / resourceAtStart;
  const projected = s.runs + expectedAdditional;
  const sdRemaining = Math.max(6, INNINGS1_SD_COEFF * expectedAdditional);
  const sdOpponent = OPPONENT_SD_FRACTION * s.parFull;
  const sd = Math.sqrt(sdRemaining * sdRemaining + sdOpponent * sdOpponent);
  const margin = projected - s.parFull - 0.5;
  const pct = Math.round(normalCdf(margin / sd) * 100);
  return Math.max(2, Math.min(98, pct));
}
