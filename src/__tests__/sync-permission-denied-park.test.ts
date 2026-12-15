import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { db, SyncQueueRecord } from '../infrastructure/database/dexie-db';
import {
  SyncEngine,
  AuthenticatedSession,
  SyncStatusSnapshot,
} from '../infrastructure/sync/SyncEngine';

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

/**
 * Permission-denied stuck op (2026-12-15, TAIMUR screenshot:
 * "Sync Retrying / Missing or insufficient permissions", 1 op).
 *
 * Two gaps the v2.3.36 foreign-owner hold left open:
 *  1. opOwnerUid preferred the enqueue provenance stamp over the
 *     payload owner, so a PENDING foreign match misstamped with
 *     the session uid was never reclassified — it burned attempts
 *     and parked red. Payload owner is the truth rules enforce.
 *  2. Team/tournament/ground/delete payloads carry no owner uid,
 *     so a permission-denied (e.g. doc created under another
 *     sign-in; executor stamps session uid, rules deny) could
 *     never be proven foreign: park -> auto-revive -> deny, red
 *     forever. After the attempt budget such an op parks CALM
 *     (held lane, no auto-revive cycle, never deleted, manual
 *     retry still available).
 * Control: a permission-denied whose payload owner IS the session
 * user stays a genuine red failure.
 */
describe('permission-denied park (2026-12-15)', () => {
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

  async function latestSnapshot(): Promise<SyncStatusSnapshot> {
    const snapshots: SyncStatusSnapshot[] = [];
    const unsubscribe = SyncEngine.subscribe((s) => snapshots.push(s));
    await vi.waitFor(() => expect(snapshots.length).toBeGreaterThan(1), {
      timeout: 4000,
      interval: 50,
    });
    unsubscribe();
    return snapshots[snapshots.length - 1];
  }

  it('1: misstamped foreign match reclassifies to held on permission-denied', async () => {
    cursedDocIds.add('match_foreign');
    await db.sync_queue.put(
      opRecord({
        clientOpId: 'op_misstamped_pending',
        operationType: 'UPSERT_MATCH',
        entityId: 'match_foreign',
        payload: matchPayload('match_foreign', OWNER_UID),
        userId: SESSION_UID,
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

    const foreign = await db.sync_queue.get('op_misstamped_pending');
    expect(foreign?.status).toBe('PENDING');
    expect(foreign?.userId).toBe(OWNER_UID);
    expect(foreign?.retryCount).toBe(0);
    expect(await db.sync_queue.get('op_own_team')).toBeUndefined();
  });

  it('2: legacy no-owner team op parks calm (held), no auto-revive cycle, never deleted', async () => {
    cursedDocIds.add('team_legacy');
    await db.sync_queue.put(
      opRecord({
        clientOpId: 'op_team_legacy',
        operationType: 'UPSERT_TEAM',
        entityId: 'team_legacy',
        payload: { ...teamPayload, id: 'team_legacy' },
        retryCount: 4,
        createdAt: '2026-11-09T10:00:00.000Z',
      }),
    );

    await SyncEngine.syncNow();

    const parked = await db.sync_queue.get('op_team_legacy');
    expect(parked?.status).toBe('FAILED');
    expect(parked).toBeTruthy();

    const snap = await latestSnapshot();
    expect(snap.failedCount).toBe(0);
    expect(snap.heldCount).toBeGreaterThanOrEqual(1);
    expect(snap.state).not.toBe('ERROR');

    // No endless revive cycle: even aged past the revive window
    // the op stays parked under this session.
    await db.sync_queue.update('op_team_legacy', {
      lastAttemptAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      autoReviveAts: [],
    });
    expect(await SyncEngine.autoReviveFailedOps(SESSION_UID)).toBe(0);
    expect((await db.sync_queue.get('op_team_legacy'))?.status).toBe('FAILED');
  });

  it('3: control — own-payload permission-denied parks as genuine failure', async () => {
    cursedDocIds.add('match_own');
    await db.sync_queue.put(
      opRecord({
        clientOpId: 'op_own_cursed',
        operationType: 'UPSERT_MATCH',
        entityId: 'match_own',
        payload: matchPayload('match_own', SESSION_UID),
        userId: SESSION_UID,
        retryCount: 4,
        createdAt: '2026-11-09T10:00:00.000Z',
      }),
    );

    await SyncEngine.syncNow();

    expect((await db.sync_queue.get('op_own_cursed'))?.status).toBe('FAILED');
    const snap = await latestSnapshot();
    expect(snap.failedCount).toBe(1);
    expect(snap.state).toBe('ERROR');
  });
});
