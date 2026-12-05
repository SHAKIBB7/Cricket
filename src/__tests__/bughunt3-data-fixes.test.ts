/**
 * Bug Hunt 3 (2026-11-28) — DATA & SYNC fixes, part 1.
 *
 *  - D3-1 (HIGH): a failed SyncEngine chunk load must never make
 *    a repository save/delete throw after the Dexie write
 *    committed, must never lose the queue operation silently
 *    (the failure lands in the P3-M4 'sync_queue_error' durable
 *    record), and deleteMatch must still unpublish the live doc.
 *    The loader is mocked to reject, exactly the hunter's probe.
 *  - D3-2: conflict-branch dropping covers ALL entity types on
 *    the file-import path and ALL types on the Drive path.
 *  - D3-3: the cross-account restore check covers ALL entity
 *    types on both restore paths.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { db } from '../infrastructure/database/dexie-db';
import { MatchRepository } from '../infrastructure/storage/MatchRepository';
import { GroundRepository } from '../infrastructure/storage/GroundRepository';
import { FeatureHubRepository } from '../infrastructure/storage/FeatureHubRepository';
import { StorageManagerService } from '../infrastructure/storage/StorageManagerService';
import { GoogleDriveService } from '../infrastructure/storage/GoogleDriveService';

// ── Controllable SyncEngine loader ────────────────────────────
const loaderState = vi.hoisted(() => ({
  mode: 'reject' as 'reject' | 'ok',
  queueResult: true,
  queueCalls: [] as Array<{ op: string; entityId?: string }>,
  failureCalls: [] as Array<{ op: string; entityId?: string }>,
}));

vi.mock('../infrastructure/sync/loadSyncEngine', () => ({
  loadSyncEngine: vi.fn(async () => {
    if (loaderState.mode === 'reject') {
      throw new Error('chunk load failed');
    }
    return {
      queueMutation: vi.fn(async (op: string, _payload: unknown, entityId?: string) => {
        loaderState.queueCalls.push({ op, entityId });
        return loaderState.queueResult;
      }),
      recordQueueFailure: vi.fn(async (entityId: string | undefined, op: string) => {
        loaderState.failureCalls.push({ op, entityId });
      }),
    };
  }),
  loadSyncEngineModule: vi.fn(async () => {
    throw new Error('chunk load failed');
  }),
}));

// ── Live unpublish spy (deleteMatch's D-H3 side effect) ───────
const liveMock = vi.hoisted(() => ({
  unpublish: vi.fn(async (_id: string) => {}),
  clearFlags: vi.fn((_id: string) => {}),
}));

vi.mock('../infrastructure/live/LivePublishService', () => ({
  unpublishLiveMatch: liveMock.unpublish,
}));

vi.mock('../infrastructure/live/liveBroadcastFlag', () => ({
  clearLiveBroadcastFlagsForMatch: liveMock.clearFlags,
}));

const T = '2026-11-28T00:00:00.000Z';

function makeMatch(id: string): any {
  return {
    id,
    teamA: 'Alpha',
    teamB: 'Beta',
    status: 'ONGOING',
    createdAt: T,
    updatedAt: T,
  };
}

async function flushAsync() {
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
}

beforeEach(async () => {
  loaderState.mode = 'reject';
  loaderState.queueResult = true;
  loaderState.queueCalls = [];
  loaderState.failureCalls = [];
  liveMock.unpublish.mockClear();
  liveMock.clearFlags.mockClear();
  await db.matches.clear();
  await db.match_events.clear();
  await db.teams.clear();
  await db.tournaments.clear();
  await db.grounds.clear();
  await db.sync_queue.clear();
  await db.app_metadata.clear();
});

describe('D3-1 — failed SyncEngine chunk load never breaks a committed write', () => {
  it('saveMatch resolves, the match is stored, and the failure is recorded durably', async () => {
    await expect(MatchRepository.saveMatch(makeMatch('m-save'))).resolves.toBeUndefined();

    expect(await db.matches.get('m-save')).toBeTruthy();
    const record = await db.app_metadata.get('sync_queue_error');
    expect(record?.value).toMatchObject({
      entityId: 'm-save',
      operationType: 'UPSERT_MATCH',
    });
    expect(String(record?.value?.error)).toContain('chunk load failed');
  });

  it('saveMatchWithEvents resolves and records the failure', async () => {
    await expect(
      MatchRepository.saveMatchWithEvents(makeMatch('m-events'), [], 0),
    ).resolves.toBeUndefined();
    expect(await db.matches.get('m-events')).toBeTruthy();
    const record = await db.app_metadata.get('sync_queue_error');
    expect(record?.value).toMatchObject({ operationType: 'UPSERT_MATCH' });
  });

  it('deleteMatch resolves, deletes locally, records the failure AND still unpublishes live', async () => {
    await db.matches.put(makeMatch('m-del'));

    await expect(MatchRepository.deleteMatch('m-del')).resolves.toBeUndefined();
    await flushAsync();

    expect(await db.matches.get('m-del')).toBeUndefined();
    const record = await db.app_metadata.get('sync_queue_error');
    expect(record?.value).toMatchObject({
      entityId: 'm-del',
      operationType: 'DELETE_MATCH',
    });
    // The D-H3 unpublish must run even though queueing failed —
    // otherwise the deleted match resurrects on the next pull.
    expect(liveMock.unpublish).toHaveBeenCalledWith('m-del');
  });

  it('deleteMatches bulk loop completes for every id despite the loader failing', async () => {
    await db.matches.put(makeMatch('m-a'));
    await db.matches.put(makeMatch('m-b'));

    await expect(MatchRepository.deleteMatches(['m-a', 'm-b'])).resolves.toBeUndefined();
    await flushAsync();

    expect(await db.matches.count()).toBe(0);
    expect(liveMock.unpublish).toHaveBeenCalledWith('m-a');
    expect(liveMock.unpublish).toHaveBeenCalledWith('m-b');
  });

  it('saveGround / saveTeam / saveTeams / deleteTeam resolve and record failures', async () => {
    await expect(
      GroundRepository.saveGround({ name: 'Eden Gardens', latitude: 22.56, longitude: 88.34 }),
    ).resolves.toBeTruthy();
    expect(await db.grounds.count()).toBe(1);
    let record = await db.app_metadata.get('sync_queue_error');
    expect(record?.value).toMatchObject({ operationType: 'UPSERT_GROUND' });

    const team: any = { id: 't-1', name: 'XI', captain: '', manager: '', players: [], createdAt: T, updatedAt: T };
    await expect(FeatureHubRepository.saveTeam({ ...team })).resolves.toBeUndefined();
    await expect(
      FeatureHubRepository.saveTeams([
        { ...team, id: 't-2' },
        { ...team, id: 't-3' },
      ]),
    ).resolves.toBeUndefined();
    expect(await db.teams.count()).toBe(3);
    record = await db.app_metadata.get('sync_queue_error');
    expect(record?.value).toMatchObject({ operationType: 'UPSERT_TEAM' });

    await expect(FeatureHubRepository.deleteTeam('t-1')).resolves.toBeUndefined();
    record = await db.app_metadata.get('sync_queue_error');
    expect(record?.value).toMatchObject({ operationType: 'DELETE_TEAM' });
  });

  it('when the engine loads, queueMutation runs and a false result routes to recordQueueFailure', async () => {
    loaderState.mode = 'ok';
    loaderState.queueResult = false;

    await MatchRepository.saveMatch(makeMatch('m-ok-false'));

    expect(loaderState.queueCalls).toEqual([{ op: 'UPSERT_MATCH', entityId: 'm-ok-false' }]);
    expect(loaderState.failureCalls).toEqual([{ op: 'UPSERT_MATCH', entityId: 'm-ok-false' }]);
    // The engine path handled it — no direct fallback record.
    expect(await db.app_metadata.get('sync_queue_error')).toBeUndefined();
  });

  it('when the engine loads and queueing succeeds, nothing is recorded as failed', async () => {
    loaderState.mode = 'ok';
    loaderState.queueResult = true;

    await MatchRepository.saveMatch(makeMatch('m-ok-true'));

    expect(loaderState.queueCalls).toEqual([{ op: 'UPSERT_MATCH', entityId: 'm-ok-true' }]);
    expect(loaderState.failureCalls).toEqual([]);
    expect(await db.app_metadata.get('sync_queue_error')).toBeUndefined();
  });
});

// ─── D3-2 / D3-3 — restore paths ─────────────────────────────

function branchyBackup() {
  return {
    app: 'Cric Scorer Pro',
    version: '2.5.0',
    exportedAt: T,
    matches: [
      { id: 'm-ok', teamA: 'A', teamB: 'B', status: 'COMPLETED', createdAt: T, updatedAt: T },
      { id: 'm-ok_local_conflict_111', teamA: 'A', teamB: 'B', status: 'COMPLETED', syncStatus: 'CONFLICT', createdAt: T, updatedAt: T },
    ],
    // Wave Y1 (audit #24) fixture note: e-ok carries the real
    // DomainEvent shape (type + payload) — the file import's
    // parse-time validation now drops events without them (no
    // real export produced the shorthand form). Bug Hunt 6
    // BH6-45: version + timestamp added for the same reason —
    // both are required finite numbers under the BH6-45 guard.
    // e-branch is dropped with its conflict-branch match
    // either way.
    matchEvents: [
      { eventId: 'e-ok', matchId: 'm-ok', version: 1, timestamp: 1767225600000, type: 'BALL_SCORED', payload: {} },
      { eventId: 'e-branch', matchId: 'm-ok_local_conflict_111', version: 1, timestamp: 1767225600000, type: 'BALL_SCORED', payload: {} },
    ],
    teams: [
      { id: 't-ok', name: 'Team OK', players: [], createdAt: T, updatedAt: T },
      { id: 't-ok_local_conflict_222', name: 'Team OK (Local Conflict)', players: [], syncStatus: 'CONFLICT', createdAt: T, updatedAt: T },
    ],
    tournaments: [
      { id: 'tr-ok', name: 'Cup', teams: [], createdAt: T, updatedAt: T },
      { id: 'tr-ok_local_conflict_333', name: 'Cup (Local Conflict)', teams: [], syncStatus: 'CONFLICT', createdAt: T, updatedAt: T },
    ],
    grounds: [
      { id: 'g-ok', name: 'Eden', createdAt: T, updatedAt: T },
      { id: 'g-ok_local_conflict_444', name: 'Eden (Local Conflict)', syncStatus: 'CONFLICT', createdAt: T, updatedAt: T },
    ],
  };
}

describe('D3-2 — conflict branches are dropped for every entity type, both restore paths', () => {
  it('file replace import drops team/tournament/ground branches as well as match branches', async () => {
    const result = await StorageManagerService.importDatabase(
      JSON.stringify(branchyBackup()),
      'replace',
    );

    expect(result.success).toBe(true);
    // All four branch records (one per type) are counted as
    // dropped. (Bug Hunt 6 BH6-44: every dropped record counts
    // exactly once — guard failures via the guard, conflict
    // drops via the conflict filter's delta, and the branch's
    // event counts too, so the true total here is 5.)
    expect(result.dropped).toBeGreaterThanOrEqual(4);
    expect((await db.matches.toArray()).map((m: any) => m.id)).toEqual(['m-ok']);
    expect((await db.teams.toArray()).map((t: any) => t.id)).toEqual(['t-ok']);
    expect((await db.tournaments.toArray()).map((t: any) => t.id)).toEqual(['tr-ok']);
    expect((await db.grounds.toArray()).map((g: any) => g.id)).toEqual(['g-ok']);
    expect((await db.match_events.toArray()).map((e: any) => e.eventId)).toEqual(['e-ok']);

    const queuedEntityIds = (await db.sync_queue.toArray()).map((op: any) => op.entityId);
    expect(queuedEntityIds.some((id: string) => id?.includes('_local_conflict_'))).toBe(false);
  });

  it('Drive restore drops branches of every type (and their events)', async () => {
    const summary = await GoogleDriveService.restoreToIndexedDb(branchyBackup(), {
      mode: 'replace',
    });

    expect(summary.matchesCount).toBe(1);
    expect(summary.teamsCount).toBe(1);
    expect(summary.tournamentsCount).toBe(1);
    expect(summary.groundsCount).toBe(1);
    expect(summary.matchEventsCount).toBe(1);
    expect((await db.teams.toArray()).map((t: any) => t.id)).toEqual(['t-ok']);
    expect((await db.tournaments.toArray()).map((t: any) => t.id)).toEqual(['tr-ok']);
    expect((await db.grounds.toArray()).map((g: any) => g.id)).toEqual(['g-ok']);
  });
});

describe('D3-3 — cross-account restore check covers every entity type, both paths', () => {
  it('file import rejects a backup whose TEAM belongs to another account (no matches at all)', async () => {
    const backup = {
      app: 'Cric Scorer Pro',
      version: '2.5.0',
      exportedAt: T,
      matches: [],
      matchEvents: [],
      teams: [{ id: 't-foreign', name: 'Foreign XI', players: [], userId: 'user-a', createdAt: T, updatedAt: T }],
      tournaments: [],
      grounds: [],
    };
    const result = await StorageManagerService.importDatabase(
      JSON.stringify(backup),
      'replace',
      'user-b',
    );
    expect(result.success).toBe(false);
    expect(result.error).toContain('different user');
    expect(await db.teams.count()).toBe(0);
  });

  it('file import rejects a backup whose GROUND belongs to another account', async () => {
    const backup = {
      app: 'Cric Scorer Pro',
      version: '2.5.0',
      exportedAt: T,
      matches: [],
      matchEvents: [],
      teams: [],
      tournaments: [],
      grounds: [{ id: 'g-foreign', name: 'Foreign Ground', user_id: 'user-a', createdAt: T, updatedAt: T }],
    };
    const result = await StorageManagerService.importDatabase(
      JSON.stringify(backup),
      'replace',
      'user-b',
    );
    expect(result.success).toBe(false);
    expect(await db.grounds.count()).toBe(0);
  });

  it('file import still accepts records stamped with the SAME uid', async () => {
    const backup = {
      app: 'Cric Scorer Pro',
      version: '2.5.0',
      exportedAt: T,
      matches: [],
      matchEvents: [],
      teams: [{ id: 't-mine', name: 'My XI', players: [], userId: 'user-b', createdAt: T, updatedAt: T }],
      tournaments: [],
      grounds: [],
    };
    const result = await StorageManagerService.importDatabase(
      JSON.stringify(backup),
      'replace',
      'user-b',
    );
    expect(result.success).toBe(true);
    expect(await db.teams.count()).toBe(1);
  });

  it('Drive restore rejects a backup whose TOURNAMENT belongs to another account', async () => {
    const payload = {
      app: 'Cric Scorer Pro',
      schemaVersion: 3,
      userUid: null,
      matches: [],
      matchEvents: [],
      teams: [],
      tournaments: [{ id: 'tr-foreign', name: 'Foreign Cup', teams: [], userId: 'user-a', createdAt: T, updatedAt: T }],
      grounds: [],
    };
    await expect(
      GoogleDriveService.restoreToIndexedDb(payload, { mode: 'replace', expectedUserUid: 'user-b' }),
    ).rejects.toThrow(/different user/);
    expect(await db.tournaments.count()).toBe(0);
  });

  it('Drive restore rejects a backup whose GROUND belongs to another account', async () => {
    const payload = {
      app: 'Cric Scorer Pro',
      schemaVersion: 3,
      userUid: null,
      matches: [],
      matchEvents: [],
      teams: [],
      tournaments: [],
      grounds: [{ id: 'g-foreign', name: 'Foreign Ground', userId: 'user-a', createdAt: T, updatedAt: T }],
    };
    await expect(
      GoogleDriveService.restoreToIndexedDb(payload, { mode: 'replace', expectedUserUid: 'user-b' }),
    ).rejects.toThrow(/different user/);
    expect(await db.grounds.count()).toBe(0);
  });
});
