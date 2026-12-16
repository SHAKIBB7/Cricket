/**
 * Bug Hunt 6 — FIX WAVE 1 (sharing + sync core) regression pins:
 *
 *  - BH6-01/02: sharing ops carry a DELTA and apply it onto the
 *    CURRENT cloud state — joiners who arrived after queueing
 *    are never evicted, removed scorers are never resurrected,
 *    an already-reflected op writes nothing, and a legacy
 *    (delta-less) op whose snapshot is older than the cloud
 *    claim stands down. Coalesced ops keep the FIRST op's
 *    delta base.
 *  - BH6-16: a non-owner claim op writes ONLY the claim fields
 *    (no scorerUids key) — the cloud list is untouched.
 *  - BH6-36: a scorer's first claim on a pre-migration match
 *    (no cloud state; create is owner-only) drops the op and
 *    reverts the phantom local claim instead of parking FAILED.
 *  - BH6-09: queueing a DELETE cancels PENDING/FAILED upserts
 *    for the entity (and vice versa); autoRevive drops a FAILED
 *    op superseded by a later DELETE.
 *  - BH6-48: autoReviveFailedOps fails closed without a uid.
 *  - BH6-30: generateMonotonicTimestamp is strictly increasing
 *    under the audit's stubbed clock sequence.
 *  - BH6-10: UPSERT pushes respect LWW — a payload older than
 *    the remote document (Firestore AND Supabase) is acked
 *    without overwriting; a newer payload still writes.
 *  - BH6-19: DELETE_MATCH deletes sharing/state BEFORE the
 *    match document (the rules-side pin — owner may delete the
 *    state while the parent exists — already lives in
 *    rules-tests/firestore-rules.test.ts, 'delete: parent
 *    owner only').
 *  - BH6-17/18: invite join — the owner gets 'own-match' and
 *    consumes no slot; an already-listed scorer whose blind
 *    write is denied still joins via the membership read.
 *  - R2-S3: a sharing change whose op was never queued reports
 *    { ok: false, reason: 'unavailable' }, not ok.
 *
 * Firestore is the wave-r2 in-memory, path-aware mock, extended
 * with a write log and ONE rules behaviour the join tests need:
 * an updateDoc on a sharing state presenting a joinToken that
 * does not match the stored inviteToken is denied (the rules'
 * join branch), as is a write to a missing state (not-found).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { db } from '../infrastructure/database/dexie-db';
import { SyncEngine } from '../infrastructure/sync/SyncEngine';
import { MatchSharingService } from '../infrastructure/storage/MatchSharingService';
import type { MatchScorecard } from '../domain/cricket/types';

const OWNER = 'uid-owner';
const SCORER = 'uid-scorer';
const MATCH_ID = 'match_bh6_test';
const STATE_PATH = `matches/${MATCH_ID}/sharing/state`;
const MATCH_PATH = `matches/${MATCH_ID}`;

const { store, authHolder, DELETE_FIELD, writes, supaState, queueFlags } =
  vi.hoisted(() => {
    class DeleteFieldSentinel {
      readonly marker = 'bh6-delete-field';
    }
    return {
      store: new Map<string, Record<string, any>>(),
      authHolder: { currentUser: null as any },
      DELETE_FIELD: new DeleteFieldSentinel(),
      writes: [] as Array<{ kind: 'set' | 'update' | 'delete'; path: string; data?: any }>,
      supaState: {
        matchRow: null as any,
        upserts: [] as Array<{ table: string; row: any }>,
      },
      queueFlags: { failSharingQueue: false },
    };
  });

function docRef(path: string): any {
  const segments = path.split('/');
  const id = segments[segments.length - 1];
  const parentPath = segments.slice(0, -1).join('/');
  return {
    type: 'doc',
    path,
    id,
    parent: parentPath
      ? {
          type: 'collection',
          path: parentPath,
          id: segments[segments.length - 2],
          parent: segments.length >= 3 ? docRef(segments.slice(0, -2).join('/')) : null,
        }
      : null,
  };
}

function applyWrite(existing: Record<string, any> | undefined, data: Record<string, any>, merge: boolean) {
  const out: Record<string, any> = merge && existing ? { ...existing } : {};
  for (const [key, value] of Object.entries(data)) {
    if (value === DELETE_FIELD) {
      delete out[key];
    } else if (value && typeof value === 'object' && '__bh6ArrayUnion' in value) {
      const arr = Array.isArray(out[key]) ? [...out[key]] : [];
      if (!arr.includes(value.__bh6ArrayUnion)) arr.push(value.__bh6ArrayUnion);
      out[key] = arr;
    } else {
      out[key] = value;
    }
  }
  return out;
}

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    getFirestore: vi.fn().mockReturnValue({ isMockFirestore: true }),
    doc: vi.fn((_db: any, ...segments: string[]) => docRef(segments.join('/'))),
    collection: vi.fn((_db: any, ...segments: string[]) => ({
      type: 'collection',
      path: segments.join('/'),
      name: segments[segments.length - 1],
    })),
    collectionGroup: vi.fn((_db: any, name: string) => ({ type: 'collectionGroup', name })),
    where: vi.fn((field: string, op: string, val: any) => ({ field, op, val })),
    query: vi.fn((ref: any, ...filters: any[]) => ({ type: 'query', ref, filters })),
    deleteField: vi.fn(() => DELETE_FIELD),
    arrayUnion: vi.fn((value: any) => ({ __bh6ArrayUnion: value })),
    setDoc: vi.fn(async (ref: any, data: any, options?: any) => {
      writes.push({ kind: 'set', path: ref.path, data });
      store.set(ref.path, applyWrite(store.get(ref.path), data, !!options?.merge));
    }),
    updateDoc: vi.fn(async (ref: any, data: any) => {
      const existing = store.get(ref.path);
      if (!existing) {
        const err: any = new Error('not-found');
        err.code = 'not-found';
        throw err;
      }
      // Rules simulation for the invite-join branch: a write
      // presenting a joinToken must present the stored
      // inviteToken, exactly as firestore.rules requires.
      if (ref.path.endsWith('/sharing/state') && data && 'joinToken' in data) {
        if (data.joinToken !== existing.inviteToken) {
          const err: any = new Error('permission-denied');
          err.code = 'permission-denied';
          throw err;
        }
      }
      writes.push({ kind: 'update', path: ref.path, data });
      store.set(ref.path, applyWrite(existing, data, true));
    }),
    deleteDoc: vi.fn(async (ref: any) => {
      writes.push({ kind: 'delete', path: ref.path });
      store.delete(ref.path);
    }),
    getDoc: vi.fn(async (ref: any) => {
      const data = store.get(ref.path);
      return {
        exists: () => !!data,
        data: () => data,
        id: ref.id,
        ref,
      };
    }),
    getDocs: vi.fn(async (queryOrCol: any) => {
      const ref = queryOrCol?.type === 'query' ? queryOrCol.ref : queryOrCol;
      const filters = queryOrCol?.type === 'query' ? queryOrCol.filters : [];
      let paths: string[] = [];
      if (ref?.type === 'collection') {
        paths = [...store.keys()].filter(
          (p) => p.startsWith(`${ref.path}/`) && p.split('/').length === ref.path.split('/').length + 1,
        );
      } else if (ref?.type === 'collectionGroup') {
        paths = [...store.keys()].filter((p) => {
          const segments = p.split('/');
          return segments[segments.length - 2] === ref.name;
        });
      }
      const matched = paths.filter((p) => {
        const data = store.get(p)!;
        return filters.every((f: any) => {
          if (f.op === '==') return data[f.field] === f.val;
          if (f.op === 'array-contains') {
            return Array.isArray(data[f.field]) && data[f.field].includes(f.val);
          }
          return true;
        });
      });
      return {
        docs: matched.map((p) => ({
          id: p.split('/').pop(),
          data: () => store.get(p),
          ref: docRef(p),
        })),
        size: matched.length,
        empty: matched.length === 0,
      };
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
    auth: {
      get currentUser() {
        return authHolder.currentUser;
      },
    },
  };
});

vi.mock('../infrastructure/auth/supabase', () => {
  const makeChain = (table: string): any => {
    const chain: any = {
      upsert: vi.fn(async (row: any) => {
        supaState.upserts.push({ table, row });
        return { error: null };
      }),
      select: vi.fn((cols: string) => {
        if (cols === 'updated_at') {
          return {
            eq: vi.fn(() => ({
              maybeSingle: vi.fn(async () => ({ data: supaState.matchRow, error: null })),
            })),
          };
        }
        return chain;
      }),
      delete: vi.fn(() => chain),
      eq: vi.fn(() => chain),
      order: vi.fn(() => chain),
      range: vi.fn(async () => ({ data: [], error: null })),
    };
    return chain;
  };
  return {
    getSupabaseClient: vi.fn(() => ({ from: (table: string) => makeChain(table) })),
    checkSupabaseConfigured: vi.fn().mockReturnValue(true),
    setSupabaseAuthToken: vi.fn(),
    supabase: null,
  };
});

vi.mock('../infrastructure/sync/queueMutationSafely', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    queueMutationSafely: async (
      operationType: string,
      payload: unknown,
      entityId?: string,
    ) => {
      if (queueFlags.failSharingQueue && operationType === 'UPSERT_MATCH_SHARING') {
        return false;
      }
      return actual.queueMutationSafely(operationType, payload, entityId);
    },
  };
});

function makeScorecard(overrides: Record<string, unknown> = {}): MatchScorecard {
  return {
    id: MATCH_ID,
    teamA: 'Lions',
    teamB: 'Tigers',
    tossWinner: 'Lions',
    tossDecision: 'Batting',
    totalOvers: 20,
    status: 'ONGOING',
    currentInnings: 1,
    targetScore: 0,
    advancedSettings: { players: 11 },
    createdAt: '2026-12-04T00:00:00.000Z',
    updatedAt: '2026-12-04T00:00:00.000Z',
    userId: OWNER,
    syncStatus: 'SYNCED',
    ...overrides,
  } as unknown as MatchScorecard;
}

function cloudMatchDoc(overrides: Record<string, any> = {}): Record<string, any> {
  return {
    id: MATCH_ID,
    userId: OWNER,
    teamA: 'Lions',
    teamB: 'Tigers',
    totalOvers: 20,
    status: 'ONGOING',
    currentInnings: 1,
    isPublic: false,
    createdAt: '2026-12-04T00:00:00.000Z',
    updatedAt: '2026-12-05T00:00:00.000Z',
    scorecard_data: makeScorecard({ updatedAt: '2026-12-05T00:00:00.000Z' }),
    ...overrides,
  };
}

function signIn(uid: string) {
  authHolder.currentUser = { uid, getIdToken: async () => 'tok' };
}

beforeEach(async () => {
  SyncEngine.stop();
  store.clear();
  writes.length = 0;
  supaState.matchRow = null;
  supaState.upserts.length = 0;
  queueFlags.failSharingQueue = false;
  authHolder.currentUser = null;
  await db.matches.clear();
  await db.match_events.clear();
  await db.sync_queue.clear();
  await db.sync_meta.clear();
  await db.app_metadata.clear();
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
  vi.spyOn(SyncEngine, 'checkServerReachability').mockResolvedValue(true);
  vi.spyOn(SyncEngine, 'getAuthenticatedSession').mockImplementation(
    async () =>
      authHolder.currentUser
        ? {
            provider: 'firebase' as const,
            uid: authHolder.currentUser.uid,
            token: 'tok',
          }
        : null,
  );
});

afterEach(() => {
  SyncEngine.stop();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('BH6-01/02 — sharing ops apply their DELTA onto the current cloud state', () => {
  it('a scorer who joined after the op was queued is never evicted (BH6-02)', async () => {
    signIn(OWNER);
    store.set(MATCH_PATH, cloudMatchDoc());
    await db.matches.put(makeScorecard());

    const res = await MatchSharingService.addScorer(MATCH_ID, 'uid-b', OWNER);
    expect(res.ok).toBe(true);

    // While the op sits queued, another scorer joins via invite.
    store.set(STATE_PATH, { scorerUids: ['uid-a'] });

    await SyncEngine.syncNow();
    const state = store.get(STATE_PATH)!;
    expect(state.scorerUids).toHaveLength(2);
    expect(state.scorerUids).toEqual(expect.arrayContaining(['uid-a', 'uid-b']));
  });

  it('a scorer removed elsewhere is never resurrected by a queued removal (BH6-01)', async () => {
    signIn(OWNER);
    store.set(MATCH_PATH, cloudMatchDoc());
    store.set(STATE_PATH, { scorerUids: ['uid-x', 'uid-z'] });
    await db.matches.put(makeScorecard({ scorerUids: ['uid-x', 'uid-z'] }));

    const res = await MatchSharingService.removeScorer(MATCH_ID, 'uid-z', OWNER);
    expect(res.ok).toBe(true);

    // On another device the owner also removed uid-x meanwhile.
    store.set(STATE_PATH, { scorerUids: [] });

    await SyncEngine.syncNow();
    expect(store.get(STATE_PATH)?.scorerUids).toEqual([]);
  });

  it('an op whose intent is already fully reflected writes nothing and is acked (BH6-01b)', async () => {
    signIn(OWNER);
    store.set(MATCH_PATH, cloudMatchDoc());
    store.set(STATE_PATH, { scorerUids: [SCORER] });
    await db.matches.put(makeScorecard({ updatedAt: '2026-12-04T00:00:00.000Z' }));
    await db.sync_queue.put({
      clientOpId: 'op_bh6_reflected',
      operationType: 'UPSERT_MATCH_SHARING',
      entityId: MATCH_ID,
      payload: {
        id: MATCH_ID,
        ownerUid: OWNER,
        scorerUids: [SCORER],
        activeScorerUid: null,
        activeScorerClaimedAt: null,
        updatedAt: '2026-12-05T00:00:00.000Z',
        sharingDelta: { baseScorerUids: [], claimTouched: false, claimOnly: false },
      },
      status: 'PENDING',
      retryCount: 0,
      createdAt: '2026-12-05T01:00:00.000Z',
      userId: OWNER,
    });

    writes.length = 0;
    await SyncEngine.syncNow();

    expect(writes.filter((w) => w.path === STATE_PATH)).toEqual([]);
    expect(await db.sync_queue.get('op_bh6_reflected')).toBeUndefined();
    expect(store.get(STATE_PATH)).toEqual({ scorerUids: [SCORER] });
  });

  it('coalesced sharing ops keep the FIRST op’s delta base (both adds land)', async () => {
    signIn(OWNER);
    store.set(MATCH_PATH, cloudMatchDoc());
    await db.matches.put(makeScorecard());

    await MatchSharingService.addScorer(MATCH_ID, 'uid-a', OWNER);
    await MatchSharingService.addScorer(MATCH_ID, 'uid-b', OWNER);
    const sharingOps = await db.sync_queue
      .where('operationType')
      .equals('UPSERT_MATCH_SHARING')
      .toArray();
    expect(sharingOps).toHaveLength(1);

    await SyncEngine.syncNow();
    expect(store.get(STATE_PATH)?.scorerUids).toEqual(
      expect.arrayContaining(['uid-a', 'uid-b']),
    );
    expect(store.get(STATE_PATH)?.scorerUids).toHaveLength(2);
  });

  it('legacy op (no delta) older than the cloud claim stands down (BH6-01c)', async () => {
    signIn(OWNER);
    store.set(MATCH_PATH, cloudMatchDoc());
    const cloudClaimMs = Date.parse('2026-12-05T08:00:00.000Z');
    store.set(STATE_PATH, {
      scorerUids: [SCORER],
      activeScorerUid: SCORER,
      activeScorerClaimedAt: cloudClaimMs,
    });
    await db.sync_queue.put({
      clientOpId: 'op_bh6_legacy',
      operationType: 'UPSERT_MATCH_SHARING',
      entityId: MATCH_ID,
      payload: {
        id: MATCH_ID,
        ownerUid: OWNER,
        scorerUids: [],
        activeScorerUid: null,
        activeScorerClaimedAt: null,
        updatedAt: '2026-12-04T00:00:00.000Z',
      },
      status: 'PENDING',
      retryCount: 0,
      createdAt: '2026-12-04T01:00:00.000Z',
      userId: OWNER,
    });

    await SyncEngine.syncNow();
    expect(store.get(STATE_PATH)).toEqual({
      scorerUids: [SCORER],
      activeScorerUid: SCORER,
      activeScorerClaimedAt: cloudClaimMs,
    });
  });
});

describe('BH6-16 — a non-owner claim op never writes scorerUids', () => {
  it('claim write carries only claim fields; the moved cloud list is untouched', async () => {
    signIn(SCORER);
    store.set(MATCH_PATH, cloudMatchDoc());
    // The cloud list gained a second scorer since this device
    // last converged — the old full-list claim op was denied
    // forever by the rules and would have evicted them anyway.
    store.set(STATE_PATH, { scorerUids: [SCORER, 'uid-other'] });
    await db.matches.put(makeScorecard({ scorerUids: [SCORER] }));

    const res = await MatchSharingService.claimScoring(MATCH_ID, SCORER);
    expect(res.ok).toBe(true);

    writes.length = 0;
    await SyncEngine.syncNow();

    const stateWrites = writes.filter((w) => w.path === STATE_PATH && w.kind === 'set');
    expect(stateWrites.length).toBeGreaterThan(0);
    for (const w of stateWrites) {
      expect(w.data).not.toHaveProperty('scorerUids');
      expect(w.data).toHaveProperty('activeScorerUid', SCORER);
    }
    const state = store.get(STATE_PATH)!;
    expect(state.scorerUids).toEqual([SCORER, 'uid-other']);
    expect(state.activeScorerUid).toBe(SCORER);
  });
});

describe('BH6-36 — first claim on a pre-migration match (no cloud state)', () => {
  it('the op is dropped (not parked), no state is created, the phantom claim is reverted', async () => {
    signIn(SCORER);
    store.set(MATCH_PATH, cloudMatchDoc());
    // No STATE_PATH: a pre-migration match whose sharing lives
    // only in the local record / legacy top level.
    await db.matches.put(makeScorecard({ scorerUids: [SCORER] }));

    const res = await MatchSharingService.claimScoring(MATCH_ID, SCORER);
    expect(res.ok).toBe(true);
    // The phantom claim exists locally until execution.
    expect((await db.matches.get(MATCH_ID))?.activeScorerUid).toBe(SCORER);

    await SyncEngine.syncNow();

    expect(
      await db.sync_queue.where('entityId').equals(MATCH_ID).toArray(),
    ).toEqual([]);
    expect(store.get(STATE_PATH)).toBeUndefined();
    expect((await db.matches.get(MATCH_ID))?.activeScorerUid ?? null).toBeNull();
  });
});

describe('BH6-09 — opposite-op cancellation', () => {
  function seedOp(overrides: Record<string, any>): any {
    return {
      clientOpId: `op_${Math.random().toString(36).slice(2, 9)}`,
      operationType: 'UPSERT_MATCH',
      entityId: MATCH_ID,
      payload: { id: MATCH_ID },
      status: 'PENDING',
      retryCount: 0,
      createdAt: '2026-12-04T00:00:00.000Z',
      userId: OWNER,
      ...overrides,
    };
  }

  it('queueing DELETE_MATCH removes PENDING + FAILED upserts (match and sharing)', async () => {
    await db.sync_queue.put(seedOp({ clientOpId: 'op_up1', operationType: 'UPSERT_MATCH' }));
    await db.sync_queue.put(
      seedOp({
        clientOpId: 'op_up2',
        operationType: 'UPSERT_MATCH_SHARING',
        status: 'FAILED',
        retryCount: 5,
        lastAttemptAt: '2026-12-04T02:00:00.000Z',
      }),
    );
    // B2: the delete carries the owner's uid (provenance in the
    // real flow) — a guest op must not cancel signed-in rows.
    await SyncEngine.queueMutation('DELETE_MATCH', { id: MATCH_ID, userId: OWNER }, MATCH_ID);
    const rows = await db.sync_queue.where('entityId').equals(MATCH_ID).toArray();
    expect(rows.map((r) => r.operationType)).toEqual(['DELETE_MATCH']);
  });

  it('queueing an UPSERT removes a parked FAILED DELETE for the entity', async () => {
    await db.sync_queue.put(
      seedOp({
        clientOpId: 'op_del1',
        operationType: 'DELETE_TEAM',
        entityId: 'team_bh6',
        payload: { id: 'team_bh6' },
        status: 'FAILED',
        retryCount: 5,
        lastAttemptAt: '2026-12-04T02:00:00.000Z',
      }),
    );
    await SyncEngine.queueMutation(
      'UPSERT_TEAM',
      { id: 'team_bh6', name: 'Reborn', players: [], userId: OWNER },
      'team_bh6',
    );
    const rows = await db.sync_queue.where('entityId').equals('team_bh6').toArray();
    expect(rows.map((r) => r.operationType)).toEqual(['UPSERT_TEAM']);
  });

  it('autoRevive drops a FAILED op superseded by a later DELETE instead of reviving it', async () => {
    await db.sync_queue.put(
      seedOp({
        clientOpId: 'op_doomed',
        operationType: 'UPSERT_MATCH',
        status: 'FAILED',
        retryCount: 5,
        lastAttemptAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
        createdAt: '2026-12-04T00:00:00.000Z',
      }),
    );
    await db.sync_queue.put(
      seedOp({
        clientOpId: 'op_del2',
        operationType: 'DELETE_MATCH',
        payload: { id: MATCH_ID },
        createdAt: '2026-12-04T03:00:00.000Z',
      }),
    );
    const revived = await SyncEngine.autoReviveFailedOps(OWNER);
    expect(revived).toBe(0);
    expect(await db.sync_queue.get('op_doomed')).toBeUndefined();
    expect((await db.sync_queue.get('op_del2'))?.status).toBe('PENDING');
  });
});

describe('BH6-48 — autoReviveFailedOps fails closed without a uid', () => {
  it('revives nothing for null/undefined uid; the owner uid still revives (control)', async () => {
    await db.sync_queue.put({
      clientOpId: 'op_bh6_48',
      operationType: 'UPSERT_TEAM',
      entityId: 'team_bh6_48',
      payload: { id: 'team_bh6_48' },
      status: 'FAILED',
      retryCount: 5,
      createdAt: '2026-12-04T00:00:00.000Z',
      lastAttemptAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      userId: 'uid-other',
    });
    expect(await SyncEngine.autoReviveFailedOps(null)).toBe(0);
    expect(await SyncEngine.autoReviveFailedOps(undefined)).toBe(0);
    expect((await db.sync_queue.get('op_bh6_48'))?.status).toBe('FAILED');
    expect(await SyncEngine.autoReviveFailedOps('uid-other')).toBe(1);
    expect((await db.sync_queue.get('op_bh6_48'))?.status).toBe('PENDING');
  });
});

describe('BH6-30 — generateMonotonicTimestamp is truly monotonic', () => {
  it('the audit sequence [1000,1000,1000,1000,1002] yields strictly increasing stamps', () => {
    const eng: any = SyncEngine as any;
    if ('lastIssuedStampMs' in eng) eng.lastIssuedStampMs = 0;
    if ('lastCreatedAtMs' in eng) eng.lastCreatedAtMs = 0;
    if ('subMsCounter' in eng) eng.subMsCounter = 0;
    const seq = [1000, 1000, 1000, 1000, 1002];
    let i = 0;
    const spy = vi
      .spyOn(Date, 'now')
      .mockImplementation(() => seq[Math.min(i++, seq.length - 1)]);
    try {
      const stamps = seq.map(() => Date.parse(eng.generateMonotonicTimestamp()));
      for (let k = 1; k < stamps.length; k++) {
        expect(stamps[k]).toBeGreaterThan(stamps[k - 1]);
      }
    } finally {
      spy.mockRestore();
    }
  });
});

describe('BH6-10 — pushes respect last-writer-wins', () => {
  it('Firestore: a stale match payload is acked without overwriting the newer remote', async () => {
    signIn(OWNER);
    store.set(
      MATCH_PATH,
      cloudMatchDoc({
        updatedAt: '2026-12-05T10:00:00.000Z',
        scorecard_data: makeScorecard({
          teamA: 'Cloud XI',
          updatedAt: '2026-12-05T10:00:00.000Z',
        }),
      }),
    );
    const stale = makeScorecard({
      teamA: 'Stale XI',
      updatedAt: '2026-12-05T09:00:00.000Z',
    });
    await db.matches.put(stale);
    await SyncEngine.queueMutation('UPSERT_MATCH', stale, MATCH_ID);
    await SyncEngine.syncNow();

    const doc = store.get(MATCH_PATH)!;
    expect(doc.updatedAt).toBe('2026-12-05T10:00:00.000Z');
    expect(doc.scorecard_data.teamA).toBe('Cloud XI');
    // Acked (not parked): the queue is empty and the pull has
    // converged the local record onto the remote.
    expect(await db.sync_queue.where('entityId').equals(MATCH_ID).toArray()).toEqual([]);
    expect((await db.matches.get(MATCH_ID))?.teamA).toBe('Cloud XI');
  });

  it('Firestore: a newer match payload still writes (control)', async () => {
    signIn(OWNER);
    store.set(
      MATCH_PATH,
      cloudMatchDoc({
        updatedAt: '2026-12-05T10:00:00.000Z',
        scorecard_data: makeScorecard({
          teamA: 'Cloud XI',
          updatedAt: '2026-12-05T10:00:00.000Z',
        }),
      }),
    );
    const fresh = makeScorecard({
      teamA: 'Fresh XI',
      updatedAt: '2026-12-05T11:00:00.000Z',
    });
    await db.matches.put(fresh);
    await SyncEngine.queueMutation('UPSERT_MATCH', fresh, MATCH_ID);
    await SyncEngine.syncNow();

    const doc = store.get(MATCH_PATH)!;
    expect(doc.updatedAt).toBe('2026-12-05T11:00:00.000Z');
    expect(doc.scorecard_data.teamA).toBe('Fresh XI');
  });

  it('Supabase: a stale match payload never reaches the upsert', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://proj.supabase.co');
    supaState.matchRow = { updated_at: '2026-12-05T10:00:00.000Z' };
    signIn(OWNER);
    const stale = makeScorecard({ updatedAt: '2026-12-05T09:00:00.000Z' });
    await db.matches.put(stale);
    await SyncEngine.queueMutation('UPSERT_MATCH', stale, MATCH_ID);
    await SyncEngine.syncNow();

    expect(supaState.upserts.filter((u) => u.table === 'matches')).toEqual([]);
  });

  it('Firestore: a stale team payload does not overwrite the newer remote team', async () => {
    signIn(OWNER);
    store.set('teams/team_bh6_lww', {
      id: 'team_bh6_lww',
      userId: OWNER,
      name: 'Cloud Team',
      players: [],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-05T10:00:00.000Z',
    });
    await SyncEngine.queueMutation(
      'UPSERT_TEAM',
      {
        id: 'team_bh6_lww',
        name: 'Stale Team',
        players: [],
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-05T09:00:00.000Z',
      },
      'team_bh6_lww',
    );
    await SyncEngine.syncNow();
    expect(store.get('teams/team_bh6_lww')?.name).toBe('Cloud Team');
  });
});

describe('BH6-19 — DELETE_MATCH removes the sharing state before the match doc', () => {
  it('delete order: state → match; chunks removed too; nothing is orphaned', async () => {
    signIn(OWNER);
    store.set(MATCH_PATH, cloudMatchDoc());
    store.set(STATE_PATH, { scorerUids: [SCORER] });
    store.set(`${MATCH_PATH}/eventChunks/v000000`, {
      fromVersion: 1,
      toVersion: 100,
      events: [],
      checksum: 'x',
      updatedAtMs: 1,
    });
    await SyncEngine.queueMutation('DELETE_MATCH', { id: MATCH_ID }, MATCH_ID);

    writes.length = 0;
    await SyncEngine.syncNow();

    const deleteOrder = writes.filter((w) => w.kind === 'delete').map((w) => w.path);
    expect(deleteOrder).toContain(STATE_PATH);
    expect(deleteOrder.indexOf(STATE_PATH)).toBeLessThan(deleteOrder.indexOf(MATCH_PATH));
    expect(store.get(STATE_PATH)).toBeUndefined();
    expect(store.get(MATCH_PATH)).toBeUndefined();
    expect(store.get(`${MATCH_PATH}/eventChunks/v000000`)).toBeUndefined();
  });
});

describe('BH6-17/18 — invite join verifies against the cloud', () => {
  const TOKEN = 'e'.repeat(40);

  it('the owner following their own link gets own-match and consumes no slot (BH6-17)', async () => {
    store.set(MATCH_PATH, cloudMatchDoc());
    store.set(STATE_PATH, { scorerUids: [], inviteToken: TOKEN });
    const res = await MatchSharingService.joinMatchViaInvite(MATCH_ID, TOKEN, OWNER);
    expect(res).toEqual({ ok: false, reason: 'own-match' });
    expect(store.get(STATE_PATH)?.scorerUids).toEqual([]);
  });

  it('an already-listed scorer with a rotated token still joins via membership (BH6-18)', async () => {
    store.set(MATCH_PATH, cloudMatchDoc());
    store.set(STATE_PATH, { scorerUids: [SCORER], inviteToken: TOKEN });
    const res = await MatchSharingService.joinMatchViaInvite(
      MATCH_ID,
      'f'.repeat(40),
      SCORER,
    );
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.alreadyMember).toBe(true);
    expect((await db.matches.get(MATCH_ID))?.userId).toBe(OWNER);
  });

  it('a stranger with a wrong token still hears invalid-link (control)', async () => {
    store.set(MATCH_PATH, cloudMatchDoc());
    store.set(STATE_PATH, { scorerUids: [SCORER], inviteToken: TOKEN });
    const res = await MatchSharingService.joinMatchViaInvite(
      MATCH_ID,
      'f'.repeat(40),
      'uid-stranger',
    );
    expect(res).toEqual({ ok: false, reason: 'invalid-link' });
    expect(await db.matches.get(MATCH_ID)).toBeUndefined();
  });

  it('a fresh joiner with the right token joins normally (control)', async () => {
    store.set(MATCH_PATH, cloudMatchDoc());
    store.set(STATE_PATH, { scorerUids: [], inviteToken: TOKEN });
    const res = await MatchSharingService.joinMatchViaInvite(MATCH_ID, TOKEN, 'uid-new');
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.alreadyMember).toBeUndefined();
    expect(store.get(STATE_PATH)?.scorerUids).toEqual(['uid-new']);
    expect(store.get(STATE_PATH)?.joinToken).toBe(TOKEN);
  });
});

describe('R2-S3 — an unqueued sharing change is reported, not hidden', () => {
  it('addScorer returns unavailable when queueMutationSafely reports the op was never queued', async () => {
    await db.matches.put(makeScorecard());
    queueFlags.failSharingQueue = true;
    const res = await MatchSharingService.addScorer(MATCH_ID, SCORER, OWNER);
    expect(res).toEqual({ ok: false, reason: 'unavailable' });
  });
});
