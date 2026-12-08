/**
 * Bug Hunt 7 (2026-12-08) — live/sync probes. The audited defect
 * class is the one that caused the 2026-12-07 outage: a promise
 * that never settles must never wedge a latch forever. Each test
 * pins the recovery behaviour; all failed against the audited
 * code before the fix in the same release.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Shared Firestore mock (LivePublishService)
// ---------------------------------------------------------------------------
const fsMock = vi.hoisted(() => ({
  setDoc: vi.fn(),
  updateDoc: vi.fn(),
  deleteDoc: vi.fn(),
  getDoc: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  doc: vi.fn((_db: unknown, col: string, id: string) => ({ col, id })),
  setDoc: fsMock.setDoc,
  updateDoc: fsMock.updateDoc,
  deleteDoc: fsMock.deleteDoc,
  getDoc: fsMock.getDoc,
}));

// Session behaviour for the SyncEngine probe: starts as a promise
// that NEVER settles (the App Check class of stall), the test then
// swaps it for a resolvable one.
const sessionMock = vi.hoisted(() => ({
  behaviour: (): Promise<unknown> => new Promise(() => {}),
}));

vi.mock('../infrastructure/auth/supabase', () => ({
  supabase: { auth: { getSession: () => sessionMock.behaviour() } },
  getSupabaseClient: () => null,
  setSupabaseAuthToken: vi.fn(),
  checkSupabaseConfigured: () => true,
}));

vi.mock('../infrastructure/auth/firebase', () => ({
  firestore: { isMock: true },
  auth: { currentUser: null },
  checkFirebaseConfigured: vi.fn().mockReturnValue(true),
  isPlaceholderOrEmpty: () => false,
}));

function stubWindow() {
  const store = new Map<string, string>();
  const shim = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  };
  vi.stubGlobal('window', { localStorage: shim, addEventListener: vi.fn() });
  vi.stubGlobal('localStorage', shim);
  return shim;
}

const snapshot = (matchId: string) =>
  ({
    schemaVersion: 1,
    matchId,
    status: 'live',
    teamA: 'Alpha',
    teamB: 'Beta',
    tournamentName: null,
    venue: null,
    formatLabel: 'T20',
    tossText: null,
    innings: [],
    current: null,
    statusLine: 'Alpha batting',
    resultText: null,
    startedAt: '2026-12-08T00:00:00.000Z',
  }) as never;

async function loadPublishService() {
  vi.resetModules();
  return import('../infrastructure/live/LivePublishService');
}

beforeEach(() => {
  fsMock.setDoc.mockReset();
  fsMock.updateDoc.mockReset().mockResolvedValue(undefined);
  fsMock.deleteDoc.mockReset().mockResolvedValue(undefined);
  fsMock.getDoc.mockReset().mockResolvedValue({ exists: () => true });
  stubWindow();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// ===========================================================================
// L2 — a never-settling live write must time out, release the
// in-flight latch, and let the backoff retry deliver the snapshot.
// ===========================================================================
describe('BH7-L2 — live publish write timeout', () => {
  it('a hung setDoc does not wedge publishing for the rest of the session', async () => {
    vi.useFakeTimers();
    let calls = 0;
    fsMock.setDoc.mockImplementation(() => {
      calls += 1;
      // First write hangs forever; every later write succeeds.
      return calls === 1 ? new Promise(() => {}) : Promise.resolve();
    });
    const svc = await loadPublishService();
    svc.publishLiveMatch('uid-1', snapshot('m-hang'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);
    // Past the write timeout + failure backoff, the retry must land.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fsMock.setDoc.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

// ===========================================================================
// L4 — stripUndefined must sanitise undefined ARRAY elements too
// (Firestore rejects the whole document otherwise), like the
// SyncEngine sanitizer already does.
// ===========================================================================
describe('BH7-L4 — undefined array elements never reach Firestore', () => {
  it('an undefined element inside a snapshot array is written as null', async () => {
    fsMock.setDoc.mockResolvedValue(undefined);
    const svc = await loadPublishService();
    const snap = snapshot('m-undef') as unknown as Record<string, unknown>;
    snap.innings = [undefined, { team: 'Alpha' }];
    svc.publishLiveMatch('uid-1', snap as never);
    await svc.flushLiveMatch('m-undef');
    expect(fsMock.setDoc).toHaveBeenCalled();
    const written = fsMock.setDoc.mock.calls[0][1] as Record<string, unknown>;
    const hasUndefined = (v: unknown): boolean => {
      if (v === undefined) return true;
      if (Array.isArray(v)) return v.some(hasUndefined);
      if (v !== null && typeof v === 'object') return Object.values(v).some(hasUndefined);
      return false;
    };
    expect(hasUndefined(written)).toBe(false);
    expect((written.innings as unknown[])[0]).toBeNull();
  });
});

// ===========================================================================
// L1 — SyncEngine: a never-settling remote await must not park the
// isSyncing latch forever; the watchdog releases it and a later
// sync proceeds, with the queued op intact.
// ===========================================================================
describe('BH7-L1 — SyncEngine watchdog releases a wedged sync', () => {
  it('sync recovers after the session promise never settles', async () => {
    const { db } = await import('../infrastructure/database/dexie-db');
    const { SyncEngine } = await import('../infrastructure/sync/SyncEngine');
    SyncEngine.stop();
    await db.sync_queue.clear();
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://supabase-test.cricketscorer.pro');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 200 })));
    // The node test environment's global navigator has no onLine;
    // syncNow treats that as offline and never starts.
    vi.stubGlobal('navigator', { onLine: true });
    (SyncEngine as unknown as { syncWatchdogMs: number }).syncWatchdogMs = 300;

    sessionMock.behaviour = () => new Promise(() => {});
    await SyncEngine.queueMutation('UPSERT_MATCH', { id: 'm-wedge', teamA: 'T1' }, 'm-wedge');

    const statuses: string[] = [];
    const unsubscribe = SyncEngine.subscribe((s) => { statuses.push(s.state); });

    // First attempt wedges on the session promise — never awaited.
    void SyncEngine.syncNow();
    await new Promise((r) => setTimeout(r, 50));
    expect(statuses).toContain('SYNCING');

    // The watchdog window passes; the latch must be released.
    await new Promise((r) => setTimeout(r, 600));

    // With a healthy (signed-out) session the engine now recovers
    // on its own: the watchdog released the wedged attempt and its
    // scheduled retry (plus any manual trigger) completes instead
    // of no-oping against the latch forever.
    sessionMock.behaviour = () => Promise.resolve({ data: { session: null } });
    void SyncEngine.syncNow();
    await new Promise((r) => setTimeout(r, 900));
    expect(statuses[statuses.length - 1]).not.toBe('SYNCING');
    // …and the queued op was never lost.
    const ops = await db.sync_queue.toArray();
    expect(ops).toHaveLength(1);
    expect(ops[0].status).toBe('PENDING');
    unsubscribe();
    SyncEngine.stop();
  });
});
