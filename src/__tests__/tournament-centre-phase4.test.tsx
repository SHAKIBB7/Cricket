// @vitest-environment jsdom
/**
 * Tournament Centre Phase 4 (2026-12-13) pins:
 *  - snapshot squads: saved-team squad merged with match
 *    appearances, captain/manager carried, per-player stats from
 *    the same engines as the leaders tables;
 *  - caps (32 teams x 30 players) and strip-undefined;
 *  - squads field omitted entirely when no squad data exists
 *    (pre-Phase-4 snapshots / graceful degradation);
 *  - Centre Teams tab lists squads, tapping a player opens the
 *    profile sub-view; absent squads render the empty state.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tournament } from '@/domain/tournament/types';
import type { MatchScorecard } from '@/domain/cricket/types';
import type { SavedTeam } from '@/infrastructure/database/dexie-db';
import type { LiveTournamentDocument } from '@/domain/live/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, collection: string, id: string) => ({ collection, id }),
  setDoc: vi.fn(async () => undefined),
  deleteDoc: vi.fn(async () => undefined),
}));

vi.mock('@/infrastructure/auth/firebase', () => ({
  checkFirebaseConfigured: () => true,
  firestore: {},
}));

const watch = vi.hoisted(() => ({
  snapshotCb: null as null | ((doc: LiveTournamentDocument | null) => void),
  hubCb: null as null | ((docs: unknown[]) => void),
}));

vi.mock('@/infrastructure/live/LiveWatchService', () => ({
  LIVE_STALE_AFTER_MS: 6 * 60 * 60 * 1000,
  subscribeLiveMatchesByTournament: (_key: string, cb: (docs: unknown[]) => void) => {
    watch.hubCb = cb;
    return () => undefined;
  },
  subscribeLiveTournament: (
    _id: string,
    cb: (doc: LiveTournamentDocument | null) => void,
  ) => {
    watch.snapshotCb = cb;
    return () => undefined;
  },
}));

vi.mock('@/infrastructure/live/LivePresenceService', () => ({
  useLiveViewerCount: () => null,
}));

vi.mock('@/lib/useShellRouteParam', () => ({
  useShellRouteParam: () => 'tourney-1',
}));

vi.mock('@/context/LanguageContext', () => ({
  useLanguage: () => ({
    t: (_key: string, fallback: string) => fallback,
    language: 'en' as const,
  }),
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: any) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { buildTournamentSnapshot } from '@/infrastructure/live/TournamentPublishService';
import LiveTournamentHubPage from '@/app/live/tournament/[key]/client';

function makeTournament(over: Partial<Tournament> = {}): Tournament {
  return {
    id: 'tourney-1',
    name: 'Narsingdi Topy League',
    format: 'league',
    teams: ['HUNGRY XI', 'PASASH'],
    fixtures: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    leagueMeetings: 1,
    matchOvers: 20,
    publicPage: true,
    ...over,
  };
}

function makeSavedTeam(over: Partial<SavedTeam> = {}): SavedTeam {
  return {
    id: 'team-1',
    name: 'HUNGRY XI',
    captain: 'TAIMUR',
    manager: 'SHAKIB',
    players: [
      { id: 'pl_taimur', name: 'TAIMUR' },
      { id: 'pl_riyad', name: 'RIYAD' },
      { id: 'pl_bench', name: 'BENCH BOY' },
    ],
    createdAt: '2026-12-01T00:00:00.000Z',
    ...over,
  };
}

function makeMatch(): MatchScorecard {
  return {
    id: 'match-1',
    teamA: 'HUNGRY XI',
    teamB: 'PASASH',
    status: 'COMPLETED',
    advancedSettings: { tournamentId: 'tourney-1' },
    teamASquad: [
      { id: 'pl_taimur', name: 'TAIMUR' },
      { id: 'pl_riyad', name: 'RIYAD' },
    ],
    teamBSquad: [{ id: 'pl_alamin', name: 'ALAMIN' }],
    mom: 'RIYAD',
    firstInnings: {
      team: 'HUNGRY XI',
      bowlingTeam: 'PASASH',
      strikerIdx: 0,
      nonStrikerIdx: 1,
      players: [
        {
          id: 'p1',
          playerId: 'pl_riyad',
          name: 'RIYAD',
          runs: 84,
          balls: 50,
          fours: 9,
          sixes: 3,
          dotBalls: 0,
          ballLog: [],
        },
        {
          id: 'p2',
          playerId: 'pl_taimur',
          name: 'TAIMUR',
          runs: 30,
          balls: 20,
          fours: 4,
          sixes: 0,
          dotBalls: 0,
          ballLog: [],
        },
      ],
      bowlers: [
        {
          id: 'b1',
          playerId: 'pl_alamin',
          name: 'ALAMIN',
          ballsBowled: 24,
          runs: 35,
          wickets: 2,
          maidens: 0,
          overHistory: [],
        },
      ],
      fallOfWickets: [{ player: 'TAIMUR', playerId: 'pl_taimur' }],
    },
    secondInnings: null,
  } as unknown as MatchScorecard;
}

function hasUndefined(value: unknown): boolean {
  if (value === undefined) return true;
  if (Array.isArray(value)) return value.some(hasUndefined);
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some(hasUndefined);
  }
  return false;
}

describe('buildTournamentSnapshot squads (Phase 4)', () => {
  it('merges saved squad with match appearances and engine stats', () => {
    const snap = buildTournamentSnapshot(
      makeTournament(),
      [makeMatch()],
      'uid-1',
      1234,
      [makeSavedTeam()],
    );
    expect(snap.squads).toBeDefined();
    const hungry = snap.squads!.find((s) => s.team === 'HUNGRY XI')!;
    expect(hungry.captain).toBe('TAIMUR');
    expect(hungry.manager).toBe('SHAKIB');
    // Captain first.
    expect(hungry.players[0].name).toBe('TAIMUR');
    expect(hungry.players[0].captain).toBe(true);
    expect(hungry.players[0].playerId).toBe('pl_taimur');
    expect(hungry.players[0].matches).toBe(1);
    expect(hungry.players[0].batting?.runs).toBe(30);

    const riyad = hungry.players.find((p) => p.name === 'RIYAD')!;
    expect(riyad.matches).toBe(1);
    expect(riyad.batting?.runs).toBe(84);
    expect(riyad.batting?.highScore).toBe(84);
    expect(riyad.momAwards).toBe(1);

    // Squad member who has not played: present, zero matches, no stats blocks.
    const bench = hungry.players.find((p) => p.name === 'BENCH BOY')!;
    expect(bench.matches).toBe(0);
    expect(bench.batting).toBeUndefined();
    expect(bench.bowling).toBeUndefined();

    // Opponent squad derived from match appearances alone.
    const pasash = snap.squads!.find((s) => s.team === 'PASASH')!;
    const alamin = pasash.players.find((p) => p.name === 'ALAMIN')!;
    expect(alamin.matches).toBe(1);
    expect(alamin.bowling?.wickets).toBe(2);
    expect(alamin.bowling?.bestFigures).toBe('2/35');

    expect(hasUndefined(snap)).toBe(false);
  });

  it('omits squads entirely when no squad data exists', () => {
    const snap = buildTournamentSnapshot(makeTournament(), [], 'uid-1', 1, []);
    expect('squads' in snap).toBe(false);
    expect(hasUndefined(snap)).toBe(false);
  });

  it('caps players per team at 30', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      id: `pl_${i}`,
      name: `PLAYER ${i}`,
    }));
    const snap = buildTournamentSnapshot(
      makeTournament(),
      [],
      'uid-1',
      1,
      [makeSavedTeam({ players: many })],
    );
    const hungry = snap.squads!.find((s) => s.team === 'HUNGRY XI')!;
    expect(hungry.players.length).toBe(30);
  });
});

describe('Tournament Centre Teams tab (Phase 4)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderCentre(snapshot: LiveTournamentDocument) {
    await act(async () => {
      root.render(<LiveTournamentHubPage />);
    });
    await act(async () => {
      watch.snapshotCb?.(snapshot);
    });
    // liveName changed key -> snapshot name, re-subscribing the
    // live strip; resolve that subscription too.
    await act(async () => {
      watch.hubCb?.([]);
    });
  }

  function baseSnapshot(
    over: Partial<LiveTournamentDocument> = {},
  ): LiveTournamentDocument {
    return {
      schemaVersion: 1,
      tournamentId: 'tourney-1',
      ownerUid: 'uid-1',
      name: 'Narsingdi Topy League',
      format: 'league',
      matchOvers: 20,
      teams: ['HUNGRY XI', 'PASASH'],
      fixtures: [],
      standings: [],
      leaders: { batting: [], bowling: [], mvp: [] },
      updatedAtMs: 1234,
      ...over,
    };
  }

  it('lists squads and opens a player profile on tap', async () => {
    await renderCentre(
      baseSnapshot({
        squads: [
          {
            team: 'HUNGRY XI',
            captain: 'TAIMUR',
            manager: 'SHAKIB',
            players: [
              {
                name: 'TAIMUR',
                playerId: 'pl_taimur',
                captain: true,
                matches: 1,
                batting: {
                  innings: 1,
                  runs: 30,
                  highScore: 30,
                  average: 30,
                  strikeRate: 150,
                  fifties: 0,
                  hundreds: 0,
                  fours: 4,
                  sixes: 0,
                },
              },
            ],
          },
        ],
      }),
    );
    const teamsTab = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Teams',
    )!;
    expect(teamsTab).toBeTruthy();
    act(() => {
      teamsTab.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.textContent).toContain('Captain: TAIMUR');
    expect(container.textContent).toContain('Manager: SHAKIB');

    const playerBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('TAIMUR'),
    )!;
    act(() => {
      playerBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.textContent).toContain('Batting');
    expect(container.textContent).toContain('Strike Rate');
    expect(container.textContent).toContain('150.0');

    const backBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Back'),
    )!;
    act(() => {
      backBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.textContent).toContain('Captain: TAIMUR');
  });

  it('absent squads render the graceful empty state', async () => {
    await renderCentre(baseSnapshot());
    const teamsTab = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Teams',
    )!;
    act(() => {
      teamsTab.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.textContent).toContain(
      'Squads will appear once the scorer publishes them',
    );
  });
});
