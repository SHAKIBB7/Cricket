/**
 * Live Spectating Phase 1 — snapshot builder, ball text, win predictor.
 * Fixtures mirror the approved mockup scenario: HUNGRY XI 196/6,
 * PASASH chasing at 156/4 (16.3 ov), RIYAD 48*, ALAMIN bowling.
 */
import { describe, expect, it } from 'vitest';
import type { Bowler, DomainEvent, InningsData, MatchScorecard, Player } from '../domain/cricket/types';
import { ballFeedText, ballToken } from '../domain/live/ballText';
import { buildLiveSnapshot } from '../domain/live/buildLiveSnapshot';
import { predictChaseWinPct, predictInnings1WinPct } from '../domain/live/winPredictor';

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
    team: 'HUNGRY XI',
    bowlingTeam: 'PASASH',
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

function ballEvent(payload: Record<string, unknown>, ts = 1_700_000_000_000): DomainEvent {
  return {
    eventId: `ev-${ts}-${Math.random()}`,
    matchId: 'm1',
    version: 1,
    timestamp: ts,
    type: 'BALL_SCORED',
    payload,
  };
}

function chaseScorecard(): MatchScorecard {
  const first = innings({
    inningsNumber: 1,
    team: 'HUNGRY XI',
    bowlingTeam: 'PASASH',
    totalRuns: 196,
    totalWickets: 6,
    totalBalls: 120,
    oversString: '20.0',
    wideRuns: 2,
    nbRuns: 1,
    byeRuns: 0,
    lbRuns: 3,
    penaltyRuns: 0,
    players: [
      player('TAMIM', { runs: 62, balls: 40, fours: 7, sixes: 2, isDismissed: true, dismissalText: 'c ROBIN b ALAMIN' }),
      player('HABIB', { runs: 30, balls: 22, fours: 3, sixes: 0 }),
      player('SUMON', {}),
    ],
    bowlers: [bowler('ALAMIN', { ballsBowled: 24, runs: 38, wickets: 1 })],
    fallOfWickets: [{ score: 88, wicket: 1, over: '9.4', player: 'TAMIM' }],
    pastPartnerships: [{ batter1: 'TAMIM', batter2: 'HABIB', runs: 118, balls: 62 }],
    strikerIdx: 0,
    nonStrikerIdx: 1,
  });
  const second = innings({
    inningsNumber: 2,
    team: 'PASASH',
    bowlingTeam: 'HUNGRY XI',
    totalRuns: 156,
    totalWickets: 4,
    totalBalls: 99,
    oversString: '16.3',
    wideRuns: 3,
    nbRuns: 2,
    byeRuns: 1,
    lbRuns: 4,
    penaltyRuns: 5,
    players: [
      player('RIYAD', { runs: 48, balls: 29, fours: 4, sixes: 2 }),
      player('SABBIR', { runs: 23, balls: 14, fours: 2, sixes: 1 }),
      player('OUTMAN', { runs: 10, balls: 8, isDismissed: true, dismissalText: 'b ALAMIN' }),
      player('ARIF', {}),
      player('NAHID', {}),
    ],
    bowlers: [bowler('ALAMIN', { ballsBowled: 21, runs: 31, wickets: 2 })],
    fallOfWickets: [{ score: 145, wicket: 4, over: '15.2', player: 'OUTMAN' }],
    pastPartnerships: [{ batter1: 'RIYAD', batter2: 'OUTMAN', runs: 38, balls: 24 }],
    currentPartnership: { batter1: 'RIYAD', batter2: 'SABBIR', runs: 71, balls: 43 },
    strikerIdx: 0,
    nonStrikerIdx: 1,
    currentBowlerIdx: 0,
  });
  return {
    id: 'm1',
    teamA: 'HUNGRY XI',
    teamB: 'PASASH',
    teamASquad: [
      { id: 'pl_t1', name: 'TAMIM' },
      { id: 'pl_h1', name: 'HABIB' },
      { id: 'pl_s1', name: 'SUMON' },
    ],
    teamBSquad: [
      { id: 'pl_a1', name: 'ALAMIN' },
      { id: 'pl_r1', name: 'ROBIN' },
    ],
    tossWinner: 'PASASH',
    tossDecision: 'Bowling',
    totalOvers: 20,
    status: 'ONGOING',
    currentInnings: 2,
    targetScore: 197,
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
    firstInnings: first,
    secondInnings: second,
    createdAt: '2026-11-25T10:00:00.000Z',
    updatedAt: '2026-11-25T11:00:00.000Z',
  };
}

const chaseEvents: DomainEvent[] = [
  ballEvent({ inningsNumber: 2, overNumber: 17, runsScored: 1, totalRunsGained: 1, isLegalBall: true, striker: 'SABBIR', bowler: 'ALAMIN' }, 1000),
  ballEvent({ inningsNumber: 2, overNumber: 17, runsScored: 4, totalRunsGained: 4, isLegalBall: true, striker: 'RIYAD', bowler: 'ALAMIN' }, 2000),
  ballEvent({ inningsNumber: 2, overNumber: 17, runsScored: 6, totalRunsGained: 6, isLegalBall: true, striker: 'RIYAD', bowler: 'ALAMIN' }, 3000),
];

describe('buildLiveSnapshot — chase', () => {
  const snap = buildLiveSnapshot(chaseScorecard(), chaseEvents, { tournamentName: 'NARSINGDI TOPY' });

  it('carries identity, format and tournament', () => {
    expect(snap.matchId).toBe('m1');
    expect(snap.status).toBe('live');
    expect(snap.formatLabel).toBe('T20');
    expect(snap.tournamentName).toBe('NARSINGDI TOPY');
    expect(snap.tossText).toContain('PASASH');
  });

  it('computes chase math exactly', () => {
    expect(snap.current).not.toBeNull();
    const c = snap.current!;
    expect(c.battingTeam).toBe('PASASH');
    expect(c.runs).toBe(156);
    expect(c.wickets).toBe(4);
    expect(c.target).toBe(197);
    expect(c.runsNeeded).toBe(41);
    expect(c.ballsLeft).toBe(21);
    expect(c.crr).toBe(9.45);
    expect(c.reqRate).toBe(11.71);
    expect(snap.statusLine).toBe('PASASH need 41 off 21 balls');
  });

  it('exposes crease pair and current bowler', () => {
    const c = snap.current!;
    expect(c.striker?.name).toBe('RIYAD');
    expect(c.striker?.runs).toBe(48);
    expect(c.nonStriker?.name).toBe('SABBIR');
    expect(c.bowler?.name).toBe('ALAMIN');
    expect(c.bowler?.oversText).toBe('3.3');
    expect(c.bowler?.wickets).toBe(2);
  });

  it('builds recent balls, feed (newest first) and over summary from events', () => {
    const c = snap.current!;
    expect(c.recentBalls).toEqual(['1', '4', '6']);
    expect(c.feed).toHaveLength(3);
    expect(c.feed[0].overText).toBe('16.3');
    expect(c.feed[0].text).toContain('SIX');
    expect(c.feed[0].kind).toBe('six');
    expect(c.overs).toHaveLength(1);
    expect(c.overs[0]).toMatchObject({ over: 17, runs: 11, wickets: 0, bowler: 'ALAMIN' });
  });

  it('includes both innings summaries with batting/bowling cards', () => {
    expect(snap.innings).toHaveLength(2);
    expect(snap.innings[0]).toMatchObject({ team: 'HUNGRY XI', runs: 196, wickets: 6 });
    expect(snap.innings[0].batting[0]).toMatchObject({ name: 'TAMIM', out: true });
    expect(snap.innings[1].batting.map((b) => b.name)).toContain('OUTMAN');
  });

  it('win predictor favours the fielding side at 41 off 21 with RRR 11.71', () => {
    const pct = snap.current!.winPct;
    expect(pct).not.toBeNull();
    expect(pct!).toBeGreaterThanOrEqual(2);
    expect(pct!).toBeLessThan(50);
  });
});

describe('buildLiveSnapshot — Firestore-safe payload (2026-11-30)', () => {
  const snap = buildLiveSnapshot(chaseScorecard(), chaseEvents, { tournamentName: 'NARSINGDI TOPY' });

  function undefinedPaths(value: unknown, path = '$'): string[] {
    if (value === undefined) return [path];
    if (Array.isArray(value)) return value.flatMap((v, i) => undefinedPaths(v, `${path}[${i}]`));
    if (value !== null && typeof value === 'object') {
      return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) =>
        undefinedPaths(v, `${path}.${k}`),
      );
    }
    return [];
  }

  it('contains no undefined value anywhere — Firestore rejects the whole write otherwise', () => {
    // Regression pin for the 2026-11-30 live outage: not-out
    // batters carried dismissalText: undefined, the SDK threw
    // invalid-argument on every setDoc, and the publish service
    // swallowed it — ON AIR on the scorer's phone, empty
    // live_matches in Firestore, no LIVE NOW for viewers.
    expect(undefinedPaths(snap)).toEqual([]);
  });

  it('omits dismissalText for not-out batters but keeps it for dismissed ones', () => {
    const second = snap.innings[1];
    const riyad = second.batting.find((b) => b.name === 'RIYAD');
    const outman = second.batting.find((b) => b.name === 'OUTMAN');
    expect(riyad).toBeDefined();
    expect(outman).toBeDefined();
    expect(riyad && 'dismissalText' in riyad).toBe(false);
    expect(outman?.dismissalText).toBe('b ALAMIN');
    const striker = snap.current?.striker;
    expect(striker).not.toBeNull();
    expect(striker && 'dismissalText' in striker).toBe(false);
  });
});

describe('buildLiveSnapshot — schema v2 (Live Pro)', () => {
  const snap = buildLiveSnapshot(chaseScorecard(), chaseEvents, { tournamentName: 'NARSINGDI TOPY' });

  it('is schemaVersion 2 and carries squads from teamASquad/teamBSquad', () => {
    expect(snap.schemaVersion).toBe(2);
    expect(snap.squads).toEqual({
      teamA: ['TAMIM', 'HABIB', 'SUMON'],
      teamB: ['ALAMIN', 'ROBIN'],
    });
  });

  it('squads are null when either squad is missing', () => {
    const sc = chaseScorecard();
    sc.teamASquad = undefined;
    expect(buildLiveSnapshot(sc, chaseEvents).squads).toBeNull();
    const sc2 = chaseScorecard();
    sc2.teamBSquad = [];
    expect(buildLiveSnapshot(sc2, chaseEvents).squads).toBeNull();
  });

  it('pointsTable defaults to null and passes through when supplied', () => {
    expect(snap.pointsTable).toBeNull();
    const rows = [
      { team: 'HUNGRY XI', played: 3, won: 2, lost: 1, tied: 0, points: 4, nrr: 0.512 },
      { team: 'PASASH', played: 3, won: 1, lost: 2, tied: 0, points: 2, nrr: -0.512 },
    ];
    const withTable = buildLiveSnapshot(chaseScorecard(), chaseEvents, { pointsTable: rows });
    expect(withTable.pointsTable).toEqual(rows);
  });

  it('extras breakdown sums the innings extras fields', () => {
    expect(snap.innings[1].extras).toEqual({
      total: 15,
      wides: 3,
      noBalls: 2,
      byes: 1,
      legByes: 4,
      penalties: 5,
    });
    expect(snap.innings[0].extras).toEqual({
      total: 6,
      wides: 2,
      noBalls: 1,
      byes: 0,
      legByes: 3,
      penalties: 0,
    });
  });

  it('maps fallOfWickets with over → overText', () => {
    expect(snap.innings[1].fallOfWickets).toEqual([
      { score: 145, wicket: 4, overText: '15.2', player: 'OUTMAN' },
    ]);
    expect(snap.innings[0].fallOfWickets).toEqual([
      { score: 88, wicket: 1, overText: '9.4', player: 'TAMIM' },
    ]);
  });

  it('partnerships: past stands inactive, the live stand appended active', () => {
    expect(snap.innings[1].partnerships).toEqual([
      { batter1: 'RIYAD', batter2: 'OUTMAN', runs: 38, balls: 24, active: false },
      { batter1: 'RIYAD', batter2: 'SABBIR', runs: 71, balls: 43, active: true },
    ]);
    // Innings 1 is not the live innings: no active append.
    expect(snap.innings[0].partnerships).toEqual([
      { batter1: 'TAMIM', batter2: 'HABIB', runs: 118, balls: 62, active: false },
    ]);
  });

  it('a completed match has no active partnership', () => {
    const sc = chaseScorecard();
    sc.status = 'COMPLETED';
    sc.result = 'PASASH won by 6 wickets';
    const done = buildLiveSnapshot(sc, chaseEvents);
    for (const inn of done.innings) {
      expect(inn.partnerships.every((p) => !p.active)).toBe(true);
    }
    expect(done.innings[1].partnerships).toHaveLength(1);
  });

  it('yetToBat lists named players who have not batted, in order', () => {
    expect(snap.innings[1].yetToBat).toEqual(['ARIF', 'NAHID']);
    expect(snap.innings[0].yetToBat).toEqual(['SUMON']);
  });

  it('batter lines carry strike rate and bowler lines economy', () => {
    const riyad = snap.innings[1].batting.find((b) => b.name === 'RIYAD');
    expect(riyad?.sr).toBe(165.52);
    const tamim = snap.innings[0].batting.find((b) => b.name === 'TAMIM');
    expect(tamim?.sr).toBe(155);
    expect(snap.current?.striker?.sr).toBe(165.52);
    const alamin2 = snap.innings[1].bowling.find((b) => b.name === 'ALAMIN');
    expect(alamin2?.econ).toBe(8.86);
    const alamin1 = snap.innings[0].bowling.find((b) => b.name === 'ALAMIN');
    expect(alamin1?.econ).toBe(9.5);
    expect(snap.current?.bowler?.econ).toBe(8.86);
  });

  it('per-innings overs and the FULL feed ride on each innings summary', () => {
    expect(snap.innings[1].overs).toEqual([
      { over: 17, runs: 11, wickets: 0, balls: ['1', '4', '6'], bowler: 'ALAMIN' },
    ]);
    expect(snap.innings[0].overs).toEqual([]);
    // Chronological (oldest first), unlike current.feed's newest-first window.
    expect(snap.innings[1].feed.map((f) => f.overText)).toEqual(['16.1', '16.2', '16.3']);
    expect(snap.innings[0].feed).toEqual([]);
    // current.feed remains the last-30 slice, newest first.
    expect(snap.current?.feed.map((f) => f.overText)).toEqual(['16.3', '16.2', '16.1']);
  });
});

describe('buildLiveSnapshot — first innings and completion', () => {
  it('first innings has no target, an innings-1 win% and a CRR status line', () => {
    const sc = chaseScorecard();
    sc.currentInnings = 1;
    sc.secondInnings = undefined;
    sc.firstInnings = innings({
      inningsNumber: 1,
      team: 'SULTANPUR',
      bowlingTeam: 'HUNGRY XI',
      totalRuns: 89,
      totalWickets: 2,
      totalBalls: 61,
      oversString: '10.1',
      players: [player('ROBIN', { runs: 37, balls: 24, fours: 3, sixes: 1 }), player('X', {})],
      bowlers: [bowler('Y', { ballsBowled: 12, runs: 18 })],
    });
    sc.teamA = 'SULTANPUR';
    const snap = buildLiveSnapshot(sc, []);
    expect(snap.current?.target).toBeNull();
    // Phase 2.3: innings 1 now carries the innings-1 model's win%
    // (89/2 off 61 balls of 20 overs is a strong position → > 50).
    expect(snap.current?.winPct).not.toBeNull();
    expect(snap.current?.winPct!).toBeGreaterThan(50);
    expect(snap.current?.winPct!).toBeLessThanOrEqual(98);
    expect(snap.statusLine).toContain('CRR');
  });

  it('completed match reports result and no predictor', () => {
    const sc = chaseScorecard();
    sc.status = 'COMPLETED';
    sc.result = 'PASASH won by 6 wickets';
    const snap = buildLiveSnapshot(sc, chaseEvents);
    expect(snap.status).toBe('completed');
    expect(snap.resultText).toBe('PASASH won by 6 wickets');
    expect(snap.statusLine).toBe('PASASH won by 6 wickets');
    expect(snap.current?.winPct).toBeNull();
  });
});

describe('ball text', () => {
  it('tokens distinguish wicket, wide, no-ball, byes', () => {
    expect(ballToken({ isWicket: true })).toBe('W');
    expect(ballToken({ isWide: true, totalRunsGained: 1 })).toBe('wd');
    expect(ballToken({ isWide: true, totalRunsGained: 3 })).toBe('2wd');
    expect(ballToken({ isNoBall: true, runsScored: 0 })).toBe('nb');
    expect(ballToken({ isByes: true, runsScored: 2 })).toBe('b2');
    expect(ballToken({ runsScored: 4 })).toBe('4');
  });

  it('feed text is factual and names striker/bowler', () => {
    expect(ballFeedText({ isWicket: true, striker: 'RIYAD', bowler: 'ALAMIN', dismissalType: 'bowled' }).text).toContain('ALAMIN removes RIYAD');
    expect(ballFeedText({ runsScored: 6, striker: 'RIYAD', bowler: 'ALAMIN' }).kind).toBe('six');
    expect(ballFeedText({ runsScored: 0, striker: 'RIYAD', bowler: 'ALAMIN' }).text).toContain('Dot ball');
  });
});

describe('shell wiring for the live route', () => {
  it('the shell 404 redirector knows the /live/ pattern', () => {
    const fs = require('node:fs') as typeof import('node:fs');
    const path = require('node:path') as typeof import('node:path');
    const script = fs.readFileSync(path.join(process.cwd(), 'scripts', 'build-shell.mjs'), 'utf8');
    expect(script).toContain("['/live/','/live/_/']");
  });
});

describe('predictChaseWinPct', () => {
  // Phase 3: the predictor is now a DLS-resource model (WASP
  // family) anchored on the first-innings total. `pos` builds an
  // input from a match position: target, current score, wickets
  // lost, balls left, innings length in balls.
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

  it('terminal states are exact: won 98, lost 2, level at the end 50', () => {
    // Target reached needs no anchor and stays 98 (unchanged).
    expect(predictChaseWinPct({ runsNeeded: 0, ballsLeft: 10, ballsBowled: 100, wicketsLeft: 5 })).toBe(98);
    // CHANGED in Phase 3: no balls left, 5 short used to return
    // null. The resource model resolves terminal states exactly —
    // the innings is over and lost, which is the bottom of the
    // scale (this also gives winPctByOver its true endpoint).
    expect(
      predictChaseWinPct({ runsNeeded: 5, ballsLeft: 0, ballsBowled: 120, wicketsLeft: 5, target: 180, wicketsLost: 4 }),
    ).toBe(2);
    // Scores level when the innings ends is a tie, not a loss.
    expect(
      predictChaseWinPct({ runsNeeded: 1, ballsLeft: 0, ballsBowled: 120, wicketsLeft: 5, target: 180, wicketsLost: 4 }),
    ).toBe(50);
    expect(
      predictChaseWinPct({ runsNeeded: 1, ballsLeft: 30, ballsBowled: 90, wicketsLeft: 0, target: 180, wicketsLost: 10 }),
    ).toBe(50);
  });

  it('a live state with no target anchor cannot be estimated', () => {
    expect(predictChaseWinPct({ runsNeeded: 40, ballsLeft: 30, ballsBowled: 90, wicketsLeft: 5 })).toBeNull();
  });

  it('easy chase scores high, impossible chase scores low', () => {
    // Same positions as the old heuristic's test; the inputs now
    // carry the resource anchor (target 160, true wickets lost).
    // The range assertions are unchanged.
    const easy = pos(160, 150, 2, 30, 120);
    const hard = pos(160, 100, 7, 6, 120);
    expect(easy!).toBeGreaterThan(70);
    expect(hard!).toBeLessThan(10);
  });

  it('very early chase stays near 50', () => {
    // 6/0 after one over chasing 186 — same assertion range as
    // before, now evaluated by the resource model at that state.
    const early = pos(186, 6, 0, 114, 120);
    expect(early!).toBeGreaterThanOrEqual(40);
    expect(early!).toBeLessThanOrEqual(60);
  });

  describe('resource-model scenario battery', () => {
    it('30 needed off 60 with 8 wickets in hand is a near-certain chase', () => {
      expect(pos(180, 150, 2, 60, 120)!).toBeGreaterThan(85);
    });

    it('60 needed off 12 with 3 wickets in hand is all but dead', () => {
      expect(pos(180, 120, 7, 12, 120)!).toBeLessThan(10);
    });

    it('a side exactly on the DLS par score sits at ~50', () => {
      // T20, 150 posted; the Standard Edition par after 10 overs
      // with 2 down is 68 (see the dlsPar tests). The old RRR
      // heuristic called this position 88 — it never accounted
      // for the resource already used.
      const pct = pos(151, 68, 2, 60, 120)!;
      expect(pct).toBeGreaterThanOrEqual(45);
      expect(pct).toBeLessThanOrEqual(55);
    });

    it('1 needed off 1 with 9 down is a genuine coin flip band', () => {
      // Any run wins, a wicket or a dot leaves the scores level —
      // the model must land in a sane middle band, not a point.
      const pct = pos(180, 179, 9, 1, 120)!;
      expect(pct).toBeGreaterThanOrEqual(40);
      expect(pct).toBeLessThanOrEqual(65);
    });

    it('equal required rates separate by scoring environment (resource scaling)', () => {
      // Both chases need 100 off 30, 2 down — identical RRR, so
      // the old formula returned the same number (2) for both.
      // The resource model anchors on the first innings: in the
      // 320 game the resource table expects steep late scoring
      // at that rate environment, so the chase stays alive (44);
      // in the 160 game the same ask is hopeless (2).
      const big = pos(320, 220, 2, 30, 120)!;
      const small = pos(160, 60, 2, 30, 120)!;
      expect(small).toBeLessThanOrEqual(5);
      expect(big).toBeGreaterThanOrEqual(35);
      expect(big).toBeLessThanOrEqual(55);
      expect(big).toBeGreaterThan(small);
    });

    it('the start state is model-evaluated, not a flat 50', () => {
      // No balls bowled: expected final = the first-innings total
      // itself, so the half-run tie correction pulls the number
      // just under 50 by an amount that shrinks as the target (and
      // with it the scoring variance) grows.
      const smallTarget = pos(41, 0, 0, 120, 120)!;
      const bigTarget = pos(401, 0, 0, 300, 300)!;
      expect(smallTarget).toBeGreaterThanOrEqual(44);
      expect(smallTarget).toBeLessThan(50);
      expect(bigTarget).toBeGreaterThan(smallTarget);
      expect(bigTarget).toBeLessThanOrEqual(50);
    });
  });

  describe('monotonicity sweeps', () => {
    const strictlyDecreasing = (values: (number | null)[]) => {
      for (const v of values) expect(v).not.toBeNull();
      for (let i = 1; i < values.length; i++) {
        expect(values[i]!).toBeLessThan(values[i - 1]!);
      }
    };

    it('falls strictly as runs needed rises (balls/wickets fixed)', () => {
      const values = [35, 50, 65, 80, 95, 110].map((needed) => pos(181, 181 - needed, 3, 60, 120));
      strictlyDecreasing(values);
    });

    it('falls strictly as balls left falls (runs/wickets fixed)', () => {
      const values = [90, 72, 54, 36, 18].map((ballsLeft) => pos(181, 111, 3, ballsLeft, 120));
      strictlyDecreasing(values);
    });

    it('falls strictly as wickets fall (runs/balls fixed)', () => {
      const values = [1, 2, 3, 4, 5, 6, 7, 8].map((lost) => pos(181, 121, lost, 60, 120));
      strictlyDecreasing(values);
    });
  });
});

describe('buildLiveSnapshot — Live Pro bug hunt fixes (M1/M2/L1/L5/L6)', () => {
  function undefinedPaths(value: unknown, path = '$'): string[] {
    if (value === undefined) return [path];
    if (Array.isArray(value)) return value.flatMap((v, i) => undefinedPaths(v, `${path}[${i}]`));
    if (value !== null && typeof value === 'object') {
      return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) =>
        undefinedPaths(v, `${path}.${k}`),
      );
    }
    return [];
  }

  it('M1: caps the points table at the 20 rows firestore.rules allows', () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({
      team: `TEAM ${i + 1}`,
      played: 3,
      won: 1,
      lost: 2,
      tied: 0,
      points: 2,
      nrr: 0,
    }));
    const snap = buildLiveSnapshot(chaseScorecard(), chaseEvents, { pointsTable: rows });
    expect(snap.pointsTable).toHaveLength(20);
    expect(snap.pointsTable?.[0].team).toBe('TEAM 1');
    expect(snap.pointsTable?.[19].team).toBe('TEAM 20');
    // A table within the cap passes through untouched.
    const small = buildLiveSnapshot(chaseScorecard(), chaseEvents, { pointsTable: rows.slice(0, 3) });
    expect(small.pointsTable).toHaveLength(3);
  });

  it('M2: clamps rules-capped strings (venue 120, tournamentName 120, teams 80, status/result 300, startedAt 40)', () => {
    const sc = chaseScorecard();
    sc.venue = 'V'.repeat(200);
    sc.teamA = 'A'.repeat(100);
    sc.status = 'COMPLETED';
    sc.result = 'R'.repeat(400);
    sc.createdAt = `2026-11-25T10:00:00.000Z${'x'.repeat(40)}`;
    const snap = buildLiveSnapshot(sc, chaseEvents, { tournamentName: 'T'.repeat(150) });
    expect(snap.venue).toHaveLength(120);
    expect(snap.tournamentName).toHaveLength(120);
    expect(snap.teamA).toHaveLength(80);
    expect(snap.teamB).toBe('PASASH');
    expect(snap.resultText).toHaveLength(300);
    expect(snap.statusLine).toHaveLength(300);
    expect(snap.startedAt).toHaveLength(40);
    expect(snap.formatLabel.length).toBeLessThanOrEqual(40);
    expect(snap.tossText!.length).toBeLessThanOrEqual(200);
    expect(undefinedPaths(snap)).toEqual([]);
  });

  it('L1: feed items sharing a millisecond keep their source log order', () => {
    const sc = chaseScorecard();
    sc.currentInnings = 1;
    sc.secondInnings = undefined;
    const penalty: DomainEvent = {
      eventId: 'ev-penalty',
      matchId: 'm1',
      version: 1,
      timestamp: 5000,
      type: 'PENALTY_AWARDED',
      payload: { runs: 5, awardedToBattingTeam: true },
    };
    const ball = ballEvent(
      { inningsNumber: 1, overNumber: 1, runsScored: 1, totalRunsGained: 1, isLegalBall: true, striker: 'TAMIM', bowler: 'ALAMIN' },
      5000,
    );
    // Penalty logged BEFORE the ball, same timestamp: log order wins.
    const snap = buildLiveSnapshot(sc, [penalty, ball]);
    expect(snap.innings[0].feed).toHaveLength(2);
    expect(snap.innings[0].feed[0].text).toContain('Penalty runs');
    expect(snap.innings[0].feed[1].text).not.toContain('Penalty runs');
    // And the reverse log order is honoured too.
    const snap2 = buildLiveSnapshot(sc, [ball, penalty]);
    expect(snap2.innings[0].feed[0].text).not.toContain('Penalty runs');
    expect(snap2.innings[0].feed[1].text).toContain('Penalty runs');
  });

  it('L5: an innings missing fallOfWickets/pastPartnerships still builds without throwing', () => {
    const sc = chaseScorecard();
    const inn2 = sc.secondInnings as unknown as Record<string, unknown>;
    delete inn2.fallOfWickets;
    delete inn2.pastPartnerships;
    let snap: ReturnType<typeof buildLiveSnapshot> | undefined;
    expect(() => {
      snap = buildLiveSnapshot(sc, chaseEvents);
    }).not.toThrow();
    expect(snap!.innings[1].fallOfWickets).toEqual([]);
    // Only the live current partnership remains.
    expect(snap!.innings[1].partnerships).toEqual([
      { batter1: 'RIYAD', batter2: 'SABBIR', runs: 71, balls: 43, active: true },
    ]);
    expect(undefinedPaths(snap)).toEqual([]);
  });

  it('L6: a selected bowler who has not bowled yet publishes bowler: null', () => {
    const sc = chaseScorecard();
    sc.currentInnings = 1;
    sc.secondInnings = undefined;
    const first = innings({
      inningsNumber: 1,
      team: 'HUNGRY XI',
      bowlingTeam: 'PASASH',
      players: [player('TAMIM', {}), player('HABIB', {})],
      bowlers: [bowler('ALAMIN', { ballsBowled: 0, runs: 0, wickets: 0 })],
      strikerIdx: 0,
      nonStrikerIdx: 1,
      currentBowlerIdx: 0,
    });
    sc.firstInnings = first;
    const snap = buildLiveSnapshot(sc, []);
    expect(snap.current).not.toBeNull();
    expect(snap.current?.bowler).toBeNull();
    // Once he has bowled, the line appears.
    first.bowlers[0].ballsBowled = 6;
    first.bowlers[0].runs = 9;
    const snap2 = buildLiveSnapshot(sc, []);
    expect(snap2.current?.bowler?.name).toBe('ALAMIN');
  });
});

describe('buildLiveSnapshot — over-summary bowler (Overs tab, 2026-12-01)', () => {
  function firstInningsOnlyScorecard(): MatchScorecard {
    const sc = chaseScorecard();
    sc.currentInnings = 1;
    sc.secondInnings = undefined;
    sc.firstInnings = innings({
      inningsNumber: 1,
      team: 'HUNGRY XI',
      bowlingTeam: 'PASASH',
      players: [player('TAMIM', {}), player('HABIB', {})],
      bowlers: [
        bowler('ALAMIN', { ballsBowled: 6, runs: 8, wickets: 0 }),
        bowler('HIMO', { ballsBowled: 3, runs: 7, wickets: 1 }),
      ],
      strikerIdx: 0,
      nonStrikerIdx: 1,
      currentBowlerIdx: 1,
    });
    return sc;
  }

  it('stamps each over with its own bowler, in current.overs too', () => {
    const ball = (
      overNumber: number,
      runsScored: number,
      bowlerName: string,
      ts: number,
      extra: Record<string, unknown> = {},
    ): DomainEvent =>
      ballEvent(
        {
          inningsNumber: 1,
          overNumber,
          runsScored,
          totalRunsGained: runsScored,
          isLegalBall: true,
          striker: 'TAMIM',
          bowler: bowlerName,
          ...extra,
        },
        ts,
      );
    const events: DomainEvent[] = [
      // Over 1 — ALAMIN: 1,0,4,1,2,0 = 8 runs.
      ball(1, 1, 'ALAMIN', 1000),
      ball(1, 0, 'ALAMIN', 2000),
      ball(1, 4, 'ALAMIN', 3000),
      ball(1, 1, 'ALAMIN', 4000),
      ball(1, 2, 'ALAMIN', 5000),
      ball(1, 0, 'ALAMIN', 6000),
      // Over 2 — HIMO: 6, W, 1 = 7 runs, 1 wicket. The third ball is
      // (incorrectly / injury-substitute) stamped ROBIN: the row
      // keeps the FIRST bowler of the over.
      ball(2, 6, 'HIMO', 7000),
      ball(2, 0, 'HIMO', 8000, { isWicket: true }),
      ball(2, 1, 'ROBIN', 9000),
    ];
    const snap = buildLiveSnapshot(firstInningsOnlyScorecard(), events);
    expect(snap.innings[0].overs).toEqual([
      { over: 1, runs: 8, wickets: 0, balls: ['1', '0', '4', '1', '2', '0'], bowler: 'ALAMIN' },
      { over: 2, runs: 7, wickets: 1, balls: ['6', 'W', '1'], bowler: 'HIMO' },
    ]);
    // current.overs is built by the same overSummaries() and
    // inherits the field.
    expect(snap.current?.overs.map((o) => o.bowler)).toEqual(['ALAMIN', 'HIMO']);
  });

  it('a penalty-only over publishes bowler: null (never undefined)', () => {
    const penalty: DomainEvent = {
      eventId: 'ev-penalty-only',
      matchId: 'm1',
      version: 1,
      timestamp: 5000,
      type: 'PENALTY_AWARDED',
      payload: { runs: 5, awardedToBattingTeam: true },
    };
    const snap = buildLiveSnapshot(firstInningsOnlyScorecard(), [penalty]);
    expect(snap.innings[0].overs).toEqual([
      { over: 1, runs: 5, wickets: 0, balls: [], bowler: null },
    ]);
    expect(snap.innings[0].overs[0].bowler).toBeNull();
  });
});

describe('buildLiveSnapshot — Phase 2.3 (commentary + innings-1 win%)', () => {
  function firstInningsScorecard(over: Partial<InningsData> = {}): MatchScorecard {
    const sc = chaseScorecard();
    sc.currentInnings = 1;
    sc.secondInnings = undefined;
    sc.firstInnings = innings({
      inningsNumber: 1,
      team: 'HUNGRY XI',
      bowlingTeam: 'PASASH',
      players: [player('TAMIM', {}), player('HABIB', {}), player('SUMON', {})],
      bowlers: [bowler('ALAMIN', {})],
      strikerIdx: 0,
      nonStrikerIdx: 1,
      ...over,
    });
    return sc;
  }

  const p23Ball = (
    inningsNumber: number,
    overNumber: number,
    runsScored: number,
    striker: string,
    ts: number,
    extra: Record<string, unknown> = {},
  ): DomainEvent =>
    ballEvent(
      {
        inningsNumber,
        overNumber,
        runsScored,
        totalRunsGained: runsScored,
        isLegalBall: true,
        striker,
        bowler: 'ALAMIN',
        ...extra,
      },
      ts,
    );

  // Over 1: TAMIM 4, 1, bowled; HABIB 6, 1, 2 — 14/1.
  const overOneEvents: DomainEvent[] = [
    p23Ball(1, 1, 4, 'TAMIM', 1000),
    p23Ball(1, 1, 1, 'TAMIM', 2000),
    p23Ball(1, 1, 0, 'TAMIM', 3000, { isWicket: true, dismissalType: 'Bowled', dismissedBatter: 'TAMIM' }),
    p23Ball(1, 1, 6, 'HABIB', 4000),
    p23Ball(1, 1, 1, 'HABIB', 5000),
    p23Ball(1, 1, 2, 'HABIB', 6000),
  ];

  it('attaches EN/BN commentary to the current innings feed items', () => {
    const sc = firstInningsScorecard({ totalRuns: 14, totalWickets: 1, totalBalls: 6, oversString: '1.0' });
    const snap = buildLiveSnapshot(sc, overOneEvents);
    const feed = snap.innings[0].feed;
    expect(feed).toHaveLength(6);
    for (const item of feed) {
      expect(typeof item.commentaryEn).toBe('string');
      expect(item.commentaryEn!.length).toBeGreaterThan(0);
      expect(typeof item.commentaryBn).toBe('string');
      expect(item.commentaryBn!.length).toBeGreaterThan(0);
      expect(item.commentaryKind).toBeDefined();
    }
    expect(feed.map((f) => f.commentaryKind)).toEqual(['four', 'runs', 'wicket', 'six', 'runs', 'runs']);
    // The over-end summary rides on the over's last ball only.
    expect(feed[5].commentaryOverEndEn).toContain('End of over 1');
    expect(feed[5].commentaryOverEndBn).toBeTruthy();
    expect(feed[0].commentaryOverEndEn).toBeUndefined();
    // current.feed (the Live tab's last-30 window) carries it too.
    expect(snap.current?.feed).toHaveLength(6);
    expect(snap.current?.feed.every((f) => f.commentaryEn && f.commentaryBn)).toBe(true);
  });

  it('leaves a completed innings feed commentary-free', () => {
    const events: DomainEvent[] = [
      p23Ball(1, 1, 4, 'TAMIM', 1000),
      p23Ball(1, 1, 1, 'TAMIM', 2000),
      p23Ball(2, 17, 1, 'SABBIR', 3000),
      p23Ball(2, 17, 4, 'RIYAD', 4000),
    ];
    const snap = buildLiveSnapshot(chaseScorecard(), events);
    expect(snap.innings[0].feed.length).toBeGreaterThan(0);
    for (const item of snap.innings[0].feed) {
      expect('commentaryEn' in item).toBe(false);
      expect('commentaryBn' in item).toBe(false);
      expect('commentaryKind' in item).toBe(false);
    }
    expect(snap.innings[1].feed.length).toBeGreaterThan(0);
    expect(snap.innings[1].feed.every((f) => f.commentaryEn && f.commentaryBn)).toBe(true);
  });

  it('emits the innings-1 winPctByOver series from the innings-1 model', () => {
    const events: DomainEvent[] = [];
    let ts = 1000;
    for (let over = 1; over <= 2; over++) {
      for (let b = 0; b < 6; b++) {
        events.push(p23Ball(1, over, 1, b % 2 === 0 ? 'TAMIM' : 'HABIB', ts));
        ts += 1000;
      }
    }
    const sc = firstInningsScorecard({ totalRuns: 12, totalWickets: 0, totalBalls: 12, oversString: '2.0' });
    const snap = buildLiveSnapshot(sc, events);
    expect(snap.innings[0].winPctByOver).toEqual([
      predictInnings1WinPct({ runs: 6, wicketsLost: 0, ballsBowled: 6, totalOvers: 20, isSuperOver: false }),
      predictInnings1WinPct({ runs: 12, wicketsLost: 0, ballsBowled: 12, totalOvers: 20, isSuperOver: false }),
    ]);
    // The header value is the same model at the live state.
    expect(snap.current?.winPct).toBe(
      predictInnings1WinPct({ runs: 12, wicketsLost: 0, ballsBowled: 12, totalOvers: 20, isSuperOver: false }),
    );
  });

  it('declines innings-1 win% for a Super Over', () => {
    const sc = firstInningsScorecard({ totalRuns: 14, totalWickets: 1, totalBalls: 6, oversString: '1.0' });
    sc.advancedSettings = { ...sc.advancedSettings, isSuperOver: true };
    const snap = buildLiveSnapshot(sc, overOneEvents);
    expect(snap.current?.winPct).toBeNull();
    expect(snap.innings[0].winPctByOver).toBeNull();
  });

  it('keeps a 50-over innings with full commentary well under the Firestore 1MB limit', () => {
    const events: DomainEvent[] = [];
    let ts = 1000;
    let runs = 0;
    const pattern = [1, 0, 2, 1, 4, 0];
    for (let over = 1; over <= 50; over++) {
      for (let b = 0; b < 6; b++) {
        const r = pattern[b];
        runs += r;
        events.push(p23Ball(1, over, r, over % 2 === 1 ? 'TAMIM' : 'HABIB', ts));
        ts += 1000;
      }
    }
    const sc = firstInningsScorecard({ totalRuns: runs, totalWickets: 0, totalBalls: 300, oversString: '50.0' });
    sc.totalOvers = 50;
    const snap = buildLiveSnapshot(sc, events);
    // Commentary really is attached across the whole innings.
    expect(snap.innings[0].feed).toHaveLength(300);
    expect(snap.innings[0].feed.every((f) => f.commentaryEn && f.commentaryBn)).toBe(true);
    const bytes = JSON.stringify(snap).length;
    // Measured 2026-12-04: 102,847 bytes (~10% of the limit) for
    // the worst case — a full 50-over innings, every ball carrying
    // EN+BN commentary plus 50 over-end summaries.
    expect(bytes).toBeLessThan(1_000_000);
  });
});

describe('buildLiveSnapshot — Phase 3.2 (umpire view totalOvers)', () => {
  it('publishes the match allocation inside current (chase state)', () => {
    const snap = buildLiveSnapshot(chaseScorecard(), chaseEvents);
    expect(snap.current?.totalOvers).toBe(20);
  });

  it('publishes it in a first-innings state too', () => {
    const sc = chaseScorecard();
    sc.currentInnings = 1;
    sc.secondInnings = undefined;
    const snap = buildLiveSnapshot(sc, []);
    expect(snap.current?.totalOvers).toBe(20);
  });

  it('keeps the key ABSENT (never undefined) when the allocation is not sane', () => {
    const zero = chaseScorecard();
    zero.totalOvers = 0;
    const snapZero = buildLiveSnapshot(zero, chaseEvents);
    expect(snapZero.current).not.toBeNull();
    expect('totalOvers' in (snapZero.current as object)).toBe(false);
    expect(snapZero.current?.totalOvers).toBeUndefined();

    const missing = chaseScorecard();
    (missing as { totalOvers?: number }).totalOvers = undefined;
    const snapMissing = buildLiveSnapshot(missing, chaseEvents);
    expect('totalOvers' in (snapMissing.current as object)).toBe(false);
  });
});
