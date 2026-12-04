/**
 * Live improvement programme Phase 1 (2026-12-01) — viewer presence;
 * Phase 5.1b (2026-12-04) — presence cost mitigations.
 *
 * Pins for LivePresenceService:
 *  - viewerCountWindow: the count's admission window (fresh
 *    heartbeats admitted, stale ones aged out, modestly-future
 *    timestamps admitted as honest clock skew, far-future forged
 *    timestamps excluded — Bug Hunt 5 C5-1);
 *  - fetchViewerCount: ONE polled server-side count() aggregation
 *    per call, built on that window, returning the EXACT count;
 *  - subscribeViewerCount: polls immediately and every
 *    VIEWER_COUNT_POLL_MS, stops after unsubscribe, and a failed
 *    poll reports null without being terminal;
 *  - registerViewerPresence: heartbeats on mount + interval with a
 *    body of exactly { ts }, and deletes the doc on stop.
 *
 * PIN CHANGES in Phase 5.1b (each justified at its test):
 *  - VIEWER_HEARTBEAT_MS 25 s → 60 s and VIEWER_STALE_MS 90 s →
 *    180 s (mitigation 1 of PHASE5_BLAZE_COST_MODEL §5).
 *  - The streaming count listener is GONE: no onSnapshot on the
 *    viewers subcollection anywhere (the old design's reads grew
 *    as ≈ 432 × N² per match). subscribeViewerCount's snapshot /
 *    decay / terminal-error tests are replaced by poll tests.
 *  - countActiveViewers (the pure client-side count over streamed
 *    docs) is removed; its admission semantics survive as
 *    viewerCountWindow, the query bounds the server count uses,
 *    and its tests are re-pinned against the window.
 *  - MAX_COUNTED_VIEWERS (the Bug Hunt 4 D-MED-2 200-doc display
 *    bound) is removed: an aggregation count is exact, so the
 *    flood pin is replaced by an exact-count pin.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const fsMock = vi.hoisted(() => ({
  setDoc: vi.fn(),
  deleteDoc: vi.fn(),
  getCountFromServer: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
}));

const fbMock = vi.hoisted(() => ({
  checkFirebaseConfigured: vi.fn().mockReturnValue(true),
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: any, ...path: string[]) => ({ path })),
  doc: vi.fn((_db: any, ...path: string[]) => ({ path })),
  setDoc: fsMock.setDoc,
  deleteDoc: fsMock.deleteDoc,
  getCountFromServer: fsMock.getCountFromServer,
  query: fsMock.query,
  where: fsMock.where,
}));

vi.mock('../infrastructure/auth/firebase', () => ({
  firestore: { isMock: true },
  checkFirebaseConfigured: fbMock.checkFirebaseConfigured,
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

/** The server count's admission, evaluated the way the count()
 * query applies it: a doc with stamp `ts` is counted at `now`
 * iff it falls inside viewerCountWindow(now). */
function admitted(
  svc: Awaited<ReturnType<typeof loadService>>,
  ts: number,
  now: number,
): boolean {
  const w = svc.viewerCountWindow(now);
  return ts > w.afterExclusive && ts <= w.upToInclusive;
}

beforeEach(() => {
  fsMock.setDoc.mockReset().mockResolvedValue(undefined);
  fsMock.deleteDoc.mockReset().mockResolvedValue(undefined);
  fsMock.getCountFromServer
    .mockReset()
    .mockResolvedValue({ data: () => ({ count: 0 }) });
  fsMock.query
    .mockReset()
    .mockImplementation((ref: any, ...constraints: any[]) => ({ ref, constraints }));
  fsMock.where
    .mockReset()
    .mockImplementation((field: string, op: string, value: unknown) => ({ field, op, value }));
  fbMock.checkFirebaseConfigured.mockReset().mockReturnValue(true);
  stubWindow();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Phase 5.1b constants — heartbeat and staleness', () => {
  it('heartbeat is 60s, staleness 180s, poll 30s, skew bound unchanged', async () => {
    const svc = await loadService();
    // PIN CHANGE (justified): VIEWER_HEARTBEAT_MS was 25_000 and
    // VIEWER_STALE_MS was 90_000 through Bug Hunt 5. Phase 5.1b
    // mitigation 1 slows the beat to 60 s (180 heartbeat writes
    // per viewer per 3 h match instead of 432) and widens the
    // window to 180 s = 3 full beats, the same no-flicker
    // tolerance class as the old 90 s / 25 s ≈ 3.6 beats.
    expect(svc.VIEWER_HEARTBEAT_MS).toBe(60_000);
    expect(svc.VIEWER_STALE_MS).toBe(180_000);
    expect(svc.VIEWER_COUNT_POLL_MS).toBe(30_000);
    // The Bug Hunt 5 C5-1 forged-future bound does NOT move.
    expect(svc.MAX_FUTURE_SKEW_MS).toBe(120_000);
  });

  it('the service never streams presence: no onSnapshot in the source', async () => {
    // PIN CHANGE (justified): subscribeViewerCount used to be an
    // onSnapshot listener (Bug Hunt 4 D-MED-2 bounded its window;
    // Bug Hunt 5 pinned its decay/error behaviour). Phase 5.1b
    // replaces the listener with a polled count() aggregation —
    // the quadratic read shape (432 × N²) was the listener
    // itself, so the mechanism, not just its constants, is pinned
    // absent here.
    const src = fs.readFileSync(
      path.join(process.cwd(), 'src/infrastructure/live/LivePresenceService.ts'),
      'utf8',
    );
    // No listener CALL and no bounded streaming query remain (the
    // header comment may still name the old mechanism in prose).
    expect(src).not.toMatch(/\bonSnapshot\s*\(/);
    expect(src).not.toContain("orderBy('ts'");
    expect(src).toContain('getCountFromServer');
  });
});

describe('viewerCountWindow — the count admission window', () => {
  it('admits only heartbeats fresher than the 180s window', async () => {
    const svc = await loadService();
    const now = 1_000_000;
    // PIN CHANGE (justified): this is the old countActiveViewers
    // "counts only heartbeats fresher than the 90s window" pin,
    // re-expressed against the query window at the new 180 s
    // staleness. The lower bound is exclusive: a heartbeat exactly
    // VIEWER_STALE_MS old has aged out.
    expect(admitted(svc, now, now)).toBe(true); // just beat
    expect(admitted(svc, now - 179_999, now)).toBe(true); // still fresh
    expect(admitted(svc, now - 180_000, now)).toBe(false); // at the edge — stale
    expect(admitted(svc, now - 300_000, now)).toBe(false); // long gone
  });

  it('admits modestly-future timestamps (honest clock skew), which then age out normally', async () => {
    const svc = await loadService();
    const now = 1_000_000;
    // A doc stamped a minute in the future (a fast device clock)
    // counts as present NOW — but once the writer stops, real time
    // catches up and it ages out like any other heartbeat (the
    // window's lower bound passes its stamp VIEWER_STALE_MS after
    // the stamp itself).
    expect(admitted(svc, now + 60_000, now)).toBe(true);
    expect(admitted(svc, now + 60_000, now + 60_000 + 180_000)).toBe(false);
  });

  it('Bug Hunt 5 C5-1: a far-future forged ts is excluded, not clamped — it cannot pin a phantom viewer', async () => {
    const svc = await loadService();
    const T = 1_000_000;
    const forged = T + 900_000;
    // Re-pinned from countActiveViewers to the query window (the
    // mechanism changed in Phase 5.1b; the C5-1 semantics did
    // not): the forged doc is admitted at NO point during its
    // forged lead beyond the skew bound.
    expect(admitted(svc, forged, T)).toBe(false);
    expect(admitted(svc, forged, T + 450_000)).toBe(false);
    // Lead is 120_001 ms here — still beyond MAX_FUTURE_SKEW_MS.
    expect(admitted(svc, forged, T + 779_999)).toBe(false);
    expect(svc.MAX_FUTURE_SKEW_MS).toBe(120_000);
    expect(admitted(svc, T + 3_600_000, T)).toBe(false);
  });

  it('Bug Hunt 5 C5-1: forged far-future docs do not crowd honest viewers out of the count', async () => {
    const svc = await loadService();
    const T = 1_000_000;
    // Under the streamed design this pinned that 200 forged docs
    // could not occupy the bounded window ahead of 5 honest ones.
    // Admission is now per-document against the window (a server
    // count has no window to crowd), so the same set admits
    // exactly the honest heartbeats.
    const stamps = [
      ...Array.from({ length: 200 }, () => T + 900_000),
      ...Array.from({ length: 5 }, () => T),
    ];
    expect(stamps.filter((ts) => admitted(svc, ts, T))).toHaveLength(5);
  });
});

describe('fetchViewerCount — one polled server count', () => {
  it('queries the viewers subcollection with the admission window as two ts bounds', async () => {
    const svc = await loadService();
    const now = 5_000_000;
    await svc.fetchViewerCount('m-count', now);
    expect(fsMock.where).toHaveBeenCalledTimes(2);
    expect(fsMock.where).toHaveBeenCalledWith('ts', '>', now - svc.VIEWER_STALE_MS);
    expect(fsMock.where).toHaveBeenCalledWith('ts', '<=', now + svc.MAX_FUTURE_SKEW_MS);
    expect(fsMock.getCountFromServer).toHaveBeenCalledTimes(1);
  });

  it('returns the server count EXACTLY — no 200 cap', async () => {
    // PIN CHANGE (justified): Bug Hunt 4 D-MED-2 pinned the
    // displayed count capping at MAX_COUNTED_VIEWERS = 200 (the
    // streaming listener's bounded window). A count() aggregation
    // reads no documents, so there is nothing to bound: the count
    // is exact at any audience size and the cap export is gone.
    fsMock.getCountFromServer.mockResolvedValue({ data: () => ({ count: 537 }) });
    const svc = await loadService();
    await expect(svc.fetchViewerCount('m-big')).resolves.toBe(537);
    expect('MAX_COUNTED_VIEWERS' in svc).toBe(false);
  });

  it('returns null when the count query fails (the chip hides, the page is unaffected)', async () => {
    fsMock.getCountFromServer.mockRejectedValue(new Error('unavailable'));
    const svc = await loadService();
    await expect(svc.fetchViewerCount('m-err')).resolves.toBeNull();
  });

  it('returns null without querying when Firebase is not configured', async () => {
    fbMock.checkFirebaseConfigured.mockReturnValue(false);
    const svc = await loadService();
    await expect(svc.fetchViewerCount('m-off')).resolves.toBeNull();
    expect(fsMock.getCountFromServer).not.toHaveBeenCalled();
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

describe('subscribeViewerCount — polled counts', () => {
  it('polls immediately, then refreshes on the poll interval with fresh values', async () => {
    vi.useFakeTimers();
    let serverCount = 2;
    fsMock.getCountFromServer.mockImplementation(() =>
      Promise.resolve({ data: () => ({ count: serverCount }) }),
    );
    const svc = await loadService();
    const counts: (number | null)[] = [];
    const unsub = svc.subscribeViewerCount('m-poll', (c) => counts.push(c));

    // The first poll is immediate (no interval wait).
    await vi.advanceTimersByTimeAsync(0);
    expect(counts).toEqual([2]);
    expect(fsMock.getCountFromServer).toHaveBeenCalledTimes(1);

    // Nothing re-polls before the interval elapses.
    await vi.advanceTimersByTimeAsync(svc.VIEWER_COUNT_POLL_MS - 1);
    expect(fsMock.getCountFromServer).toHaveBeenCalledTimes(1);

    // The next poll delivers the FRESH server value — departures
    // and arrivals both show up within one poll interval.
    serverCount = 5;
    await vi.advanceTimersByTimeAsync(1);
    expect(counts).toEqual([2, 5]);
    expect(fsMock.getCountFromServer).toHaveBeenCalledTimes(2);
    unsub();
  });

  it('stops polling after unsubscribe — no more queries, no more callbacks', async () => {
    vi.useFakeTimers();
    fsMock.getCountFromServer.mockResolvedValue({ data: () => ({ count: 3 }) });
    const svc = await loadService();
    const counts: (number | null)[] = [];
    const unsub = svc.subscribeViewerCount('m-stop', (c) => counts.push(c));
    await vi.advanceTimersByTimeAsync(0);
    expect(counts).toEqual([3]);

    unsub();
    await vi.advanceTimersByTimeAsync(5 * svc.VIEWER_COUNT_POLL_MS);
    expect(fsMock.getCountFromServer).toHaveBeenCalledTimes(1);
    expect(counts).toEqual([3]);
  });

  it('reports null when Firebase is not configured, and never polls', async () => {
    vi.useFakeTimers();
    fbMock.checkFirebaseConfigured.mockReturnValue(false);
    const svc = await loadService();
    const counts: (number | null)[] = [];
    const unsub = svc.subscribeViewerCount('m-off', (c) => counts.push(c));
    expect(counts).toEqual([null]);
    await vi.advanceTimersByTimeAsync(3 * svc.VIEWER_COUNT_POLL_MS);
    expect(fsMock.getCountFromServer).not.toHaveBeenCalled();
    expect(counts).toEqual([null]);
    unsub();
  });

  it('a failed poll reports null but is NOT terminal — the next poll recovers with a fresh count', async () => {
    // PIN CHANGE (justified): Bug Hunt 4 C-LOW-1 pinned that a
    // listener error is terminal and no count may be reported
    // afterwards. That guarded the OLD mechanism's hazard: the
    // local re-count recomputing from a FROZEN snapshot and
    // resurrecting a stale count over the error's null. Polling
    // has no frozen snapshot — every value is freshly fetched
    // from the server — so recovery is safe and the pin is
    // superseded: failure → null for that cycle, next success →
    // the fresh count.
    vi.useFakeTimers();
    let fail = false;
    fsMock.getCountFromServer.mockImplementation(() =>
      fail
        ? Promise.reject(new Error('unavailable'))
        : Promise.resolve({ data: () => ({ count: 7 }) }),
    );
    const svc = await loadService();
    const counts: (number | null)[] = [];
    const unsub = svc.subscribeViewerCount('m-flap', (c) => counts.push(c));

    await vi.advanceTimersByTimeAsync(0);
    expect(counts).toEqual([7]);

    fail = true;
    await vi.advanceTimersByTimeAsync(svc.VIEWER_COUNT_POLL_MS);
    expect(counts).toEqual([7, null]);

    fail = false;
    await vi.advanceTimersByTimeAsync(svc.VIEWER_COUNT_POLL_MS);
    expect(counts).toEqual([7, null, 7]);
    unsub();
  });
});
