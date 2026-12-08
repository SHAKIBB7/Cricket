/**
 * Bug Hunt 7 (2026-12-08) — probes for the defects the four-area
 * audit of the last two days' releases (v2.3.18–v2.3.33) found.
 * Each test pins the CORRECT behaviour; they were written against
 * the audited code first (failing = the bug is real), and the fix
 * in the same release turns them green. The rule, as in Bug Hunt
 * 6: only probe-proven defects are fixed.
 */
import { describe, expect, it } from 'vitest';
import { ManOfTheMatchEngine } from '../domain/cricket/analytics/ManOfTheMatchEngine';
import { playerNameKey } from '../domain/cricket/formatters';
import { wicketsTakenByBowler } from '../domain/cricket/analytics/wicketsTaken';
import { aggregateWagonFromEvents } from '../domain/cricket/wagonWheel';
import { EventSourcedMatchEngine } from '../domain/cricket/match-engine/EventSourcedMatchEngine';
import type { Bowler, FallOfWicket, InningsData, Player } from '../domain/cricket/types';

// --- fixture helpers (same shapes as motm-fix-2026-12-07) --------
function player(overrides: Partial<Player>): Player {
  return {
    id: overrides.id || `p_${Math.random().toString(36).substring(2, 7)}`,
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
  };
}
function bowler(overrides: Partial<Bowler>): Bowler {
  return {
    id: overrides.id || `b_${Math.random().toString(36).substring(2, 7)}`,
    name: overrides.name || 'Test Bowler',
    ballsBowled: overrides.ballsBowled ?? 0,
    maidens: overrides.maidens ?? 0,
    runs: overrides.runs ?? 0,
    wickets: overrides.wickets ?? 0,
    overHistory: overrides.overHistory || [],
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
function fow(wicket: number, playerName: string, over: string, score: number, bowlerName?: string): FallOfWicket {
  return { wicket, player: playerName, over, score, bowler: bowlerName };
}
function cand(result: ReturnType<typeof ManOfTheMatchEngine.evaluateMatch>, name: string, team?: string) {
  const c = (result!.allCandidates || []).find(
    (x) => x.playerName === name && (team === undefined || x.team === team)
  );
  expect(c, `candidate ${name}`).toBeTruthy();
  return c!;
}

// ===========================================================================
// M1 — quality bonus must not be credited from bowler-less FoW rows
// (it bypassed TAIMUR'S RULE: a wicketless above-par bowler banked
// up to 8 quality points from wickets he did not take).
// ===========================================================================
describe('BH7-M1 — bowler-less FoW rows pay no quality bonus', () => {
  it('the econ-11 wicketless bowler still earns ~0 when FoW rows carry no bowler', () => {
    const inn1 = innings({
      inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B',
      totalRuns: 160, totalWickets: 7, totalBalls: 120,
      players: [
        player({ name: 'A One', battingPosition: '1', runs: 55, balls: 40, fours: 6, isDismissed: true }),
        player({ name: 'A Two', battingPosition: '2', runs: 45, balls: 35, fours: 5, isDismissed: true }),
        player({ name: 'A Three', battingPosition: '3', runs: 35, balls: 25, fours: 3, isDismissed: true }),
        player({ name: 'A Four', battingPosition: '4', runs: 25, balls: 20, fours: 2, isDismissed: true }),
      ],
      bowlers: [
        bowler({ name: 'ExpensiveBowler', ballsBowled: 24, runs: 44, wickets: 0, maidens: 1 }),
        bowler({ name: 'B Four', ballsBowled: 24, runs: 70, wickets: 5 }),
        bowler({ name: 'B Five', ballsBowled: 24, runs: 46, wickets: 2 }),
      ],
      // NO bowler on any row (imported / legacy card shape), with
      // wickets in the powerplay and the death — the phases the
      // quality bonus pays for.
      fallOfWickets: [
        fow(1, 'A One', '2.3', 20),
        fow(2, 'A Two', '12.1', 110),
        fow(3, 'A Three', '17.2', 140),
        fow(4, 'A Four', '18.4', 150),
      ],
    });
    const inn2 = innings({
      inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A',
      totalRuns: 150, totalWickets: 9, totalBalls: 120,
      players: [
        player({ name: 'B One', battingPosition: '1', runs: 50, balls: 38, fours: 6, isDismissed: true }),
        player({ name: 'B Two', battingPosition: '2', runs: 40, balls: 30, fours: 4, isDismissed: true }),
      ],
      bowlers: [
        bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 40, wickets: 3 }),
        bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 38, wickets: 2 }),
      ],
    });
    const result = ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
    const expensive = cand(result, 'ExpensiveBowler', 'Team B');
    expect(expensive.stats.economy).toBeCloseTo(11, 0);
    expect(expensive.breakdown.bowlingImpact).toBeLessThan(0.5);
  });
});

// ===========================================================================
// M2 — the super-over winner must feed the pressure and context
// channels too, not only result impact.
// ===========================================================================
describe('BH7-M2 — SO winner reaches pressure + context channels', () => {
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
        // A genuinely strong spell: 4 wickets at economy 5 — clears
        // the pressure channel's bowling >= 50 winner gate.
        bowler({ name: 'Al Bowl1', ballsBowled: 24, runs: 20, wickets: 4 }),
        bowler({ name: 'Al Bowl2', ballsBowled: 24, runs: 40, wickets: 2 }),
        bowler({ name: 'Al Bowl3', ballsBowled: 24, runs: 40, wickets: 1 }),
        bowler({ name: 'Al Bowl4', ballsBowled: 24, runs: 40, wickets: 1 }),
      ],
    });
    return { inn1, inn2 };
  }

  it('the SO winner earns the pressure/context winner treatment, not the flat-tie one', () => {
    const a = tiedInnings();
    const viaText = ManOfTheMatchEngine.evaluateMatch(a.inn1, a.inn2, {
      totalOvers: 20, result: 'Match Tied (Alpha won the Super Over)',
    });
    const b = tiedInnings();
    const viaOption = ManOfTheMatchEngine.evaluateMatch(b.inn1, b.inn2, {
      totalOvers: 20, superOver: { winner: 'Alpha' }, result: 'Match Tied',
    });
    const c = tiedInnings();
    const plainTie = ManOfTheMatchEngine.evaluateMatch(c.inn1, c.inn2, {
      totalOvers: 20, result: 'Match Tied',
    });
    const textBowler = cand(viaText, 'Al Bowl1', 'Alpha');
    const optBowler = cand(viaOption, 'Al Bowl1', 'Alpha');
    const tieBowler = cand(plainTie, 'Al Bowl1', 'Alpha');
    // The two real SO-winner shapes agree exactly…
    expect(textBowler.breakdown.pressureImpact).toBeCloseTo(optBowler.breakdown.pressureImpact, 1);
    expect(textBowler.finalScore).toBeCloseTo(optBowler.finalScore, 1);
    // …and both pay the winner's pressure bonus the flat tie does
    // not (pre-fix the SO path scored pressure 7.4, exactly the
    // tie's — the +15 defending bonus and context lift were lost
    // while result impact already treated Alpha as winners).
    expect(textBowler.breakdown.pressureImpact).toBeGreaterThan(tieBowler.breakdown.pressureImpact + 1);
    // finalScore embeds the context modifier, so the lift shows here.
    expect(textBowler.finalScore).toBeGreaterThan(tieBowler.finalScore + 3);
  });
});

// ===========================================================================
// M3 — match benchmarks (par) must be computed from the MAIN match
// only; super-over innings score at exhibition rates and inflated
// par loosens TAIMUR'S RULE economy gate.
// ===========================================================================
describe('BH7-M3 — super-over innings do not inflate match par', () => {
  function tiedMatch(withSuperOver: boolean) {
    const inn1 = innings({
      inningsNumber: 1, team: 'Alpha', bowlingTeam: 'Beta', totalRuns: 90, totalWickets: 6, totalBalls: 60,
      players: [player({ name: 'A One', battingPosition: '1', runs: 50, balls: 30, fours: 5, isDismissed: true })],
      bowlers: [bowler({ name: 'Be Bowl1', ballsBowled: 12, runs: 45, wickets: 3 })],
    });
    const inn2 = innings({
      inningsNumber: 2, team: 'Beta', bowlingTeam: 'Alpha', totalRuns: 90, totalWickets: 8, totalBalls: 60,
      players: [player({ name: 'B One', battingPosition: '1', runs: 48, balls: 30, fours: 4, isDismissed: true })],
      bowlers: [bowler({ name: 'Al Bowl1', ballsBowled: 12, runs: 44, wickets: 4 })],
    });
    const so1 = innings({
      inningsNumber: 1, team: 'Alpha', bowlingTeam: 'Beta', totalRuns: 16, totalWickets: 1, totalBalls: 6,
      players: [player({ name: 'A One', battingPosition: '1', runs: 16, balls: 6, fours: 2, isDismissed: true })],
      bowlers: [bowler({ name: 'Be Bowl1', ballsBowled: 6, runs: 16, wickets: 1 })],
    });
    const so2 = innings({
      inningsNumber: 2, team: 'Beta', bowlingTeam: 'Alpha', totalRuns: 14, totalWickets: 2, totalBalls: 6,
      players: [player({ name: 'B One', battingPosition: '1', runs: 14, balls: 6, fours: 1, isDismissed: true })],
      bowlers: [bowler({ name: 'Al Bowl1', ballsBowled: 6, runs: 14, wickets: 2 })],
    });
    return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, {
      totalOvers: 10,
      result: 'Match Tied (Alpha won the Super Over)',
      ...(withSuperOver ? { superOver: { innings1: so1, innings2: so2, winner: 'Alpha' } } : {}),
    });
  }

  it('parRunRate is identical with and without the super over attached', () => {
    const plain = tiedMatch(false);
    const withSo = tiedMatch(true);
    expect(withSo!.matchMetadata.parRunRate).toBeCloseTo(plain!.matchMetadata.parRunRate, 2);
    // 90 off 60 twice: match RPO 9.0, theoretical ~9.43 -> par ~9.24.
    expect(plain!.matchMetadata.parRunRate).toBeCloseTo(9.24, 1);
  });
});

// ===========================================================================
// M4 — the TEAM half of an identity must be folded like the name
// half: a double-spaced team string must not split one player.
// ===========================================================================
describe('BH7-M4 — team-name variants do not split a candidate', () => {
  it('main-match and super-over performances merge across a team-string variant', () => {
    const inn1 = innings({
      inningsNumber: 1, team: 'Hungry XI', bowlingTeam: 'Beta', totalRuns: 120, totalWickets: 5, totalBalls: 120,
      players: [player({ name: 'Hero', battingPosition: '1', runs: 30, balls: 20, fours: 3, isDismissed: true })],
      bowlers: [bowler({ name: 'Be Bowl1', ballsBowled: 24, runs: 40, wickets: 2 })],
    });
    const inn2 = innings({
      inningsNumber: 2, team: 'Beta', bowlingTeam: 'Hungry XI', totalRuns: 110, totalWickets: 6, totalBalls: 120,
      players: [player({ name: 'B One', battingPosition: '1', runs: 60, balls: 40, fours: 6, isDismissed: true })],
      bowlers: [bowler({ name: 'Hu Bowl1', ballsBowled: 24, runs: 38, wickets: 3 })],
    });
    const so1 = innings({
      inningsNumber: 1, team: 'Hungry  XI', bowlingTeam: 'Beta', totalRuns: 15, totalWickets: 1, totalBalls: 6,
      players: [player({ name: 'Hero', battingPosition: '1', runs: 15, balls: 6, fours: 2, isDismissed: true })],
      bowlers: [bowler({ name: 'Be Bowl1', ballsBowled: 6, runs: 15, wickets: 1 })],
    });
    const result = ManOfTheMatchEngine.evaluateMatch(inn1, inn2, {
      totalOvers: 20, winner: 'Hungry XI', superOver: { innings1: so1, winner: 'Hungry XI' },
    });
    const heroes = (result!.allCandidates || []).filter((c) => c.playerName === 'Hero');
    expect(heroes).toHaveLength(1);
    expect(heroes[0].stats.runs).toBe(45);
  });
});

// ===========================================================================
// M5 — playerNameKey: full-width dismissal notes and "(No. n)" tags
// must not split an identity.
// ===========================================================================
describe('BH7-M5 — playerNameKey hardening', () => {
  it('a full-width dismissal note is stripped like an ASCII one', () => {
    expect(playerNameKey('Taimur（c X b Y）')).toBe(playerNameKey('Taimur'));
  });
  // NOTE: the audit also proposed stripping "(No. n)" tags from the
  // key. Rejected on probe review: the 2026-12-07 name-key fix
  // DELIBERATELY pins the tag as part of the key (see
  // player-name-key-2026-12-07.test.ts) — an earlier fix's pinned
  // decision outranks a fresh suspicion.
});

// ===========================================================================
// M6 — the dismissal-text channel must not credit a prefix-named
// bowler with another bowler's wickets.
// ===========================================================================
describe('BH7-M6 — wicketsTakenByBowler text channel respects name boundaries', () => {
  it('"Hasan" is not credited for "Hasan Ali"\'s wicket', () => {
    const fows = [{ player: 'Y', dismissal: 'c Z b Hasan Ali' } as unknown as FallOfWicket];
    expect(wicketsTakenByBowler(fows, { name: 'Hasan' })).toHaveLength(0);
    expect(wicketsTakenByBowler(fows, { name: 'Hasan Ali' })).toHaveLength(1);
  });
});

// ===========================================================================
// W3 — a zoned DOT ball is not a shot: capture never zones a dot
// (TAIMUR's rule), so aggregates must not count one, and an edit
// that turns a ball into a dot drops its zone.
// ===========================================================================
describe('BH7-W3 — zoned dot balls never count as shots', () => {
  function makeEngine() {
    return new EventSourcedMatchEngine({
      teamA: 'Alpha', teamB: 'Beta', tossWinner: 'Alpha', tossDecision: 'Batting',
      totalOvers: 10, strikerName: 'Riyad', nonStrikerName: 'Partna', bowlerName: 'Bowl',
    } as never);
  }
  it('an aggregate over a zoned dot counts no shot', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 0, shotZone: 2 });
    engine.scoreBall({ runsScored: 4, shotZone: 2 });
    const agg = aggregateWagonFromEvents(engine.events);
    expect(agg).not.toBeNull();
    expect(agg!.totalShots).toBe(1);
    expect(agg!.totalRuns).toBe(4);
  });
  it('editing a zoned ball down to a dot drops the zone', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 4, shotZone: 2 });
    expect(engine.editHistoricalBall(0, 1, { runsScored: 0 })).toBe(true);
    const balls = engine.events.filter((e) => e.type === 'BALL_SCORED');
    expect((balls[0].payload as Record<string, unknown>).shotZone).toBeUndefined();
    expect(aggregateWagonFromEvents(engine.events)).toBeNull();
  });
  it('an explicit clear removes a recorded zone (BH7-W5)', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 4, shotZone: 2 });
    expect(engine.editHistoricalBall(0, 1, { runsScored: 4, clearShotZone: true })).toBe(true);
    const balls = engine.events.filter((e) => e.type === 'BALL_SCORED');
    expect((balls[0].payload as Record<string, unknown>).shotZone).toBeUndefined();
    expect(aggregateWagonFromEvents(engine.events)).toBeNull();
  });
});

// ===========================================================================
// E1 — a historical edit must not duplicate a person at the crease:
// the incoming batter cannot be the partner, the man out, or an
// already-dismissed batter (the OutModal path is guarded in the
// score client; this is the same hole through the edit modal).
// ===========================================================================
describe('BH7-E1 — historical edit duplicate-batter guard', () => {
  function makeEngine() {
    return new EventSourcedMatchEngine({
      teamA: 'Alpha', teamB: 'Beta', tossWinner: 'Alpha', tossDecision: 'Batting',
      totalOvers: 10, strikerName: 'Riyad', nonStrikerName: 'Partna', bowlerName: 'Bowl',
    } as never);
  }
  it('editing the incoming batter to the partner is refused; a fresh name is accepted', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 0, isWicket: true, dismissalType: 'Bowled', isStrikerOut: true, newBatsmanName: 'Third' });
    engine.scoreBall({ runsScored: 1 });
    const before = engine.currentInnings.players.map((p) => p.name);
    // "Partna" was at the non-striker's end when the wicket fell.
    expect(
      engine.editHistoricalBall(0, 1, {
        runsScored: 0, isWicket: true, dismissalType: 'Bowled', isStrikerOut: true, newBatsmanName: 'Partna',
      })
    ).toBe(false);
    expect(engine.currentInnings.players.map((p) => p.name)).toEqual(before);
    // A genuinely new batter is fine.
    expect(
      engine.editHistoricalBall(0, 1, {
        runsScored: 0, isWicket: true, dismissalType: 'Bowled', isStrikerOut: true, newBatsmanName: 'Fourth',
      })
    ).toBe(true);
  });
  it('editing the incoming batter to an already-dismissed batter is refused', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 0, isWicket: true, dismissalType: 'Bowled', isStrikerOut: true, newBatsmanName: 'Third' });
    engine.scoreBall({ runsScored: 0, isWicket: true, dismissalType: 'Bowled', isStrikerOut: true, newBatsmanName: 'Fourth' });
    // Riyad was dismissed on ball 1 — he cannot "come in" again on ball 2.
    expect(
      engine.editHistoricalBall(1, 1, {
        runsScored: 0, isWicket: true, dismissalType: 'Bowled', isStrikerOut: true, newBatsmanName: 'Riyad',
      })
    ).toBe(false);
  });
});
