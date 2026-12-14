/**
 * Tournament Centre audit fixes (2026-12-14) regression pins:
 *  - snapshot builder never exceeds Firestore rules bounds
 *    (teams/fixtures/standings/name/champion) — oversized
 *    tournaments previously permission-denied forever;
 *  - resultType 'TIE' without isTie publishes as a tied result;
 *  - two distinct same-named players in one team stay separate
 *    in squads with their own stats (playerId-first identity);
 *  - permission-denied publish does not retry forever;
 *  - unpublish racing an in-flight publish deletes again
 *    (no resurrection);
 *  - normalizeLiveTournament repairs forged/missing fields;
 *  - pickNextFixture compares instants, not ISO strings.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tournament } from '@/domain/tournament/types';
import type { MatchScorecard } from '@/domain/cricket/types';
import type { LiveTournamentDocument } from '@/domain/live/types';

const fs = vi.hoisted(() => ({
  setDoc: vi.fn(async () => undefined),
  deleteDoc: vi.fn(async () => undefined),
}));

vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, collection: string, id: string) => ({ collection, id }),
  setDoc: fs.setDoc,
  deleteDoc: fs.deleteDoc,
}));

vi.mock('@/infrastructure/auth/firebase', () => ({
  checkFirebaseConfigured: () => true,
  firestore: {},
}));

import {
  buildTournamentSnapshot,
  publishTournament,
  unpublishTournament,
  __resetTournamentPublishForTests,
} from '@/infrastructure/live/TournamentPublishService';
import { normalizeLiveTournament } from '@/domain/live/tournamentDiscovery';
import { pickNextFixture } from '@/domain/live/followedTournamentCard';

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

describe('snapshot rules bounds', () => {
  it('caps teams/fixtures/standings/name/champion to rules limits', () => {
    const teams = Array.from({ length: 64 }, (_, i) => `TEAM ${i}`);
    const fixtures = Array.from({ length: 500 }, (_, i) => ({
      id: `f${i}`,
      round: i + 1,
      homeTeam: teams[0],
      awayTeam: teams[1],
      isTie: false,
      stage: 'league' as const,
    }));
    const snap = buildTournamentSnapshot(
      makeTournament({
        name: 'X'.repeat(200),
        teams,
        fixtures,
        champion: 'Y'.repeat(120),
        matchOvers: 500,
      }),
      [],
      'uid-1',
      Date.now(),
    );
    expect(snap.teams.length).toBeLessThanOrEqual(32);
    expect(snap.fixtures.length).toBeLessThanOrEqual(200);
    expect(snap.standings.length).toBeLessThanOrEqual(32);
    expect(snap.name.length).toBeLessThanOrEqual(120);
    expect((snap.champion ?? '').length).toBeLessThanOrEqual(80);
    expect(snap.matchOvers).toBeLessThanOrEqual(100);
    expect(snap.format.length).toBeLessThanOrEqual(40);
  });

  it("resultType 'TIE' without isTie publishes as tied", () => {
    const snap = buildTournamentSnapshot(
      makeTournament({
        fixtures: [
          {
            id: 'f1',
            round: 1,
            homeTeam: 'HUNGRY XI',
            awayTeam: 'PASASH',
            isTie: false,
            resultType: 'TIE',
            stage: 'league',
          },
        ],
      }),
      [],
      'uid-1',
      Date.now(),
    );
    expect(snap.fixtures[0].status).toBe('completed');
    expect(snap.fixtures[0].resultText).toBe('Match tied');
  });
});

describe('same-named distinct players', () => {
  it('stay separate in squads with their own batting stats', () => {
    const match = {
      id: 'match-1',
      teamA: 'HUNGRY XI',
      teamB: 'PASASH',
      status: 'COMPLETED',
      advancedSettings: { tournamentId: 'tourney-1' },
      teamASquad: [
        { id: 'pl_rahim_a', name: 'Rahim' },
        { id: 'pl_rahim_b', name: 'Rahim' },
      ],
      teamBSquad: [],
      firstInnings: {
        team: 'HUNGRY XI',
        bowlingTeam: 'PASASH',
        strikerIdx: 0,
        nonStrikerIdx: 1,
        players: [
          {
            id: 'p1', playerId: 'pl_rahim_a', name: 'Rahim',
            runs: 50, balls: 30, fours: 6, sixes: 1, dotBalls: 0, ballLog: [],
          },
          {
            id: 'p2', playerId: 'pl_rahim_b', name: 'Rahim',
            runs: 10, balls: 12, fours: 1, sixes: 0, dotBalls: 0, ballLog: [],
          },
        ],
        bowlers: [],
      },
    } as unknown as MatchScorecard;
    const snap = buildTournamentSnapshot(
      makeTournament(),
      [match],
      'uid-1',
      Date.now(),
    );
    const squad = snap.squads?.find((s) => s.team === 'HUNGRY XI');
    const rahims = (squad?.players ?? []).filter((p) => p.name === 'Rahim');
    expect(rahims).toHaveLength(2);
    const byId = new Map(rahims.map((p) => [p.playerId, p.batting?.runs]));
    expect(byId.get('pl_rahim_a')).toBe(50);
    expect(byId.get('pl_rahim_b')).toBe(10);
  });
});

describe('publish failure handling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fs.setDoc.mockReset();
    fs.deleteDoc.mockReset();
    fs.deleteDoc.mockResolvedValue(undefined as never);
  });
  afterEach(() => {
    __resetTournamentPublishForTests();
    vi.useRealTimers();
  });

  it('permission-denied does not retry forever', async () => {
    fs.setDoc.mockRejectedValue({ code: 'permission-denied' });
    publishTournament(makeTournament(), [], 'uid-1');
    await vi.advanceTimersByTimeAsync(0);
    expect(fs.setDoc).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(fs.setDoc).toHaveBeenCalledTimes(1);
  });

  it('unpublish racing an in-flight publish deletes again', async () => {
    let resolveWrite: () => void = () => undefined;
    fs.setDoc.mockImplementation(
      () =>
        new Promise<undefined>((resolve) => {
          resolveWrite = () => resolve(undefined);
        }) as never,
    );
    publishTournament(makeTournament(), [], 'uid-1');
    await vi.advanceTimersByTimeAsync(0);
    expect(fs.setDoc).toHaveBeenCalledTimes(1);
    // Switch OFF while the write is in flight: delete lands first.
    await unpublishTournament('tourney-1');
    expect(fs.deleteDoc).toHaveBeenCalledTimes(1);
    // The in-flight write resolves after the delete — the
    // service must delete again instead of resurrecting.
    resolveWrite();
    await vi.advanceTimersByTimeAsync(0);
    expect(fs.deleteDoc).toHaveBeenCalledTimes(2);
  });
});

describe('normalizeLiveTournament', () => {
  it('repairs missing standings/leaders/fixtures and bad matchOvers', () => {
    const forged = {
      schemaVersion: 1,
      tournamentId: 't1',
      ownerUid: 'u1',
      name: 'Forged Cup',
      format: 42,
      matchOvers: 'x',
      teams: ['A', 7, 'B'],
      updatedAtMs: Date.now() + 999_999,
    } as unknown as LiveTournamentDocument;
    const now = Date.now();
    const out = normalizeLiveTournament(forged, now);
    expect(out.standings).toEqual([]);
    expect(out.fixtures).toEqual([]);
    expect(out.leaders).toEqual({ batting: [], bowling: [], mvp: [] });
    expect(out.teams).toEqual(['A', 'B']);
    expect(out.matchOvers).toBe(0);
    expect(out.format).toBe('');
    expect(out.updatedAtMs).toBeLessThanOrEqual(now);
  });
});

describe('pickNextFixture instant ordering', () => {
  it('compares parsed instants across UTC offsets', () => {
    const snapshot = {
      fixtures: [
        {
          id: 'later', round: 1, stage: 'league', homeTeam: 'A', awayTeam: 'B',
          status: 'scheduled', scheduledAt: '2027-01-01T10:00:00+06:00', // 04:00Z
        },
        {
          id: 'earlier', round: 2, stage: 'league', homeTeam: 'C', awayTeam: 'D',
          status: 'scheduled', scheduledAt: '2027-01-01T03:00:00.000Z', // 03:00Z
        },
      ],
    } as unknown as LiveTournamentDocument;
    const now = Date.parse('2026-12-14T00:00:00.000Z');
    expect(pickNextFixture(snapshot, now)?.id).toBe('earlier');
  });
});
