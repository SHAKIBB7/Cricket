/**
 * @vitest-environment jsdom
 *
 * WAVE T (2026-12-05 audit #20) — ONE playoff system per
 * tournament. Two knockout systems used to live in the same
 * tournament page over different data fields: the engine's IPL
 * Playoffs (tournament.fixtures) and the schedule's top-4 SF/F
 * bracket (tournament.schedule). These tests pin the unified
 * behaviour:
 *
 * (a) a league tournament cannot produce schedule-based SF/F
 *     through resolution — unresulted entries are dropped and
 *     the bracket is never advanced;
 * (b) a knockout tournament's schedule bracket still generates
 *     and advances end-to-end;
 * (c) IPL playoffs still advance Q1 → Elim → Q2 → Final and
 *     crown the champion;
 * (d) a legacy league tournament whose schedule SF/F entries
 *     carry recorded results keeps them — data untouched,
 *     rendered read-only on the page — and its IPL path works.
 */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';

// Tournament Centre Phase 1: the detail page reads the signed-in
// uid for publishing; render tests run signed-out.
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: null }),
}));
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { TournamentEngine } from '../domain/tournament/TournamentEngine';
import {
  BYE_TEAM,
  isKnockoutTournament,
  isLeagueTournament,
} from '../domain/tournament/shared';
import {
  generateKnockoutFixtures,
  generateRoundRobinFixtures,
  resolveSchedule,
  type ScheduleFixture,
} from '../features/tournaments/fixtures';
import type { MatchScorecard } from '../domain/cricket/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function fakeMatch(partial: Partial<MatchScorecard>): MatchScorecard {
  return {
    id: 'm-1',
    teamA: 'Lions',
    teamB: 'Wolves',
    status: 'COMPLETED',
    winner: 'Lions',
    result: 'Lions won by 5 wickets',
    createdAt: '2026-11-09T10:00:00.000Z',
    advancedSettings: { tournamentId: 'tourn-1' },
    ...partial,
  } as MatchScorecard;
}

const TEAMS = ['Lions', 'Tigers', 'Bears', 'Wolves'];

describe('WAVE T — the shared format gate', () => {
  it('is the one predicate both systems route through', () => {
    expect(isLeagueTournament({ format: 'league' })).toBe(true);
    expect(isLeagueTournament({ format: 'knockout' })).toBe(false);
    expect(isKnockoutTournament({ format: 'knockout' })).toBe(true);
    expect(isKnockoutTournament({ format: 'league' })).toBe(false);
  });

  it('the BYE sentinel exists exactly once (shared module)', () => {
    const engine = readFileSync(
      join(process.cwd(), 'src/domain/tournament/TournamentEngine.ts'),
      'utf8'
    );
    const schedule = readFileSync(
      join(process.cwd(), 'src/features/tournaments/fixtures.ts'),
      'utf8'
    );
    expect(engine).not.toContain('const BYE = null');
    expect(schedule).not.toContain('const BYE = null');
    expect(engine).toContain('BYE_TEAM');
    expect(schedule).toContain('BYE_TEAM');
    expect(BYE_TEAM).toBeNull();
  });
});

describe('WAVE T (a) — league tournaments get no schedule SF/F', () => {
  it('drops a fresh unresulted bracket at resolution, keeps league rounds', () => {
    const schedule = [
      ...generateRoundRobinFixtures(TEAMS, { idPrefix: 'sched-t1' }),
      ...generateKnockoutFixtures(TEAMS, {
        idPrefix: 'sched-t1',
        startRound: 4,
      }),
    ];
    const resolved = resolveSchedule(schedule, [], 'tourn-1', 'league');
    expect(resolved.some((f) => f.stage === 'SEMI')).toBe(false);
    expect(resolved.some((f) => f.stage === 'FINAL')).toBe(false);
    expect(resolved.filter((f) => f.stage === 'LEAGUE')).toHaveLength(6);
  });

  it('never advances the final from resulted semis — the unresulted final is dropped', () => {
    const bracket = generateKnockoutFixtures(TEAMS, {
      idPrefix: 'sched-tourn-1',
    });
    const matches = [
      fakeMatch({ id: 'm-sf1' }),
      fakeMatch({
        id: 'm-sf2',
        teamA: 'Tigers',
        teamB: 'Bears',
        winner: 'Bears',
        result: 'Bears won by 12 runs',
        createdAt: '2026-11-09T11:00:00.000Z',
      }),
    ];
    const resolved = resolveSchedule(bracket, matches, 'tourn-1', 'league');
    const semis = resolved.filter((f) => f.stage === 'SEMI');
    // The played semis keep their recorded results…
    expect(semis).toHaveLength(2);
    expect(semis.find((f) => f.id.endsWith('-sf1'))?.winner).toBe('Lions');
    expect(semis.find((f) => f.id.endsWith('-sf2'))?.winner).toBe('Bears');
    // …but no Final is produced or advanced for a league.
    expect(resolved.some((f) => f.stage === 'FINAL')).toBe(false);
  });

  it('the page passes the format into resolution and guards bracket generation', () => {
    const page = readFileSync(
      join(process.cwd(), 'src/app/tournaments/[id]/client.tsx'),
      'utf8'
    );
    expect(page).toContain(
      'resolveSchedule(withSchedule.schedule, allMatches, tourney.id, tourney.format)'
    );
    expect(page).toContain('if (isLeagueTournament(tournament)) return;');
  });
});

describe('WAVE T (b) — knockout schedule bracket still works end-to-end', () => {
  it('generates, advances from played semis, and records the final result', () => {
    const bracket = generateKnockoutFixtures(TEAMS, {
      idPrefix: 'sched-tourn-1',
    });
    const semiMatches = [
      fakeMatch({ id: 'm-sf1' }),
      fakeMatch({
        id: 'm-sf2',
        teamA: 'Tigers',
        teamB: 'Bears',
        winner: 'Bears',
        result: 'Bears won by 12 runs',
        createdAt: '2026-11-09T11:00:00.000Z',
      }),
    ];
    const advanced = resolveSchedule(bracket, semiMatches, 'tourn-1', 'knockout');
    const final = advanced.find((f) => f.stage === 'FINAL');
    expect(final?.homeTeam).toBe('Lions');
    expect(final?.awayTeam).toBe('Bears');

    const finalMatch = fakeMatch({
      id: 'm-fin',
      teamA: 'Lions',
      teamB: 'Bears',
      winner: 'Bears',
      result: 'Bears won by 3 wickets',
      createdAt: '2026-11-10T10:00:00.000Z',
    });
    const decided = resolveSchedule(
      advanced,
      [...semiMatches, finalMatch],
      'tourn-1',
      'knockout'
    );
    const decidedFinal = decided.find((f) => f.stage === 'FINAL');
    expect(decidedFinal?.status).toBe('COMPLETED');
    expect(decidedFinal?.winner).toBe('Bears');
    expect(decidedFinal?.resultText).toBe('Bears won by 3 wickets');
  });
});

describe('WAVE T (c) — IPL playoffs remain the league knockout path', () => {
  it('advances Q1 → Eliminator → Q2 → Final and sets the champion', () => {
    let t = TournamentEngine.createTournament({
      name: 'IPL Style',
      format: 'league',
      teams: ['A', 'B', 'C', 'D'],
    });
    // Decide every league fixture (home team wins).
    for (const f of [...t.fixtures]) {
      t = TournamentEngine.recordWinner({
        tournament: t,
        fixtureId: f.id,
        winner: f.homeTeam,
      });
    }
    const q1 = t.fixtures.find((f) => f.stage === 'qualifier1');
    const el = t.fixtures.find((f) => f.stage === 'eliminator');
    expect(q1).toBeDefined();
    expect(el).toBeDefined();

    t = TournamentEngine.recordWinner({
      tournament: t,
      fixtureId: q1!.id,
      winner: q1!.homeTeam,
    });
    t = TournamentEngine.recordWinner({
      tournament: t,
      fixtureId: el!.id,
      winner: el!.homeTeam,
    });
    const q2 = t.fixtures.find((f) => f.stage === 'qualifier2');
    expect(q2).toBeDefined();
    // Q2 = Q1 loser vs Eliminator winner.
    expect([q2!.homeTeam, q2!.awayTeam].sort()).toEqual(
      [q1!.awayTeam, el!.homeTeam].sort()
    );

    t = TournamentEngine.recordWinner({
      tournament: t,
      fixtureId: q2!.id,
      winner: q2!.homeTeam,
    });
    const fin = t.fixtures.find((f) => f.stage === 'final');
    expect(fin).toBeDefined();
    expect([fin!.homeTeam, fin!.awayTeam].sort()).toEqual(
      [q1!.homeTeam, q2!.homeTeam].sort()
    );

    t = TournamentEngine.recordWinner({
      tournament: t,
      fixtureId: fin!.id,
      winner: fin!.homeTeam,
    });
    expect(t.champion).toBe(fin!.homeTeam);
  });
});

// ── (d) legacy league data: resulted schedule knockouts survive ──

function legacyLeagueSchedule(): ScheduleFixture[] {
  return [
    ...generateRoundRobinFixtures(TEAMS, { idPrefix: 'sched-t-1' }),
    {
      // As persisted when the matches were played under the old
      // system: the entries carry their linked match ids, which
      // is what reserves those matches against the identical
      // league-round pairings during linking.
      id: 'sched-t-1-sf1',
      round: 4,
      homeTeam: 'Lions',
      awayTeam: 'Wolves',
      stage: 'SEMI',
      status: 'SCHEDULED',
      matchId: 'm-sf1',
    },
    {
      id: 'sched-t-1-sf2',
      round: 4,
      homeTeam: 'Tigers',
      awayTeam: 'Bears',
      stage: 'SEMI',
      status: 'SCHEDULED',
      matchId: 'm-sf2',
    },
    {
      // The final had already been advanced under the old system:
      // real finalists, and its match was played.
      id: 'sched-t-1-final',
      round: 5,
      homeTeam: 'Lions',
      awayTeam: 'Bears',
      stage: 'FINAL',
      status: 'SCHEDULED',
      matchId: 'm-fin',
    },
  ];
}

function legacyMatches(): MatchScorecard[] {
  return [
    fakeMatch({
      id: 'm-sf1',
      advancedSettings: { tournamentId: 't-1' } as MatchScorecard['advancedSettings'],
    }),
    fakeMatch({
      id: 'm-sf2',
      teamA: 'Tigers',
      teamB: 'Bears',
      winner: 'Bears',
      result: 'Bears won by 12 runs',
      createdAt: '2026-11-09T11:00:00.000Z',
      advancedSettings: { tournamentId: 't-1' } as MatchScorecard['advancedSettings'],
    }),
    fakeMatch({
      id: 'm-fin',
      teamA: 'Lions',
      teamB: 'Bears',
      winner: 'Lions',
      result: 'Lions won by 3 wickets',
      createdAt: '2026-11-10T10:00:00.000Z',
      advancedSettings: { tournamentId: 't-1' } as MatchScorecard['advancedSettings'],
    }),
  ];
}

describe('WAVE T (d) — legacy league schedule knockouts are preserved', () => {
  it('keeps resulted SF/F entries byte-for-byte through league resolution', () => {
    const resolved = resolveSchedule(
      legacyLeagueSchedule(),
      legacyMatches(),
      't-1',
      'league'
    );
    const sf1 = resolved.find((f) => f.id === 'sched-t-1-sf1');
    const sf2 = resolved.find((f) => f.id === 'sched-t-1-sf2');
    const fin = resolved.find((f) => f.id === 'sched-t-1-final');
    expect(sf1?.winner).toBe('Lions');
    expect(sf1?.status).toBe('COMPLETED');
    expect(sf2?.winner).toBe('Bears');
    // The recorded final is the historical record: teams, winner
    // and result text exactly as they stood — never rewritten.
    expect(fin).toBeDefined();
    expect(fin?.homeTeam).toBe('Lions');
    expect(fin?.awayTeam).toBe('Bears');
    expect(fin?.winner).toBe('Lions');
    expect(fin?.resultText).toBe('Lions won by 3 wickets');
    expect(fin?.status).toBe('COMPLETED');
    expect(resolved.filter((f) => f.stage === 'LEAGUE')).toHaveLength(6);
  });

  it('the same tournament still runs its IPL playoffs on engine fixtures', () => {
    let t = TournamentEngine.createTournament({
      name: 'Legacy League',
      format: 'league',
      teams: TEAMS,
    });
    for (const f of [...t.fixtures]) {
      t = TournamentEngine.recordWinner({
        tournament: t,
        fixtureId: f.id,
        winner: f.homeTeam,
      });
    }
    expect(t.fixtures.some((f) => f.stage === 'qualifier1')).toBe(true);
    expect(t.fixtures.some((f) => f.stage === 'eliminator')).toBe(true);
  });
});

// ── (d) render: the legacy entries show, read-only, on the page ──

const hoisted = vi.hoisted(() => ({
  tournament: null as Record<string, unknown> | null,
  matches: [] as unknown[],
  params: { id: 't-1' } as Record<string, string>,
}));

vi.mock('next/navigation', () => ({
  useParams: () => hoisted.params,
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/tournaments/t-1',
}));

vi.mock('@/components/navigation', () => ({
  BackButton: () => null,
}));

vi.mock('@/infrastructure/storage/MatchRepository', () => ({
  MatchRepository: {
    getMatch: async () => null,
    getAllMatches: async () => hoisted.matches,
  },
}));

vi.mock('@/infrastructure/storage/FeatureHubRepository', () => ({
  FeatureHubRepository: {
    getTournament: async () => hoisted.tournament,
    saveTournament: async () => undefined,
  },
}));

import TournamentDetailPage from '@/app/tournaments/[id]/page';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function renderPage(): Promise<void> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<TournamentDetailPage />);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
  }
  root = null;
  container?.remove();
  container = null;
  document.body.innerHTML = '';
  hoisted.tournament = null;
  hoisted.matches = [];
});

describe('WAVE T (d) — page renders legacy knockouts read-only for a league', () => {
  it('shows the Legacy Knockout Results section on the Schedule tab', async () => {
    hoisted.tournament = {
      id: 't-1',
      name: 'Legacy League',
      format: 'league',
      teams: TEAMS,
      fixtures: [],
      leagueMeetings: 1,
      matchOvers: 20,
      createdAt: '2026-11-01T10:00:00.000Z',
      schedule: legacyLeagueSchedule(),
    };
    hoisted.matches = legacyMatches();

    await renderPage();
    const tab = Array.from(container?.querySelectorAll('button') ?? []).find(
      (b) => (b.textContent ?? '').includes('Schedule & Bracket')
    );
    expect(tab).toBeDefined();
    await act(async () => {
      tab?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const html = container?.innerHTML ?? '';
    expect(html).toContain('Legacy Knockout Results');
    expect(html).toContain('Lions won by 3 wickets');
    // No bracket-generation affordance exists for a league.
    expect(html).not.toContain('Generate Knockout Bracket');
  });
});
