/**
 * Bug Hunt 4, Wave B — B-LOW-5 (Manhattan half): two DISTINCT
 * players sharing one name in an innings were merged into a
 * single Batsman Manhattan entry because replayDetail keyed the
 * per-over runs by striker name alone.
 *
 * The fix mirrors aggregateWagonByBatter's spell split: payloads
 * carry no player id, but a dismissed batter cannot bat again in
 * the innings, so a dismissal of a name closes its spell and the
 * name's next ball opens a NEW batterOvers entry (duplicate
 * display names, like the scorecard's two lines). Retired Hurt
 * never closes a spell — the batter may resume.
 *
 * Known limitation, deliberately NOT pinned as correct: two
 * same-named batters at the crease together with no dismissal of
 * that name between their balls still share one entry — name-only
 * payloads cannot tell them apart.
 */
import { describe, expect, it } from 'vitest';
import type { Bowler, DomainEvent, InningsData, MatchScorecard, Player } from '../domain/cricket/types';
import { buildLiveSnapshot } from '../domain/live/buildLiveSnapshot';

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

let tsCounter = 1_700_100_000_000;
function ball(payload: Record<string, unknown>): DomainEvent {
  tsCounter += 1000;
  return {
    eventId: `ev-${tsCounter}`,
    matchId: 'm-waveb',
    version: 1,
    timestamp: tsCounter,
    type: 'BALL_SCORED',
    payload,
  };
}

function scorecard(over: Partial<MatchScorecard> = {}): MatchScorecard {
  return {
    id: 'm-waveb',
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

/** One legal ball, shorthand. */
const legal = (
  overNumber: number,
  runsScored: number,
  striker: string,
  bowlerName: string,
  extra: Record<string, unknown> = {},
): DomainEvent =>
  ball({
    inningsNumber: 1,
    overNumber,
    runsScored,
    totalRunsGained: runsScored,
    isLegalBall: true,
    striker,
    bowler: bowlerName,
    ...extra,
  });

const sum = (xs: number[]): number => xs.reduce((s, r) => s + r, 0);

describe('Bug Hunt 4 Wave B — same-name batters in the Manhattan (B-LOW-5)', () => {
  it('a dismissal splits the name: RAHIM #1 (10 in over 1, bowled) vs RAHIM #2 (20 in over 3)', () => {
    const events: DomainEvent[] = [
      // Over 1 — RAHIM #1 makes 10 and is bowled.
      legal(1, 4, 'RAHIM', 'BW'),
      legal(1, 6, 'RAHIM', 'BW'),
      legal(1, 0, 'RAHIM', 'BW', { isWicket: true, dismissalType: 'Bowled', dismissedBatter: 'RAHIM' }),
      legal(1, 2, 'KARIM', 'BW'),
      legal(1, 1, 'KARIM', 'BW'),
      legal(1, 0, 'TANVIR', 'BW'),
      // Over 2 — no RAHIM at the crease.
      legal(2, 1, 'KARIM', 'BW'),
      legal(2, 4, 'TANVIR', 'BW'),
      legal(2, 1, 'TANVIR', 'BW'),
      legal(2, 0, 'KARIM', 'BW'),
      legal(2, 2, 'TANVIR', 'BW'),
      legal(2, 1, 'KARIM', 'BW'),
      // Over 3 — a DIFFERENT RAHIM makes 20.
      legal(3, 6, 'RAHIM', 'BW'),
      legal(3, 6, 'RAHIM', 'BW'),
      legal(3, 1, 'KARIM', 'BW'),
      legal(3, 4, 'RAHIM', 'BW'),
      legal(3, 4, 'RAHIM', 'BW'),
      legal(3, 0, 'KARIM', 'BW'),
    ];
    const inn = innings({
      totalRuns: 43,
      totalWickets: 1,
      totalBalls: 18,
      oversString: '3.0',
      players: [
        player('p-RAHIM-1', 'RAHIM', { runs: 10, balls: 3, isDismissed: true, dismissalText: 'b BW' }),
        player('p-KARIM', 'KARIM', { runs: 6, balls: 7 }),
        player('p-TANVIR', 'TANVIR', { runs: 7, balls: 4 }),
        player('p-RAHIM-2', 'RAHIM', { runs: 20, balls: 4 }),
      ],
      bowlers: [bowler('BW', { ballsBowled: 18, runs: 43, wickets: 1 })],
    });
    const summary = buildLiveSnapshot(scorecard({ firstInnings: inn }), events).innings[0];

    expect(summary.batterOvers).toEqual([
      { name: 'RAHIM', runsByOver: [10, 0, 0] },
      { name: 'KARIM', runsByOver: [3, 2, 1] },
      { name: 'TANVIR', runsByOver: [0, 7, 0] },
      { name: 'RAHIM', runsByOver: [0, 0, 20] },
    ]);

    // Each RAHIM entry sums to its OWN scorecard line, in order.
    const rahims = (summary.batterOvers ?? []).filter((e) => e.name === 'RAHIM');
    const rahimCard = summary.batting.filter((b) => b.name === 'RAHIM');
    expect(rahims).toHaveLength(2);
    expect(rahimCard.map((b) => b.runs)).toEqual([10, 20]);
    expect(rahims.map((e) => sum(e.runsByOver))).toEqual(rahimCard.map((b) => b.runs));
  });

  it('a retired-hurt batter returning later keeps ONE entry (no split)', () => {
    const events: DomainEvent[] = [
      // Over 1 — RAHIM makes 5, then retires hurt.
      legal(1, 4, 'RAHIM', 'BW'),
      legal(1, 1, 'RAHIM', 'BW'),
      ball({
        inningsNumber: 1,
        overNumber: 1,
        runsScored: 0,
        totalRunsGained: 0,
        striker: 'RAHIM',
        bowler: 'BW',
        isWicket: true,
        dismissalType: 'Retired Hurt',
        dismissedBatter: 'RAHIM',
      }),
      legal(1, 2, 'KARIM', 'BW'),
      legal(1, 0, 'KARIM', 'BW'),
      legal(1, 1, 'KARIM', 'BW'),
      // Over 2 — RAHIM still off the field.
      legal(2, 1, 'KARIM', 'BW'),
      legal(2, 6, 'TANVIR', 'BW'),
      legal(2, 0, 'TANVIR', 'BW'),
      legal(2, 2, 'KARIM', 'BW'),
      legal(2, 1, 'TANVIR', 'BW'),
      legal(2, 0, 'KARIM', 'BW'),
      // Over 3 — RAHIM resumes and adds 12 to the SAME spell.
      legal(3, 6, 'RAHIM', 'BW'),
      legal(3, 2, 'RAHIM', 'BW'),
      legal(3, 1, 'KARIM', 'BW'),
      legal(3, 4, 'RAHIM', 'BW'),
      legal(3, 0, 'TANVIR', 'BW'),
      legal(3, 1, 'KARIM', 'BW'),
    ];
    const inn = innings({
      totalRuns: 32,
      totalWickets: 0,
      totalBalls: 18,
      oversString: '3.0',
      players: [
        player('p-RAHIM', 'RAHIM', { runs: 17, balls: 6 }),
        player('p-KARIM', 'KARIM', { runs: 8, balls: 8 }),
        player('p-TANVIR', 'TANVIR', { runs: 7, balls: 4 }),
      ],
      bowlers: [bowler('BW', { ballsBowled: 18, runs: 32 })],
    });
    const summary = buildLiveSnapshot(scorecard({ firstInnings: inn }), events).innings[0];

    const rahims = (summary.batterOvers ?? []).filter((e) => e.name === 'RAHIM');
    expect(rahims).toHaveLength(1);
    expect(rahims[0].runsByOver).toEqual([5, 0, 12]);
    expect(sum(rahims[0].runsByOver)).toBe(17);
  });

  it('a non-striker run out closes the NON-STRIKER’s spell; the striker’s entry continues', () => {
    const events: DomainEvent[] = [
      // Over 1 — KARIM #1 faces two balls; RAHIM is the striker
      // when KARIM #1 is run out at the non-striker's end.
      legal(1, 4, 'RAHIM', 'BW'),
      legal(1, 2, 'KARIM', 'BW'),
      legal(1, 3, 'RAHIM', 'BW'),
      legal(1, 1, 'RAHIM', 'BW', { isWicket: true, dismissalType: 'Run Out', dismissedBatter: 'KARIM' }),
      legal(1, 0, 'RAHIM', 'BW'),
      legal(1, 1, 'TANVIR', 'BW'),
      // Over 2 — a DIFFERENT KARIM arrives and scores 12.
      legal(2, 6, 'KARIM', 'BW'),
      legal(2, 1, 'TANVIR', 'BW'),
      legal(2, 4, 'KARIM', 'BW'),
      legal(2, 0, 'TANVIR', 'BW'),
      legal(2, 2, 'KARIM', 'BW'),
      legal(2, 1, 'TANVIR', 'BW'),
    ];
    const inn = innings({
      totalRuns: 25,
      totalWickets: 1,
      totalBalls: 12,
      oversString: '2.0',
      players: [
        player('p-RAHIM', 'RAHIM', { runs: 8, balls: 4 }),
        player('p-KARIM-1', 'KARIM', { runs: 2, balls: 1, isDismissed: true, dismissalText: 'run out' }),
        player('p-TANVIR', 'TANVIR', { runs: 3, balls: 4 }),
        player('p-KARIM-2', 'KARIM', { runs: 12, balls: 3 }),
      ],
      bowlers: [bowler('BW', { ballsBowled: 12, runs: 25, wickets: 0 })],
    });
    const summary = buildLiveSnapshot(scorecard({ firstInnings: inn }), events).innings[0];

    expect(summary.batterOvers).toEqual([
      // The striker's spell runs straight through the run-out
      // ball (his completed run counts) and the ball after it.
      { name: 'RAHIM', runsByOver: [8, 0] },
      { name: 'KARIM', runsByOver: [2, 0] },
      { name: 'TANVIR', runsByOver: [1, 2] },
      { name: 'KARIM', runsByOver: [0, 12] },
    ]);

    const karims = (summary.batterOvers ?? []).filter((e) => e.name === 'KARIM');
    const karimCard = summary.batting.filter((b) => b.name === 'KARIM');
    expect(karims).toHaveLength(2);
    expect(karimCard.map((b) => b.runs)).toEqual([2, 12]);
    expect(karims.map((e) => sum(e.runsByOver))).toEqual(karimCard.map((b) => b.runs));
  });
});
