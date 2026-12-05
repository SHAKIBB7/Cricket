/**
 * Bug Hunt 6 — FIX WAVE 4: chunked event sync (Y2-V1..V5).
 *
 *  - BH6-12: emptied chunk ranges are reconciled against the
 *    CLOUD chunk list at push time, not only against this
 *    device's sync_meta — a fresh/second device can delete a
 *    range it emptied, so undone events stop resurrecting.
 *  - BH6-13: a partial chunk set is never authoritative on
 *    pull. The pusher stamps the chunk-document count into the
 *    light payload's scorecard_data (_eventChunkCount, a
 *    wire-only field — the local record stays clean); a set
 *    is authoritative only when its ranges are continuous
 *    from v000000 AND (when stamped) its document count
 *    matches. Incomplete → no cloud events: nothing installed,
 *    nothing locally deleted.
 *  - BH6-33: canonicalStringify distinguishes NaN / Infinity /
 *    -Infinity / null (bare sentinels) and Dates (epoch-ms),
 *    so an in-place edit touching only such a value changes
 *    the chunk checksum and re-uploads.
 *  - BH6-34: splitEventsIntoChunks never emits a >100-event
 *    chunk: duplicate/version-less version overflow falls
 *    back to position-based chunking for the whole log, and
 *    assembly reproduces the original sequence exactly.
 *  - BH6-49: MAX_CHUNK_BYTES is enforced at runtime:
 *    oversized ranges are byte-split by event count into
 *    several grid-valid documents; a single event over the
 *    cap fails the op BEFORE any Firestore write, with a
 *    clear reported error.
 *
 * Firestore is the same in-memory, path-aware mock shape as
 * the Wave Y2 suite.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { db } from '../infrastructure/database/dexie-db';
import { SyncEngine } from '../infrastructure/sync/SyncEngine';
import {
  assembleEventChunks,
  canonicalStringify,
  chunkChecksum,
  chunkSetIsAuthoritative,
  planEventChunkWrites,
  splitEventsIntoChunks,
  utf8ByteLength,
  MAX_CHUNK_BYTES,
  EVENT_CHUNK_COUNT_KEY,
} from '../infrastructure/sync/eventChunks';
import { reportError } from '../lib/errorReporter';
import type { MatchScorecard } from '../domain/cricket/types';

vi.mock('../lib/errorReporter', async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, reportError: vi.fn() };
});

const OWNER = 'uid-owner';
const MATCH_ID = 'match_bh6_wave4';
const MATCH_PATH = `matches/${MATCH_ID}`;
const CHUNKS_PREFIX = `${MATCH_PATH}/eventChunks/`;

const { store, authHolder, DELETE_FIELD, chunkWriteLog, chunkDeleteLog, supaCaptured } =
  vi.hoisted(() => {
    class DeleteFieldSentinel {
      readonly marker = 'bh6w4-delete-field';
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
    arrayUnion: vi.fn((value: any) => ({ __bh6w4ArrayUnion: value })),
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
        // Deep copy: real Firestore deserializes a fresh object
        // per read — pull paths mutate what they read (stripping
        // wire-only fields), and that must not reach the store.
        data: () => (data ? JSON.parse(JSON.stringify(data)) : data),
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
          data: () => JSON.parse(JSON.stringify(store.get(p))),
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

function seedChunkDoc(chunkId: string, events: unknown[]) {
  const first = events[0] as any;
  const rangeStart = Math.floor(((first?.version ?? 1) - 1) / 100) * 100;
  store.set(`${CHUNKS_PREFIX}${chunkId}`, {
    fromVersion: rangeStart + 1,
    toVersion: rangeStart + 100,
    events,
    checksum: chunkChecksum(events),
    updatedAtMs: Date.now(),
  });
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

// ─── BH6-33: canonical serialization sentinels ───────────────

describe('BH6-33 — canonicalStringify distinguishes non-finite numbers and Dates', () => {
  it('NaN, Infinity, -Infinity and null produce four different checksums', () => {
    const sums = [
      chunkChecksum([{ x: NaN }]),
      chunkChecksum([{ x: Infinity }]),
      chunkChecksum([{ x: -Infinity }]),
      chunkChecksum([{ x: null }]),
    ];
    expect(new Set(sums).size).toBe(4);
  });

  it('an in-place edit that only turns NaN into null changes the chunk checksum', () => {
    const before = chunkChecksum([{ eventId: 'e1', version: 1, payload: { par: NaN } }]);
    const after = chunkChecksum([{ eventId: 'e1', version: 1, payload: { par: null } }]);
    expect(after).not.toBe(before);
  });

  it('two different Dates canonicalize differently; the same instant identically', () => {
    expect(canonicalStringify({ at: new Date(1_000) })).not.toBe(
      canonicalStringify({ at: new Date(2_000) }),
    );
    expect(canonicalStringify({ at: new Date(1_500) })).toBe(
      canonicalStringify({ at: new Date(1_500) }),
    );
    // A Date no longer collapses to the empty-object form.
    expect(canonicalStringify({ at: new Date(1_000) })).not.toBe(
      canonicalStringify({ at: {} }),
    );
  });

  it('finite values serialize exactly as before', () => {
    expect(canonicalStringify({ a: 1.5, b: 'x', c: true, d: null })).toBe(
      '{"a":1.5,"b":"x","c":true,"d":null}',
    );
    expect(canonicalStringify([1, 'a'])).toBe('[1,"a"]');
  });
});

// ─── BH6-34: position fallback ───────────────────────────────

describe('BH6-34 — split never emits a >100-event chunk (position fallback)', () => {
  it('150 events with versions cycling 1–50 chunk by position, grid-valid, and reassemble in original order', () => {
    const events = Array.from({ length: 150 }, (_, i) => ({
      eventId: `cyc_${i}`,
      matchId: MATCH_ID,
      version: (i % 50) + 1,
      timestamp: 1764800000000 + i,
      type: 'BALL_SCORED',
      payload: { ballIndex: i },
    }));
    const chunks = splitEventsIntoChunks(events);
    expect(chunks.length).toBe(2);
    for (const chunk of chunks) {
      expect(chunk.events.length).toBeLessThanOrEqual(100);
      expect(chunk.fromVersion % 100).toBe(1);
      expect(chunk.toVersion).toBe(chunk.fromVersion + 99);
    }
    expect(chunks.map((c) => c.events.length)).toEqual([100, 50]);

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

  it('mixed duplicate + version-less overflow also falls back, order preserved', () => {
    const dupes = Array.from({ length: 120 }, (_, i) => ({
      eventId: `dup_${i}`,
      version: 7,
      payload: { ballIndex: i },
    }));
    const versionless = Array.from({ length: 30 }, (_, i) => ({
      eventId: `nov_${i}`,
      payload: { ballIndex: 120 + i },
    }));
    const events: unknown[] = [...dupes, ...versionless];
    const chunks = splitEventsIntoChunks(events);
    for (const chunk of chunks) {
      expect(chunk.events.length).toBeLessThanOrEqual(100);
      expect(chunk.fromVersion % 100).toBe(1);
      expect(chunk.toVersion).toBe(chunk.fromVersion + 99);
    }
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

  it('a well-formed log still takes the version path, and the plan keeps the range ids', () => {
    const events = makeEvents(250);
    const chunks = splitEventsIntoChunks(events);
    expect(chunks.map((c) => c.chunkId)).toEqual(['v000000', 'v000100', 'v000200']);
    const plan = planEventChunkWrites(events);
    expect(plan.map((p) => p.docId)).toEqual(['v000000', 'v000100', 'v000200']);
    expect(plan.map((p) => p.events.length)).toEqual([100, 100, 50]);
  });
});

// ─── BH6-13 (pure): completeness assessment ──────────────────

describe('BH6-13 — chunkSetIsAuthoritative', () => {
  const doc = (fromVersion: number, events: unknown[] = [evt(fromVersion)]) => ({
    fromVersion,
    toVersion: fromVersion + 99,
    events,
    checksum: 'x',
    updatedAtMs: 1,
  });

  it('complete continuous set with a matching stamp is authoritative', () => {
    expect(chunkSetIsAuthoritative([doc(1), doc(101)], 2)).toBe(true);
  });

  it('count mismatch against the stamp is NOT authoritative (mid-push)', () => {
    expect(chunkSetIsAuthoritative([doc(1)], 3)).toBe(false);
    expect(chunkSetIsAuthoritative([doc(1), doc(101), doc(201)], 2)).toBe(false);
  });

  it('a gap is NOT authoritative even when the count matches', () => {
    expect(chunkSetIsAuthoritative([doc(1), doc(201)], 2)).toBe(false);
  });

  it('a missing head range is NOT authoritative', () => {
    expect(chunkSetIsAuthoritative([doc(101)], 1)).toBe(false);
  });

  it('legacy documents without a stamp fall back to continuity alone', () => {
    expect(chunkSetIsAuthoritative([doc(1), doc(101)])).toBe(true);
    expect(chunkSetIsAuthoritative([doc(1), doc(201)])).toBe(false);
  });

  it('byte-split sets (several documents sharing one range) count documents, not ranges', () => {
    const docs = [doc(1), doc(1, [evt(2)]), doc(101)];
    expect(chunkSetIsAuthoritative(docs, 3)).toBe(true);
    expect(chunkSetIsAuthoritative(docs, 2)).toBe(false);
  });

  it('no usable documents is never authoritative', () => {
    expect(chunkSetIsAuthoritative([], 0)).toBe(false);
    expect(chunkSetIsAuthoritative([null, { fromVersion: 'soon' } as any])).toBe(false);
  });
});

// ─── BH6-49 (pure): byte-split planning ──────────────────────

describe('BH6-49 — planEventChunkWrites enforces MAX_CHUNK_BYTES', () => {
  const fatEvent = (version: number, noteChars: number) =>
    evt(version, { payload: { note: 'x'.repeat(noteChars), ballIndex: version } });

  function plannedDocBytes(p: { fromVersion: number; toVersion: number; events: unknown[]; checksum: string }) {
    return utf8ByteLength(
      JSON.stringify({
        fromVersion: p.fromVersion,
        toVersion: p.toVersion,
        events: p.events,
        checksum: p.checksum,
        updatedAtMs: 9_999_999_999_999,
      }),
    );
  }

  it('splits an oversized range by event count until every document fits', () => {
    const events = Array.from({ length: 100 }, (_, i) => fatEvent(i + 1, 20_000));
    const plan = planEventChunkWrites(events);
    expect(plan.length).toBeGreaterThan(1);
    expect(plan[0].docId).toBe('v000000');
    expect(plan[1].docId).toBe('v000000_002');
    for (const part of plan) {
      expect(part.fromVersion).toBe(1);
      expect(part.toVersion).toBe(100);
      expect(part.events.length).toBeLessThanOrEqual(100);
      expect(plannedDocBytes(part)).toBeLessThanOrEqual(MAX_CHUNK_BYTES);
    }
    expect(plan.reduce((n, p) => n + p.events.length, 0)).toBe(100);
    // Assembly over the split documents reproduces the log.
    const reassembled = assembleEventChunks(
      plan.map((p) => ({
        fromVersion: p.fromVersion,
        toVersion: p.toVersion,
        events: p.events,
        checksum: p.checksum,
        updatedAtMs: 1,
      })),
    );
    expect(reassembled).toEqual(events);
  });

  it('throws for a single event that can never fit a chunk document', () => {
    const events = [evt(1), fatEvent(2, MAX_CHUNK_BYTES + 50_000), evt(3)];
    expect(() => planEventChunkWrites(events)).toThrow(/single event in chunk v000000/);
  });
});

// ─── BH6-12: fresh-device emptied-range deletion ─────────────

describe('BH6-12 — a device with EMPTY sync_meta can delete an emptied range', () => {
  it('device B undoes the whole v000100 range; the cloud chunk is deleted and never resurrects', async () => {
    signIn(OWNER);
    // Device A syncs 150 events (two chunks).
    await seedLocalMatch(makeEvents(150));
    await pushMatch(makeScorecard());
    expect(chunkPaths()).toEqual([
      `${CHUNKS_PREFIX}v000000`,
      `${CHUNKS_PREFIX}v000100`,
    ]);

    // Device B: same account, fresh install — it holds the
    // match (pulled earlier in its own lifecycle) but its
    // sync_meta is EMPTY: it never pushed chunks itself.
    await db.sync_meta.delete(MATCH_ID);
    expect(await db.sync_meta.get(MATCH_ID)).toBeUndefined();

    // On device B the whole v000100 range is undone.
    const tail = await db.match_events
      .where('matchId')
      .equals(MATCH_ID)
      .and((e: any) => e.version > 100)
      .toArray();
    await db.match_events.bulkDelete(tail.map((e: any) => e.eventId));
    chunkDeleteLog.length = 0;

    await pushMatch(makeScorecard({ updatedAt: '2026-12-04T05:00:00.000Z' }));

    // The cloud v000100 document is GONE (BH6-12: the old
    // meta-driven deletion could never remove it from here).
    expect(chunkPaths()).toEqual([`${CHUNKS_PREFIX}v000000`]);
    expect(chunkDeleteLog).toEqual([`${CHUNKS_PREFIX}v000100`]);
    const doc = store.get(MATCH_PATH)!;
    expect(doc.scorecard_data[EVENT_CHUNK_COUNT_KEY]).toBe(1);

    // A subsequent fresh pull assembles exactly 100 events —
    // no resurrection of the undone range.
    await db.matches.clear();
    await db.match_events.clear();
    await SyncEngine.syncNow();
    const local = await db.match_events.where('matchId').equals(MATCH_ID).sortBy('version');
    expect(local).toHaveLength(100);
    expect(local[99].eventId).toBe('ev_100');
  });
});

// ─── BH6-13: pull completeness ───────────────────────────────

describe('BH6-13 — pull: partial chunk sets are never authoritative', () => {
  it('(i) mid-push pull (stamp 3, only 1 chunk landed) preserves the puller\u2019s 250 local events', async () => {
    signIn(OWNER);
    // Puller holds the full 250-event log locally.
    await seedLocalMatch(makeEvents(250));
    // Cloud: the pusher wrote the light document (stamp = 3)
    // and only the first chunk before the pull lands.
    store.set(MATCH_PATH, cloudDoc({ [EVENT_CHUNK_COUNT_KEY]: 3 }));
    seedChunkDoc('v000000', makeEvents(100));

    await SyncEngine.syncNow();

    const local = await db.match_events.where('matchId').equals(MATCH_ID).toArray();
    expect(local).toHaveLength(250);
    expect(local.map((e) => e.eventId)).toContain('ev_250');
    // The installed record carries no wire-only stamp.
    const record = await db.matches.get(MATCH_ID);
    expect((record as any)[EVENT_CHUNK_COUNT_KEY]).toBeUndefined();
  });

  it('(ii) a gap set (v000000 + v000200, stamp 3) is not installed over a fuller local log', async () => {
    signIn(OWNER);
    await seedLocalMatch(makeEvents(250));
    store.set(MATCH_PATH, cloudDoc({ [EVENT_CHUNK_COUNT_KEY]: 3 }));
    seedChunkDoc('v000000', makeEvents(100));
    seedChunkDoc('v000200', makeEvents(50, 201));

    await SyncEngine.syncNow();

    const local = await db.match_events.where('matchId').equals(MATCH_ID).toArray();
    expect(local).toHaveLength(250);
    expect(local.map((e) => e.eventId)).toContain('ev_150');
  });

  it('(iii) a complete stamped set is authoritative and installs cleanly', async () => {
    signIn(OWNER);
    store.set(MATCH_PATH, cloudDoc({ [EVENT_CHUNK_COUNT_KEY]: 2 }));
    seedChunkDoc('v000000', makeEvents(100));
    seedChunkDoc('v000100', makeEvents(50, 101));

    await SyncEngine.syncNow();

    const local = await db.match_events.where('matchId').equals(MATCH_ID).sortBy('version');
    expect(local).toHaveLength(150);
    expect(local[149].eventId).toBe('ev_150');
    const record = await db.matches.get(MATCH_ID);
    expect((record as any)[EVENT_CHUNK_COUNT_KEY]).toBeUndefined();
    expect((record as any).events).toBeUndefined();
  });

  it('(iv) a legacy document without a stamp installs a continuous set', async () => {
    signIn(OWNER);
    store.set(MATCH_PATH, cloudDoc());
    seedChunkDoc('v000000', makeEvents(100));
    seedChunkDoc('v000100', makeEvents(50, 101));

    await SyncEngine.syncNow();

    const local = await db.match_events.where('matchId').equals(MATCH_ID).sortBy('version');
    expect(local).toHaveLength(150);
    expect(local[0].eventId).toBe('ev_1');
  });

  it('a normal push stamps the chunk count on the light document only', async () => {
    signIn(OWNER);
    const record = await seedLocalMatch(makeEvents(150));
    await pushMatch(record);

    const doc = store.get(MATCH_PATH)!;
    expect(doc.scorecard_data[EVENT_CHUNK_COUNT_KEY]).toBe(2);
    // The local Dexie record stays clean…
    const local = await db.matches.get(MATCH_ID);
    expect((local as any)[EVENT_CHUNK_COUNT_KEY]).toBeUndefined();
    // …and the Supabase mirror payload carries no stamp either.
    expect(
      (supaCaptured.matches?.scorecard_data as any)?.[EVENT_CHUNK_COUNT_KEY],
    ).toBeUndefined();
    expect(supaCaptured.matches?.scorecard_data?.events).toHaveLength(150);
  });
});

// ─── BH6-49: runtime byte enforcement ────────────────────────

describe('BH6-49 — push: byte-split chunks and the pre-network single-event failure', () => {
  it('100 fat events (20 KB payloads) sync as several documents, none over the cap, and pull back whole', async () => {
    signIn(OWNER);
    const events = Array.from({ length: 100 }, (_, i) =>
      evt(i + 1, { payload: { note: 'x'.repeat(20_000), ballIndex: i + 1 } }),
    );
    const record = await seedLocalMatch(events);
    await pushMatch(record);

    const paths = chunkPaths();
    expect(paths.length).toBeGreaterThan(1);
    let total = 0;
    for (const path of paths) {
      const docData = store.get(path)!;
      expect(docData.events.length).toBeLessThanOrEqual(100);
      expect(utf8ByteLength(JSON.stringify(docData))).toBeLessThanOrEqual(MAX_CHUNK_BYTES);
      total += docData.events.length;
    }
    expect(total).toBe(100);
    const doc = store.get(MATCH_PATH)!;
    expect(doc.scorecard_data[EVENT_CHUNK_COUNT_KEY]).toBe(paths.length);

    // A fresh pull reassembles all 100 events in order.
    await db.matches.clear();
    await db.match_events.clear();
    await db.sync_meta.clear();
    await SyncEngine.syncNow();
    const local = await db.match_events.where('matchId').equals(MATCH_ID).sortBy('version');
    expect(local).toHaveLength(100);
    expect(local[0].eventId).toBe('ev_1');
    expect(local[99].eventId).toBe('ev_100');
  });

  it('a single event over the cap fails the op BEFORE any Firestore write, with a clear reported error', async () => {
    signIn(OWNER);
    const events = [
      evt(1),
      evt(2, { payload: { note: 'x'.repeat(MAX_CHUNK_BYTES + 50_000), ballIndex: 2 } }),
      evt(3),
    ];
    const record = await seedLocalMatch(events);
    await SyncEngine.queueMutation('UPSERT_MATCH', record, MATCH_ID);
    await SyncEngine.syncNow();

    // No Firestore write of this op landed — neither the match
    // document nor any chunk — and the failure is diagnosable:
    // a clear op error naming the match and the chunk cap, and
    // a reportError at the guard site.
    expect(store.get(MATCH_PATH)).toBeUndefined();
    expect(chunkPaths()).toEqual([]);
    let op = (await db.sync_queue.toArray()).find((o) => o.entityId === MATCH_ID);
    expect(op?.errorMessage).toContain(MATCH_ID);
    expect(op?.errorMessage).toContain('chunk');
    expect(reportError).toHaveBeenCalledWith(
      expect.any(Error),
      'SyncEngine.UPSERT_MATCH.chunkSizeGuard',
    );

    // The failure is deterministic (it precedes the network),
    // so retries exhaust the attempt budget and the op parks
    // FAILED with the same clear error — never a server rejection.
    for (let i = 0; i < 5; i++) {
      await SyncEngine.syncNow();
    }
    op = (await db.sync_queue.toArray()).find((o) => o.entityId === MATCH_ID);
    expect(op?.status).toBe('FAILED');
    expect(op?.errorMessage).toContain('chunk');
    expect(store.get(MATCH_PATH)).toBeUndefined();
    expect(chunkPaths()).toEqual([]);
  });
});
