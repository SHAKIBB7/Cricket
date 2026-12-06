/**
 * Offline-First Phase B2 — pull-path record validation.
 *
 * Before this phase, SyncEngine.pullRemoteChanges installed
 * pulled Firestore/Supabase records into Dexie guarded only by
 * owner-scoped queries and stamp comparisons, while the
 * backup-import path ran every record through the structural
 * guards in backupRecords.ts. B2 closes that asymmetry: pulled
 * records now pass validatePulledRecord / validatePulledEvents
 * (the same guards, plus oversize and foreign-uid checks), and
 * a rejected record is QUARANTINED — skipped for the pull,
 * reported, and any local copy left exactly as it was.
 *
 * This suite pins:
 *  - the validators' verdicts per entity type (malformed,
 *    foreign, oversized), and
 *  - the pull-level behaviour against in-memory Firestore /
 *    Supabase fakes: malformed records never reach Dexie,
 *    local copies are never touched by a quarantined pull, a
 *    corrupt event batch quarantines the whole match (no
 *    scorecard install, no stale-event deletion), and valid
 *    records flow through exactly as before.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { db } from '../infrastructure/database/dexie-db';
import { SyncEngine, AuthenticatedSession } from '../infrastructure/sync/SyncEngine';
import {
  validatePulledRecord,
  validatePulledEvents,
  MAX_PULLED_RECORD_BYTES,
} from '../infrastructure/storage/backupRecords';

// ── In-memory Firestore + Supabase fakes (audit-fix-sync-core shape) ──
const { firestoreStore, supaStore, authHolder } = vi.hoisted(() => ({
  firestoreStore: {} as Record<string, Record<string, any>>,
  supaStore: {
    matches: [] as any[],
    teams: [] as any[],
    tournaments: [] as any[],
  },
  authHolder: { currentUser: null as any },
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
    checkFirebaseConfigured: vi.fn().mockReturnValue(true),
    auth: {
      get currentUser() {
        return authHolder.currentUser;
      },
    },
  };
});

function makeSupaQuery(table: string) {
  const state: {
    filters: [string, any][];
    range: [number, number] | null;
    mode: 'select' | 'delete';
  } = { filters: [], range: null, mode: 'select' };
  const q: any = {
    select: () => q,
    order: () => q,
    eq: (f: string, v: any) => {
      state.filters.push([f, v]);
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
      const rows = (supaStore as any)[table] as any[];
      const idx = rows.findIndex((r) => r.id === row.id);
      if (idx >= 0) rows[idx] = { ...rows[idx], ...row };
      else rows.push({ ...row });
      return { error: null };
    },
    then: (resolve: any, reject: any) => {
      try {
        const all = (supaStore as any)[table] as any[];
        const matched = all.filter((r) => state.filters.every(([f, v]) => r[f] === v));
        if (state.mode === 'delete') {
          (supaStore as any)[table] = all.filter((r) => !matched.includes(r));
          return resolve({ data: null, error: null });
        }
        let rows = matched;
        if (state.range) rows = rows.slice(state.range[0], state.range[1] + 1);
        resolve({ data: rows, error: null });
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

// ── Fixtures ──
const UID = 'u1';
const T_OLD = '2026-01-01T10:00:00.000Z';
const T_NEW = '2026-11-01T10:00:00.000Z';
const firebaseSession: AuthenticatedSession = { provider: 'firebase', uid: UID, token: 'tok' };
const supabaseSession: AuthenticatedSession = { provider: 'supabase', uid: UID, token: 'tok' };

function validScorecard(overrides: Record<string, any> = {}): any {
  return {
    id: 'm1',
    teamA: 'Alpha XI',
    teamB: 'Beta XI',
    totalOvers: 20,
    currentInnings: 1,
    status: 'ONGOING',
    createdAt: T_OLD,
    updatedAt: T_NEW,
    userId: UID,
    ...overrides,
  };
}

function validEvent(overrides: Record<string, any> = {}): any {
  return {
    eventId: 'e1',
    matchId: 'm1',
    type: 'BALL_SCORED',
    version: 1,
    timestamp: 1767225600000,
    payload: { runs: 1 },
    ...overrides,
  };
}

function fsMatchDoc(scorecardOverrides: Record<string, any> = {}): any {
  return {
    id: 'm1',
    userId: UID,
    updatedAt: T_NEW,
    scorecard_data: validScorecard(scorecardOverrides),
  };
}

async function pull(session: AuthenticatedSession) {
  await (SyncEngine as any).pullRemoteChanges(session);
}

beforeEach(async () => {
  for (const key of Object.keys(firestoreStore)) delete firestoreStore[key];
  supaStore.matches = [];
  supaStore.teams = [];
  supaStore.tournaments = [];
  authHolder.currentUser = { uid: UID };
  await Promise.all([
    db.matches.clear(),
    db.match_events.clear(),
    db.teams.clear(),
    db.tournaments.clear(),
    db.grounds.clear(),
    db.sync_queue.clear(),
  ]);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

// ── Validator verdicts ──
describe('validatePulledRecord — per-entity verdicts', () => {
  it('accepts structurally valid records of every kind', () => {
    expect(validatePulledRecord('match', validScorecard(), UID).ok).toBe(true);
    expect(validatePulledRecord('team', { id: 't1', name: 'XI', players: [] }, UID).ok).toBe(true);
    expect(
      validatePulledRecord('tournament', { id: 'tr1', name: 'Cup', teams: ['A', 'B'] }, UID).ok,
    ).toBe(true);
    expect(validatePulledRecord('ground', { id: 'g1', name: 'Eden', latitude: 22.5 }, UID).ok).toBe(
      true,
    );
  });

  it('rejects malformed records of every kind with reason schema', () => {
    expect(validatePulledRecord('match', validScorecard({ totalOvers: 'twenty' }), UID)).toEqual({
      ok: false,
      reason: 'schema',
    });
    expect(validatePulledRecord('match', validScorecard({ teamB: undefined }), UID).ok).toBe(false);
    expect(validatePulledRecord('team', { id: 't1', players: [] }, UID)).toEqual({
      ok: false,
      reason: 'schema',
    });
    expect(validatePulledRecord('team', { id: 't1', name: 'XI', players: 'eleven' }, UID).ok).toBe(
      false,
    );
    expect(
      validatePulledRecord('tournament', { id: 'tr1', name: 'Cup', teams: ['A', 42] }, UID),
    ).toEqual({ ok: false, reason: 'schema' });
    expect(
      validatePulledRecord('tournament', { id: 'tr1', name: 'Cup', teams: ['A'], matchOvers: 200 }, UID).ok,
    ).toBe(false);
    expect(validatePulledRecord('ground', { id: 'g1', name: 'Eden', latitude: 'north' }, UID)).toEqual(
      { ok: false, reason: 'schema' },
    );
    expect(validatePulledRecord('match', null, UID)).toEqual({ ok: false, reason: 'not-an-object' });
    expect(validatePulledRecord('team', ['not', 'a', 'record'], UID).ok).toBe(false);
  });

  it('rejects oversized records', () => {
    const huge = validScorecard({ notes: 'x'.repeat(MAX_PULLED_RECORD_BYTES + 16) });
    expect(validatePulledRecord('match', huge, UID)).toEqual({ ok: false, reason: 'oversized' });
  });

  it('rejects records claiming a foreign uid (both spellings), accepts owner and legacy no-uid records', () => {
    expect(validatePulledRecord('match', validScorecard({ userId: 'someone-else' }), UID)).toEqual({
      ok: false,
      reason: 'foreign-uid',
    });
    expect(
      validatePulledRecord('team', { id: 't1', name: 'XI', user_id: 'someone-else' }, UID),
    ).toEqual({ ok: false, reason: 'foreign-uid' });
    expect(validatePulledRecord('match', validScorecard({ userId: UID }), UID).ok).toBe(true);
    const legacy = validScorecard();
    delete legacy.userId;
    expect(validatePulledRecord('match', legacy, UID).ok).toBe(true);
    // No expected uid named → no foreign check at all.
    expect(validatePulledRecord('match', validScorecard({ userId: 'anyone' })).ok).toBe(true);
  });

  it('never throws on hostile input', () => {
    const circular: any = { id: 'm1' };
    circular.self = circular;
    expect(validatePulledRecord('match', circular, UID).ok).toBe(false);
    expect(validatePulledRecord('match', undefined, UID).ok).toBe(false);
    expect(validatePulledRecord('ground', 42, UID).ok).toBe(false);
  });
});

describe('validatePulledEvents — batch verdicts', () => {
  it('accepts undefined (nothing to install) and valid batches', () => {
    expect(validatePulledEvents(undefined, 'm1').ok).toBe(true);
    expect(validatePulledEvents([], 'm1').ok).toBe(true);
    expect(validatePulledEvents([validEvent(), validEvent({ eventId: 'e2', version: 2 })], 'm1').ok).toBe(
      true,
    );
  });

  it('accepts the identity leniency the install path applies (id instead of eventId, matchId filled)', () => {
    const legacy = validEvent();
    delete legacy.eventId;
    legacy.id = 'e-legacy';
    delete legacy.matchId;
    expect(validatePulledEvents([legacy], 'm1').ok).toBe(true);
  });

  it('rejects a batch containing any malformed event', () => {
    expect(validatePulledEvents([validEvent({ type: 'NOT_A_DOMAIN_EVENT' })], 'm1')).toEqual({
      ok: false,
      reason: 'event-schema',
    });
    expect(validatePulledEvents([validEvent({ payload: 'runs' })], 'm1').ok).toBe(false);
    expect(validatePulledEvents([validEvent({ timestamp: '2026-01-01' })], 'm1').ok).toBe(false);
    expect(validatePulledEvents([validEvent({ version: undefined })], 'm1').ok).toBe(false);
    expect(validatePulledEvents(['not-an-event'], 'm1')).toEqual({
      ok: false,
      reason: 'event-not-an-object',
    });
    expect(validatePulledEvents('not-an-array', 'm1')).toEqual({
      ok: false,
      reason: 'events-not-an-array',
    });
    // One bad event poisons the whole batch (quarantine as a unit).
    expect(
      validatePulledEvents([validEvent(), validEvent({ eventId: 'e2', payload: [] })], 'm1').ok,
    ).toBe(false);
  });
});

// ── Pull-level behaviour (Firestore) ──
describe('pullRemoteChanges — Firestore intake gate', () => {
  it('installs a valid match and its events (control)', async () => {
    firestoreStore.matches = {
      m1: fsMatchDoc({ events: [validEvent()] }),
    };
    await pull(firebaseSession);
    expect((await db.matches.get('m1'))?.teamA).toBe('Alpha XI');
    const events = await db.match_events.where('matchId').equals('m1').toArray();
    expect(events.map((e: any) => e.eventId)).toEqual(['e1']);
  });

  it('quarantines a malformed match and leaves the local copy untouched (no branch, no overwrite)', async () => {
    await db.matches.put({ ...validScorecard({ teamA: 'Local XI', updatedAt: T_OLD }), syncStatus: 'SYNCED' } as any);
    firestoreStore.matches = {
      m1: fsMatchDoc({ totalOvers: 'twenty' }),
    };
    await pull(firebaseSession);
    const local = await db.matches.get('m1');
    expect(local?.teamA).toBe('Local XI');
    // No conflict branch was minted from the quarantined record.
    expect(await db.matches.count()).toBe(1);
  });

  it('quarantines a match whose scorecard claims a foreign uid', async () => {
    firestoreStore.matches = {
      m1: fsMatchDoc({ userId: 'someone-else' }),
    };
    await pull(firebaseSession);
    expect(await db.matches.get('m1')).toBeUndefined();
  });

  it('quarantines an oversized match document', async () => {
    firestoreStore.matches = {
      m1: fsMatchDoc({ notes: 'x'.repeat(MAX_PULLED_RECORD_BYTES + 16) }),
    };
    await pull(firebaseSession);
    expect(await db.matches.get('m1')).toBeUndefined();
  });

  it('quarantines the whole match when its event batch is corrupt — local events are NOT deleted as stale', async () => {
    await db.matches.put({ ...validScorecard({ teamA: 'Local XI', updatedAt: T_OLD }), syncStatus: 'SYNCED' } as any);
    await db.match_events.put(validEvent({ eventId: 'local_e1' }) as any);
    firestoreStore.matches = {
      m1: fsMatchDoc({
        teamA: 'Remote XI',
        events: [validEvent({ type: 'NOT_A_DOMAIN_EVENT' })],
      }),
    };
    await pull(firebaseSession);
    // Scorecard not installed…
    expect((await db.matches.get('m1'))?.teamA).toBe('Local XI');
    // …and the local log is exactly as it was.
    const events = await db.match_events.where('matchId').equals('m1').toArray();
    expect(events.map((e: any) => e.eventId)).toEqual(['local_e1']);
  });

  it('quarantines malformed teams / tournaments / grounds and installs valid ones in the same pull', async () => {
    firestoreStore.teams = {
      t_bad: { id: 't_bad', userId: UID, name: 42, players: [] },
      t_good: { id: 't_good', userId: UID, name: 'Good XI', players: [] },
    };
    firestoreStore.tournaments = {
      tr_bad: { id: 'tr_bad', userId: UID, name: 'Cup', teams: ['A', 42] },
      tr_good: { id: 'tr_good', userId: UID, name: 'Cup', teams: ['A', 'B'] },
    };
    firestoreStore.grounds = {
      g_bad: { id: 'g_bad', userId: UID, name: 'Eden', latitude: 'north' },
      g_good: { id: 'g_good', userId: UID, name: 'Eden', latitude: 22.5, longitude: 88.3 },
    };
    await pull(firebaseSession);
    expect(await db.teams.get('t_bad')).toBeUndefined();
    expect((await db.teams.get('t_good'))?.name).toBe('Good XI');
    expect(await db.tournaments.get('tr_bad')).toBeUndefined();
    expect((await db.tournaments.get('tr_good'))?.name).toBe('Cup');
    expect(await db.grounds.get('g_bad')).toBeUndefined();
    expect((await db.grounds.get('g_good'))?.name).toBe('Eden');
  });
});

// ── Pull-level behaviour (Supabase) ──
describe('pullRemoteChanges — Supabase intake gate', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://proj.supabase.co');
  });

  it('quarantines a malformed Supabase match and installs a valid one', async () => {
    supaStore.matches = [
      {
        id: 'sm_bad',
        user_id: UID,
        updated_at: T_NEW,
        scorecard_data: validScorecard({ id: 'sm_bad', totalOvers: 'twenty' }),
      },
      {
        id: 'sm_good',
        user_id: UID,
        updated_at: T_NEW,
        scorecard_data: validScorecard({ id: 'sm_good', events: [validEvent({ matchId: 'sm_good' })] }),
      },
    ];
    await pull(supabaseSession);
    expect(await db.matches.get('sm_bad')).toBeUndefined();
    expect((await db.matches.get('sm_good'))?.teamA).toBe('Alpha XI');
    const events = await db.match_events.where('matchId').equals('sm_good').toArray();
    expect(events).toHaveLength(1);
  });

  it('quarantines a Supabase match whose event batch is corrupt', async () => {
    supaStore.matches = [
      {
        id: 'sm_evbad',
        user_id: UID,
        updated_at: T_NEW,
        scorecard_data: validScorecard({
          id: 'sm_evbad',
          events: [validEvent({ matchId: 'sm_evbad', payload: 'runs' })],
        }),
      },
    ];
    await pull(supabaseSession);
    expect(await db.matches.get('sm_evbad')).toBeUndefined();
    expect(await db.match_events.count()).toBe(0);
  });

  it('quarantines malformed Supabase teams and tournaments', async () => {
    supaStore.teams = [
      { id: 'st_bad', user_id: UID, name: 42 },
      { id: 'st_good', user_id: UID, name: 'Good XI' },
    ];
    supaStore.tournaments = [
      { id: 'str_bad', user_id: UID, tournament_data: { id: 'str_bad', name: 'Cup', teams: 'A,B' } },
      {
        id: 'str_good',
        user_id: UID,
        tournament_data: { id: 'str_good', name: 'Cup', teams: ['A', 'B'], fixtures: [] },
      },
    ];
    await pull(supabaseSession);
    expect(await db.teams.get('st_bad')).toBeUndefined();
    expect((await db.teams.get('st_good'))?.name).toBe('Good XI');
    expect(await db.tournaments.get('str_bad')).toBeUndefined();
    expect((await db.tournaments.get('str_good'))?.name).toBe('Cup');
  });
});
