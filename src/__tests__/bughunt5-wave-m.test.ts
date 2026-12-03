/**
 * Bug Hunt 5 — Fix Wave M (live domain math) regression pins.
 *
 * B5-1 (MED): fifty/hundred key moments were keyed by striker
 *   NAME while the Manhattan was spell-split, so two same-named
 *   batters shared one milestone counter (30 + 20 announced a
 *   fifty neither scored; 55 + 55 announced a false hundred).
 *   The milestone machinery now lives on the spell.
 * B5-2 (MED): the Bug Hunt 4 anchor floor (15) wrecked Super
 *   Over win% — a normal sub-15 Super Over total was modelled
 *   as a 15-run environment (chase of 9 off 6 read 86% at the
 *   start). Short innings now anchor on the observed total.
 * B5-4 (LOW): the hard floor's edge made chase-start win% cliff
 *   at target 15→16 (53 vs 47) and rated a chase of 16 harder
 *   than a chase of 300. Full-length innings now use a smooth
 *   blend back to the observed total.
 * B5-3 (LOW): a completed >50-over chase emitted a one-point
 *   winPctByOver ([98]) that the viewer plots at over 1. The
 *   series now stays empty beyond 300 balls, terminal point
 *   included.
 * B5-5 (LOW): legalBallsPerOver's token-counting fallback
 *   revived the Bug Hunt 4 wide-wicket miscount whenever
 *   ballsBowled was 0/absent, and structural counting silently
 *   misattributed when rows and total disagreed. No trustworthy
 *   total → no rate/par points for the innings.
 */
import { describe, expect, it } from 'vitest';
import type { Bowler, DomainEvent, InningsData, MatchScorecard, Player } from '../domain/cricket/types';
import { buildLiveSnapshot } from '../domain/live/buildLiveSnapshot';
import { predictChaseWinPct } from '../domain/live/winPredictor';
import { crrRrrSeries, dlsParSeries } from '../domain/live/chartSeries';
import type { LiveInningsSummary, LiveOverSummary } from '../domain/live/types';

/* ---------------- shared fixture helpers (wave-b style) ---------------- */

function player(id: string, name: string, over: Partial<Player> = {}): Player {
  return {
    id,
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

let tsCounter = 1_700_200_000_000;
function ball(payload: Record<string, unknown>): DomainEvent {
  tsCounter += 1000;
  return {
    eventId: `ev-${tsCounter}`,
    matchId: 'm-bh5m',
    version: 1,
    timestamp: tsCounter,
    type: 'BALL_SCORED',
    payload,
  };
}

function scorecard(over: Partial<MatchScorecard> = {}): MatchScorecard {
  return {
    id: 'm-bh5m',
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
    createdAt: '2026-12-03T10:00:00.000Z',
    updatedAt: '2026-12-03T11:00:00.000Z',
    ...over,
  } as MatchScorecard;
}

const legal = (
  inningsNumber: number,
  overNumber: number,
  runsScored: number,
  striker: string,
  extra: Record<string, unknown> = {},
): DomainEvent =>
  ball({
    inningsNumber,
    overNumber,
    runsScored,
    totalRunsGained: runsScored,
    isLegalBall: true,
    striker,
    bowler: 'BW',
    ...extra,
  });

const sum = (xs: number[]): number => xs.reduce((s, r) => s + r, 0);

/* ---------------- B5-1: milestones are spell-keyed ---------------- */

describe('Bug Hunt 5 — fifty/hundred key moments follow the spell (B5-1)', () => {
  function snapFor(events: DomainEvent[]) {
    const inn = innings({
      players: [
        player('p-r1', 'RAHIM', { runs: 30, balls: 6, isDismissed: true }),
        player('p-r2', 'RAHIM', { runs: 20, balls: 6 }),
        player('p-k', 'KARIM'),
        player('p-t', 'TANVIR'),
      ],
      bowlers: [bowler('BW', { ballsBowled: 18, runs: 60, wickets: 1 })],
    });
    return buildLiveSnapshot(scorecard({ firstInnings: inn }), events);
  }

  it('30 (out) + 20 by a same-named batter announces NO fifty', () => {
    const events: DomainEvent[] = [
      // Over 1 — RAHIM #1 makes 30 off 6.
      ...[6, 6, 6, 6, 6, 0].map((r) => legal(1, 1, r, 'RAHIM')),
      // Over 2 — RAHIM #1 is bowled; KARIM fills the over.
      legal(1, 2, 0, 'RAHIM', { isWicket: true, dismissalType: 'Bowled', dismissedBatter: 'RAHIM' }),
      ...[1, 1, 1, 1, 1].map((r) => legal(1, 2, r, 'KARIM')),
      // Over 3 — RAHIM #2 makes 20.
      ...[4, 4, 4, 4, 4, 0].map((r) => legal(1, 3, r, 'RAHIM')),
    ];
    const snap = snapFor(events);
    const moments = snap.innings[0].keyMoments ?? [];
    expect(moments.find((m) => m.kind === 'fifty')).toBeUndefined();
    expect(moments.find((m) => m.kind === 'hundred')).toBeUndefined();
    // The Manhattan still shows the two separate spells.
    const rahims = (snap.innings[0].batterOvers ?? []).filter((b) => b.name === 'RAHIM');
    expect(rahims).toHaveLength(2);
    expect(rahims.map((b) => sum(b.runsByOver))).toEqual([30, 20]);
  });

  it('55 (out) + 55 announces TWO fifties and NO hundred', () => {
    const fiftyFive = (startOver: number): DomainEvent[] => [
      ...[6, 6, 6, 6, 6, 6].map((r) => legal(1, startOver, r, 'RAHIM')), // 36
      legal(1, startOver + 1, 6, 'RAHIM'), // 42
      legal(1, startOver + 1, 6, 'RAHIM'), // 48
      legal(1, startOver + 1, 6, 'RAHIM'), // 54 — fifty on his 9th ball
      legal(1, startOver + 1, 1, 'RAHIM'), // 55
    ];
    const events: DomainEvent[] = [
      ...fiftyFive(1),
      legal(1, 2, 0, 'RAHIM', { isWicket: true, dismissalType: 'Bowled', dismissedBatter: 'RAHIM' }),
      legal(1, 2, 0, 'KARIM'),
      ...fiftyFive(3),
      legal(1, 4, 0, 'RAHIM'),
      legal(1, 4, 0, 'KARIM'),
    ];
    const moments = snapFor(events).innings[0].keyMoments ?? [];
    const fifties = moments.filter((m) => m.kind === 'fifty');
    expect(fifties).toHaveLength(2);
    // Ball counts are per-spell: each man reached 50 on HIS 9th ball.
    expect(fifties.map((m) => m.text)).toEqual(['RAHIM reaches 50 (9b)', 'RAHIM reaches 50 (9b)']);
    expect(moments.find((m) => m.kind === 'hundred')).toBeUndefined();
  });

  it('a genuine single-spell hundred still fires exactly once', () => {
    const events: DomainEvent[] = [
      ...[6, 6, 6, 6, 6, 6].map((r) => legal(1, 1, r, 'RAHIM')), // 36
      ...[6, 6, 6, 6, 6, 6].map((r) => legal(1, 2, r, 'RAHIM')), // 72
      ...[6, 6, 6, 6, 4].map((r) => legal(1, 3, r, 'RAHIM')), // 100 on ball 17
      legal(1, 3, 0, 'KARIM'),
    ];
    const moments = snapFor(events).innings[0].keyMoments ?? [];
    const hundreds = moments.filter((m) => m.kind === 'hundred');
    expect(hundreds).toHaveLength(1);
    expect(hundreds[0].text).toBe('RAHIM reaches 100 (17b)');
    // His fifty on the way (54 in over 2) fires once, as before.
    expect(moments.filter((m) => m.kind === 'fifty')).toHaveLength(1);
  });

  it('the milestone ball count is the spell’s own, not the name’s combined count', () => {
    const events: DomainEvent[] = [
      // RAHIM #1: 30 off 6, then out.
      ...[6, 6, 6, 6, 6, 0].map((r) => legal(1, 1, r, 'RAHIM')),
      legal(1, 2, 0, 'RAHIM', { isWicket: true, dismissalType: 'Bowled', dismissedBatter: 'RAHIM' }),
      ...[0, 0, 0, 0, 0].map((r) => legal(1, 2, r, 'KARIM')),
      // RAHIM #2: 36 off 6, then fifty on his 9th ball.
      ...[6, 6, 6, 6, 6, 6].map((r) => legal(1, 3, r, 'RAHIM')),
      legal(1, 4, 6, 'RAHIM'),
      legal(1, 4, 6, 'RAHIM'),
      legal(1, 4, 2, 'RAHIM'), // 50 — spell ball 9 (name-combined would be 15)
      ...[0, 0, 0].map((r) => legal(1, 4, r, 'KARIM')),
    ];
    const moments = snapFor(events).innings[0].keyMoments ?? [];
    const fifties = moments.filter((m) => m.kind === 'fifty');
    expect(fifties).toHaveLength(1);
    expect(fifties[0].text).toBe('RAHIM reaches 50 (9b)');
  });

  it('a retired-hurt batter resumes the SAME spell: his fifty fires with the combined count', () => {
    const events: DomainEvent[] = [
      // Over 1 — RAHIM 30 off 6.
      ...[6, 6, 6, 6, 6, 0].map((r) => legal(1, 1, r, 'RAHIM')),
      // Over 2 — RAHIM retires hurt (ball 1), KARIM fills in.
      legal(1, 2, 0, 'RAHIM', { isWicket: true, dismissalType: 'Retired Hurt', dismissedBatter: 'RAHIM' }),
      ...[1, 1, 1, 1, 1].map((r) => legal(1, 2, r, 'KARIM')),
      // Over 3 — no RAHIM.
      ...[1, 1, 1, 1, 1, 1].map((r) => legal(1, 3, r, 'KARIM')),
      // Over 4 — RAHIM returns: 6,6,6,6 takes him to 54; the
      // fifty lands on his 11th faced ball (6 + 1 RH + 4).
      ...[6, 6, 6, 6].map((r) => legal(1, 4, r, 'RAHIM')),
      ...[0, 0].map((r) => legal(1, 4, r, 'TANVIR')),
    ];
    const snap = snapFor(events);
    const moments = snap.innings[0].keyMoments ?? [];
    const fifties = moments.filter((m) => m.kind === 'fifty');
    expect(fifties).toHaveLength(1);
    expect(fifties[0].text).toBe('RAHIM reaches 50 (11b)');
    const rahims = (snap.innings[0].batterOvers ?? []).filter((b) => b.name === 'RAHIM');
    expect(rahims).toHaveLength(1);
  });
});

/* ---------------- B5-2 + B5-4: the win predictor ---------------- */

const pos = (target: number, score: number, wicketsLost: number, ballsLeft: number, totalBalls: number) =>
  predictChaseWinPct({
    runsNeeded: target - score,
    ballsLeft,
    ballsBowled: totalBalls - ballsLeft,
    wicketsLeft: 10 - wicketsLost,
    totalOvers: totalBalls / 6,
    target,
    wicketsLost,
  });

/** Super-over inputs: 6 balls, 2-wicket limit. */
const so = (target: number, score: number, wicketsLost: number, ballsLeft: number) =>
  predictChaseWinPct({
    runsNeeded: target - score,
    ballsLeft,
    ballsBowled: 6 - ballsLeft,
    wicketsLeft: 2 - wicketsLost,
    totalOvers: 1,
    target,
    wicketsLost,
  });

describe('Bug Hunt 5 — Super Over win% is no longer floored to a 15-run environment (B5-2)', () => {
  it('a chase of 9 off 6 starts as a coin flip, not 86%', () => {
    const v = so(9, 0, 0, 6)!;
    expect(v).toBeGreaterThanOrEqual(42);
    expect(v).toBeLessThanOrEqual(58);
  });

  it('a chase of 4 off 6 starts likely but not certain', () => {
    const v = so(4, 0, 0, 6)!;
    expect(v).toBeGreaterThanOrEqual(60);
    expect(v).toBeLessThanOrEqual(90);
  });

  it('late Super Over states stay in sane bands', () => {
    const oneOffOne = so(9, 8, 1, 1)!;
    expect(oneOffOne).toBeGreaterThanOrEqual(40);
    expect(oneOffOne).toBeLessThanOrEqual(60);
    const fiveOffThree = so(9, 4, 1, 3)!;
    expect(fiveOffThree).toBeGreaterThanOrEqual(40);
    expect(fiveOffThree).toBeLessThanOrEqual(70);
  });

  it('is monotone and never null/NaN across Super Over states (targets 2..25)', () => {
    for (let target = 2; target <= 25; target++) {
      // Fewer runs needed → never worse.
      let prev = Number.NEGATIVE_INFINITY;
      for (let need = target; need >= 1; need--) {
        const v = so(target, target - need, 0, 6);
        expect(v, `target ${target} need ${need}`).not.toBeNull();
        expect(Number.isNaN(v!)).toBe(false);
        expect(v!).toBeGreaterThanOrEqual(prev);
        prev = v!;
      }
      // More balls left → never worse.
      prev = Number.NEGATIVE_INFINITY;
      for (let ballsLeft = 1; ballsLeft <= 6; ballsLeft++) {
        const v = so(target, 0, 0, ballsLeft);
        expect(v, `target ${target} ${ballsLeft} left`).not.toBeNull();
        expect(v!).toBeGreaterThanOrEqual(prev);
        prev = v!;
      }
      // More wickets lost → never better.
      prev = Number.POSITIVE_INFINITY;
      for (let wk = 0; wk <= 1; wk++) {
        const v = so(target, Math.floor(target / 2), wk, 3);
        expect(v, `target ${target} ${wk} down`).not.toBeNull();
        expect(v!).toBeLessThanOrEqual(prev);
        prev = v!;
      }
    }
  });
});

describe('Bug Hunt 5 — the anchor blend removes the target 15/16 cliff (B5-4)', () => {
  it('chase-start win% moves smoothly across targets 1..300', () => {
    let prev = pos(1, 0, 0, 120, 120)!;
    expect(prev).toBeGreaterThanOrEqual(90); // target 1 at the start
    for (let target = 2; target <= 300; target++) {
      const v = pos(target, 0, 0, 120, 120)!;
      expect(Math.abs(v - prev), `step ${target - 1}→${target}`).toBeLessThanOrEqual(3);
      expect(v - prev, `rise ${target - 1}→${target}`).toBeLessThanOrEqual(2);
      prev = v;
    }
  });

  it('targets 15 and 16 no longer sit on a cliff edge', () => {
    const step = Math.abs(pos(15, 0, 0, 120, 120)! - pos(16, 0, 0, 120, 120)!);
    expect(step).toBeLessThanOrEqual(3);
  });

  it('keeps the Bug Hunt 4 tiny-target pins', () => {
    expect(pos(1, 0, 0, 120, 120)!).toBeGreaterThanOrEqual(90);
    expect(pos(2, 0, 0, 120, 120)!).toBeGreaterThanOrEqual(95);
    expect(pos(2, 1, 5, 60, 120)!).toBeGreaterThanOrEqual(75);
    for (const v of [pos(1, 0, 9, 1, 120)!, pos(2, 1, 9, 1, 120)!]) {
      expect(v).toBeGreaterThanOrEqual(40);
      expect(v).toBeLessThanOrEqual(55);
    }
  });

  it('keeps the calibrated Phase-3 battery within ±3 of v2.2.28', () => {
    const battery: [number, number][] = [
      [pos(180, 150, 2, 60, 120)!, 98], // 30 off 60, 2 down
      [pos(180, 120, 7, 12, 120)!, 2], // 60 off 12, 7 down
      [pos(151, 68, 2, 60, 120)!, 49], // exactly at DLS par
      [pos(180, 179, 9, 1, 120)!, 49], // 1 off 1, 9 down
      [pos(186, 6, 0, 114, 120)!, 49], // very early chase
    ];
    for (const [v, expected] of battery) {
      expect(Math.abs(v - expected)).toBeLessThanOrEqual(3);
    }
  });
});

/* ---------------- B5-3: >50-over series stays empty ---------------- */

/** One generated over of a chase: runs per ball, optional wicket
 * ball index (runs on that ball are forced to 0 by the caller). */
function chaseOver(over: number, runsPerBall: number[], wicketAt = -1): DomainEvent[] {
  return runsPerBall.map((r, i) =>
    legal(2, over, r, 'CHASER', i === wicketAt
      ? { isWicket: true, dismissalType: 'Bowled', dismissedBatter: 'CHASER' }
      : {}),
  );
}

function longChaseCard(second: Partial<InningsData>, status: 'ONGOING' | 'COMPLETED') {
  const first = innings({
    inningsNumber: 1,
    team: 'ALPHA',
    bowlingTeam: 'BETA',
    totalRuns: 299,
    totalWickets: 8,
    totalBalls: 360,
    oversString: '60.0',
    players: [player('p-a1', 'A1', { runs: 80, balls: 90 })],
    bowlers: [bowler('BW', { ballsBowled: 360, runs: 299, wickets: 8 })],
  });
  const secondInn = innings({
    inningsNumber: 2,
    team: 'BETA',
    bowlingTeam: 'ALPHA',
    ...second,
  });
  return scorecard({
    totalOvers: 60,
    currentInnings: 2,
    targetScore: 300,
    status,
    firstInnings: first,
    secondInnings: secondInn,
  });
}

describe('Bug Hunt 5 — winPctByOver in >50-over matches (B5-3)', () => {
  it('a completed 60-over chase that was WON publishes no one-point series', () => {
    const events: DomainEvent[] = [];
    for (let over = 1; over <= 60; over++) events.push(...chaseOver(over, [1, 1, 1, 1, 1, 0])); // 5/over → 300
    const snap = buildLiveSnapshot(
      longChaseCard(
        { totalRuns: 300, totalWickets: 0, totalBalls: 360, oversString: '60.0', players: [player('p-c', 'CHASER', { runs: 300, balls: 360 })] },
        'COMPLETED',
      ),
      events,
    );
    expect(snap.innings[1].winPctByOver).toBeNull();
  });

  it('a completed 60-over chase that was LOST publishes no one-point series', () => {
    const events: DomainEvent[] = [];
    for (let over = 1; over <= 50; over++) events.push(...chaseOver(over, [1, 1, 1, 1, 1, 0])); // 250
    // Overs 51–54: two wickets each, no runs (8 down).
    for (let over = 51; over <= 54; over++) {
      events.push(legal(2, over, 0, 'CHASER', { isWicket: true, dismissalType: 'Bowled', dismissedBatter: 'CHASER' }));
      events.push(legal(2, over, 0, 'CHASER', { isWicket: true, dismissalType: 'Bowled', dismissedBatter: 'CHASER' }));
      events.push(...chaseOver(over, [0, 0, 0, 0]));
    }
    // Over 55: wickets on balls 1–2 — all out for 250 (326 balls).
    events.push(legal(2, 55, 0, 'CHASER', { isWicket: true, dismissalType: 'Bowled', dismissedBatter: 'CHASER' }));
    events.push(legal(2, 55, 0, 'CHASER', { isWicket: true, dismissalType: 'Bowled', dismissedBatter: 'CHASER' }));
    const snap = buildLiveSnapshot(
      longChaseCard(
        { totalRuns: 250, totalWickets: 10, totalBalls: 326, oversString: '54.2', players: [player('p-c', 'CHASER', { runs: 60, balls: 80, isDismissed: true })] },
        'COMPLETED',
      ),
      events,
    );
    expect(snap.innings[1].winPctByOver).toBeNull();
  });

  it('a live 60-over chase in progress publishes no series', () => {
    const events: DomainEvent[] = [];
    for (let over = 1; over <= 10; over++) events.push(...chaseOver(over, [1, 1, 1, 1, 1, 0])); // 50/0 after 10
    const snap = buildLiveSnapshot(
      longChaseCard(
        { totalRuns: 50, totalWickets: 0, totalBalls: 60, oversString: '10.0', players: [player('p-c', 'CHASER', { runs: 50, balls: 60 })] },
        'ONGOING',
      ),
      events,
    );
    expect(snap.innings[1].winPctByOver).toBeNull();
  });

  it('a completed ≤50-over chase keeps its full series including the terminal point', () => {
    const first = innings({
      inningsNumber: 1,
      team: 'ALPHA',
      bowlingTeam: 'BETA',
      totalRuns: 100,
      totalWickets: 5,
      totalBalls: 120,
      oversString: '20.0',
      players: [player('p-a1', 'A1', { runs: 60, balls: 60 })],
      bowlers: [bowler('BW', { ballsBowled: 120, runs: 100, wickets: 5 })],
    });
    const second = innings({
      inningsNumber: 2,
      team: 'BETA',
      bowlingTeam: 'ALPHA',
      totalRuns: 101,
      totalWickets: 0,
      totalBalls: 87,
      oversString: '14.3',
      players: [player('p-c', 'CHASER', { runs: 101, balls: 87 })],
    });
    const events: DomainEvent[] = [];
    for (let over = 1; over <= 14; over++) events.push(...chaseOver(over, [2, 1, 1, 1, 1, 1])); // 7/over → 98
    events.push(...chaseOver(15, [1, 1, 1])); // winning runs, mid-over
    const snap = buildLiveSnapshot(
      scorecard({ totalOvers: 20, currentInnings: 2, targetScore: 101, status: 'COMPLETED', firstInnings: first, secondInnings: second }),
      events,
    );
    const series = snap.innings[1].winPctByOver;
    expect(series).not.toBeNull();
    expect(series).toHaveLength(15);
    expect(series![series!.length - 1]).toBe(98);
  });
});

/* ---------------- B5-5: no trustworthy total → no points ---------------- */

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

const ovRow = (over: number, runs: number, wickets: number, balls: string[]): LiveOverSummary => ({
  over,
  runs,
  wickets,
  balls,
  bowler: null,
});

// The Bug Hunt 4 audit over: 4, 2, wide+stumped (token "W"), 1,
// 1, 2, 2 — 13 runs off 6 legal balls, 7 tokens.
const auditOver = ovRow(1, 13, 1, ['4', '2', 'W', '1', '1', '2', '2']);

describe('Bug Hunt 5 — rate/par series need a trustworthy ballsBowled (B5-5)', () => {
  it('the audit over still rates at CRR 13.00 with its true total', () => {
    const inn = summary({ ballsBowled: 6, overs: [auditOver] });
    const points = crrRrrSeries(inn, 200, 20);
    expect(points).toHaveLength(1);
    expect(points[0].crr).toBe(13);
  });

  it('ballsBowled 0 yields NO points (the token fallback is gone)', () => {
    const inn = summary({ ballsBowled: 0, overs: [auditOver] });
    expect(crrRrrSeries(inn, 200, 20)).toEqual([]);
    expect(dlsParSeries(inn, 199, 20)).toEqual([]);
  });

  it('a missing ballsBowled yields NO points', () => {
    const inn = summary({ overs: [auditOver] });
    delete (inn as Partial<LiveInningsSummary>).ballsBowled;
    expect(crrRrrSeries(inn, 200, 20)).toEqual([]);
    expect(dlsParSeries(inn, 199, 20)).toEqual([]);
  });

  it('a grossly inconsistent total yields NO points', () => {
    // 100 balls claimed for a single 7-token over (bound: 36).
    const tooBig = summary({ ballsBowled: 100, overs: [auditOver] });
    expect(crrRrrSeries(tooBig, 200, 20)).toEqual([]);
    expect(dlsParSeries(tooBig, 199, 20)).toEqual([]);
    // 3 balls claimed across two full over rows (minimum: 7).
    const tooSmall = summary({
      ballsBowled: 3,
      overs: [auditOver, ovRow(2, 6, 0, ['1', '1', '1', '1', '1', '1'])],
    });
    expect(crrRrrSeries(tooSmall, 200, 20)).toEqual([]);
    expect(dlsParSeries(tooSmall, 199, 20)).toEqual([]);
  });
});
