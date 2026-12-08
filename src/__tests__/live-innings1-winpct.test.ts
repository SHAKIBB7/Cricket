/**
 * Phase 2.2 — innings-1 win probability sanity battery.
 *
 * The model (winPredictor.ts, "Innings-1 win probability"
 * section): a DLS projection of the final total against the
 * full-resource par for the match length (G50 = 245 scaled by
 * the resource table — the DlsEngine's own G50 formula), mapped
 * through the chase model's margin/sd machinery with par as
 * the environment anchor. A completed innings is evaluated at
 * its actual total via the chase model at chase start, which
 * is what makes the continuity assertions below EXACT rather
 * than approximate: both sides of the break are the same
 * evaluation by construction.
 */

import { describe, expect, it } from 'vitest';
import {
  predictChaseWinPct,
  predictInnings1WinPct,
  projectInnings1FinalTotal,
  type Innings1WinPredictorInput,
} from '../domain/live/winPredictor';

const inn1 = (over: Partial<Innings1WinPredictorInput>): number | null =>
  predictInnings1WinPct({
    runs: 0,
    wicketsLost: 0,
    ballsBowled: 0,
    totalOvers: 20,
    ...over,
  });

/** The defending team's share of the chase model at chase
 * start against `target` in a match of `totalBalls` balls —
 * the number innings 2 will open with. */
const defendingAtBreak = (target: number, totalBalls: number): number =>
  100 -
  predictChaseWinPct({
    runsNeeded: target,
    ballsLeft: totalBalls,
    ballsBowled: 0,
    wicketsLeft: 10,
    totalOvers: totalBalls / 6,
    target,
    wicketsLost: 0,
  })!;

describe('Phase 2.2 — innings-1 win probability', () => {
  it('starts at ~50 in every standard format (the chase-at-par value, not a hard-coded 50)', () => {
    // No ball bowled: the projection IS par, so the value is
    // the chase model's own at-par reading — measured 49–50
    // across formats. A ±4 band absorbs the integer rounding
    // and the 10-over game's slightly smaller sd.
    for (const totalOvers of [50, 20, 10]) {
      const v = inn1({ totalOvers })!;
      expect(v).toBeGreaterThanOrEqual(46);
      expect(v).toBeLessThanOrEqual(54);
    }
  });

  it('projects par at 0/0 and the actual total once the innings is complete', () => {
    // T20 par: 245 × R(120, 0)/100 = 245 × 56.6% ≈ 138.7 — the
    // DlsEngine's own T20 G50.
    expect(projectInnings1FinalTotal({ runs: 0, wicketsLost: 0, ballsBowled: 0, totalOvers: 20 })).toBeCloseTo(138.7, 0);
    expect(
      projectInnings1FinalTotal({ runs: 173, wicketsLost: 8, ballsBowled: 120, totalOvers: 20 }),
    ).toBe(173);
    expect(
      projectInnings1FinalTotal({ runs: 87, wicketsLost: 10, ballsBowled: 83, totalOvers: 20 }),
    ).toBe(87);
  });

  it('is continuous at the innings break — exactly, by construction', () => {
    // Completed innings, evaluated at the actual total, must
    // equal the defending share of the chase model at chase
    // start against total + 1. Tolerance 0: the completed
    // branch IS that evaluation, so any drift here means the
    // two models have come apart.
    for (const total of [120, 160, 233]) {
      const atEnd = inn1({ runs: total, wicketsLost: 7, ballsBowled: 120, totalOvers: 20 })!;
      expect(atEnd).toBe(defendingAtBreak(total + 1, 120));
    }
    // All out mid-allocation: same identity.
    const allOut = inn1({ runs: 87, wicketsLost: 10, ballsBowled: 83, totalOvers: 20 })!;
    expect(allOut).toBe(defendingAtBreak(88, 120));
  });

  it('rises with runs at a fixed point in the innings', () => {
    const base = { wicketsLost: 2, ballsBowled: 60, totalOvers: 20 };
    const v60 = inn1({ ...base, runs: 60 })!;
    const v90 = inn1({ ...base, runs: 90 })!;
    const v120 = inn1({ ...base, runs: 120 })!;
    expect(v90).toBeGreaterThan(v60);
    expect(v120).toBeGreaterThan(v90);
  });

  it('falls as wickets fall at a fixed score', () => {
    const base = { runs: 90, ballsBowled: 60, totalOvers: 20 };
    const v1 = inn1({ ...base, wicketsLost: 1 })!;
    const v4 = inn1({ ...base, wicketsLost: 4 })!;
    const v7 = inn1({ ...base, wicketsLost: 7 })!;
    expect(v4).toBeLessThan(v1);
    expect(v7).toBeLessThan(v4);
  });

  it('converges: at a fixed score the projection (and the win%) shrink as balls run out', () => {
    const mid = { runs: 90, wicketsLost: 2, ballsBowled: 60, totalOvers: 20 };
    const late = { runs: 90, wicketsLost: 2, ballsBowled: 108, totalOvers: 20 };
    const projMid = projectInnings1FinalTotal(mid)!;
    const projLate = projectInnings1FinalTotal(late)!;
    // Same 90 on the board: with 60 balls left the innings can
    // still add ~75 resource runs; with 12 left, ~17. The
    // projection closes in on the current score.
    expect(projMid - 90).toBeGreaterThan(projLate - 90);
    expect(projLate).toBeGreaterThan(90);
    expect(inn1(mid)!).toBeGreaterThan(inn1(late)!);
  });

  it('reads extreme live states extremely', () => {
    // 40/9 after 10 overs of a T20: almost no resource left in
    // hand, miles below par pace.
    expect(inn1({ runs: 40, wicketsLost: 9, ballsBowled: 60, totalOvers: 20 })!).toBeLessThanOrEqual(10);
    // 220/3 with an over to go: the projection is ~228 against
    // a par of ~139.
    expect(inn1({ runs: 220, wicketsLost: 3, ballsBowled: 114, totalOvers: 20 })!).toBeGreaterThanOrEqual(90);
  });

  it('returns null where no estimate should be shown', () => {
    // Beyond the resource table's 50-over frame (Bug Hunt 4's
    // shipped decision, chase model alike) — live or complete.
    expect(inn1({ totalOvers: 60 })).toBeNull();
    expect(inn1({ runs: 400, wicketsLost: 10, ballsBowled: 360, totalOvers: 60 })).toBeNull();
    expect(projectInnings1FinalTotal({ runs: 0, wicketsLost: 0, ballsBowled: 0, totalOvers: 60 })).toBeNull();
    // Super Over innings.
    expect(inn1({ totalOvers: 1, isSuperOver: true })).toBeNull();
    expect(inn1({ runs: 12, ballsBowled: 4, totalOvers: 1, isSuperOver: true })).toBeNull();
    // Invalid inputs.
    expect(inn1({ totalOvers: 0 })).toBeNull();
    expect(inn1({ runs: Number.NaN })).toBeNull();
    expect(inn1({ runs: -5 })).toBeNull();
    expect(inn1({ wicketsLost: 11 })).toBeNull();
  });

  it('is deterministic and does not mutate its input', () => {
    const input = Object.freeze({
      runs: 96,
      wicketsLost: 3,
      ballsBowled: 66,
      totalOvers: 20,
    });
    const a = predictInnings1WinPct(input);
    const b = predictInnings1WinPct(input);
    expect(a).not.toBeNull();
    expect(a).toBe(b);
    expect(projectInnings1FinalTotal(input)).toBe(projectInnings1FinalTotal(input));
  });
});

describe('2026-12-08 calibration — opponent variance in innings 1', () => {
  // Monte Carlo study (24k simulated matches per format, two
  // scoring environments): the old construction, which priced
  // only the remaining innings' uncertainty, wrote off
  // mid-innings collapses at 2% that empirically won ~1 in 5,
  // and slammed to a flat 98 the moment the par line was
  // crossed. The live branch now adds the opponent innings'
  // spread (0.18 × par) in quadrature. These pins hold the
  // calibrated landing spots.
  const inn1 = (runs: number, wicketsLost: number, ballsBowled: number, totalOvers = 20) =>
    predictInnings1WinPct({ runs, wicketsLost, ballsBowled, totalOvers });

  it('a mid-innings collapse is unlikely, not impossible', () => {
    // 70/6 off 12 overs in a T20: the old construction read 2.
    expect(inn1(70, 6, 72)).toBe(16);
  });

  it('crossing par mid-innings no longer slams to 98', () => {
    // 140/2 off 15 overs: past the 138.7 par with the opponent
    // still to bat — strong, not certain.
    const v = inn1(140, 2, 90);
    expect(v).toBe(93);
    expect(v).not.toBe(98);
  });

  it('strong positions are tempered toward the empirical band', () => {
    // 90/4 off 10 overs read 79 before the recalibration.
    expect(inn1(90, 4, 60)).toBe(70);
    // 160/3 off 18 stays a strong favourite.
    expect(inn1(160, 3, 108)).toBe(92);
  });

  it('the start-of-innings value is unchanged across formats', () => {
    expect(inn1(0, 0, 0, 20)).toBe(50);
    expect(inn1(0, 0, 0, 10)).toBe(49);
  });
});
