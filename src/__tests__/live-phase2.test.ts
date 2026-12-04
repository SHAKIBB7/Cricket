/**
 * Live improvement programme Phase 2 — graphs & insights pack.
 *
 * Pins the builder replay (win% by over, per-batter runs by over,
 * key moments) and the DLS par adapter. The batter-attribution
 * invariant is the important one: summing a batter's runsByOver
 * must equal their batting-card runs under the engine's own
 * accounting (no runs off wides/byes/leg-byes; bat runs off a
 * no-ball count, its penalty run does not).
 */
import { describe, expect, it } from 'vitest';
import type { Bowler, DomainEvent, InningsData, MatchScorecard, Player } from '../domain/cricket/types';
import { buildLiveSnapshot } from '../domain/live/buildLiveSnapshot';
import { predictChaseWinPct } from '../domain/live/winPredictor';
import { dlsParScore } from '../domain/live/dlsPar';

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

let tsCounter = 1_700_000_000_000;
function ball(payload: Record<string, unknown>): DomainEvent {
  tsCounter += 1000;
  return {
    eventId: `ev-${tsCounter}`,
    matchId: 'm-phase2',
    version: 1,
    timestamp: tsCounter,
    type: 'BALL_SCORED',
    payload,
  };
}

function scorecard(over: Partial<MatchScorecard> = {}): MatchScorecard {
  return {
    id: 'm-phase2',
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
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T11:00:00.000Z',
    ...over,
  } as MatchScorecard;
}

/** One legal ball, shorthand. */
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

describe('Phase 2 — batterOvers attribution (engine accounting)', () => {
  // Over 1: A 4, A 1, B 2 byes, B wide, B no-ball+2, B 1 leg-bye,
  // A 6, A out. Over 2: B 3, C 0, C 4, B 1, B 2, B 6.
  const events: DomainEvent[] = [
    legal(1, 1, 4, 'A', 'B1'),
    legal(1, 1, 1, 'A', 'B1'),
    legal(1, 1, 2, 'B', 'B1', { isByes: true }),
    ball({ inningsNumber: 1, overNumber: 1, runsScored: 0, totalRunsGained: 1, isWide: true, isLegalBall: false, striker: 'B', bowler: 'B1' }),
    ball({ inningsNumber: 1, overNumber: 1, runsScored: 2, totalRunsGained: 3, isNoBall: true, isLegalBall: false, striker: 'B', bowler: 'B1' }),
    legal(1, 1, 1, 'B', 'B1', { isLegByes: true }),
    legal(1, 1, 6, 'A', 'B1'),
    legal(1, 1, 0, 'A', 'B1', { isWicket: true, dismissalType: 'Bowled', dismissedBatter: 'A' }),
    legal(1, 2, 3, 'B', 'B2'),
    legal(1, 2, 0, 'C', 'B2'),
    legal(1, 2, 4, 'C', 'B2'),
    legal(1, 2, 1, 'B', 'B2'),
    legal(1, 2, 2, 'B', 'B2'),
    legal(1, 2, 6, 'B', 'B2'),
  ];
  const inn = innings({
    totalRuns: 34,
    totalWickets: 1,
    totalBalls: 12,
    oversString: '2.0',
    players: [
      player('A', { runs: 11, balls: 4, isDismissed: true, dismissalText: 'b B1' }),
      player('B', { runs: 14, balls: 7 }),
      player('C', { runs: 4, balls: 2 }),
    ],
    bowlers: [bowler('B1', { ballsBowled: 6, runs: 18, wickets: 1 }), bowler('B2', { ballsBowled: 6, runs: 16 })],
  });
  const snap = buildLiveSnapshot(scorecard({ firstInnings: inn }), events);
  const summary = snap.innings[0];

  it('splits each batter’s runs by over, sized to the innings', () => {
    expect(summary.batterOvers).toEqual([
      { name: 'A', runsByOver: [11, 0] },
      { name: 'B', runsByOver: [2, 12] },
      { name: 'C', runsByOver: [0, 4] },
    ]);
  });

  it('sums exactly to the batting-card runs for every batter', () => {
    for (const entry of summary.batterOvers ?? []) {
      const card = summary.batting.find((b) => b.name === entry.name);
      expect(card, `card line for ${entry.name}`).toBeDefined();
      expect(entry.runsByOver.reduce((s, r) => s + r, 0)).toBe(card!.runs);
    }
  });

  it('records the wicket as a key moment and the innings-1 win% series', () => {
    const moments = summary.keyMoments ?? [];
    expect(moments).toHaveLength(1);
    expect(moments[0].kind).toBe('wicket');
    expect(moments[0].text).toContain('A');
    // Phase 2.3: innings 1 now emits its per-over-end series from
    // the innings-1 model (2 completed overs → 2 points).
    expect(summary.winPctByOver).toHaveLength(2);
    for (const pct of summary.winPctByOver ?? []) {
      expect(pct).toBeGreaterThanOrEqual(2);
      expect(pct).toBeLessThanOrEqual(98);
    }
  });
});

describe('Phase 2 — key moments (fifty, team 100, five-fer)', () => {
  const events: DomainEvent[] = [];
  // X: 6 6 6 6 6 6 (36), then 6 6 4 → fifty on ball 9 of the innings.
  for (let i = 0; i < 6; i++) events.push(legal(1, 1, 6, 'X', 'BW'));
  events.push(legal(1, 2, 6, 'X', 'BW'));
  events.push(legal(1, 2, 6, 'X', 'BW'));
  events.push(legal(1, 2, 4, 'X', 'BW'));
  events.push(legal(1, 2, 0, 'Y', 'BW'));
  events.push(legal(1, 2, 0, 'Y', 'BW'));
  events.push(legal(1, 2, 0, 'Y', 'BW'));
  // Over 3: W 4 W 4 W 4 (BW's wickets 1–3), team 52 → 64.
  events.push(legal(1, 3, 0, 'Y', 'BW', { isWicket: true, dismissalType: 'Bowled', dismissedBatter: 'Y' }));
  events.push(legal(1, 3, 4, 'Z', 'BW'));
  events.push(legal(1, 3, 0, 'Z', 'BW', { isWicket: true, dismissalType: 'Caught', dismissedBatter: 'Z' }));
  events.push(legal(1, 3, 4, 'P', 'BW'));
  events.push(legal(1, 3, 0, 'P', 'BW', { isWicket: true, dismissalType: 'Bowled', dismissedBatter: 'P' }));
  events.push(legal(1, 3, 4, 'Q', 'BW'));
  // Over 4: six sixes → team crosses 100 on the last ball (64 → 100).
  for (let i = 0; i < 6; i++) events.push(legal(1, 4, 6, 'Q', 'BW'));
  // Over 5: BW's 4th and 5th wickets → five-fer on the second ball.
  events.push(legal(1, 5, 0, 'Q', 'BW', { isWicket: true, dismissalType: 'Bowled', dismissedBatter: 'Q' }));
  events.push(legal(1, 5, 0, 'R', 'BW', { isWicket: true, dismissalType: 'LBW', dismissedBatter: 'R' }));

  const inn = innings({
    totalRuns: 100,
    totalWickets: 5,
    totalBalls: 26,
    oversString: '4.2',
    players: [player('X', { runs: 52, balls: 9 }), player('Q', { runs: 40, balls: 8 })],
    bowlers: [bowler('BW', { ballsBowled: 26, runs: 100, wickets: 5 })],
  });
  const snap = buildLiveSnapshot(scorecard({ firstInnings: inn }), events);
  const moments = snap.innings[0].keyMoments ?? [];

  it('captures the fifty with balls faced, in order', () => {
    const fifty = moments.find((m) => m.kind === 'fifty');
    expect(fifty).toBeDefined();
    expect(fifty!.text).toBe('X reaches 50 (9b)');
    expect(fifty!.overText).toBe('1.3');
    expect(moments.indexOf(fifty!)).toBe(0);
  });

  it('captures the team-100 crossing on the ball that reaches it', () => {
    const t100 = moments.find((m) => m.kind === 'team100');
    expect(t100).toBeDefined();
    expect(t100!.overText).toBe('3.6');
    expect(t100!.text).toContain('ALPHA');
  });

  it('captures five wickets and the five-fer after the fifth', () => {
    expect(moments.filter((m) => m.kind === 'wicket')).toHaveLength(5);
    const fivefer = moments.find((m) => m.kind === 'fivefer');
    expect(fivefer).toBeDefined();
    expect(fivefer!.text).toContain('BW');
    const lastWicketIdx = moments.map((m) => m.kind).lastIndexOf('wicket');
    expect(moments.indexOf(fivefer!)).toBe(lastWicketIdx + 1);
  });
});

describe('Phase 2 — winPctByOver (chase replay)', () => {
  function chaseCard(second: Partial<InningsData>): MatchScorecard {
    const first = innings({
      inningsNumber: 1,
      team: 'ALPHA',
      bowlingTeam: 'BETA',
      totalRuns: 100,
      totalWickets: 5,
      totalBalls: 60,
      oversString: '10.0',
      players: [player('A1', { runs: 60, balls: 30 })],
      bowlers: [bowler('BW', { ballsBowled: 60, runs: 100, wickets: 5 })],
    });
    const secondInn = innings({
      inningsNumber: 2,
      team: 'BETA',
      bowlingTeam: 'ALPHA',
      ...second,
    });
    return scorecard({
      totalOvers: 10,
      currentInnings: 2,
      targetScore: 101,
      firstInnings: first,
      secondInnings: secondInn,
    });
  }

  function chaseEvents(perOverRuns: number[], wicketsPerOver: number[]): DomainEvent[] {
    const events: DomainEvent[] = [];
    perOverRuns.forEach((runs, i) => {
      const over = i + 1;
      const wkts = wicketsPerOver[i] ?? 0;
      // Spread the over's runs over the first balls; wickets fall
      // on the last balls of the over.
      const balls: { runs: number; wicket: boolean }[] = Array.from({ length: 6 }, () => ({
        runs: 0,
        wicket: false,
      }));
      balls[0].runs = runs;
      for (let w = 0; w < wkts; w++) balls[5 - w].wicket = true;
      for (const b of balls) {
        events.push(
          legal(2, over, b.runs, 'CHASER', 'BOWL', b.wicket ? { isWicket: true, dismissalType: 'Bowled', dismissedBatter: 'CHASER' } : {}),
        );
      }
    });
    return events;
  }

  it('a cruising chase climbs monotonically and ends at the predictor’s value', () => {
    const events = chaseEvents([15, 15, 15, 15, 15], [0, 0, 0, 0, 0]);
    const snap = buildLiveSnapshot(
      chaseCard({ totalRuns: 75, totalWickets: 0, totalBalls: 30, oversString: '5.0', players: [player('CHASER', { runs: 75, balls: 30 })] }),
      events,
    );
    const series = snap.innings[1].winPctByOver;
    expect(series).not.toBeNull();
    expect(series).toHaveLength(5);
    for (const v of series!) {
      expect(v).toBeGreaterThanOrEqual(2);
      expect(v).toBeLessThanOrEqual(98);
    }
    for (let i = 1; i < series!.length; i++) {
      expect(series![i]).toBeGreaterThanOrEqual(series![i - 1]);
    }
    const expected = predictChaseWinPct({
      runsNeeded: 101 - 75,
      ballsLeft: 60 - 30,
      ballsBowled: 30,
      wicketsLeft: 10,
      totalOvers: 10,
      // Phase 3: the resource model needs the same anchor the
      // builder passes (target + wickets lost).
      target: 101,
      wicketsLost: 0,
    });
    expect(series![series!.length - 1]).toBe(expected);
    expect(snap.innings[0].winPctByOver).toBeNull();
  });

  it('a collapsing chase falls across the overs', () => {
    const events = chaseEvents([1, 1, 1, 1, 1], [1, 1, 1, 1, 1]);
    const snap = buildLiveSnapshot(
      chaseCard({ totalRuns: 5, totalWickets: 5, totalBalls: 30, oversString: '5.0', players: [player('CHASER', { runs: 5, balls: 30 })] }),
      events,
    );
    const series = snap.innings[1].winPctByOver;
    expect(series).not.toBeNull();
    expect(series).toHaveLength(5);
    expect(series![series!.length - 1]).toBeLessThan(series![0]);
  });

  it('a won chase ends the series at the top of the scale', () => {
    const events = chaseEvents([20, 20, 20, 20, 21], [0, 0, 0, 0, 0]);
    const card = chaseCard({
      totalRuns: 101,
      totalWickets: 0,
      totalBalls: 30,
      oversString: '5.0',
      players: [player('CHASER', { runs: 101, balls: 30 })],
    });
    card.status = 'COMPLETED';
    card.result = 'BETA won by 10 wickets';
    const snap = buildLiveSnapshot(card, events);
    const series = snap.innings[1].winPctByOver;
    expect(series).not.toBeNull();
    expect(series).toHaveLength(5);
    expect(series![series!.length - 1]).toBe(98);
  });

  it('a lost chase (all out, well short) ends the series at the bottom', () => {
    const events = chaseEvents([10, 10, 10, 10, 10], [2, 2, 2, 2, 2]);
    const card = chaseCard({
      totalRuns: 50,
      totalWickets: 10,
      totalBalls: 30,
      oversString: '5.0',
      players: [player('CHASER', { runs: 20, balls: 12 })],
    });
    card.status = 'COMPLETED';
    card.result = 'ALPHA won by 50 runs';
    const snap = buildLiveSnapshot(card, events);
    const series = snap.innings[1].winPctByOver;
    expect(series).not.toBeNull();
    expect(series).toHaveLength(5);
    expect(series![series!.length - 1]).toBe(2);
  });

  it('a chase with no completed over publishes null, not an empty series', () => {
    const events = chaseEvents([], []);
    events.push(legal(2, 1, 4, 'CHASER', 'BOWL'));
    events.push(legal(2, 1, 2, 'CHASER', 'BOWL'));
    const snap = buildLiveSnapshot(
      chaseCard({ totalRuns: 6, totalWickets: 0, totalBalls: 2, oversString: '0.2', players: [player('CHASER', { runs: 6, balls: 2 })] }),
      events,
    );
    expect(snap.innings[1].winPctByOver).toBeNull();
  });
});

describe('Phase 2 — DLS par (DlsEngine adapter)', () => {
  it('matches the Standard Edition table for a known position', () => {
    // T20, 150 posted; after 10 overs with 2 down the resource
    // used is 56.6 − 30.8 = 25.8 of 56.6 → par = ⌊150 × 25.8/56.6⌋.
    expect(dlsParScore({ team1Runs: 150, totalOvers: 20, ballsBowled: 60, wicketsLost: 2 })).toBe(68);
  });

  it('is 0 before a ball and the full score once all resource is used', () => {
    expect(dlsParScore({ team1Runs: 150, totalOvers: 20, ballsBowled: 0, wicketsLost: 0 })).toBe(0);
    expect(dlsParScore({ team1Runs: 150, totalOvers: 20, ballsBowled: 120, wicketsLost: 0 })).toBe(150);
  });

  it('rises as the chase progresses and with wickets lost', () => {
    const early = dlsParScore({ team1Runs: 180, totalOvers: 20, ballsBowled: 30, wicketsLost: 0 })!;
    const mid = dlsParScore({ team1Runs: 180, totalOvers: 20, ballsBowled: 60, wicketsLost: 0 })!;
    const midWkts = dlsParScore({ team1Runs: 180, totalOvers: 20, ballsBowled: 60, wicketsLost: 4 })!;
    expect(mid).toBeGreaterThan(early);
    expect(midWkts).toBeGreaterThan(mid);
  });

  it('rejects positions the resource table cannot support', () => {
    expect(dlsParScore({ team1Runs: 150, totalOvers: 0, ballsBowled: 0, wicketsLost: 0 })).toBeNull();
    expect(dlsParScore({ team1Runs: 150, totalOvers: 60, ballsBowled: 60, wicketsLost: 0 })).toBeNull();
    expect(dlsParScore({ team1Runs: -1, totalOvers: 20, ballsBowled: 0, wicketsLost: 0 })).toBeNull();
  });
});
