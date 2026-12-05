/**
 * Bug Hunt 6 — Wave 5 (domain / engine / stats) regression pins.
 *
 * Every test here encodes an auditor probe from
 * BUGHUNT6_FINDINGS.md: it fails on the pre-fix code and passes
 * on the fixed code. Probes are cited per describe block.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { DlsEngine } from '../domain/cricket/dls/DlsEngine';
import { EventSourcedMatchEngine } from '../domain/cricket/match-engine/EventSourcedMatchEngine';
import { TournamentEngine } from '../domain/tournament/TournamentEngine';
import { resolveTournamentFormat } from '../domain/tournament/shared';
import {
  generateRoundRobinFixtures,
  generateKnockoutFixtures,
  linkScheduleToMatches,
  resolveSchedule,
  type ScheduleFixture,
} from '../features/tournaments/fixtures';
import { NetRunRateEngine } from '../domain/tournament/NetRunRateEngine';
import { MvpEngine } from '../domain/tournament/MvpEngine';
import { ManOfTheMatchEngine } from '../domain/cricket/analytics/ManOfTheMatchEngine';
import {
  aggregateCareers,
  loadCareerPlayers,
  clearCareerPlayersCache,
} from '../features/players/careerStats';
import { predictInnings1WinPct, projectInnings1FinalTotal } from '../domain/live/winPredictor';
import { buildLiveSnapshot } from '../domain/live/buildLiveSnapshot';
import { cleanPlayerName } from '../domain/cricket/formatters';
import { db } from '../infrastructure/database/dexie-db';
import { FeatureHubRepository } from '../infrastructure/storage/FeatureHubRepository';
import type {
  DomainEvent,
  InningsData,
  MatchScorecard,
  Player,
} from '../domain/cricket/types';
import type {
  Tournament as DomainTournament,
  TournamentFormat,
} from '../domain/tournament/types';

// ── Factories ────────────────────────────────────────────────────

function makeEngine(id = 'm-bh6'): EventSourcedMatchEngine {
  return new EventSourcedMatchEngine({
    id,
    teamA: 'Alpha',
    teamB: 'Beta',
    tossWinner: 'Alpha',
    tossDecision: 'Batting',
    totalOvers: 20,
    strikerName: 'S1',
    nonStrikerName: 'S2',
    bowlerName: 'BW1',
  });
}

function playerNamed(inn: InningsData, name: string): Player {
  const p = inn.players.find((pl) => cleanPlayerName(pl.name) === name);
  if (!p) throw new Error(`player ${name} not found`);
  return p;
}

function mockPlayer(overrides: Partial<Player>): Player {
  return {
    id: overrides.id || `p_${Math.random().toString(36).substring(2, 8)}`,
    name: overrides.name || 'Player',
    battingHand: 'Right-hand Batsman',
    battingPosition: '1',
    runs: 0,
    balls: 0,
    fours: 0,
    sixes: 0,
    dotBalls: 0,
    ballLog: [],
    bowlersFaced: {},
    runsVsBowler: {},
    isDismissed: false,
    ...overrides,
  } as Player;
}

function mockInnings(overrides: Partial<InningsData>): InningsData {
  return {
    inningsNumber: 1,
    team: 'Team Alpha',
    bowlingTeam: 'Team Beta',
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
    ...overrides,
  } as InningsData;
}

// ── BH6-06: DLS par when R2 > R1 ─────────────────────────────────

describe('BH6-06: DLS par score when Team 2 has MORE resource than Team 1', () => {
  // Probe: S=200, Team 1 terminated at 30 overs (R1 = 100 − 56.6
  // = 43.4), Team 2 has the full 50 overs (R2 = 100), G50 = 245.
  // Revised target = floor(200 + 56.6 × 2.45) + 1 = 339.
  const base = {
    originalOvers: 50,
    team1TotalRuns: 200,
    team1OversBowled: 30,
    team1WicketsLost: 0,
    team2OversAvailable: 50,
    matchType: 'ODI' as const,
  };

  it('reproduces the probe: par 154 at 25 overs, 260 at 40 overs (was 200 / 407)', () => {
    const atStart = DlsEngine.calculate({ ...base, team2CurrentOversBowled: 0, team2WicketsLost: 0, team2CurrentRuns: 0 });
    expect(atStart.team1ResourcePct).toBe(43.4);
    expect(atStart.team2ResourcePct).toBe(100);
    expect(atStart.revisedTarget).toBe(339);
    expect(atStart.parScore).toBe(0);

    const at25 = DlsEngine.calculate({ ...base, team2CurrentOversBowled: 25, team2WicketsLost: 0, team2CurrentRuns: 120 });
    expect(at25.parScore).toBe(154);

    const at40 = DlsEngine.calculate({ ...base, team2CurrentOversBowled: 40, team2WicketsLost: 0, team2CurrentRuns: 240 });
    expect(at40.parScore).toBe(260);
  });

  it('par never exceeds revisedTarget − 1 while the chase is live, and never decreases as balls are bowled', () => {
    for (const wkts of [0, 3, 6]) {
      let prev = -1;
      for (let balls = 0; balls < 300; balls += 6) {
        const r = DlsEngine.calculate({
          ...base,
          team2CurrentOversBowled: DlsEngine.ballsToOversNotation(balls),
          team2WicketsLost: wkts,
          team2CurrentRuns: 0,
        });
        expect(r.parScore).toBeLessThanOrEqual(r.revisedTarget - 1);
        expect(r.parScore).toBeGreaterThanOrEqual(prev);
        prev = r.parScore;
      }
    }
  });

  it('par at full resource use equals revisedTarget − 1', () => {
    const end = DlsEngine.calculate({ ...base, team2CurrentOversBowled: 50, team2WicketsLost: 0, team2CurrentRuns: 0 });
    expect(end.parScore).toBe(end.revisedTarget - 1);
  });
});

// ── BH6-25: Team 1 termination dropped when interruptions[] is non-empty ──

describe('BH6-25: DLS Team 1 resource combines termination with innings-2 interruptions', () => {
  const inn2Interruption = {
    innings: 2 as const,
    oversBowledAtInterruption: 0,
    wicketsLostAtInterruption: 0,
    oversAvailableBefore: 50,
    oversAvailableAfter: 30,
  };

  it('an innings-2-only interruptions array no longer erases Team 1 termination', () => {
    const withInterruption = DlsEngine.calculate({
      originalOvers: 50,
      team1TotalRuns: 200,
      team1OversBowled: 30,
      team1WicketsLost: 0,
      team2OversAvailable: 50,
      matchType: 'ODI',
      interruptions: [inn2Interruption],
    });
    // R1 must still be 43.4 (termination applied); R2 = 75.1
    // after the innings-2 interruption; target = floor(200 +
    // (75.1 − 43.4) × 2.45) + 1 = 278. The buggy else-if chain
    // charged R1 = 100 and produced target 151.
    expect(withInterruption.team1ResourcePct).toBe(43.4);
    expect(withInterruption.team2ResourcePct).toBe(75.1);
    expect(withInterruption.revisedTarget).toBe(278);

    const without = DlsEngine.calculate({
      originalOvers: 50,
      team1TotalRuns: 200,
      team1OversBowled: 30,
      team1WicketsLost: 0,
      team2OversAvailable: 50,
      matchType: 'ODI',
    });
    expect(withInterruption.team1ResourcePct).toBe(without.team1ResourcePct);
  });
});

// ── BH6-07: DLS conclusion with zero balls bowled in the chase ──

describe('BH6-07: concludeMatchWithDls with zero balls bowled in the chase', () => {
  it('records No Result (ABANDONED), not a TIE', () => {
    const e = makeEngine('m-bh6-07');
    e.firstInnings.totalRuns = 150;
    e.startSecondInnings('C1', 'C2', 'BW1');

    const outcome = e.concludeMatchWithDls();
    expect(e.status).toBe('ABANDONED');
    expect(outcome.resultType).toBe('NO_RESULT');
    expect(outcome.resultType).not.toBe('TIE');

    const terminal = e.events.filter((ev) => ev.type === 'MATCH_COMPLETED');
    expect(terminal).toHaveLength(1);
    expect(terminal[0].payload.resultType).toBe('NO_RESULT');

    const replayed = EventSourcedMatchEngine.fromEvents(e.events);
    expect(replayed.status).toBe('ABANDONED');
  });

  it('control: 2 balls bowled is still below the minimum (abandoned, as before)', () => {
    const e = makeEngine('m-bh6-07b');
    e.firstInnings.totalRuns = 150;
    e.startSecondInnings('C1', 'C2', 'BW1');
    e.scoreBall({ runsScored: 1 });
    e.scoreBall({ runsScored: 1 });

    const outcome = e.concludeMatchWithDls();
    expect(e.status).toBe('ABANDONED');
    expect(outcome.resultType).toBe('NO_RESULT');
  });

  it('control: a chase past the minimum overs still concludes with a DLS winner', () => {
    const e = makeEngine('m-bh6-07c');
    e.firstInnings.totalRuns = 150;
    e.startSecondInnings('C1', 'C2', 'BW1');
    // 6 overs of dots: past the 5-over T20 minimum, well under par.
    for (let over = 0; over < 6; over++) {
      if (over > 0) e.changeBowler(over % 2 === 0 ? 'BW1' : 'BW2');
      for (let b = 0; b < 6; b++) e.scoreBall({ runsScored: 0 });
    }

    const outcome = e.concludeMatchWithDls();
    expect(e.status).toBe('COMPLETED');
    expect(outcome.resultType).toBe('WIN');
    expect(outcome.winner).toBe('Alpha');
  });
});

// ── BH6-11: one format default (knockout) everywhere ─────────────

describe('BH6-11: tournament format default is knockout, consistently', () => {
  it('(a) createTournament with format undefined stores knockout and generates a knockout bracket', () => {
    const t = TournamentEngine.createTournament({
      name: 'No Format Cup',
      format: undefined as unknown as TournamentFormat,
      teams: ['A', 'B', 'C', 'D'],
    });
    expect(t.format).toBe('knockout');
    expect(t.fixtures.length).toBeGreaterThan(0);
    expect(t.fixtures.every((f) => f.stage === 'knockout')).toBe(true);

    const fixtureCount = t.fixtures.length;
    const afterFirst = TournamentEngine.recordWinner({
      tournament: t,
      fixtureId: t.fixtures[0].id,
      winner: t.fixtures[0].homeTeam,
    });
    // No pruning: recording one semi-final winner deletes nothing.
    expect(afterFirst.fixtures.length).toBe(fixtureCount);
    for (const f of t.fixtures) {
      expect(afterFirst.fixtures.some((g) => g.id === f.id)).toBe(true);
    }
    // Recording the second semi-final winner generates the final.
    const second = t.fixtures[1];
    const after = TournamentEngine.recordWinner({
      tournament: afterFirst,
      fixtureId: second.id,
      winner: second.homeTeam,
    });
    expect(after.fixtures.length).toBeGreaterThan(fixtureCount);
    for (const f of t.fixtures) {
      expect(after.fixtures.some((g) => g.id === f.id)).toBe(true);
    }
  });

  it('(b) a legacy LEAGUE-shaped record with format missing keeps rounds 2+ on a recorded result', () => {
    const league = TournamentEngine.createTournament({
      name: 'Legacy League',
      format: 'league',
      teams: ['A', 'B', 'C', 'D'],
    });
    expect(league.fixtures.some((f) => f.round >= 2)).toBe(true);
    const legacy = {
      ...league,
      format: undefined as unknown as TournamentFormat,
    } as DomainTournament;

    // The resolver reads the signal the fixtures carry.
    expect(resolveTournamentFormat(legacy)).toBe('league');

    const round1 = league.fixtures.find((f) => f.round === 1 && f.awayTeam)!;
    const after = TournamentEngine.recordWinner({
      tournament: legacy,
      fixtureId: round1.id,
      winner: round1.homeTeam,
    });
    // The buggy default treated the record as knockout and
    // deleted every fixture past round 1.
    expect(after.fixtures.some((f) => f.round === 2)).toBe(true);
    expect(after.fixtures.some((f) => f.round === 3)).toBe(true);
    expect(after.fixtures.find((f) => f.id === round1.id)?.winner).toBe(round1.homeTeam);
  });

  it('load path: FeatureHubRepository fills a stored record\u2019s missing format', async () => {
    await db.tournaments.clear();
    const league = TournamentEngine.createTournament({
      name: 'Stored Legacy',
      format: 'league',
      teams: ['A', 'B', 'C', 'D'],
    });
    const stored = {
      ...league,
      format: undefined as unknown as TournamentFormat,
    } as DomainTournament;
    await db.tournaments.put(stored);

    const loaded = await FeatureHubRepository.loadTournaments();
    const found = loaded.find((t) => t.id === league.id);
    expect(found?.format).toBe('league');

    const single = await FeatureHubRepository.getTournament(league.id);
    expect(single?.format).toBe('league');
    await db.tournaments.clear();
  });
});

// ── BH6-54: clearResult bye guard ────────────────────────────────

describe('BH6-54: clearResult on a bye fixture is a no-op', () => {
  it('clearing a bye leaves the auto-winner and the bracket completes', () => {
    const t = TournamentEngine.createTournament({
      name: 'Bye Cup',
      format: 'knockout',
      teams: ['A', 'B', 'C'],
    });
    const bye = t.fixtures.find((f) => !f.awayTeam)!;
    expect(bye.winner).toBe('C');

    const cleared = TournamentEngine.clearResult({ tournament: t, fixtureId: bye.id });
    expect(cleared.fixtures.find((f) => f.id === bye.id)?.winner).toBe('C');

    const semi = t.fixtures.find((f) => f.awayTeam)!;
    const decided = TournamentEngine.recordWinner({
      tournament: cleared,
      fixtureId: semi.id,
      winner: 'A',
    });
    // The final is generated and the bracket can crown a champion.
    const final = decided.fixtures.find((f) => f.round === 2);
    expect(final).toBeDefined();
    const done = TournamentEngine.recordWinner({
      tournament: decided,
      fixtureId: final!.id,
      winner: 'C',
    });
    expect(done.champion).toBe('C');
  });
});

// ── BH6-31: schedule linker must not steal a semi-final scorecard ──

describe('BH6-31: linkScheduleToMatches knockout protection', () => {
  const teams = ['A', 'B', 'C', 'D'];

  function schedMatch(id: string, teamA: string, teamB: string, winner: string, createdAt: string, fixtureId?: string) {
    return {
      id,
      status: 'COMPLETED',
      teamA,
      teamB,
      winner,
      result: `${winner} won`,
      createdAt,
      advancedSettings: { tournamentId: 'T1', ...(fixtureId ? { fixtureId } : {}) },
    } as unknown as MatchScorecard;
  }

  function fullSchedule(): ScheduleFixture[] {
    return [
      ...generateRoundRobinFixtures(teams, { idPrefix: 'lg' }),
      ...generateKnockoutFixtures(teams, { idPrefix: 'ko', startRound: 4 }),
    ];
  }

  it('MISCLAIM probe: only semi scorecards exist — they land on the SEMIs and the Final gets its finalists', () => {
    const schedule = fullSchedule();
    const semis = schedule.filter((f) => f.stage === 'SEMI');
    // SF1 = A vs D, SF2 = B vs C (seed order 1v4, 2v3). The same
    // pairings also exist as league fixtures earlier in the array.
    const matches = [
      schedMatch('m-sf1', 'A', 'D', 'A', '2026-02-01T10:00:00.000Z'),
      schedMatch('m-sf2', 'B', 'C', 'B', '2026-02-02T10:00:00.000Z'),
    ];

    const linked = linkScheduleToMatches(schedule, matches, 'T1');
    const sf1 = linked.find((f) => f.id === semis[0].id)!;
    const sf2 = linked.find((f) => f.id === semis[1].id)!;
    expect(sf1.matchId).toBe('m-sf1');
    expect(sf2.matchId).toBe('m-sf2');
    // No league fixture claimed a semi's scorecard.
    for (const f of linked.filter((x) => x.stage === 'LEAGUE')) {
      expect(f.matchId).toBeUndefined();
    }

    const resolved = resolveSchedule(schedule, matches, 'T1', 'knockout');
    const final = resolved.find((f) => f.stage === 'FINAL')!;
    expect(final.homeTeam).toBe('A');
    expect(final.awayTeam).toBe('B');
  });

  it('control: with the semis already linked, the league fixture claims its own scorecard', () => {
    const schedule = fullSchedule();
    const sf1 = schedule.find((f) => f.id.endsWith('-sf1'))!;
    const sf2 = schedule.find((f) => f.id.endsWith('-sf2'))!;
    const withSemisLinked: ScheduleFixture[] = schedule.map((f) =>
      f.id === sf1.id ? { ...f, matchId: 'm-sf1' } : f.id === sf2.id ? { ...f, matchId: 'm-sf2' } : f
    );
    const matches = [
      schedMatch('m-sf1', 'A', 'D', 'A', '2026-02-01T10:00:00.000Z'),
      schedMatch('m-sf2', 'B', 'C', 'B', '2026-02-02T10:00:00.000Z'),
      schedMatch('m-lg1', 'D', 'A', 'D', '2026-01-01T10:00:00.000Z'),
    ];
    const linked = linkScheduleToMatches(withSemisLinked, matches, 'T1');
    const leagueAD = linked.find(
      (f) => f.stage === 'LEAGUE' && [f.homeTeam, f.awayTeam].includes('A') && [f.homeTeam, f.awayTeam].includes('D')
    )!;
    expect(leagueAD.matchId).toBe('m-lg1');
    expect(linked.find((f) => f.id === sf1.id)?.matchId).toBe('m-sf1');
  });

  it('explicit fixture link wins: a match stamped with the league fixture id is claimed by it despite the guard', () => {
    const schedule = fullSchedule();
    const leagueAD = schedule.find(
      (f) => f.stage === 'LEAGUE' && [f.homeTeam, f.awayTeam].includes('A') && [f.homeTeam, f.awayTeam].includes('D')
    )!;
    const matches = [
      schedMatch('m-lg1', 'A', 'D', 'D', '2026-01-01T10:00:00.000Z', leagueAD.id),
    ];
    const linked = linkScheduleToMatches(schedule, matches, 'T1');
    expect(linked.find((f) => f.id === leagueAD.id)?.matchId).toBe('m-lg1');
    const sf1 = linked.find((f) => f.id.endsWith('-sf1'))!;
    expect(sf1.matchId).toBeUndefined();
  });
});

// ── BH6-53: tournament batting leaderboard counts 0-ball dismissals ──

describe('BH6-53: tournament batting leaderboard — dismissed without facing', () => {
  it('a batter run out for 0 off 0 balls gets a row: innings 1, duck, average 0', () => {
    const inn = mockInnings({
      team: 'Alpha',
      bowlingTeam: 'Beta',
      totalRuns: 50,
      totalWickets: 1,
      totalBalls: 30,
      players: [
        mockPlayer({ id: 'p_1_1', name: 'OPENER', runs: 50, balls: 30 }),
        mockPlayer({ id: 'p_1_2', name: 'DUCK', runs: 0, balls: 0, isDismissed: true }),
      ],
      fallOfWickets: [
        {
          score: 50,
          wicket: 1,
          over: '5.0',
          player: 'DUCK',
          playerId: 'p_1_2',
          dismissalType: 'Run Out',
          dismissal: 'Run Out by F1',
          fielder: 'F1',
        } as InningsData['fallOfWickets'][number],
      ],
    });
    const match = {
      id: 'm-bh6-53',
      status: 'COMPLETED',
      createdAt: '2026-01-01T00:00:00.000Z',
      advancedSettings: { tournamentId: 'T1' },
      firstInnings: inn,
    } as unknown as MatchScorecard;

    const { battingLeaders } = NetRunRateEngine.generateLeaderboard('T1', [match]);
    const duck = battingLeaders.find((b) => b.name === 'DUCK');
    expect(duck).toBeDefined();
    expect(duck!.innings).toBe(1);
    expect(duck!.dismissals).toBe(1);
    expect(duck!.runs).toBe(0);
    expect(duck!.average).toBe(0);
  });
});

// ── S4: MVP table dedupe + completion guard ──────────────────────

describe('S4 hardening: MvpEngine dedupes matches and counts only completed ones', () => {
  function mvpMatch(partial: Record<string, unknown>): MatchScorecard {
    return {
      id: 'm-mvp-1',
      teamA: 'Alpha',
      teamB: 'Bravo',
      status: 'COMPLETED',
      createdAt: '2026-11-10T10:00:00.000Z',
      advancedSettings: { tournamentId: 'T1' },
      mom: 'Rahim',
      momStats: { playerId: 'pl_rahim', name: 'Rahim', team: 'Alpha', runs: 54, wickets: 1, finalScore: 62 },
      ...partial,
    } as unknown as MatchScorecard;
  }

  it('the same match passed twice counts its award once', () => {
    const m = mvpMatch({});
    const table = MvpEngine.generateMvpTable('T1', [m, m]);
    expect(table).toHaveLength(1);
    expect(table[0].awards).toBe(1);
    expect(table[0].matchIds).toEqual(['m-mvp-1']);
  });

  it('an ONGOING match with stored momStats is not counted', () => {
    const ongoing = mvpMatch({ id: 'm-mvp-2', status: 'ONGOING' });
    const table = MvpEngine.generateMvpTable('T1', [ongoing]);
    expect(table).toHaveLength(0);
  });
});

// ── BH6-26: clone() deep-copies all records ──────────────────────

describe('BH6-26: clone() deep-copies every player/bowler record and FoW object', () => {
  it('resuming a retired batter on the clone leaves the source\u2019s retired record intact', () => {
    const e = makeEngine('m-bh6-26a');
    e.scoreBall({ runsScored: 10 });
    expect(e.retirePlayer(true, 'Retire Hurt')).toBe(true);
    // Free a crease slot with a fresh placeholder so a resumption
    // is legal on the clone.
    e.scoreBall({ runsScored: 0, isWicket: true, dismissalType: 'Bowled', newBatsmanName: 'S4' });

    const cloned = e.clone();
    expect(cloned.resumeRetiredBatter('S1', true).success).toBe(true);

    const srcS1 = playerNamed(e.currentInnings, 'S1');
    const cloneS1 = playerNamed(cloned.currentInnings, 'S1');
    // The clone resumed S1: dismissal decoration cleared there.
    expect(cloneS1.dismissalType).toBeUndefined();
    // The source still shows S1 retired — the buggy clone shared
    // the record, so the source lost the retirement too.
    expect(srcS1.dismissalType).toBe('Retire Hurt');
  });

  it('renamePlayer on the clone leaves the source player and FoW unchanged', () => {
    const e = makeEngine('m-bh6-26b');
    e.scoreBall({ runsScored: 0, isWicket: true, dismissalType: 'Bowled', newBatsmanName: 'S3' });

    const cloned = e.clone();
    expect(cloned.renamePlayer('S1', 'RENAMED').success).toBe(true);

    expect(cleanPlayerName(playerNamed(cloned.currentInnings, 'RENAMED').name)).toBe('RENAMED');
    expect(cleanPlayerName(playerNamed(e.currentInnings, 'S1').name)).toBe('S1');
    expect(e.currentInnings.fallOfWickets[0].player).toBe('S1');
    expect(cloned.currentInnings.fallOfWickets[0].player).toBe('RENAMED');
  });
});

// ── BH6-50: split-over maiden / overHistory ──────────────────────

describe('BH6-50: split over — no maiden, per-bowler history', () => {
  it('BW1 3 dots + BW2 3 dots: maidens 0/0, each history entry holds only their 3 balls', () => {
    const e = makeEngine('m-bh6-50');
    for (let i = 0; i < 3; i++) e.scoreBall({ runsScored: 0 });
    expect(e.changeBowler('BW2').success).toBe(true);
    for (let i = 0; i < 3; i++) e.scoreBall({ runsScored: 0 });

    const bw1 = e.currentInnings.bowlers.find((b) => b.name === 'BW1')!;
    const bw2 = e.currentInnings.bowlers.find((b) => b.name === 'BW2')!;
    expect(bw1.maidens).toBe(0);
    expect(bw2.maidens).toBe(0);
    expect(bw1.overHistory).toHaveLength(1);
    expect(bw1.overHistory[0].log).toHaveLength(3);
    expect(bw2.overHistory).toHaveLength(1);
    expect(bw2.overHistory[0].log).toHaveLength(3);
  });

  it('control: one bowler bowling six dots still earns the maiden', () => {
    const e = makeEngine('m-bh6-50b');
    for (let i = 0; i < 6; i++) e.scoreBall({ runsScored: 0 });
    const bw1 = e.currentInnings.bowlers.find((b) => b.name === 'BW1')!;
    expect(bw1.maidens).toBe(1);
    expect(bw1.overHistory[0].log).toHaveLength(6);
  });
});

// ── BH6-51: non-striker run out — striker's ballLog ──────────────

describe('BH6-51: non-striker run out does not stamp W into the striker\u2019s ballLog', () => {
  it('striker ballLog reflects his run; he is not dismissed', () => {
    const e = makeEngine('m-bh6-51');
    e.scoreBall({
      runsScored: 1,
      isWicket: true,
      dismissalType: 'Run Out',
      isStrikerOut: false,
    });
    const s1 = playerNamed(e.currentInnings, 'S1');
    const s2 = playerNamed(e.currentInnings, 'S2');
    expect(s1.ballLog[s1.ballLog.length - 1]).not.toBe('W');
    expect(s1.runs).toBe(1);
    expect(s1.isDismissed).toBe(false);
    expect(s2.isDismissed).toBe(true);
  });
});

// ── BH6-52: Retired Hurt via scoreBall on a no-ball ──────────────

describe('BH6-52: Retired Hurt on a no-ball still retires the player', () => {
  it('no-ball + Retired Hurt: FoW entry exists, player marked retired, not dismissed', () => {
    const e = makeEngine('m-bh6-52');
    e.scoreBall({
      runsScored: 0,
      isNoBall: true,
      isWicket: true,
      dismissalType: 'Retired Hurt',
    });
    const inn = e.currentInnings;
    const fow = inn.fallOfWickets.find((f) => f.dismissalType === 'Retire Hurt');
    expect(fow).toBeDefined();
    const s1 = playerNamed(inn, 'S1');
    expect(s1.dismissalType).toBe('Retire Hurt');
    expect(s1.isDismissed).toBe(false);
  });
});

// ── BH6-24: content-sensitive career/team fingerprints ───────────

function careerInnings(totalRuns: number, tamimRuns: number): InningsData {
  return mockInnings({
    totalRuns,
    totalBalls: 60,
    oversString: '10.0',
    players: [
      mockPlayer({ id: 'p_1_1', name: 'TAMIM', runs: tamimRuns, balls: 30, isDismissed: true, dismissalType: 'Bowled' }),
      mockPlayer({ id: 'p_1_2', name: 'HABIB', runs: totalRuns - tamimRuns, balls: 30 }),
    ],
    bowlers: [{ id: 'b_1', name: 'ALAMIN', ballsBowled: 30, maidens: 0, runs: 50, wickets: 1, overHistory: [] } as InningsData['bowlers'][number]],
  });
}

function careerScorecard(id: string, updatedAt: string, tamimRuns: number): MatchScorecard {
  return {
    id,
    teamA: 'HUNGRY XI',
    teamB: 'PASASH',
    tossWinner: 'HUNGRY XI',
    tossDecision: 'Batting',
    totalOvers: 20,
    status: 'COMPLETED',
    currentInnings: 1,
    targetScore: 0,
    advancedSettings: {
      players: 11, noBall: true, noBallReball: true, noBallRun: 1, wideBall: true,
      wideReball: true, wideRun: 1, isManualLimitEnabled: false, manualOverLimit: 4,
    },
    firstInnings: careerInnings(60 + tamimRuns, tamimRuns),
    createdAt: '2026-01-01T10:00:00.000Z',
    updatedAt,
  } as unknown as MatchScorecard;
}

describe('BH6-24: career cache invalidates on content change with stamps preserved', () => {
  beforeEach(async () => {
    clearCareerPlayersCache();
    await db.matches.clear();
    await db.teams.clear();
  });

  it('probe A: same-stamp content change is reflected on reload', async () => {
    await db.matches.put(careerScorecard('m-bh6-24a', '2026-02-01T10:00:00.000Z', 60));
    const before = await loadCareerPlayers();
    expect(before.find((p) => p.name === 'TAMIM')?.batting.runs).toBe(60);

    // Restore/merge rewrites the record WITHOUT moving updatedAt.
    await db.matches.put(careerScorecard('m-bh6-24a', '2026-02-01T10:00:00.000Z', 99));
    const after = await loadCareerPlayers();
    expect(after.find((p) => p.name === 'TAMIM')?.batting.runs).toBe(99);
  });

  it('probe B: delete + same-stamp replacement is reflected on reload', async () => {
    await db.matches.put(careerScorecard('m-bh6-24b', '2026-02-01T10:00:00.000Z', 60));
    const before = await loadCareerPlayers();
    expect(before.find((p) => p.name === 'TAMIM')?.batting.runs).toBe(60);

    await db.matches.delete('m-bh6-24b');
    await db.matches.put(careerScorecard('m-bh6-24c', '2026-02-01T10:00:00.000Z', 25));
    const after = await loadCareerPlayers();
    expect(after.find((p) => p.name === 'TAMIM')?.batting.runs).toBe(25);
  });

  it('probe C: saved-team squad member replaced with stamp preserved is reflected', async () => {
    await db.teams.put({
      id: 'team-bh6-24',
      name: 'HUNGRY XI',
      captain: 'TAMIM',
      manager: 'SHAKIB',
      players: [{ id: 'pl_tamim', name: 'TAMIM' }],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-02-01T10:00:00.000Z',
    });
    const before = await loadCareerPlayers();
    expect(before.some((p) => p.name === 'TAMIM')).toBe(true);
    expect(before.some((p) => p.name === 'SABBIR')).toBe(false);

    await db.teams.put({
      id: 'team-bh6-24',
      name: 'HUNGRY XI',
      captain: 'TAMIM',
      manager: 'SHAKIB',
      players: [{ id: 'pl_sabbir', name: 'SABBIR' }],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-02-01T10:00:00.000Z',
    });
    const after = await loadCareerPlayers();
    expect(after.some((p) => p.name === 'SABBIR')).toBe(true);
  });
});

// ── BH6-27: MoM fielding source 3 keys to the stable id ──────────

describe('BH6-27: MoM domain-event fielding dedupes against the FoW source', () => {
  it('legacy event without dismissedPlayerId resolves the victim by name: catches == 1', () => {
    const inn1 = mockInnings({
      team: 'Team A',
      bowlingTeam: 'Team B',
      totalRuns: 100,
      totalWickets: 1,
      totalBalls: 60,
      players: [
        mockPlayer({ id: 'p_1_1', playerId: 'pl_victim', name: 'VICTIM', runs: 10, balls: 8, isDismissed: true }),
        mockPlayer({ id: 'p_1_2', name: 'PARTNER', runs: 90, balls: 52 }),
      ],
      fallOfWickets: [
        {
          score: 10,
          wicket: 1,
          over: '2.0',
          player: 'VICTIM',
          playerId: 'pl_victim',
          dismissalType: 'Caught',
          dismissal: 'c FIELDER b BOWLER',
          fielder: 'FIELDER',
        } as InningsData['fallOfWickets'][number],
      ],
    });
    // The legacy domain event for the SAME dismissal: no
    // dismissedPlayerId, so source 3 must resolve the victim by
    // name to land in the stable-id key space of sources 1–2.
    const legacyEvents: DomainEvent[] = [
      {
        eventId: 'ev-bh6-27',
        matchId: 'm-bh6-27',
        version: 1,
        timestamp: 1000,
        type: 'BALL_SCORED',
        payload: {
          inningsNumber: 1,
          isWicket: true,
          dismissalType: 'Caught',
          fielderName: 'FIELDER',
          dismissedBatter: 'VICTIM',
          // no dismissedPlayerId — the legacy shape
        },
      } as DomainEvent,
    ];
    const inn2 = mockInnings({
      inningsNumber: 2,
      team: 'Team B',
      bowlingTeam: 'Team A',
      totalRuns: 50,
      totalWickets: 5,
      totalBalls: 60,
      players: [mockPlayer({ name: 'CHASER', runs: 50, balls: 60 })],
    });

    const result = ManOfTheMatchEngine.evaluateMatch(inn1, inn2, {
      totalOvers: 20,
      winner: 'Team A',
      events: legacyEvents,
    });
    expect(result).not.toBeNull();
    const fielder = result!.allCandidates.find((c) => c.playerName === 'FIELDER');
    expect(fielder).toBeDefined();
    expect(fielder!.stats.catches).toBe(1);
  });
});

// ── BH6-28: career fielding splits shared credits ────────────────

describe('BH6-28: career fielding credits both fielders of a shared credit', () => {
  it('"SMITH / JONES" run out: both credited, no phantom combined player', () => {
    const inn = mockInnings({
      team: 'Alpha',
      bowlingTeam: 'Beta',
      totalRuns: 20,
      totalWickets: 1,
      totalBalls: 12,
      players: [
        mockPlayer({ id: 'p_1_1', name: 'BAT1', runs: 20, balls: 12 }),
        mockPlayer({ id: 'p_1_2', name: 'GONE', runs: 0, balls: 1, isDismissed: true }),
      ],
      fallOfWickets: [
        {
          score: 20,
          wicket: 1,
          over: '2.0',
          player: 'GONE',
          dismissalType: 'Run Out',
          dismissal: 'Run Out by SMITH / JONES',
          fielder: 'SMITH / JONES',
        } as InningsData['fallOfWickets'][number],
      ],
    });
    const match = {
      id: 'm-bh6-28',
      teamA: 'Alpha',
      teamB: 'Beta',
      status: 'COMPLETED',
      createdAt: '2026-01-01T00:00:00.000Z',
      firstInnings: inn,
    } as unknown as MatchScorecard;

    const careers = aggregateCareers([match]);
    expect(careers.find((p) => p.name === 'SMITH')?.fielding.runOuts).toBe(1);
    expect(careers.find((p) => p.name === 'JONES')?.fielding.runOuts).toBe(1);
    expect(careers.some((p) => p.name === 'SMITH / JONES')).toBe(false);
  });
});

// ── BH6-29: career appearances accrue to the match-day squad ─────

describe('BH6-29: DNB squad players accrue a career appearance', () => {
  it('a squad player who never batted or bowled gets matchesPlayed = 1', () => {
    const inn = mockInnings({
      team: 'Alpha',
      bowlingTeam: 'Beta',
      totalRuns: 100,
      totalBalls: 60,
      players: [
        mockPlayer({ id: 'p_1_1', name: 'OPENER', runs: 100, balls: 60 }),
        mockPlayer({ id: 'p_1_2', name: '', runs: 0, balls: 0 }),
      ],
      bowlers: [{ id: 'b_1', name: 'BETA BOWLER', ballsBowled: 60, maidens: 0, runs: 100, wickets: 0, overHistory: [] } as InningsData['bowlers'][number]],
    });
    const match = {
      id: 'm-bh6-29',
      teamA: 'Alpha',
      teamB: 'Beta',
      status: 'COMPLETED',
      createdAt: '2026-01-01T00:00:00.000Z',
      teamASquad: ['OPENER', 'DNB PLAYER'],
      teamBSquad: ['BETA BOWLER', 'BETA KEEPER'],
      firstInnings: inn,
    } as unknown as MatchScorecard;

    const careers = aggregateCareers([match]);
    const dnb = careers.find((p) => p.name === 'DNB PLAYER');
    expect(dnb).toBeDefined();
    expect(dnb!.matchesPlayed).toBe(1);
    expect(dnb!.batting.innings).toBe(0);
    expect(careers.find((p) => p.name === 'OPENER')?.matchesPlayed).toBe(1);
    expect(careers.some((p) => p.name === 'GHOST')).toBe(false);
  });
});

// ── BH6-32: innings-1 win% uses the match's wickets limit ────────

describe('BH6-32: innings-1 win% honours maxWickets', () => {
  it('8-a-side all out for 80 off 50 in a 20-over match reads the completed value, not 4%', () => {
    const pct = predictInnings1WinPct({
      runs: 80,
      wicketsLost: 7,
      ballsBowled: 50,
      totalOvers: 20,
      maxWickets: 7,
    });
    expect(pct).not.toBeNull();
    expect(pct!).toBeGreaterThanOrEqual(45);
    expect(pct!).toBeLessThanOrEqual(58);
    // All out: the projection is the actual total.
    expect(
      projectInnings1FinalTotal({ runs: 80, wicketsLost: 7, ballsBowled: 50, totalOvers: 20, maxWickets: 7 })
    ).toBe(80);
  });

  it('12-a-side at 10 down with balls remaining is still live, not completed', () => {
    const pct = predictInnings1WinPct({
      runs: 200,
      wicketsLost: 10,
      ballsBowled: 90,
      totalOvers: 20,
      maxWickets: 11,
    });
    expect(pct).not.toBeNull();
    expect(pct!).toBeGreaterThan(60);
  });
});

// ── BH6-55: penalty runs enter the commentary running total when awarded ──

describe('BH6-55: mid-over penalty runs are in the wicket ball\u2019s score suffix', () => {
  it('3 singles, +5 penalty, then a wicket: suffix reads 8/1, not 3/1', () => {
    const sc = {
      id: 'm-bh6-55',
      teamA: 'ALPHA',
      teamB: 'BETA',
      tossWinner: 'ALPHA',
      tossDecision: 'Batting',
      totalOvers: 20,
      status: 'ONGOING',
      currentInnings: 1,
      targetScore: 0,
      advancedSettings: {
        players: 11, noBall: true, noBallReball: true, noBallRun: 1, wideBall: true,
        wideReball: true, wideRun: 1, isManualLimitEnabled: false, manualOverLimit: 4,
      },
      firstInnings: mockInnings({
        team: 'ALPHA',
        bowlingTeam: 'BETA',
        totalRuns: 8,
        totalWickets: 1,
        totalBalls: 4,
        oversString: '0.4',
        players: [
          mockPlayer({ id: 'p_1_1', name: 'S1', runs: 2, balls: 3 }),
          mockPlayer({ id: 'p_1_2', name: 'S2', runs: 1, balls: 1 }),
        ],
        bowlers: [{ id: 'b_1', name: 'BW1', ballsBowled: 4, maidens: 0, runs: 8, wickets: 1, overHistory: [] } as InningsData['bowlers'][number]],
      }),
      createdAt: '2026-03-01T10:00:00.000Z',
      updatedAt: '2026-03-01T10:05:00.000Z',
    } as unknown as MatchScorecard;

    let ts = 1_800_000_000_000;
    const ball = (payload: Record<string, unknown>): DomainEvent => ({
      eventId: `ev-bh6-55-${ts}`,
      matchId: 'm-bh6-55',
      version: 1,
      timestamp: ts++,
      type: 'BALL_SCORED',
      payload,
    });
    const baseBall = { inningsNumber: 1, overNumber: 1, isLegalBall: true, striker: 'S1', nonStriker: 'S2', bowler: 'BW1' };
    const events: DomainEvent[] = [
      ball({ ...baseBall, runsScored: 1, totalRunsGained: 1, score: 1, wickets: 0 }),
      ball({ ...baseBall, runsScored: 1, totalRunsGained: 1, score: 2, wickets: 0 }),
      ball({ ...baseBall, runsScored: 1, totalRunsGained: 1, score: 3, wickets: 0 }),
      {
        eventId: `ev-bh6-55-${ts}`,
        matchId: 'm-bh6-55',
        version: 1,
        timestamp: ts++,
        type: 'PENALTY_AWARDED',
        payload: { runs: 5, awardedToBattingTeam: true },
      },
      ball({
        ...baseBall,
        runsScored: 0,
        totalRunsGained: 0,
        isWicket: true,
        dismissalType: 'Bowled',
        dismissedBatter: 'S1',
        score: 8,
        wickets: 1,
      }),
    ];

    const snap = buildLiveSnapshot(sc, events);
    const feed = snap.innings[0].feed;
    const wicketItem = feed.find((f) => f.commentaryKind === 'wicket');
    expect(wicketItem).toBeDefined();
    expect(wicketItem!.commentaryEn).toContain('8/1');
    expect(wicketItem!.commentaryEn).not.toContain('3/1');
  });
});
