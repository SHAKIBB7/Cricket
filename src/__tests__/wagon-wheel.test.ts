/**
 * Wagon Wheel (Phase 4) — persistence, attach, edit preservation,
 * aggregation and live-builder coverage.
 *
 * The zone model is semantic (0 Third Man … 7 Fine Leg, relative
 * to the batter); the payload field is `shotZone` on BallInput,
 * stamped onto the BALL_SCORED payload and its ballInput so replay
 * reproduces it exactly.
 */
import { describe, expect, it, vi } from 'vitest';
import type {
  Bowler,
  DomainEvent,
  InningsData,
  MatchScorecard,
  Player,
} from '../domain/cricket/types';
import { EventSourcedMatchEngine } from '../domain/cricket/match-engine/EventSourcedMatchEngine';
import {
  aggregateWagonByBatter,
  aggregateWagonFromEvents,
  aggregateWagonFromEventsForTeam,
  inningsBattingTeams,
  isValidShotZone,
  normalizeShotZone,
  shotZoneCenterAngle,
  strongestZone,
} from '../domain/cricket/wagonWheel';
import { buildLiveSnapshot } from '../domain/live/buildLiveSnapshot';

const eventsByMatch = vi.hoisted(() => ({ map: new Map<string, DomainEvent[]>() }));

vi.mock('@/infrastructure/storage/MatchRepository', () => ({
  MatchRepository: {
    getEventsForMatch: async (id: string) => eventsByMatch.map.get(id) ?? [],
  },
}));

import { loadCareerWagon } from '../features/players/wagonStats';

function makeEngine(extra: Record<string, unknown> = {}) {
  return new EventSourcedMatchEngine({
    teamA: 'Alpha',
    teamB: 'Beta',
    tossWinner: 'Alpha',
    tossDecision: 'Batting',
    totalOvers: 10,
    strikerName: 'Riyad',
    nonStrikerName: 'Partna',
    bowlerName: 'Bowl',
    ...extra,
  } as never);
}

function scoredBalls(engine: EventSourcedMatchEngine): DomainEvent[] {
  return engine.events.filter((e) => e.type === 'BALL_SCORED');
}

describe('wagon wheel — zone validation', () => {
  it('accepts integers 0..7 only', () => {
    for (let z = 0; z <= 7; z++) expect(isValidShotZone(z)).toBe(true);
    for (const bad of [-1, 8, 2.5, '3', null, undefined, NaN, {}]) {
      expect(isValidShotZone(bad)).toBe(false);
      expect(normalizeShotZone(bad)).toBeUndefined();
    }
    expect(normalizeShotZone(4)).toBe(4);
  });

  it('maps zones to striker-viewpoint wedge centres (off side right for a right-hander)', () => {
    expect(shotZoneCenterAngle(3, false)).toBe(22.5); // Long Off
    expect(shotZoneCenterAngle(2, false)).toBe(67.5); // Cover
    expect(shotZoneCenterAngle(0, false)).toBe(157.5); // Third Man
    expect(shotZoneCenterAngle(7, false)).toBe(202.5); // Fine Leg
    expect(shotZoneCenterAngle(4, false)).toBe(337.5); // Long On
    // Mirrored for a left-hander; the semantic zone is unchanged.
    expect(shotZoneCenterAngle(2, true)).toBe(292.5);
    expect(shotZoneCenterAngle(3, true)).toBe(337.5);
  });
});

describe('wagon wheel — engine persistence', () => {
  it('a scored ball with a zone persists it in the event payload and ballInput', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 4, shotZone: 2 });
    const balls = scoredBalls(engine);
    expect(balls).toHaveLength(1);
    expect(balls[0].payload.shotZone).toBe(2);
    expect((balls[0].payload.ballInput as { shotZone?: number }).shotZone).toBe(2);
  });

  it('a skipped zone leaves the payload exactly as before (no key at all)', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 1 });
    const [ball] = scoredBalls(engine);
    expect('shotZone' in ball.payload).toBe(false);
    expect('shotZone' in (ball.payload.ballInput as object)).toBe(false);
  });

  it('out-of-range zones are ignored at the boundary, never thrown on', () => {
    const engine = makeEngine();
    for (const bad of [8, -1, 2.5, '3' as never, NaN]) {
      expect(() => engine.scoreBall({ runsScored: 1, shotZone: bad })).not.toThrow();
    }
    for (const ball of scoredBalls(engine)) {
      expect('shotZone' in ball.payload).toBe(false);
    }
  });

  it('replay reproduces the zone from ballInput', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 6, shotZone: 5 });
    engine.scoreBall({ runsScored: 0 });
    const replayed = EventSourcedMatchEngine.fromEvents(engine.events);
    const balls = scoredBalls(replayed);
    expect(balls[0].payload.shotZone).toBe(5);
    expect('shotZone' in balls[1].payload).toBe(false);
  });

  it('undo removes the zoned ball (and its zone) with the ball', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 4, shotZone: 2 });
    expect(engine.undo()).toBe(true);
    expect(scoredBalls(engine)).toHaveLength(0);
  });
});

describe('wagon wheel — setBallShotZone (post-score attach)', () => {
  it('attaches a zone to an already-scored ball in both payload spots', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 2 });
    engine.scoreBall({ runsScored: 4 });
    expect(engine.setBallShotZone(1, 1, 0)).toBe(true);
    const balls = scoredBalls(engine);
    expect('shotZone' in balls[0].payload).toBe(false);
    expect(balls[1].payload.shotZone).toBe(0);
    expect((balls[1].payload.ballInput as { shotZone?: number }).shotZone).toBe(0);
    // And a replay of the mutated log keeps it.
    const replayed = EventSourcedMatchEngine.fromEvents(engine.events);
    expect(scoredBalls(replayed)[1].payload.shotZone).toBe(0);
  });

  it('clears a zone with undefined and rejects bad index / zone', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 2, shotZone: 3 });
    expect(engine.setBallShotZone(1, 0, undefined)).toBe(true);
    expect('shotZone' in scoredBalls(engine)[0].payload).toBe(false);
    expect(engine.setBallShotZone(1, 5, 2)).toBe(false);
    expect(engine.setBallShotZone(1, 0, 9)).toBe(false);
    expect(engine.setBallShotZone(3, 0, 2)).toBe(false);
  });

  it('refuses to stamp a zone on a wide, byes or leg-byes (D-LOW-2)', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 0, isWide: true });
    engine.scoreBall({ runsScored: 2, isByes: true });
    engine.scoreBall({ runsScored: 1, isLegByes: true });
    expect(engine.setBallShotZone(1, 0, 2)).toBe(false);
    expect(engine.setBallShotZone(1, 1, 2)).toBe(false);
    expect(engine.setBallShotZone(1, 2, 2)).toBe(false);
    for (const ball of scoredBalls(engine)) {
      expect('shotZone' in ball.payload).toBe(false);
      expect('shotZone' in (ball.payload.ballInput as object)).toBe(false);
    }
  });

  it('still stamps a zone on a no-ball with bat runs (an eligible ball)', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 2, isNoBall: true });
    expect(engine.setBallShotZone(1, 0, 5)).toBe(true);
    expect(scoredBalls(engine)[0].payload.shotZone).toBe(5);
  });
});

describe('wagon wheel — historical ball edit preservation', () => {
  it('an edit that does not mention the zone keeps the stored zone', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 4, shotZone: 3 });
    engine.scoreBall({ runsScored: 1 });
    const ok = engine.editHistoricalBall(0, 1, { runsScored: 2 });
    expect(ok).toBe(true);
    const [edited] = scoredBalls(engine);
    expect(edited.payload.runsScored).toBe(2);
    expect(edited.payload.shotZone).toBe(3);
    expect((edited.payload.ballInput as { shotZone?: number }).shotZone).toBe(3);
  });

  it('an edit can move the zone when it supplies a new one', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 4, shotZone: 3 });
    expect(engine.editHistoricalBall(0, 1, { runsScored: 4, shotZone: 6 })).toBe(true);
    expect(scoredBalls(engine)[0].payload.shotZone).toBe(6);
  });

  it('converting a bat ball to a wide DROPS the zone, and it stays dropped (D-LOW-1)', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 4, shotZone: 2 });
    expect(engine.editHistoricalBall(0, 1, { runsScored: 0, isWide: true })).toBe(true);
    const [wide] = scoredBalls(engine);
    expect(wide.payload.isWide).toBe(true);
    expect('shotZone' in wide.payload).toBe(false);
    expect('shotZone' in (wide.payload.ballInput as object)).toBe(false);
    // Converting back to a legal ball must NOT resurrect the zone —
    // the modal pre-fills from the stored ball and shows none.
    expect(engine.editHistoricalBall(0, 1, { runsScored: 4 })).toBe(true);
    const [back] = scoredBalls(engine);
    expect(back.payload.isWide).toBe(false);
    expect('shotZone' in back.payload).toBe(false);
    expect('shotZone' in (back.payload.ballInput as object)).toBe(false);
  });

  it('converting a bat ball to byes or leg-byes also drops the zone (D-LOW-1)', () => {
    const byes = makeEngine();
    byes.scoreBall({ runsScored: 4, shotZone: 2 });
    expect(byes.editHistoricalBall(0, 1, { runsScored: 2, isByes: true })).toBe(true);
    expect('shotZone' in scoredBalls(byes)[0].payload).toBe(false);

    const legByes = makeEngine();
    legByes.scoreBall({ runsScored: 4, shotZone: 2 });
    expect(legByes.editHistoricalBall(0, 1, { runsScored: 1, isLegByes: true })).toBe(true);
    expect('shotZone' in scoredBalls(legByes)[0].payload).toBe(false);
  });

  it('a runs-only edit (4 → 6) that never touches the zone keeps it (D-LOW-1)', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 4, shotZone: 2 });
    expect(engine.editHistoricalBall(0, 1, { runsScored: 6 })).toBe(true);
    const [edited] = scoredBalls(engine);
    expect(edited.payload.runsScored).toBe(6);
    expect(edited.payload.shotZone).toBe(2);
  });
});

function ballEvent(payload: Record<string, unknown>, ts: number): DomainEvent {
  return {
    eventId: `ev-${ts}`,
    matchId: 'm1',
    version: 1,
    timestamp: ts,
    type: 'BALL_SCORED',
    payload,
  };
}

/** RIYAD: Cover 4 + Cover 2 + Midwicket 6 + (no-ball) Point 3 off
 * the bat; a zoned wide, bye and leg-bye that must NOT count; one
 * unzoned single. SABBIR: Third Man 1. */
const wagonEvents: DomainEvent[] = [
  ballEvent({ inningsNumber: 1, runsScored: 4, shotZone: 2, striker: 'RIYAD' }, 1),
  ballEvent({ inningsNumber: 1, runsScored: 2, shotZone: 2, striker: 'RIYAD' }, 2),
  ballEvent({ inningsNumber: 1, runsScored: 6, shotZone: 5, striker: 'RIYAD' }, 3),
  ballEvent({ inningsNumber: 1, runsScored: 3, isNoBall: true, shotZone: 1, striker: 'RIYAD' }, 4),
  ballEvent({ inningsNumber: 1, runsScored: 0, isWide: true, totalRunsGained: 1, shotZone: 2, striker: 'RIYAD' }, 5),
  ballEvent({ inningsNumber: 1, runsScored: 2, isByes: true, shotZone: 2, striker: 'RIYAD' }, 6),
  ballEvent({ inningsNumber: 1, runsScored: 1, isLegByes: true, shotZone: 5, striker: 'RIYAD' }, 7),
  ballEvent({ inningsNumber: 1, runsScored: 1, striker: 'RIYAD' }, 8),
  ballEvent({ inningsNumber: 1, runsScored: 1, shotZone: 0, striker: 'SABBIR' }, 9),
  ballEvent({ inningsNumber: 1, runsScored: 9, shotZone: 12, striker: 'RIYAD' }, 10),
];

describe('wagon wheel — aggregation', () => {
  it('credits only off-the-bat zoned balls, per zone, exactly', () => {
    const agg = aggregateWagonFromEvents(wagonEvents, new Set(['RIYAD']));
    expect(agg).not.toBeNull();
    expect(agg!.runsByZone).toEqual([0, 3, 6, 0, 0, 6, 0, 0]);
    expect(agg!.shotsByZone).toEqual([0, 1, 2, 0, 0, 1, 0, 0]);
    expect(agg!.totalRuns).toBe(15);
    expect(agg!.totalShots).toBe(4);
  });

  it('matches batter names case-insensitively through cleaned variants', () => {
    const agg = aggregateWagonFromEvents(wagonEvents, new Set(['riyad']));
    expect(agg!.totalShots).toBe(4);
  });

  it('returns null when no zoned shot exists', () => {
    expect(aggregateWagonFromEvents(wagonEvents, new Set(['NOBODY']))).toBeNull();
    expect(aggregateWagonFromEvents([], undefined)).toBeNull();
  });

  it('per-batter aggregation keeps first-appearance order and exact shares', () => {
    const byBatter = aggregateWagonByBatter(
      wagonEvents.map((e) => e.payload as never),
    );
    expect(byBatter).not.toBeNull();
    expect(byBatter!.map((b) => b.name)).toEqual(['RIYAD', 'SABBIR']);
    expect(byBatter![0].runsByZone).toEqual([0, 3, 6, 0, 0, 6, 0, 0]);
    expect(byBatter![0].shots).toBe(4);
    expect(byBatter![1].runsByZone).toEqual([1, 0, 0, 0, 0, 0, 0, 0]);
    expect(byBatter![1].shotsByZone).toEqual([1, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('two same-named batters in one innings get separate entries once the first is out (B-LOW-5)', () => {
    // RAHIM #1 scores 10 through Cover in over 1 and is bowled;
    // a DIFFERENT RAHIM scores 20 through Midwicket in over 3.
    // Name-only keying merged them into one 30-run entry.
    const payloads = [
      { inningsNumber: 1, overNumber: 1, runsScored: 4, shotZone: 2, striker: 'RAHIM' },
      { inningsNumber: 1, overNumber: 1, runsScored: 6, shotZone: 2, striker: 'RAHIM' },
      {
        inningsNumber: 1,
        overNumber: 1,
        runsScored: 0,
        striker: 'RAHIM',
        isWicket: true,
        dismissalType: 'Bowled',
        dismissedBatter: 'RAHIM',
      },
      { inningsNumber: 1, overNumber: 3, runsScored: 6, shotZone: 5, striker: 'RAHIM' },
      { inningsNumber: 1, overNumber: 3, runsScored: 6, shotZone: 5, striker: 'RAHIM' },
      { inningsNumber: 1, overNumber: 3, runsScored: 4, shotZone: 5, striker: 'RAHIM' },
      { inningsNumber: 1, overNumber: 3, runsScored: 4, shotZone: 5, striker: 'RAHIM' },
    ];
    const byBatter = aggregateWagonByBatter(payloads as never);
    expect(byBatter).not.toBeNull();
    expect(byBatter!).toHaveLength(2);
    // Duplicate display names, mirroring the scorecard's two lines.
    expect(byBatter![0].name).toBe('RAHIM');
    expect(byBatter![1].name).toBe('RAHIM');
    expect(byBatter![0].runsByZone[2]).toBe(10);
    expect(byBatter![0].shots).toBe(2);
    expect(byBatter![1].runsByZone[5]).toBe(20);
    expect(byBatter![1].shots).toBe(4);
  });

  it('a non-striker run out also closes that name\'s spell (B-LOW-5)', () => {
    const payloads = [
      { inningsNumber: 1, runsScored: 4, shotZone: 2, striker: 'RAHIM' },
      // RAHIM is run out at the non-striker's end off OTHER's ball.
      {
        inningsNumber: 1,
        runsScored: 1,
        striker: 'OTHER',
        isWicket: true,
        dismissalType: 'Run Out',
        dismissedBatter: 'RAHIM',
      },
      { inningsNumber: 1, runsScored: 6, shotZone: 5, striker: 'RAHIM' },
    ];
    const byBatter = aggregateWagonByBatter(payloads as never);
    expect(byBatter!).toHaveLength(2);
    expect(byBatter![0].runsByZone[2]).toBe(4);
    expect(byBatter![1].runsByZone[5]).toBe(6);
  });

  it('a retired-hurt spell is NOT split — the batter may resume (B-LOW-5)', () => {
    const payloads = [
      { inningsNumber: 1, runsScored: 4, shotZone: 2, striker: 'RAHIM' },
      {
        inningsNumber: 1,
        runsScored: 0,
        striker: 'RAHIM',
        isWicket: true,
        dismissalType: 'Retired Hurt',
        dismissedBatter: 'RAHIM',
      },
      { inningsNumber: 1, runsScored: 6, shotZone: 2, striker: 'RAHIM' },
    ];
    const byBatter = aggregateWagonByBatter(payloads as never);
    expect(byBatter!).toHaveLength(1);
    expect(byBatter![0].runsByZone[2]).toBe(10);
    expect(byBatter![0].shots).toBe(2);
  });

  it('strongest zone breaks a runs tie by shots and reports the exact share', () => {
    const agg = aggregateWagonFromEvents(wagonEvents, new Set(['RIYAD']))!;
    const s = strongestZone(agg);
    // Cover 6 runs / 2 shots beats Midwicket 6 runs / 1 shot.
    expect(s).toEqual({ zone: 2, name: 'Cover', runs: 6, pct: 40 });
  });
});

function matchCreatedEvent(
  payload: Record<string, unknown>,
  ts: number,
  matchId = 'm1',
): DomainEvent {
  return {
    eventId: `ev-c${ts}`,
    matchId,
    version: 1,
    timestamp: ts,
    type: 'MATCH_CREATED',
    payload,
  };
}

function inningsStartedEvent(
  inningsNumber: number,
  battingTeam: string,
  ts: number,
  matchId = 'm1',
): DomainEvent {
  return {
    eventId: `ev-s${ts}`,
    matchId,
    version: 1,
    timestamp: ts,
    type: 'INNINGS_STARTED',
    payload: { inningsNumber, battingTeam },
  };
}

/** HUNGRY XI won the toss and batted — innings 1 is theirs. */
const hungryCreated = (ts: number, matchId = 'm1') =>
  matchCreatedEvent(
    {
      teamA: 'HUNGRY XI',
      teamB: 'PASASH',
      tossWinner: 'HUNGRY XI',
      tossDecision: 'Batting',
    },
    ts,
    matchId,
  );

describe('wagon wheel — innings attribution (D-MED-3)', () => {
  it('derives innings batting teams from the toss, both decisions', () => {
    const batFirst = inningsBattingTeams([hungryCreated(0), ...wagonEvents]);
    expect(batFirst).not.toBeNull();
    expect(batFirst!.get(1)).toBe('hungry xi');
    expect(batFirst!.get(2)).toBe('pasash');

    const fieldFirst = inningsBattingTeams([
      matchCreatedEvent(
        { teamA: 'Alpha', teamB: 'Beta', tossWinner: 'Alpha', tossDecision: 'Bowling' },
        0,
      ),
      ballEvent({ inningsNumber: 1, runsScored: 1, striker: 'X' }, 1),
    ]);
    expect(fieldFirst!.get(1)).toBe('beta');
    expect(fieldFirst!.get(2)).toBe('alpha');
  });

  it('an INNINGS_STARTED battingTeam wins for its innings', () => {
    const map = inningsBattingTeams([
      hungryCreated(0),
      ballEvent({ inningsNumber: 1, runsScored: 1, striker: 'X' }, 1),
      inningsStartedEvent(2, 'PASASH', 2),
      ballEvent({ inningsNumber: 2, runsScored: 1, striker: 'Y' }, 3),
    ]);
    expect(map!.get(2)).toBe('pasash');
  });

  it('returns null when the log cannot be attributed (no MATCH_CREATED)', () => {
    expect(inningsBattingTeams(wagonEvents)).toBeNull();
    expect(
      aggregateWagonFromEventsForTeam(wagonEvents, new Set(['RIYAD']), 'HUNGRY XI'),
    ).toBeNull();
  });

  it('scopes the fold to the team\'s own innings only', () => {
    const events = [
      hungryCreated(0),
      ballEvent({ inningsNumber: 1, runsScored: 4, shotZone: 2, striker: 'RIYAD' }, 1),
      inningsStartedEvent(2, 'PASASH', 2),
      ballEvent({ inningsNumber: 2, runsScored: 6, shotZone: 5, striker: 'RIYAD' }, 3),
    ];
    const agg = aggregateWagonFromEventsForTeam(events, new Set(['RIYAD']), 'HUNGRY XI');
    expect(agg).not.toBeNull();
    expect(agg!.totalRuns).toBe(4);
    expect(agg!.runsByZone[2]).toBe(4);
    expect(agg!.runsByZone[5]).toBe(0);
  });
});

describe('wagon wheel — career loader', () => {
  // Fixture note (D-MED-3): the loader now requires team
  // attribution — each appearance carries teamFor and each match
  // log opens with its MATCH_CREATED. The assertions below are
  // unchanged from the pre-fix suite.
  it('folds every appeared match\'s events into one aggregate for the player', async () => {
    eventsByMatch.map.clear();
    eventsByMatch.map.set('m1', [hungryCreated(0), ...wagonEvents]);
    eventsByMatch.map.set('m2', [
      hungryCreated(0, 'm2'),
      ballEvent({ inningsNumber: 1, runsScored: 4, shotZone: 7, striker: 'RIYAD' }, 20),
    ]);
    const player = {
      nameVariants: ['RIYAD'],
      appearances: [
        { matchId: 'm1', teamFor: 'HUNGRY XI' },
        { matchId: 'm2', teamFor: 'HUNGRY XI' },
      ],
    } as never;
    const agg = await loadCareerWagon(player);
    expect(agg).not.toBeNull();
    expect(agg!.runsByZone[7]).toBe(4);
    expect(agg!.totalRuns).toBe(19);
    expect(agg!.totalShots).toBe(5);
  });

  it('returns null for a player with no zoned shots', async () => {
    eventsByMatch.map.clear();
    eventsByMatch.map.set('m1', [hungryCreated(0), ...wagonEvents]);
    const player = {
      nameVariants: ['GHOST'],
      appearances: [{ matchId: 'm1', teamFor: 'HUNGRY XI' }],
    } as never;
    expect(await loadCareerWagon(player)).toBeNull();
  });

  it('does NOT fold a same-named opponent\'s shots into the career wheel (D-MED-3)', async () => {
    eventsByMatch.map.clear();
    // Alpha bat first: their Rahim hits a Cover 4 in innings 1.
    // Beta's DIFFERENT Rahim hits a Midwicket 6 in innings 2.
    eventsByMatch.map.set('mx', [
      matchCreatedEvent(
        { teamA: 'Alpha', teamB: 'Beta', tossWinner: 'Alpha', tossDecision: 'Batting' },
        0,
        'mx',
      ),
      ballEvent({ inningsNumber: 1, runsScored: 4, shotZone: 2, striker: 'Rahim' }, 1),
      inningsStartedEvent(2, 'Beta', 2, 'mx'),
      ballEvent({ inningsNumber: 2, runsScored: 6, shotZone: 5, striker: 'Rahim' }, 3),
    ]);
    const alphaRahim = {
      nameVariants: ['Rahim'],
      appearances: [{ matchId: 'mx', teamFor: 'Alpha', teamAgainst: 'Beta' }],
    } as never;
    const agg = await loadCareerWagon(alphaRahim);
    expect(agg).not.toBeNull();
    expect(agg!.totalRuns).toBe(4);
    expect(agg!.totalShots).toBe(1);
    expect(agg!.runsByZone[2]).toBe(4); // Cover
    expect(agg!.runsByZone[5]).toBe(0); // Midwicket — the other Rahim's

    // And Beta's Rahim sees only his own innings-2 shots.
    const betaRahim = {
      nameVariants: ['Rahim'],
      appearances: [{ matchId: 'mx', teamFor: 'Beta', teamAgainst: 'Alpha' }],
    } as never;
    const aggB = await loadCareerWagon(betaRahim);
    expect(aggB).not.toBeNull();
    expect(aggB!.totalRuns).toBe(6);
    expect(aggB!.runsByZone[5]).toBe(6);
    expect(aggB!.runsByZone[2]).toBe(0);
  });

  it('skips a match whose appearance carries no team (cannot attribute)', async () => {
    eventsByMatch.map.clear();
    eventsByMatch.map.set('m1', [hungryCreated(0), ...wagonEvents]);
    const player = {
      nameVariants: ['RIYAD'],
      appearances: [{ matchId: 'm1' }],
    } as never;
    expect(await loadCareerWagon(player)).toBeNull();
  });

  it('skips a match whose log has no MATCH_CREATED (cannot attribute)', async () => {
    eventsByMatch.map.clear();
    eventsByMatch.map.set('m1', wagonEvents);
    const player = {
      nameVariants: ['RIYAD'],
      appearances: [{ matchId: 'm1', teamFor: 'HUNGRY XI' }],
    } as never;
    expect(await loadCareerWagon(player)).toBeNull();
  });
});

// ── Live builder ────────────────────────────────────────────────

function player(name: string, over: Partial<Player> = {}): Player {
  return {
    id: `p-${name}`,
    name,
    battingHand: 'Right-hand Batsman',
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

function scorecardWith(eventsPlayers: Player[]): MatchScorecard {
  const first = innings({
    totalRuns: 19,
    totalBalls: 10,
    oversString: '1.4',
    players: eventsPlayers,
    bowlers: [bowler('ALAMIN', { ballsBowled: 10, runs: 19 })],
  });
  return {
    id: 'm1',
    teamA: 'HUNGRY XI',
    teamB: 'PASASH',
    tossWinner: 'HUNGRY XI',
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
    firstInnings: first,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T11:00:00.000Z',
  };
}

describe('wagon wheel — live snapshot builder', () => {
  it('publishes per-batter wagon runs inside the innings, Firestore-safe', () => {
    const sc = scorecardWith([player('RIYAD', { runs: 16, balls: 6 }), player('SABBIR', { runs: 1, balls: 1 })]);
    const snap = buildLiveSnapshot(sc, wagonEvents);
    const wagon = snap.innings[0].wagon;
    expect(wagon).not.toBeNull();
    expect(wagon!.map((b) => b.name)).toEqual(['RIYAD', 'SABBIR']);
    expect(wagon![0].runsByZone).toEqual([0, 3, 6, 0, 0, 6, 0, 0]);
    expect(wagon![0].shots).toBe(4);
    expect(wagon![1].runsByZone).toEqual([1, 0, 0, 0, 0, 0, 0, 0]);
    // No undefined anywhere in the published innings (Firestore
    // rejects undefined values — the 2026-11-30 lesson).
    const json = JSON.stringify(snap.innings[0]);
    expect(json).not.toContain('undefined');
  });

  it('publishes wagon: null when the innings has no zoned shot', () => {
    const sc = scorecardWith([player('RIYAD')]);
    const unzoned = [
      ballEvent({ inningsNumber: 1, runsScored: 4, striker: 'RIYAD' }, 1),
      ballEvent({ inningsNumber: 1, runsScored: 1, isWide: true, totalRunsGained: 2, striker: 'RIYAD' }, 2),
    ];
    const snap = buildLiveSnapshot(sc, unzoned);
    expect(snap.innings[0].wagon).toBeNull();
  });
});
