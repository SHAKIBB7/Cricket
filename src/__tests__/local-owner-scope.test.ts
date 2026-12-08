/**
 * Multi-user device separation (2026-12-08): list surfaces scope
 * to the signed-in account. Cloud data was always separated by
 * Firestore rules + uid-scoped pulls; the local Dexie pool was
 * not — two accounts on one phone saw each other's lists.
 *
 * Pins:
 *  - signed in as A: A's records + unowned (guest) records +
 *    records A co-scores are listed; B-only records are hidden —
 *    across matches (all + summaries + ongoing + completed),
 *    teams, tournaments and grounds;
 *  - signed out / no scope: the whole pool is listed (a scorer
 *    with an expired session never loses sight of local data);
 *  - by-id getters stay unscoped (deep links / sharing flows);
 *  - before AuthContext has run, the scope resolves from the
 *    persisted profile record (returning signed-in user).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { db } from '@/infrastructure/database/dexie-db';
import { MatchRepository } from '@/infrastructure/storage/MatchRepository';
import { FeatureHubRepository } from '@/infrastructure/storage/FeatureHubRepository';
import { GroundRepository } from '@/infrastructure/storage/GroundRepository';
import {
  setLocalOwnerUid,
  resetLocalOwnerScope,
  resolveLocalOwnerUid,
  isVisibleToOwner,
} from '@/infrastructure/auth/localOwnerScope';

const A = 'uid-a';
const B = 'uid-b';
let stamp = 0;

function match(partial: Record<string, unknown>) {
  stamp += 1;
  return {
    id: `m-${stamp}`,
    status: 'COMPLETED',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: `2026-12-0${(stamp % 9) + 1}T00:00:00.000Z`,
    teamA: { name: 'A XI' },
    teamB: { name: 'B XI' },
    ...partial,
  } as never;
}

async function seedMatches() {
  await db.matches.bulkPut([
    match({ id: 'own-a', userId: A }),
    match({ id: 'own-b', userId: B }),
    match({ id: 'guest', userId: undefined }),
    match({ id: 'shared-to-a', userId: B, scorerUids: [A] }),
    match({ id: 'shared-to-b', userId: A, scorerUids: [B] }),
    match({ id: 'live-b', userId: B, status: 'ONGOING' }),
    match({ id: 'live-a', userId: A, status: 'ONGOING' }),
  ]);
}

beforeEach(async () => {
  await db.matches.clear();
  await db.teams.clear();
  await db.tournaments.clear();
  await db.grounds.clear();
  await db.user_profile.clear();
  resetLocalOwnerScope();
});

afterEach(() => {
  resetLocalOwnerScope();
});

describe('isVisibleToOwner predicate', () => {
  it('covers the full matrix', () => {
    expect(isVisibleToOwner({ userId: A }, A)).toBe(true);
    expect(isVisibleToOwner({ userId: B }, A)).toBe(false);
    expect(isVisibleToOwner({}, A)).toBe(true);
    expect(isVisibleToOwner({ userId: null }, A)).toBe(true);
    expect(isVisibleToOwner({ userId: B, scorerUids: [A] }, A)).toBe(true);
    expect(isVisibleToOwner({ userId: B, scorerUids: [B] }, A)).toBe(false);
    expect(isVisibleToOwner({ userId: B }, null)).toBe(true);
  });
});

describe('match lists under a scope', () => {
  it('signed in as A: own + guest + co-scored visible, B-only hidden', async () => {
    await seedMatches();
    setLocalOwnerUid(A);
    const ids = (await MatchRepository.getAllMatches()).map((m) => m.id).sort();
    expect(ids).toEqual(['guest', 'live-a', 'own-a', 'shared-to-a', 'shared-to-b']);
    const summaryIds = (await MatchRepository.getMatchSummaries()).map((m) => m.id).sort();
    expect(summaryIds).toEqual(ids);
    const ongoing = (await MatchRepository.getOngoingMatches()).map((m) => m.id);
    expect(ongoing).toEqual(['live-a']);
    const completed = (await MatchRepository.getCompletedMatches()).map((m) => m.id).sort();
    expect(completed).toEqual(['guest', 'own-a', 'shared-to-a', 'shared-to-b']);
  });

  it('signed out: the whole pool is listed again', async () => {
    await seedMatches();
    setLocalOwnerUid(null);
    expect(await MatchRepository.getAllMatches()).toHaveLength(7);
  });

  it('by-id access stays unscoped (deep links, sharing)', async () => {
    await seedMatches();
    setLocalOwnerUid(A);
    expect((await MatchRepository.getMatch('own-b'))?.id).toBe('own-b');
  });
});

describe('teams, tournaments, grounds under a scope', () => {
  it('other-account records are hidden, own + guest visible', async () => {
    await db.teams.bulkPut([
      { id: 't-a', userId: A, name: 'Team A', captain: '', manager: '', players: [], createdAt: '2026-12-01' } as never,
      { id: 't-b', userId: B, name: 'Team B', captain: '', manager: '', players: [], createdAt: '2026-12-02' } as never,
      { id: 't-g', name: 'Guest Team', captain: '', manager: '', players: [], createdAt: '2026-12-03' } as never,
    ]);
    await db.tournaments.bulkPut([
      { id: 'tr-a', userId: A, createdAt: '2026-12-01', fixtures: [] } as never,
      { id: 'tr-b', userId: B, createdAt: '2026-12-02', fixtures: [] } as never,
    ]);
    await db.grounds.bulkPut([
      { id: 'g-a', userId: A, name: 'Alpha Field', updatedAt: '2026-12-01' } as never,
      { id: 'g-b', userId: B, name: 'Beta Field', updatedAt: '2026-12-02' } as never,
    ]);
    setLocalOwnerUid(A);
    expect((await FeatureHubRepository.loadTeams()).map((t) => t.id).sort()).toEqual(['t-a', 't-g']);
    expect((await FeatureHubRepository.loadTournaments()).map((t) => t.id)).toEqual(['tr-a']);
    expect((await GroundRepository.getAllGrounds()).map((g) => g.id)).toEqual(['g-a']);
  });
});

describe('profile-record fallback (before AuthContext runs)', () => {
  it('resolves the uid of the persisted signed-in profile', async () => {
    await db.user_profile.put({
      id: 'current', uid: A, name: 'A', email: '', isLoggedIn: true,
    } as never);
    expect(await resolveLocalOwnerUid()).toBe(A);
    await seedMatches();
    const ids = (await MatchRepository.getAllMatches()).map((m) => m.id).sort();
    expect(ids).toEqual(['guest', 'live-a', 'own-a', 'shared-to-a', 'shared-to-b']);
  });

  it('a signed-out profile record leaves lists unscoped', async () => {
    await db.user_profile.put({
      id: 'current', uid: A, name: 'A', email: '', isLoggedIn: false,
    } as never);
    expect(await resolveLocalOwnerUid()).toBeNull();
  });
});
