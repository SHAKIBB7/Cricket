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
  getDoc: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  doc: vi.fn((_db: any, col: string, id: string) => ({ col, id })),
  setDoc: fsMock.setDoc,
  updateDoc: fsMock.updateDoc,
  deleteDoc: fsMock.deleteDoc,
  getDoc: fsMock.getDoc,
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

/** Like stubWindow, but records 'online' listeners so a test can
 * fire the connectivity event the service hooks. */
function stubCapturingWindow() {
  const store = new Map<string, string>();
  const listeners = new Map<string, Array<() => void>>();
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
  vi.stubGlobal('window', {
    localStorage: shim,
    addEventListener: (type: string, fn: () => void) => {
      const arr = listeners.get(type) ?? [];
      arr.push(fn);
      listeners.set(type, arr);
    },
  });
  vi.stubGlobal('localStorage', shim);
  return {
    fireOnline: () => {
      for (const fn of listeners.get('online') ?? []) fn();
    },
  };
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
  // Bug Hunt 5 A5-9: the service existence-checks the server doc
  // during no-change stretches; by default it exists.
  fsMock.getDoc.mockReset().mockResolvedValue({ exists: () => true });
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
    // idle scorer still recovers when the backend heals.
    //
    // Contract reconciled again by Bug Hunt 4 A-F3 (2026-12-02):
    // the pin previously ended with "a fresh publish call re-arms
    // the normal publish path" — but publish calls resetting the
    // failure count is EXACTLY what defeated the backoff in the
    // audit (every ball during an outage attempted immediately;
    // parking never engaged). The corrected combined behaviour
    // pinned below: failures reset ONLY on a successful write, an
    // 'online' event, or the bounded health re-arm; an ordinary
    // publish against a parked entry attempts nothing; the
    // 'online' event is the publish-path re-arm. The pin's intent
    // is unchanged: no tight spin loop, and retries DO end.
    vi.useFakeTimers();
    fsMock.setDoc.mockRejectedValue(new Error('permission-denied'));
    const win = stubCapturingWindow();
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

    // A fresh publish call does NOT re-arm a parked entry (A-F3):
    // it updates the pending snapshot but attempts nothing.
    svc.publishLiveMatch('uid-1', snapshot('m1'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(afterTenMinutes);

    // A genuine connectivity change re-arms: the 'online' hook
    // resets the failure count and flushes the dirty entry.
    win.fireOnline();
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

describe('Bug Hunt 4 A-F3 — the backoff binds ordinary publishes', () => {
  it('three publishes 100ms apart during an outage produce ONE immediate attempt', async () => {
    vi.useFakeTimers();
    fsMock.setDoc.mockRejectedValue(new Error('permission-denied'));
    const svc = await loadService();

    svc.publishLiveMatch('uid-1', snapshot('m-backoff'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);

    // Two more publishes inside the first backoff window (2s):
    // they update the pending snapshot but attempt nothing — the
    // pre-fix code reset the failure count on each one and
    // attempted immediately every time.
    await vi.advanceTimersByTimeAsync(100);
    svc.publishLiveMatch('uid-1', snapshot('m-backoff'));
    await vi.advanceTimersByTimeAsync(100);
    svc.publishLiveMatch('uid-1', snapshot('m-backoff'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);

    // The retry timer delivers the next attempt when the backoff
    // expires.
    await vi.advanceTimersByTimeAsync(2000);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(2);
  });

  it('parking engages after MAX_FAILURES despite continuing publishes; an online event + healed backend recovers', async () => {
    vi.useFakeTimers();
    fsMock.setDoc.mockRejectedValue(new Error('permission-denied'));
    const win = stubCapturingWindow();
    const svc = await loadService();

    // Five minutes of scoring against a dead backend: a publish
    // every 10s (balls keep coming) while backoffs and the health
    // re-arm fire in between.
    svc.publishLiveMatch('uid-1', snapshot('m-park'));
    for (let i = 0; i < 30; i++) {
      await vi.advanceTimersByTimeAsync(10_000);
      svc.publishLiveMatch('uid-1', snapshot('m-park'));
    }
    // Let the health bound exhaust and the ladder park.
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    const parkedAt = fsMock.setDoc.mock.calls.length;
    expect(parkedAt).toBeGreaterThan(6);

    // Parked: further publishes and time produce no attempts.
    svc.publishLiveMatch('uid-1', snapshot('m-park'));
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(parkedAt);
    expect(svc.getLivePublishHealth('m-park')?.state).toBe('failing');

    // Recovery: connectivity returns (re-arm) and the backend has
    // healed — the pending snapshot lands and health flips to ok.
    fsMock.setDoc.mockResolvedValue(undefined);
    win.fireOnline();
    await vi.advanceTimersByTimeAsync(0);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(parkedAt + 1);
    expect(svc.getLivePublishHealth('m-park')?.state).toBe('ok');
  });
});

describe('Bug Hunt 4 A-F4 — unpublish vs an in-flight flush', () => {
  it('a flush settling after unpublish resurrects neither health nor the delta baseline', async () => {
    vi.useFakeTimers();
    fsMock.setDoc.mockResolvedValue(undefined);
    fsMock.deleteDoc.mockResolvedValue(undefined);
    const svc = await loadService();

    // First broadcast writes the full doc (delta baseline set).
    svc.publishLiveMatch('uid-1', snapshot('m-race'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);

    // Second publish takes the delta path and hangs mid-updateDoc.
    let settleUpdate: (() => void) | null = null;
    fsMock.updateDoc.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          settleUpdate = () => resolve();
        }),
    );
    svc.publishLiveMatch('uid-1', { ...snapshot('m-race'), statusLine: 'changed' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(fsMock.updateDoc).toHaveBeenCalledTimes(1);

    // Unpublish mid-flight: the delete waits for the flush.
    const unpublishPromise = svc.unpublishLiveMatch('m-race');
    await vi.advanceTimersByTimeAsync(0);
    expect(fsMock.deleteDoc).not.toHaveBeenCalled();

    settleUpdate!();
    await unpublishPromise;
    expect(fsMock.deleteDoc).toHaveBeenCalledTimes(1);
    // The audit probe: health must NOT be resurrected by the
    // flush's late recordHealthSuccess.
    expect(svc.getLivePublishHealth('m-race')).toBeNull();

    // And the next broadcast's first write is a full setDoc —
    // the flush's late markSent must not have resurrected the
    // delta baseline (which would have made it an updateDoc).
    fsMock.setDoc.mockClear();
    fsMock.updateDoc.mockClear();
    svc.publishLiveMatch('uid-1', snapshot('m-race'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);
    expect(fsMock.updateDoc).not.toHaveBeenCalled();
  });
});

describe('Bug Hunt 5 A5-1 — an unpublish superseded by a re-broadcast runs no cleanup', () => {
  it('no deleteDoc after the re-broadcast write; health and delta baseline survive', async () => {
    vi.useFakeTimers();
    fsMock.setDoc.mockResolvedValue(undefined);
    fsMock.deleteDoc.mockResolvedValue(undefined);
    const svc = await loadService();

    // First broadcast writes the full doc (delta baseline set).
    svc.publishLiveMatch('uid-1', snapshot('m-re'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);

    // Second publish takes the delta path and hangs mid-updateDoc.
    let settleUpdate: (() => void) | null = null;
    fsMock.updateDoc.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          settleUpdate = () => resolve();
        }),
    );
    svc.publishLiveMatch('uid-1', { ...snapshot('m-re'), statusLine: 'changed' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(fsMock.updateDoc).toHaveBeenCalledTimes(1);

    // Unpublish starts: tombstones the match and awaits the flush.
    const unpublishPromise = svc.unpublishLiveMatch('m-re');
    await vi.advanceTimersByTimeAsync(0);
    expect(fsMock.deleteDoc).not.toHaveBeenCalled();

    // The scorer re-broadcasts while the unpublish is still
    // waiting: the tombstone lifts (epoch bump) and a new write
    // lands for the new broadcast.
    svc.publishLiveMatch('uid-1', { ...snapshot('m-re'), statusLine: 'back on air' });
    await vi.advanceTimersByTimeAsync(2000);

    // The held flush settles; the unpublish resumes — and its
    // deferred cleanup must NOT run: the pre-fix cleanup deleted
    // the NEW broadcast's document and wiped its notify state
    // (a duplicate start announcement followed).
    settleUpdate!();
    await unpublishPromise;
    expect(fsMock.deleteDoc).not.toHaveBeenCalled();
    // Health was not wiped by the superseded cleanup.
    expect(svc.getLivePublishHealth('m-re')).not.toBeNull();

    // The delta baseline survived too: the next publish is a
    // delta updateDoc, not a full setDoc.
    fsMock.setDoc.mockClear();
    fsMock.updateDoc.mockClear();
    svc.publishLiveMatch('uid-1', { ...snapshot('m-re'), statusLine: 'still on air' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(fsMock.updateDoc).toHaveBeenCalled();
    expect(fsMock.setDoc).not.toHaveBeenCalled();
  });
});

describe('Bug Hunt 5 A5-5 — a parked entry recovers via ordinary publishes after the cooldown', () => {
  it('publishes inside the 15-min park cooldown attempt nothing; the first past it starts a fresh episode', async () => {
    vi.useFakeTimers();
    fsMock.setDoc.mockRejectedValue(new Error('permission-denied'));
    const svc = await loadService();

    svc.publishLiveMatch('uid-1', snapshot('m-cool'));
    // Drive the entry to silence: the backoff ladder parks and
    // the bounded health retries exhaust. Advance in steps until
    // the attempt count has been stable for a full 3 minutes —
    // longer than the longest backoff (60s), so no timer can
    // still be pending — which puts the park within ~3 minutes
    // behind this moment, and the cooldown assertions below keep
    // a ≥5-minute margin on both sides of the 15-minute bound.
    let lastCount = -1;
    let stableSteps = 0;
    for (let i = 0; i < 400 && stableSteps < 18; i++) {
      await vi.advanceTimersByTimeAsync(10_000);
      const count = fsMock.setDoc.mock.calls.length;
      stableSteps = count === lastCount ? stableSteps + 1 : 0;
      lastCount = count;
    }
    const parkedCount = fsMock.setDoc.mock.calls.length;
    expect(parkedCount).toBeGreaterThan(6);
    expect(svc.getLivePublishHealth('m-cool')?.state).toBe('failing');

    // The backend heals — but publishes inside the cooldown
    // still attempt nothing (no re-arm storm against a backend
    // that may only have flickered).
    fsMock.setDoc.mockResolvedValue(undefined);
    svc.publishLiveMatch('uid-1', snapshot('m-cool'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(parkedCount);
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    svc.publishLiveMatch('uid-1', snapshot('m-cool'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(parkedCount);

    // Past the cooldown, the next ordinary publish makes the
    // fresh attempt — and it lands, ending the episode.
    await vi.advanceTimersByTimeAsync(11 * 60 * 1000);
    svc.publishLiveMatch('uid-1', snapshot('m-cool'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(parkedCount + 1);
    expect(svc.getLivePublishHealth('m-cool')?.state).toBe('ok');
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
