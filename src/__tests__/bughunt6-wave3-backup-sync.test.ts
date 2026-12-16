/**
 * Bug Hunt 6 — Wave 3 pins: backup guards & restore accounting
 * (BH6-21, BH6-22+56, BH6-23, BH6-42, BH6-43, BH6-44, BH6-45),
 * the MatchRepository delta-save boundary check (BH6-08), and
 * the SyncEngine payload sharing strip (BH6-35).
 *
 * Every pin here fails on the pre-wave code:
 *  - BH6-45: events without version/timestamp, a string
 *    advancedSettings, a string matchOvers all imported.
 *  - BH6-21: a match whose EMBEDDED events were invalid was
 *    stored verbatim (and crashed the next replay).
 *  - BH6-22/56: createdAt was clamped (wedging sync against
 *    the rules-immutable cloud field) while event timestamps
 *    and lastSyncedAt were never clamped at all.
 *  - BH6-44: the dropped counter double-counted a record that
 *    was both conflict and invalid, and never counted events
 *    dropped with their conflict-branch match (probe: 4 real
 *    drops reported as 3).
 *  - BH6-23: the Drive restore summary had no `dropped` field.
 *  - BH6-43: Drive events with blank ids were stored.
 *  - BH6-42: the Drive download had no size cap.
 *  - BH6-08: a delta save whose stored tail was rewritten in
 *    place wrote nothing — the stale events persisted.
 *  - BH6-35: both cloud payloads embedded scorerUids /
 *    activeScorerUid inside scorecard_data.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infrastructure/database/dexie-db';
import {
  isValidBackupEvent,
  isValidBackupMatch,
  isValidBackupTournament,
  MAX_BACKUP_BYTES,
} from '../infrastructure/storage/backupRecords';
import { StorageManagerService } from '../infrastructure/storage/StorageManagerService';
import { GoogleDriveService } from '../infrastructure/storage/GoogleDriveService';
import { MatchRepository } from '../infrastructure/storage/MatchRepository';
import { SyncEngine, type AuthenticatedSession } from '../infrastructure/sync/SyncEngine';
import { EventSourcedMatchEngine } from '../domain/cricket/match-engine/EventSourcedMatchEngine';
import type { DomainEvent, MatchScorecard } from '../domain/cricket/types';

/* ------------------------------------------------------------------ */
/* Firestore mock (path-keyed, segments-aware) + Supabase capture      */
/* ------------------------------------------------------------------ */

const { fsDocs, supaUpserts } = vi.hoisted(() => ({
  fsDocs: new Map<string, Record<string, unknown>>(),
  supaUpserts: [] as Array<{ table: string; row: Record<string, unknown> }>,
}));

function refOf(segments: string[]): Record<string, unknown> {
  const ref: Record<string, unknown> = { type: 'doc', segments };
  if (segments.length >= 2) {
    ref.parent = refOf(segments.slice(0, -1));
  }
  return ref;
}

function snapOf(segments: string[]) {
  const data = fsDocs.get(segments.join('/'));
  return {
    id: segments[segments.length - 1],
    ref: refOf(segments),
    exists: () => data !== undefined,
    // Real Firestore deserializes a FRESH object per read —
    // callers may mutate what data() returns (the pull's
    // applySharingState does exactly that) without touching
    // the stored document. structuredClone models that.
    data: () => (data === undefined ? undefined : structuredClone(data)),
  };
}

function childrenOf(collectionSegments: string[]) {
  const prefix = `${collectionSegments.join('/')}/`;
  const out: ReturnType<typeof snapOf>[] = [];
  for (const path of fsDocs.keys()) {
    if (!path.startsWith(prefix)) continue;
    const rest = path.slice(prefix.length);
    if (rest.includes('/')) continue;
    out.push(snapOf(path.split('/')));
  }
  return out;
}

function applyFilters(
  docs: ReturnType<typeof snapOf>[],
  filters: Array<{ field: string; op: string; val: unknown }>,
) {
  return docs.filter((d) => {
    const data = (d.data() ?? {}) as Record<string, unknown>;
    return filters.every((f) => {
      if (f.op === 'array-contains') {
        return Array.isArray(data[f.field]) && (data[f.field] as unknown[]).includes(f.val);
      }
      // Phase B3 fake repair: range constraints (>=, >, ...)
      // are ignored — a superset-returning transport, like the
      // wave-r2/y2 fakes (the old default applied === to them,
      // which the pull's cursor-window where would have failed
      // against). Strict range filtering is proven by the
      // offline-phase-b3 suite.
      if (f.op !== '==') return true;
      return data[f.field] === f.val;
    });
  });
}

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    collection: vi.fn((_db: unknown, ...segments: string[]) => ({ type: 'collection', segments })),
    collectionGroup: vi.fn((_db: unknown, name: string) => ({ type: 'collectionGroup', name })),
    doc: vi.fn((_db: unknown, ...segments: string[]) => refOf(segments)),
    where: vi.fn((field: string, op: string, val: unknown) => ({ field, op, val })),
    query: vi.fn((target: unknown, ...filters: unknown[]) => ({ type: 'query', target, filters })),
    deleteField: vi.fn(() => ({ __deleteField: true })),
    getDoc: vi.fn(async (ref: { segments: string[] }) => snapOf(ref.segments)),
    getDocs: vi.fn(async (target: { type: string; segments?: string[]; name?: string; target?: unknown; filters?: Array<{ field: string; op: string; val: unknown }> }) => {
      if (target.type === 'query') {
        const inner = target.target as { type: string; segments?: string[]; name?: string };
        const docs = inner.type === 'collectionGroup'
          ? [...fsDocs.keys()]
              .filter((p) => {
                const parts = p.split('/');
                return parts.length === 4 && parts[2] === inner.name;
              })
              .map((p) => snapOf(p.split('/')))
          : childrenOf(inner.segments!);
        const matched = applyFilters(docs, target.filters ?? []);
        return { docs: matched, size: matched.length, empty: matched.length === 0 };
      }
      const docs = childrenOf(target.segments!);
      return { docs, size: docs.length, empty: docs.length === 0 };
    }),
    setDoc: vi.fn(async (ref: { segments: string[] }, data: Record<string, unknown>, options?: { merge?: boolean }) => {
      const path = ref.segments.join('/');
      fsDocs.set(path, options?.merge && fsDocs.has(path) ? { ...fsDocs.get(path), ...structuredClone(data) } : structuredClone(data));
    }),
    updateDoc: vi.fn(async (ref: { segments: string[] }, data: Record<string, unknown>) => {
      const path = ref.segments.join('/');
      const next = { ...(fsDocs.get(path) ?? {}) };
      for (const [key, value] of Object.entries(data)) {
        if ((value as { __deleteField?: boolean })?.__deleteField) delete next[key];
        else next[key] = value;
      }
      fsDocs.set(path, next);
    }),
    deleteDoc: vi.fn(async (ref: { segments: string[] }) => {
      fsDocs.delete(ref.segments.join('/'));
    }),
  };
});

vi.mock('../infrastructure/auth/firebase', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    firestore: { isMockFirestore: true },
    auth: { currentUser: { uid: 'user_w3' } },
    checkFirebaseConfigured: vi.fn().mockReturnValue(true),
  };
});

vi.mock('../infrastructure/auth/supabase', () => {
  const makeChain = (table: string): Record<string, unknown> => {
    const chain: Record<string, unknown> = {
      upsert: vi.fn(async (row: Record<string, unknown>) => {
        supaUpserts.push({ table, row });
        return { error: null };
      }),
      select: vi.fn(() => chain),
      delete: vi.fn(() => chain),
      eq: vi.fn(() => chain),
      order: vi.fn(() => chain),
      range: vi.fn(async () => ({ data: [], error: null })),
      maybeSingle: vi.fn(async () => ({ data: null, error: null })),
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

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

const T_OLD = '2026-01-01T00:00:00.000Z';
const TS_OLD = Date.parse(T_OLD);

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

function validMatch(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'm1',
    teamA: 'Alpha',
    teamB: 'Beta',
    createdAt: T_OLD,
    updatedAt: T_OLD,
    ...overrides,
  };
}

function validEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    eventId: 'e1',
    matchId: 'm1',
    version: 1,
    timestamp: TS_OLD,
    type: 'BALL_SCORED',
    payload: { runs: 1 },
    ...overrides,
  };
}

async function clearTables() {
  await Promise.all([
    db.matches.clear(),
    db.match_events.clear(),
    db.teams.clear(),
    db.tournaments.clear(),
    db.grounds.clear(),
    db.sync_queue.clear(),
  ]);
}

beforeEach(async () => {
  fsDocs.clear();
  supaUpserts.length = 0;
  await clearTables();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/* ------------------------------------------------------------------ */
/* BH6-45 — guards validate required core fields                       */
/* ------------------------------------------------------------------ */

describe('BH6-45 — backup guards validate required core fields', () => {
  it("a match with advancedSettings: 'corrupt-string' fails the guard", () => {
    expect(isValidBackupMatch(validMatch({ advancedSettings: { players: 11 } }))).toBe(true);
    expect(isValidBackupMatch(validMatch({ advancedSettings: 'corrupt-string' }))).toBe(false);
  });

  it("a tournament with matchOvers: 'twenty' (or out-of-range numbers) fails the guard", () => {
    const base = { id: 't1', name: 'Cup', teams: ['A', 'B'] };
    expect(isValidBackupTournament({ ...base, matchOvers: 20, leagueMeetings: 2 })).toBe(true);
    expect(isValidBackupTournament({ ...base, matchOvers: 'twenty' })).toBe(false);
    expect(isValidBackupTournament({ ...base, matchOvers: 0 })).toBe(false);
    expect(isValidBackupTournament({ ...base, matchOvers: 101 })).toBe(false);
    expect(isValidBackupTournament({ ...base, leagueMeetings: 0 })).toBe(false);
    expect(isValidBackupTournament({ ...base, leagueMeetings: 11 })).toBe(false);
  });

  it('an event without a version or a timestamp fails the guard (both are REQUIRED)', () => {
    expect(isValidBackupEvent(validEvent())).toBe(true);
    const noVersion = validEvent(); delete noVersion.version;
    const noTimestamp = validEvent(); delete noTimestamp.timestamp;
    expect(isValidBackupEvent(noVersion)).toBe(false);
    expect(isValidBackupEvent(noTimestamp)).toBe(false);
    expect(isValidBackupEvent(validEvent({ version: '3' }))).toBe(false);
    expect(isValidBackupEvent(validEvent({ timestamp: Number.NaN }))).toBe(false);
  });

  it('import-level: the corrupt records are dropped and counted, the valid one is stored', async () => {
    const json = backupJson({
      matches: [
        validMatch({ id: 'm-good' }),
        validMatch({ id: 'm-bad', advancedSettings: 'corrupt-string' }),
      ],
      tournaments: [{ id: 't-bad', name: 'Cup', teams: ['A'], matchOvers: 'twenty' }],
    });
    const peek = StorageManagerService.peekBackupEnvelope(json);
    expect(peek.ok).toBe(true);
    expect(peek.counts?.matches).toBe(1);
    expect(peek.dropped).toBe(2);

    const result = await StorageManagerService.importDatabase(json, 'replace');
    expect(result.success).toBe(true);
    expect(result.dropped).toBe(2);
    expect((await db.matches.toArray()).map((m) => m.id)).toEqual(['m-good']);
    expect(await db.tournaments.count()).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* BH6-21 — a match's EMBEDDED events pass the same event guard        */
/* ------------------------------------------------------------------ */

describe('BH6-21 — embedded events are validated like standalone events', () => {
  const poisonedMatch = () => validMatch({
    id: 'm-poison',
    events: [
      { eventId: 'x1', matchId: 'm-poison', version: 1, timestamp: TS_OLD, type: 'NOT_A_TYPE', payload: 'a-string-payload' },
    ],
  });

  it('file path: the poisoned match is dropped and counted, nothing is stored', async () => {
    const json = backupJson({ matches: [poisonedMatch(), validMatch({ id: 'm-clean' })] });
    const peek = StorageManagerService.peekBackupEnvelope(json);
    expect(peek.counts?.matches).toBe(1);
    expect(peek.dropped).toBeGreaterThanOrEqual(1);

    const result = await StorageManagerService.importDatabase(json, 'replace');
    expect(result.success).toBe(true);
    expect((await db.matches.toArray()).map((m) => m.id)).toEqual(['m-clean']);
  });

  it('file path: a match with VALID embedded events is kept (the guard does not over-drop)', async () => {
    const json = backupJson({
      matches: [validMatch({ id: 'm-embedded', events: [validEvent({ matchId: 'm-embedded' })] })],
    });
    const peek = StorageManagerService.peekBackupEnvelope(json);
    expect(peek.counts?.matches).toBe(1);
    expect(peek.dropped).toBe(0);
  });

  it('Drive path: the poisoned match is dropped and counted in the summary', async () => {
    const summary = await GoogleDriveService.restoreToIndexedDb(
      { app: 'Cric Scorer Pro', matches: [poisonedMatch()], matchEvents: [], teams: [], tournaments: [], grounds: [] },
      { mode: 'replace' },
    );
    expect(summary.matchesCount).toBe(0);
    expect(summary.dropped).toBeGreaterThanOrEqual(1);
    expect(await db.matches.count()).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* BH6-22 + BH6-56 — restore timestamp policy                          */
/* ------------------------------------------------------------------ */

describe('BH6-22/56 — clamp the future, never rewrite createdAt', () => {
  const futureIso = () => new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString();
  const futureMs = () => Date.now() + 365 * 24 * 3600 * 1000;

  it('file import: updatedAt + lastSyncedAt + event timestamps clamp; createdAt survives verbatim', async () => {
    const created = futureIso();
    const json = backupJson({
      matches: [validMatch({
        id: 'm-future',
        createdAt: created,
        updatedAt: futureIso(),
        lastSyncedAt: futureIso(),
      })],
      matchEvents: [
        validEvent({ eventId: 'mc', matchId: 'm-future', type: 'MATCH_CREATED', timestamp: futureMs(), payload: {} }),
        validEvent({ eventId: 'b1', matchId: 'm-future', version: 2, timestamp: futureMs() }),
      ],
    });
    const before = Date.now();
    const result = await StorageManagerService.importDatabase(json, 'replace');
    expect(result.success).toBe(true);

    const stored = await db.matches.get('m-future');
    expect(stored).toBeDefined();
    // createdAt is rules-immutable: the record keeps it EXACTLY.
    expect(stored!.createdAt).toBe(created);
    // updatedAt / lastSyncedAt clamp to the import instant.
    expect(Date.parse(stored!.updatedAt)).toBeLessThanOrEqual(Date.now());
    expect(Date.parse(stored!.updatedAt)).toBeGreaterThanOrEqual(before - 5000);
    expect(Date.parse((stored as unknown as { lastSyncedAt: string }).lastSyncedAt)).toBeLessThanOrEqual(Date.now());

    const events = await db.match_events.where('matchId').equals('m-future').toArray();
    expect(events).toHaveLength(2);
    for (const e of events) {
      expect(e.timestamp).toBeLessThanOrEqual(Date.now());
      expect(e.timestamp).toBeGreaterThanOrEqual(before - 5000);
    }
  });

  it('a rebuilt match: fromEvents derives createdAt from the CLAMPED log; fromScorecard keeps the record field', async () => {
    const created = futureIso();
    const json = backupJson({
      matches: [validMatch({ id: 'm-rebuild', createdAt: created, updatedAt: futureIso() })],
      matchEvents: [
        validEvent({
          eventId: 'mc', matchId: 'm-rebuild', type: 'MATCH_CREATED', timestamp: futureMs(),
          payload: { teamA: 'Alpha', teamB: 'Beta', tossWinner: 'Alpha', tossDecision: 'Batting', totalOvers: 20 },
        }),
      ],
    });
    await StorageManagerService.importDatabase(json, 'replace');
    const stored = await db.matches.get('m-rebuild');
    const events = (await db.match_events.where('matchId').equals('m-rebuild').toArray()) as DomainEvent[];

    // Pure replay: createdAt comes from MATCH_CREATED — clamped,
    // so the rebuilt match is NOT future-dated.
    const replayed = EventSourcedMatchEngine.fromEvents(events).toScorecard();
    expect(Date.parse(replayed.createdAt)).toBeLessThanOrEqual(Date.now());

    // The app's rebuild path (fromScorecard): the RECORD's
    // createdAt wins, verbatim — even the future one.
    const rebuilt = EventSourcedMatchEngine.fromScorecard(stored as MatchScorecard, events).toScorecard();
    expect(rebuilt.createdAt).toBe(created);
  });

  it('Drive path: event timestamps clamp there too', async () => {
    const summary = await GoogleDriveService.restoreToIndexedDb(
      {
        app: 'Cric Scorer Pro',        matches: [validMatch({ id: 'm-drive' })],
        matchEvents: [validEvent({ eventId: 'd1', matchId: 'm-drive', timestamp: futureMs() })],
        teams: [],
        tournaments: [],
        grounds: [],
      },
      { mode: 'replace' },
    );
    expect(summary.matchEventsCount).toBe(1);
    const events = await db.match_events.where('matchId').equals('m-drive').toArray();
    expect(events).toHaveLength(1);
    expect(events[0].timestamp).toBeLessThanOrEqual(Date.now());
  });
});

/* ------------------------------------------------------------------ */
/* BH6-44 — every dropped record counted exactly once                  */
/* ------------------------------------------------------------------ */

describe('BH6-44 — dropped records are counted exactly once', () => {
  it('conflict+invalid counts once; the branch’s events count too (4 real drops ⇒ reported 4)', async () => {
    const branchId = 'c1_local_conflict_111';
    const json = backupJson({
      matches: [
        // BOTH a conflict branch AND guard-invalid (teamA is a
        // number): exactly ONE drop.
        { id: branchId, teamA: 42, teamB: 'Beta', syncStatus: 'CONFLICT', createdAt: T_OLD, updatedAt: T_OLD },
        validMatch({ id: 'ok1' }),
      ],
      matchEvents: [
        // Two perfectly valid events whose match is the dropped
        // branch: dropped WITH it, and counted.
        validEvent({ eventId: 'be1', matchId: branchId }),
        validEvent({ eventId: 'be2', matchId: branchId, version: 2 }),
        validEvent({ eventId: 'oke', matchId: 'ok1' }),
      ],
      // One guard-invalid team: the fourth drop.
      teams: [{ id: 'bad-team', name: 'X', players: 'not-an-array' }],
    });

    const peek = StorageManagerService.peekBackupEnvelope(json);
    expect(peek.ok).toBe(true);
    expect(peek.dropped).toBe(4);
    expect(peek.counts).toEqual({ matches: 1, matchEvents: 1, teams: 0, tournaments: 0, grounds: 0 });

    const result = await StorageManagerService.importDatabase(json, 'replace');
    expect(result.success).toBe(true);
    expect(result.dropped).toBe(4);
    expect((await db.matches.toArray()).map((m) => m.id)).toEqual(['ok1']);
    expect((await db.match_events.toArray()).map((e) => e.eventId)).toEqual(['oke']);
  });
});

/* ------------------------------------------------------------------ */
/* BH6-23 — Drive restore summary reports dropped                      */
/* ------------------------------------------------------------------ */

describe('BH6-23 — Drive restore summary gains a dropped count', () => {
  it('audit probe: 1 valid match + 1 invalid team + 1 invalid tournament + 1 invalid ground ⇒ dropped = 3', async () => {
    const summary = await GoogleDriveService.restoreToIndexedDb(
      {
        app: 'Cric Scorer Pro',        matches: [validMatch({ id: 'm-ok' })],
        matchEvents: [],
        teams: [{ id: 't-bad', name: 'X', players: 'not-an-array' }],
        tournaments: [{ id: 'tr-bad', name: 'Cup', teams: 'not-an-array' }],
        grounds: [{ id: 'g-bad', name: 42 }],
      },
      { mode: 'replace' },
    );
    expect(summary.matchesCount).toBe(1);
    expect(summary.dropped).toBe(3);
    expect((await db.matches.toArray()).map((m) => m.id)).toEqual(['m-ok']);
    expect(await db.teams.count()).toBe(0);
    expect(await db.tournaments.count()).toBe(0);
    expect(await db.grounds.count()).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* BH6-43 — Drive event guard trims ids                                */
/* ------------------------------------------------------------------ */

describe('BH6-43 — Drive events need non-blank ids', () => {
  it('events with blank eventId / matchId are dropped (and counted); the valid one is stored', async () => {
    const summary = await GoogleDriveService.restoreToIndexedDb(
      {
        app: 'Cric Scorer Pro',        matches: [validMatch({ id: 'm1' })],
        matchEvents: [
          validEvent({ eventId: '   ', matchId: 'm1' }),
          validEvent({ eventId: 'e2', matchId: '  ' }),
          validEvent({ eventId: 'e3', matchId: 'm1' }),
        ],
        teams: [],
        tournaments: [],
        grounds: [],
      },
      { mode: 'replace' },
    );
    expect(summary.matchEventsCount).toBe(1);
    expect(summary.dropped).toBe(2);
    expect((await db.match_events.toArray()).map((e) => e.eventId)).toEqual(['e3']);
  });
});

/* ------------------------------------------------------------------ */
/* BH6-42 — Drive download enforces the 25 MB cap                      */
/* ------------------------------------------------------------------ */

describe('BH6-42 — Drive download enforces the file-path size cap', () => {
  const TOKEN = 'ya29.test-token';

  it('rejects BEFORE downloading when the listed size exceeds the cap', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, text: async () => '{}' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      GoogleDriveService.downloadBackup(TOKEN, 'file-1', MAX_BACKUP_BYTES + 1),
    ).rejects.toThrow(/too large/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects AFTER downloading when the body itself exceeds the cap (listing understated it)', async () => {
    const huge = 'x'.repeat(MAX_BACKUP_BYTES + 1);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, text: async () => huge })));
    await expect(
      GoogleDriveService.downloadBackup(TOKEN, 'file-2', 1024),
    ).rejects.toThrow(/too large/i);
  });

  it('a small backup downloads and parses as before', async () => {
    const payload = { app: 'Cric Scorer Pro', version: '2.5.0', matches: [], matchEvents: [], teams: [], tournaments: [], grounds: [] };
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, text: async () => JSON.stringify(payload) })));
    const result = await GoogleDriveService.downloadBackup(TOKEN, 'file-3', 128);
    expect(result).toEqual(payload);
  });
});

/* ------------------------------------------------------------------ */
/* BH6-08 — delta save verifies the stored tail                        */
/* ------------------------------------------------------------------ */

describe('BH6-08 — saveMatchWithEvents delta path verifies the boundary', () => {
  const scorecard = (id: string) => ({
    id,
    teamA: 'Alpha',
    teamB: 'Beta',
    status: 'ONGOING',
    createdAt: T_OLD,
    updatedAt: T_OLD,
  }) as unknown as MatchScorecard;

  const ball = (matchId: string, version: number, runs: number): DomainEvent => ({
    eventId: `${matchId}-e${version}`,
    matchId,
    version,
    timestamp: TS_OLD + version,
    type: 'BALL_SCORED',
    payload: { runs },
  }) as DomainEvent;

  const log = (matchId: string, runsList: number[]): DomainEvent[] =>
    runsList.map((runs, i) => ball(matchId, i + 1, runs));

  it('audit probe: events 9–10 rewritten in place at fromIndex=10 are actually stored', async () => {
    const id = 'm-delta';
    await MatchRepository.saveMatchWithEvents(scorecard(id), log(id, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]), 0);

    // The tail was edited (ball 9: 8→4 runs, ball 10: 9→6 runs)
    // and the caller still passes fromIndex = 10 (the edit raced
    // an in-flight save). Pre-BH6-08 the delta branch wrote
    // nothing and the stale 8/9 persisted forever.
    await MatchRepository.saveMatchWithEvents(scorecard(id), log(id, [0, 1, 2, 3, 4, 5, 6, 7, 4, 6]), 10);

    const stored = await MatchRepository.getEventsForMatch(id);
    expect(stored).toHaveLength(10);
    expect(stored.map((e) => (e.payload as { runs: number }).runs)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 4, 6]);
  });

  it('a replaced boundary eventId also falls back to a full replace', async () => {
    const id = 'm-delta-ids';
    await MatchRepository.saveMatchWithEvents(scorecard(id), log(id, [1, 1, 1]), 0);
    const replaced = log(id, [1, 1, 1]);
    replaced[2] = { ...replaced[2], eventId: `${id}-e3-new` };
    await MatchRepository.saveMatchWithEvents(scorecard(id), replaced, 3);

    const stored = await MatchRepository.getEventsForMatch(id);
    expect(stored.map((e) => e.eventId)).toEqual([`${id}-e1`, `${id}-e2`, `${id}-e3-new`]);
  });

  it('the append-only fast path still stores exactly the appended tail', async () => {
    const id = 'm-delta-append';
    await MatchRepository.saveMatchWithEvents(scorecard(id), log(id, [1, 2, 3]), 0);
    await MatchRepository.saveMatchWithEvents(scorecard(id), log(id, [1, 2, 3, 4, 5]), 3);

    const stored = await MatchRepository.getEventsForMatch(id);
    expect(stored).toHaveLength(5);
    expect(stored.map((e) => (e.payload as { runs: number }).runs)).toEqual([1, 2, 3, 4, 5]);
  });
});

/* ------------------------------------------------------------------ */
/* BH6-35 — cloud payloads strip the sharing fields                    */
/* ------------------------------------------------------------------ */

describe('BH6-35 — scorerUids / activeScorerUid never ride inside scorecard_data', () => {
  const session: AuthenticatedSession = { provider: 'firebase', uid: 'user_w3', token: 'mock-token' };

  function sharedScorecard(): MatchScorecard {
    return {
      id: 'm-shared',
      teamA: 'Alpha',
      teamB: 'Beta',
      tossWinner: 'Alpha',
      tossDecision: 'Batting',
      totalOvers: 20,
      status: 'ONGOING',
      currentInnings: 1,
      targetScore: 0,
      advancedSettings: { players: 11 },
      createdAt: T_OLD,
      updatedAt: T_OLD,
      userId: 'user_w3',
      scorerUids: ['scorer_1'],
      activeScorerUid: 'scorer_1',
      activeScorerClaimedAt: T_OLD,
      syncStatus: 'PENDING',
    } as unknown as MatchScorecard;
  }

  it('Firestore + Supabase payloads carry neither key; the local record keeps them', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://proj.supabase.co');
    vi.spyOn(SyncEngine, 'getAuthenticatedSession').mockResolvedValue(session);
    vi.spyOn(SyncEngine, 'checkServerReachability').mockResolvedValue(true);
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });

    const record = sharedScorecard();
    await db.matches.put(record);
    // The sharing truth lives in the subdocument (as production
    // has it) — the pull converges from there.
    fsDocs.set('matches/m-shared/sharing/state', {
      scorerUids: ['scorer_1'],
      activeScorerUid: 'scorer_1',
      activeScorerClaimedAt: TS_OLD,
    });
    await db.sync_queue.put({
      clientOpId: 'op-bh6-35',
      operationType: 'UPSERT_MATCH',
      entityId: 'm-shared',
      payload: record,
      status: 'PENDING',
      retryCount: 0,
      createdAt: new Date().toISOString(),
    });

    await SyncEngine.syncNow();
    // Firestore light payload: neither key anywhere — not at the
    // top level (already true) and not inside scorecard_data.
    const fsDoc = fsDocs.get('matches/m-shared');
    expect(fsDoc).toBeDefined();
    expect(JSON.stringify(fsDoc)).not.toContain('scorerUids');
    expect(JSON.stringify(fsDoc)).not.toContain('activeScorerUid');

    // Supabase payload: same guarantee on its scorecard_data.
    const matchUpsert = supaUpserts.find((u) => u.table === 'matches');
    expect(matchUpsert).toBeDefined();
    expect(JSON.stringify(matchUpsert!.row)).not.toContain('scorerUids');
    expect(JSON.stringify(matchUpsert!.row)).not.toContain('activeScorerUid');

    // The LOCAL Dexie record is untouched by the strip.
    const local = await db.matches.get('m-shared');
    expect(local?.scorerUids).toEqual(['scorer_1']);
    expect(local?.activeScorerUid).toBe('scorer_1');
  });
});
