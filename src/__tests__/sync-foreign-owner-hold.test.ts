import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { db, SyncQueueRecord } from '../infrastructure/database/dexie-db';
import {
  SyncEngine,
  AuthenticatedSession,
  SyncStatusSnapshot,
} from '../infrastructure/sync/SyncEngine';

/**
 * Foreign-owner sync hold (2026-12-08).
 *
 * Production evidence (TAIMUR's phone, 2026-12-08 15:29 +06): the
 * Sync & Storage modal showed "Sync Failed — Missing or
 * insufficient permissions" while Pending Outbox was 0 and Last
 * Acknowledged was seconds old. Cloud inspection proved his
 * current match (owned by uid whZO…) had updated two minutes
 * earlier — his own sync was healthy. The parked FAILED op was a
 * leftover from the F12 episode: a match owned by his OTHER
 * Firebase uid (Vp5W…). Firestore denies that write under the
 * current session BY DESIGN, so the op could never succeed, yet
 * it poisoned the sync status forever.
 *
 * The fix pinned here:
 *  1. Execution: a permission-denied whose payload owner differs
 *     from the session uid reclassifies the op into the held lane
 *     (provenance stamped with the true owner, stays PENDING, no
 *     attempt burned) instead of heading for a FAILED parking —
 *     and the FIFO loop CONTINUES with the next op.
 *  2. Snapshot: parked FAILED ops owned by another user count as
 *     HELD, not failed — the banner stops lying.
 *  3. Auto-revive: a stale provenance stamp is corrected from the
 *     payload before the ownership checks, so the op becomes
 *     revivable under its owner's session (and only there).
 *  4. Control: a permission-denied for the session's OWN match
 *     behaves exactly as before (attempt counted, FIFO breaks) —
 *     the fix must not blanket-swallow genuine permission errors.
 */

const { firestoreStore, cursedDocIds } = vi.hoisted(() => ({
  firestoreStore: {} as Record<string, Record<string, any>>,
  cursedDocIds: new Set<string>(),
}));

function findUndefinedPath(value: any, path: string): string | null {
  if (value === undefined) return path;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findUndefinedPath(value[i], `${path}.${i}`);
      if (hit) return hit;
    }
    return null;
  }
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      const hit = findUndefinedPath(v, path ? `${path}.${k}` : k);
      if (hit) return hit;
    }
  }
  return null;
}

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
      const badPath = findUndefinedPath(data, '');
      if (badPath) {
        throw new Error(
          `Function setDoc() called with invalid data. Unsupported field value: undefined (found in field ${badPath} in document ${docRef.collection}/${docRef.id})`,
        );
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

const SESSION_UID = 'uid_session_a';
const OWNER_UID = 'uid_owner_b';

vi.mock('../infrastructure/auth/firebase', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    // The snapshot partition and the held counter read the CURRENT
    // Firebase user; pin it to the session user for this suite
    // (literal: mock factories are hoisted above the consts).
    auth: { currentUser: { uid: 'uid_session_a' } },
    firestore: { isMockFirestore: true },
    getFirebaseDb: vi.fn().mockReturnValue({ isMockDb: true }),
    checkFirebaseConfigured: vi.fn().mockReturnValue(true),
    isFirebaseConfigured: true,
    getFirebaseConfigDiagnostics: vi.fn().mockReturnValue({ isConfigured: true, missingVariables: [] }),
  };
});

const session: AuthenticatedSession = {
  provider: 'firebase',
  uid: SESSION_UID,
  token: 'mock-token',
};

function opRecord(
  partial: Partial<SyncQueueRecord> &
    Pick<SyncQueueRecord, 'clientOpId' | 'operationType' | 'payload' | 'createdAt'>,
): SyncQueueRecord {
  return {
    entityId: undefined,
    status: 'PENDING',
    retryCount: 0,
    ...partial,
  };
}

const matchPayload = (id: string, userId: string) => ({
  id,
  userId,
  teamA: 'PASASH',
  teamB: 'HUNGRY XI',
  tossWinner: 'HUNGRY XI',
  tossDecision: 'BAT',
  totalOvers: 20,
  status: 'ONGOING',
  currentInnings: 1,
  targetScore: null,
  venue: 'Mirpur',
  result: null,
  isPublic: false,
  firstInnings: { team: 'HUNGRY XI', totalRuns: 68, wickets: 1 },
  createdAt: '2026-11-09T10:00:00.000Z',
  updatedAt: '2026-11-09T10:05:00.000Z',
});

const teamPayload = {
  id: 'team_own',
  name: 'Own Team',
  players: [{ id: 'pl_1', name: 'Player One' }],
  createdAt: '2026-11-09T10:01:00.000Z',
  updatedAt: '2026-11-09T10:01:00.000Z',
};

describe('foreign-owner sync hold (2026-12-08)', () => {
  beforeEach(async () => {
    SyncEngine.stop();
    for (const key of Object.keys(firestoreStore)) delete firestoreStore[key];
    cursedDocIds.clear();
    await db.sync_queue.clear();
    await db.matches.clear();
    await db.match_events.clear();
    await db.teams.clear();
    vi.spyOn(SyncEngine, 'getAuthenticatedSession').mockResolvedValue(session);
    vi.spyOn(SyncEngine, 'checkServerReachability').mockResolvedValue(true);
    vi.stubGlobal('navigator', { onLine: true });
  });

  afterEach(() => {
    SyncEngine.stop();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('1: a foreign-owner permission-denied reclassifies to held and the queue moves on', async () => {
    cursedDocIds.add('match_foreign');
    // Guest-stamped op (no provenance) carrying another owner's match.
    await db.sync_queue.put(
      opRecord({
        clientOpId: 'op_foreign',
        operationType: 'UPSERT_MATCH',
        entityId: 'match_foreign',
        payload: matchPayload('match_foreign', OWNER_UID),
        createdAt: '2026-11-09T10:00:00.000Z',
      }),
    );
    await db.sync_queue.put(
      opRecord({
        clientOpId: 'op_own_team',
        operationType: 'UPSERT_TEAM',
        entityId: teamPayload.id,
        payload: teamPayload,
        createdAt: '2026-11-09T10:00:01.000Z',
      }),
    );

    await SyncEngine.syncNow();

    const foreign = await db.sync_queue.get('op_foreign');
    expect(foreign?.status).toBe('PENDING');
    expect(foreign?.userId).toBe(OWNER_UID);
    expect(foreign?.retryCount).toBe(0);
    expect(foreign?.errorMessage).toBeUndefined();
    // The loop continued past the held op: the own team op drained.
    expect(await db.sync_queue.get('op_own_team')).toBeUndefined();
    expect(firestoreStore['teams']?.[teamPayload.id]).toBeTruthy();
    // And the foreign match was never written under this session.
    expect(firestoreStore['matches']?.['match_foreign']).toBeUndefined();
  });

  it('2: a parked FAILED op owned by another user counts as held, not failed', async () => {
    await db.sync_queue.put(
      opRecord({
        clientOpId: 'op_parked_foreign',
        operationType: 'UPSERT_MATCH',
        entityId: 'match_foreign',
        payload: matchPayload('match_foreign', OWNER_UID),
        status: 'FAILED',
        retryCount: 5,
        errorMessage: 'Missing or insufficient permissions.',
        userId: OWNER_UID,
        createdAt: '2026-11-09T10:00:00.000Z',
        lastAttemptAt: '2026-11-09T10:05:00.000Z',
      }),
    );

    const snapshots: SyncStatusSnapshot[] = [];
    const unsubscribe = SyncEngine.subscribe((s) => snapshots.push(s));
    // subscribe fires an immediate snapshot computed from a fresh
    // notify; wait for one that reflects the queue state.
    await vi.waitFor(
      () => {
        expect(snapshots.some((s) => s.heldCount >= 1)).toBe(true);
      },
      { timeout: 4000, interval: 50 },
    );
    unsubscribe();

    const snap = snapshots[snapshots.length - 1];
    expect(snap.failedCount).toBe(0);
    expect(snap.failedError).toBeNull();
    expect(snap.heldCount).toBeGreaterThanOrEqual(1);
    expect(snap.state).not.toBe('ERROR');
  });

  it('3: auto-revive corrects a stale provenance stamp from the payload', async () => {
    await db.sync_queue.put(
      opRecord({
        clientOpId: 'op_misstamped',
        operationType: 'UPSERT_MATCH',
        entityId: 'match_foreign',
        payload: matchPayload('match_foreign', OWNER_UID),
        status: 'FAILED',
        retryCount: 5,
        errorMessage: 'Missing or insufficient permissions.',
        // Stamped with the SESSION user at enqueue time — wrong:
        // the payload belongs to OWNER_UID.
        userId: SESSION_UID,
        createdAt: '2026-11-09T10:00:00.000Z',
        lastAttemptAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
        autoReviveAts: [],
      }),
    );

    // Under the session user: NOT revived, but the stamp is fixed.
    expect(await SyncEngine.autoReviveFailedOps(SESSION_UID)).toBe(0);
    const after = await db.sync_queue.get('op_misstamped');
    expect(after?.status).toBe('FAILED');
    expect(after?.userId).toBe(OWNER_UID);

    // Under its owner's session the same op revives normally.
    expect(await SyncEngine.autoReviveFailedOps(OWNER_UID)).toBe(1);
    expect((await db.sync_queue.get('op_misstamped'))?.status).toBe('PENDING');
  });

  it("4: control — the session's OWN permission-denied still counts an attempt and breaks FIFO", async () => {
    cursedDocIds.add('match_own');
    await db.sync_queue.put(
      opRecord({
        clientOpId: 'op_own_cursed',
        operationType: 'UPSERT_MATCH',
        entityId: 'match_own',
        payload: matchPayload('match_own', SESSION_UID),
        userId: SESSION_UID,
        createdAt: '2026-11-09T10:00:00.000Z',
      }),
    );
    await db.sync_queue.put(
      opRecord({
        clientOpId: 'op_behind',
        operationType: 'UPSERT_TEAM',
        entityId: teamPayload.id,
        payload: teamPayload,
        createdAt: '2026-11-09T10:00:01.000Z',
      }),
    );

    await SyncEngine.syncNow();

    const own = await db.sync_queue.get('op_own_cursed');
    expect(own?.status).toBe('PENDING');
    expect(own?.retryCount).toBe(1);
    expect(own?.userId).toBe(SESSION_UID);
    // FIFO preserved: the team op behind it was NOT executed.
    expect(await db.sync_queue.get('op_behind')).toBeTruthy();
    expect(firestoreStore['teams']?.[teamPayload.id]).toBeUndefined();
  });
});
