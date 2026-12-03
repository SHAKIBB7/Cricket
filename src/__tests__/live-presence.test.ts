/**
 * Live improvement programme Phase 1 (2026-12-01) — viewer presence.
 *
 * Pins for LivePresenceService:
 *  - countActiveViewers: the pure staleness count (fresh heartbeats
 *    count, stale/malformed ones do not, future timestamps are
 *    clamped D-M1-style so they cannot pin a phantom viewer);
 *  - subscribeViewerCount: counts from snapshot docs and DECAYS on
 *    the local re-count tick even when no new snapshot arrives;
 *  - registerViewerPresence: heartbeats on mount + interval with a
 *    body of exactly { ts }, and deletes the doc on stop.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const fsMock = vi.hoisted(() => ({
  setDoc: vi.fn(),
  deleteDoc: vi.fn(),
  onSnapshot: vi.fn(),
  query: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: any, ...path: string[]) => ({ path })),
  doc: vi.fn((_db: any, ...path: string[]) => ({ path })),
  setDoc: fsMock.setDoc,
  deleteDoc: fsMock.deleteDoc,
  onSnapshot: fsMock.onSnapshot,
  query: fsMock.query,
  orderBy: fsMock.orderBy,
  limit: fsMock.limit,
}));

vi.mock('../infrastructure/auth/firebase', () => ({
  firestore: { isMock: true },
  checkFirebaseConfigured: vi.fn().mockReturnValue(true),
}));

function stubWindow() {
  const session = new Map<string, string>();
  const shim = {
    getItem: (k: string) => (session.has(k) ? session.get(k)! : null),
    setItem: (k: string, v: string) => {
      session.set(k, String(v));
    },
    removeItem: (k: string) => {
      session.delete(k);
    },
    clear: () => session.clear(),
    key: (i: number) => [...session.keys()][i] ?? null,
    get length() {
      return session.size;
    },
  };
  vi.stubGlobal('window', {
    sessionStorage: shim,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('sessionStorage', shim);
  return shim;
}

async function loadService() {
  vi.resetModules();
  return import('../infrastructure/live/LivePresenceService');
}

beforeEach(() => {
  fsMock.setDoc.mockReset().mockResolvedValue(undefined);
  fsMock.deleteDoc.mockReset().mockResolvedValue(undefined);
  fsMock.onSnapshot.mockReset();
  // Query-chain stubs for subscribeViewerCount's bounded listener:
  // query() passes its ref through so onSnapshot sees a plain ref.
  fsMock.query.mockReset().mockImplementation((ref: any) => ref);
  fsMock.orderBy.mockReset().mockImplementation(() => ({}));
  fsMock.limit.mockReset().mockImplementation(() => ({}));
  stubWindow();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('countActiveViewers — staleness window', () => {
  it('counts only heartbeats fresher than the 90s window', async () => {
    const svc = await loadService();
    const now = 1_000_000;
    expect(
      svc.countActiveViewers(
        [
          { ts: now }, // just beat
          { ts: now - 89_999 }, // still fresh
          { ts: now - 90_000 }, // exactly at the edge — stale
          { ts: now - 300_000 }, // long gone
        ],
        now,
      ),
    ).toBe(2);
  });

  it('ignores malformed timestamps', async () => {
    const svc = await loadService();
    const now = 1_000_000;
    expect(
      svc.countActiveViewers(
        [{ ts: 'now' }, { ts: NaN }, { ts: undefined }, {}, { ts: now - 1000 }],
        now,
      ),
    ).toBe(1);
  });

  it('clamps modestly-future timestamps (honest clock skew) so they age out normally', async () => {
    const svc = await loadService();
    const now = 1_000_000;
    // A doc stamped a minute in the future (a fast device clock)
    // counts as present NOW (clamped to now) — but once the
    // writer stops, real time catches up and it ages out like any
    // other heartbeat.
    expect(svc.countActiveViewers([{ ts: now + 60_000 }], now)).toBe(1);
    expect(svc.countActiveViewers([{ ts: now + 60_000 }], now + 60_000 + 90_000)).toBe(0);
  });

  it('Bug Hunt 5 C5-1: a far-future forged ts is excluded, not clamped — it cannot pin a phantom viewer', async () => {
    const svc = await loadService();
    const T = 1_000_000;
    const forged = [{ ts: T + 900_000 }];
    // Under the old D-M1 clamp this doc counted CONTINUOUSLY for
    // ~15 minutes (age held at 0 until real time caught up) and,
    // ordered ts-desc, filled the bounded window. Now it counts
    // at NO point during its forged lead beyond the skew bound:
    expect(svc.countActiveViewers(forged, T)).toBe(0);
    expect(svc.countActiveViewers(forged, T + 450_000)).toBe(0);
    // Lead is 120_001 ms here — still beyond MAX_FUTURE_SKEW_MS.
    expect(svc.countActiveViewers(forged, T + 779_999)).toBe(0);
    expect(svc.MAX_FUTURE_SKEW_MS).toBe(120_000);
    // PIN CHANGE (justified): the pre-BH5 pin asserted a +1h doc
    // counts 1 at `now` under the clamp. C5-1 deliberately
    // supersedes that for far-future stamps — exclusion is the
    // fix; the clamp survives only inside the 120s skew bound
    // (pinned by the test above).
    expect(svc.countActiveViewers([{ ts: T + 3_600_000 }], T)).toBe(0);
  });

  it('Bug Hunt 5 C5-1: forged far-future docs do not crowd honest viewers out of the count', async () => {
    const svc = await loadService();
    const T = 1_000_000;
    const docs = [
      ...Array.from({ length: 200 }, () => ({ ts: T + 900_000 })),
      ...Array.from({ length: 5 }, () => ({ ts: T })),
    ];
    expect(svc.countActiveViewers(docs, T)).toBe(5);
  });
});

describe('firestore.rules — viewers subcollection (repo file pin)', () => {
  it('locks viewer docs to exactly { ts: number > 0 } with public read and delete', () => {
    const rules = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');
    expect(rules).toContain('match /viewers/{viewerId}');
    expect(rules).toContain("request.resource.data.keys().hasOnly(['ts'])");
    expect(rules).toContain('request.resource.data.ts > 0');
    // Bug Hunt 4 D-LOW-4: the future-ts bound was widened from
    // 5 min to 15 min so viewers with moderately fast device
    // clocks are still counted (the client-side clamp keeps a
    // forged far-future ts from pinning a phantom viewer).
    expect(rules).toContain('request.resource.data.ts <= request.time.toMillis() + 900000');
  });
});

describe('registerViewerPresence — heartbeat lifecycle', () => {
  it('writes { ts } on mount and on the heartbeat interval, deletes on stop', async () => {
    vi.useFakeTimers();
    const svc = await loadService();
    const stop = svc.registerViewerPresence('m-presence');

    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);
    const [, body] = fsMock.setDoc.mock.calls[0];
    expect(Object.keys(body)).toEqual(['ts']);
    expect(typeof body.ts).toBe('number');

    await vi.advanceTimersByTimeAsync(svc.VIEWER_HEARTBEAT_MS);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(2);

    stop();
    expect(fsMock.deleteDoc).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5 * svc.VIEWER_HEARTBEAT_MS);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(2);
  });

  it('a rejected heartbeat write is swallowed (presence never breaks the page)', async () => {
    vi.useFakeTimers();
    fsMock.setDoc.mockRejectedValue(new Error('permission-denied'));
    const svc = await loadService();
    const stop = svc.registerViewerPresence('m-denied');
    await vi.advanceTimersByTimeAsync(svc.VIEWER_HEARTBEAT_MS * 2);
    expect(fsMock.setDoc.mock.calls.length).toBeGreaterThanOrEqual(2);
    stop();
  });

  it('reuses one viewer id per tab session', async () => {
    const svc = await loadService();
    const a = svc.getViewerId();
    const b = svc.getViewerId();
    expect(a).toBeTruthy();
    expect(a).toBe(b);
  });
});

describe('subscribeViewerCount — snapshot counts that decay locally', () => {
  it('counts snapshot docs, then decays on the re-count tick with no new snapshot', async () => {
    vi.useFakeTimers();
    let snapCb: ((snap: any) => void) | null = null;
    fsMock.onSnapshot.mockImplementation((_ref: any, next: any) => {
      snapCb = next;
      return () => undefined;
    });
    const svc = await loadService();

    const counts: (number | null)[] = [];
    const unsub = svc.subscribeViewerCount('m-count', (c) => counts.push(c));

    const t0 = Date.now();
    snapCb!({
      docs: [{ data: () => ({ ts: t0 }) }, { data: () => ({ ts: t0 - 1000 }) }],
    });
    expect(counts[counts.length - 1]).toBe(2);

    // No new snapshot events; after the staleness window the local
    // re-count tick must age both heartbeats out on its own.
    await vi.advanceTimersByTimeAsync(svc.VIEWER_STALE_MS + 30_000);
    expect(counts[counts.length - 1]).toBe(0);
    unsub();
  });

  it('reports null on subscription error so the UI hides the chip', async () => {
    let errCb: ((e: any) => void) | null = null;
    fsMock.onSnapshot.mockImplementation((_ref: any, _next: any, err: any) => {
      errCb = err;
      return () => undefined;
    });
    const svc = await loadService();
    const counts: (number | null)[] = [];
    const unsub = svc.subscribeViewerCount('m-err', (c) => counts.push(c));
    errCb!(new Error('permission-denied'));
    expect(counts[counts.length - 1]).toBeNull();
    unsub();
  });

  it('Bug Hunt 4 C-LOW-1: a terminal listener error stops the re-count — no stale count resurrects over the null', async () => {
    vi.useFakeTimers();
    let snapCb: ((snap: any) => void) | null = null;
    let errCb: ((e: any) => void) | null = null;
    fsMock.onSnapshot.mockImplementation((_ref: any, next: any, err: any) => {
      snapCb = next;
      errCb = err;
      return () => undefined;
    });
    const svc = await loadService();
    const counts: (number | null)[] = [];
    const unsub = svc.subscribeViewerCount('m-err-decay', (c) => counts.push(c));

    const t0 = Date.now();
    snapCb!({ docs: [{ data: () => ({ ts: t0 }) }, { data: () => ({ ts: t0 - 1000 }) }] });
    expect(counts[counts.length - 1]).toBe(2);

    errCb!(new Error('permission-denied'));
    expect(counts[counts.length - 1]).toBeNull();
    const afterError = counts.length;

    // Several re-count ticks pass. The error is terminal, so the
    // count must stay null — the frozen snapshot must NOT be
    // recomputed into a resurrected "2".
    await vi.advanceTimersByTimeAsync(60_000);
    expect(counts.length).toBe(afterError);
    expect(counts[counts.length - 1]).toBeNull();
    unsub();
  });

  it('Bug Hunt 4 D-MED-2 (client half): the listener is bounded to the newest 200 heartbeats', async () => {
    vi.useFakeTimers();
    let snapCb: ((snap: any) => void) | null = null;
    fsMock.onSnapshot.mockImplementation((_ref: any, next: any) => {
      snapCb = next;
      return () => undefined;
    });
    const svc = await loadService();
    const counts: (number | null)[] = [];
    const unsub = svc.subscribeViewerCount('m-flood', (c) => counts.push(c));

    // The Firestore query itself is bounded: newest first, capped.
    expect(fsMock.orderBy).toHaveBeenCalledWith('ts', 'desc');
    expect(fsMock.limit).toHaveBeenCalledWith(svc.MAX_COUNTED_VIEWERS);
    expect(svc.MAX_COUNTED_VIEWERS).toBe(200);

    // Even if a snapshot ever delivered more docs than the limit
    // (a flood), the counted/displayed value caps at the bound.
    const t0 = Date.now();
    snapCb!({
      docs: Array.from({ length: 250 }, () => ({ data: () => ({ ts: t0 }) })),
    });
    expect(counts[counts.length - 1]).toBe(200);
    unsub();
  });
});
