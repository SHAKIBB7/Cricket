/**
 * Live improvement programme Phase 1 (2026-12-01) — publish health.
 *
 * LivePublishService still swallows every publish error (scoring
 * must never break), but the outcome is recorded and observable:
 *  - getLivePublishHealth / subscribeLivePublishHealth expose the
 *    last write outcome (ok / failing, timestamps, error code);
 *  - while a broadcast is failing, a bounded health retry
 *    re-attempts the pending snapshot every ~10s even when the
 *    scorer is idle, and stops on success / off air.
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

const snapshot = (matchId: string) =>
  ({
    schemaVersion: 2,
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
    startedAt: '2026-12-01T00:00:00.000Z',
  }) as any;

const denied = () =>
  Object.assign(new Error('Missing or insufficient permissions.'), {
    code: 'permission-denied',
  });

async function loadService() {
  vi.resetModules();
  return import('../infrastructure/live/LivePublishService');
}

beforeEach(() => {
  fsMock.setDoc.mockReset();
  fsMock.updateDoc.mockReset();
  fsMock.updateDoc.mockResolvedValue(undefined);
  fsMock.deleteDoc.mockReset();
  fsMock.deleteDoc.mockResolvedValue(undefined);
  fsMock.getDoc.mockReset().mockResolvedValue({ exists: () => true });
  stubWindow();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('publish health — recorded outcomes', () => {
  it('a successful write records ok health with a success timestamp', async () => {
    vi.useFakeTimers();
    fsMock.setDoc.mockResolvedValue(undefined);
    const svc = await loadService();
    expect(svc.getLivePublishHealth('h-ok')).toBeNull();

    const seen: unknown[] = [];
    const unsub = svc.subscribeLivePublishHealth('h-ok', (h) => seen.push(h));
    expect(seen).toEqual([null]); // immediate fire with current value

    svc.publishLiveMatch('uid-1', snapshot('h-ok'));
    await vi.advanceTimersByTimeAsync(0);

    const health = svc.getLivePublishHealth('h-ok');
    expect(health?.state).toBe('ok');
    expect(typeof health?.lastSuccessAt).toBe('number');
    expect(health?.errorCode).toBeNull();
    expect(health?.consecutiveFailures).toBe(0);
    expect(seen[seen.length - 1]).toEqual(health);
    unsub();
  });

  it('a failed write records failing health with the Firebase error code', async () => {
    vi.useFakeTimers();
    fsMock.setDoc.mockRejectedValue(denied());
    const svc = await loadService();

    svc.publishLiveMatch('uid-1', snapshot('h-fail'));
    await vi.advanceTimersByTimeAsync(0);

    const health = svc.getLivePublishHealth('h-fail');
    expect(health?.state).toBe('failing');
    expect(health?.errorCode).toBe('permission-denied');
    expect(health?.errorMessage).toContain('insufficient permissions');
    expect(typeof health?.lastFailureAt).toBe('number');
    expect(health?.lastSuccessAt).toBeNull();
    expect(health?.consecutiveFailures).toBe(1);
  });

  it('recovery: failure then success flips health back to ok and clears the error', async () => {
    vi.useFakeTimers();
    fsMock.setDoc.mockRejectedValue(denied());
    const svc = await loadService();

    svc.publishLiveMatch('uid-1', snapshot('h-rec'));
    await vi.advanceTimersByTimeAsync(0);
    expect(svc.getLivePublishHealth('h-rec')?.state).toBe('failing');
    const failedAt = svc.getLivePublishHealth('h-rec')?.lastFailureAt;

    fsMock.setDoc.mockResolvedValue(undefined);
    // A fresh publish (next ball) carries the recovery. Since Bug
    // Hunt 4 A-F3 it no longer attempts immediately — the failed
    // write's backoff (2s) binds ordinary publishes too — so the
    // assertion window advances past the backoff, whose retry
    // timer delivers the now-healthy write.
    svc.publishLiveMatch('uid-1', snapshot('h-rec'));
    await vi.advanceTimersByTimeAsync(2000);

    const health = svc.getLivePublishHealth('h-rec');
    expect(health?.state).toBe('ok');
    expect(health?.errorCode).toBeNull();
    expect(health?.errorMessage).toBeNull();
    expect(health?.consecutiveFailures).toBe(0);
    // The failure stays on the record as the last failure time.
    expect(health?.lastFailureAt).toBe(failedAt);
    expect(typeof health?.lastSuccessAt).toBe('number');
  });

  it('an unsubscribed listener stops receiving health updates', async () => {
    vi.useFakeTimers();
    fsMock.setDoc.mockResolvedValue(undefined);
    const svc = await loadService();
    const seen: unknown[] = [];
    const unsub = svc.subscribeLivePublishHealth('h-unsub', (h) => seen.push(h));
    unsub();
    svc.publishLiveMatch('uid-1', snapshot('h-unsub'));
    await vi.advanceTimersByTimeAsync(0);
    expect(seen).toEqual([null]);
    expect(svc.getLivePublishHealth('h-unsub')?.state).toBe('ok');
  });
});

describe('publish health — idle retry scheduling', () => {
  it('keeps re-attempting every ~10s while failing, with no new publish calls', async () => {
    vi.useFakeTimers();
    fsMock.setDoc.mockRejectedValue(denied());
    const svc = await loadService();

    svc.publishLiveMatch('uid-1', snapshot('h-retry'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);

    // 30 idle seconds: backoff attempts plus health re-arms —
    // crucially, attempts keep coming without any new publish.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fsMock.setDoc.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(svc.getLivePublishHealth('h-retry')?.state).toBe('failing');
    expect(svc.getLivePublishHealth('h-retry')?.consecutiveFailures).toBeGreaterThanOrEqual(2);
  });

  it('stops retrying once a write lands', async () => {
    vi.useFakeTimers();
    fsMock.setDoc.mockRejectedValue(denied());
    const svc = await loadService();

    svc.publishLiveMatch('uid-1', snapshot('h-stop'));
    await vi.advanceTimersByTimeAsync(0);
    expect(svc.getLivePublishHealth('h-stop')?.state).toBe('failing');

    fsMock.setDoc.mockResolvedValue(undefined);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(svc.getLivePublishHealth('h-stop')?.state).toBe('ok');
    const settled = fsMock.setDoc.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(settled);
  });

  it('stops retrying and clears health when the broadcast ends', async () => {
    vi.useFakeTimers();
    fsMock.setDoc.mockRejectedValue(denied());
    const svc = await loadService();

    svc.publishLiveMatch('uid-1', snapshot('h-off'));
    await vi.advanceTimersByTimeAsync(0);
    expect(svc.getLivePublishHealth('h-off')?.state).toBe('failing');

    await svc.unpublishLiveMatch('h-off');
    expect(svc.getLivePublishHealth('h-off')).toBeNull();
    const settled = fsMock.setDoc.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(settled);
  });
});
