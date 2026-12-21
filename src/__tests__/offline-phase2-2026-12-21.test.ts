/**
 * Offline Phase 2 (2026-12-21) regression pins.
 * Gaps proven by the write-path audit:
 * 1. Non-atomic Dexie write → outbox enqueue window left PENDING
 *    records with no op (stranded) and deletes with no trace
 *    (resurrected on pull). reconcileOrphanedWrites re-queues both.
 * 2. Offline profile photo edit (PENDING) was overwritten by the
 *    cloud photo on the next sign-in sync — silent loss.
 * 3. Storage low-space warning ignored proportion (95% full on a
 *    small-quota device never warned).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { db } from '../infrastructure/database/dexie-db';
import { SyncEngine } from '../infrastructure/sync/SyncEngine';
import { UserProfileService } from '../infrastructure/auth/UserProfileService';
import { FeatureHubRepository } from '../infrastructure/storage/FeatureHubRepository';
import { StorageManagerService } from '../infrastructure/storage/StorageManagerService';

const firestoreWrites: any[] = [];
let cloudProfile: Record<string, any> | null = null;
let firestoreFails = false;

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    doc: vi.fn((...args: any[]) => ({ __mockDocRef: args.join('/') })),
    getDoc: vi.fn(async () => {
      if (firestoreFails) throw new Error('offline');
      return {
        exists: () => cloudProfile !== null,
        data: () => cloudProfile ?? {},
      };
    }),
    setDoc: vi.fn(async (...args: any[]) => {
      if (firestoreFails) throw new Error('offline');
      firestoreWrites.push(args);
    }),
  };
});

vi.mock('../infrastructure/auth/firebase', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    firestore: { isMockFirestore: true },
    checkFirebaseConfigured: vi.fn().mockReturnValue(true),
    isFirebaseConfigured: true,
  };
});

beforeEach(async () => {
  SyncEngine.stop();
  firestoreWrites.length = 0;
  cloudProfile = null;
  firestoreFails = false;
  await Promise.all([
    db.matches.clear(),
    db.teams.clear(),
    db.tournaments.clear(),
    db.grounds.clear(),
    db.sync_queue.clear(),
    db.app_metadata.clear(),
    db.user_profile.clear(),
  ]);
});

afterEach(() => {
  SyncEngine.stop();
  vi.unstubAllGlobals();
  // No restoreAllMocks: it would strip the hoisted firestore
  // mock implementations for later tests in this file.
});

describe('Offline Phase 2: orphan reconciliation', () => {
  it('re-queues a PENDING record with no outbox op (stranded write)', async () => {
    await db.teams.put({
      id: 'team_orphan',
      name: 'Orphans',
      captain: '',
      manager: '',
      players: [],
      createdAt: '2026-12-21T00:00:00.000Z',
      syncStatus: 'PENDING',
    } as any);

    const requeued = await SyncEngine.reconcileOrphanedWrites();

    expect(requeued).toBe(1);
    const ops = await db.sync_queue.toArray();
    expect(ops).toHaveLength(1);
    expect(ops[0].operationType).toBe('UPSERT_TEAM');
    expect(ops[0].entityId).toBe('team_orphan');
    expect(ops[0].status).toBe('PENDING');
  });

  it('is a no-op when every PENDING record already has an op', async () => {
    await db.teams.put({
      id: 'team_covered',
      name: 'Covered',
      captain: '',
      manager: '',
      players: [],
      createdAt: '2026-12-21T00:00:00.000Z',
      syncStatus: 'PENDING',
    } as any);
    await SyncEngine.queueMutation('UPSERT_TEAM', { id: 'team_covered' }, 'team_covered');

    const requeued = await SyncEngine.reconcileOrphanedWrites();

    expect(requeued).toBe(0);
    expect(await db.sync_queue.count()).toBe(1);
  });

  it('re-queues an orphaned delete recorded in sync_queue_error and clears it', async () => {
    await db.app_metadata.put({
      key: 'sync_queue_error',
      value: {
        entityId: 'match_gone',
        operationType: 'DELETE_MATCH',
        error: 'chunk load failed',
        at: '2026-12-21T00:00:00.000Z',
      },
      updatedAt: '2026-12-21T00:00:00.000Z',
    });

    const requeued = await SyncEngine.reconcileOrphanedWrites();

    expect(requeued).toBe(1);
    const ops = await db.sync_queue.toArray();
    expect(ops).toHaveLength(1);
    expect(ops[0].operationType).toBe('DELETE_MATCH');
    expect(ops[0].entityId).toBe('match_gone');
    expect(await db.app_metadata.get('sync_queue_error')).toBeUndefined();
  });

  it('does not re-queue a delete for an entity that exists again locally', async () => {
    await db.teams.put({
      id: 'team_back',
      name: 'Back',
      captain: '',
      manager: '',
      players: [],
      createdAt: '2026-12-21T00:00:00.000Z',
      syncStatus: 'SYNCED',
    } as any);
    await db.app_metadata.put({
      key: 'sync_queue_error',
      value: { entityId: 'team_back', operationType: 'DELETE_TEAM', error: 'x', at: '2026-12-21T00:00:00.000Z' },
      updatedAt: '2026-12-21T00:00:00.000Z',
    });

    const requeued = await SyncEngine.reconcileOrphanedWrites();

    expect(requeued).toBe(0);
    expect(await db.sync_queue.count()).toBe(0);
  });
});

describe('Offline Phase 2: pending profile photo survives sign-in sync', () => {
  it('pushes the offline photo edit instead of overwriting it with the cloud photo', async () => {
    cloudProfile = {
      displayName: 'Taimur',
      email: 't@example.com',
      photoURL: 'https://example.com/old.png',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    await FeatureHubRepository.saveProfile({
      uid: 'uid_photo',
      name: 'Taimur',
      email: 't@example.com',
      photoUrl: 'https://example.com/new-offline.png',
      isLoggedIn: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      syncStatus: 'PENDING',
      pendingFields: ['photo'],
    });

    const before = await FeatureHubRepository.loadProfileByUid('uid_photo');
    expect(before?.pendingFields).toEqual(['photo']);
    expect(before?.photoUrl).toBe('https://example.com/new-offline.png');

    const profile = await UserProfileService.syncOrCreateUserProfile({
      uid: 'uid_photo',
      displayName: 'Taimur',
      email: 't@example.com',
      photoURL: 'https://example.com/old.png',
    });

    expect(profile.photoURL).toBe('https://example.com/new-offline.png');
    const payloads = firestoreWrites.map((w) => w[1]);
    expect(payloads.some((p) => p.photoURL === 'https://example.com/new-offline.png')).toBe(true);
    const local = await FeatureHubRepository.loadProfileByUid('uid_photo');
    expect(local?.photoUrl).toBe('https://example.com/new-offline.png');
    expect(local?.syncStatus).toBe('SYNCED');
  });

  it('a pending name-only edit never clears the cloud photo', async () => {
    cloudProfile = {
      displayName: 'Old Name',
      email: 't@example.com',
      photoURL: 'https://example.com/keep.png',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    await FeatureHubRepository.saveProfile({
      uid: 'uid_name',
      name: 'New Offline Name',
      email: 't@example.com',
      isLoggedIn: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      syncStatus: 'PENDING',
      pendingFields: ['name'],
    });

    const profile = await UserProfileService.syncOrCreateUserProfile({
      uid: 'uid_name',
      displayName: 'Old Name',
      email: 't@example.com',
      photoURL: 'https://example.com/keep.png',
    });

    expect(profile.displayName).toBe('New Offline Name');
    expect(profile.photoURL).toBe('https://example.com/keep.png');
    const payloads = firestoreWrites.map((w) => w[1]);
    expect(payloads.some((p) => 'photoURL' in p && p.photoURL === null)).toBe(false);
  });
});

describe('Offline Phase 2: storage warning by proportion', () => {
  it('warns at >=90% usage even when more than 20 MB remains', async () => {
    const quota = 1024 * 1024 * 1024; // 1 GB
    vi.stubGlobal('navigator', {
      storage: {
        estimate: async () => ({ usage: quota * 0.95, quota }),
        persisted: async () => false,
        persist: async () => false,
      },
      onLine: true,
    });
    vi.stubGlobal('window', globalThis);

    const estimate = await StorageManagerService.getStorageEstimate();

    expect(estimate.usagePercent).toBeGreaterThanOrEqual(90);
    expect(estimate.isLowSpace).toBe(true);
  });
});

describe('Offline Phase 2: profile edit local-first', () => {
  it('offline name edit saves PENDING locally instead of hanging/losing', async () => {
    firestoreFails = true;
    const result = await UserProfileService.updateDisplayName('uid_off', 'Offline Name');
    expect(result.syncStatus).toBe('PENDING');
    const local = await FeatureHubRepository.loadProfileByUid('uid_off');
    expect(local?.name).toBe('Offline Name');
    expect(local?.syncStatus).toBe('PENDING');
    expect(local?.pendingFields).toContain('name');
  });

  it('failed sign-in sync preserves a pending offline edit', async () => {
    await FeatureHubRepository.saveProfile({
      uid: 'uid_keep',
      name: 'Pending Name',
      email: 't@example.com',
      photoUrl: 'https://example.com/pending.png',
      isLoggedIn: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      syncStatus: 'PENDING',
      pendingFields: ['name', 'photo'],
    });
    firestoreFails = true;
    const profile = await UserProfileService.syncOrCreateUserProfile({
      uid: 'uid_keep',
      displayName: 'Provider Name',
      email: 't@example.com',
      photoURL: 'https://example.com/provider.png',
    });
    expect(profile.displayName).toBe('Pending Name');
    expect(profile.photoURL).toBe('https://example.com/pending.png');
    expect(profile.syncStatus).toBe('PENDING');
    const local = await FeatureHubRepository.loadProfileByUid('uid_keep');
    expect(local?.syncStatus).toBe('PENDING');
    expect(local?.pendingFields).toEqual(['name', 'photo']);
  });
});
