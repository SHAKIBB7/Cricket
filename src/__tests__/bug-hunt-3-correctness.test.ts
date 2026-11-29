/**
 * Bug hunt 3 (2026-11-28) — correctness regression pins.
 *
 *  - C3-1 (HIGH): editing a Retired Hurt ball via the edit modal's
 *    payload silently un-retired the batter and re-attributed the
 *    replacement's runs to him (hole in the C-M6 fix).
 *  - C3-2 (HIGH): DLS calculate() re-parsed already-decimal overs
 *    differences as notation — a 3-balls-into-the-over remainder was
 *    read as 5 balls, shifting targets and par scores by 1–2 runs.
 *  - C3-3 (MED): undo after the innings break left INNINGS_STARTED in
 *    the log; a later rebuild resurrected innings 2 with a wrong
 *    target.
 *  - C3-4 (MED): career aggregation counted Super Over records as
 *    full matches.
 *  - C3-5 (LOW): the live feed stamped an over-boundary penalty as
 *    "0.0" instead of the feed's own "0.6" notation.
 */
import { describe, it, expect } from 'vitest';
import { EventSourcedMatchEngine } from '../domain/cricket/match-engine/EventSourcedMatchEngine';
import { DlsEngine } from '../domain/cricket/dls/DlsEngine';
import { aggregateCareers } from '../features/players/careerStats';
import { buildLiveSnapshot } from '../domain/live/buildLiveSnapshot';
import type { BallInput, InningsData, MatchScorecard, Player } from '../domain/cricket/types';

function makeEngine(over: Partial<{ totalOvers: number }> = {}) {
  return new EventSourcedMatchEngine({
    id: 'bh3-match',
    teamA: 'Alpha',
    teamB: 'Beta',
    tossWinner: 'Alpha',
    tossDecision: 'Batting',
    totalOvers: over.totalOvers ?? 20,
    strikerName: 'S1',
    nonStrikerName: 'S2',
    bowlerName: 'Bowler 1',
  });
}

// ─── C3-1 ────────────────────────────────────────────────────
describe('C3-1 — editing a Retired Hurt ball preserves the retirement', () => {
  function retiredHurtScenario() {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 1 }); // S1 single; S2 now on strike
    // S2 retires hurt, scored exactly as the wicket modal sends it.
    engine.scoreBall({ runsScored: 0, isWicket: true, dismissalType: 'Retired Hurt', isStrikerOut: true });
    engine.scoreBall({ runsScored: 3 }); // replacement (Batter 3) scores 3
    return engine;
  }

  it('the exact payload the pre-fix modal produced keeps S2 retired and Batter 3 his runs', () => {
    const engine = retiredHurtScenario();
    // The modal pre-fills isWicket=false for a retired-hurt ball (the
    // engine stores the post-conversion value) and therefore sends
    // dismissalType: undefined — no retirement signal at all.
    const modalPayload: BallInput = {
      runsScored: 2,
      isWide: false,
      isNoBall: false,
      isByes: false,
      isLegByes: false,
      isWicket: false,
      dismissalType: undefined,
      fielderName: undefined,
      newBatsmanName: undefined,
      isStrikerOut: true,
    };
    const ok = engine.editHistoricalBall(1, 1, modalPayload);
    expect(ok).toBe(true);

    const inn = engine.currentInnings;
    expect(inn.totalRuns).toBe(6);
    expect(inn.totalWickets).toBe(0);
    const s2 = inn.players.find((p) => p.name.includes('S2'))!;
    expect(s2.name).toContain('(Retire Hurt)');
    expect(s2.isDismissed).toBe(false);
    expect(s2.runs).toBe(2); // the edited runs — not 2 + Batter 3's 3
    const batter3 = inn.players.find((p) => p.name === 'Batter 3')!;
    expect(batter3.runs).toBe(3);

    // The stored ball keeps the flag, so every later replay does too.
    const stored = engine.events.filter((e) => e.type === 'BALL_SCORED')[1];
    expect(stored.payload.ballInput.isRetiredHurt).toBe(true);
    const replayed = EventSourcedMatchEngine.fromEvents(engine.events as any);
    const s2Replayed = replayed.currentInnings.players.find((p) => p.name.includes('S2'))!;
    expect(s2Replayed.isDismissed).toBe(false);
    expect(s2Replayed.runs).toBe(2);
  });

  it('guard: explicitly editing the ball into a genuine dismissal still converts it', () => {
    const engine = retiredHurtScenario();
    const ok = engine.editHistoricalBall(1, 1, {
      runsScored: 0,
      isWicket: true,
      dismissalType: 'Bowled',
      isStrikerOut: true,
    });
    expect(ok).toBe(true);
    const inn = engine.currentInnings;
    expect(inn.totalWickets).toBe(1);
    const s2 = inn.players.find((p) => p.name.includes('S2'))!;
    expect(s2.isDismissed).toBe(true);
    const stored = engine.events.filter((e) => e.type === 'BALL_SCORED')[1];
    expect(stored.payload.ballInput.isRetiredHurt).toBeFalsy();
  });
});

// ─── C3-2 ────────────────────────────────────────────────────
describe('C3-2 — DLS never re-parses decimal overs differences', () => {
  it('innings 1 terminated at 10.3 overs, 2 down, 100 runs → target 141 (not 143)', () => {
    const res = DlsEngine.calculate({
      originalOvers: 20,
      team1TotalRuns: 100,
      team1OversBowled: 10.3,
      team1WicketsLost: 2,
      team2OversAvailable: 20,
      matchType: 'T20',
    });
    // R(9.5, 2) = 29.40 → R1 = 56.60 − 29.40 = 27.20.
    expect(res.team1ResourcePct).toBe(27.2);
    expect(res.revisedTarget).toBe(141);
  });

  it('par score for a chase stopped 3 balls into an over uses the same decimal lookup', () => {
    const res = DlsEngine.calculate({
      originalOvers: 20,
      team1TotalRuns: 100,
      team2OversAvailable: 20,
      team2WicketsLost: 2,
      team2CurrentOversBowled: 10.3,
      team2CurrentRuns: 47,
      matchType: 'T20',
    });
    // Remaining 9.5 overs at 2 down = 29.40 → used 27.20 →
    // par = floor(100 × 27.20 / 56.60) = 48.
    expect(res.parScore).toBe(48);
  });

  it('concludeMatchWithDls verdict follows the corrected par score', () => {
    const engine = makeEngine();
    engine.firstInnings.totalRuns = 100;
    engine.startSecondInnings('C1', 'C2', 'Bowler 1');
    // Chase reaches 47/2 after exactly 63 balls (10.3 overs).
    let singles = 0;
    for (let ballIdx = 0; ballIdx < 63; ballIdx++) {
      const over = Math.floor(ballIdx / 6);
      if (ballIdx > 0 && ballIdx % 6 === 0) {
        engine.changeBowler(['Bowler 1', 'Bowler 2', 'Bowler 3'][over % 3]);
      }
      const isWicket = ballIdx === 5 || ballIdx === 20;
      if (isWicket) {
        engine.scoreBall({ runsScored: 0, isWicket: true, dismissalType: 'Bowled' });
      } else if (singles < 47) {
        singles++;
        engine.scoreBall({ runsScored: 1 });
      } else {
        engine.scoreBall({ runsScored: 0 });
      }
    }
    expect(engine.secondInnings!.totalRuns).toBe(47);
    expect(engine.secondInnings!.totalWickets).toBe(2);
    expect(engine.secondInnings!.totalBalls).toBe(63);

    const outcome = engine.concludeMatchWithDls();
    // Correct par is 48: the defending side wins by 1 run (DLS).
    // The double-parse read par as 46 and gave the chase the win.
    expect(engine.advancedSettings.dlsParScore).toBe(48);
    expect(outcome.winner).toBe('Alpha');
    expect(outcome.resultText).toContain('won by 1 run');
    expect(outcome.resultText).toContain('(DLS Method)');
  });
});

// ─── C3-3 ────────────────────────────────────────────────────
describe('C3-3 — undo after the innings break keeps state and log consistent', () => {
  it('undoing the innings start restores the completed first innings and prunes INNINGS_STARTED', () => {
    const engine = makeEngine({ totalOvers: 2 });
    for (let b = 0; b < 6; b++) engine.scoreBall({ runsScored: 1 });
    engine.changeBowler('Bowler 2');
    for (let b = 0; b < 5; b++) engine.scoreBall({ runsScored: 1 });
    engine.scoreBall({ runsScored: 4 }); // innings 1 closes at 15
    expect(engine.firstInnings.totalRuns).toBe(15);

    engine.startSecondInnings('C1', 'C2', 'Bowler 1');
    expect(engine.currentInningsNumber).toBe(2);
    expect(engine.targetScore).toBe(16);

    expect(engine.undo()).toBe(true);
    // Live state: back to the COMPLETED first innings (not the
    // pre-last-ball snapshot the old code restored).
    expect(engine.currentInningsNumber).toBe(1);
    expect(engine.firstInnings.totalRuns).toBe(15);
    expect(engine.events.some((e) => e.type === 'INNINGS_STARTED')).toBe(false);

    // A rebuild from the log must produce the same match — no
    // resurrected second innings with a phantom target.
    const replayed = EventSourcedMatchEngine.fromEvents(engine.events as any);
    expect(replayed.currentInningsNumber).toBe(1);
    expect(replayed.firstInnings.totalRuns).toBe(15);
    expect(replayed.targetScore).toBe(engine.targetScore);
  });

  it('a second undo then undoes the last ball of innings 1, consistently', () => {
    const engine = makeEngine({ totalOvers: 2 });
    for (let b = 0; b < 6; b++) engine.scoreBall({ runsScored: 1 });
    engine.changeBowler('Bowler 2');
    for (let b = 0; b < 5; b++) engine.scoreBall({ runsScored: 1 });
    engine.scoreBall({ runsScored: 4 });
    engine.startSecondInnings('C1', 'C2', 'Bowler 1');

    expect(engine.undo()).toBe(true); // undo innings start
    expect(engine.undo()).toBe(true); // undo the closing 4
    expect(engine.currentInningsNumber).toBe(1);
    expect(engine.firstInnings.totalRuns).toBe(11);
    expect(engine.firstInnings.totalBalls).toBe(11);
    const replayed = EventSourcedMatchEngine.fromEvents(engine.events as any);
    expect(replayed.currentInningsNumber).toBe(1);
    expect(replayed.firstInnings.totalRuns).toBe(11);
  });
});

// ─── C3-4 ────────────────────────────────────────────────────
describe('C3-4 — career aggregation excludes Super Over records', () => {
  function batter(over: Partial<Player>): Player {
    return {
      id: over.id || 'p_x',
      playerId: over.playerId,
      name: over.name || 'Player',
      battingHand: 'Right',
      runs: over.runs ?? 0,
      balls: over.balls ?? 0,
      fours: 0,
      sixes: 0,
      dotBalls: 0,
      ballLog: [],
      bowlersFaced: {},
      runsVsBowler: {},
      isDismissed: over.isDismissed ?? false,
    };
  }
  function innings(over: Partial<InningsData>): InningsData {
    return {
      inningsNumber: 1,
      team: 'Alpha',
      bowlingTeam: 'Beta',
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
  function scorecard(over: Record<string, unknown>): MatchScorecard {
    return {
      id: 'm1',
      teamA: 'Alpha',
      teamB: 'Beta',
      status: 'COMPLETED',
      createdAt: '2026-01-01T10:00:00Z',
      updatedAt: '2026-01-01T10:00:00Z',
      ...over,
    } as unknown as MatchScorecard;
  }

  it('a match plus its super over counts as ONE match with the parent figures only', () => {
    const parent = scorecard({
      id: 'm1',
      momStats: { playerId: 'pl_s1', name: 'S1', runs: 50, balls: 30, wickets: 0, catches: 0 },
      firstInnings: innings({
        totalRuns: 50,
        players: [batter({ id: 'p1', playerId: 'pl_s1', name: 'S1', runs: 50, balls: 30 })],
      }),
    });
    const superOver = scorecard({
      id: 'm1_super_over',
      createdAt: '2026-01-01T12:00:00Z',
      advancedSettings: { isSuperOver: true, parentMatchId: 'm1' },
      momStats: { playerId: 'pl_s1', name: 'S1', runs: 10, balls: 4, wickets: 0, catches: 0 },
      firstInnings: innings({
        totalRuns: 10,
        totalBalls: 6,
        players: [batter({ id: 'p1', playerId: 'pl_s1', name: 'S1', runs: 10, balls: 4 })],
      }),
    });

    const careers = aggregateCareers([parent, superOver]);
    const s1 = careers.find((c) => c.name === 'S1')!;
    expect(s1).toBeTruthy();
    expect(s1.matchesPlayed).toBe(1);
    expect(s1.batting.innings).toBe(1);
    expect(s1.batting.runs).toBe(50);
    expect(s1.momCount).toBe(1);
  });
});

// ─── C3-5 ────────────────────────────────────────────────────
describe('C3-5 — live feed labels an over-boundary penalty with the completed over', () => {
  it('a penalty after the 6th ball is stamped 0.6, not 0.0', () => {
    const engine = makeEngine();
    for (let b = 0; b < 6; b++) engine.scoreBall({ runsScored: 1 });
    engine.awardPenaltyRuns(5, true, 'Penalty');
    const snap = buildLiveSnapshot(engine.toScorecard(), engine.events as any);
    expect(snap.current).not.toBeNull();
    const penalty = snap.current!.feed.find((f) => f.text.includes('Penalty'))!;
    expect(penalty).toBeTruthy();
    expect(penalty.overText).toBe('0.6');
    // The over summary still reconciles: 6 singles + 5 penalty = 11.
    expect(snap.current!.overs[0].runs).toBe(11);
  });
});
