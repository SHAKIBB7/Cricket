import { describe, it, expect } from 'vitest';
import { ManOfTheMatchEngine } from '../domain/cricket/analytics/ManOfTheMatchEngine';
import type { Bowler, FallOfWicket, InningsData, MatchScorecard, Player } from '../domain/cricket/types';

/**
 * MoM fix round 2 — Audit 2 (2026-12-07), findings F1–F12.
 *
 * Each test is the audit's acceptance probe re-run against the fixed
 * engine. BEFORE numbers (pre-fix) are quoted in the comments from
 * MOM_AUDIT2_2026-12-07.md / the round-2 probe run.
 *
 * NOTE on builders: every player/bowler gets a UNIQUE id from a
 * counter. The engine merges candidates by identity (id first), so
 * fixtures that share one literal id across players silently merge
 * them into a single aggregate candidate — a builder artefact that
 * invalidated an early probe round of this fix.
 */

let uidCounter = 0;
function player(overrides: Partial<Player>): Player {
  return {
    id: overrides.id || `p_${++uidCounter}`,
    name: overrides.name || 'Test Player',
    battingHand: 'Right-hand Batsman',
    battingPosition: overrides.battingPosition || '1',
    runs: overrides.runs ?? 0,
    balls: overrides.balls ?? 0,
    fours: overrides.fours ?? 0,
    sixes: overrides.sixes ?? 0,
    dotBalls: overrides.dotBalls ?? 0,
    ballLog: overrides.ballLog || [],
    bowlersFaced: overrides.bowlersFaced || {},
    runsVsBowler: overrides.runsVsBowler || {},
    isDismissed: overrides.isDismissed ?? false,
    dismissalType: overrides.dismissalType,
    dismissalText: overrides.dismissalText,
    fielderName: overrides.fielderName,
    playerId: overrides.playerId,
  };
}
function bowler(overrides: Partial<Bowler>): Bowler {
  return {
    id: overrides.id || `b_${++uidCounter}`,
    name: overrides.name || 'Test Bowler',
    ballsBowled: overrides.ballsBowled ?? 0,
    maidens: overrides.maidens ?? 0,
    runs: overrides.runs ?? 0,
    wickets: overrides.wickets ?? 0,
    overHistory: overrides.overHistory || [],
    playerId: overrides.playerId,
  };
}
function innings(overrides: Partial<InningsData>): InningsData {
  return {
    inningsNumber: overrides.inningsNumber || 1,
    team: overrides.team || 'Team A',
    bowlingTeam: overrides.bowlingTeam || 'Team B',
    totalRuns: overrides.totalRuns ?? 0,
    totalWickets: overrides.totalWickets ?? 0,
    totalBalls: overrides.totalBalls ?? 0,
    oversString: overrides.oversString || '0.0',
    wideRuns: 0, nbRuns: 0, byeRuns: 0, lbRuns: 0, penaltyRuns: 0, penaltyRunsAgainst: 0,
    players: overrides.players || [],
    bowlers: overrides.bowlers || [],
    fallOfWickets: overrides.fallOfWickets || [],
    pastPartnerships: [],
    currentPartnership: { batter1Name: '', batter2Name: '', runs: 0, balls: 0 } as unknown as InningsData['currentPartnership'],
    thisOverLog: [],
    strikerIdx: 0, nonStrikerIdx: 1, currentBowlerIdx: 0, nextPlayerIdx: 2,
    lastCompletedOverBowlerIdx: -1, isOverComplete: false, isFreeHit: false,
  };
}
function fow(wicket: number, playerName: string, over: string, score: number, bowlerName?: string, fielder?: string, extra?: Partial<FallOfWicket>): FallOfWicket {
  return { wicket, player: playerName, over, score, bowler: bowlerName, fielder, ...extra };
}
type Res = ReturnType<typeof ManOfTheMatchEngine.evaluateMatch>;
function cand(result: Res, name: string, team?: string) {
  return (result!.allCandidates || []).find((x) => x.playerName === name && (team === undefined || x.team === team));
}
function rawImpact(c: NonNullable<ReturnType<typeof cand>>, key: 'batting' | 'bowling' | 'fielding') {
  const w = c.weights[key];
  return w > 0 ? Number((c.breakdown[`${key}Impact`] / w).toFixed(1)) : 0;
}

// ===========================================================================
// F1 — fielding-led candidates + reachable keeper branch
// ===========================================================================

function ceilingMatch(kind: 'fielder' | 'keeper') {
  const inn1 = innings({
    inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B', totalRuns: 150, totalWickets: 6, totalBalls: 120,
    players: [
      player({ name: 'A One', battingPosition: '1', runs: 50, balls: 35, fours: 6, isDismissed: true }),
      player({ name: 'A Two', battingPosition: '2', runs: 40, balls: 30, fours: 4, isDismissed: true }),
      player({ name: 'A Three', battingPosition: '3', runs: 35, balls: 28, fours: 3, isDismissed: true }),
      player({ name: 'A Four', battingPosition: '4', runs: 25, balls: 27, fours: 2, isDismissed: false }),
      ...(kind === 'keeper' ? [player({ name: 'KeeperStar', battingPosition: '5', runs: 12, balls: 8, fours: 1, isDismissed: true })] : []),
    ],
    bowlers: [
      bowler({ name: 'B Bowl1', ballsBowled: 24, runs: 38, wickets: 2 }),
      bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 37, wickets: 2 }),
      bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 38, wickets: 1 }),
      bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 37, wickets: 1 }),
    ],
  });
  const victims = kind === 'fielder'
    ? [
        player({ name: 'B One', battingPosition: '1', runs: 40, balls: 30, fours: 4, isDismissed: true, dismissalType: 'Caught', fielderName: 'FieldStar' }),
        player({ name: 'B Two', battingPosition: '2', runs: 35, balls: 28, fours: 3, isDismissed: true, dismissalType: 'Caught', fielderName: 'FieldStar' }),
        player({ name: 'B Three', battingPosition: '3', runs: 25, balls: 22, fours: 2, isDismissed: true, dismissalType: 'Caught', fielderName: 'FieldStar' }),
        player({ name: 'B Four', battingPosition: '4', runs: 20, balls: 20, fours: 1, isDismissed: true, dismissalType: 'Caught', fielderName: 'FieldStar' }),
        player({ name: 'B Five', battingPosition: '5', runs: 12, balls: 12, isDismissed: true, dismissalType: 'Run Out', fielderName: 'FieldStar' }),
        player({ name: 'B Six', battingPosition: '6', runs: 8, balls: 8, isDismissed: true, dismissalType: 'Run Out', fielderName: 'FieldStar' }),
      ]
    : [
        player({ name: 'B One', battingPosition: '1', runs: 40, balls: 30, fours: 4, isDismissed: true, dismissalType: 'Stumped', fielderName: 'KeeperStar' }),
        player({ name: 'B Two', battingPosition: '2', runs: 35, balls: 28, fours: 3, isDismissed: true, dismissalType: 'Stumped', fielderName: 'KeeperStar' }),
        player({ name: 'B Three', battingPosition: '3', runs: 25, balls: 22, fours: 2, isDismissed: true, dismissalType: 'Stumped', fielderName: 'KeeperStar' }),
        player({ name: 'B Four', battingPosition: '4', runs: 20, balls: 20, fours: 1, isDismissed: true, dismissalType: 'Caught', fielderName: 'KeeperStar' }),
        player({ name: 'B Five', battingPosition: '5', runs: 12, balls: 12, isDismissed: true, dismissalType: 'Caught', fielderName: 'KeeperStar' }),
        player({ name: 'B Six', battingPosition: '6', runs: 8, balls: 8, isDismissed: true, dismissalType: 'Bowled' }),
      ];
  const inn2 = innings({
    inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A', totalRuns: 140, totalWickets: 6, totalBalls: 120,
    players: victims,
    bowlers: [
      bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 35, wickets: 2 }),
      bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 35, wickets: 2 }),
      bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 35, wickets: 1 }),
      bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 35, wickets: 1 }),
    ],
  });
  return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
}

function threeCatchMatch() {
  // FieldStar (Team A) DNB, exactly 3 catches in inn2; other wickets shared.
  const inn1 = innings({
    inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B', totalRuns: 150, totalWickets: 6, totalBalls: 120,
    players: [
      player({ name: 'A One', battingPosition: '1', runs: 50, balls: 35, fours: 6, isDismissed: true }),
      player({ name: 'A Two', battingPosition: '2', runs: 40, balls: 30, fours: 4, isDismissed: true }),
      player({ name: 'A Three', battingPosition: '3', runs: 35, balls: 28, fours: 3, isDismissed: true }),
      player({ name: 'A Four', battingPosition: '4', runs: 25, balls: 27, fours: 2, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'B Bowl1', ballsBowled: 24, runs: 38, wickets: 2 }),
      bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 37, wickets: 2 }),
      bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 38, wickets: 1 }),
      bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 37, wickets: 1 }),
    ],
  });
  const inn2 = innings({
    inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A', totalRuns: 140, totalWickets: 6, totalBalls: 120,
    players: [
      player({ name: 'B One', battingPosition: '1', runs: 40, balls: 30, fours: 4, isDismissed: true, dismissalType: 'Caught', fielderName: 'FieldStar' }),
      player({ name: 'B Two', battingPosition: '2', runs: 35, balls: 28, fours: 3, isDismissed: true, dismissalType: 'Caught', fielderName: 'FieldStar' }),
      player({ name: 'B Three', battingPosition: '3', runs: 25, balls: 22, fours: 2, isDismissed: true, dismissalType: 'Caught', fielderName: 'FieldStar' }),
      player({ name: 'B Four', battingPosition: '4', runs: 20, balls: 20, fours: 1, isDismissed: true, dismissalType: 'Bowled' }),
      player({ name: 'B Five', battingPosition: '5', runs: 12, balls: 12, isDismissed: true, dismissalType: 'Bowled' }),
      player({ name: 'B Six', battingPosition: '6', runs: 8, balls: 8, isDismissed: true, dismissalType: 'Bowled' }),
    ],
    bowlers: [
      bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 35, wickets: 2 }),
      bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 35, wickets: 2 }),
      bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 35, wickets: 1 }),
      bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 35, wickets: 1 }),
    ],
  });
  return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
}

function weakMatch() {
  // 10-over low-performance match; every bowler is EXPENSIVE (er 13,
  // 1 wicket) so nobody's bowling case is strong. WeakFielder (Team A,
  // DNB) has 2 catches + 1 run out in inn2. BEFORE: he ranked 19th/24
  // at 20.5 in the audit's construction (6th at 43.4 with tidy bowlers).
  const expensive = (name: string) => bowler({ name, ballsBowled: 12, runs: 26, wickets: 1 });
  const inn1 = innings({
    inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B', totalRuns: 62, totalWickets: 8, totalBalls: 60,
    players: [
      player({ name: 'A One', battingPosition: '1', runs: 14, balls: 12, fours: 1, isDismissed: true }),
      player({ name: 'A Two', battingPosition: '2', runs: 12, balls: 11, fours: 1, isDismissed: true }),
      player({ name: 'A Three', battingPosition: '3', runs: 10, balls: 10, isDismissed: true }),
      player({ name: 'A Four', battingPosition: '4', runs: 9, balls: 9, isDismissed: true }),
      player({ name: 'A Five', battingPosition: '5', runs: 7, balls: 8, isDismissed: true }),
      player({ name: 'A Six', battingPosition: '6', runs: 5, balls: 6, isDismissed: true }),
      player({ name: 'A Seven', battingPosition: '7', runs: 3, balls: 4, isDismissed: true }),
      player({ name: 'A Eight', battingPosition: '8', runs: 2, balls: 3, isDismissed: true }),
    ],
    bowlers: [expensive('B Bowl1'), expensive('B Bowl2'), expensive('B Bowl3'), expensive('B Bowl4'), bowler({ name: 'B Bowl5', ballsBowled: 12, runs: 0, wickets: 4 })],
  });
  const inn2 = innings({
    inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A', totalRuns: 55, totalWickets: 7, totalBalls: 60,
    players: [
      player({ name: 'B One', battingPosition: '1', runs: 13, balls: 11, fours: 1, isDismissed: true, dismissalType: 'Caught', fielderName: 'WeakFielder' }),
      player({ name: 'B Two', battingPosition: '2', runs: 11, balls: 10, fours: 1, isDismissed: true, dismissalType: 'Caught', fielderName: 'WeakFielder' }),
      player({ name: 'B Three', battingPosition: '3', runs: 10, balls: 10, isDismissed: true, dismissalType: 'Run Out', fielderName: 'WeakFielder' }),
      player({ name: 'B Four', battingPosition: '4', runs: 8, balls: 9, isDismissed: true }),
      player({ name: 'B Five', battingPosition: '5', runs: 6, balls: 8, isDismissed: true }),
      player({ name: 'B Six', battingPosition: '6', runs: 4, balls: 7, isDismissed: true }),
      player({ name: 'B Seven', battingPosition: '7', runs: 3, balls: 5, isDismissed: true }),
    ],
    bowlers: [expensive('A Bowl1'), expensive('A Bowl2'), expensive('A Bowl3'), expensive('A Bowl4'), bowler({ name: 'A Bowl5', ballsBowled: 12, runs: 0, wickets: 3 })],
  });
  return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 10, winner: 'Team A' });
}

function keeperVariant(stumpings: boolean) {
  const inn1 = innings({
    inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B', totalRuns: 145, totalWickets: 6, totalBalls: 120,
    players: [
      player({ name: 'KeeperD4', battingPosition: '1', runs: 30, balls: 22, fours: 3, isDismissed: true }),
      player({ name: 'A Two', battingPosition: '2', runs: 45, balls: 32, fours: 5, isDismissed: true }),
      player({ name: 'A Three', battingPosition: '3', runs: 38, balls: 30, fours: 4, isDismissed: true }),
      player({ name: 'A Four', battingPosition: '4', runs: 32, balls: 36, fours: 2, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'B Bowl1', ballsBowled: 24, runs: 37, wickets: 2 }),
      bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 36, wickets: 2 }),
      bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 36, wickets: 1 }),
      bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 36, wickets: 1 }),
    ],
  });
  const third = stumpings
    ? player({ name: 'B Three', battingPosition: '3', runs: 22, balls: 20, fours: 2, isDismissed: true, dismissalType: 'Stumped', fielderName: 'KeeperD4' })
    : player({ name: 'B Three', battingPosition: '3', runs: 22, balls: 20, fours: 2, isDismissed: true, dismissalType: 'Caught', fielderName: 'KeeperD4' });
  const inn2 = innings({
    inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A', totalRuns: 130, totalWickets: 6, totalBalls: 120,
    players: [
      player({ name: 'B One', battingPosition: '1', runs: 42, balls: 30, fours: 4, isDismissed: true, dismissalType: 'Caught', fielderName: 'KeeperD4' }),
      player({ name: 'B Two', battingPosition: '2', runs: 36, balls: 28, fours: 3, isDismissed: true, dismissalType: 'Caught', fielderName: 'KeeperD4' }),
      third,
      player({ name: 'B Four', battingPosition: '4', runs: 18, balls: 22, fours: 1, isDismissed: true }),
      player({ name: 'B Five', battingPosition: '5', runs: 12, balls: 20, fours: 1, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 33, wickets: 2 }),
      bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 33, wickets: 2 }),
      bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 32, wickets: 1 }),
      bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 32, wickets: 1 }),
    ],
  });
  return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
}

describe('F1 — fielding relevance + keeper branch', () => {
  it('a perfect fielding game (raw 100) lands in the 45–55 band (was 22.7)', () => {
    const star = cand(ceilingMatch('fielder'), 'FieldStar', 'Team A');
    expect(star).toBeDefined();
    expect(rawImpact(star!, 'fielding')).toBe(100);
    expect(star!.weights.fielding).toBeGreaterThan(0.3);
    expect(star!.finalScore).toBeGreaterThanOrEqual(45);
    expect(star!.finalScore).toBeLessThanOrEqual(55);
  });

  it('3 catches alone are worth >= 40 final points for a DNB fielder', () => {
    const star = cand(threeCatchMatch(), 'FieldStar', 'Team A');
    expect(star!.stats.catches).toBe(3);
    expect(star!.finalScore).toBeGreaterThanOrEqual(40);
  });

  it('a 2c+1ro DNB fielder podiums in a weak match (was 19th/24 at 20.5)', () => {
    const result = weakMatch();
    const ranked = [...(result!.allCandidates || [])].sort((a, b) => b.finalScore - a.finalScore);
    const idx = ranked.findIndex((c) => c.playerName === 'WeakFielder');
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(idx).toBeLessThan(3);
    expect(ranked[idx].finalScore).toBeGreaterThanOrEqual(40);
  });

  it('the keeper 0.15 fielding branch is reachable: a stumping changes weights and final (was identical)', () => {
    const noStump = cand(keeperVariant(false), 'KeeperD4', 'Team A');
    const stump = cand(keeperVariant(true), 'KeeperD4', 'Team A');
    expect(noStump!.role).not.toBe('Wicketkeeper');
    expect(stump!.role).toBe('Wicketkeeper');
    expect(noStump!.weights.fielding).toBeCloseTo(0.12, 2);
    expect(stump!.weights.fielding).toBeCloseTo(0.15, 2);
    expect(stump!.finalScore).toBeGreaterThan(noStump!.finalScore);
  });

  it('a keeper with an elite glovework game gets the keeper weights, not the phantom AR split', () => {
    const keeper = cand(ceilingMatch('keeper'), 'KeeperStar', 'Team A');
    expect(keeper!.role).toBe('Wicketkeeper');
    expect(keeper!.weights.fielding).toBeCloseTo(0.15, 2);
    expect(keeper!.weights.batting).toBeCloseTo(0.65, 2);
    expect(keeper!.finalScore).toBeGreaterThan(42);
  });

  it('a genuine batter keeps the specialist 0.12 fielding weight (no inflation for players who bat)', () => {
    // A Two: 40 off 30 (meaningful batting) + 3 catches in inn2.
    const inn1 = innings({
      inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B', totalRuns: 150, totalWickets: 6, totalBalls: 120,
      players: [
        player({ name: 'A One', battingPosition: '1', runs: 50, balls: 35, fours: 6, isDismissed: true }),
        player({ name: 'A Two', battingPosition: '2', runs: 40, balls: 30, fours: 4, isDismissed: true }),
        player({ name: 'A Three', battingPosition: '3', runs: 35, balls: 28, fours: 3, isDismissed: true }),
        player({ name: 'A Four', battingPosition: '4', runs: 25, balls: 27, fours: 2, isDismissed: false }),
      ],
      bowlers: [
        bowler({ name: 'B Bowl1', ballsBowled: 24, runs: 38, wickets: 2 }),
        bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 37, wickets: 2 }),
        bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 38, wickets: 1 }),
        bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 37, wickets: 1 }),
      ],
    });
    const inn2 = innings({
      inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A', totalRuns: 140, totalWickets: 6, totalBalls: 120,
      players: [
        player({ name: 'B One', battingPosition: '1', runs: 40, balls: 30, fours: 4, isDismissed: true, dismissalType: 'Caught', fielderName: 'A Two' }),
        player({ name: 'B Two', battingPosition: '2', runs: 35, balls: 28, fours: 3, isDismissed: true, dismissalType: 'Caught', fielderName: 'A Two' }),
        player({ name: 'B Three', battingPosition: '3', runs: 25, balls: 22, fours: 2, isDismissed: true, dismissalType: 'Caught', fielderName: 'A Two' }),
        player({ name: 'B Four', battingPosition: '4', runs: 20, balls: 20, fours: 1, isDismissed: true, dismissalType: 'Bowled' }),
        player({ name: 'B Five', battingPosition: '5', runs: 12, balls: 12, isDismissed: true, dismissalType: 'Bowled' }),
        player({ name: 'B Six', battingPosition: '6', runs: 8, balls: 8, isDismissed: true, dismissalType: 'Bowled' }),
      ],
      bowlers: [
        bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 35, wickets: 2 }),
        bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 35, wickets: 2 }),
        bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 35, wickets: 1 }),
        bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 35, wickets: 1 }),
      ],
    });
    const result = ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
    const aTwo = cand(result, 'A Two', 'Team A');
    expect(aTwo!.stats.catches).toBe(3);
    expect(aTwo!.weights.fielding).toBeCloseTo(0.12, 2);
    // 75 raw x 0.12 = 9.0 weighted fielding points.
    expect(aTwo!.breakdown.fieldingImpact).toBeGreaterThanOrEqual(8);
    expect(aTwo!.breakdown.fieldingImpact).toBeLessThanOrEqual(10);
  });
});

// ===========================================================================
// F2 — bowling scale recalibration + head-to-head fairness battery
// ===========================================================================

function bowlingSpellMatch(wickets: number, runsConceded: number, ballsBowled = 12) {
  const inn1 = innings({
    inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B', totalRuns: 95, totalWickets: 8, totalBalls: 60,
    players: [
      player({ name: 'A One', battingPosition: '1', runs: 30, balls: 18, fours: 3, isDismissed: true }),
      player({ name: 'A Two', battingPosition: '2', runs: 25, balls: 15, fours: 2, isDismissed: true }),
      player({ name: 'A Three', battingPosition: '3', runs: 18, balls: 12, fours: 1, isDismissed: true }),
      player({ name: 'A Four', battingPosition: '4', runs: 12, balls: 9, fours: 1, isDismissed: true }),
      player({ name: 'A Five', battingPosition: '5', runs: 10, balls: 6, fours: 1, isDismissed: true }),
    ],
    bowlers: [
      bowler({ name: 'SpellStar', ballsBowled, runs: runsConceded, wickets }),
      bowler({ name: 'B Bowl2', ballsBowled: 12, runs: 26, wickets: Math.max(0, 3 - Math.floor(wickets / 2)) }),
      bowler({ name: 'B Bowl3', ballsBowled: 12, runs: 27, wickets: 2 }),
      bowler({ name: 'B Bowl4', ballsBowled: 12, runs: 26, wickets: Math.max(0, 8 - wickets - 5) }),
      bowler({ name: 'B Bowl5', ballsBowled: 12, runs: 5, wickets: 0 }),
    ],
    fallOfWickets: [
      fow(1, 'A One', '2.3', 20, 'SpellStar'),
      fow(2, 'A Two', '5.2', 45, 'SpellStar'),
      fow(3, 'A Three', '7.1', 62, 'B Bowl3'),
      fow(4, 'A Four', '8.4', 78, 'SpellStar'),
      fow(5, 'A Five', '9.3', 88, 'B Bowl2'),
    ],
  });
  const inn2 = innings({
    inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A', totalRuns: 90, totalWickets: 7, totalBalls: 60,
    players: [
      player({ name: 'B One', battingPosition: '1', runs: 32, balls: 20, fours: 3, isDismissed: true }),
      player({ name: 'B Two', battingPosition: '2', runs: 28, balls: 18, fours: 2, isDismissed: true }),
      player({ name: 'B Three', battingPosition: '3', runs: 30, balls: 22, fours: 2, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'A Bowl1', ballsBowled: 12, runs: 22, wickets: 2 }),
      bowler({ name: 'A Bowl2', ballsBowled: 12, runs: 23, wickets: 2 }),
      bowler({ name: 'A Bowl3', ballsBowled: 12, runs: 22, wickets: 2 }),
      bowler({ name: 'A Bowl4', ballsBowled: 12, runs: 23, wickets: 1 }),
      bowler({ name: 'A Bowl5', ballsBowled: 12, runs: 0, wickets: 0 }),
    ],
  });
  return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 10, winner: 'Team A' });
}

function fiveOverLow() {
  const inn1 = innings({
    inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B', totalRuns: 42, totalWickets: 8, totalBalls: 30,
    players: [
      player({ name: 'BatStar', battingPosition: '1', runs: 19, balls: 8, fours: 2, sixes: 1, isDismissed: true }),
      player({ name: 'A Two', battingPosition: '2', runs: 8, balls: 6, fours: 1, isDismissed: true }),
      player({ name: 'A Three', battingPosition: '3', runs: 6, balls: 5, isDismissed: true }),
      player({ name: 'A Four', battingPosition: '4', runs: 4, balls: 4, isDismissed: true }),
      player({ name: 'A Five', battingPosition: '5', runs: 3, balls: 4, isDismissed: true }),
      player({ name: 'A Six', battingPosition: '6', runs: 2, balls: 3, isDismissed: true }),
    ],
    bowlers: [
      bowler({ name: 'CastBowler', ballsBowled: 6, runs: 8, wickets: 2 }),
      bowler({ name: 'B Bowl2', ballsBowled: 6, runs: 9, wickets: 2 }),
      bowler({ name: 'B Bowl3', ballsBowled: 6, runs: 8, wickets: 2 }),
      bowler({ name: 'B Bowl4', ballsBowled: 6, runs: 9, wickets: 1 }),
      bowler({ name: 'B Bowl5', ballsBowled: 6, runs: 8, wickets: 1 }),
    ],
    fallOfWickets: [
      fow(1, 'A Two', '1.2', 9, 'CastBowler'),
      fow(2, 'A Three', '2.4', 18, 'B Bowl2'),
      fow(3, 'BatStar', '3.1', 27, 'CastBowler'),
      fow(4, 'A Four', '3.5', 31, 'B Bowl3'),
      fow(5, 'A Five', '4.3', 38, 'B Bowl4'),
    ],
  });
  const inn2 = innings({
    inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A', totalRuns: 38, totalWickets: 6, totalBalls: 30,
    players: [
      player({ name: 'B One', battingPosition: '1', runs: 15, balls: 9, fours: 1, isDismissed: true }),
      player({ name: 'B Two', battingPosition: '2', runs: 12, balls: 8, fours: 1, isDismissed: true }),
      player({ name: 'B Three', battingPosition: '3', runs: 11, balls: 13, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'A Bowl1', ballsBowled: 6, runs: 8, wickets: 2 }),
      bowler({ name: 'A Bowl2', ballsBowled: 6, runs: 8, wickets: 1 }),
      bowler({ name: 'A Bowl3', ballsBowled: 6, runs: 7, wickets: 1 }),
      bowler({ name: 'A Bowl4', ballsBowled: 6, runs: 8, wickets: 1 }),
      bowler({ name: 'A Bowl5', ballsBowled: 6, runs: 7, wickets: 1 }),
    ],
  });
  return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 5, winner: 'Team A' });
}

describe('F2 — bowling scale recalibration', () => {
  it('(a) 3 wickets + tidy in a 10-over game -> bowling impact ~80-85, NOT capped 100 (was 100)', () => {
    const star = cand(bowlingSpellMatch(3, 11), 'SpellStar', 'Team B');
    const rawBowl = rawImpact(star!, 'bowling');
    expect(rawBowl).toBeGreaterThanOrEqual(78);
    expect(rawBowl).toBeLessThanOrEqual(87);
  });

  it('(b) 4-5 wickets + tidy -> bowling impact 95-100', () => {
    const four = cand(bowlingSpellMatch(4, 12), 'SpellStar', 'Team B');
    const five = cand(bowlingSpellMatch(5, 13), 'SpellStar', 'Team B');
    expect(rawImpact(four!, 'bowling')).toBeGreaterThanOrEqual(93);
    expect(rawImpact(four!, 'bowling')).toBeLessThanOrEqual(100);
    expect(rawImpact(five!, 'bowling')).toBeGreaterThanOrEqual(93);
    expect(rawImpact(five!, 'bowling')).toBeLessThanOrEqual(100);
  });

  it('(c) a regulation cast bowler in a short game no longer beats the standout batter (was 84.3 vs 59.1)', () => {
    const result = fiveOverLow();
    const cast = cand(result, 'CastBowler', 'Team B');
    const bat = cand(result, 'BatStar', 'Team A');
    expect(rawImpact(cast!, 'bowling')).toBeLessThanOrEqual(68);
    expect(cast!.finalScore).toBeLessThan(bat!.finalScore);
    expect(result!.manOfTheMatch.playerName).toBe('BatStar');
  });
});

// Mirrored head-to-head battery: four standout archetypes at matched
// (60%) excellence — batting star (45% of runs at 150% par SR),
// bowling star (4 wickets at 60% of par economy), all-rounder
// (60% batting + 3 wickets at 60% par economy), fielding star
// (3 catches + 1 run out). 2 lengths x 3 scoring levels x 2 modes x
// 2 team arrangements = 24 constructions. BEFORE (audit battery):
// bowler won 20/24 (83%); this battery pre-fix: bowler 8/12 on the
// unmirrored half.
function headToHead(overs: number, level: 'low' | 'par' | 'high', mode: 'defend' | 'chase', swap: boolean) {
  const parRpo = 5.0 + 22.0 / (Math.sqrt(overs) + 1.8);
  const parTotal = parRpo * overs;
  const mult = level === 'low' ? 0.65 : level === 'high' ? 1.35 : 1.0;
  const quota = Math.max(1, Math.round(overs / 5)) * 6;
  const totalBalls = overs * 6;
  const starTeam = swap ? 'Team B' : 'Team A';
  const otherTeam = swap ? 'Team A' : 'Team B';
  const firstTeam = swap ? otherTeam : starTeam;
  const Tfirst = Math.round(parTotal * mult);
  const Tsecond = mode === 'defend' ? Tfirst - 15 : Tfirst + 1;
  const Tstar = swap ? Tsecond : Tfirst;
  const Tother = swap ? Tfirst : Tsecond;

  const parSr = (parRpo / 6) * 100;
  const batRuns = Math.round(Tstar * 0.45);
  const batBalls = Math.max(4, Math.round(batRuns / ((parSr * 1.5) / 100)));
  const arBatRuns = Math.round(Tstar * 0.27);
  const arBatBalls = Math.max(4, Math.round(arBatRuns / ((parSr * 1.5) / 100)));
  const restRuns = Tstar - batRuns - arBatRuns;

  const starInn = innings({
    inningsNumber: swap ? 2 : 1, team: starTeam, bowlingTeam: otherTeam, totalRuns: Tstar, totalWickets: 8, totalBalls,
    players: [
      player({ name: 'BatStar', battingPosition: '1', runs: batRuns, balls: batBalls, fours: Math.floor(batRuns / 9), sixes: Math.floor(batRuns / 25), isDismissed: true, dismissalType: 'Caught', fielderName: 'FieldStar' }),
      player({ name: 'ArStar', battingPosition: '2', runs: arBatRuns, balls: arBatBalls, fours: Math.floor(arBatRuns / 10), isDismissed: true, dismissalType: 'Caught', fielderName: 'FieldStar' }),
      player({ name: 'Cast Three', battingPosition: '3', runs: Math.round(restRuns * 0.45), balls: Math.round(totalBalls * 0.3), fours: 2, isDismissed: true, dismissalType: 'Caught', fielderName: 'FieldStar' }),
      player({ name: 'Cast Four', battingPosition: '4', runs: Math.round(restRuns * 0.3), balls: Math.round(totalBalls * 0.22), fours: 1, isDismissed: true, dismissalType: 'Run Out', fielderName: 'FieldStar' }),
      player({ name: 'Cast Five', battingPosition: '5', runs: restRuns - Math.round(restRuns * 0.45) - Math.round(restRuns * 0.3), balls: Math.max(2, totalBalls - batBalls - arBatBalls - Math.round(totalBalls * 0.3) - Math.round(totalBalls * 0.22)), isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'BowlStar', ballsBowled: quota, runs: Math.round(0.6 * parRpo * (quota / 6)), wickets: 4 }),
      bowler({ name: 'Cast Bowl2', ballsBowled: quota, runs: Math.round(Tstar * 0.24), wickets: 2 }),
      bowler({ name: 'Cast Bowl3', ballsBowled: quota, runs: Math.round(Tstar * 0.24), wickets: 1 }),
      bowler({ name: 'Cast Bowl4', ballsBowled: quota, runs: Math.round(Tstar * 0.24), wickets: 1 }),
      bowler({ name: 'Cast Bowl5', ballsBowled: Math.max(0, totalBalls - quota * 4), runs: Math.max(0, Tstar - Math.round(0.6 * parRpo * (quota / 6)) - Math.round(Tstar * 0.72)), wickets: 0 }),
    ],
    fallOfWickets: [
      fow(1, 'BatStar', overs >= 20 ? '6.2' : '3.2', Math.round(Tstar * 0.4), 'BowlStar'),
      fow(2, 'ArStar', overs >= 20 ? '9.4' : '4.5', Math.round(Tstar * 0.62), 'BowlStar'),
      fow(3, 'Cast Three', overs >= 20 ? '13.1' : '6.3', Math.round(Tstar * 0.78), 'BowlStar'),
      fow(4, 'Cast Four', overs >= 20 ? '16.3' : '8.2', Math.round(Tstar * 0.9), 'BowlStar'),
    ],
  });
  const otherInn = innings({
    inningsNumber: swap ? 1 : 2, team: otherTeam, bowlingTeam: starTeam, totalRuns: Tother, totalWickets: mode === 'defend' ? 9 : 6, totalBalls,
    players: [
      player({ name: 'Cast One', battingPosition: '1', runs: Math.round(Tother * 0.3), balls: Math.round(totalBalls * 0.28), fours: 3, isDismissed: true }),
      player({ name: 'Cast Two', battingPosition: '2', runs: Math.round(Tother * 0.27), balls: Math.round(totalBalls * 0.26), fours: 2, isDismissed: true }),
      player({ name: 'Cast Three B', battingPosition: '3', runs: Math.round(Tother * 0.24), balls: Math.round(totalBalls * 0.24), fours: 2, isDismissed: true }),
      player({ name: 'FieldStar', battingPosition: '4', runs: 5, balls: 4, fours: 1, isDismissed: true }),
      player({ name: 'Cast Five B', battingPosition: '5', runs: Tother - Math.round(Tother * 0.81) - 5, balls: Math.max(2, Math.round(totalBalls * 0.18)), isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'ArStar', ballsBowled: quota, runs: Math.round(0.6 * parRpo * (quota / 6)), wickets: 3 }),
      bowler({ name: 'Cast Bowl2', ballsBowled: quota, runs: Math.round(Tother * 0.24), wickets: 2 }),
      bowler({ name: 'Cast Bowl3', ballsBowled: quota, runs: Math.round(Tother * 0.24), wickets: 1 }),
      bowler({ name: 'Cast Bowl4', ballsBowled: quota, runs: Math.round(Tother * 0.24), wickets: 1 }),
      bowler({ name: 'Cast Bowl5', ballsBowled: Math.max(0, totalBalls - quota * 4), runs: Math.max(0, Tother - Math.round(0.6 * parRpo * (quota / 6)) - Math.round(Tother * 0.72)), wickets: 0 }),
    ],
    fallOfWickets: [
      fow(1, 'Cast One', overs >= 20 ? '5.3' : '2.5', Math.round(Tother * 0.3), 'ArStar'),
      fow(2, 'Cast Two', overs >= 20 ? '10.2' : '5.1', Math.round(Tother * 0.55), 'ArStar'),
      fow(3, 'Cast Three B', overs >= 20 ? '15.4' : '7.4', Math.round(Tother * 0.8), 'ArStar'),
    ],
  });
  const inn1 = swap ? otherInn : starInn;
  const inn2 = swap ? starInn : otherInn;
  const winner = mode === 'defend' ? firstTeam : (swap ? starTeam : otherTeam);
  return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: overs, winner });
}

describe('F2 — head-to-head fairness battery (24 constructions)', () => {
  it('win shares: bowler no longer dominates; batter and all-rounder win their share', () => {
    const tally: Record<string, number> = {};
    for (const overs of [10, 20]) {
      for (const level of ['low', 'par', 'high'] as const) {
        for (const mode of ['defend', 'chase'] as const) {
          for (const swap of [false, true]) {
            const r = headToHead(overs, level, mode, swap);
            const w = r!.manOfTheMatch.playerName;
            tally[w] = (tally[w] || 0) + 1;
          }
        }
      }
    }
    const bowlShare = (tally['BowlStar'] || 0) / 24;
    // Audit battery BEFORE: bowler 83%. Target band ~35-65%
    // (one construction = 4.2 points on a 24-case battery).
    expect(bowlShare).toBeGreaterThanOrEqual(0.35);
    expect(bowlShare).toBeLessThanOrEqual(0.7);
    expect(tally['BatStar'] || 0).toBeGreaterThanOrEqual(4);
    expect(tally['ArStar'] || 0).toBeGreaterThanOrEqual(1);
    expect(tally['FieldStar'] || 0).toBe(0);
  });
});

// ===========================================================================
// F3 — token second-discipline dilution
// ===========================================================================

function twinMatch(kind: 'bat' | 'bowl') {
  if (kind === 'bat') {
    const inn1 = innings({
      inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B', totalRuns: 150, totalWickets: 6, totalBalls: 120,
      players: [
        player({ name: 'TwinPure', battingPosition: '1', runs: 60, balls: 40, fours: 7, isDismissed: true }),
        player({ name: 'TwinSpell', battingPosition: '2', runs: 60, balls: 40, fours: 7, isDismissed: true }),
        player({ name: 'A Three', battingPosition: '3', runs: 30, balls: 40, fours: 2, isDismissed: false }),
      ],
      bowlers: [
        bowler({ name: 'B Bowl1', ballsBowled: 24, runs: 38, wickets: 2 }),
        bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 38, wickets: 2 }),
        bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 37, wickets: 1 }),
        bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 37, wickets: 1 }),
        bowler({ name: 'B Bowl5', ballsBowled: 24, runs: 0, wickets: 0 }),
      ],
    });
    const inn2 = innings({
      inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A', totalRuns: 140, totalWickets: 7, totalBalls: 120,
      players: [
        player({ name: 'B One', battingPosition: '1', runs: 50, balls: 35, fours: 5, isDismissed: true }),
        player({ name: 'B Two', battingPosition: '2', runs: 45, balls: 35, fours: 4, isDismissed: true }),
        player({ name: 'B Three', battingPosition: '3', runs: 45, balls: 50, fours: 3, isDismissed: false }),
      ],
      bowlers: [
        bowler({ name: 'TwinSpell', ballsBowled: 5, runs: 9, wickets: 0 }),
        bowler({ name: 'A Bowl1', ballsBowled: 29, runs: 35, wickets: 2 }),
        bowler({ name: 'A Bowl2', ballsBowled: 29, runs: 35, wickets: 2 }),
        bowler({ name: 'A Bowl3', ballsBowled: 29, runs: 35, wickets: 2 }),
        bowler({ name: 'A Bowl4', ballsBowled: 28, runs: 26, wickets: 1 }),
      ],
    });
    return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
  }
  const inn1 = innings({
    inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B', totalRuns: 100, totalWickets: 8, totalBalls: 120,
    players: [
      player({ name: 'A One', battingPosition: '1', runs: 35, balls: 30, fours: 3, isDismissed: true }),
      player({ name: 'A Two', battingPosition: '2', runs: 30, balls: 30, fours: 2, isDismissed: true }),
      player({ name: 'A Three', battingPosition: '3', runs: 20, balls: 30, fours: 1, isDismissed: true }),
      player({ name: 'A Four', battingPosition: '4', runs: 15, balls: 30, fours: 1, isDismissed: true }),
    ],
    bowlers: [
      bowler({ name: 'TwinPureB', ballsBowled: 24, runs: 25, wickets: 4 }),
      bowler({ name: 'TwinCameoB', ballsBowled: 24, runs: 25, wickets: 4 }),
      bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 25, wickets: 0 }),
      bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 25, wickets: 0 }),
      bowler({ name: 'B Bowl5', ballsBowled: 24, runs: 0, wickets: 0 }),
    ],
  });
  const inn2 = innings({
    inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A', totalRuns: 95, totalWickets: 6, totalBalls: 120,
    players: [
      player({ name: 'TwinCameoB', battingPosition: '9', runs: 5, balls: 4, fours: 1, isDismissed: true }),
      player({ name: 'B One', battingPosition: '1', runs: 40, balls: 40, fours: 4, isDismissed: true }),
      player({ name: 'B Two', battingPosition: '2', runs: 30, balls: 35, fours: 3, isDismissed: true }),
      player({ name: 'B Three', battingPosition: '3', runs: 20, balls: 41, fours: 1, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 24, wickets: 2 }),
      bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 24, wickets: 2 }),
      bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 24, wickets: 1 }),
      bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 23, wickets: 1 }),
      bowler({ name: 'A Bowl5', ballsBowled: 24, runs: 0, wickets: 0 }),
    ],
  });
  return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team B' });
}

describe('F3 — token second discipline no longer dilutes', () => {
  it('60 off 40 + wicketless 5-ball spell == the no-bowling twin (was -4.3)', () => {
    const result = twinMatch('bat');
    const pure = cand(result, 'TwinPure', 'Team A');
    const spell = cand(result, 'TwinSpell', 'Team A');
    expect(Math.abs(spell!.finalScore - pure!.finalScore)).toBeLessThanOrEqual(0.5);
    expect(spell!.role).toBe('Batsman');
  });

  it('4/25 + 5 off 4 cameo == the DNB twin (was -8.7)', () => {
    const result = twinMatch('bowl');
    const pure = cand(result, 'TwinPureB', 'Team B');
    const cameo = cand(result, 'TwinCameoB', 'Team B');
    expect(Math.abs(cameo!.finalScore - pure!.finalScore)).toBeLessThanOrEqual(0.5);
    expect(cameo!.role).toBe('Bowler');
  });

  it('a REAL second discipline (60 off 40 + 2/20 in 4 overs) still gets all-rounder weights', () => {
    const inn1 = innings({
      inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B', totalRuns: 150, totalWickets: 6, totalBalls: 120,
      players: [
        player({ name: 'RealAR', battingPosition: '1', runs: 60, balls: 40, fours: 7, isDismissed: true }),
        player({ name: 'A Two', battingPosition: '2', runs: 45, balls: 35, fours: 5, isDismissed: true }),
        player({ name: 'A Three', battingPosition: '3', runs: 45, balls: 45, fours: 3, isDismissed: false }),
      ],
      bowlers: [
        bowler({ name: 'B Bowl1', ballsBowled: 24, runs: 38, wickets: 2 }),
        bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 38, wickets: 2 }),
        bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 37, wickets: 1 }),
        bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 37, wickets: 1 }),
      ],
    });
    const inn2 = innings({
      inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A', totalRuns: 140, totalWickets: 7, totalBalls: 120,
      players: [
        player({ name: 'B One', battingPosition: '1', runs: 50, balls: 35, fours: 5, isDismissed: true }),
        player({ name: 'B Two', battingPosition: '2', runs: 45, balls: 35, fours: 4, isDismissed: true }),
        player({ name: 'B Three', battingPosition: '3', runs: 45, balls: 50, fours: 3, isDismissed: false }),
      ],
      bowlers: [
        bowler({ name: 'RealAR', ballsBowled: 24, runs: 20, wickets: 2 }),
        bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 30, wickets: 2 }),
        bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 30, wickets: 2 }),
        bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 30, wickets: 1 }),
        bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 30, wickets: 0 }),
      ],
      fallOfWickets: [
        fow(1, 'B One', '7.2', 52, 'RealAR'),
        fow(2, 'B Two', '13.4', 98, 'RealAR'),
      ],
    });
    const result = ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
    const ar = cand(result, 'RealAR', 'Team A');
    expect(ar!.role).toBe('All-rounder');
    expect(ar!.weights.bowling).toBeGreaterThan(0.15);
    expect(ar!.weights.batting).toBeGreaterThan(0.4);
  });
});

// ===========================================================================
// F4 — monotonic all-rounder band
// ===========================================================================

function sweepMatch(ballsBowled: number, wickets: number) {
  const inn1 = innings({
    inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B', totalRuns: 155, totalWickets: 7, totalBalls: 120,
    players: [
      player({ name: 'SweepStar', battingPosition: '1', runs: 50, balls: 35, fours: 6, isDismissed: true }),
      player({ name: 'A Two', battingPosition: '2', runs: 40, balls: 30, fours: 4, isDismissed: true }),
      player({ name: 'A Three', battingPosition: '3', runs: 35, balls: 28, fours: 3, isDismissed: true }),
      player({ name: 'A Four', battingPosition: '4', runs: 30, balls: 27, fours: 2, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'B Bowl1', ballsBowled: 24, runs: 39, wickets: 2 }),
      bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 39, wickets: 2 }),
      bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 39, wickets: 2 }),
      bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 38, wickets: 1 }),
      bowler({ name: 'B Bowl5', ballsBowled: 24, runs: 0, wickets: 0 }),
    ],
  });
  // A genuinely good spell: economy 5.0 in a match scoring at ~7.5 RPO.
  const runsConc = Math.round((ballsBowled / 6) * 5.0);
  const inn2 = innings({
    inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A', totalRuns: 145, totalWickets: 8, totalBalls: 120,
    players: [
      player({ name: 'B One', battingPosition: '1', runs: 48, balls: 36, fours: 5, isDismissed: true }),
      player({ name: 'B Two', battingPosition: '2', runs: 40, balls: 32, fours: 4, isDismissed: true }),
      player({ name: 'B Three', battingPosition: '3', runs: 32, balls: 28, fours: 2, isDismissed: true }),
      player({ name: 'B Four', battingPosition: '4', runs: 25, balls: 24, fours: 1, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'SweepStar', ballsBowled, runs: runsConc, wickets }),
      bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 37, wickets: 2 }),
      bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 36, wickets: 2 }),
      bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 36, wickets: 2 }),
      bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 36, wickets: Math.max(0, 8 - wickets - 6) }),
    ],
    fallOfWickets: wickets > 0 ? [
      fow(1, 'B One', '3.2', 30, 'SweepStar'),
      ...(wickets > 1 ? [fow(2, 'B Two', '4.4', 52, 'SweepStar')] : []),
      ...(wickets > 2 ? [fow(3, 'B Three', '5.5', 74, 'SweepStar')] : []),
    ] : [],
  });
  return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
}

describe('F4 — improving a performance never lowers the final', () => {
  it('the growth sweep is monotonic non-decreasing (0.1 tolerance) along the improving path', () => {
    // Path: balls grow at fixed quality (economy 5.0), then wickets
    // grow at fixed balls, then balls grow at fixed wickets.
    const path: Array<[number, number]> = [[6, 0], [12, 0], [12, 1], [12, 2], [18, 2], [24, 2], [24, 3]];
    const finals = path.map(([b, w]) => cand(sweepMatch(b, w), 'SweepStar', 'Team A')!.finalScore);
    for (let i = 1; i < finals.length; i++) {
      expect(finals[i]).toBeGreaterThanOrEqual(finals[i - 1] - 0.1);
    }
    // The audit's named step: 0 -> 1 wicket at a 12-ball spell
    // (was 46.2 -> 45.1, a DROP, because the batting weight
    // collapsed 0.611 -> 0.458 at the old band edge).
    expect(finals[2]).toBeGreaterThanOrEqual(finals[1] - 0.1);
  });

  it('no weight cliff at the first wicket: batting weight moves smoothly', () => {
    const before = cand(sweepMatch(12, 0), 'SweepStar', 'Team A');
    const after = cand(sweepMatch(12, 1), 'SweepStar', 'Team A');
    // Old band edge collapsed the batting weight by ~0.15 in one step.
    expect(before!.weights.batting - after!.weights.batting).toBeLessThan(0.1);
  });
});

// ===========================================================================
// F5 — cache invalidation covers fielding credit and the result
// ===========================================================================

function f5Innings(bravoCatch: boolean) {
  const inn1 = innings({
    inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B', totalRuns: 150, totalWickets: 6, totalBalls: 120,
    players: [
      player({ name: 'Alpha', battingPosition: '1', runs: 60, balls: 40, fours: 7, isDismissed: true }),
      player({ name: 'Bravo', battingPosition: '2', runs: 59, balls: 40, fours: 7, isDismissed: true }),
      player({ name: 'A Three', battingPosition: '3', runs: 31, balls: 40, fours: 2, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'B Bowl1', ballsBowled: 24, runs: 38, wickets: 2 }),
      bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 38, wickets: 2 }),
      bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 37, wickets: 1 }),
      bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 37, wickets: 1 }),
    ],
  });
  const inn2 = innings({
    inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A', totalRuns: 140, totalWickets: 7, totalBalls: 120,
    players: [
      player({ name: 'B One', battingPosition: '1', runs: 58, balls: 38, fours: 6, isDismissed: true, dismissalType: 'Caught', ...(bravoCatch ? { fielderName: 'Bravo' } : {}) }),
      player({ name: 'B Two', battingPosition: '2', runs: 44, balls: 36, fours: 4, isDismissed: true, dismissalType: 'Caught', fielderName: 'A Three' }),
      player({ name: 'B Three', battingPosition: '3', runs: 38, balls: 46, fours: 3, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 35, wickets: 2 }),
      bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 35, wickets: 2 }),
      bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 35, wickets: 2 }),
      bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 35, wickets: 1 }),
    ],
  });
  return { inn1, inn2 };
}
function f5Match(inn1: InningsData, inn2: InningsData): MatchScorecard {
  return {
    id: 'f5-test', teamA: 'Team A', teamB: 'Team B', tossWinner: 'Team A', tossDecision: 'Batting',
    totalOvers: 20, status: 'COMPLETED', currentInnings: 2, targetScore: 141,
    winner: 'Team A', loser: 'Team B', result: 'Team A won by 10 runs', resultType: 'WIN',
    firstInnings: inn1, secondInnings: inn2, advancedSettings: { players: 11 } as any,
  } as MatchScorecard;
}

describe('F5 — fielding-only and result-only corrections invalidate the cached award', () => {
  it('crediting the runner-up with one catch flips the resolved winner WITHOUT forceRecalculate', () => {
    const { inn1, inn2 } = f5Innings(false);
    const match = f5Match(inn1, inn2);
    const first = ManOfTheMatchEngine.resolveForMatch(match);
    expect(first?.name).toBe('Alpha');
    // The correction: B One's catch is credited to Bravo. No runs,
    // balls, wickets or totals change — under the OLD hash nothing
    // hashed moved, so the cached Alpha award survived (audit F5:
    // stale 52.6 kept; forceRecalculate flipped it to 54.2).
    match.secondInnings = f5Innings(true).inn2;
    const second = ManOfTheMatchEngine.resolveForMatch(match);
    expect(second?.name).toBe('Bravo');
    expect(match.mom).toBe('Bravo');
  });

  it('a result-only correction (winner flipped) also invalidates the cache', () => {
    const { inn1, inn2 } = f5Innings(false);
    const match = f5Match(inn1, inn2);
    const first = ManOfTheMatchEngine.resolveForMatch(match);
    expect(first?.name).toBe('Alpha');
    match.winner = 'Team B';
    match.loser = 'Team A';
    match.result = 'Team B won by 10 runs';
    const flipped = ManOfTheMatchEngine.resolveForMatch(match);
    expect(flipped?.name).toBe('B One');
  });
});

// ===========================================================================
// F6 — super-over winner derived on the no-data path
// ===========================================================================

function tiedInnings() {
  const inn1 = innings({
    inningsNumber: 1, team: 'Alpha', bowlingTeam: 'Beta', totalRuns: 140, totalWickets: 6, totalBalls: 120,
    players: [
      player({ name: 'AlphaStar', battingPosition: '1', runs: 55, balls: 35, fours: 6, isDismissed: true }),
      player({ name: 'Al Two', battingPosition: '2', runs: 45, balls: 35, fours: 4, isDismissed: true }),
      player({ name: 'Al Three', battingPosition: '3', runs: 40, balls: 50, fours: 3, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'Be Bowl1', ballsBowled: 24, runs: 35, wickets: 2 }),
      bowler({ name: 'Be Bowl2', ballsBowled: 24, runs: 35, wickets: 2 }),
      bowler({ name: 'Be Bowl3', ballsBowled: 24, runs: 35, wickets: 1 }),
      bowler({ name: 'Be Bowl4', ballsBowled: 24, runs: 35, wickets: 1 }),
    ],
  });
  const inn2 = innings({
    inningsNumber: 2, team: 'Beta', bowlingTeam: 'Alpha', totalRuns: 140, totalWickets: 8, totalBalls: 120,
    players: [
      player({ name: 'BetaStar', battingPosition: '1', runs: 50, balls: 35, fours: 5, isDismissed: true }),
      player({ name: 'Be Two', battingPosition: '2', runs: 46, balls: 36, fours: 4, isDismissed: true }),
      player({ name: 'Be Three', battingPosition: '3', runs: 44, balls: 49, fours: 3, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'Al Bowl1', ballsBowled: 24, runs: 35, wickets: 2 }),
      bowler({ name: 'Al Bowl2', ballsBowled: 24, runs: 35, wickets: 2 }),
      bowler({ name: 'Al Bowl3', ballsBowled: 24, runs: 35, wickets: 2 }),
      bowler({ name: 'Al Bowl4', ballsBowled: 24, runs: 35, wickets: 2 }),
    ],
  });
  return { inn1, inn2 };
}

describe('F6 — super-over result text decides result treatment without SO data', () => {
  it('"Match Tied (Alpha won the Super Over)" with NO superOver option gives winner treatment', () => {
    const { inn1, inn2 } = tiedInnings();
    // The match-end finalisation path: no superOver data at all.
    // BEFORE: flat tie treatment for everyone — the Alpha star got
    // result impact 55 and lost to a Beta cast bowler (audit C-SO:
    // no-data crowned T C1 42.1, hero 36.1; with-data hero 61.3).
    const soText = ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, result: 'Match Tied (Alpha won the Super Over)' });
    const tieText = ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, result: 'Match Tied' });
    const heroSo = cand(soText, 'AlphaStar', 'Alpha');
    const heroTie = cand(tieText, 'AlphaStar', 'Alpha');
    expect(soText!.manOfTheMatch.playerName).toBe('AlphaStar');
    // Winner-level result treatment (raw 95 vs flat-tie 55):
    // weighted difference = (95 - 55) x ~0.11 ~ 4.4 points.
    expect(heroSo!.breakdown.resultImpact - heroTie!.breakdown.resultImpact).toBeGreaterThanOrEqual(3);
    expect(heroSo!.finalScore).toBeGreaterThan(heroTie!.finalScore);
  });

  it('the scorecard superOverResult field is honoured the same way', () => {
    const { inn1, inn2 } = tiedInnings();
    const match = {
      id: 'f6-test', teamA: 'Alpha', teamB: 'Beta', tossWinner: 'Alpha', tossDecision: 'Batting',
      totalOvers: 20, status: 'COMPLETED', currentInnings: 2, targetScore: 141,
      result: 'Match Tied', resultType: 'TIE',
      superOverResult: { winner: 'Alpha', resultText: 'Alpha won the Super Over' },
      firstInnings: inn1, secondInnings: inn2, advancedSettings: { players: 11 } as any,
    } as unknown as MatchScorecard;
    const withSo = ManOfTheMatchEngine.evaluateMatch(match);
    const hero = cand(withSo, 'AlphaStar', 'Alpha');
    const { inn1: p1, inn2: p2 } = tiedInnings();
    const plain = ManOfTheMatchEngine.evaluateMatch(p1, p2, { totalOvers: 20, result: 'Match Tied' });
    const heroPlain = cand(plain, 'AlphaStar', 'Alpha');
    expect(hero!.breakdown.resultImpact).toBeGreaterThan(heroPlain!.breakdown.resultImpact + 3);
  });
});

// ===========================================================================
// F7 + F9 — efficiency ramp and the duck floor (shared 5-over fixture)
// ===========================================================================

function cameoMatch(runs: number, balls: number) {
  const inn1 = innings({
    inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B', totalRuns: 55, totalWickets: 5, totalBalls: 30,
    players: [
      player({ name: 'Cameo', battingPosition: '1', runs, balls, fours: runs >= 8 ? 2 : 0, sixes: runs >= 12 ? 1 : 0, isDismissed: true }),
      player({ name: 'Regulation', battingPosition: '2', runs: 15, balls: 10, fours: 1, isDismissed: true }),
      player({ name: 'A Three', battingPosition: '3', runs: 10, balls: 8, fours: 1, isDismissed: true }),
      player({ name: 'A Four', battingPosition: '4', runs: 10, balls: 9, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'B Bowl1', ballsBowled: 6, runs: 12, wickets: 1 }),
      bowler({ name: 'B Bowl2', ballsBowled: 6, runs: 11, wickets: 1 }),
      bowler({ name: 'B Bowl3', ballsBowled: 6, runs: 11, wickets: 1 }),
      bowler({ name: 'B Bowl4', ballsBowled: 6, runs: 11, wickets: 1 }),
      bowler({ name: 'B Bowl5', ballsBowled: 6, runs: 10, wickets: 1 }),
    ],
  });
  const inn2 = innings({
    inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A', totalRuns: 50, totalWickets: 6, totalBalls: 30,
    players: [
      player({ name: 'B One', battingPosition: '1', runs: 20, balls: 12, fours: 2, isDismissed: true }),
      player({ name: 'B Two', battingPosition: '2', runs: 16, balls: 10, fours: 1, isDismissed: true }),
      player({ name: 'B Three', battingPosition: '3', runs: 14, balls: 8, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'A Bowl1', ballsBowled: 6, runs: 10, wickets: 2 }),
      bowler({ name: 'A Bowl2', ballsBowled: 6, runs: 10, wickets: 1 }),
      bowler({ name: 'A Bowl3', ballsBowled: 6, runs: 10, wickets: 1 }),
      bowler({ name: 'A Bowl4', ballsBowled: 6, runs: 10, wickets: 1 }),
      bowler({ name: 'A Bowl5', ballsBowled: 6, runs: 10, wickets: 1 }),
    ],
  });
  return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 5, winner: 'Team A' });
}

describe('F7 — the 3-ball efficiency cliff is smoothed', () => {
  it('20 off 2 vs 20 off 3 differ by <= 6 final points (was 19.8)', () => {
    const off2 = cand(cameoMatch(20, 2), 'Cameo', 'Team A');
    const off3 = cand(cameoMatch(20, 3), 'Cameo', 'Team A');
    expect(Math.abs(off2!.finalScore - off3!.finalScore)).toBeLessThanOrEqual(6);
  });

  it('ordering holds: 20 off 2 > 20 off 3 > 20 off 6, and the cameo still beats a regulation innings clearly', () => {
    const off2 = cand(cameoMatch(20, 2), 'Cameo', 'Team A');
    const off3 = cand(cameoMatch(20, 3), 'Cameo', 'Team A');
    const off6 = cand(cameoMatch(20, 6), 'Cameo', 'Team A');
    const reg = cand(cameoMatch(20, 2), 'Regulation', 'Team A');
    expect(off2!.finalScore).toBeGreaterThan(off3!.finalScore);
    expect(off3!.finalScore).toBeGreaterThan(off6!.finalScore);
    expect(off2!.finalScore - reg!.finalScore).toBeGreaterThanOrEqual(15);
  });
});

describe('F9 — a duck earns zero batting points at EVERY ball count', () => {
  it('0 off 3: batting contribution 0, no pressure floor, final == the 0-off-2 twin', () => {
    const duck3 = cand(cameoMatch(0, 3), 'Cameo', 'Team A');
    const duck2 = cand(cameoMatch(0, 2), 'Cameo', 'Team A');
    // Clean duck records (0 runs, 0 boundaries): BEFORE, 0 off 3
    // scored 16.9-19.7 — the SR-0 efficiency formula returned a
    // ~5.75 raw residual once the 3-ball gate opened, and the
    // 3-ball pressure gate added its floor on top.
    expect(duck3!.breakdown.battingImpact).toBe(0);
    expect(duck3!.breakdown.pressureImpact).toBe(0);
    expect(Math.abs(duck3!.finalScore - duck2!.finalScore)).toBeLessThanOrEqual(0.5);
  });
});

// ===========================================================================
// F8 — the 6-ball economy cliff is blended
// ===========================================================================

function microSpellMatch(ballsBowled: number) {
  const inn1 = innings({
    inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B', totalRuns: 160, totalWickets: 7, totalBalls: 120,
    players: [
      player({ name: 'A One', battingPosition: '1', runs: 55, balls: 40, fours: 6, isDismissed: true }),
      player({ name: 'A Two', battingPosition: '2', runs: 45, balls: 35, fours: 4, isDismissed: true }),
      player({ name: 'A Three', battingPosition: '3', runs: 35, balls: 25, fours: 3, isDismissed: true }),
      player({ name: 'A Four', battingPosition: '4', runs: 25, balls: 20, fours: 2, isDismissed: true }),
    ],
    bowlers: [
      bowler({ name: 'MicroSpell', ballsBowled, runs: 30, wickets: 1 }),
      bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 33, wickets: 2 }),
      bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 33, wickets: 2 }),
      bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 32, wickets: 1 }),
      bowler({ name: 'B Bowl5', ballsBowled: 24, runs: 32, wickets: 1 }),
    ],
    fallOfWickets: [fow(1, 'A Two', '1.3', 15, 'MicroSpell')],
  });
  const inn2 = innings({
    inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A', totalRuns: 150, totalWickets: 8, totalBalls: 120,
    players: [
      player({ name: 'B One', battingPosition: '1', runs: 52, balls: 38, fours: 5, isDismissed: true }),
      player({ name: 'B Two', battingPosition: '2', runs: 42, balls: 34, fours: 4, isDismissed: true }),
      player({ name: 'B Three', battingPosition: '3', runs: 32, balls: 26, fours: 2, isDismissed: true }),
      player({ name: 'B Four', battingPosition: '4', runs: 24, balls: 22, fours: 1, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 38, wickets: 2 }),
      bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 38, wickets: 2 }),
      bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 37, wickets: 2 }),
      bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 37, wickets: 2 }),
    ],
  });
  return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
}

describe('F8 — economy continuity across the 6-ball boundary', () => {
  it('1 wicket / 30 runs: 5 balls vs 6 balls differ by <= 3 final points (was 6.2)', () => {
    const five = cand(microSpellMatch(5), 'MicroSpell', 'Team B');
    const six = cand(microSpellMatch(6), 'MicroSpell', 'Team B');
    expect(Math.abs(five!.finalScore - six!.finalScore)).toBeLessThanOrEqual(3);
  });
});

// ===========================================================================
// F10 — fielding double-credit with inconsistent positional ids
// ===========================================================================

function x1Match(inconsistent: boolean) {
  const victim = player({
    id: 'p_victim_slot', playerId: 'stable_victim', name: 'Victim', battingPosition: '1',
    runs: 20, balls: 15, fours: 2, isDismissed: true, dismissalType: 'Caught', fielderName: 'Sniper',
  });
  const other = player({
    id: 'p_other_slot', playerId: 'stable_other', name: 'Other', battingPosition: '2',
    runs: 30, balls: 20, fours: 3, isDismissed: true, dismissalType: 'Bowled',
  });
  const inn1 = innings({
    inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B', totalRuns: 120, totalWickets: 5, totalBalls: 120,
    players: [
      victim, other,
      player({ name: 'A Three', battingPosition: '3', runs: 35, balls: 30, fours: 3, isDismissed: true }),
      player({ name: 'A Four', battingPosition: '4', runs: 35, balls: 55, fours: 2, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'B Bowl1', ballsBowled: 24, runs: 30, wickets: 2 }),
      bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 30, wickets: 1 }),
      bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 30, wickets: 1 }),
      bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 30, wickets: 1 }),
    ],
    fallOfWickets: [
      fow(1, 'Victim', '4.2', 25, 'B Bowl1', 'Sniper', { playerId: inconsistent ? 'p_other_slot' : 'p_victim_slot', dismissalType: 'Caught' }),
      fow(2, 'Other', '6.1', 55, 'B Bowl2', undefined, { playerId: 'p_other_slot', dismissalType: 'Bowled' }),
    ],
  });
  const inn2 = innings({
    inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A', totalRuns: 110, totalWickets: 6, totalBalls: 120,
    players: [
      player({ name: 'Sniper', battingPosition: '1', runs: 40, balls: 32, fours: 4, isDismissed: true }),
      player({ name: 'B Two', battingPosition: '2', runs: 38, balls: 30, fours: 3, isDismissed: true }),
      player({ name: 'B Three', battingPosition: '3', runs: 32, balls: 58, fours: 2, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 28, wickets: 2 }),
      bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 28, wickets: 2 }),
      bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 27, wickets: 1 }),
      bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 27, wickets: 1 }),
    ],
  });
  return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
}

describe('F10 — one dismissal credits exactly one catch, whatever the ids say', () => {
  it('consistent ids -> 1 catch', () => {
    expect(cand(x1Match(false), 'Sniper', 'Team B')!.stats.catches).toBe(1);
  });
  it('inconsistent positional ids -> still 1 catch (was 2)', () => {
    // The FoW row for Victim carries Other's positional slot id.
    // BEFORE: source 1 borrowed the row's fielder for Other via the
    // positional match AND source 2 missed its dedupe — Sniper was
    // credited twice for one dismissal (final 50.6 vs 47.6).
    expect(cand(x1Match(true), 'Sniper', 'Team B')!.stats.catches).toBe(1);
  });
});

// ===========================================================================
// F11 — retired hurt is not an unbeaten finish
// ===========================================================================

function retiredHurtMatch(kind: 'anchor' | 'chase' | 'returned') {
  if (kind === 'anchor') {
    const inn1 = innings({
      inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B', totalRuns: 150, totalWickets: 5, totalBalls: 120,
      players: [
        player({ name: 'HurtHero', battingPosition: '1', runs: 40, balls: 25, fours: 5, isDismissed: false, dismissalType: 'Retired Hurt', dismissalText: 'retired hurt' }),
        player({ name: 'A Two', battingPosition: '2', runs: 38, balls: 30, fours: 4, isDismissed: true }),
        player({ name: 'A Three', battingPosition: '3', runs: 36, balls: 30, fours: 3, isDismissed: true }),
        player({ name: 'A Four', battingPosition: '4', runs: 36, balls: 35, fours: 2, isDismissed: false }),
      ],
      bowlers: [
        bowler({ name: 'B Bowl1', ballsBowled: 24, runs: 38, wickets: 2 }),
        bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 38, wickets: 1 }),
        bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 37, wickets: 1 }),
        bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 37, wickets: 1 }),
      ],
    });
    const inn2 = innings({
      inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A', totalRuns: 140, totalWickets: 7, totalBalls: 120,
      players: [
        player({ name: 'B One', battingPosition: '1', runs: 48, balls: 35, fours: 5, isDismissed: true }),
        player({ name: 'B Two', battingPosition: '2', runs: 44, balls: 35, fours: 4, isDismissed: true }),
        player({ name: 'B Three', battingPosition: '3', runs: 48, balls: 50, fours: 3, isDismissed: false }),
      ],
      bowlers: [
        bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 35, wickets: 2 }),
        bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 35, wickets: 2 }),
        bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 35, wickets: 2 }),
        bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 35, wickets: 1 }),
      ],
    });
    return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
  }
  if (kind === 'chase') {
    const inn1 = innings({
      inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B', totalRuns: 150, totalWickets: 6, totalBalls: 120,
      players: [
        player({ name: 'A One', battingPosition: '1', runs: 52, balls: 38, fours: 6, isDismissed: true }),
        player({ name: 'A Two', battingPosition: '2', runs: 44, balls: 34, fours: 4, isDismissed: true }),
        player({ name: 'A Three', battingPosition: '3', runs: 30, balls: 26, fours: 2, isDismissed: true }),
        player({ name: 'A Four', battingPosition: '4', runs: 24, balls: 22, fours: 1, isDismissed: false }),
      ],
      bowlers: [
        bowler({ name: 'B Bowl1', ballsBowled: 24, runs: 38, wickets: 2 }),
        bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 38, wickets: 2 }),
        bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 37, wickets: 1 }),
        bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 37, wickets: 1 }),
      ],
    });
    const inn2 = innings({
      inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A', totalRuns: 151, totalWickets: 4, totalBalls: 118,
      players: [
        player({ name: 'HurtChaser', battingPosition: '1', runs: 40, balls: 25, fours: 5, isDismissed: false, dismissalType: 'Retire Hurt', dismissalText: 'retired hurt' }),
        player({ name: 'RealFinisher', battingPosition: '2', runs: 45, balls: 30, fours: 5, isDismissed: false }),
        player({ name: 'B Three', battingPosition: '3', runs: 36, balls: 32, fours: 3, isDismissed: true }),
        player({ name: 'B Four', battingPosition: '4', runs: 30, balls: 31, fours: 2, isDismissed: true }),
      ],
      bowlers: [
        bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 38, wickets: 1 }),
        bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 38, wickets: 1 }),
        bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 38, wickets: 1 }),
        bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 37, wickets: 1 }),
      ],
    });
    return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team B' });
  }
  const inn1 = innings({
    inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B', totalRuns: 150, totalWickets: 5, totalBalls: 120,
    players: [
      player({ name: 'ReturnedHero', battingPosition: '1', runs: 55, balls: 35, fours: 6, isDismissed: false }),
      player({ name: 'A Two', battingPosition: '2', runs: 38, balls: 30, fours: 4, isDismissed: true }),
      player({ name: 'A Three', battingPosition: '3', runs: 30, balls: 28, fours: 3, isDismissed: true }),
      player({ name: 'A Four', battingPosition: '4', runs: 27, balls: 27, fours: 2, isDismissed: true }),
    ],
    bowlers: [
      bowler({ name: 'B Bowl1', ballsBowled: 24, runs: 38, wickets: 2 }),
      bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 38, wickets: 1 }),
      bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 37, wickets: 1 }),
      bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 37, wickets: 1 }),
    ],
  });
  const inn2 = innings({
    inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A', totalRuns: 140, totalWickets: 7, totalBalls: 120,
    players: [
      player({ name: 'B One', battingPosition: '1', runs: 48, balls: 35, fours: 5, isDismissed: true }),
      player({ name: 'B Two', battingPosition: '2', runs: 44, balls: 35, fours: 4, isDismissed: true }),
      player({ name: 'B Three', battingPosition: '3', runs: 48, balls: 50, fours: 3, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 35, wickets: 2 }),
      bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 35, wickets: 2 }),
      bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 35, wickets: 2 }),
      bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 35, wickets: 1 }),
    ],
  });
  return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
}

describe('F11 — retired hurt earns no unbeaten-finisher treatment', () => {
  it('1st innings: no anchor bonus, no "Unbeaten anchor" evidence for the non-returning retired-hurt batter', () => {
    const hero = cand(retiredHurtMatch('anchor'), 'HurtHero', 'Team A');
    expect(hero!.details.isFinisherNotOut).toBe(false);
    expect(hero!.rawEvidence.some((e) => /unbeaten/i.test(e))).toBe(false);
  });

  it('chase: the retired-hurt batter is no finisher; the genuine not-out finisher keeps his bonus', () => {
    const result = retiredHurtMatch('chase');
    const hurt = cand(result, 'HurtChaser', 'Team B');
    const real = cand(result, 'RealFinisher', 'Team B');
    expect(hurt!.details.isFinisherNotOut).toBe(false);
    expect(real!.details.isFinisherNotOut).toBe(true);
    expect(real!.finalScore).toBeGreaterThan(hurt!.finalScore);
  });

  it('a batter who retired hurt, RETURNED and finished not out keeps the anchor treatment', () => {
    // applyResumption clears dismissalType/dismissalText on return,
    // so a returned batter's record is a plain not-out record — the
    // bonuses are legitimate and must survive.
    const hero = cand(retiredHurtMatch('returned'), 'ReturnedHero', 'Team A');
    expect(hero!.rawEvidence.some((e) => /unbeaten anchor/i.test(e))).toBe(true);
  });
});

// ===========================================================================
// F12 — corrupt records score zero; cricketing tie-break
// ===========================================================================

function corruptMatch() {
  const inn1 = innings({
    inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B', totalRuns: 130, totalWickets: 6, totalBalls: 120,
    players: [
      player({ name: 'CorruptBat', battingPosition: '1', runs: 20, balls: 0, fours: 2, isDismissed: true }),
      player({ name: 'A Two', battingPosition: '2', runs: 45, balls: 35, fours: 5, isDismissed: true }),
      player({ name: 'A Three', battingPosition: '3', runs: 38, balls: 32, fours: 3, isDismissed: true }),
      player({ name: 'A Four', battingPosition: '4', runs: 27, balls: 53, fours: 1, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'CorruptBowl', ballsBowled: 0, runs: 0, wickets: 3 }),
      bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 33, wickets: 1 }),
      bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 33, wickets: 1 }),
      bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 32, wickets: 1 }),
      bowler({ name: 'B Bowl5', ballsBowled: 24, runs: 32, wickets: 0 }),
    ],
  });
  const inn2 = innings({
    inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A', totalRuns: 125, totalWickets: 7, totalBalls: 120,
    players: [
      player({ name: 'B One', battingPosition: '1', runs: 48, balls: 36, fours: 5, isDismissed: true }),
      player({ name: 'B Two', battingPosition: '2', runs: 42, balls: 34, fours: 4, isDismissed: true }),
      player({ name: 'B Three', battingPosition: '3', runs: 35, balls: 50, fours: 2, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 32, wickets: 2 }),
      bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 31, wickets: 2 }),
      bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 31, wickets: 2 }),
      bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 31, wickets: 1 }),
    ],
  });
  return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
}

describe('F12a — impossible records score zero in that discipline', () => {
  it('a bowler with 3 wickets but 0 balls bowled gets bowling impact 0 (was raw 54.8-63.3)', () => {
    const corrupt = cand(corruptMatch(), 'CorruptBowl', 'Team B');
    expect(corrupt!.breakdown.bowlingImpact).toBe(0);
  });
  it('a batter with 20 runs but 0 balls faced gets batting impact 0', () => {
    const corrupt = cand(corruptMatch(), 'CorruptBat', 'Team A');
    expect(corrupt!.breakdown.battingImpact).toBe(0);
  });
});

function tieBreakMatch(reverse: boolean) {
  // Engineered exact tie (found by grid search against the fixed
  // engine): Zed 54 off 40 (share 36% -> winner result 95, out in
  // the powerplay -> pressure 50) vs Aaron 48 off 32 (share 32% ->
  // result 80, out at the death -> pressure 65). The result and
  // pressure differences cancel EXACTLY in the weighted sum: both
  // finish at final 60.5 / base 60.510, with Zed's result impact
  // higher (10.8 vs 9.1 weighted) and Aaron's pressure higher
  // (7.4 vs 5.7). Aaron is alphabetically first AND has the higher
  // pressure — the OLD chain (pressure tier first, name last)
  // picked Aaron; the cricketing chain must pick Zed.
  const zed = player({ name: 'Zed', battingPosition: '1', runs: 54, balls: 40, fours: 6, isDismissed: true });
  const aaron = player({ name: 'Aaron', battingPosition: '2', runs: 48, balls: 32, fours: 7, isDismissed: true });
  const inn1 = innings({
    inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B', totalRuns: 150, totalWickets: 6, totalBalls: 120,
    players: [
      ...(reverse ? [aaron, zed] : [zed, aaron]),
      player({ name: 'A Three', battingPosition: '3', runs: 48, balls: 48, fours: 3, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'B Bowl1', ballsBowled: 24, runs: 38, wickets: 2 }),
      bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 38, wickets: 2 }),
      bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 37, wickets: 1 }),
      bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 37, wickets: 1 }),
    ],
    fallOfWickets: [
      fow(1, 'Zed', '2.3', 30, 'B Bowl1'),
      fow(2, 'Aaron', '18.2', 140, 'B Bowl2'),
    ],
  });
  const inn2 = innings({
    inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A', totalRuns: 140, totalWickets: 7, totalBalls: 120,
    players: [
      player({ name: 'B One', battingPosition: '1', runs: 50, balls: 38, fours: 5, isDismissed: true }),
      player({ name: 'B Two', battingPosition: '2', runs: 46, balls: 36, fours: 4, isDismissed: true }),
      player({ name: 'B Three', battingPosition: '3', runs: 44, balls: 46, fours: 3, isDismissed: false }),
    ],
    bowlers: [
      bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 35, wickets: 2 }),
      bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 35, wickets: 2 }),
      bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 35, wickets: 2 }),
      bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 35, wickets: 1 }),
    ],
  });
  return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
}

describe('F12b — exact ties break on cricket, not alphabet', () => {
  it('higher result impact wins an exact tie against alphabetical order and higher pressure', () => {
    const result = tieBreakMatch(false);
    const zed = cand(result, 'Zed', 'Team A');
    const aaron = cand(result, 'Aaron', 'Team A');
    expect(zed!.finalScore).toBe(aaron!.finalScore);
    expect(Math.abs(zed!.baseScore - aaron!.baseScore)).toBeLessThan(0.05);
    expect(zed!.breakdown.resultImpact).toBeGreaterThan(aaron!.breakdown.resultImpact);
    expect(aaron!.breakdown.pressureImpact).toBeGreaterThan(zed!.breakdown.pressureImpact);
    const ranked = [...(result!.allCandidates || [])].sort((a, b) => b.finalScore - a.finalScore);
    const pair = ranked.filter((c) => c.playerName === 'Zed' || c.playerName === 'Aaron');
    expect(pair[0].playerName).toBe('Zed');
  });

  it('the tie-break is input-order independent', () => {
    const forward = tieBreakMatch(false);
    const reversed = tieBreakMatch(true);
    const rankOf = (r: Res) => [...(r!.allCandidates || [])].findIndex((c) => c.playerName === 'Zed');
    // allCandidates is returned in ranked order; Zed must outrank
    // Aaron in both input orders.
    const aaronIdx = (r: Res) => [...(r!.allCandidates || [])].findIndex((c) => c.playerName === 'Aaron');
    expect(rankOf(forward)).toBeLessThan(aaronIdx(forward));
    expect(rankOf(reversed)).toBeLessThan(aaronIdx(reversed));
    expect(rankOf(forward)).toBe(rankOf(reversed));
  });
});
