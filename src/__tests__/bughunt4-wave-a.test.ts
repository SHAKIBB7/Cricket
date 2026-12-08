/**
 * Bug Hunt 4 — Fix Wave A (domain math) regression pins.
 *
 * 1. HIGH: the five-fer key moment counted wickets the bowler is
 *    NOT credited with (run out etc.), announcing "Five wickets
 *    for X" while the bowling card said 4.
 * 2. MED: the win predictor degraded in >50-over matches (the
 *    DLS resource table clamps at 50 overs, so resource was never
 *    consumed). Scaling the balls into the 50-over frame was
 *    probed and still rose 50 → 60 for 50/0 after 10 overs of a
 *    60-over chase of 301, so live estimates now return null
 *    beyond 50 overs — the same stance dlsPar takes.
 * 3. MED: tiny targets broke the model (target 1 → null all
 *    chase; target 2 off 120 → 47%). The environment anchor is
 *    floored at 15; the calibrated battery must not move.
 * 4. MED: a wicket on a wide/no-ball counted as a legal ball in
 *    the CRR/RRR and DLS-par series (its token is a bare "W").
 *    Display tokens are unchanged; the counting derives legal
 *    balls structurally from the innings total.
 */
import { describe, expect, it } from 'vitest';
import type { Bowler, DomainEvent, InningsData, MatchScorecard, Player } from '../domain/cricket/types';
import { buildLiveSnapshot } from '../domain/live/buildLiveSnapshot';
import { predictChaseWinPct } from '../domain/live/winPredictor';
import { crrRrrSeries, dlsParSeries } from '../domain/live/chartSeries';
import { dlsParScore } from '../domain/live/dlsPar';
import type { LiveInningsSummary, LiveOverSummary } from '../domain/live/types';

/* ---------------- shared fixture helpers (live-phase2 style) ---------------- */

function player(name: string, over: Partial<Player> = {}): Player {
  return {
    id: `p-${name}`,
    name,
    battingHand: 'Right',
    runs: 0,
    balls: 0,
    fours: 0,
    sixes: 0,
    dotBalls: 0,
    ballLog: [],
    bowlersFaced: {},
    runsVsBowler: {},
    isDismissed: false,
    ...over,
  };
}

function bowler(name: string, over: Partial<Bowler> = {}): Bowler {
  return {
    id: `b-${name}`,
    name,
    ballsBowled: 0,
    maidens: 0,
    runs: 0,
    wickets: 0,
    overHistory: [],
    ...over,
  };
}

function innings(over: Partial<InningsData> = {}): InningsData {
  return {
    inningsNumber: 1,
    team: 'ALPHA',
    bowlingTeam: 'BETA',
    totalRuns: 0,
    totalWickets: 0,
    totalBalls: 0,
    oversString: '0.0',
    wideRuns: 0,
    nbRuns: 0,
    byeRuns: 0,
    lbRuns: 0,
    penaltyRuns: 0,
    penaltyRunsAgainst: 0,
    players: [],
    bowlers: [],
    fallOfWickets: [],
    pastPartnerships: [],
    currentPartnership: { batter1: '', batter2: '', runs: 0, balls: 0 },
    thisOverLog: [],
    strikerIdx: 0,
    nonStrikerIdx: 1,
    currentBowlerIdx: 0,
    nextPlayerIdx: 2,
    lastCompletedOverBowlerIdx: -1,
    isOverComplete: false,
    isFreeHit: false,
    ...over,
  };
}

let tsCounter = 1_700_100_000_000;
function ball(payload: Record<string, unknown>): DomainEvent {
  tsCounter += 1000;
  return {
    eventId: `ev-${tsCounter}`,
    matchId: 'm-bh4a',
    version: 1,
    timestamp: tsCounter,
    type: 'BALL_SCORED',
    payload,
  };
}

function scorecard(over: Partial<MatchScorecard> = {}): MatchScorecard {
  return {
    id: 'm-bh4a',
    teamA: 'ALPHA',
    teamB: 'BETA',
    teamASquad: [],
    teamBSquad: [],
    tossWinner: 'ALPHA',
    tossDecision: 'Batting',
    totalOvers: 20,
    status: 'ONGOING',
    currentInnings: 1,
    targetScore: 0,
    advancedSettings: {
      players: 11,
      noBall: true,
      noBallReball: true,
      noBallRun: 1,
      wideBall: true,
      wideReball: true,
      wideRun: 1,
      isManualLimitEnabled: false,
      manualOverLimit: 4,
    },
    createdAt: '2026-12-02T10:00:00.000Z',
    updatedAt: '2026-12-02T11:00:00.000Z',
    ...over,
  } as MatchScorecard;
}

const legal = (
  inningsNumber: number,
  overNumber: number,
  runsScored: number,
  striker: string,
  bowlerName: string,
  extra: Record<string, unknown> = {},
): DomainEvent =>
  ball({
    inningsNumber,
    overNumber,
    runsScored,
    totalRunsGained: runsScored,
    isLegalBall: true,
    striker,
    bowler: bowlerName,
    ...extra,
  });

const wicketBall = (
  overNumber: number,
  striker: string,
  dismissalType: string | undefined,
  dismissedBatter: string,
): DomainEvent =>
  legal(1, overNumber, 0, striker, 'ALAMIN', {
    isWicket: true,
    ...(dismissalType !== undefined ? { dismissalType } : {}),
    dismissedBatter,
  });

/* ---------------- 1. five-fer counts only bowler-credited wickets ---------------- */

describe('Bug Hunt 4 — five-fer key moment (HIGH)', () => {
  // ALAMIN: Bowled + Caught + LBW + Bowled (4 credited) and a
  // Run Out of the non-striker during his second over.
  const auditEvents: DomainEvent[] = [
    wicketBall(1, 'S1', 'Bowled', 'S1'),
    legal(1, 1, 0, 'S2', 'ALAMIN'),
    wicketBall(1, 'S2', 'Caught', 'S2'),
    legal(1, 1, 0, 'S3', 'ALAMIN'),
    wicketBall(1, 'S3', 'LBW', 'S3'),
    legal(1, 1, 0, 'S4', 'ALAMIN'),
    wicketBall(2, 'S4', 'Bowled', 'S4'),
    legal(1, 2, 0, 'S5', 'ALAMIN', {
      isWicket: true,
      dismissalType: 'Run Out',
      dismissedBatter: 'S6',
    }),
    legal(1, 2, 0, 'S5', 'ALAMIN'),
    legal(1, 2, 0, 'S5', 'ALAMIN'),
    legal(1, 2, 0, 'S7', 'ALAMIN'),
    legal(1, 2, 0, 'S7', 'ALAMIN'),
  ];

  function snapFor(events: DomainEvent[], wickets: number, ballsBowled: number) {
    const inn = innings({
      totalRuns: 12,
      totalWickets: wickets,
      totalBalls: ballsBowled,
      oversString: '2.0',
      players: [player('S1', { isDismissed: true }), player('S5', { runs: 4 })],
      bowlers: [bowler('ALAMIN', { ballsBowled, runs: 12, wickets: 4 })],
    });
    return buildLiveSnapshot(scorecard({ firstInnings: inn }), events);
  }

  it('does NOT announce a five-fer when the 5th team wicket is a run out', () => {
    const moments = snapFor(auditEvents, 5, 12).innings[0].keyMoments ?? [];
    expect(moments.filter((m) => m.kind === 'wicket')).toHaveLength(5);
    expect(moments.find((m) => m.kind === 'fivefer')).toBeUndefined();
  });

  it('announces the five-fer on a genuine 5th credited wicket', () => {
    const events = [
      ...auditEvents,
      wicketBall(3, 'S7', 'Stumped', 'S7'),
      legal(1, 3, 0, 'S8', 'ALAMIN'),
      legal(1, 3, 0, 'S8', 'ALAMIN'),
      legal(1, 3, 0, 'S9', 'ALAMIN'),
      legal(1, 3, 0, 'S9', 'ALAMIN'),
      legal(1, 3, 0, 'S10', 'ALAMIN'),
    ];
    const moments = snapFor(events, 6, 18).innings[0].keyMoments ?? [];
    const fivefer = moments.find((m) => m.kind === 'fivefer');
    expect(fivefer).toBeDefined();
    expect(fivefer!.text).toBe('Five wickets for ALAMIN');
    const lastWicketIdx = moments.map((m) => m.kind).lastIndexOf('wicket');
    expect(moments.indexOf(fivefer!)).toBe(lastWicketIdx + 1);
  });

  it('treats a wicket with no dismissalType as bowler-credited (engine legacy fallback)', () => {
    const events: DomainEvent[] = [
      wicketBall(1, 'S1', 'Bowled', 'S1'),
      wicketBall(1, 'S2', 'Caught', 'S2'),
      wicketBall(1, 'S3', 'LBW', 'S3'),
      wicketBall(1, 'S4', 'Hit Wicket', 'S4'),
      legal(1, 1, 0, 'S5', 'ALAMIN'),
      legal(1, 1, 0, 'S5', 'ALAMIN'),
      wicketBall(2, 'S5', undefined, 'S5'),
    ];
    const moments = snapFor(events, 5, 7).innings[0].keyMoments ?? [];
    expect(moments.find((m) => m.kind === 'fivefer')).toBeDefined();
  });

  it('does not credit Retired Out / Obstructing / Timed Out / Hit the Ball Twice either', () => {
    for (const type of ['Retired Out', 'Obstructing the Field', 'Timed Out', 'Hit the Ball Twice']) {
      const events: DomainEvent[] = [
        wicketBall(1, 'S1', 'Bowled', 'S1'),
        wicketBall(1, 'S2', 'Caught', 'S2'),
        wicketBall(1, 'S3', 'LBW', 'S3'),
        wicketBall(1, 'S4', 'Bowled', 'S4'),
        legal(1, 1, 0, 'S5', 'ALAMIN'),
        legal(1, 1, 0, 'S5', 'ALAMIN'),
        wicketBall(2, 'S5', type, 'S5'),
      ];
      const moments = snapFor(events, 5, 7).innings[0].keyMoments ?? [];
      expect(moments.find((m) => m.kind === 'fivefer'), type).toBeUndefined();
    }
  });
});

/* ---------------- 2 + 3. win predictor ---------------- */

const pos = (
  target: number,
  score: number,
  wicketsLost: number,
  ballsLeft: number,
  totalBalls: number,
) =>
  predictChaseWinPct({
    runsNeeded: target - score,
    ballsLeft,
    ballsBowled: totalBalls - ballsLeft,
    wicketsLeft: 10 - wicketsLost,
    totalOvers: totalBalls / 6,
    target,
    wicketsLost,
  });

describe('Bug Hunt 4 — win predictor in >50-over matches (MED)', () => {
  it('returns null for live states beyond 50 overs instead of a clamped-table number', () => {
    // The audit probe: 60-over chase of 301 read 50% at the start
    // and 70% at 50/0 after 10 overs (behind the required rate).
    expect(pos(301, 0, 0, 360, 360)).toBeNull();
    expect(pos(301, 50, 0, 300, 360)).toBeNull();
    expect(pos(501, 100, 0, 540, 600)).toBeNull();
    expect(pos(301, 250, 8, 60, 360)).toBeNull();
  });

  it('keeps terminal states exact at any match length', () => {
    expect(
      predictChaseWinPct({ runsNeeded: 0, ballsLeft: 10, ballsBowled: 350, wicketsLeft: 5, target: 301 }),
    ).toBe(98);
    expect(
      predictChaseWinPct({ runsNeeded: 5, ballsLeft: 0, ballsBowled: 360, wicketsLeft: 5, target: 301, wicketsLost: 4 }),
    ).toBe(2);
    expect(
      predictChaseWinPct({ runsNeeded: 1, ballsLeft: 0, ballsBowled: 360, wicketsLeft: 5, target: 301, wicketsLost: 4 }),
    ).toBe(50);
  });

  it('still estimates a full 50-over innings (exactly 300 balls)', () => {
    const start = pos(301, 0, 0, 300, 300);
    expect(start).not.toBeNull();
    expect(start!).toBeGreaterThanOrEqual(49);
    expect(start!).toBeLessThanOrEqual(51);
  });
});

describe('Bug Hunt 4 — win predictor on tiny targets (MED)', () => {
  it('estimates a target-1 chase instead of returning null all innings', () => {
    expect(pos(1, 0, 0, 120, 120)!).toBeGreaterThanOrEqual(90);
    expect(pos(1, 0, 0, 300, 300)!).toBeGreaterThanOrEqual(90);
  });

  it('reads a target-2 chase with balls and wickets in hand as near-certain', () => {
    expect(pos(2, 0, 0, 120, 120)!).toBeGreaterThanOrEqual(95);
    expect(pos(2, 1, 5, 60, 120)!).toBeGreaterThanOrEqual(75);
  });

  it('never returns null or NaN for live states at targets 1..10', () => {
    for (let target = 1; target <= 10; target++) {
      for (const ballsLeft of [1, 6, 30, 60, 120, 300]) {
        for (const wicketsLost of [0, 3, 7, 9]) {
          const totalBalls = ballsLeft <= 120 ? 120 : 300;
          const v = pos(target, 0, wicketsLost, ballsLeft, totalBalls);
          expect(v, `target ${target}, ${ballsLeft} left, ${wicketsLost} down`).not.toBeNull();
          expect(Number.isNaN(v!)).toBe(false);
          expect(v!).toBeGreaterThanOrEqual(2);
          expect(v!).toBeLessThanOrEqual(98);
        }
      }
    }
  });

  it('keeps genuine last-ball endgames in the coin-flip band', () => {
    for (const v of [pos(1, 0, 9, 1, 120)!, pos(2, 1, 9, 1, 120)!]) {
      expect(v).toBeGreaterThanOrEqual(40);
      expect(v).toBeLessThanOrEqual(55);
    }
  });

  it('leaves the calibrated battery exactly where it was', () => {
    // Originally the Phase-3 battery (Bug Hunt 4: the tiny-target
    // fix must not disturb calibrated values). The two 49 → 48
    // moves are the deliberate 2026-12-08 recalibration (chase sd
    // coefficient 0.32 → 0.28, Monte Carlo study — see
    // winPredictor.ts header); every other value is unchanged.
    expect(pos(180, 150, 2, 60, 120)).toBe(98); // 30 off 60, 2 down
    expect(pos(180, 120, 7, 12, 120)).toBe(2); // 60 off 12, 7 down
    expect(pos(151, 68, 2, 60, 120)).toBe(48); // exactly at DLS par
    expect(pos(180, 179, 9, 1, 120)).toBe(49); // 1 off 1, 9 down
    expect(pos(186, 6, 0, 114, 120)).toBe(48); // very early chase
  });

  it('stays monotone in runs needed, balls left and wickets lost', () => {
    const grids: { target: number; totalBalls: number }[] = [
      { target: 2, totalBalls: 120 },
      { target: 10, totalBalls: 120 },
      { target: 151, totalBalls: 120 },
      { target: 301, totalBalls: 300 },
    ];
    for (const { target, totalBalls } of grids) {
      // More runs needed → never better.
      let prev = Number.POSITIVE_INFINITY;
      for (let score = target - 1; score >= 0; score -= Math.max(1, Math.floor(target / 8))) {
        const v = pos(target, score, 2, 60, totalBalls)!;
        expect(v).toBeLessThanOrEqual(prev);
        prev = v;
      }
      // Fewer balls left → never better.
      prev = Number.POSITIVE_INFINITY;
      for (let ballsLeft = totalBalls; ballsLeft >= 6; ballsLeft -= 12) {
        const v = pos(target, Math.floor(target / 3), 2, ballsLeft, totalBalls)!;
        expect(v).toBeLessThanOrEqual(prev);
        prev = v;
      }
      // More wickets lost → never better.
      prev = Number.POSITIVE_INFINITY;
      for (let wk = 0; wk <= 9; wk++) {
        const v = pos(target, Math.floor(target / 3), wk, 60, totalBalls)!;
        expect(v).toBeLessThanOrEqual(prev);
        prev = v;
      }
    }
  });
});

/* ---------------- 4. legal-ball counting in the rate/par series ---------------- */

function summary(over: Partial<LiveInningsSummary> = {}): LiveInningsSummary {
  return {
    inningsNumber: 2,
    team: 'Beta',
    bowlingTeam: 'Alpha',
    runs: 0,
    wickets: 0,
    oversText: '0.0',
    ballsBowled: 0,
    batting: [],
    bowling: [],
    extras: { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0, penalties: 0 },
    fallOfWickets: [],
    partnerships: [],
    yetToBat: [],
    feed: [],
    overs: [],
    winPctByOver: null,
    batterOvers: null,
    keyMoments: null,
    ...over,
  };
}

const ovRow = (
  over: number,
  runs: number,
  wickets: number,
  balls: string[],
): LiveOverSummary => ({ over, runs, wickets, balls, bowler: null });

// The audit over: 4, 2, wide+stumped (token "W"), 1, 1, 2, 2 —
// 13 runs off 6 legal balls, 7 tokens.
const auditOver = ovRow(1, 13, 1, ['4', '2', 'W', '1', '1', '2', '2']);

describe('Bug Hunt 4 — wicket on a wide/no-ball is not a legal ball (MED)', () => {
  it('rates the audit over at CRR 13.00, not 11.14', () => {
    const inn = summary({ ballsBowled: 6, overs: [auditOver] });
    const points = crrRrrSeries(inn, 200, 20);
    expect(points).toHaveLength(1);
    expect(points[0].crr).toBe(13);
  });

  it('keeps the corrected count cumulative into the next over', () => {
    const inn = summary({
      ballsBowled: 12,
      overs: [auditOver, ovRow(2, 6, 0, ['1', '1', '1', '1', '1', '1'])],
    });
    const points = crrRrrSeries(inn, 200, 20);
    expect(points.map((p) => p.crr)).toEqual([13, 9.5]);
  });

  it('computes the DLS par point for the audit over from 6 balls, 1 wicket', () => {
    const inn = summary({ ballsBowled: 6, overs: [auditOver] });
    const points = dlsParSeries(inn, 199, 20);
    expect(points).toEqual([
      {
        over: 1,
        par: dlsParScore({ team1Runs: 199, totalOvers: 20, ballsBowled: 6, wicketsLost: 1 }),
      },
    ]);
  });

  it('does not count a run-out off a no-ball as legal either', () => {
    // No-ball (penalty run) + run out, then five 2s: 11 runs,
    // 5 legal balls, 6 tokens.
    const inn = summary({
      ballsBowled: 5,
      overs: [ovRow(1, 11, 1, ['W', '2', '2', '2', '2', '2'])],
    });
    const points = crrRrrSeries(inn, 200, 20);
    expect(points).toHaveLength(1);
    expect(points[0].crr).toBe(13.2);
  });

  it('end-to-end: the builder snapshot of a wide+stumped over rates at 13.00', () => {
    const first = innings({
      inningsNumber: 1,
      team: 'ALPHA',
      bowlingTeam: 'BETA',
      totalRuns: 199,
      totalWickets: 8,
      totalBalls: 120,
      oversString: '20.0',
    });
    const second = innings({
      inningsNumber: 2,
      team: 'BETA',
      bowlingTeam: 'ALPHA',
      totalRuns: 13,
      totalWickets: 1,
      totalBalls: 6,
      oversString: '1.0',
      players: [player('CHASER', { runs: 10, balls: 5, isDismissed: true })],
    });
    const events: DomainEvent[] = [
      legal(2, 1, 4, 'CHASER', 'BOWL'),
      legal(2, 1, 2, 'CHASER', 'BOWL'),
      ball({
        inningsNumber: 2,
        overNumber: 1,
        runsScored: 0,
        totalRunsGained: 1,
        isWide: true,
        isLegalBall: false,
        isWicket: true,
        dismissalType: 'Stumped',
        striker: 'CHASER',
        dismissedBatter: 'CHASER',
        bowler: 'BOWL',
      }),
      legal(2, 1, 1, 'NEWBAT', 'BOWL'),
      legal(2, 1, 1, 'CHASER2', 'BOWL'),
      legal(2, 1, 2, 'CHASER2', 'BOWL'),
      legal(2, 1, 2, 'NEWBAT', 'BOWL'),
    ];
    const snap = buildLiveSnapshot(
      scorecard({ currentInnings: 2, targetScore: 200, firstInnings: first, secondInnings: second }),
      events,
    );
    const chaseInn = snap.innings[1];
    // The display tokens are exactly what they were before the
    // fix — the wide+stumped ball still shows as "W".
    expect(chaseInn.overs[0].balls).toEqual(['4', '2', 'W', '1', '1', '2', '2']);
    expect(chaseInn.ballsBowled).toBe(6);
    const points = crrRrrSeries(chaseInn, 200, 20);
    expect(points).toHaveLength(1);
    expect(points[0].crr).toBe(13);
  });
});
