/**
 * Offline-First Phase B3 — cursor-paginated pulls.
 *
 * Before this phase, every pull section of
 * SyncEngine.pullRemoteChanges read the caller's FULL remote
 * collections on every sync cycle; per-record stamp checks
 * skipped processing but never the reads. B3 persists a
 * per-collection pull cursor (highest record stamp a completed
 * section pass has seen, in app_metadata) and queries only
 * records stamped inside a small overlap window behind the
 * cursor, with the legacy full pull kept as the fallback for
 * first sync, account switch, Clear-Database invalidation and
 * a periodic reconciliation.
 *
 * This suite carries its own STRICT in-memory transports:
 * unlike the older suites' fakes (which ignore range
 * constraints and therefore model a superset-returning
 * transport), these fakes implement Firestore where/orderBy/
 * startAfter semantics and PostgREST eq/gte/range semantics
 * faithfully, and COUNT every document/row a pull reads — the
 * before/after read-count evidence for the phase lives here.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { db } from '../infrastructure/database/dexie-db';
import { SyncEngine, AuthenticatedSession } from '../infrastructure/sync/SyncEngine';

// ── Strict, read-counting Firestore fake ─────────────────────
const { fsStore, fsReads, sbStore, sbReads, authHolder } = vi.hoisted(() => ({
  fsStore: new Map<string, any>(),
  fsReads: { count: 0, byCollection: {} as Record<string, number> },
  sbStore: {
    matches: [] as any[],
    teams: [] as any[],
    tournaments: [] as any[],
  },
  sbReads: { count: 0, byTable: {} as Record<string, number> },
  authHolder: { currentUser: null as any },
}));

function clone<T>(v: T): T {
  if (v === undefined || v === null) return v;
  return JSON.parse(JSON.stringify(v));
}

function docRefFor(path: string): any {
  const segments = path.split('/');
  const parentPath = segments.slice(0, -1).join('/');
  return {
    type: 'doc',
    path,
    id: segments[segments.length - 1],
    parent: {
      type: 'collection',
      path: parentPath,
      name: segments[segments.length - 2],
      parent: segments.length >= 3 ? docRefFor(segments.slice(0, -2).join('/')) : null,
    },
  };
}

function matchOp(actual: any, op: string, val: any): boolean {
  switch (op) {
    case '==':
      return actual === val;
    case '!=':
      return actual !== val;
    case '>':
      return actual !== undefined && actual > val;
    case '>=':
      return actual !== undefined && actual >= val;
    case '<':
      return actual !== undefined && actual < val;
    case '<=':
      return actual !== undefined && actual <= val;
    case 'array-contains':
      return Array.isArray(actual) && actual.includes(val);
    case 'in':
      return Array.isArray(val) && val.includes(actual);
    default:
      return true;
  }
}

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    getFirestore: vi.fn().mockReturnValue({ isStrictFakeFirestore: true }),
    collection: vi.fn((_db: any, ...segments: string[]) => ({
      type: 'collection',
      path: segments.join('/'),
      name: segments[segments.length - 1],
    })),
    collectionGroup: vi.fn((_db: any, name: string) => ({ type: 'collectionGroup', name })),
    doc: vi.fn((_db: any, ...segments: string[]) => docRefFor(segments.join('/'))),
    where: vi.fn((field: string, op: string, val: any) => ({ __where: true, field, op, val })),
    query: vi.fn((ref: any, ...filters: any[]) => ({ type: 'query', ref, filters })),
    orderBy: vi.fn((field: string, dir: string = 'asc') => ({ __orderBy: true, field, dir })),
    startAfter: vi.fn((...values: any[]) => ({ __startAfter: true, values })),
    limit: vi.fn((n: number) => ({ __limit: true, n })),
    deleteField: vi.fn(() => ({ __deleteField: true })),
    setDoc: vi.fn(async (ref: any, data: any, options?: any) => {
      const prev = fsStore.get(ref.path);
      fsStore.set(
        ref.path,
        options?.merge && prev ? { ...prev, ...clone(data) } : clone(data),
      );
    }),
    updateDoc: vi.fn(async (ref: any, data: any) => {
      const prev = fsStore.get(ref.path);
      if (!prev) {
        const err: any = new Error('not-found');
        err.code = 'not-found';
        throw err;
      }
      const next = { ...prev };
      for (const [k, v] of Object.entries(data)) {
        if ((v as any)?.__deleteField) delete next[k];
        else next[k] = clone(v);
      }
      fsStore.set(ref.path, next);
    }),
    deleteDoc: vi.fn(async (ref: any) => {
      fsStore.delete(ref.path);
    }),
    getDoc: vi.fn(async (ref: any) => {
      fsReads.count++;
      const top = ref.path.split('/')[0];
      fsReads.byCollection[top] = (fsReads.byCollection[top] || 0) + 1;
      const data = fsStore.get(ref.path);
      return {
        exists: () => data !== undefined,
        data: () => (data !== undefined ? clone(data) : undefined),
        id: ref.id,
        ref,
      };
    }),
    getDocs: vi.fn(async (queryOrCol: any) => {
      const ref = queryOrCol?.type === 'query' ? queryOrCol.ref : queryOrCol;
      const constraints = queryOrCol?.type === 'query' ? queryOrCol.filters : [];
      let paths: string[] = [];
      if (ref?.type === 'collection') {
        paths = [...fsStore.keys()].filter(
          (p) =>
            p.startsWith(`${ref.path}/`) &&
            p.split('/').length === ref.path.split('/').length + 1,
        );
      } else if (ref?.type === 'collectionGroup') {
        paths = [...fsStore.keys()].filter((p) => {
          const segments = p.split('/');
          return segments[segments.length - 2] === ref.name;
        });
      }
      let entries = paths.map((p) => ({ path: p, data: fsStore.get(p) }));
      const wheres = constraints.filter((c: any) => c?.__where);
      entries = entries.filter((e) =>
        wheres.every((w: any) => matchOp(e.data?.[w.field], w.op, w.val)),
      );
      const orderBys = constraints.filter((c: any) => c?.__orderBy);
      if (orderBys.length > 0) {
        entries.sort((a, b) => {
          for (const ob of orderBys) {
            const av = a.data?.[ob.field];
            const bv = b.data?.[ob.field];
            if (av === bv) continue;
            const cmp = av < bv ? -1 : 1;
            return ob.dir === 'desc' ? -cmp : cmp;
          }
          return 0;
        });
      }
      const startAfter = constraints.find((c: any) => c?.__startAfter);
      if (startAfter && orderBys.length > 0) {
        const firstField = orderBys[0].field;
        const bound = startAfter.values[0];
        entries = entries.filter((e) => e.data?.[firstField] > bound);
      }
      const limitC = constraints.find((c: any) => c?.__limit);
      if (limitC) entries = entries.slice(0, limitC.n);
      fsReads.count += entries.length;
      const topCol =
        ref?.type === 'collectionGroup' ? 'sharing-group' : ref.path.split('/')[0];
      fsReads.byCollection[topCol] = (fsReads.byCollection[topCol] || 0) + entries.length;
      return {
        docs: entries.map((e) => ({
          id: e.path.split('/').pop(),
          data: () => clone(e.data),
          ref: docRefFor(e.path),
        })),
        size: entries.length,
        empty: entries.length === 0,
      };
    }),
  };
});

vi.mock('../infrastructure/auth/firebase', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    firestore: { isStrictFakeFirestore: true },
    checkFirebaseConfigured: vi.fn().mockReturnValue(true),
    auth: {
      get currentUser() {
        return authHolder.currentUser;
      },
    },
  };
});

// ── Strict, read-counting Supabase fake ──────────────────────
function makeSupaQuery(table: string) {
  const state: {
    filters: { field: string; op: string; val: any }[];
    order: { field: string; ascending: boolean } | null;
    range: [number, number] | null;
    mode: 'select' | 'delete';
  } = { filters: [], order: null, range: null, mode: 'select' };
  const q: any = {
    select: () => q,
    order: (field: string, opts?: { ascending?: boolean }) => {
      state.order = { field, ascending: opts?.ascending !== false };
      return q;
    },
    eq: (f: string, v: any) => {
      state.filters.push({ field: f, op: '==', val: v });
      return q;
    },
    gte: (f: string, v: any) => {
      state.filters.push({ field: f, op: '>=', val: v });
      return q;
    },
    gt: (f: string, v: any) => {
      state.filters.push({ field: f, op: '>', val: v });
      return q;
    },
    range: (a: number, b: number) => {
      state.range = [a, b];
      return q;
    },
    limit: () => q,
    delete: () => {
      state.mode = 'delete';
      return q;
    },
    upsert: async (row: any) => {
      const rows = (sbStore as any)[table] as any[];
      const idx = rows.findIndex((r) => r.id === row.id);
      if (idx >= 0) rows[idx] = { ...rows[idx], ...clone(row) };
      else rows.push(clone(row));
      return { error: null };
    },
    then: (resolve: any, reject: any) => {
      try {
        const all = (sbStore as any)[table] as any[];
        const matched = all.filter((r) =>
          state.filters.every((f) => matchOp(r[f.field], f.op, f.val)),
        );
        if (state.mode === 'delete') {
          (sbStore as any)[table] = all.filter((r) => !matched.includes(r));
          return resolve({ data: null, error: null });
        }
        let rows = [...matched];
        if (state.order) {
          const { field, ascending } = state.order;
          rows.sort((a, b) => {
            const av = a[field];
            const bv = b[field];
            if (av === bv) return 0;
            const cmp = av < bv ? -1 : 1;
            return ascending ? cmp : -cmp;
          });
        }
        if (state.range) rows = rows.slice(state.range[0], state.range[1] + 1);
        sbReads.count += rows.length;
        sbReads.byTable[table] = (sbReads.byTable[table] || 0) + rows.length;
        resolve({ data: clone(rows), error: null });
      } catch (e) {
        reject(e);
      }
    },
  };
  return q;
}

vi.mock('../infrastructure/auth/supabase', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    supabase: {
      auth: {
        getSession: vi.fn(async () => ({ data: { session: null } })),
      },
    },
    getSupabaseClient: vi.fn(() => ({
      from: (table: string) => makeSupaQuery(table),
    })),
    setSupabaseAuthToken: vi.fn(),
    checkSupabaseConfigured: vi.fn().mockReturnValue(true),
  };
});

// ── Fixtures ─────────────────────────────────────────────────
const UID = 'u-b3';
const firebaseSession: AuthenticatedSession = { provider: 'firebase', uid: UID, token: 'tok' };
const supabaseSession: AuthenticatedSession = { provider: 'supabase', uid: UID, token: 'tok' };

/** Newest stamp in the seeded archive (per collection). */
const T_NEWEST = '2026-12-06T00:00:00.000Z';
/** Stamp for record i of n: spread over the 30 days before T_NEWEST. */
function spreadStamp(i: number): string {
  if (i === 0) return T_NEWEST;
  const ms = Date.parse(T_NEWEST) - i * 36 * 60 * 60 * 1000; // 36 h apart
  return new Date(ms).toISOString();
}

function validEvent(matchId: string, version: number): any {
  return {
    eventId: `${matchId}-e${version}`,
    matchId,
    type: 'BALL_SCORED',
    version,
    timestamp: 1767225600000 + version,
    payload: { runs: 1 },
  };
}

function seedScorecard(id: string, stamp: string): any {
  return {
    id,
    teamA: 'Alpha XI',
    teamB: 'Beta XI',
    totalOvers: 20,
    currentInnings: 1,
    status: 'ONGOING',
    createdAt: '2026-01-01T10:00:00.000Z',
    updatedAt: stamp,
    userId: UID,
    events: [validEvent(id, 1), validEvent(id, 2)],
  };
}

function seedFirestoreArchive() {
  for (let i = 0; i < 20; i++) {
    const id = `m${i + 1}`;
    const stamp = spreadStamp(i);
    fsStore.set(`matches/${id}`, {
      id,
      userId: UID,
      updatedAt: stamp,
      scorecard_data: seedScorecard(id, stamp),
    });
  }
  for (let i = 0; i < 10; i++) {
    const stamp = spreadStamp(i);
    fsStore.set(`teams/t${i + 1}`, {
      id: `t${i + 1}`,
      userId: UID,
      name: `Team ${i + 1}`,
      captain: '',
      manager: '',
      players: [],
      createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: stamp,
    });
  }
  for (let i = 0; i < 3; i++) {
    const stamp = spreadStamp(i);
    fsStore.set(`tournaments/tr${i + 1}`, {
      id: `tr${i + 1}`,
      userId: UID,
      name: `Cup ${i + 1}`,
      format: 'league',
      teams: ['Alpha XI', 'Beta XI'],
      fixtures: [],
      leagueMeetings: 1,
      matchOvers: 20,
      createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: stamp,
    });
  }
  for (let i = 0; i < 5; i++) {
    const stamp = spreadStamp(i);
    fsStore.set(`grounds/g${i + 1}`, {
      id: `g${i + 1}`,
      userId: UID,
      name: `Ground ${i + 1}`,
      latitude: 23.8,
      longitude: 90.4,
      createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: stamp,
    });
  }
}

function seedSupabaseArchive() {
  for (let i = 0; i < 20; i++) {
    const id = `m${i + 1}`;
    const stamp = spreadStamp(i);
    sbStore.matches.push({
      id,
      user_id: UID,
      updated_at: stamp,
      created_at: '2026-01-01T10:00:00.000Z',
      scorecard_data: seedScorecard(id, stamp),
    });
  }
  for (let i = 0; i < 10; i++) {
    const stamp = spreadStamp(i);
    sbStore.teams.push({
      id: `t${i + 1}`,
      user_id: UID,
      name: `Team ${i + 1}`,
      captain: '',
      manager: '',
      players: [],
      created_at: '2026-01-01T10:00:00.000Z',
      updated_at: stamp,
    });
  }
  for (let i = 0; i < 3; i++) {
    const stamp = spreadStamp(i);
    sbStore.tournaments.push({
      id: `tr${i + 1}`,
      user_id: UID,
      name: `Cup ${i + 1}`,
      format: 'league',
      created_at: '2026-01-01T10:00:00.000Z',
      updated_at: stamp,
      tournament_data: {
        id: `tr${i + 1}`,
        userId: UID,
        name: `Cup ${i + 1}`,
        format: 'league',
        teams: ['Alpha XI', 'Beta XI'],
        fixtures: [],
        leagueMeetings: 1,
        matchOvers: 20,
        createdAt: '2026-01-01T10:00:00.000Z',
        updatedAt: stamp,
      },
    });
  }
}

async function pull(session: AuthenticatedSession) {
  await (SyncEngine as any).pullRemoteChanges(session);
}

function resetFsReads() {
  fsReads.count = 0;
  fsReads.byCollection = {};
}
function resetSbReads() {
  sbReads.count = 0;
  sbReads.byTable = {};
}

beforeEach(async () => {
  fsStore.clear();
  sbStore.matches = [];
  sbStore.teams = [];
  sbStore.tournaments = [];
  resetFsReads();
  resetSbReads();
  authHolder.currentUser = { uid: UID };
  await Promise.all([
    db.matches.clear(),
    db.match_events.clear(),
    db.teams.clear(),
    db.tournaments.clear(),
    db.grounds.clear(),
    db.sync_queue.clear(),
    db.app_metadata.clear(),
    db.sync_meta.clear(),
  ]);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

// ── Read-count measurement ───────────────────────────────────
describe('B3 measurement — reads per pull cycle (seeded archive: 20 matches / 10 teams / 3 tournaments / 5 grounds)', () => {
  it('Firestore: first cycle vs no-change second cycle', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    seedFirestoreArchive();
    resetFsReads();
    await pull(firebaseSession);
    const firstCycle = { ...fsReads.byCollection, TOTAL: fsReads.count };
    // Sanity: the full archive really landed locally.
    expect(await db.matches.count()).toBe(20);
    expect(await db.teams.count()).toBe(10);
    expect(await db.tournaments.count()).toBe(3);
    expect(await db.grounds.count()).toBe(5);

    resetFsReads();
    await pull(firebaseSession);
    const secondCycle = { ...fsReads.byCollection, TOTAL: fsReads.count };
    // eslint-disable-next-line no-console
    console.log('B3-MEASURE firestore firstCycle=', JSON.stringify(firstCycle));
    // eslint-disable-next-line no-console
    console.log('B3-MEASURE firestore noChangeCycle=', JSON.stringify(secondCycle));
    expect(firstCycle.TOTAL).toBe(58);
    // Window re-reads only: the newest match (1 doc + its
    // sharing-state getDoc) + the newest team/tournament/ground.
    expect(secondCycle).toEqual({
      matches: 2,
      'sharing-group': 0,
      teams: 1,
      tournaments: 1,
      grounds: 1,
      TOTAL: 5,
    });
  });


  it('Supabase: first cycle vs no-change second cycle', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://b3.supabase.co');
    seedSupabaseArchive();
    resetSbReads();
    await pull(supabaseSession);
    const firstCycle = { ...sbReads.byTable, TOTAL: sbReads.count };
    expect(await db.matches.count()).toBe(20);
    expect(await db.teams.count()).toBe(10);
    expect(await db.tournaments.count()).toBe(3);

    resetSbReads();
    await pull(supabaseSession);
    const secondCycle = { ...sbReads.byTable, TOTAL: sbReads.count };
    // eslint-disable-next-line no-console
    console.log('B3-MEASURE supabase firstCycle=', JSON.stringify(firstCycle));
    // eslint-disable-next-line no-console
    console.log('B3-MEASURE supabase noChangeCycle=', JSON.stringify(secondCycle));
    expect(firstCycle.TOTAL).toBe(33);
    // Window re-reads only: the newest row of each table.
    expect(secondCycle).toEqual({ matches: 1, teams: 1, tournaments: 1, TOTAL: 3 });
  });
});

// ── Correctness battery ──────────────────────────────────────
const T_EDIT = '2026-12-06T01:00:00.000Z'; // one hour after T_NEWEST

async function cursorRow(scope: string): Promise<any> {
  const row = await db.app_metadata.get(`pull_cursor_v1:${scope}`);
  return row?.value;
}

describe('B3 correctness — window pulls lose nothing', () => {
  it('a remote edit after the cursor is picked up on the next cycle (Firestore match)', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    seedFirestoreArchive();
    await pull(firebaseSession);
    expect((await db.matches.get('m5'))?.teamA).toBe('Alpha XI');

    const doc = fsStore.get('matches/m5');
    doc.updatedAt = T_EDIT;
    doc.scorecard_data = { ...doc.scorecard_data, teamA: 'Edited XI', updatedAt: T_EDIT };
    fsStore.set('matches/m5', doc);

    resetFsReads();
    await pull(firebaseSession);
    expect((await db.matches.get('m5'))?.teamA).toBe('Edited XI');
    // Only the window was read, not the archive.
    expect(fsReads.count).toBeLessThan(10);
  });

  it('a remote edit after the cursor is picked up on the next cycle (Supabase team)', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://b3.supabase.co');
    seedSupabaseArchive();
    await pull(supabaseSession);
    expect((await db.teams.get('t4'))?.name).toBe('Team 4');

    const row = sbStore.teams.find((r) => r.id === 't4');
    row.name = 'Renamed XI';
    row.updated_at = T_EDIT;

    await pull(supabaseSession);
    expect((await db.teams.get('t4'))?.name).toBe('Renamed XI');
  });

  it("a record stamped EXACTLY at the cursor's stamp is picked up on the next cycle", async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    seedFirestoreArchive();
    await pull(firebaseSession);
    expect(await cursorRow('fs-teams')).toMatchObject({ stampMs: Date.parse(T_NEWEST) });
    expect(await db.teams.get('t-late')).toBeUndefined();

    // A new record appears whose stamp equals the cursor stamp
    // (a second device wrote in the same millisecond the
    // cursor's newest record carries).
    fsStore.set('teams/t-late', {
      id: 't-late',
      userId: UID,
      name: 'Late XI',
      captain: '',
      manager: '',
      players: [],
      createdAt: T_NEWEST,
      updatedAt: T_NEWEST,
    });

    await pull(firebaseSession);
    expect((await db.teams.get('t-late'))?.name).toBe('Late XI');
  });

  it('a remote event-log deletion propagates through the window (stale local events removed)', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    seedFirestoreArchive();
    await pull(firebaseSession);
    expect(await db.match_events.where('matchId').equals('m3').count()).toBe(2);

    const doc = fsStore.get('matches/m3');
    doc.updatedAt = T_EDIT;
    doc.scorecard_data = {
      ...doc.scorecard_data,
      updatedAt: T_EDIT,
      events: [validEvent('m3', 1)], // second ball undone remotely
    };
    fsStore.set('matches/m3', doc);

    await pull(firebaseSession);
    expect(await db.match_events.where('matchId').equals('m3').count()).toBe(1);
  });

  it('a remote entity delete is observed without resurrection or error (pre-existing semantics preserved)', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    seedFirestoreArchive();
    await pull(firebaseSession);
    expect(await db.teams.get('t6')).toBeDefined();

    fsStore.delete('teams/t6'); // deleted on another device
    await pull(firebaseSession);
    // The pull does not re-create the remote document (no
    // pull-push resurrection for a record it never saw), and —
    // exactly as with the legacy full pull — the local copy is
    // not force-deleted by a pull.
    expect(fsStore.has('teams/t6')).toBe(false);
    expect(await db.teams.get('t6')).toBeDefined();
  });

  it('a locally deleted record is NOT resurrected by a window pull (D-7 still gates)', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    seedFirestoreArchive();
    await pull(firebaseSession);
    // The user deletes t2 locally; its DELETE op is still
    // queued (the remote copy therefore still exists).
    await db.teams.delete('t2');
    await db.sync_queue.put({
      clientOpId: 'op_test_delete_t2',
      operationType: 'DELETE_TEAM',
      entityId: 't2',
      payload: { id: 't2' },
      status: 'PENDING',
      retryCount: 0,
      createdAt: new Date().toISOString(),
    });
    // Restamp the remote copy into the window so the pull
    // definitely re-reads it.
    const doc = fsStore.get('teams/t2');
    doc.updatedAt = T_EDIT;
    fsStore.set('teams/t2', doc);

    await pull(firebaseSession);
    expect(await db.teams.get('t2')).toBeUndefined();
  });

  it('a mid-batch failure freezes the cursor — the next cycle loses nothing', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    // Small archive so the batch boundary is explicit.
    for (let i = 1; i <= 3; i++) {
      const stamp = spreadStamp(i - 1);
      fsStore.set(`matches/mm${i}`, {
        id: `mm${i}`,
        userId: UID,
        updatedAt: stamp,
        scorecard_data: seedScorecard(`mm${i}`, stamp),
      });
    }
    const originalPut = db.matches.put.bind(db.matches);
    const putSpy = vi.spyOn(db.matches, 'put').mockImplementation((async (record: any) => {
      if (record?.id === 'mm2') throw new Error('simulated Dexie failure');
      return originalPut(record);
    }) as any);

    await pull(firebaseSession);
    // mm1 installed, mm2 threw, mm3 never reached — and the
    // fs-matches cursor was NOT advanced/written.
    expect(await db.matches.get('mm1')).toBeDefined();
    expect(await db.matches.get('mm3')).toBeUndefined();
    expect(await cursorRow('fs-matches')).toBeUndefined();

    putSpy.mockRestore();
    await pull(firebaseSession);
    expect(await db.matches.get('mm2')).toBeDefined();
    expect(await db.matches.get('mm3')).toBeDefined();
    expect(await cursorRow('fs-matches')).toMatchObject({
      stampMs: Date.parse(T_NEWEST),
    });
  });

  it('a B2-quarantined record in the window is skipped, its local copy untouched, and the cursor still advances', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    seedFirestoreArchive();
    await pull(firebaseSession);
    const before = await db.teams.get('t3');

    // t3's remote copy becomes malformed (name of wrong type)
    // under a fresh stamp — the B2 gate must quarantine it.
    const doc = fsStore.get('teams/t3');
    doc.updatedAt = T_EDIT;
    fsStore.set('teams/t3', { ...doc, name: 42 });

    await pull(firebaseSession);
    expect(await db.teams.get('t3')).toEqual(before);
    // Quarantine is a terminal per-record verdict: the cursor
    // advanced past the record's stamp, so it is not
    // re-fetched on every later cycle.
    expect((await cursorRow('fs-teams')).stampMs).toBeGreaterThanOrEqual(Date.parse(T_EDIT));
  });

  it('an account switch forces a full pull (cursor is per-user)', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    seedFirestoreArchive();
    await pull(firebaseSession);
    expect(await cursorRow('fs-teams')).toMatchObject({ uid: UID });

    // A second user's archive appears; their first pull must
    // read it fully, not through the first user's window.
    const UID2 = 'u-b3-second';
    fsStore.set('teams/other-1', {
      id: 'other-1',
      userId: UID2,
      name: 'Other XI',
      captain: '',
      manager: '',
      players: [],
      createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: '2026-02-01T10:00:00.000Z', // far behind UID's cursor stamp
    });
    await pull({ provider: 'firebase', uid: UID2, token: 'tok' });
    expect((await db.teams.get('other-1'))?.name).toBe('Other XI');
    expect(await cursorRow('fs-teams')).toMatchObject({ uid: UID2 });
  });

  it('a Clear-Database tombstone invalidates the cursor (D-4 sees every record)', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    seedFirestoreArchive();
    await pull(firebaseSession);
    expect(await db.matches.count()).toBe(20);
    expect(await cursorRow('fs-matches')).toBeDefined();

    // Simulate the wipe: entity tables cleared, app_metadata
    // (and therefore the cursor) kept — exactly what
    // wipeLocalDatabase does — then the D-4 tombstone stamped.
    const storage: Record<string, string> = {};
    (globalThis as any).localStorage = {
      getItem: (k: string) => storage[k] ?? null,
      setItem: (k: string, v: string) => {
        storage[k] = v;
      },
      removeItem: (k: string) => {
        delete storage[k];
      },
    };
    try {
      await Promise.all([
        db.matches.clear(),
        db.match_events.clear(),
        db.teams.clear(),
        db.tournaments.clear(),
        db.grounds.clear(),
        db.sync_queue.clear(),
      ]);
      // B1: uid-scoped tombstone for this session's uid.
      (globalThis as any).localStorage.setItem('csp_db_cleared_at', JSON.stringify({ at: Date.now(), uid: UID }));

      await pull(firebaseSession);
      // Nothing pre-clear was restored, despite the surviving
      // cursor — and tombstone DELETEs were queued instead.
      expect(await db.matches.count()).toBe(0);
      expect(await db.teams.count()).toBe(0);
      const queuedDeletes = await db.sync_queue
        .filter((op) => op.operationType.startsWith('DELETE_'))
        .count();
      expect(queuedDeletes).toBeGreaterThan(0);
    } finally {
      delete (globalThis as any).localStorage;
    }
  });

  it('an aged cursor forces the periodic full reconciliation pull', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    seedFirestoreArchive();
    await pull(firebaseSession);
    // Age every cursor past the reconciliation horizon.
    const rows = await db.app_metadata
      .filter((r) => r.key.startsWith('pull_cursor_v1:'))
      .toArray();
    for (const row of rows) {
      await db.app_metadata.put({
        ...row,
        value: { ...row.value, fullPullAtMs: Date.now() - 8 * 24 * 60 * 60 * 1000 },
      });
    }
    resetFsReads();
    await pull(firebaseSession);
    expect(fsReads.count).toBe(58); // full archive read again
    // …and the reconciliation re-arms the cursors.
    expect((await cursorRow('fs-teams')).cyclesSinceFull).toBe(0);
  });
});
