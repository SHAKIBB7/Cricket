import { describe, it, expect } from 'vitest';
import { ManOfTheMatchEngine } from '../domain/cricket/analytics/ManOfTheMatchEngine';
import { InningsData, Player, Bowler, MatchScorecard } from '../domain/cricket/types';

/**
 * Regression: HUNGRY XL vs PALASH (real match shape, 10 overs).
 *
 * Wave P (audit #28): this file used to be a console.log diagnostic
 * with ZERO assertions — it passed even if the MoM engine picked
 * the wrong player. It now pins the cricket-correct outcome:
 *
 *   TAIMUR (HUNGRY XL, winners) — 73* off 27 (SR 270, 47% of the
 *   team's 155) setting the target, PLUS 2-0-15-0 with the ball —
 *   the most economical spell of the match (7.50 RPO against a par
 *   of ~11.7) while defending. That all-round, winning-side
 *   performance beats MAMUN's 61* off 25 and ALAMIN's 75* off 35,
 *   both made in PALASH's losing chase (they fell 19 short).
 */
describe('Regression: HUNGRY XL vs PALASH', () => {
  it('awards MoM to TAIMUR for the decisive all-round performance', () => {
    // Innings 1: HUNGRY XL batting, PALASH bowling
    const inn1: InningsData = {
      inningsNumber: 1,
      team: 'HUNGRY XL',
      bowlingTeam: 'PALASH',
      totalRuns: 155,
      totalWickets: 2,
      totalBalls: 60,
      oversString: '10.0',
      wideRuns: 1,
      nbRuns: 0,
      byeRuns: 0,
      lbRuns: 0,
      penaltyRuns: 0,
      penaltyRunsAgainst: 0,
      players: [
        {
          id: 'h_riyad',
          name: 'RIYAD',
          battingHand: 'Right-hand Batsman',
          battingPosition: '1',
          runs: 37,
          balls: 13,
          fours: 4,
          sixes: 3,
          dotBalls: 2,
          ballLog: [],
          bowlersFaced: {},
          runsVsBowler: {},
          isDismissed: true,
        },
        {
          id: 'h_taimur',
          name: 'TAIMUR',
          battingHand: 'Right-hand Batsman',
          battingPosition: '2',
          runs: 73,
          balls: 27,
          fours: 6,
          sixes: 6,
          dotBalls: 4,
          ballLog: [],
          bowlersFaced: {},
          runsVsBowler: {},
          isDismissed: false,
        },
        {
          id: 'h_soykot',
          name: 'SOYKOT',
          battingHand: 'Right-hand Batsman',
          battingPosition: '3',
          runs: 31,
          balls: 17,
          fours: 3,
          sixes: 2,
          dotBalls: 3,
          ballLog: [],
          bowlersFaced: {},
          runsVsBowler: {},
          isDismissed: true,
        },
        {
          id: 'h_ratul',
          name: 'RATUL',
          battingHand: 'Right-hand Batsman',
          battingPosition: '4',
          runs: 13,
          balls: 4,
          fours: 1,
          sixes: 1,
          dotBalls: 0,
          ballLog: [],
          bowlersFaced: {},
          runsVsBowler: {},
          isDismissed: false,
        },
      ],
      bowlers: [
        {
          id: 'p_alamin',
          name: 'ALAMIN',
          ballsBowled: 12,
          maidens: 0,
          runs: 20,
          wickets: 0,
          overHistory: [],
        },
        {
          id: 'p_yasin',
          name: 'YASIN',
          ballsBowled: 12,
          maidens: 0,
          runs: 35,
          wickets: 1,
          overHistory: [],
        },
        {
          id: 'p_pronoy',
          name: 'PRONOY',
          ballsBowled: 12,
          maidens: 0,
          runs: 29,
          wickets: 0,
          overHistory: [],
        },
        {
          id: 'p_emdat',
          name: 'EMDAT',
          ballsBowled: 12,
          maidens: 0,
          runs: 28,
          wickets: 1,
          overHistory: [],
        },
        {
          id: 'p_dino',
          name: 'DINO',
          ballsBowled: 6,
          maidens: 0,
          runs: 18,
          wickets: 0,
          overHistory: [],
        },
        {
          id: 'p_fahad',
          name: 'FAHAD',
          ballsBowled: 6,
          maidens: 0,
          runs: 25,
          wickets: 0,
          overHistory: [],
        },
      ],
      fallOfWickets: [],
      pastPartnerships: [],
      currentPartnership: { batter1: '', batter2: '', runs: 0, balls: 0 },
      thisOverLog: [],
      strikerIdx: 0,
      nonStrikerIdx: 1,
      currentBowlerIdx: 0,
      nextPlayerIdx: 4,
      lastCompletedOverBowlerIdx: -1,
      isOverComplete: true,
      isFreeHit: false,
    };

    // Innings 2: PALASH batting, HUNGRY XL bowling
    const inn2: InningsData = {
      inningsNumber: 2,
      team: 'PALASH',
      bowlingTeam: 'HUNGRY XL',
      totalRuns: 136,
      totalWickets: 0,
      totalBalls: 60,
      oversString: '10.0',
      wideRuns: 0,
      nbRuns: 0,
      byeRuns: 0,
      lbRuns: 0,
      penaltyRuns: 0,
      penaltyRunsAgainst: 0,
      players: [
        {
          id: 'p_alamin',
          name: 'ALAMIN',
          battingHand: 'Right-hand Batsman',
          battingPosition: '1',
          runs: 75,
          balls: 35,
          fours: 8,
          sixes: 4,
          dotBalls: 5,
          ballLog: [],
          bowlersFaced: {},
          runsVsBowler: {},
          isDismissed: false,
        },
        {
          id: 'p_mamun',
          name: 'MAMUN',
          battingHand: 'Right-hand Batsman',
          battingPosition: '2',
          runs: 61,
          balls: 25,
          fours: 6,
          sixes: 4,
          dotBalls: 3,
          ballLog: [],
          bowlersFaced: {},
          runsVsBowler: {},
          isDismissed: false,
        },
      ],
      bowlers: [
        {
          id: 'h_chhium',
          name: 'CHHIUM',
          ballsBowled: 12,
          maidens: 0,
          runs: 30,
          wickets: 0,
          overHistory: [],
        },
        {
          id: 'h_riyad',
          name: 'RIYAD',
          ballsBowled: 12,
          maidens: 0,
          runs: 18,
          wickets: 0,
          overHistory: [],
        },
        {
          id: 'h_taimur',
          name: 'TAIMUR',
          ballsBowled: 12,
          maidens: 0,
          runs: 15,
          wickets: 0,
          overHistory: [],
        },
        {
          id: 'h_ratul',
          name: 'RATUL',
          ballsBowled: 12,
          maidens: 0,
          runs: 39,
          wickets: 0,
          overHistory: [],
        },
        {
          id: 'h_nayem',
          name: 'Nayem',
          ballsBowled: 6,
          maidens: 0,
          runs: 12,
          wickets: 0,
          overHistory: [],
        },
        {
          id: 'h_nobikul',
          name: 'NOBIKUL',
          ballsBowled: 6,
          maidens: 0,
          runs: 22,
          wickets: 0,
          overHistory: [],
        },
      ],
      fallOfWickets: [],
      pastPartnerships: [],
      currentPartnership: { batter1: '', batter2: '', runs: 0, balls: 0 },
      thisOverLog: [],
      strikerIdx: 0,
      nonStrikerIdx: 1,
      currentBowlerIdx: 0,
      nextPlayerIdx: 2,
      lastCompletedOverBowlerIdx: -1,
      isOverComplete: true,
      isFreeHit: false,
    };

    const match: MatchScorecard = {
      id: 'match_hungry_palash',
      teamA: 'HUNGRY XL',
      teamB: 'PALASH',
      tossWinner: 'HUNGRY XL',
      tossDecision: 'Batting',
      totalOvers: 10,
      status: 'COMPLETED',
      currentInnings: 2,
      targetScore: 156,
      venue: 'Ground',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      winner: 'HUNGRY XL',
      loser: 'PALASH',
      result: 'HUNGRY XL won by 19 runs',
      resultType: 'WIN',
      advancedSettings: {
        players: 11,
        noBall: true,
        noBallReball: true,
        noBallRun: 1,
        wideBall: true,
        wideReball: true,
        wideRun: 1,
        isManualLimitEnabled: false,
        manualOverLimit: 2,
      },
      firstInnings: inn1,
      secondInnings: inn2,
    };

    const res = ManOfTheMatchEngine.resolveForMatch(match);

    // The winner: TAIMUR's 73* (27b) + 0/15 (2 overs) for the
    // winning side — see the file header for why this is the
    // correct cricket outcome.
    expect(res).not.toBeNull();
    expect(res?.name).toBe('TAIMUR');
    expect(res?.team).toBe('HUNGRY XL');
    expect(res?.role).toBe('All-rounder');
    expect(res?.runs).toBe(73);
    expect(res?.balls).toBe(27);
    expect(res?.fours).toBe(6);
    expect(res?.sixes).toBe(6);
    expect(res?.wickets).toBe(0);
    expect(res?.bowlingRuns).toBe(15);
    expect(res?.ballsBowled).toBe(12);
    // MoM fix round 2 (audit 2, F4): TAIMUR's score moved 90.2 ->
    // 91.6. His is a genuine all-rounder shape (batting cameo + the
    // match's tightest wicketless spell, 0/15), and the continuous
    // share-based AR weights price that shape slightly higher than
    // the old fixed band split did. The AWARD is unchanged — he
    // remains MoM of this match (the hard anchor of both fix
    // rounds); ALAMIN/MAMUN ordering below is also unchanged.
    expect(res?.finalScore).toBeCloseTo(91.6, 1);
    expect(res?.totalPoints).toBeCloseTo(91.6, 1);
    // Both disciplines contributed — it is the all-round shape,
    // not a batting-only landslide, that wins this award.
    expect(res?.breakdown?.battingImpact).toBeGreaterThan(0);
    expect(res?.breakdown?.bowlingImpact).toBeGreaterThan(0);
    expect(res?.reason).toContain('TAIMUR');

    // Runner-up ordering — MoM fix 2026-12-07 (TAIMUR'S RULE):
    // ALAMIN (75* off 35 + a below-par wicketless spell, 0/20)
    // edges MAMUN (61* off 25, no bowling) for second. ALAMIN's
    // spell is gated to modest credit, which drops his secondary
    // discipline below the balanced all-rounder band, so his
    // weights re-concentrate on his dominant batting. Before that
    // fix this pinned MAMUN second at 85.6 (his score is now 85.0
    // after the specialist fielding-weight rebalance). TAIMUR's
    // award above is unchanged: his own wicketless spell (0/15,
    // economy 7.5 vs par ~11.7) is genuinely tight and keeps full
    // non-wicket credit under the same rule.
    // MoM fix round 2 (audit 2, F4): ALAMIN's score moved 85.2 ->
    // 88.3 under the continuous share-based AR weights — with the
    // band cliff gone, his dominant 75* keeps a smoothly larger
    // weight while his gated spell still contributes. Ordering is
    // unchanged (TAIMUR 91.6 > ALAMIN 88.3 > MAMUN).
    expect(res?.runnerUp?.playerName).toBe('ALAMIN');
    expect(res?.runnerUp?.finalScore).toBeCloseTo(88.3, 1);

    const evalResult = ManOfTheMatchEngine.evaluateMatch(match);
    const candidates = evalResult?.allCandidates ?? [];
    expect(candidates.length).toBeGreaterThanOrEqual(3);
    expect(candidates[0]?.playerName).toBe('TAIMUR');
    expect(candidates[0]?.team).toBe('HUNGRY XL');
    expect(candidates[0]?.finalScore).toBeCloseTo(91.6, 1);
    expect(candidates[1]?.playerName).toBe('ALAMIN');
    expect(candidates[1]?.stats.runs).toBe(75);
    expect(candidates[2]?.playerName).toBe('MAMUN');
    expect(candidates[2]?.stats.runs).toBe(61);
    // Strictly descending scores down the ranking.
    for (let i = 1; i < candidates.length; i++) {
      expect(candidates[i - 1].finalScore).toBeGreaterThanOrEqual(candidates[i].finalScore);
    }
  });
});
