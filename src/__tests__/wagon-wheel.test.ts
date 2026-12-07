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
  shotZoneArc,
  shotBoundaryPoint,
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

  it('maps zones to the INTERNATIONAL field positions (TAIMUR correction 2026-12-08)', () => {
    expect(shotZoneCenterAngle(3, false)).toBe(20); // Long Off — just wide of straight
    expect(shotZoneCenterAngle(2, false)).toBe(60); // Cover — in front of square
    expect(shotZoneCenterAngle(1, false)).toBe(90); // Point — SQUARE, level with the striker
    expect(shotZoneCenterAngle(0, false)).toBe(135); // Third Man — behind square
    expect(shotZoneCenterAngle(7, false)).toBe(225); // Fine Leg — behind square, leg side
    expect(shotZoneCenterAngle(6, false)).toBe(270); // Square Leg — SQUARE, level with the striker
    expect(shotZoneCenterAngle(5, false)).toBe(312); // Midwicket — in front of square
    expect(shotZoneCenterAngle(4, false)).toBe(342); // Long On — just wide of straight
    // Mirrored for a left-hander; the semantic zone is unchanged.
    expect(shotZoneCenterAngle(1, true)).toBe(270); // Point flips to the left
    expect(shotZoneCenterAngle(2, true)).toBe(300);
    expect(shotZoneCenterAngle(3, true)).toBe(340);
  });

  it('zone arcs tile the full circle with boundaries midway between positions', () => {
    // Point's arc is centred on square (90°).
    expect(shotZoneArc(1, false)).toEqual({ start: 75, end: 112.5 });
    // Third Man runs from behind Point to straight behind the keeper.
    expect(shotZoneArc(0, false)).toEqual({ start: 112.5, end: 180 });
    expect(shotZoneArc(7, false)).toEqual({ start: 180, end: 247.5 });
    // The straight "V" splits at the top: Long On ends where Long Off begins.
    expect(shotZoneArc(3, false).start).toBe(1);
    expect(shotZoneArc(4, false).end).toBe(361);
    // Every arc starts where the previous clockwise zone's arc ends,
    // and the spans sum to a full circle.
    const order = [3, 2, 1, 0, 7, 6, 5, 4];
    let span = 0;
    for (let i = 0; i < order.length; i++) {
      const arc = shotZoneArc(order[i], false);
      const next = shotZoneArc(order[(i + 1) % order.length], false);
      span += arc.end - arc.start;
      expect(next.start).toBeCloseTo(arc.end % 360 === 1 && arc.end > 360 ? 1 : arc.end, 5);
    }
    expect(span).toBeCloseTo(360, 5);
    // Mirrored arcs stay contiguous for a left-hander too.
    expect(shotZoneArc(1, true)).toEqual({ start: 247.5, end: 285 });
  });

  it('measures shot directions FROM THE STRIKER, not the middle of the pitch (TAIMUR 2026-12-08)', () => {
    // From the centre (originDy 0) the boundary point is the plain
    // circle point: 90° lands at (cx + r, cy).
    const fromCentre = shotBoundaryPoint(180, 148, 114, 90, 0);
    expect(fromCentre.x).toBeCloseTo(294, 5);
    expect(fromCentre.y).toBeCloseTo(148, 5);
    // From the striker (30 below centre): square (90°) meets the
    // rope LEVEL WITH THE STRIKER — y = cy + 30, x pulled in by
    // the circle geometry.
    const square = shotBoundaryPoint(180, 148, 114, 90, 30);
    expect(square.y).toBeCloseTo(178, 5);
    expect(square.x).toBeCloseTo(180 + Math.sqrt(114 * 114 - 30 * 30), 5);
    // Straight behind (180°) is the bottom of the circle, and
    // straight down the ground (0°) is the top — from any origin.
    expect(shotBoundaryPoint(180, 148, 114, 180, 30).y).toBeCloseTo(262, 5);
    expect(shotBoundaryPoint(180, 148, 114, 0, 30).y).toBeCloseTo(34, 5);
    // Every direction from the striker lands ON the field circle.
    for (let a = 0; a < 360; a += 15) {
      const p = shotBoundaryPoint(180, 148, 114, a, 30);
      expect(Math.hypot(p.x - 180, p.y - 148)).toBeCloseTo(114, 4);
    }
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

  it('a legacy zoned extra can be CLEARED even though stamping it refuses (bug hunt 5 D5-5, probe E3)', () => {
    // Build the pre-v2.2.28 legacy state faithfully: a wide whose
    // stored payload AND ballInput carry a zone (the old attach
    // path stamped extras; aggregations exclude it, but the zone
    // sat there and resurrected on any convert-back edit).
    const legacy = makeEngine();
    legacy.scoreBall({ runsScored: 0, isWide: true });
    const widePayload = scoredBalls(legacy)[0].payload as Record<string, unknown>;
    widePayload.shotZone = 3;
    (widePayload.ballInput as Record<string, unknown>).shotZone = 3;
    const engine = EventSourcedMatchEngine.fromEvents(legacy.events);
    const stored = scoredBalls(engine)[0];
    expect(stored.payload.shotZone).toBe(3);
    expect((stored.payload.ballInput as { shotZone?: number }).shotZone).toBe(3);
    // Inert while it stays a wide — no wrong numbers.
    expect(aggregateWagonFromEvents(engine.events)).toBeNull();

    // Stamping a zone onto the wide still refuses…
    expect(engine.setBallShotZone(1, 0, 2)).toBe(false);
    expect(scoredBalls(engine)[0].payload.shotZone).toBe(3);
    // …but CLEARING is always allowed and removes both stamps.
    expect(engine.setBallShotZone(1, 0, undefined)).toBe(true);
    const cleared = scoredBalls(engine)[0];
    expect('shotZone' in cleared.payload).toBe(false);
    expect('shotZone' in (cleared.payload.ballInput as object)).toBe(false);
  });

  it('clearing a ball with no zone stored reports false — nothing to do (D5-5 pin)', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 2 });
    expect(engine.setBallShotZone(1, 0, undefined)).toBe(false);
    expect('shotZone' in scoredBalls(engine)[0].payload).toBe(false);
  });
});

describe('wagon wheel — undo of a historical edit (bug hunt 5 D5-3)', () => {
  it('undo after an edit reverts THE EDIT — ball, zone and totals restored, no ball lost (probe E1)', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 4, shotZone: 2 });
    engine.scoreBall({ runsScored: 1 });
    engine.scoreBall({ runsScored: 2 });
    expect(engine.currentInnings.totalRuns).toBe(7);
    expect(engine.currentInnings.totalBalls).toBe(3);

    // Edit ball 0 into a wide (which also drops its zone).
    expect(engine.editHistoricalBall(0, 1, { runsScored: 0, isWide: true })).toBe(true);
    expect(engine.currentInnings.totalRuns).toBe(4);
    expect(engine.currentInnings.totalBalls).toBe(2);
    expect(scoredBalls(engine)[0].payload.isWide).toBe(true);

    // The old undo deleted the LAST ball and kept the edit. Now it
    // must revert the edit itself.
    expect(engine.undo()).toBe(true);
    const balls = scoredBalls(engine);
    expect(balls).toHaveLength(3);
    expect(balls[0].payload.isWide).toBe(false);
    expect(balls[0].payload.runsScored).toBe(4);
    expect(balls[0].payload.shotZone).toBe(2);
    expect((balls[0].payload.ballInput as { shotZone?: number }).shotZone).toBe(2);
    expect(engine.currentInnings.totalRuns).toBe(7);
    expect(engine.currentInnings.totalBalls).toBe(3);
    // Derived stamps healed back too (C-M4): running score per ball.
    expect(balls[1].payload.score).toBe(5);
    expect(balls[2].payload.score).toBe(7);
    // The edit marker is gone from the log.
    expect(engine.events.some((e) => e.type === 'BALL_EDITED')).toBe(false);
  });

  it('a second undo after reverting an edit undoes the last scored ball (normal behaviour resumes)', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 4, shotZone: 2 });
    engine.scoreBall({ runsScored: 1 });
    engine.scoreBall({ runsScored: 2 });
    expect(engine.editHistoricalBall(0, 1, { runsScored: 0, isWide: true })).toBe(true);
    expect(engine.undo()).toBe(true); // reverts the edit
    expect(engine.undo()).toBe(true); // undoes ball 3 (the 2)
    const balls = scoredBalls(engine);
    expect(balls).toHaveLength(2);
    expect(engine.currentInnings.totalRuns).toBe(5); // 4 + 1
    expect(balls[0].payload.shotZone).toBe(2);
  });

  it('stacked edits unwind one at a time, newest first', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 4 });
    engine.scoreBall({ runsScored: 1 });
    engine.scoreBall({ runsScored: 2 });
    expect(engine.editHistoricalBall(0, 1, { runsScored: 6 })).toBe(true);
    expect(engine.editHistoricalBall(1, 1, { runsScored: 3 })).toBe(true);
    expect(engine.currentInnings.totalRuns).toBe(11); // 6 + 3 + 2

    expect(engine.undo()).toBe(true); // reverts the ball-1 edit only
    expect(scoredBalls(engine)[1].payload.runsScored).toBe(1);
    expect(scoredBalls(engine)[0].payload.runsScored).toBe(6);
    expect(engine.currentInnings.totalRuns).toBe(9);

    expect(engine.undo()).toBe(true); // reverts the ball-0 edit
    expect(scoredBalls(engine)[0].payload.runsScored).toBe(4);
    expect(engine.currentInnings.totalRuns).toBe(7);
    expect(scoredBalls(engine)).toHaveLength(3);
  });

  it('undo of an edit works with an empty snapshot stack (post-reload engine)', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 4, shotZone: 2 });
    engine.scoreBall({ runsScored: 1 });
    engine.scoreBall({ runsScored: 2 });
    expect(engine.editHistoricalBall(0, 1, { runsScored: 0, isWide: true })).toBe(true);
    // Simulate a reloaded engine whose in-memory snapshots are gone:
    // the old fallback path would have replayed the EDITED payload.
    engine.snapshots = [];
    expect(engine.undo()).toBe(true);
    expect(scoredBalls(engine)).toHaveLength(3);
    expect(scoredBalls(engine)[0].payload.isWide).toBe(false);
    expect(scoredBalls(engine)[0].payload.shotZone).toBe(2);
    expect(engine.currentInnings.totalRuns).toBe(7);
  });

  it('a legacy BALL_EDITED without previousPayload is not undoable — and nothing else is deleted instead', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 4 });
    engine.scoreBall({ runsScored: 1 });
    // Hand-build the pre-D5-3 log shape: an edit marker that does
    // not record the pre-edit payload.
    const legacy = EventSourcedMatchEngine.fromEvents([
      ...engine.events,
      {
        eventId: 'ev-legacy-edit',
        matchId: engine.id,
        version: 999,
        timestamp: Date.now(),
        type: 'BALL_EDITED',
        payload: { inningsNumber: 1, ballIndex: 0, updatedInput: { runsScored: 6 } },
      } as DomainEvent,
    ]);
    const snapshotsBefore = legacy.snapshots.length;
    expect(legacy.undo()).toBe(false);
    expect(scoredBalls(legacy)).toHaveLength(2);
    expect(legacy.snapshots.length).toBe(snapshotsBefore);
    expect(legacy.currentInnings.totalRuns).toBe(5);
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

  it('a same-name NON-striker run out does NOT split the striker\'s spell (bug hunt 5 D5-7, probe W4)', () => {
    // Striker RAHIM hits a Cover 4; his same-named partner is run
    // out at the other end (ballInput.isStrikerOut === false — the
    // engine stamps it on every ball); the striker then hits a
    // Midwicket 6. Name-only dismissal handling closed "RAHIM" on
    // the run out and split ONE continuous spell into two entries.
    const payloads = [
      { inningsNumber: 1, runsScored: 4, shotZone: 2, striker: 'RAHIM' },
      {
        inningsNumber: 1,
        runsScored: 1,
        striker: 'RAHIM',
        isWicket: true,
        dismissalType: 'Run Out',
        dismissedBatter: 'RAHIM',
        ballInput: { isStrikerOut: false },
      },
      { inningsNumber: 1, runsScored: 6, shotZone: 5, striker: 'RAHIM' },
    ];
    const byBatter = aggregateWagonByBatter(payloads as never);
    expect(byBatter!).toHaveLength(1);
    expect(byBatter![0].runsByZone[2]).toBe(4);
    expect(byBatter![0].runsByZone[5]).toBe(6);
    expect(byBatter![0].shots).toBe(2);
  });

  it('the D5-7 guard also reads the top-level isStrikerOut stamp (post-edit payload shape)', () => {
    const payloads = [
      { inningsNumber: 1, runsScored: 4, shotZone: 2, striker: 'RAHIM' },
      {
        inningsNumber: 1,
        runsScored: 1,
        striker: 'RAHIM',
        isWicket: true,
        dismissalType: 'Run Out',
        dismissedBatter: 'RAHIM',
        isStrikerOut: false,
      },
      { inningsNumber: 1, runsScored: 6, shotZone: 5, striker: 'RAHIM' },
    ];
    const byBatter = aggregateWagonByBatter(payloads as never);
    expect(byBatter!).toHaveLength(1);
    expect(byBatter![0].runsByZone[5]).toBe(6);
  });

  it('a same-name STRIKER run out (isStrikerOut true) still closes the spell and splits (D5-7)', () => {
    const payloads = [
      { inningsNumber: 1, runsScored: 4, shotZone: 2, striker: 'RAHIM' },
      {
        inningsNumber: 1,
        runsScored: 1,
        striker: 'RAHIM',
        isWicket: true,
        dismissalType: 'Run Out',
        dismissedBatter: 'RAHIM',
        ballInput: { isStrikerOut: true },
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

  it('one unattributable innings no longer voids the whole match (bug hunt 5 D5-4, probe W1)', () => {
    // Innings 1 and 2 attribute normally; an innings 3 with balls
    // has no INNINGS_STARTED and no derivation. The pre-fix rule
    // returned null for the WHOLE match, wiping the player's
    // innings-1 shots from his career wheel.
    const events = [
      hungryCreated(0),
      ballEvent({ inningsNumber: 1, runsScored: 4, shotZone: 2, striker: 'RIYAD' }, 1),
      inningsStartedEvent(2, 'PASASH', 2),
      ballEvent({ inningsNumber: 2, runsScored: 1, shotZone: 0, striker: 'RIYAD' }, 3),
      ballEvent({ inningsNumber: 3, runsScored: 6, shotZone: 5, striker: 'RIYAD' }, 4),
    ];
    const map = inningsBattingTeams(events);
    expect(map).not.toBeNull();
    expect(map!.get(1)).toBe('hungry xi');
    expect(map!.get(2)).toBe('pasash');
    expect(map!.has(3)).toBe(false);
    // The fold uses only the attributed innings: HUNGRY XI's
    // innings-1 Cover 4 survives; the innings-3 shot is skipped,
    // not folded and not fatal.
    const agg = aggregateWagonFromEventsForTeam(events, new Set(['RIYAD']), 'HUNGRY XI');
    expect(agg).not.toBeNull();
    expect(agg!.totalRuns).toBe(4);
    expect(agg!.runsByZone[2]).toBe(4);
    expect(agg!.runsByZone[5]).toBe(0);
  });

  it('derives innings 1 from an attributed innings 2 when the toss cannot speak (bug hunt 5 D5-4, probe W7b)', () => {
    // MATCH_CREATED exists but its tossWinner is empty, so the
    // toss derivation is unavailable; only INNINGS_STARTED 2 names
    // a team. Innings 1 must be the other of the two teams.
    const events = [
      matchCreatedEvent(
        { teamA: 'Alpha', teamB: 'Beta', tossWinner: '', tossDecision: 'Batting' },
        0,
      ),
      ballEvent({ inningsNumber: 1, runsScored: 4, shotZone: 2, striker: 'Rahim' }, 1),
      inningsStartedEvent(2, 'Beta', 2),
      ballEvent({ inningsNumber: 2, runsScored: 6, shotZone: 5, striker: 'Rahim' }, 3),
    ];
    const map = inningsBattingTeams(events);
    expect(map).not.toBeNull();
    expect(map!.get(1)).toBe('alpha');
    expect(map!.get(2)).toBe('beta');
    const agg = aggregateWagonFromEventsForTeam(events, new Set(['Rahim']), 'Alpha');
    expect(agg).not.toBeNull();
    expect(agg!.totalRuns).toBe(4);
    expect(agg!.runsByZone[2]).toBe(4);
  });

  it('still returns null when NO innings can be attributed (D5-4)', () => {
    // A MATCH_CREATED whose toss names neither team and no
    // INNINGS_STARTED anywhere: nothing is attributable.
    const events = [
      matchCreatedEvent(
        { teamA: 'Alpha', teamB: 'Beta', tossWinner: 'Somebody Else', tossDecision: 'Batting' },
        0,
      ),
      ballEvent({ inningsNumber: 1, runsScored: 4, shotZone: 2, striker: 'Rahim' }, 1),
    ];
    expect(inningsBattingTeams(events)).toBeNull();
    expect(
      aggregateWagonFromEventsForTeam(events, new Set(['Rahim']), 'Alpha'),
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

  it('a match with one unattributable innings still folds the player\'s own innings (bug hunt 5 D5-4)', async () => {
    eventsByMatch.map.clear();
    // W1 at loader level: innings 3 is unattributable; RIYAD's
    // innings-1 Cover 4 (HUNGRY XI) must still reach his wheel.
    eventsByMatch.map.set('m9', [
      hungryCreated(0, 'm9'),
      ballEvent({ inningsNumber: 1, runsScored: 4, shotZone: 2, striker: 'RIYAD' }, 1),
      inningsStartedEvent(2, 'PASASH', 2, 'm9'),
      ballEvent({ inningsNumber: 2, runsScored: 1, striker: 'OTHER' }, 3),
      ballEvent({ inningsNumber: 3, runsScored: 6, shotZone: 5, striker: 'RIYAD' }, 4),
    ]);
    const player = {
      nameVariants: ['RIYAD'],
      appearances: [{ matchId: 'm9', teamFor: 'HUNGRY XI' }],
    } as never;
    const agg = await loadCareerWagon(player);
    expect(agg).not.toBeNull();
    expect(agg!.totalRuns).toBe(4);
    expect(agg!.runsByZone[2]).toBe(4);
    expect(agg!.runsByZone[5]).toBe(0);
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
