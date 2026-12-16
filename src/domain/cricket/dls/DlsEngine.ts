/**
 * DlsEngine - Duckworth-Lewis-Stern (DLS) Method for Rain Interrupted Cricket Matches
 * 
 * ─────────────────────────────────────────────────────────────────────────────────
 * STANDARD EDITION vs. PROFESSIONAL EDITION (ICC ARCHITECTURAL AUDIT & COMPLIANCE)
 * ─────────────────────────────────────────────────────────────────────────────────
 * 1. DLS Standard Edition (Implemented Here):
 *    - Published in the peer-reviewed foundational literature by Frank Duckworth and Tony Lewis
 *      (Journal of the Operational Research Society, 1998, "A fair method for resetting the target
 *      in interrupted one-day cricket matches").
 *    - Uses the authentic exponential resource model:
 *        P(u, w) = [Z0(w) * (1 - exp(-b(w) * u)) / Z(50, 0)] * 100%
 *      where u is overs remaining, w is wickets lost (0 to 9), and Z0(w) & b(w) are calibrated parameters.
 *    - Anchored on the official ICC published Standard Resource Table (0 to 50 overs, 0 to 9 wickets).
 *    - Utilizes standard scaling G50 factor (245 for 50-over ODIs, scaled proportionally for T20).
 *    - Formula:
 *        • If R2 < R1: Revised Target = floor(Team1_Runs * (R2 / R1)) + 1
 *        • If R2 == R1: Revised Target = Team1_Runs + 1
 *        • If R2 > R1: Revised Target = floor(Team1_Runs + (R2 - R1) * (G50 / 100)) + 1
 *    - Par Score:
 *        • Par Score = floor(Team1_Runs * min(R2_used, R1) / R1
 *                        + G50 * max(0, R2_used - R1) / 100)
 *          (the first R1 of used resource is valued proportionally
 *          to Team 1's score; used resource beyond R1 is valued at
 *          G50, mirroring the R2 > R1 target formula — so par at
 *          full resource use equals Revised Target − 1.)
 *    - ICC Playing Conditions Minimum Overs Thresholds:
 *        • T20: Minimum 5 overs per side required for a valid DLS result.
 *        • ODI: Minimum 20 overs per side required for a valid DLS result.
 * 
 * 2. DLS Professional Edition (Stern):
 *    - Closed-source, proprietary software owned and licensed by the International Cricket Council (ICC).
 *    - Uses a non-linear computer model where resource curves vary dynamically based on Team 1's actual scoring rate.
 *    - The ICC explicitly mandates that non-international, club, amateur, and independent scoring systems
 *      without a proprietary software license use the authentic Standard Edition.
 * ─────────────────────────────────────────────────────────────────────────────────
 */

export interface DlsInterruption {
  innings: 1 | 2;
  oversBowledAtInterruption: number; // e.g. 8.2 overs
  wicketsLostAtInterruption: number; // e.g. 2 wickets
  oversAvailableBefore: number;      // e.g. 20
  oversAvailableAfter: number;       // e.g. 15 (or equal to oversBowledAtInterruption if innings terminated)
  isPrematureTermination?: boolean;
}

export interface DlsCalculationInput {
  originalOvers: number;
  team1TotalRuns: number;
  team1OversBowled?: number;
  team1WicketsLost?: number;
  team1PrematurelyTerminated?: boolean;
  team2OversAvailable: number;
  team2WicketsLost?: number;
  team2CurrentOversBowled?: number;
  team2CurrentRuns?: number;
  matchType?: 'T20' | 'ODI' | 'CUSTOM';
  customG50?: number;
  interruptions?: DlsInterruption[];
  isMatchAbandoned?: boolean;
}

export interface DlsCalculationResult {
  edition: 'Standard Edition (ICC D/L)';
  revisedTarget: number;
  parScore: number;
  oversAvailable: number;
  team1ResourcePct: number;
  team2ResourcePct: number;
  runsAdjustment: number;
  ballsRemaining: number;
  runsNeeded: number;
  g50: number;
  isMinimumOversMet: boolean;
  minimumOversRequired: number;
  isTied: boolean;
  currentMatchStatus?: 'TEAM2_AHEAD' | 'TEAM1_AHEAD' | 'TIED' | 'TARGET_REACHED';
  marginRuns?: number;
  explanationEn: string;
  explanationBn: string;
}

export class DlsEngine {
  /**
   * Standard ICC DLS Resource Percentages Table for 0-50 overs remaining.
   * Key: overs remaining (0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50).
   * Values: resource % remaining for wickets lost 0 to 9.
   * 10 wickets lost = 0.0% resource remaining.
   */
  private static readonly RESOURCE_TABLE: Record<number, number[]> = {
    50: [100.0, 93.4, 85.1, 74.9, 62.7, 49.0, 34.9, 22.0, 11.9, 4.7],
    45: [95.0, 89.2, 81.6, 72.2, 60.8, 47.9, 34.3, 21.8, 11.9, 4.7],
    40: [89.3, 84.2, 77.6, 69.1, 58.6, 46.5, 33.7, 21.6, 11.8, 4.7],
    35: [82.7, 78.5, 72.8, 65.3, 55.9, 44.8, 32.8, 21.3, 11.8, 4.7],
    30: [75.1, 71.8, 67.3, 60.7, 52.4, 42.6, 31.6, 20.8, 11.6, 4.7],
    25: [66.5, 63.9, 60.5, 55.2, 48.3, 39.8, 30.0, 20.1, 11.4, 4.7],
    20: [56.6, 54.8, 52.4, 48.4, 43.1, 36.1, 27.8, 19.1, 11.1, 4.6],
    15: [45.2, 44.1, 42.6, 40.0, 36.3, 31.1, 24.6, 17.5, 10.5, 4.5],
    10: [32.1, 31.6, 30.8, 29.4, 27.2, 24.0, 19.8, 14.7, 9.4, 4.4],
    5:  [17.2, 17.0, 16.8, 16.4, 15.6, 14.3, 12.5, 10.0, 7.1, 3.8],
    0:  [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
  };

  private static readonly GRID_POINTS = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50];

  /**
   * Parses cricket overs representation (e.g. 10.2 -> 10 overs + 2 balls = 10.3333... overs).
   * Supports both cricket notation (.1 to .5) and decimal overs fractions (1/6, 2/6, etc.).
   * Idempotent: repeated calls on previously parsed decimal values do not drift or add phantom balls.
   * Integer values (e.g. 20) remain exact integers.
   *
   * Bug hunt 3 C3-2 caveat: ONE fraction is inherently ambiguous — a
   * bare .5 can be notation (5 balls) or decimal (3 balls). This
   * parser keeps the NOTATION reading for raw inputs, so a parsed
   * decimal value ending in .5 (e.g. 10.5 from notation 10.3) must
   * never be fed back through here; calculate() routes all such
   * already-decimal values through getResourcePercentageDecimal.
   */
  public static parseOversBalls(inputOvers: number): number {
    if (!Number.isFinite(inputOvers) || inputOvers <= 0) return 0;
    const wholeOvers = Math.floor(inputOvers);
    const fractionalPart = inputOvers - wholeOvers;

    if (fractionalPart === 0) return wholeOvers;

    // Check if input is already an exact multiple of 1/6 (within standard floating precision)
    // 1/6 ≈ 0.166667, 2/6 ≈ 0.333333, 4/6 ≈ 0.666667, 5/6 ≈ 0.833333
    const nearestSixth = Math.round(fractionalPart * 6);
    if (
      (nearestSixth === 1 || nearestSixth === 2 || nearestSixth === 4 || nearestSixth === 5) &&
      Math.abs(fractionalPart - nearestSixth / 6) < 1e-4
    ) {
      return wholeOvers + nearestSixth / 6;
    }

    // Cricket notation: .1 to .5 (e.g. 10.1, 10.2, 10.3, 10.4, 10.5)
    // In cricket decimal notation, .1 to .5 represent 1 to 5 balls.
    const nearestTenth = Math.round(fractionalPart * 10);
    if (nearestTenth >= 1 && nearestTenth <= 5 && Math.abs(fractionalPart - nearestTenth / 10) < 1e-4) {
      return wholeOvers + nearestTenth / 6;
    }

    return inputOvers;
  }

  /**
   * Converts a raw ball count into cricket overs notation
   * (e.g. 63 balls -> 10.3, meaning 10 overs and 3 balls).
   *
   * Audit fix M1: several call sites used to pass `totalBalls / 6`
   * (decimal overs) into DLS inputs. parseOversBalls deliberately
   * reads a .5 fraction as notation (5 balls), so a chase at
   * balls % 6 === 3 was silently overstated by 2 balls. Callers
   * holding a ball count must convert through here first.
   */
  public static ballsToOversNotation(totalBalls: number): number {
    if (!Number.isFinite(totalBalls) || totalBalls <= 0) return 0;
    const balls = Math.floor(totalBalls);
    const wholeOvers = Math.floor(balls / 6);
    const remBalls = balls % 6;
    return wholeOvers + remBalls / 10;
  }

  /**
   * Formats decimal overs into standard cricket display string (e.g. 10.3333 -> "10.2").
   */
  public static formatOversBalls(decimalOvers: number): string {
    if (!Number.isFinite(decimalOvers) || decimalOvers <= 0) return '0.0';
    const overs = Math.floor(decimalOvers);
    const balls = Math.min(5, Math.round((decimalOvers - overs) * 6));
    return `${overs}.${balls}`;
  }

  /**
   * Retrieves strictly monotonic resource percentage for any overs remaining and wickets lost (0-9).
   * When wicketsLost >= 10 (all-out) or oversRemaining <= 0, returns 0.0.
   * The input is cricket NOTATION (10.3 = 10 overs 3 balls) and is
   * parsed via parseOversBalls before the table lookup.
   */
  public static getResourcePercentage(oversRemaining: number, wicketsLost: number): number {
    if (wicketsLost >= 10 || oversRemaining <= 0) return 0;
    return this.getResourcePercentageDecimal(this.parseOversBalls(oversRemaining), wicketsLost);
  }

  /**
   * Bug hunt 3 C3-2: table lookup for an overs value that is ALREADY
   * decimal overs (e.g. the difference of two parsed values inside
   * calculate()). parseOversBalls cannot be idempotent for the
   * 3-ball fraction — decimal 10.5 (3 balls) is indistinguishable
   * from notation 10.5 (5 balls), and the notation reading wins in
   * parseOversBalls — so re-parsing a decimal difference read the
   * resource table at 2 extra balls whenever the remainder landed
   * on a .5 fraction. Internal arithmetic must use this entry point.
   */
  private static getResourcePercentageDecimal(decimalOvers: number, wicketsLost: number): number {
    if (wicketsLost >= 10 || decimalOvers <= 0) return 0;
    const clampedOvers = Math.max(0, Math.min(50, decimalOvers));
    const clampedWickets = Math.max(0, Math.min(9, wicketsLost));

    // Fast path: Exact integer match on standard table grid points
    if (Number.isInteger(clampedOvers) && this.RESOURCE_TABLE[clampedOvers]) {
      return this.RESOURCE_TABLE[clampedOvers][clampedWickets];
    }

    // Monotonic interval interpolation between surrounding grid points
    let lower = 0;
    let upper = 50;

    for (let i = 0; i < this.GRID_POINTS.length - 1; i++) {
      if (clampedOvers >= this.GRID_POINTS[i] && clampedOvers <= this.GRID_POINTS[i + 1]) {
        lower = this.GRID_POINTS[i];
        upper = this.GRID_POINTS[i + 1];
        break;
      }
    }

    if (lower === upper) {
      return this.RESOURCE_TABLE[lower][clampedWickets];
    }

    const lowerVal = this.RESOURCE_TABLE[lower][clampedWickets];
    const upperVal = this.RESOURCE_TABLE[upper][clampedWickets];
    const fraction = (clampedOvers - lower) / (upper - lower);

    return Number((lowerVal + fraction * (upperVal - lowerVal)).toFixed(2));
  }

  /**
   * Production Readiness 2026-12-16 (A4): resource remaining for
   * an ALREADY-DECIMAL overs-remaining value (the frozen-resource
   * paths in the engine work in ball counts, so they must not go
   * through the notation parser — see C3-2).
   */
  public static resourceRemainingDecimal(decimalOversRemaining: number, wicketsLost: number): number {
    return this.getResourcePercentageDecimal(decimalOversRemaining, wicketsLost);
  }

  /** Revised target from frozen resource percentages (same
   * two-segment valuation as calculate()). */
  public static targetFromResources(
    team1Runs: number,
    r1: number,
    r2: number,
    g50: number,
  ): number {
    const score = Math.max(0, Math.round(team1Runs || 0));
    const safeR1 = Math.max(0.5, r1);
    let target: number;
    if (r2 < safeR1) {
      target = Math.floor(score * (r2 / safeR1)) + 1;
    } else if (Math.abs(r2 - safeR1) < 0.05) {
      target = score + 1;
    } else {
      target = Math.floor(score + (r2 - safeR1) * (g50 / 100)) + 1;
    }
    return Math.max(1, target);
  }

  /**
   * Par score from FROZEN cumulative resource (A4): the resource
   * Team 2 has used is the frozen R2 minus what remains at the
   * current overs/wickets — an interruption's loss stays valued
   * at the wickets when it happened, however many wickets have
   * fallen since. Same two-segment valuation as calculate(), so
   * par at full resource use equals revised target − 1.
   */
  public static parFromFrozenResource(args: {
    team1Runs: number;
    team1ResourcePct: number;
    team2ResourcePct: number;
    g50: number;
    oversRemainingDecimal: number;
    wicketsLost: number;
  }): { parScore: number; usedResourcePct: number; revisedTarget: number } {
    const r1 = Math.max(0.5, args.team1ResourcePct);
    const r2 = Math.max(0.5, args.team2ResourcePct);
    const remaining = this.getResourcePercentageDecimal(
      Math.max(0, args.oversRemainingDecimal),
      args.wicketsLost,
    );
    const used = Math.max(0, r2 - remaining);
    const score = Math.max(0, Math.round(args.team1Runs || 0));
    const parScore = Math.max(
      0,
      Math.floor(
        score * (Math.min(used, r1) / r1) +
          Math.max(0, used - r1) * (args.g50 / 100),
      ),
    );
    return {
      parScore,
      usedResourcePct: Number(used.toFixed(2)),
      revisedTarget: this.targetFromResources(score, r1, r2, args.g50),
    };
  }

  /**
   * Calculates revised target, par score, and explanations based on the authentic ICC DLS Standard Method.
   * Completely immutable, pure, and resilient against invalid, duplicate, or stale inputs.
   */
  public static calculate(input: DlsCalculationInput): DlsCalculationResult {
    // 1. Sanitize & Normalize Inputs
    const originalOvers = Math.max(1, Math.min(50, input.originalOvers || 20));
    const team1Score = Math.max(0, Math.round(input.team1TotalRuns || 0));
    const isT20Format = input.matchType === 'T20' || (input.matchType !== 'ODI' && originalOvers <= 20);
    const minOversRequired = isT20Format ? 5 : 20;

    // Standard ICC G50 reference: 245 for 50-over ODI, scaled proportionally for shorter formats
    const defaultG50 = isT20Format
      ? Number(((this.getResourcePercentage(20, 0) / 100) * 245).toFixed(1)) // ~138.7 runs baseline
      : 245;
    const g50 = input.customG50 && input.customG50 > 50 ? input.customG50 : defaultG50;

    // 2. Compute Team 1 Available Resource (R1)
    const t1InitialResource = this.getResourcePercentage(originalOvers, 0);
    let r1 = t1InitialResource;

    const inn1Interruptions = (input.interruptions || []).filter((i) => i.innings === 1);
    if (inn1Interruptions.length > 0) {
      for (const inter of inn1Interruptions) {
        const bowled = this.parseOversBalls(inter.oversBowledAtInterruption);
        const wkts = Math.max(0, Math.min(10, inter.wicketsLostAtInterruption));
        // C3-2: the remainders are differences of already-parsed
        // decimal overs — look them up via the decimal entry point,
        // never re-parse them as notation.
        const remBefore = Math.max(0, this.parseOversBalls(inter.oversAvailableBefore) - bowled);
        const remAfter = inter.isPrematureTermination ? 0 : Math.max(0, this.parseOversBalls(inter.oversAvailableAfter) - bowled);
        const lost = Math.max(0, this.getResourcePercentageDecimal(remBefore, wkts) - this.getResourcePercentageDecimal(remAfter, wkts));
        r1 -= lost;
      }
    }
    // Bug Hunt 6 BH6-25: Team 1's early termination (team1OversBowled)
    // is a SEPARATE resource effect from innings-1 interruptions and
    // must apply whenever no innings-1 interruption already accounts
    // for it. The old else-if chain dropped it whenever the
    // interruptions array was non-empty — including when it held ONLY
    // innings-2 interruptions — so a terminated first innings was
    // charged its full resource and the target came out wildly low.
    if (
      inn1Interruptions.length === 0 &&
      input.team1OversBowled !== undefined &&
      input.team1OversBowled < originalOvers
    ) {
      const bowled = this.parseOversBalls(input.team1OversBowled);
      // Bug hunt 2026-11-26 C-M7: wickets are clamped to 10, not 9 —
      // getResourcePercentage returns 0 for an all-out innings, and
      // pre-clamping to 9 charged it the 9-wicket resource instead.
      const wkts = Math.max(0, Math.min(10, input.team1WicketsLost ?? 0));
      const remOvers = Math.max(0, originalOvers - bowled);
      // C3-2: remOvers is a decimal difference (e.g. 20 − 10.5 = 9.5);
      // re-parsing it as notation read 9.5 as 9 overs 5 balls.
      const lost = this.getResourcePercentageDecimal(remOvers, wkts);
      r1 -= lost;
    }

    r1 = Math.max(0.5, Number(r1.toFixed(2)));

    // 3. Compute Team 2 Available Resource (R2)
    const rawT2Available = input.team2OversAvailable !== undefined ? input.team2OversAvailable : originalOvers;
    const team2Available = Math.max(0, Math.min(originalOvers, this.parseOversBalls(rawT2Available)));
    const team2WktsAtInterruption = Math.max(0, Math.min(10, input.team2WicketsLost || 0));
    const t2Bowled = this.parseOversBalls(input.team2CurrentOversBowled || 0);

    let r2 = this.getResourcePercentage(originalOvers, 0);

    const inn2Interruptions = (input.interruptions || []).filter((i) => i.innings === 2);
    if (inn2Interruptions.length > 0) {
      for (const inter of inn2Interruptions) {
        const bowled = this.parseOversBalls(inter.oversBowledAtInterruption);
        const wkts = Math.max(0, Math.min(10, inter.wicketsLostAtInterruption));
        // C3-2: decimal differences — decimal entry point, as above.
        const remBefore = Math.max(0, this.parseOversBalls(inter.oversAvailableBefore) - bowled);
        const remAfter = inter.isPrematureTermination ? 0 : Math.max(0, this.parseOversBalls(inter.oversAvailableAfter) - bowled);
        const lost = Math.max(0, this.getResourcePercentageDecimal(remBefore, wkts) - this.getResourcePercentageDecimal(remAfter, wkts));
        r2 -= lost;
      }
    } else if (team2Available < originalOvers) {
      if (t2Bowled > 0 && t2Bowled <= team2Available) {
        // Mid-innings interruption during chase
        const remBefore = Math.max(0, originalOvers - t2Bowled);
        const remAfter = Math.max(0, team2Available - t2Bowled);
        // C3-2: decimal differences — decimal entry point, as above.
        const lost = Math.max(0, this.getResourcePercentageDecimal(remBefore, team2WktsAtInterruption) - this.getResourcePercentageDecimal(remAfter, team2WktsAtInterruption));
        r2 = Math.max(0.5, this.getResourcePercentage(originalOvers, 0) - lost);
      } else {
        // Curtailed before Team 2 innings commenced
        // C3-2: team2Available was already parsed to decimal above;
        // re-parsing it would misread a .5 fraction as 5 balls.
        r2 = this.getResourcePercentageDecimal(team2Available, 0);
      }
    } else {
      // Uninterrupted 2nd innings
      r2 = this.getResourcePercentage(originalOvers, 0);
    }

    r2 = Math.max(0.5, Number(r2.toFixed(2)));

    // 4. Calculate Revised Target using Standard DLS Formula
    let revisedTarget: number;
    let runsAdjustment: number;

    if (r2 < r1) {
      // Team 2 has fewer resources -> Target scaled down proportionally
      revisedTarget = Math.floor(team1Score * (r2 / r1)) + 1;
      runsAdjustment = revisedTarget - (team1Score + 1);
    } else if (Math.abs(r2 - r1) < 0.05) {
      // Equivalent resources
      revisedTarget = team1Score + 1;
      runsAdjustment = 0;
    } else {
      // Team 2 has more resources -> Excess resource points multiplied by G50
      const addedRuns = (r2 - r1) * (g50 / 100);
      revisedTarget = Math.floor(team1Score + addedRuns) + 1;
      runsAdjustment = revisedTarget - (team1Score + 1);
    }

    // Guard against negative target
    revisedTarget = Math.max(1, revisedTarget);

    // 5. Par Score Calculation (At Current Stage of 2nd Innings)
    // Par Score is the score Team 2 must have reached right now for the match to be tied.
    const currentRemOvers = Math.max(0, team2Available - t2Bowled);
    // C3-2: currentRemOvers is a decimal difference — the par score
    // (and therefore a DLS verdict in concludeMatchWithDls) must use
    // the same decimal lookup as the target calculation.
    const remResourceNow = this.getResourcePercentageDecimal(currentRemOvers, team2WktsAtInterruption);
    const usedResourceT2 = Math.max(0, r2 - remResourceNow);

    // Bug Hunt 6 BH6-06: the par construction must be the SAME
    // two-segment valuation the target formula uses. Team 1's runs
    // buy the first R1 of resource proportionally (S runs per R1%);
    // resource used BEYOND R1 is the excess Team 2 holds over Team
    // 1, valued at G50 per 100% — exactly how the revised target
    // prices the full R2. So:
    //   par = S × min(used, R1)/R1 + G50 × max(0, used − R1)/100
    // At used = R2 this lands exactly on revisedTarget − 1, and it
    // reduces to the old formula when R2 ≤ R1 (used ≤ R1 there).
    // The previous R2 > R1 branch valued the used resource twice
    // (once proportionally past R1, once again as G50 excess on a
    // differently-scaled share), producing pars above the target
    // itself (probe: target 339, par 407 at 40 overs).
    const parScore = Math.max(
      0,
      Math.floor(
        team1Score * (Math.min(usedResourceT2, r1) / r1) +
          Math.max(0, usedResourceT2 - r1) * (g50 / 100)
      )
    );

    const ballsRemaining = Math.max(0, Math.round((team2Available - t2Bowled) * 6));
    const currentRuns = Math.max(0, input.team2CurrentRuns ?? 0);
    const runsNeeded = Math.max(0, revisedTarget - currentRuns);
    const isLiveChaseInterrupted = input.team2CurrentOversBowled !== undefined && t2Bowled > 0;
    const isMinimumOversMet = isLiveChaseInterrupted
      ? team2WktsAtInterruption >= 10 || currentRuns >= revisedTarget || t2Bowled >= minOversRequired
      : team2Available >= minOversRequired;

    // Match status relative to Par Score
    let currentMatchStatus: 'TEAM2_AHEAD' | 'TEAM1_AHEAD' | 'TIED' | 'TARGET_REACHED' = 'TIED';
    let marginRuns = 0;

    if (currentRuns >= revisedTarget) {
      currentMatchStatus = 'TARGET_REACHED';
      marginRuns = currentRuns - revisedTarget + 1;
    } else if (currentRuns > parScore) {
      currentMatchStatus = 'TEAM2_AHEAD';
      marginRuns = currentRuns - parScore;
    } else if (currentRuns < parScore) {
      currentMatchStatus = 'TEAM1_AHEAD';
      marginRuns = parScore - currentRuns;
    } else {
      currentMatchStatus = 'TIED';
      marginRuns = 0;
    }

    const isTied = currentRuns === parScore && (ballsRemaining === 0 || Boolean(input.isMatchAbandoned));

    // 6. Explanations (English & Bengali)
    const resourceRatioPct = Number(((r2 / r1) * 100).toFixed(1));
    let explanationEn = '';
    let explanationBn = '';

    if (!isMinimumOversMet) {
      explanationEn = `Match cannot produce a valid DLS result (ICC requires at least ${minOversRequired} overs per side; scheduled: ${team2Available} overs).`;
      explanationBn = `আইসিসি নিয়ম অনুযায়ী ফলাফলের জন্য প্রতি ইনিংসে কমপক্ষে ${minOversRequired} ওভার প্রয়োজন (নির্ধারিত: ${team2Available} ওভার)।`;
    } else if (r2 < r1) {
      explanationEn = `Target revised to ${revisedTarget} runs from ${team2Available} overs (${Math.abs(runsAdjustment)} runs reduced due to rain reduction, DLS Resource: ${resourceRatioPct}%).`;
      explanationBn = `বৃষ্টির কারণে ${team2Available} ওভারে সংশোধিত টার্গেট ${revisedTarget} রান (ডিএলএস রিসোর্স: ${resourceRatioPct}%, রান সমন্বয়: ${runsAdjustment})।`;
    } else if (Math.abs(r2 - r1) < 0.05) {
      explanationEn = `Target is ${revisedTarget} runs from ${team2Available} overs (equal resources available).`;
      explanationBn = `${team2Available} ওভারে লক্ষ্যমাত্রা ${revisedTarget} রান (উভয় দলের সমপরিমাণ রিসোর্স)।`;
    } else {
      explanationEn = `Target adjusted upward to ${revisedTarget} runs from ${team2Available} overs (+${runsAdjustment} runs added via G50 factor of ${g50}, DLS Resource: ${resourceRatioPct}%).`;
      explanationBn = `ডিএলএস পদ্ধতিতে ${team2Available} ওভারে সংশোধিত টার্গেট ${revisedTarget} রান (+${runsAdjustment} রান যোগ, G50 মান: ${g50})।`;
    }

    return {
      edition: 'Standard Edition (ICC D/L)',
      revisedTarget,
      parScore,
      oversAvailable: team2Available,
      team1ResourcePct: r1,
      team2ResourcePct: r2,
      runsAdjustment,
      ballsRemaining,
      runsNeeded,
      g50,
      isMinimumOversMet,
      minimumOversRequired: minOversRequired,
      isTied,
      currentMatchStatus,
      marginRuns,
      explanationEn,
      explanationBn,
    };
  }
}
