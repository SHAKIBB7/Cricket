import { describe, expect, it } from 'vitest';
import { ManOfTheMatchEngine } from '../domain/cricket/analytics/ManOfTheMatchEngine';
import type { Bowler, FallOfWicket, InningsData, Player } from '../domain/cricket/types';

/**
 * MoM fixes of 2026-12-07 (audit MOM_AUDIT_2026-12-07 + TAIMUR's rule).
 *
 * Pins the corrected behaviour for:
 *  #1 (D1) batting death/powerplay impact comes from the balls the
 *     batter actually faced in those phases (FoW-derived span), not
 *     from the innings' total length.
 *  #2 (D3) the batting efficiency base (12) and the pressure base (50)
 *     are gated on participation — a first-ball duck scores 0 batting
 *     points and earns no pressure floor.
 *  #3 (D2) fielding weight for specialists 0.05 -> 0.12 (taken from
 *     the primary weight 0.75 -> 0.68): 3 catches are worth ~9 final
 *     points, not ~3.8.
 *  #4 (D4) a super-over winner is treated as the match winner in
 *     result impact, not as a flat tie for everyone.
 *  #5 (D8) super-over team runs count in the teamShare denominator.
 *  #6 (D5) a fielder named only in dismissal TEXT ("run out (X)")
 *     still earns fielding credit.
 *  TAIMUR'S RULE: a wicketless bowler earns non-wicket bowling credit
 *     (economy / restriction / dots / maidens) only through economy
 *     relative to the match par economy — at or above par it is ~0,
 *     well below par it is real but modest, and a worthless spell
 *     adds ~nothing to an all-rounder's total.
 */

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
    wideRuns: 0,
    nbRuns: 0,
    byeRuns: 0,
    lbRuns: 0,
    penaltyRuns: 0,
    penaltyRunsAgainst: 0,
    players: overrides.players || [],
    bowlers: overrides.bowlers || [],
    fallOfWickets: overrides.fallOfWickets || [],
    pastPartnerships: [],
    currentPartnership: {
      batter1Name: '',
      batter2Name: '',
      runs: 0,
      balls: 0,
    } as unknown as InningsData['currentPartnership'],
    thisOverLog: [],
    strikerIdx: 0,
    nonStrikerIdx: 1,
    currentBowlerIdx: 0,
    nextPlayerIdx: 2,
    lastCompletedOverBowlerIdx: -1,
    isOverComplete: false,
    isFreeHit: false,
  };
}

function fow(wicket: number, playerName: string, over: string, score: number, bowlerName?: string, fielder?: string): FallOfWicket {
  return { wicket, player: playerName, over, score, bowler: bowlerName, fielder };
}

function cand(result: ReturnType<typeof ManOfTheMatchEngine.evaluateMatch>, name: string, team?: string) {
  const c = (result!.allCandidates || []).find(
    (x) => x.playerName === name && (team === undefined || x.team === team)
  );
  expect(c, `candidate ${name}`).toBeTruthy();
  return c!;
}

/** Over logs with `dots` dot balls spread over 4 overs (24 balls). */
function logsWithDots(dots: number): { overNumber: number; log: string[] }[] {
  const logs: { overNumber: number; log: string[] }[] = [];
  let remaining = dots;
  for (let o = 0; o < 4; o++) {
    const log: string[] = [];
    for (let b = 0; b < 6; b++) {
      if (remaining > 0) {
        log.push('0');
        remaining--;
      } else {
        log.push('1');
      }
    }
    logs.push({ overNumber: o + 1, log });
  }
  return logs;
}

// ---------------------------------------------------------------------------
// Regression: the audit's clear heroes must still win after every fix.
// ---------------------------------------------------------------------------

describe('MoM fixes 2026-12-07 — clear heroes still win', () => {
  it('batting hero 85* off 45 wins the chase', () => {
    const inn1 = innings({
      inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B',
      totalRuns: 180, totalWickets: 6, totalBalls: 120,
      players: [
        player({ name: 'A One', battingPosition: '1', runs: 60, balls: 40, fours: 7, isDismissed: true }),
        player({ name: 'A Two', battingPosition: '2', runs: 50, balls: 35, fours: 5, isDismissed: true }),
        player({ name: 'A Three', battingPosition: '3', runs: 40, balls: 25, fours: 4, isDismissed: true }),
        player({ name: 'A Four', battingPosition: '4', runs: 30, balls: 20, fours: 2, isDismissed: true }),
      ],
      bowlers: [
        bowler({ name: 'Mate', ballsBowled: 24, runs: 40, wickets: 1 }),
        bowler({ name: 'B Bowl1', ballsBowled: 24, runs: 45, wickets: 2 }),
        bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 48, wickets: 2 }),
        bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 47, wickets: 1 }),
      ],
    });
    const inn2 = innings({
      inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A',
      totalRuns: 181, totalWickets: 4, totalBalls: 115,
      players: [
        player({ name: 'Hero', battingPosition: '1', runs: 85, balls: 45, fours: 8, sixes: 3, isDismissed: false }),
        player({ name: 'Mate', battingPosition: '2', runs: 30, balls: 20, fours: 3, isDismissed: true }),
        player({ name: 'B Three', battingPosition: '3', runs: 35, balls: 28, fours: 3, isDismissed: true }),
        player({ name: 'B Four', battingPosition: '4', runs: 31, balls: 22, fours: 2, isDismissed: false }),
      ],
      bowlers: [
        bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 44, wickets: 2 }),
        bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 46, wickets: 1 }),
        bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 45, wickets: 1 }),
        bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 46, wickets: 0 }),
      ],
    });
    const result = ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team B' });
    expect(result!.manOfTheMatch.playerName).toBe('Hero');
    expect(cand(result, 'Hero').finalScore).toBeGreaterThan(cand(result, 'Mate').finalScore);
  });

  it('bowling hero 4/18 wins a defended low total', () => {
    const inn1 = innings({
      inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B',
      totalRuns: 120, totalWickets: 10, totalBalls: 120,
      players: [
        player({ name: 'A One', battingPosition: '1', runs: 45, balls: 40, fours: 5, isDismissed: true }),
        player({ name: 'A Two', battingPosition: '2', runs: 30, balls: 30, fours: 3, isDismissed: true }),
        player({ name: 'A Three', battingPosition: '3', runs: 25, balls: 28, fours: 2, isDismissed: true }),
        player({ name: 'A Four', battingPosition: '4', runs: 20, balls: 22, fours: 1, isDismissed: true }),
      ],
      bowlers: [
        bowler({ name: 'B Bowl1', ballsBowled: 24, runs: 28, wickets: 3 }),
        bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 30, wickets: 3 }),
        bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 31, wickets: 2 }),
        bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 31, wickets: 2 }),
      ],
    });
    const inn2 = innings({
      inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A',
      totalRuns: 118, totalWickets: 9, totalBalls: 120,
      players: [
        player({ name: 'B One', battingPosition: '1', runs: 40, balls: 35, fours: 4, isDismissed: true }),
        player({ name: 'B Two', battingPosition: '2', runs: 35, balls: 30, fours: 3, isDismissed: true }),
        player({ name: 'B Three', battingPosition: '3', runs: 25, balls: 28, fours: 2, isDismissed: true }),
        player({ name: 'B Four', battingPosition: '4', runs: 18, balls: 27, fours: 1, isDismissed: true }),
      ],
      bowlers: [
        bowler({ name: 'BowlHero', ballsBowled: 24, runs: 18, wickets: 4 }),
        bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 32, wickets: 2 }),
        bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 34, wickets: 2 }),
        bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 34, wickets: 1 }),
      ],
    });
    const result = ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
    expect(result!.manOfTheMatch.playerName).toBe('BowlHero');
  });

  it("losing team's standout (70 off 40) beats the winners' best", () => {
    const inn1 = innings({
      inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B',
      totalRuns: 160, totalWickets: 6, totalBalls: 120,
      players: [
        player({ name: 'A Best', battingPosition: '1', runs: 35, balls: 30, fours: 4, isDismissed: true }),
        player({ name: 'A Two', battingPosition: '2', runs: 33, balls: 28, fours: 3, isDismissed: true }),
        player({ name: 'A Three', battingPosition: '3', runs: 32, balls: 26, fours: 3, isDismissed: true }),
        player({ name: 'A Four', battingPosition: '4', runs: 30, balls: 20, fours: 2, isDismissed: true }),
        player({ name: 'A Five', battingPosition: '5', runs: 30, balls: 16, fours: 2, isDismissed: false }),
      ],
      bowlers: [
        bowler({ name: 'B Bowl1', ballsBowled: 24, runs: 38, wickets: 2 }),
        bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 40, wickets: 2 }),
        bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 41, wickets: 1 }),
        bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 41, wickets: 1 }),
      ],
    });
    const inn2 = innings({
      inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A',
      totalRuns: 150, totalWickets: 8, totalBalls: 120,
      players: [
        player({ name: 'LoneStar', battingPosition: '1', runs: 70, balls: 40, fours: 8, sixes: 2, isDismissed: true }),
        player({ name: 'B Two', battingPosition: '2', runs: 30, balls: 25, fours: 3, isDismissed: true }),
        player({ name: 'B Three', battingPosition: '3', runs: 25, balls: 25, fours: 2, isDismissed: true }),
        player({ name: 'B Four', battingPosition: '4', runs: 25, balls: 30, fours: 2, isDismissed: true }),
      ],
      bowlers: [
        bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 36, wickets: 2 }),
        bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 38, wickets: 2 }),
        bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 38, wickets: 2 }),
        bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 38, wickets: 2 }),
      ],
    });
    const result = ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
    const lone = cand(result, 'LoneStar');
    const bestWinner = Math.max(
      ...(result!.allCandidates || []).filter((c) => c.team === 'Team A').map((c) => c.finalScore)
    );
    expect(lone.finalScore).toBeGreaterThan(bestWinner);
  });
});

// ---------------------------------------------------------------------------
// Fixes #2 + #3: passenger floor removed; fielding worth real points.
// ---------------------------------------------------------------------------

describe('MoM fixes 2026-12-07 — floors and fielding value', () => {
  function passengerMatch() {
    const inn1 = innings({
      inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B',
      totalRuns: 150, totalWickets: 5, totalBalls: 120,
      players: [
        player({ name: 'Passenger', battingPosition: '1', runs: 0, balls: 1, isDismissed: true, dismissalType: 'Bowled' }),
        player({ name: 'A Two', battingPosition: '2', runs: 45, balls: 30, fours: 5, isDismissed: true, dismissalType: 'Bowled' }),
        player({ name: 'A Three', battingPosition: '3', runs: 40, balls: 35, fours: 4, isDismissed: true, dismissalType: 'Bowled' }),
        player({ name: 'A Four', battingPosition: '4', runs: 35, balls: 30, fours: 3, isDismissed: true, dismissalType: 'Bowled' }),
        player({ name: 'SafeHands', battingPosition: '5', runs: 5, balls: 4, isDismissed: true, dismissalType: 'Bowled' }),
        player({ name: 'A Six', battingPosition: '6', runs: 25, balls: 20, fours: 2, isDismissed: false }),
      ],
      bowlers: [
        bowler({ name: 'B Bowl1', ballsBowled: 24, runs: 30, wickets: 2 }),
        bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 35, wickets: 1 }),
        bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 40, wickets: 1 }),
        bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 45, wickets: 1 }),
      ],
      fallOfWickets: [
        fow(1, 'Passenger', '0.1', 0, 'B Bowl1'),
        fow(2, 'A Two', '6.2', 45, 'B Bowl2'),
        fow(3, 'A Three', '11.4', 95, 'B Bowl3'),
        fow(4, 'A Four', '12.5', 105, 'B Bowl4'),
        fow(5, 'SafeHands', '13.3', 115, 'B Bowl1'),
      ],
    });
    const inn2 = innings({
      inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A',
      totalRuns: 140, totalWickets: 6, totalBalls: 120,
      players: [
        player({ name: 'B One', battingPosition: '1', runs: 50, balls: 35, fours: 6, isDismissed: true, dismissalType: 'Caught', fielderName: 'SafeHands' }),
        player({ name: 'B Two', battingPosition: '2', runs: 30, balls: 25, fours: 3, isDismissed: true, dismissalType: 'Caught', fielderName: 'SafeHands' }),
        player({ name: 'B Three', battingPosition: '3', runs: 25, balls: 20, fours: 2, isDismissed: true, dismissalType: 'Caught', fielderName: 'SafeHands' }),
        player({ name: 'B Four', battingPosition: '4', runs: 15, balls: 15, fours: 1, isDismissed: true, dismissalType: 'Bowled' }),
        player({ name: 'B Five', battingPosition: '5', runs: 10, balls: 12, isDismissed: true, dismissalType: 'Bowled' }),
        player({ name: 'B Six', battingPosition: '6', runs: 10, balls: 13, isDismissed: true, dismissalType: 'Bowled' }),
      ],
      bowlers: [
        bowler({ name: 'A Two', ballsBowled: 24, runs: 35, wickets: 2 }),
        bowler({ name: 'A Four', ballsBowled: 24, runs: 30, wickets: 2 }),
        bowler({ name: 'A Six', ballsBowled: 24, runs: 40, wickets: 1 }),
        bowler({ name: 'A Three', ballsBowled: 24, runs: 35, wickets: 1 }),
      ],
    });
    return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
  }

  it('a first-ball duck on the winning team finishes near the bottom (was 23.5)', () => {
    const result = passengerMatch();
    const passenger = cand(result, 'Passenger');
    // No free floors left: 0 batting, 0 pressure — only the winner's
    // result base (80 x 0.10) remains.
    expect(passenger.breakdown.battingImpact).toBe(0);
    expect(passenger.breakdown.pressureImpact).toBe(0);
    expect(passenger.finalScore).toBeLessThan(12);
    const ranked = [...(result!.allCandidates || [])].sort((a, b) => b.finalScore - a.finalScore);
    expect(ranked[ranked.length - 1].playerName).toBe('Passenger');
  });

  it('3 catches are worth real final points of fielding impact (was ~3.8)', () => {
    const result = passengerMatch();
    const safe = cand(result, 'SafeHands');
    expect(safe.stats.catches).toBe(3);
    // MoM fix round 2 (audit 2, F1): SafeHands' batting here is a
    // token 5 off 4 (not a meaningful participation) and he does
    // not bowl, so under F1 he is FIELDING-LED — his 3 catches
    // (raw 75) are weighted 0.38, not the specialist 0.12 this
    // test originally pinned (~9 points). His match contribution
    // genuinely IS his fielding, which is exactly the class F1
    // exists to price. A player with MEANINGFUL batting keeps the
    // 0.12 weight — that guard lives in motm-fix2-2026-12-07.
    expect(safe.breakdown.fieldingImpact).toBeGreaterThanOrEqual(20);
    expect(safe.breakdown.fieldingImpact).toBeLessThanOrEqual(32);
    const passenger = cand(result, 'Passenger');
    expect(safe.finalScore - passenger.finalScore).toBeGreaterThan(15);
  });
});

// ---------------------------------------------------------------------------
// Fix #1 (D1): phase impact from the batter's actual span.
// ---------------------------------------------------------------------------

describe('MoM fix #1 (D1) — phase impact from balls actually faced', () => {
  function phaseMatch() {
    const inn1 = innings({
      inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B',
      totalRuns: 160, totalWickets: 4, totalBalls: 120,
      players: [
        player({ name: 'OpenerX', battingPosition: '1', runs: 10, balls: 8, fours: 1, isDismissed: true, dismissalType: 'Bowled' }),
        player({ name: 'Partner', battingPosition: '2', runs: 30, balls: 25, fours: 3, isDismissed: true, dismissalType: 'Bowled' }),
        player({ name: 'No Three', battingPosition: '3', runs: 40, balls: 30, fours: 4, isDismissed: true, dismissalType: 'Bowled' }),
        player({ name: 'No Four', battingPosition: '4', runs: 35, balls: 25, fours: 3, isDismissed: true, dismissalType: 'Bowled' }),
        player({ name: 'Finisher', battingPosition: '5', runs: 25, balls: 18, fours: 2, isDismissed: false }),
        player({ name: 'No Six', battingPosition: '6', runs: 20, balls: 14, fours: 1, isDismissed: false }),
      ],
      bowlers: [
        bowler({ name: 'B Bowl1', ballsBowled: 24, runs: 38, wickets: 1 }),
        bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 40, wickets: 1 }),
        bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 41, wickets: 1 }),
        bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 41, wickets: 1 }),
      ],
      fallOfWickets: [
        fow(1, 'OpenerX', '1.4', 12, 'B Bowl1'),
        fow(2, 'Partner', '8.2', 55, 'B Bowl2'),
        fow(3, 'No Three', '14.3', 105, 'B Bowl3'),
        fow(4, 'No Four', '17.1', 140, 'B Bowl4'),
      ],
    });
    const inn2 = innings({
      inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A',
      totalRuns: 155, totalWickets: 7, totalBalls: 120,
      players: [
        player({ name: 'B One', battingPosition: '1', runs: 55, balls: 40, fours: 6, isDismissed: true }),
        player({ name: 'B Two', battingPosition: '2', runs: 45, balls: 35, fours: 4, isDismissed: true }),
        player({ name: 'B Three', battingPosition: '3', runs: 30, balls: 25, fours: 3, isDismissed: true }),
        player({ name: 'B Four', battingPosition: '4', runs: 25, balls: 20, fours: 2, isDismissed: true }),
      ],
      bowlers: [
        bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 37, wickets: 2 }),
        bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 39, wickets: 2 }),
        bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 39, wickets: 2 }),
        bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 40, wickets: 1 }),
      ],
    });
    return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
  }

  it('an opener out in over 2 gets NO death-overs credit, but does get powerplay credit', () => {
    const result = phaseMatch();
    const opener = cand(result, 'OpenerX');
    expect(opener.details.deathOversImpact).toBe(false);
    expect(opener.details.powerplayImpact).toBe(true);
  });

  it('a not-out finisher who batted through the death DOES get death-overs credit', () => {
    const result = phaseMatch();
    const finisher = cand(result, 'Finisher');
    expect(finisher.details.deathOversImpact).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Fixes #4 (D4) + #5 (D8): super-over winner and team-share denominator.
// ---------------------------------------------------------------------------

describe('MoM fixes #4/#5 (D4/D8) — super over decides result and share', () => {
  function superOverMatch(withSoWinner = true, resultText?: string) {
    // 20-over tie, 135/135 (mirrors the audit's scenario (i) shape):
    // SOHero top-scored for Alpha in the main match (30 off 20) and
    // took a main-match wicket, then won the super over with
    // 18* off 6 + the only SO wicket. OpenerA (40 + 8* in the SO) is
    // the one bigger main-match performance, on the hero's own team.
    const inn1 = innings({
      inningsNumber: 1, team: 'Alpha', bowlingTeam: 'Beta',
      totalRuns: 135, totalWickets: 7, totalBalls: 120,
      players: [
        player({ name: 'OpenerA', battingPosition: '1', runs: 40, balls: 30, fours: 5, sixes: 1, isDismissed: true }),
        player({ name: 'SOHero', battingPosition: '2', runs: 30, balls: 20, fours: 3, sixes: 1, isDismissed: true }),
        player({ name: 'A Three', battingPosition: '3', runs: 25, balls: 20, fours: 2, isDismissed: true }),
        player({ name: 'A Four', battingPosition: '4', runs: 20, balls: 18, fours: 1, isDismissed: true }),
        player({ name: 'A Six', battingPosition: '5', runs: 20, balls: 32, fours: 1, isDismissed: false }),
      ],
      bowlers: [
        bowler({ name: 'BetaB1', ballsBowled: 24, runs: 30, wickets: 2 }),
        bowler({ name: 'BetaB2', ballsBowled: 24, runs: 28, wickets: 2 }),
        bowler({ name: 'BetaB3', ballsBowled: 24, runs: 27, wickets: 1 }),
        bowler({ name: 'BetaB4', ballsBowled: 24, runs: 26, wickets: 1 }),
        bowler({ name: 'BetaB5', ballsBowled: 24, runs: 24, wickets: 1 }),
      ],
      fallOfWickets: [
        fow(1, 'SOHero', '6.2', 45, 'BetaB1'),
        fow(2, 'A Three', '10.3', 78, 'BetaB2'),
        fow(3, 'A Four', '13.1', 102, 'BetaB3'),
        fow(4, 'OpenerA', '15.2', 118, 'BetaB4'),
      ],
    });
    const inn2 = innings({
      inningsNumber: 2, team: 'Beta', bowlingTeam: 'Alpha',
      totalRuns: 135, totalWickets: 9, totalBalls: 120,
      players: [
        player({ name: 'BetaOne', battingPosition: '1', runs: 45, balls: 32, fours: 6, isDismissed: true }),
        player({ name: 'BetaTwo', battingPosition: '2', runs: 32, balls: 26, fours: 3, isDismissed: true }),
        player({ name: 'BetaThree', battingPosition: '3', runs: 28, balls: 24, fours: 3, isDismissed: true }),
        player({ name: 'BetaFour', battingPosition: '4', runs: 15, balls: 18, fours: 1, isDismissed: true }),
        player({ name: 'BetaFive', battingPosition: '5', runs: 15, balls: 20, fours: 1, isDismissed: true }),
      ],
      bowlers: [
        bowler({ name: 'AlphaB1', ballsBowled: 24, runs: 30, wickets: 2 }),
        bowler({ name: 'AlphaB2', ballsBowled: 24, runs: 28, wickets: 2 }),
        bowler({ name: 'AlphaB3', ballsBowled: 24, runs: 27, wickets: 2 }),
        bowler({ name: 'AlphaB4', ballsBowled: 24, runs: 26, wickets: 2 }),
        bowler({ name: 'AlphaB5', ballsBowled: 24, runs: 24, wickets: 1 }),
        bowler({ name: 'SOHero', ballsBowled: 12, runs: 16, wickets: 1 }),
      ],
      fallOfWickets: [
        fow(1, 'BetaTwo', '5.4', 38, 'AlphaB1'),
        fow(2, 'BetaThree', '9.3', 72, 'SOHero'),
        fow(3, 'BetaFour', '12.5', 98, 'AlphaB4'),
        fow(4, 'BetaFive', '13.2', 120, 'AlphaB3'),
        fow(5, 'BetaOne', '18.4', 132, 'AlphaB5'),
      ],
    });
    const soInn1 = innings({
      inningsNumber: 1, team: 'Beta', bowlingTeam: 'Alpha',
      totalRuns: 14, totalWickets: 1, totalBalls: 6,
      players: [player({ name: 'BetaFive', battingPosition: '1', runs: 14, balls: 6, fours: 2, isDismissed: true })],
      bowlers: [bowler({ name: 'SOHero', ballsBowled: 6, runs: 14, wickets: 1 })],
    });
    const soInn2 = innings({
      inningsNumber: 2, team: 'Alpha', bowlingTeam: 'Beta',
      totalRuns: 26, totalWickets: 0, totalBalls: 6,
      players: [
        player({ name: 'SOHero', battingPosition: '1', runs: 18, balls: 6, fours: 1, sixes: 2, isDismissed: false }),
        player({ name: 'OpenerA', battingPosition: '2', runs: 8, balls: 2, fours: 2, isDismissed: false }),
      ],
      bowlers: [bowler({ name: 'BetaB1', ballsBowled: 6, runs: 26, wickets: 0 })],
    });
    return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, {
      totalOvers: 20,
      result: resultText ?? 'Match Tied (Alpha won the Super Over)',
      superOver: {
        innings1: soInn1,
        innings2: soInn2,
        winner: withSoWinner ? 'Alpha' : undefined,
      },
    });
  }

  it('the super-over hero ranks top-2 and ahead of every losing-team player', () => {
    const result = superOverMatch();
    const ranked = [...(result!.allCandidates || [])].sort((a, b) => b.finalScore - a.finalScore);
    const heroIdx = ranked.findIndex((c) => c.playerName === 'SOHero');
    expect(heroIdx).toBeGreaterThanOrEqual(0);
    expect(heroIdx).toBeLessThan(2);
    const hero = cand(result, 'SOHero');
    const bestBeta = Math.max(...ranked.filter((c) => c.team === 'Beta').map((c) => c.finalScore));
    expect(hero.finalScore).toBeGreaterThan(bestBeta);
    // Winner treatment, not the flat tie value: the SO winner's result
    // contribution beats a losing-team player's.
    const betaOne = cand(result, 'BetaOne', 'Beta');
    expect(hero.breakdown.resultImpact).toBeGreaterThan(betaOne.breakdown.resultImpact);
  });

  it('a text-derived super-over winner equals the explicit winner (F6 derivation)', () => {
    // MoM fix round 2 (audit 2, F6): this test previously asserted
    // the OPPOSITE — that dropping options.superOver.winner (while
    // keeping the result text 'Match Tied (Alpha won the Super
    // Over)') collapsed the fixture to flat tie treatment. That
    // collapse is exactly the F6 defect: the match-end finalisation
    // path resolves without SO data, so the hero was crowned or
    // not depending on which caller happened to run. The engine
    // now derives the SO winner from the result text (and from
    // match.superOverResult) when the option is absent, so the
    // two resolutions agree.
    const withWinner = cand(superOverMatch(true), 'SOHero');
    const derivedWinner = cand(superOverMatch(false), 'SOHero');
    expect(derivedWinner.finalScore).toBeCloseTo(withWinner.finalScore, 1);
    expect(derivedWinner.breakdown.resultImpact).toBeCloseTo(withWinner.breakdown.resultImpact, 1);
  });

  it('with NO super-over information anywhere the fixture still gets flat tie treatment', () => {
    // The F6 derivation must not invent a winner: plain 'Match
    // Tied' text and no SO winner field (the SO innings data alone
    // does not name a winner in the result path) keeps the tie
    // treatment, so the hero scores strictly less than with the
    // derived/explicit winner.
    const withWinner = cand(superOverMatch(true), 'SOHero');
    const noInfo = cand(superOverMatch(false, 'Match Tied'), 'SOHero');
    expect(withWinner.finalScore).toBeGreaterThan(noInfo.finalScore);
    expect(withWinner.breakdown.resultImpact).toBeGreaterThan(noInfo.breakdown.resultImpact);
  });

  it('team share uses main + super-over team runs as the denominator (D8)', () => {
    const result = superOverMatch();
    const opener = cand(result, 'OpenerA', 'Alpha');
    // 48 merged runs (40 main + 8 SO) / (135 main + 26 SO) = 0.298,
    // not 48/135 = 0.356 (the pre-fix inflated share).
    expect(opener.details.teamRunsShare).toBeCloseTo(0.298, 2);
  });
});

// ---------------------------------------------------------------------------
// Fix #6 (D5): fielder credited from dismissal text alone.
// ---------------------------------------------------------------------------

describe('MoM fix #6 (D5) — fielding credit from dismissal text', () => {
  it('a run-out named only in dismissalText still credits the fielder', () => {
    const inn1 = innings({
      inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B',
      totalRuns: 120, totalWickets: 5, totalBalls: 120,
      players: [
        player({ name: 'A One', battingPosition: '1', runs: 60, balls: 50, fours: 7, isDismissed: true, dismissalText: 'run out (Text Fielder)' }),
        player({ name: 'A Two', battingPosition: '2', runs: 35, balls: 35, fours: 3, isDismissed: true, dismissalType: 'Bowled' }),
        player({ name: 'A Three', battingPosition: '3', runs: 25, balls: 35, fours: 2, isDismissed: false }),
      ],
      bowlers: [
        bowler({ name: 'B Bowl1', ballsBowled: 24, runs: 30, wickets: 2 }),
        bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 30, wickets: 1 }),
        bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 30, wickets: 1 }),
        bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 30, wickets: 1 }),
      ],
    });
    const inn2 = innings({
      inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A',
      totalRuns: 110, totalWickets: 6, totalBalls: 120,
      players: [
        player({ name: 'B One', battingPosition: '1', runs: 50, balls: 45, fours: 5, isDismissed: true, dismissalType: 'Bowled' }),
        player({ name: 'Text Fielder', battingPosition: '2', runs: 35, balls: 40, fours: 3, isDismissed: true, dismissalType: 'Bowled' }),
        player({ name: 'B Three', battingPosition: '3', runs: 25, balls: 35, fours: 2, isDismissed: false }),
      ],
      bowlers: [
        bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 28, wickets: 2 }),
        bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 28, wickets: 2 }),
        bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 27, wickets: 1 }),
        bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 27, wickets: 1 }),
      ],
    });
    const result = ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
    const fielder = cand(result, 'Text Fielder', 'Team B');
    expect(fielder.stats.runOuts).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// TAIMUR'S RULE: wicketless bowling credit is earned through economy only.
// ---------------------------------------------------------------------------

describe("TAIMUR's rule — wicketless spells earn credit only via economy", () => {
  function bowlingMatch() {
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
        bowler({ name: 'TightBowler', ballsBowled: 24, runs: 18, wickets: 0, overHistory: logsWithDots(15) }),
        bowler({ name: 'TwoWicketBowler', ballsBowled: 24, runs: 28, wickets: 2 }),
        bowler({ name: 'B Four', ballsBowled: 24, runs: 70, wickets: 5 }),
        bowler({ name: 'B Five', ballsBowled: 24, runs: 0, wickets: 0 }),
      ],
      fallOfWickets: [
        fow(1, 'A One', '9.3', 70, 'B Four'),
        fow(2, 'A Two', '13.2', 105, 'TwoWicketBowler'),
        fow(3, 'A Three', '16.4', 135, 'B Four'),
        fow(4, 'A Four', '18.5', 150, 'TwoWicketBowler'),
      ],
    });
    const inn2 = innings({
      inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A',
      totalRuns: 150, totalWickets: 9, totalBalls: 120,
      players: [
        player({ name: 'B One', battingPosition: '1', runs: 50, balls: 38, fours: 6, isDismissed: true }),
        player({ name: 'B Two', battingPosition: '2', runs: 40, balls: 30, fours: 4, isDismissed: true }),
        player({ name: 'B Three', battingPosition: '3', runs: 30, balls: 25, fours: 3, isDismissed: true }),
        player({ name: 'B Four Bat', battingPosition: '4', runs: 30, balls: 27, fours: 2, isDismissed: true }),
      ],
      bowlers: [
        bowler({ name: 'A Bowl1', ballsBowled: 24, runs: 40, wickets: 3 }),
        bowler({ name: 'A Bowl2', ballsBowled: 24, runs: 38, wickets: 2 }),
        bowler({ name: 'A Bowl3', ballsBowled: 24, runs: 36, wickets: 2 }),
        bowler({ name: 'A Bowl4', ballsBowled: 24, runs: 36, wickets: 2 }),
      ],
    });
    // Match par economy: (160 + 150) off 240 balls = 7.75 RPO actual,
    // blended par ~8.2.
    return ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
  }

  it('(i) 0 wickets at economy 11 in a par-~8 match earns ~0 bowling impact', () => {
    const result = bowlingMatch();
    const expensive = cand(result, 'ExpensiveBowler', 'Team B');
    expect(expensive.stats.economy).toBeCloseTo(11, 0);
    expect(expensive.breakdown.bowlingImpact).toBeLessThan(0.5);
  });

  it('(ii) 0 wickets at economy 4.5 earns real but modest credit — less than a 2-wicket spell', () => {
    const result = bowlingMatch();
    const tight = cand(result, 'TightBowler', 'Team B');
    const twoWk = cand(result, 'TwoWicketBowler', 'Team B');
    expect(tight.stats.economy).toBeCloseTo(4.5, 0);
    expect(tight.breakdown.bowlingImpact).toBeGreaterThan(10);
    expect(tight.breakdown.bowlingImpact).toBeLessThan(twoWk.breakdown.bowlingImpact);
  });

  it("(iii) an all-rounder's worthless spell (0/32 off 3 overs) adds < 2 final points", () => {
    const inn1 = innings({
      inningsNumber: 1, team: 'Team A', bowlingTeam: 'Team B',
      totalRuns: 155, totalWickets: 6, totalBalls: 120,
      players: [
        player({ name: 'TwinBat', battingPosition: '1', runs: 30, balls: 25, fours: 3, isDismissed: true }),
        player({ name: 'TwinBowl', battingPosition: '2', runs: 30, balls: 25, fours: 3, isDismissed: true }),
        player({ name: 'A Three', battingPosition: '3', runs: 45, balls: 35, fours: 5, isDismissed: true }),
        player({ name: 'A Four', battingPosition: '4', runs: 50, balls: 35, fours: 5, isDismissed: false }),
      ],
      bowlers: [
        bowler({ name: 'B Bowl1', ballsBowled: 24, runs: 38, wickets: 2 }),
        bowler({ name: 'B Bowl2', ballsBowled: 24, runs: 39, wickets: 2 }),
        bowler({ name: 'B Bowl3', ballsBowled: 24, runs: 39, wickets: 1 }),
        bowler({ name: 'B Bowl4', ballsBowled: 24, runs: 39, wickets: 1 }),
      ],
    });
    const inn2 = innings({
      inningsNumber: 2, team: 'Team B', bowlingTeam: 'Team A',
      totalRuns: 145, totalWickets: 8, totalBalls: 120,
      players: [
        player({ name: 'B One', battingPosition: '1', runs: 55, balls: 40, fours: 6, isDismissed: true }),
        player({ name: 'B Two', battingPosition: '2', runs: 40, balls: 32, fours: 4, isDismissed: true }),
        player({ name: 'B Three', battingPosition: '3', runs: 30, balls: 26, fours: 3, isDismissed: true }),
        player({ name: 'B Four', battingPosition: '4', runs: 20, balls: 22, fours: 2, isDismissed: true }),
      ],
      bowlers: [
        bowler({ name: 'TwinBowl', ballsBowled: 18, runs: 32, wickets: 0 }),
        bowler({ name: 'A Three', ballsBowled: 24, runs: 38, wickets: 3 }),
        bowler({ name: 'A Four', ballsBowled: 24, runs: 37, wickets: 3 }),
        bowler({ name: 'A Five', ballsBowled: 30, runs: 38, wickets: 2 }),
        bowler({ name: 'A Six', ballsBowled: 24, runs: 0, wickets: 0 }),
      ],
    });
    const result = ManOfTheMatchEngine.evaluateMatch(inn1, inn2, { totalOvers: 20, winner: 'Team A' });
    const twinBat = cand(result, 'TwinBat', 'Team A');
    const twinBowl = cand(result, 'TwinBowl', 'Team A');
    expect(twinBowl.breakdown.bowlingImpact).toBeLessThan(0.5);
    expect(twinBowl.finalScore - twinBat.finalScore).toBeLessThan(2);
    expect(Math.abs(twinBowl.finalScore - twinBat.finalScore)).toBeLessThan(4);
  });
});
