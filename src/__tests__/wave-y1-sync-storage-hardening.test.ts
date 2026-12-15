import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { db, SyncQueueRecord } from '../infrastructure/database/dexie-db';
import {
  SyncEngine,
  AuthenticatedSession,
  MAX_SYNC_OP_ATTEMPTS,
  MAX_AUTO_REVIVES_PER_WINDOW,
} from '../infrastructure/sync/SyncEngine';
import { StorageManagerService } from '../infrastructure/storage/StorageManagerService';
import {
  AccountDeletionService,
  AccountDeletionDeps,
} from '../infrastructure/auth/AccountDeletionService';

/**
 * Wave Y1 — sync & storage hardening (audit 2026-12-05 fix-all):
 *  #7  FAILED sync ops auto-revive under a capped budget, driven
 *      by the existing sync triggers (syncNow), with the manual
 *      Profile retry bypassing the budget.
 *  #6  Sync push defaults an unset isPublic flag to PRIVATE.
 *  #24 Backup import validates record contents structurally,
 *      caps file size, clamps future timestamps, strips
 *      embedded sharing fields; dropped counts are surfaced.
 *  #25 AccountDeletionService orchestration: order, the
 *      stop-before-Auth-deletion gate, requires-recent-login.
 */

const { firestoreStore, cursedDocIds } = vi.hoisted(() => ({
  firestoreStore: {} as Record<string, Record<string, any>>,
  cursedDocIds: new Set<string>(),
}));

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    getFirestore: vi.fn().mockReturnValue({ isMockFirestore: true }),
    collection: vi.fn((_db: any, name: string) => ({ type: 'collection', name })),
    doc: vi.fn((_db: any, collection: string, id: string) => ({ type: 'doc', collection, id })),
    where: vi.fn((field: string, op: string, val: any) => ({ field, op, val })),
    query: vi.fn((colRef: any, ...filters: any[]) => ({ type: 'query', colRef, filters })),
    setDoc: vi.fn(async (docRef: any, data: any, options: any) => {
      if (cursedDocIds.has(docRef.id)) {
        const err: any = new Error('Missing or insufficient permissions.');
        err.code = 'permission-denied';
        throw err;
      }
      const col = docRef.collection;
      if (!firestoreStore[col]) firestoreStore[col] = {};
      firestoreStore[col][docRef.id] =
        options?.merge && firestoreStore[col][docRef.id]
          ? { ...firestoreStore[col][docRef.id], ...data }
          : { ...data };
    }),
    getDoc: vi.fn(async (docRef: any) => {
      const data = firestoreStore[docRef.collection]?.[docRef.id];
      return { exists: () => !!data, data: () => data, id: docRef.id };
    }),
    getDocs: vi.fn(async (queryOrCol: any) => {
      let colName = '';
      const constraints: { field: string; op: string; val: any }[] = [];
      if (queryOrCol.type === 'query') {
        colName = queryOrCol.colRef.name;
        for (const f of queryOrCol.filters) {
          if (f.field && f.val !== undefined) constraints.push(f);
        }
      } else if (queryOrCol.type === 'collection') {
        colName = queryOrCol.name;
      }
      const all = Object.values(firestoreStore[colName] || {});
      // Phase B3 fake repair: apply EVERY equality constraint
      // (the old fake kept only the LAST filter — the pull's
      // cursor-window second where would have hijacked it and
      // silently returned ~nothing). Range constraints
      // (>=, >, ...) are deliberately ignored: a superset-
      // returning transport, like the wave-r2/y2 fakes; the
      // strict offline-phase-b3 suite proves real filtering.
      const matched = all.filter((d: any) =>
        constraints.every((f) => {
          if (f.op === '==') return d[f.field] === f.val;
          if (f.op === 'array-contains') {
            return Array.isArray(d[f.field]) && d[f.field].includes(f.val);
          }
          return true;
        }),
      );
      return {
        docs: matched.map((d: any) => ({ id: d.id, data: () => d })),
        size: matched.length,
        empty: matched.length === 0,
      };
    }),
    deleteDoc: vi.fn(async (docRef: any) => {
      if (firestoreStore[docRef.collection]) delete firestoreStore[docRef.collection][docRef.id];
    }),
  };
});

vi.mock('../infrastructure/auth/firebase', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    firestore: { isMockFirestore: true },
    auth: { currentUser: { uid: 'user_y1' } },
    getFirebaseDb: vi.fn().mockReturnValue({ isMockDb: true }),
    checkFirebaseConfigured: vi.fn().mockReturnValue(true),
    isFirebaseConfigured: true,
    getFirebaseConfigDiagnostics: vi.fn().mockReturnValue({ isConfigured: true, missingVariables: [] }),
  };
});

const session: AuthenticatedSession = { provider: 'firebase', uid: 'user_y1', token: 'mock-token' };

const HOUR = 60 * 60 * 1000;
const isoAgo = (ms: number) => new Date(Date.now() - ms).toISOString();

function failedOp(partial: Partial<SyncQueueRecord> & Pick<SyncQueueRecord, 'clientOpId' | 'payload'>): SyncQueueRecord {
  return {
    operationType: 'UPSERT_MATCH',
    entityId: (partial.payload as { id?: string })?.id,
    status: 'FAILED',
    retryCount: MAX_SYNC_OP_ATTEMPTS,
    errorMessage: 'Missing or insufficient permissions.',
    createdAt: isoAgo(3 * HOUR),
    lastAttemptAt: isoAgo(2 * HOUR),
    ...partial,
  };
}

const matchPayload = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  // Real match payloads carry their owner's uid; without it a
  // permission-denied park is (2026-12-15) held calm instead of
  // auto-revived — see sync-permission-denied-park.test.ts.
  userId: 'user_y1',
  teamA: 'Y1 Tigers',
  teamB: 'Y1 Lions',
  tossWinner: 'Y1 Tigers',
  tossDecision: 'BAT',
  totalOvers: 20,
  status: 'ONGOING',
  currentInnings: 1,
  createdAt: isoAgo(4 * HOUR),
  updatedAt: isoAgo(3 * HOUR),
  ...extra,
});

describe('Wave Y1 #7 — FAILED op auto-revive', () => {
  beforeEach(async () => {
    SyncEngine.stop();
    for (const key of Object.keys(firestoreStore)) delete firestoreStore[key];
    cursedDocIds.clear();
    await db.sync_queue.clear();
    await db.matches.clear();
    await db.match_events.clear();
    vi.spyOn(SyncEngine, 'getAuthenticatedSession').mockResolvedValue(session);
    vi.spyOn(SyncEngine, 'checkServerReachability').mockResolvedValue(true);
    vi.stubGlobal('navigator', { onLine: true });
  });

  afterEach(() => {
    SyncEngine.stop();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('an eligible parked op is revived by syncNow and drains', async () => {
    await db.sync_queue.put(
      failedOp({ clientOpId: 'op_parked_old', payload: matchPayload('match_revived') }),
    );

    await SyncEngine.syncNow();

    expect(await db.sync_queue.get('op_parked_old')).toBeUndefined();
    expect(firestoreStore['matches']?.['match_revived']?.teamA).toBe('Y1 Tigers');
  });

  it('a freshly failed op (< 30 min since last attempt) is NOT auto-revived', async () => {
    await db.sync_queue.put(
      failedOp({
        clientOpId: 'op_parked_fresh',
        payload: matchPayload('match_fresh'),
        lastAttemptAt: isoAgo(10 * 60 * 1000),
      }),
    );

    await SyncEngine.syncNow();

    const op = await db.sync_queue.get('op_parked_fresh');
    expect(op?.status).toBe('FAILED');
    expect(firestoreStore['matches']?.['match_fresh']).toBeUndefined();
  });

  it('an op that exhausted its 24 h auto-revive budget is NOT revived again', async () => {
    const stamps = Array.from({ length: MAX_AUTO_REVIVES_PER_WINDOW }, (_, i) =>
      isoAgo((i + 1) * HOUR),
    );
    await db.sync_queue.put(
      failedOp({
        clientOpId: 'op_budget_spent',
        payload: matchPayload('match_budget'),
        autoReviveAts: stamps,
      }),
    );

    await SyncEngine.syncNow();

    const op = await db.sync_queue.get('op_budget_spent');
    expect(op?.status).toBe('FAILED');
    expect(op?.retryCount).toBe(MAX_SYNC_OP_ATTEMPTS);
    expect(firestoreStore['matches']?.['match_budget']).toBeUndefined();
  });

  it('revivals older than the 24 h window no longer count against the budget', async () => {
    const stamps = Array.from({ length: MAX_AUTO_REVIVES_PER_WINDOW }, (_, i) =>
      isoAgo((30 + i) * HOUR),
    );
    await db.sync_queue.put(
      failedOp({
        clientOpId: 'op_window_rolled',
        payload: matchPayload('match_rolled'),
        autoReviveAts: stamps,
      }),
    );

    await SyncEngine.syncNow();

    expect(await db.sync_queue.get('op_window_rolled')).toBeUndefined();
    expect(firestoreStore['matches']?.['match_rolled']).toBeTruthy();
  });

  it("another user's parked op is not revived under this session", async () => {
    await db.sync_queue.put(
      failedOp({
        clientOpId: 'op_foreign',
        payload: matchPayload('match_foreign', { userId: 'someone_else' }),
        userId: 'someone_else',
      }),
    );

    await SyncEngine.syncNow();

    expect((await db.sync_queue.get('op_foreign'))?.status).toBe('FAILED');
  });

  it('manual retryFailed bypasses the budget and resets the window', async () => {
    const stamps = Array.from({ length: MAX_AUTO_REVIVES_PER_WINDOW }, (_, i) =>
      isoAgo((i + 1) * HOUR),
    );
    await db.sync_queue.put(
      failedOp({
        clientOpId: 'op_manual',
        payload: matchPayload('match_manual'),
        autoReviveAts: stamps,
        lastAttemptAt: isoAgo(5 * 60 * 1000), // also too fresh for auto-revive
      }),
    );

    await SyncEngine.retryFailed();

    const op = await db.sync_queue.get('op_manual');
    // retryFailed flips it to PENDING immediately (a sync is
    // scheduled, not awaited) with the budget window cleared.
    expect(op?.status).toBe('PENDING');
    expect(op?.retryCount).toBe(0);
    expect(op?.autoReviveAts).toEqual([]);
  });
});

describe('Wave Y1 #6 — sync push defaults to private', () => {
  beforeEach(async () => {
    SyncEngine.stop();
    for (const key of Object.keys(firestoreStore)) delete firestoreStore[key];
    cursedDocIds.clear();
    await db.sync_queue.clear();
    await db.matches.clear();
    await db.match_events.clear();
    vi.spyOn(SyncEngine, 'getAuthenticatedSession').mockResolvedValue(session);
    vi.spyOn(SyncEngine, 'checkServerReachability').mockResolvedValue(true);
    vi.stubGlobal('navigator', { onLine: true });
  });

  afterEach(() => {
    SyncEngine.stop();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  async function pushMatch(payload: Record<string, unknown>) {
    await db.sync_queue.put({
      clientOpId: `op_${payload.id}`,
      operationType: 'UPSERT_MATCH',
      entityId: payload.id as string,
      payload,
      status: 'PENDING',
      retryCount: 0,
      createdAt: isoAgo(HOUR),
    });
    await SyncEngine.syncNow();
    return firestoreStore['matches']?.[payload.id as string];
  }

  it('a record with NO isPublic flag is pushed as private', async () => {
    const written = await pushMatch(matchPayload('match_unset_flag'));
    expect(written?.isPublic).toBe(false);
  });

  it('an explicit isPublic: true is preserved', async () => {
    const written = await pushMatch(matchPayload('match_public', { isPublic: true }));
    expect(written?.isPublic).toBe(true);
  });

  it('an explicit isPublic: false stays false', async () => {
    const written = await pushMatch(matchPayload('match_private', { isPublic: false }));
    expect(written?.isPublic).toBe(false);
  });
});

// ─── #24 — backup import hardening ───────────────────────────

const T_OLD = '2026-01-01T10:00:00.000Z';

function backupJson(overrides: Record<string, unknown>): string {
  return JSON.stringify({
    app: 'Cric Scorer Pro',
    version: '2.5.0',
    exportedAt: T_OLD,
    matches: [],
    matchEvents: [],
    teams: [],
    tournaments: [],
    grounds: [],
    ...overrides,
  });
}

describe('Wave Y1 #24 — backup import hardening', () => {
  beforeEach(async () => {
    await Promise.all([
      db.matches.clear(),
      db.match_events.clear(),
      db.teams.clear(),
      db.tournaments.clear(),
      db.grounds.clear(),
      db.sync_queue.clear(),
    ]);
  });

  it('drops records whose core fields have the wrong types, keeps valid ones', async () => {
    const json = backupJson({
      matches: [
        { id: 'ok', teamA: 'A', teamB: 'B', totalOvers: 20, updatedAt: T_OLD },
        { id: 'bad-overs', teamA: 'A', teamB: 'B', totalOvers: 'twenty', updatedAt: T_OLD },
        { id: 'bad-innings', teamA: 'A', teamB: 'B', firstInnings: 'not-an-object', updatedAt: T_OLD },
      ],
      // Bug Hunt 6 BH6-45 fixture note: every event now carries
      // a timestamp too — version AND timestamp are required
      // finite numbers under the BH6-45 guard (every real
      // DomainEvent carries both). The three invalid events are
      // still dropped for their own reasons (type / payload).
      matchEvents: [
        { eventId: 'ev-ok', matchId: 'ok', version: 1, timestamp: 1767225600000, type: 'BALL_SCORED', payload: { runs: 1 } },
        { eventId: 'ev-bad-type', matchId: 'ok', version: 2, timestamp: 1767225600000, type: 'BALL', payload: {} },
        { eventId: 'ev-bad-payload', matchId: 'ok', version: 3, timestamp: 1767225600000, type: 'BALL_SCORED', payload: 'runs' },
        { eventId: 'ev-no-payload', matchId: 'ok', version: 4, timestamp: 1767225600000, type: 'BALL_SCORED' },
      ],
      teams: [{ id: 'bad-players', name: 'XI', players: 'not-an-array', updatedAt: T_OLD }],
      tournaments: [
        { id: 'bad-teams', name: 'Cup', teams: ['A', 42], updatedAt: T_OLD },
        { id: 'ok-cup', name: 'Cup', teams: ['A', 'B'], fixtures: [], updatedAt: T_OLD },
      ],
      grounds: [{ id: 'bad-coords', name: 'Eden', latitude: 'north', updatedAt: T_OLD }],
    });

    const peek = StorageManagerService.peekBackupEnvelope(json);
    expect(peek.ok).toBe(true);
    expect(peek.counts).toMatchObject({ matches: 1, matchEvents: 1, teams: 0, tournaments: 1, grounds: 0 });
    expect(peek.dropped).toBe(8);

    const result = await StorageManagerService.importDatabase(json, 'replace');
    expect(result.success).toBe(true);
    expect(result.dropped).toBe(8);
    expect(await db.matches.get('ok')).toBeTruthy();
    expect(await db.matches.get('bad-overs')).toBeUndefined();
    expect((await db.match_events.toArray()).map((e) => e.eventId)).toEqual(['ev-ok']);
    expect(await db.tournaments.get('ok-cup')).toBeTruthy();
  });

  it('rejects a backup over the 25 MB cap at parse entry', async () => {
    const huge = backupJson({
      matches: [{ id: 'm', teamA: 'A', teamB: 'B', updatedAt: T_OLD, pad: 'x'.repeat(26 * 1024 * 1024) }],
    });
    const peek = StorageManagerService.peekBackupEnvelope(huge);
    expect(peek.ok).toBe(false);
    expect(peek.error).toContain('too large');
    const result = await StorageManagerService.importDatabase(huge);
    expect(result.success).toBe(false);
    expect(result.error).toContain('too large');
  });

  it('future-dated backup timestamps are clamped to the import instant', async () => {
    // Without the clamp, a year-3000 updatedAt would win EVERY
    // future merge forever. Clamped to the import instant, the
    // imported copy is exactly as new as the import — and any
    // local edit after the import outranks it from then on.
    const future = new Date(Date.now() + 365 * 24 * HOUR).toISOString();
    const json = backupJson({
      matches: [{ id: 'm1', teamA: 'A', teamB: 'B', winner: 'Backup From The Future', updatedAt: future }],
    });

    const before = Date.now();
    const first = await StorageManagerService.importDatabase(json, 'replace');
    expect(first.success).toBe(true);
    const stored = await db.matches.get('m1');
    expect(stored?.winner).toBe('Backup From The Future');
    const storedMs = Date.parse(stored?.updatedAt ?? '');
    expect(storedMs).toBeLessThanOrEqual(Date.now());
    expect(storedMs).toBeGreaterThanOrEqual(before - 1000);
    expect(stored?.updatedAt).not.toBe(future);

    // The clamped stamp is what a later export carries, so the
    // poison does not propagate: a local edit made after the
    // import outranks the round-tripped file in merge mode
    // (the unclamped year-ahead stamp would have won forever).
    await new Promise((resolve) => setTimeout(resolve, 5));
    await db.matches.put({
      id: 'm1', teamA: 'A', teamB: 'B', winner: 'Local Edit After Import',
      updatedAt: new Date().toISOString(),
    } as never);
    const { jsonString } = await StorageManagerService.exportDatabase();
    const second = await StorageManagerService.importDatabase(jsonString, 'merge');
    expect(second.success).toBe(true);
    expect(second.detail.skipped).toBe(1);
    expect((await db.matches.get('m1'))?.winner).toBe('Local Edit After Import');
  });

  it('strips embedded sharing fields from imported matches', async () => {
    const json = backupJson({
      matches: [{
        id: 'shared1', teamA: 'A', teamB: 'B', updatedAt: T_OLD,
        scorerUids: ['uid_attacker'], activeScorerUid: 'uid_attacker',
        activeScorerClaimedAt: T_OLD,
      }],
    });
    const result = await StorageManagerService.importDatabase(json, 'replace');
    expect(result.success).toBe(true);
    const stored = await db.matches.get('shared1');
    expect(stored).toBeTruthy();
    expect(stored?.scorerUids).toBeUndefined();
    expect(stored?.activeScorerUid).toBeUndefined();
    expect(stored?.activeScorerClaimedAt).toBeUndefined();
  });
});

// ─── #25 — account deletion orchestration ────────────────────

function makeDeps(order: string[], overrides: Partial<AccountDeletionDeps> = {}): AccountDeletionDeps {
  return {
    currentUid: () => 'uid_1',
    wipeLocal: async () => { order.push('wipe'); },
    deleteOwnedCollection: async (collection) => { order.push(collection); return 0; },
    deleteOwnedLiveMatches: async () => { order.push('liveMatches'); return 0; },
    deleteUserDoc: async () => { order.push('profile'); },
    // Bug Hunt 6 BH6-46: the seam returns the tri-state outcome
    // now, not a boolean — 'deleted' is the success case this
    // mock always modelled.
    deletePushSubscription: async () => { order.push('push'); return 'deleted' as const; },
    deleteAuthUser: async () => { order.push('authDelete'); },
    signOut: async () => { order.push('signOut'); },
    ...overrides,
  };
}

describe('Wave Y1 #25 — AccountDeletionService', () => {
  it('runs the steps in order: wipe → cloud → profile → push → auth → sign out', async () => {
    const order: string[] = [];
    const result = await AccountDeletionService.deleteAccount(makeDeps(order));
    expect(result).toEqual({ status: 'deleted' });
    expect(order).toEqual([
      'wipe', 'matches', 'liveMatches', 'teams', 'tournaments', 'grounds',
      'profile', 'push', 'authDelete', 'signOut',
    ]);
  });

  it('stops before the Auth deletion when a cloud collection fails', async () => {
    const order: string[] = [];
    const deps = makeDeps(order, {
      deleteOwnedCollection: async (collection) => {
        order.push(collection);
        if (collection === 'teams') throw new Error('firestore unavailable');
        return 0;
      },
    });
    const result = await AccountDeletionService.deleteAccount(deps);
    expect(result.status).toBe('cloud-delete-failed');
    if (result.status === 'cloud-delete-failed') {
      expect(result.failedCollections).toEqual(['teams']);
    }
    // Every collection was attempted (best-effort), but the push
    // step, the Auth deletion and sign-out never ran.
    expect(order).toContain('grounds');
    expect(order).toContain('profile');
    expect(order).not.toContain('push');
    expect(order).not.toContain('authDelete');
    expect(order).not.toContain('signOut');
  });

  it('a failed users/{uid} delete also stops the flow', async () => {
    const order: string[] = [];
    const deps = makeDeps(order, {
      deleteUserDoc: async () => { order.push('profile'); throw new Error('denied'); },
    });
    const result = await AccountDeletionService.deleteAccount(deps);
    expect(result.status).toBe('cloud-delete-failed');
    if (result.status === 'cloud-delete-failed') {
      expect(result.failedCollections).toEqual(['profile']);
    }
    expect(order).not.toContain('authDelete');
  });

  it('surfaces requires-recent-login distinctly and does not sign out', async () => {
    const order: string[] = [];
    const deps = makeDeps(order, {
      deleteAuthUser: async () => {
        order.push('authDelete');
        const err: Error & { code?: string } = new Error('recent login required');
        err.code = 'auth/requires-recent-login';
        throw err;
      },
    });
    const result = await AccountDeletionService.deleteAccount(deps);
    expect(result).toEqual({ status: 'requires-recent-login' });
    expect(order).not.toContain('signOut');
  });

  it('does nothing when nobody is signed in', async () => {
    const order: string[] = [];
    const deps = makeDeps(order, { currentUid: () => null });
    const result = await AccountDeletionService.deleteAccount(deps);
    expect(result).toEqual({ status: 'not-signed-in' });
    expect(order).toEqual([]);
  });

  it('a local wipe failure aborts before any cloud work', async () => {
    const order: string[] = [];
    const deps = makeDeps(order, {
      wipeLocal: async () => { order.push('wipe'); throw new Error('idb gone'); },
    });
    const result = await AccountDeletionService.deleteAccount(deps);
    expect(result.status).toBe('error');
    expect(order).toEqual(['wipe']);
  });
});
