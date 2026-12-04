/**
 * Phase 1 (Player ID) — Wave D payoff tests.
 *
 * The defect family Phase 1 closes: every payload-reading aggregator
 * used to key by display NAME, so two same-named players (a crease
 * pair, two bowlers, two dismissed batters, a squad pair) silently
 * merged into one entry. These tests stage same-named players with
 * distinct stable `pl_…` ids and assert the aggregations stay
 * separate — and that an id-less (legacy) replay keeps the historical
 * name-keyed behaviour byte-for-byte.
 *
 * Each id-stamped test fails against the pre-Phase-1 name-keyed
 * behaviour; the legacy test pins that nothing changed without ids.
 */
import { describe, expect, it } from 'vitest';
import type { DomainEvent, InningsData, Player } from '../domain/cricket/types';
import type { TeamPlayer } from '../domain/teams/playerIdentity';
import { EventSourcedMatchEngine } from '../domain/cricket/match-engine/EventSourcedMatchEngine';
import { ManOfTheMatchEngine } from '../domain/cricket/analytics/ManOfTheMatchEngine';
import { aggregateWagonByBatter } from '../domain/cricket/wagonWheel';
import { getDidNotBatPlayers } from '../domain/cricket/battingCard';
import { ballScoredPayload } from '../domain/live/ballText';
import { buildLiveSnapshot } from '../domain/live/buildLiveSnapshot';

/* ------------------------------------------------------------------ */
/* Shared staging: TIGERS bat first; their squad carries TWO players   */
/* named RAFIQ (pl_rafiq_a / pl_rafiq_b). LIONS bowl.                  */
/* ------------------------------------------------------------------ */

const squadA: TeamPlayer[] = [
  { id: 'pl_rafiq_a', name: 'RAFIQ' },
  { id: 'pl_rafiq_b', name: 'RAFIQ' },
  { id: 'pl_tamim', name: 'TAMIM' },
  { id: 'pl_shakib_a', name: 'SHAKIB' },
  { id: 'pl_shakib_b', name: 'SHAKIB' },
  { id: 'pl_mushfiq', name: 'MUSHFIQ' },
  { id: 'pl_riad', name: 'RIAD' },
];

const squadB: TeamPlayer[] = [
  { id: 'pl_karim', name: 'KARIM' },
  { id: 'pl_hasan', name: 'HASAN' },
  { id: 'pl_rana', name: 'RANA' },
];

function makeNamesakeMatch() {
  return new EventSourcedMatchEngine({
    teamA: 'TIGERS',
    teamB: 'LIONS',
    tossWinner: 'TIGERS',
    tossDecision: 'Batting',
    totalOvers: 20,
    strikerName: 'RAFIQ',
    nonStrikerName: 'RAFIQ',
    bowlerName: 'KARIM',
    strikerPlayerId: 'pl_rafiq_a',
    nonStrikerPlayerId: 'pl_rafiq_b',
    bowlerPlayerId: 'pl_karim',
    advancedSettings: { players: 11, teamASquad: squadA, teamBSquad: squadB },
  });
}

function ballPayloads(engine: EventSourcedMatchEngine) {
  return engine.events.filter((e) => e.type === 'BALL_SCORED').map((e) => ballScoredPayload(e));
}

function sum(nums: number[]): number {
  return nums.reduce((a, b) => a + b, 0);
}

/**
 * The shared scoring sequence for tests 1 and 5.
 * A (striker) finishes on 20, B on 7; zoned shots:
 * A — zone2: 4+4, zone3: 6, zone4: 4 (4 shots, 18 runs);
 * B — zone5: 2+2 (2 shots, 4 runs).
 */
function scoreNamesakeSequence(engine: EventSourcedMatchEngine) {
  // Over 1 (KARIM)
  engine.scoreBall({ runsScored: 4, shotZone: 2 }); // A 4
  engine.scoreBall({ runsScored: 1 }); //              A 5, strike swaps
  engine.scoreBall({ runsScored: 2, shotZone: 5 }); // B 2
  engine.scoreBall({ runsScored: 1 }); //              B 3, strike swaps
  engine.scoreBall({ runsScored: 6, shotZone: 3 }); // A 11
  engine.scoreBall({ runsScored: 4, shotZone: 2 }); // A 15 — over ends
  engine.changeBowler('HASAN', 'pl_hasan');
  // Over 2 (HASAN) — B faces after the over-end swap
  engine.scoreBall({ runsScored: 2, shotZone: 5 }); // B 5
  engine.scoreBall({ runsScored: 1 }); //              B 6, strike swaps
  engine.scoreBall({ runsScored: 4, shotZone: 4 }); // A 19
  engine.scoreBall({ runsScored: 1 }); //              A 20, strike swaps
  engine.scoreBall({ runsScored: 0 }); //              B
  engine.scoreBall({ runsScored: 1 }); //              B 7 — over ends
}

/* ------------------------------------------------------------------ */
/* 1. Same-name crease pair                                            */
/* ------------------------------------------------------------------ */

describe('Phase 1 — same-name crease pair', () => {
  it('keeps two same-named openers separate in Manhattan, wagon and current pair', () => {
    const engine = makeNamesakeMatch();
    scoreNamesakeSequence(engine);

    // The engine records themselves carry the two distinct ids.
    const inn = engine.currentInnings;
    expect(inn.players[0]).toMatchObject({ name: 'RAFIQ', playerId: 'pl_rafiq_a' });
    expect(inn.players[1]).toMatchObject({ name: 'RAFIQ', playerId: 'pl_rafiq_b' });
    expect(inn.players[0].runs).toBe(20);
    expect(inn.players[1].runs).toBe(7);

    const snap = buildLiveSnapshot(engine.toScorecard(), engine.events);
    const summary = snap.innings[0];
    expect(summary).toBeDefined();

    // (a) Manhattan: TWO batterOvers entries, one per playerId.
    const rafiqOvers = (summary.batterOvers ?? []).filter((b) => b.name === 'RAFIQ');
    expect(rafiqOvers).toHaveLength(2);
    const oversA = rafiqOvers.find((b) => b.playerId === 'pl_rafiq_a');
    const oversB = rafiqOvers.find((b) => b.playerId === 'pl_rafiq_b');
    expect(oversA).toBeDefined();
    expect(oversB).toBeDefined();
    expect(oversA!.runsByOver).toEqual([15, 5]);
    expect(oversB!.runsByOver).toEqual([3, 4]);
    expect(sum(oversA!.runsByOver)).toBe(20);
    expect(sum(oversB!.runsByOver)).toBe(7);

    // (b) Wagon: snapshot aggregate AND the raw aggregator both split by id.
    const snapWagon = (summary.wagon ?? []).filter((w) => w.name === 'RAFIQ');
    expect(snapWagon).toHaveLength(2);
    const wagA = snapWagon.find((w) => w.playerId === 'pl_rafiq_a')!;
    const wagB = snapWagon.find((w) => w.playerId === 'pl_rafiq_b')!;
    expect(wagA.runsByZone[2]).toBe(8);
    expect(wagA.runsByZone[3]).toBe(6);
    expect(wagA.runsByZone[4]).toBe(4);
    expect(wagA.shots).toBe(4);
    expect(wagB.runsByZone[5]).toBe(4);
    expect(wagB.shots).toBe(2);

    const direct = aggregateWagonByBatter(ballPayloads(engine) as never) ?? [];
    const directRafiq = direct.filter((w) => w.name === 'RAFIQ');
    expect(directRafiq).toHaveLength(2);
    expect(directRafiq.find((w) => w.playerId === 'pl_rafiq_a')!.runsByZone[2]).toBe(8);
    expect(directRafiq.find((w) => w.playerId === 'pl_rafiq_b')!.runsByZone[5]).toBe(4);

    // (c) The live pair is the two distinct ids (B faces after the
    // over-2 closing single + over-end swap).
    expect(snap.current).not.toBeNull();
    expect(snap.current!.strikerPlayerId).toBe('pl_rafiq_b');
    expect(snap.current!.nonStrikerPlayerId).toBe('pl_rafiq_a');
    expect(snap.current!.strikerPlayerId).not.toBe(snap.current!.nonStrikerPlayerId);
  });
});

/* ------------------------------------------------------------------ */
/* 2. Milestone separation                                             */
/* ------------------------------------------------------------------ */

describe('Phase 1 — milestone separation', () => {
  it("announces a fifty only for the namesake who actually reached it", () => {
    const engine = makeNamesakeMatch();
    // Over 1: A scores 32 without giving up strike (all even runs).
    for (const r of [6, 6, 6, 6, 6, 2]) engine.scoreBall({ runsScored: r });
    engine.changeBowler('HASAN', 'pl_hasan');
    // Over 2: B (on strike after the over-end swap) takes a single,
    // then A completes his fifty: 38, 44, 50.
    engine.scoreBall({ runsScored: 1 }); // B 1, strike swaps to A
    engine.scoreBall({ runsScored: 6 }); // A 38
    engine.scoreBall({ runsScored: 6 }); // A 44
    engine.scoreBall({ runsScored: 6 }); // A 50 — the fifty ball
    engine.scoreBall({ runsScored: 0 });
    engine.scoreBall({ runsScored: 0 });

    const snap = buildLiveSnapshot(engine.toScorecard(), engine.events);
    const moments = snap.innings[0].keyMoments ?? [];
    const fifties = moments.filter((m) => m.kind === 'fifty');
    expect(fifties).toHaveLength(1);

    // The fifty belongs to A's line: his Manhattan total is 50,
    // B's is 1 — under name keying the pair shared one counter.
    const rafiqOvers = (snap.innings[0].batterOvers ?? []).filter((b) => b.name === 'RAFIQ');
    expect(rafiqOvers).toHaveLength(2);
    expect(sum(rafiqOvers.find((b) => b.playerId === 'pl_rafiq_a')!.runsByOver)).toBe(50);
    expect(sum(rafiqOvers.find((b) => b.playerId === 'pl_rafiq_b')!.runsByOver)).toBe(1);
  });

  it('does NOT announce a fifty when the runs are split across the two namesakes (30 + 25)', () => {
    const engine = makeNamesakeMatch();
    // Over 1: A makes 30.
    for (const r of [6, 6, 6, 6, 6, 0]) engine.scoreBall({ runsScored: r });
    engine.changeBowler('HASAN', 'pl_hasan');
    // Over 2: B makes 25, then A faces the last ball. The pair is
    // never dismissed; combined they pass 50 — the BH5 trap.
    for (const r of [6, 6, 6, 6, 1]) engine.scoreBall({ runsScored: r });
    engine.scoreBall({ runsScored: 0 });

    const snap = buildLiveSnapshot(engine.toScorecard(), engine.events);
    const moments = snap.innings[0].keyMoments ?? [];
    expect(moments.filter((m) => m.kind === 'fifty')).toHaveLength(0);
    expect(moments.filter((m) => m.kind === 'hundred')).toHaveLength(0);

    const rafiqOvers = (snap.innings[0].batterOvers ?? []).filter((b) => b.name === 'RAFIQ');
    expect(rafiqOvers).toHaveLength(2);
    expect(sum(rafiqOvers.find((b) => b.playerId === 'pl_rafiq_a')!.runsByOver)).toBe(30);
    expect(sum(rafiqOvers.find((b) => b.playerId === 'pl_rafiq_b')!.runsByOver)).toBe(25);
  });
});

/* ------------------------------------------------------------------ */
/* 3. Same-name bowlers / five-fer                                     */
/* ------------------------------------------------------------------ */

const batSquad: TeamPlayer[] = Array.from({ length: 11 }, (_, i) => ({
  id: `pl_bat${i + 1}`,
  name: `BAT${i + 1}`,
}));

const bowlSquad: TeamPlayer[] = [
  { id: 'pl_hasan_a', name: 'HASAN' },
  { id: 'pl_hasan_b', name: 'HASAN' },
  { id: 'pl_karim', name: 'KARIM' },
  { id: 'pl_rana', name: 'RANA' },
];

function makeBowlerMatch() {
  return new EventSourcedMatchEngine({
    teamA: 'TIGERS',
    teamB: 'LIONS',
    tossWinner: 'TIGERS',
    tossDecision: 'Batting',
    totalOvers: 20,
    strikerName: 'BAT1',
    nonStrikerName: 'BAT2',
    bowlerName: 'HASAN',
    bowlerPlayerId: 'pl_hasan_a',
    advancedSettings: { players: 11, teamASquad: batSquad, teamBSquad: bowlSquad },
  });
}

function wicketBall(engine: EventSourcedMatchEngine, nextBatter: string) {
  engine.scoreBall({
    runsScored: 0,
    isWicket: true,
    dismissalType: 'Bowled',
    newBatsmanName: nextBatter,
  });
}

function dots(engine: EventSourcedMatchEngine, n: number) {
  for (let i = 0; i < n; i++) engine.scoreBall({ runsScored: 0 });
}

describe('Phase 1 — same-name bowlers and the five-fer', () => {
  it('4 wickets for HASAN A + 1 for HASAN B is NOT a five-fer', () => {
    const engine = makeBowlerMatch();
    // Over 1 — HASAN A takes 4.
    wicketBall(engine, 'BAT3');
    wicketBall(engine, 'BAT4');
    wicketBall(engine, 'BAT5');
    dots(engine, 1);
    wicketBall(engine, 'BAT6');
    dots(engine, 1);
    // Over 2 — HASAN B (selected by id) takes 1. Combined name total
    // reaches 5: name keying announced a false five-fer here.
    const res = engine.changeBowler('HASAN', 'pl_hasan_b');
    expect(res.success).toBe(true);
    wicketBall(engine, 'BAT7');
    dots(engine, 5);

    const snap = buildLiveSnapshot(engine.toScorecard(), engine.events);
    const moments = snap.innings[0].keyMoments ?? [];
    expect(moments.filter((m) => m.kind === 'fivefer')).toHaveLength(0);

    // The bowling card itself holds two distinct HASAN lines.
    const hasans = snap.innings[0].bowling.filter((b) => b.name === 'HASAN');
    expect(hasans).toHaveLength(2);
    expect(hasans.find((b) => b.playerId === 'pl_hasan_a')!.wickets).toBe(4);
    expect(hasans.find((b) => b.playerId === 'pl_hasan_b')!.wickets).toBe(1);
  });

  it('5 wickets for HASAN A alone announces exactly one five-fer', () => {
    const engine = makeBowlerMatch();
    // Over 1 — HASAN A takes 3.
    wicketBall(engine, 'BAT3');
    wicketBall(engine, 'BAT4');
    wicketBall(engine, 'BAT5');
    dots(engine, 3);
    // Over 2 — KARIM keeps it quiet.
    expect(engine.changeBowler('KARIM', 'pl_karim').success).toBe(true);
    dots(engine, 6);
    // Over 3 — HASAN A returns (by id) and completes the five-fer.
    expect(engine.changeBowler('HASAN', 'pl_hasan_a').success).toBe(true);
    wicketBall(engine, 'BAT6');
    wicketBall(engine, 'BAT7');
    dots(engine, 4);

    const snap = buildLiveSnapshot(engine.toScorecard(), engine.events);
    const moments = snap.innings[0].keyMoments ?? [];
    expect(moments.filter((m) => m.kind === 'fivefer')).toHaveLength(1);
  });
});

/* ------------------------------------------------------------------ */
/* 4. New-batsman id selection                                         */
/* ------------------------------------------------------------------ */

describe('Phase 1 — new-batsman id', () => {
  it('newBatsmanId brings in the SECOND same-named squad member, and his balls are stamped with that id', () => {
    const engine = new EventSourcedMatchEngine({
      teamA: 'TIGERS',
      teamB: 'LIONS',
      tossWinner: 'TIGERS',
      tossDecision: 'Batting',
      totalOvers: 20,
      strikerName: 'TAMIM',
      nonStrikerName: 'RAFIQ',
      bowlerName: 'KARIM',
      strikerPlayerId: 'pl_tamim',
      nonStrikerPlayerId: 'pl_rafiq_a',
      bowlerPlayerId: 'pl_karim',
      advancedSettings: { players: 11, teamASquad: squadA, teamBSquad: squadB },
    });

    engine.scoreBall({
      runsScored: 0,
      isWicket: true,
      dismissalType: 'Bowled',
      newBatsmanName: 'SHAKIB',
      newBatsmanId: 'pl_shakib_b',
    });

    const inn = engine.currentInnings;
    const shakibs = inn.players.filter((p) => p.name === 'SHAKIB');
    // Exactly one SHAKIB record exists and it is the SECOND namesake —
    // the name lookup alone would have stamped pl_shakib_a.
    expect(shakibs).toHaveLength(1);
    expect(shakibs[0].playerId).toBe('pl_shakib_b');
    expect(inn.players[inn.strikerIdx].playerId).toBe('pl_shakib_b');

    // The wicket ball's payload dismisses TAMIM by his stable id.
    const payloads = ballPayloads(engine);
    expect(payloads[payloads.length - 1].dismissedPlayerId).toBe('pl_tamim');

    // When he faces his first ball, the payload stamps HIS id.
    engine.scoreBall({ runsScored: 2 });
    const faced = ballPayloads(engine);
    expect(faced[faced.length - 1].strikerPlayerId).toBe('pl_shakib_b');
  });
});

/* ------------------------------------------------------------------ */
/* 5. Legacy parity — no ids anywhere                                  */
/* ------------------------------------------------------------------ */

describe('Phase 1 — legacy parity (id-less replay unchanged)', () => {
  it('the same sequence without any ids merges the namesakes exactly as before', () => {
    const engine = new EventSourcedMatchEngine({
      teamA: 'TIGERS',
      teamB: 'LIONS',
      tossWinner: 'TIGERS',
      tossDecision: 'Batting',
      totalOvers: 20,
      strikerName: 'RAFIQ',
      nonStrikerName: 'RAFIQ',
      bowlerName: 'KARIM',
      // No squads, no opener ids — a pre-Phase-1 match.
    });
    // Same balls as test 1; the bowler change is name-only too.
    engine.scoreBall({ runsScored: 4, shotZone: 2 });
    engine.scoreBall({ runsScored: 1 });
    engine.scoreBall({ runsScored: 2, shotZone: 5 });
    engine.scoreBall({ runsScored: 1 });
    engine.scoreBall({ runsScored: 6, shotZone: 3 });
    engine.scoreBall({ runsScored: 4, shotZone: 2 });
    engine.changeBowler('HASAN');
    engine.scoreBall({ runsScored: 2, shotZone: 5 });
    engine.scoreBall({ runsScored: 1 });
    engine.scoreBall({ runsScored: 4, shotZone: 4 });
    engine.scoreBall({ runsScored: 1 });
    engine.scoreBall({ runsScored: 0 });
    engine.scoreBall({ runsScored: 1 });

    // No payload carries a stamp.
    for (const p of ballPayloads(engine)) {
      expect(p.strikerPlayerId).toBeUndefined();
      expect(p.bowlerPlayerId).toBeUndefined();
    }

    const snap = buildLiveSnapshot(engine.toScorecard(), engine.events);
    const summary = snap.innings[0];

    // Manhattan: ONE merged RAFIQ entry totalling 27 (20 + 7).
    const rafiqOvers = (summary.batterOvers ?? []).filter((b) => b.name === 'RAFIQ');
    expect(rafiqOvers).toHaveLength(1);
    expect(rafiqOvers[0].playerId).toBeUndefined();
    expect(sum(rafiqOvers[0].runsByOver)).toBe(27);

    // Wagon: ONE merged entry with both namesakes' zones combined.
    const wag = (summary.wagon ?? []).filter((w) => w.name === 'RAFIQ');
    expect(wag).toHaveLength(1);
    expect(wag[0].playerId).toBeUndefined();
    expect(wag[0].runsByZone[2]).toBe(8);
    expect(wag[0].runsByZone[3]).toBe(6);
    expect(wag[0].runsByZone[4]).toBe(4);
    expect(wag[0].runsByZone[5]).toBe(4);
    expect(wag[0].shots).toBe(6);

    // Current pair carries no ids.
    expect(snap.current!.strikerPlayerId).toBeUndefined();
    expect(snap.current!.nonStrikerPlayerId).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ */
/* 6 + 7. Fabricated-record surfaces (MoM dedupe, did-not-bat)         */
/* ------------------------------------------------------------------ */

function mockPlayer(over: Partial<Player> = {}): Player {
  return {
    id: over.id ?? `p_${Math.random().toString(36).substring(2, 7)}`,
    name: over.name ?? 'Test Player',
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

function mockInnings(over: Partial<InningsData> = {}): InningsData {
  return {
    inningsNumber: 1,
    team: 'Batting Team',
    bowlingTeam: 'Fielding Team',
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

describe('Phase 1 — MoM fielding dedupe', () => {
  it('credits the same fielder for BOTH same-named dismissed batters recorded in the fall of wickets', () => {
    // The two RAFIQ dismissals reach the MoM engine through the
    // fall-of-wickets list (its second dedupe source), each FoW
    // entry carrying the dismissed batter's POSITIONAL playerId,
    // which resolves to his stable id through the innings records.
    // Name keying collapsed the second dismissal into the first
    // (one shared 'rafiq' dedupe key); the id-resolved keys keep
    // them apart.
    //
    // NOTE: the engine's third dedupe source (BALL_SCORED events
    // carrying dismissedPlayerId) is staged separately in the next
    // test. It was originally unreachable through the public API —
    // evaluateMatch called extractFieldingRecords with innings only,
    // never forwarding the options that carry the events; that
    // dead-path defect is now fixed (options are forwarded), and
    // both sources are covered here.
    const inn1 = mockInnings({
      inningsNumber: 1,
      team: 'Batting Team',
      bowlingTeam: 'Fielding Team',
      totalRuns: 80,
      totalWickets: 2,
      totalBalls: 60,
      players: [
        mockPlayer({ id: 'p_rafiq_a', playerId: 'pl_rafiq_a', name: 'RAFIQ', runs: 30, balls: 25 }),
        mockPlayer({ id: 'p_rafiq_b', playerId: 'pl_rafiq_b', name: 'RAFIQ', runs: 20, balls: 18 }),
        mockPlayer({ id: 'p_other', name: 'OTHER', runs: 25, balls: 20 }),
      ],
      fallOfWickets: [
        {
          wicket: 1,
          player: 'RAFIQ',
          playerId: 'p_rafiq_a',
          score: 30,
          over: '5.2',
          bowler: 'BOWLER ONE',
          fielder: 'SAFEHANDS',
          dismissalType: 'Caught',
        },
        {
          wicket: 2,
          player: 'RAFIQ',
          playerId: 'p_rafiq_b',
          score: 55,
          over: '9.4',
          bowler: 'BOWLER ONE',
          fielder: 'SAFEHANDS',
          dismissalType: 'Caught',
        },
      ],
      bowlers: [],
    });
    const inn2 = mockInnings({
      inningsNumber: 2,
      team: 'Fielding Team',
      bowlingTeam: 'Batting Team',
      totalRuns: 82,
      totalBalls: 55,
      players: [
        mockPlayer({ id: 'p_safe', name: 'SAFEHANDS', runs: 40, balls: 30 }),
        mockPlayer({ id: 'p_mate', name: 'TEAMMATE', runs: 35, balls: 25 }),
      ],
      bowlers: [],
    });

    const res = ManOfTheMatchEngine.evaluateMatch(inn1, inn2, {
      totalOvers: 20,
      winner: 'Fielding Team',
    });
    expect(res).not.toBeNull();
    const safe = res!.allCandidates.find((c) => c.playerName === 'SAFEHANDS');
    expect(safe).toBeDefined();
    expect(safe!.stats.catches).toBe(2);
  });

  it('credits the same fielder for BOTH same-named dismissed batters recorded in BALL_SCORED events', () => {
    // The events source (extractFieldingRecords source 3): the two
    // RAFIQ dismissals exist ONLY as BALL_SCORED domain events —
    // neither the player records nor the fall of wickets carry them
    // (players are not marked dismissed, the FoW list is empty), so
    // every catch credited here must have arrived via
    // MotmOptions.events. Each event is stamped with the dismissed
    // batter's distinct stable dismissedPlayerId; name keying would
    // collapse the second dismissal into the first (one shared
    // 'rafiq' dedupe key) and credit SAFEHANDS with a single catch.
    //
    // This staging also pins the evaluateMatch options-forwarding
    // fix: before it, extractFieldingRecords never received the
    // options through the public API and this source was inert.
    const inn1 = mockInnings({
      inningsNumber: 1,
      team: 'Batting Team',
      bowlingTeam: 'Fielding Team',
      totalRuns: 80,
      totalWickets: 2,
      totalBalls: 60,
      players: [
        mockPlayer({ id: 'p_rafiq_a', playerId: 'pl_rafiq_a', name: 'RAFIQ', runs: 30, balls: 25 }),
        mockPlayer({ id: 'p_rafiq_b', playerId: 'pl_rafiq_b', name: 'RAFIQ', runs: 20, balls: 18 }),
        mockPlayer({ id: 'p_other', name: 'OTHER', runs: 25, balls: 20 }),
      ],
      fallOfWickets: [],
      bowlers: [],
    });
    const inn2 = mockInnings({
      inningsNumber: 2,
      team: 'Fielding Team',
      bowlingTeam: 'Batting Team',
      totalRuns: 82,
      totalBalls: 55,
      players: [
        mockPlayer({ id: 'p_safe', name: 'SAFEHANDS', runs: 40, balls: 30 }),
        mockPlayer({ id: 'p_mate', name: 'TEAMMATE', runs: 35, balls: 25 }),
      ],
      bowlers: [],
    });

    const events: DomainEvent[] = [
      {
        eventId: 'ev_wkt_rafiq_a',
        matchId: 'm_phase1_events',
        version: 1,
        timestamp: 1700000000000,
        type: 'BALL_SCORED',
        payload: {
          isWicket: true,
          fielderName: 'SAFEHANDS',
          inningsNumber: 1,
          dismissedPlayer: 'RAFIQ',
          dismissedPlayerId: 'pl_rafiq_a',
          dismissalType: 'Caught',
        },
      },
      {
        eventId: 'ev_wkt_rafiq_b',
        matchId: 'm_phase1_events',
        version: 2,
        timestamp: 1700000001000,
        type: 'BALL_SCORED',
        payload: {
          isWicket: true,
          fielderName: 'SAFEHANDS',
          inningsNumber: 1,
          dismissedPlayer: 'RAFIQ',
          dismissedPlayerId: 'pl_rafiq_b',
          dismissalType: 'Caught',
        },
      },
    ];

    const res = ManOfTheMatchEngine.evaluateMatch(inn1, inn2, {
      totalOvers: 20,
      winner: 'Fielding Team',
      events,
    });
    expect(res).not.toBeNull();
    const safe = res!.allCandidates.find((c) => c.playerName === 'SAFEHANDS');
    expect(safe).toBeDefined();
    expect(safe!.stats.catches).toBe(2);
  });
});

describe('Phase 1 — did-not-bat dedupe', () => {
  it('lists the same-named squad member who has NOT batted even though his namesake has', () => {
    const inn = mockInnings({
      team: 'TIGERS',
      bowlingTeam: 'LIONS',
      players: [
        mockPlayer({
          id: 'p_1_1',
          playerId: 'pl_rafiq_a',
          name: 'RAFIQ',
          runs: 25,
          balls: 18,
        }),
        mockPlayer({
          id: 'p_1_2',
          playerId: 'pl_tamim',
          name: 'TAMIM',
          runs: 10,
          balls: 8,
        }),
      ],
      strikerIdx: 0,
      nonStrikerIdx: 1,
    });
    const squad: TeamPlayer[] = [
      { id: 'pl_rafiq_a', name: 'RAFIQ' },
      { id: 'pl_rafiq_b', name: 'RAFIQ' },
      { id: 'pl_tamim', name: 'TAMIM' },
      { id: 'pl_extra', name: 'EXTRA' },
    ];

    const dnb = getDidNotBatPlayers(inn, squad);
    const rafiqs = dnb.filter((p) => p.name === 'RAFIQ');
    // Exactly one RAFIQ is still to bat — and it is B, the one whose
    // namesake's innings used to hide him under name keying.
    expect(rafiqs).toHaveLength(1);
    expect(rafiqs[0].playerId).toBe('pl_rafiq_b');
    expect(dnb.map((p) => p.name)).toContain('EXTRA');
    expect(dnb.map((p) => p.name)).not.toContain('TAMIM');
  });
});
