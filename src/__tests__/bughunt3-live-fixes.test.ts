/**
 * Bug Hunt 3 (2026-11-28) — DATA & SYNC fixes, part 2:
 * LivePublishService lifecycle races.
 *
 *  - D3-4: unpublishLiveMatch must sequence its deleteDoc AFTER
 *    an in-flight publish flush settles — a delete landing
 *    before a mid-flight setDoc used to be undone by that
 *    setDoc, recreating the public live doc permanently.
 *  - D3-5: (re-)publishing a match cancels its armed +30 min
 *    completed self-delete — resuming a completed broadcast
 *    (Super Over) used to lose the live doc mid-match when the
 *    stale delete drained.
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
    startedAt: '2026-11-28T00:00:00.000Z',
  }) as any;

async function loadService() {
  vi.resetModules();
  return import('../infrastructure/live/LivePublishService');
}

const tick = () => new Promise((r) => setTimeout(r, 0));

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

describe('D3-4 — unpublish sequences after an in-flight publish flush', () => {
  it('deleteDoc waits for the mid-flight setDoc to settle, then lands last', async () => {
    const events: string[] = [];
    let settleSetDoc: (() => void) | null = null;
    fsMock.setDoc.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          settleSetDoc = () => {
            events.push('setDoc-settled');
            resolve();
          };
        }),
    );
    fsMock.deleteDoc.mockImplementation(async () => {
      events.push('deleteDoc');
    });
    const svc = await loadService();

    // Start a publish whose setDoc hangs mid-flight.
    svc.publishLiveMatch('uid-1', snapshot('m-race'));
    await tick();
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);

    // Unpublish while the write is in flight: the delete must
    // NOT be issued yet (old code deleted immediately, and the
    // settling setDoc then recreated the doc for good).
    const unpublishPromise = svc.unpublishLiveMatch('m-race');
    await tick();
    await tick();
    expect(fsMock.deleteDoc).not.toHaveBeenCalled();

    // Let the write land; the delete must follow it.
    settleSetDoc!();
    await unpublishPromise;
    expect(fsMock.deleteDoc).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['setDoc-settled', 'deleteDoc']);
  });
});

describe('D3-5 — re-publishing cancels the completed self-delete', () => {
  it('resuming a completed match disarms the +30 min delete', async () => {
    vi.useFakeTimers();
    fsMock.setDoc.mockResolvedValue(undefined);
    fsMock.deleteDoc.mockResolvedValue(undefined);
    const svc = await loadService();

    // Match completes while broadcasting → self-delete armed.
    svc.publishLiveMatch('uid-1', snapshot('m-done', 'completed'));
    await vi.advanceTimersByTimeAsync(0);
    const armed = window.localStorage.getItem('csp:livePendingDeletes');
    expect(armed).toBeTruthy();
    expect(JSON.parse(armed!).map((d: any) => d.matchId)).toEqual(['m-done']);

    // The match is resumed (Super Over) and goes live again —
    // publishing must cancel the armed delete.
    svc.publishLiveMatch('uid-1', snapshot('m-done', 'live'));
    const after = window.localStorage.getItem('csp:livePendingDeletes');
    expect(after === null || !JSON.parse(after).some((d: any) => d.matchId === 'm-done')).toBe(true);

    // Past the original 30-minute mark, unrelated activity
    // drains the delete queue — the resumed match's doc must
    // NOT be deleted.
    await vi.advanceTimersByTimeAsync(31 * 60 * 1000);
    svc.publishLiveMatch('uid-1', snapshot('m-other', 'live'));
    await vi.advanceTimersByTimeAsync(0);
    const deletedIds = fsMock.deleteDoc.mock.calls.map((c: any[]) => c[0]?.id);
    expect(deletedIds).not.toContain('m-done');
  });
});
