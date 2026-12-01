/**
 * Bug hunt 2026-11-26 — LivePublishService hardening pins.
 *
 *  - D-H2: a persistently failing write retries with bounded
 *    exponential backoff and then PARKS (the pre-fix code derived
 *    a 0 ms wait from a lastSentAt that only advanced on success
 *    and spun a tight setDoc loop for the whole session).
 *  - D-H3: a failed unpublish delete is persisted to a local
 *    queue and retried on later activity instead of being lost.
 *  - D-M3 (service side): clearLivePublishState() drops pending
 *    snapshots and timers so a signed-out user's queue cannot
 *    keep retrying.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const fsMock = vi.hoisted(() => ({
  setDoc: vi.fn(),
  updateDoc: vi.fn(),
  deleteDoc: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  doc: vi.fn((_db: any, col: string, id: string) => ({ col, id })),
  setDoc: fsMock.setDoc,
  updateDoc: fsMock.updateDoc,
  deleteDoc: fsMock.deleteDoc,
}));

vi.mock('../infrastructure/auth/firebase', () => ({
  firestore: { isMock: true },
  checkFirebaseConfigured: vi.fn().mockReturnValue(true),
}));

function stubWindow() {
  const store = new Map<string, string>();
  const shim = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  };
  vi.stubGlobal('window', { localStorage: shim, addEventListener: vi.fn() });
  vi.stubGlobal('localStorage', shim);
  return shim;
}

const snapshot = (matchId: string, status: 'live' | 'completed' = 'live') =>
  ({
    schemaVersion: 1,
    matchId,
    status,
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
    startedAt: '2026-11-26T00:00:00.000Z',
  }) as any;

async function loadService() {
  vi.resetModules();
  return import('../infrastructure/live/LivePublishService');
}

beforeEach(() => {
  fsMock.setDoc.mockReset();
  fsMock.updateDoc.mockReset();
  fsMock.updateDoc.mockResolvedValue(undefined);
  fsMock.deleteDoc.mockReset();
  stubWindow();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('D-H2 — bounded backoff, then park', () => {
  it('a persistently rejected write retries bounded-ly, then stops entirely', async () => {
    // Contract updated by Phase 1 publish health (2026-12-01): the
    // D-H2 backoff ladder still parks on its own, but while the
    // broadcast is failing the health layer re-arms the pending
    // snapshot every ~10s — bounded per failure episode — so an
    // idle scorer still recovers when the backend heals. The pin's
    // intent is unchanged: no tight spin loop, and retries DO end.
    vi.useFakeTimers();
    fsMock.setDoc.mockRejectedValue(new Error('permission-denied'));
    const svc = await loadService();

    svc.publishLiveMatch('uid-1', snapshot('m1'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);

    // Ten minutes of failure: the backoff ladder plus the health
    // retries produced more attempts than the old park-at-6 —
    // but spaced out, never a spin loop.
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    const afterTenMinutes = fsMock.setDoc.mock.calls.length;
    expect(afterTenMinutes).toBeGreaterThan(6);

    // The health bound (30 re-arms ≈ 5 min) is exhausted and the
    // backoff ladder has parked: ten further minutes add nothing.
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(afterTenMinutes);

    // A fresh publish call re-arms the normal publish path.
    svc.publishLiveMatch('uid-1', snapshot('m1'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(afterTenMinutes + 1);
  });

  it('a successful write is not re-sent by later timer activity', async () => {
    vi.useFakeTimers();
    fsMock.setDoc.mockResolvedValue(undefined);
    const svc = await loadService();
    svc.publishLiveMatch('uid-1', snapshot('m2'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);
  });
});

describe('Firestore-safe writes (2026-11-30)', () => {
  function undefinedPaths(value: unknown, path = '$'): string[] {
    if (value === undefined) return [path];
    if (Array.isArray(value)) return value.flatMap((v, i) => undefinedPaths(v, `${path}[${i}]`));
    if (value !== null && typeof value === 'object') {
      return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) =>
        undefinedPaths(v, `${path}.${k}`),
      );
    }
    return [];
  }

  it('strips undefined values from the document handed to setDoc', async () => {
    // The real SDK throws invalid-argument on ANY undefined field;
    // the mocked setDoc in this suite cannot see that, so pin the
    // boundary behaviour directly: even a contaminated snapshot
    // must reach setDoc with no undefined anywhere.
    vi.useFakeTimers();
    fsMock.setDoc.mockResolvedValue(undefined);
    const svc = await loadService();
    const dirty = snapshot('m-safe') as any;
    dirty.innings = [
      { batting: [{ name: 'RIYAD', runs: 5, dismissalText: undefined }], bowling: [] },
    ];
    dirty.current = { striker: { name: 'RIYAD', dismissalText: undefined }, bowler: null };
    svc.publishLiveMatch('uid-1', dirty);
    await vi.advanceTimersByTimeAsync(0);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);
    const written = fsMock.setDoc.mock.calls[0][1];
    expect(undefinedPaths(written)).toEqual([]);
    expect(written.ownerUid).toBe('uid-1');
    expect(written.innings[0].batting[0].name).toBe('RIYAD');
  });
});

describe('D-H3 — unpublish deletes are queued and retried', () => {
  it('a failed delete lands in the persistent queue and drains on the next publish', async () => {
    fsMock.setDoc.mockResolvedValue(undefined);
    fsMock.deleteDoc.mockRejectedValueOnce(new Error('offline'));
    const svc = await loadService();

    await svc.unpublishLiveMatch('m-gone');
    const raw = window.localStorage.getItem('csp:livePendingDeletes');
    expect(raw).toBeTruthy();
    expect(JSON.parse(raw!).map((d: any) => d.matchId)).toEqual(['m-gone']);

    fsMock.deleteDoc.mockResolvedValue(undefined);
    svc.publishLiveMatch('uid-1', snapshot('m-other'));
    // publishLiveMatch drains the delete queue synchronously-ish;
    // let the async delete settle.
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(fsMock.deleteDoc).toHaveBeenCalledTimes(2);
    expect(window.localStorage.getItem('csp:livePendingDeletes')).toBeNull();
  });
});

describe('D-M3 — clearLivePublishState drops pending work', () => {
  it('after clearing, scheduled retries never fire', async () => {
    vi.useFakeTimers();
    fsMock.setDoc.mockRejectedValue(new Error('permission-denied'));
    const svc = await loadService();
    svc.publishLiveMatch('uid-1', snapshot('m3'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);
    svc.clearLivePublishState();
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);
  });
});
