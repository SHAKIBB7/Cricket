/**
 * Wave Y2 (audit 2026-12-05 #10) — chunked event sync + size
 * guard, plus the account-deletion Supabase addendum.
 *
 *  - The Firestore match document is LIGHT: scorecard_data no
 *    longer embeds the event array. Events replicate as
 *    matches/{id}/eventChunks/{chunkId} documents, grouped by
 *    VERSION RANGE (the engine log is not append-only:
 *    editHistoricalBall mutates payloads in place, undo splices
 *    events out, versions gap) and gated by per-chunk
 *    checksums stored in the Dexie sync_meta table — a push
 *    uploads only the chunks whose content changed.
 *  - Pulls dual-read: chunks are authoritative when present;
 *    a pre-Y2 document's embedded events are the fallback.
 *    The first Y2 push of a pre-Y2 match migrates it (light
 *    document + full chunk set).
 *  - Supabase remains the full-payload mirror (divergence
 *    documented in the SyncEngine header).
 *  - The size guard refuses a >800 KB serialized match
 *    document before the network, with reportError + a clear
 *    op error.
 *  - AccountDeletionService also attempts the Supabase mirror
 *    delete; its failure is a warning, never a gate.
 *
 * Firestore is an in-memory, path-aware mock in the R2 suite's
 * shape; rules enforcement of the chunk contract lives in
 * rules-tests/firestore-rules.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { db } from '../infrastructure/database/dexie-db';
import { SyncEngine, MATCH_DOC_SIZE_GUARD_BYTES } from '../infrastructure/sync/SyncEngine';
import {
  assembleEventChunks,
  chunkChecksum,
  splitEventsIntoChunks,
  utf8ByteLength,
  MAX_CHUNK_BYTES,
} from '../infrastructure/sync/eventChunks';
import {
  AccountDeletionService,
  type AccountDeletionDeps,
} from '../infrastructure/auth/AccountDeletionService';
import { reportError } from '../lib/errorReporter';
import type { MatchScorecard } from '../domain/cricket/types';

vi.mock('../lib/errorReporter', async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, reportError: vi.fn() };
});

const OWNER = 'uid-owner';
const MATCH_ID = 'match_y2_test';
const MATCH_PATH = `matches/${MATCH_ID}`;
const CHUNKS_PREFIX = `${MATCH_PATH}/eventChunks/`;

const { store, authHolder, DELETE_FIELD, chunkWriteLog, chunkDeleteLog, supaCaptured } =
  vi.hoisted(() => {
    class DeleteFieldSentinel {
      readonly marker = 'y2-delete-field';
    }
    return {
      store: new Map<string, Record<string, any>>(),
      authHolder: { currentUser: null as any },
      DELETE_FIELD: new DeleteFieldSentinel(),
      chunkWriteLog: [] as string[],
      chunkDeleteLog: [] as string[],
      supaCaptured: {} as Record<string, any>,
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
          parent:
            segments.length >= 3
              ? docRef(segments.slice(0, -2).join('/'))
              : null,
        }
      : null,
  };
}

function applyWrite(
  existing: Record<string, any> | undefined,
  data: Record<string, any>,
  merge: boolean,
) {
  const out: Record<string, any> = merge && existing ? { ...existing } : {};
  for (const [key, value] of Object.entries(data)) {
    if (value === DELETE_FIELD) {
      delete out[key];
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
    collectionGroup: vi.fn((_db: any, name: string) => ({
      type: 'collectionGroup',
      name,
    })),
    where: vi.fn((field: string, op: string, val: any) => ({ field, op, val })),
    query: vi.fn((ref: any, ...filters: any[]) => ({ type: 'query', ref, filters })),
    deleteField: vi.fn(() => DELETE_FIELD),
    arrayUnion: vi.fn((value: any) => ({ __y2ArrayUnion: value })),
    setDoc: vi.fn(async (ref: any, data: any, options?: any) => {
      if (ref.path.includes('/eventChunks/')) chunkWriteLog.push(ref.path);
      store.set(ref.path, applyWrite(store.get(ref.path), data, !!options?.merge));
    }),
    updateDoc: vi.fn(async (ref: any, data: any) => {
      const existing = store.get(ref.path);
      if (!existing) {
        const err: any = new Error('not-found');
        err.code = 'not-found';
        throw err;
      }
      store.set(ref.path, applyWrite(existing, data, true));
    }),
    deleteDoc: vi.fn(async (ref: any) => {
      if (ref.path.includes('/eventChunks/')) chunkDeleteLog.push(ref.path);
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
          (p) =>
            p.startsWith(`${ref.path}/`) &&
            p.split('/').length === ref.path.split('/').length + 1,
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

vi.mock('../infrastructure/auth/supabase', () => ({
  getSupabaseClient: vi.fn().mockReturnValue({
    from: vi.fn((table: string) => ({
      upsert: vi.fn(async (row: any) => {
        supaCaptured[table] = row;
        return { error: null };
      }),
      delete: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      range: vi.fn().mockResolvedValue({ data: [], error: null }),
    })),
  }),
  checkSupabaseConfigured: vi.fn().mockReturnValue(true),
  supabase: null,
}));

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

function evt(version: number, extra: Record<string, unknown> = {}) {
  return {
    eventId: `ev_${version}`,
    matchId: MATCH_ID,
    version,
    timestamp: 1764800000000 + version,
    type: 'BALL_SCORED',
    payload: { runs: 0, ballIndex: version },
    ...extra,
  };
}

function makeEvents(count: number, startVersion = 1) {
  return Array.from({ length: count }, (_, i) => evt(startVersion + i));
}

async function seedLocalMatch(events: unknown[], overrides: Record<string, unknown> = {}) {
  const record = makeScorecard(overrides);
  await db.matches.put(record);
  if (events.length > 0) {
    await db.match_events.bulkPut(events as any);
  }
  return record;
}

async function pushMatch(record: MatchScorecard) {
  await SyncEngine.queueMutation('UPSERT_MATCH', record, MATCH_ID);
  await SyncEngine.syncNow();
}

function chunkPaths(): string[] {
  return [...store.keys()].filter((p) => p.startsWith(CHUNKS_PREFIX)).sort();
}

function signIn(uid: string) {
  authHolder.currentUser = { uid, getIdToken: async () => 'tok' };
}

beforeEach(async () => {
  SyncEngine.stop();
  store.clear();
  chunkWriteLog.length = 0;
  chunkDeleteLog.length = 0;
  for (const key of Object.keys(supaCaptured)) delete supaCaptured[key];
  authHolder.currentUser = null;
  await db.matches.clear();
  await db.match_events.clear();
  await db.sync_queue.clear();
  await db.app_metadata.clear();
  await db.sync_meta.clear();
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co');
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

// ─── Pure chunk math ─────────────────────────────────────────

describe('Wave Y2 — chunk split / checksum / assembly (pure)', () => {
  it('splits 250 events into 3 version-range chunks and reassembles losslessly', () => {
    const events = makeEvents(250);
    const chunks = splitEventsIntoChunks(events);
    expect(chunks.map((c) => c.chunkId)).toEqual(['v000000', 'v000100', 'v000200']);
    expect(chunks.map((c) => [c.fromVersion, c.toVersion])).toEqual([
      [1, 100],
      [101, 200],
      [201, 300],
    ]);
    expect(chunks.map((c) => c.events.length)).toEqual([100, 100, 50]);

    const reassembled = assembleEventChunks(
      chunks.map((c) => ({
        fromVersion: c.fromVersion,
        toVersion: c.toVersion,
        events: c.events,
        checksum: c.checksum,
        updatedAtMs: 1,
      })),
    );
    expect(reassembled).toEqual(events);
  });

  it('assigns by version RANGE: gaps stay in their own chunk, nothing shifts', () => {
    // Versions 3 and 100 were undone (spliced out) on the device.
    const events = [evt(1), evt(2), evt(4), evt(101), evt(250)];
    const chunks = splitEventsIntoChunks(events);
    expect(chunks.map((c) => c.chunkId)).toEqual(['v000000', 'v000100', 'v000200']);
    expect(chunks[0].events.map((e: any) => e.version)).toEqual([1, 2, 4]);
    expect(chunks[1].events.map((e: any) => e.version)).toEqual([101]);
    expect(chunks[2].events.map((e: any) => e.version)).toEqual([250]);
  });

  it('checksum is key-order independent and mutation sensitive', () => {
    const a = [{ eventId: 'e1', version: 1, payload: { runs: 1, wide: false } }];
    const b = [{ payload: { wide: false, runs: 1 }, version: 1, eventId: 'e1' }];
    expect(chunkChecksum(a)).toBe(chunkChecksum(b));
    // The editHistoricalBall case: same event, payload mutated in place.
    const c = [{ eventId: 'e1', version: 1, payload: { runs: 4, wide: false } }];
    expect(chunkChecksum(c)).not.toBe(chunkChecksum(a));
  });

  it('assembly ignores malformed chunk documents and dedupes by eventId', () => {
    const assembled = assembleEventChunks([
      null,
      { fromVersion: 'soon', events: [evt(9)] } as any,
      { fromVersion: 101, toVersion: 200, events: [evt(101)] },
      { fromVersion: 1, toVersion: 100, events: [evt(1), evt(2)] },
      // A duplicated doc (double write race) must not double the log.
      { fromVersion: 1, toVersion: 100, events: [evt(1), evt(2)] },
    ]);
    expect((assembled as any[]).map((e) => e.eventId)).toEqual(['ev_1', 'ev_2', 'ev_101']);
  });

  it('chunk payloads stay ≤200 KB by construction, even with fat events', () => {
    const fat = Array.from({ length: 100 }, (_, i) =>
      evt(i + 1, { payload: { note: 'x'.repeat(1500), ballIndex: i } }),
    );
    const [chunk] = splitEventsIntoChunks(fat);
    const docBytes = utf8ByteLength(
      JSON.stringify({
        fromVersion: chunk.fromVersion,
        toVersion: chunk.toVersion,
        events: chunk.events,
        checksum: chunk.checksum,
        updatedAtMs: Date.now(),
      }),
    );
    expect(docBytes).toBeLessThanOrEqual(MAX_CHUNK_BYTES);
  });
});

// ─── Push path ───────────────────────────────────────────────

describe('Wave Y2 — push: light document + checksum-gated chunks', () => {
  it('first push writes a light doc, all chunks, and the meta; Supabase keeps the full mirror', async () => {
    signIn(OWNER);
    const record = await seedLocalMatch(makeEvents(250));
    await pushMatch(record);

    const doc = store.get(MATCH_PATH)!;
    expect(doc).toBeTruthy();
    expect('events' in doc.scorecard_data).toBe(false);
    expect(doc.scorecard_data.teamA).toBe('Lions');

    expect(chunkPaths()).toEqual([
      `${CHUNKS_PREFIX}v000000`,
      `${CHUNKS_PREFIX}v000100`,
      `${CHUNKS_PREFIX}v000200`,
    ]);
    const first = store.get(`${CHUNKS_PREFIX}v000000`)!;
    expect(first.fromVersion).toBe(1);
    expect(first.toVersion).toBe(100);
    expect(first.events).toHaveLength(100);
    expect(first.checksum).toBe(chunkChecksum(first.events));

    const meta = await db.sync_meta.get(MATCH_ID);
    expect(Object.keys(meta!.chunkChecksums).sort()).toEqual([
      'v000000',
      'v000100',
      'v000200',
    ]);
    expect(meta!.chunkChecksums['v000000']).toBe(first.checksum);

    // The mirror divergence: Supabase still receives the FULL
    // payload with the embedded event list.
    expect(supaCaptured.matches?.scorecard_data?.events).toHaveLength(250);
  });

  it('second push with an unchanged log uploads ZERO chunks', async () => {
    signIn(OWNER);
    const record = await seedLocalMatch(makeEvents(120));
    await pushMatch(record);
    expect(chunkWriteLog.length).toBe(2);

    chunkWriteLog.length = 0;
    await pushMatch(makeScorecard({ updatedAt: '2026-12-04T01:00:00.000Z' }));
    expect(chunkWriteLog).toEqual([]);
    expect(chunkDeleteLog).toEqual([]);
  });

  it('an in-place edit deep in the log re-uploads only its chunk (plus the grown tail)', async () => {
    signIn(OWNER);
    await seedLocalMatch(makeEvents(250));
    await pushMatch(makeScorecard());
    chunkWriteLog.length = 0;

    // editHistoricalBall: version 37's payload mutates IN PLACE
    // (same eventId, same version), and a compensating
    // BALL_EDITED lands at the tail.
    const edited = evt(37, { payload: { runs: 4, ballIndex: 37 } });
    await db.match_events.put(edited as any);
    await db.match_events.put(
      evt(251, { type: 'BALL_EDITED', payload: { ballIndex: 37 } }) as any,
    );
    await pushMatch(makeScorecard({ updatedAt: '2026-12-04T02:00:00.000Z' }));

    expect([...chunkWriteLog].sort()).toEqual([
      `${CHUNKS_PREFIX}v000000`,
      `${CHUNKS_PREFIX}v000200`,
    ]);
    const first = store.get(`${CHUNKS_PREFIX}v000000`)!;
    expect((first.events[36] as any).payload.runs).toBe(4);
  });

  it('undoing the only event of a range deletes that chunk from the cloud', async () => {
    signIn(OWNER);
    await seedLocalMatch(makeEvents(101));
    await pushMatch(makeScorecard());
    expect(chunkPaths()).toHaveLength(2);
    chunkWriteLog.length = 0;

    // undo() splices version 101 out of the local log.
    await db.match_events.delete('ev_101');
    await pushMatch(makeScorecard({ updatedAt: '2026-12-04T03:00:00.000Z' }));

    expect(chunkPaths()).toEqual([`${CHUNKS_PREFIX}v000000`]);
    expect(chunkDeleteLog).toEqual([`${CHUNKS_PREFIX}v000100`]);
    const meta = await db.sync_meta.get(MATCH_ID);
    expect(Object.keys(meta!.chunkChecksums)).toEqual(['v000000']);
  });

  it('migration: the first Y2 push of a pre-Y2 match lights the doc and uploads the full chunk set', async () => {
    signIn(OWNER);
    const events = makeEvents(150);
    // Pre-Y2 cloud state: events embedded in scorecard_data.
    store.set(MATCH_PATH, {
      id: MATCH_ID,
      userId: OWNER,
      teamA: 'Lions',
      teamB: 'Tigers',
      totalOvers: 20,
      status: 'ONGOING',
      currentInnings: 1,
      isPublic: false,
      createdAt: '2026-12-04T00:00:00.000Z',
      updatedAt: '2026-12-04T00:00:00.000Z',
      scorecard_data: { ...makeScorecard(), events },
    });
    const record = await seedLocalMatch(events, {
      updatedAt: '2026-12-04T04:00:00.000Z',
    });
    await pushMatch(record);

    const doc = store.get(MATCH_PATH)!;
    expect('events' in doc.scorecard_data).toBe(false);
    expect(chunkPaths()).toEqual([
      `${CHUNKS_PREFIX}v000000`,
      `${CHUNKS_PREFIX}v000100`,
    ]);
    const totalChunked = chunkPaths().reduce(
      (n, p) => n + (store.get(p)!.events as unknown[]).length,
      0,
    );
    expect(totalChunked).toBe(150);
  });
});

// ─── Pull path (dual-read) ───────────────────────────────────

describe('Wave Y2 — pull: dual-read with chunks authoritative', () => {
  function cloudDoc(scorecardOverrides: Record<string, any> = {}) {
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
      scorecard_data: makeScorecard({
        updatedAt: '2026-12-05T00:00:00.000Z',
        ...scorecardOverrides,
      }),
    };
  }

  it('embedded-only (pre-Y2 document) restores its events', async () => {
    signIn(OWNER);
    const events = [evt(1), evt(2)];
    store.set(MATCH_PATH, cloudDoc({ events }));

    await SyncEngine.syncNow();

    const local = await db.match_events.where('matchId').equals(MATCH_ID).toArray();
    expect(local.map((e) => e.eventId).sort()).toEqual(['ev_1', 'ev_2']);
  });

  it('chunks-only (light document) reassembles the full log in version order', async () => {
    signIn(OWNER);
    store.set(MATCH_PATH, cloudDoc());
    const events = makeEvents(150);
    // Seed the chunks out of order — reassembly must sort.
    store.set(`${CHUNKS_PREFIX}v000100`, {
      fromVersion: 101,
      toVersion: 200,
      events: events.slice(100),
      checksum: 'x',
      updatedAtMs: Date.now(),
    });
    store.set(`${CHUNKS_PREFIX}v000000`, {
      fromVersion: 1,
      toVersion: 100,
      events: events.slice(0, 100),
      checksum: 'y',
      updatedAtMs: Date.now(),
    });

    await SyncEngine.syncNow();

    const local = await db.match_events.where('matchId').equals(MATCH_ID).sortBy('version');
    expect(local).toHaveLength(150);
    expect(local[0].eventId).toBe('ev_1');
    expect(local[149].eventId).toBe('ev_150');
  });

  it('both present: chunks win, the stale embedded copy is stripped and converged away', async () => {
    signIn(OWNER);
    const stale = evt(1, { payload: { runs: 99, ballIndex: 1 } });
    store.set(MATCH_PATH, cloudDoc({ events: [stale] }));
    const fresh = [evt(1), evt(2)];
    store.set(`${CHUNKS_PREFIX}v000000`, {
      fromVersion: 1,
      toVersion: 100,
      events: fresh,
      checksum: 'z',
      updatedAtMs: Date.now(),
    });
    // Local device holds the stale log from an earlier pull.
    await seedLocalMatch([stale], { updatedAt: '2026-12-04T00:00:00.000Z' });

    await SyncEngine.syncNow();

    const local = await db.match_events.where('matchId').equals(MATCH_ID).sortBy('version');
    expect(local.map((e) => e.eventId)).toEqual(['ev_1', 'ev_2']);
    expect((local[0] as any).payload.runs).toBe(0);
    // The restored record carries no embedded log any more.
    const record = await db.matches.get(MATCH_ID);
    expect((record as any).events).toBeUndefined();
  });
});

// ─── Size guard ──────────────────────────────────────────────

describe('Wave Y2 — match document size guard', () => {
  it('refuses a >800 KB document before the network, reports it, and leaves a clear op error', async () => {
    signIn(OWNER);
    const record = await seedLocalMatch(makeEvents(3), {
      venue: 'x'.repeat(MATCH_DOC_SIZE_GUARD_BYTES + 100_000),
    });
    await SyncEngine.queueMutation('UPSERT_MATCH', record, MATCH_ID);
    await SyncEngine.syncNow();

    expect(store.get(MATCH_PATH)).toBeUndefined();
    expect(chunkPaths()).toEqual([]);
    const op = (await db.sync_queue.toArray()).find((o) => o.entityId === MATCH_ID);
    expect(op?.errorMessage).toContain('size guard');
    expect(reportError).toHaveBeenCalledWith(
      expect.any(Error),
      'SyncEngine.UPSERT_MATCH.sizeGuard',
    );
  });
});

// ─── Dexie v5 ────────────────────────────────────────────────

describe('Wave Y2 — Dexie schema v5 sync_meta', () => {
  it('opens at version 5 and round-trips chunk checksums', async () => {
    expect(db.verno).toBe(5);
    await db.sync_meta.put({
      matchId: MATCH_ID,
      chunkChecksums: { v000000: 'deadbeef' },
      updatedAt: '2026-12-05T00:00:00.000Z',
    });
    const meta = await db.sync_meta.get(MATCH_ID);
    expect(meta?.chunkChecksums).toEqual({ v000000: 'deadbeef' });
  });
});

// ─── Account deletion: Supabase addendum ─────────────────────

describe('Wave Y2 — AccountDeletionService Supabase mirror attempt', () => {
  function makeDeps(
    order: string[],
    overrides: Partial<AccountDeletionDeps> = {},
  ): AccountDeletionDeps {
    return {
      currentUid: () => 'uid_1',
      wipeLocal: async () => { order.push('wipe'); },
      deleteOwnedCollection: async (collection) => { order.push(collection); return 0; },
      deleteOwnedLiveMatches: async () => { order.push('liveMatches'); return 0; },
      deleteUserDoc: async () => { order.push('profile'); },
      deleteSupabaseMirror: async () => { order.push('supabaseMirror'); },
      // Bug Hunt 6 BH6-46: tri-state seam — 'deleted' is the
      // success case this mock always modelled (was `true`).
      deletePushSubscription: async () => { order.push('push'); return 'deleted' as const; },
      deleteAuthUser: async () => { order.push('authDelete'); },
      signOut: async () => { order.push('signOut'); },
      ...overrides,
    };
  }

  it('attempts the mirror delete after the Firestore gate, before push/auth', async () => {
    const order: string[] = [];
    const result = await AccountDeletionService.deleteAccount(makeDeps(order));
    expect(result).toEqual({ status: 'deleted' });
    expect(order).toEqual([
      'wipe', 'matches', 'liveMatches', 'teams', 'tournaments', 'grounds',
      'profile', 'supabaseMirror', 'push', 'authDelete', 'signOut',
    ]);
  });

  it('a mirror failure is a warning — deletion still completes', async () => {
    const order: string[] = [];
    const deps = makeDeps(order, {
      deleteSupabaseMirror: async () => {
        order.push('supabaseMirror');
        throw new Error('mirror unreachable');
      },
    });
    const result = await AccountDeletionService.deleteAccount(deps);
    expect(result).toEqual({ status: 'deleted', warnings: ['supabaseMirror'] });
    expect(order).toContain('authDelete');
    expect(order).toContain('signOut');
  });

  it('a Firestore failure stops the flow before the mirror attempt', async () => {
    const order: string[] = [];
    const deps = makeDeps(order, {
      deleteOwnedCollection: async (collection) => {
        order.push(collection);
        if (collection === 'matches') throw new Error('firestore down');
        return 0;
      },
    });
    const result = await AccountDeletionService.deleteAccount(deps);
    expect(result.status).toBe('cloud-delete-failed');
    expect(order).not.toContain('supabaseMirror');
    expect(order).not.toContain('authDelete');
  });
});
