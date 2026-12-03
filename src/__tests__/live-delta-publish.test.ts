/**
 * Live improvement programme Phase 6 (2026-12-02) — delta publish.
 *
 * LivePublishService used to setDoc the FULL snapshot (tens of KB;
 * the ball-by-ball feed alone grows to its 400-entry cap) on every
 * throttled publish. It now remembers the last successfully written
 * document per match and sends only the changed top-level fields
 * via updateDoc (always plus updatedAtMs), skips the write entirely
 * when nothing but the clock changed, and falls back to a full
 * setDoc when updateDoc finds no document.
 *
 * The final describe block measures the payload sizes on an
 * engine-played full-length match (the numbers are reported in the
 * Phase-6 delivery notes): the top-level delta cannot shrink the
 * `innings` array — Firestore cannot address array elements — so
 * the per-ball saving is the static remainder (squads, points
 * table, toss, venue…) plus 100% on no-change republishes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventSourcedMatchEngine } from '../domain/cricket/match-engine/EventSourcedMatchEngine';
import { buildLiveSnapshot } from '../domain/live/buildLiveSnapshot';
import type { LivePointsTableRow } from '../domain/live/types';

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

const snapshot = (matchId: string, over: Record<string, unknown> = {}) =>
  ({
    schemaVersion: 2,
    matchId,
    status: 'live',
    teamA: 'Alpha',
    teamB: 'Beta',
    tournamentName: null,
    venue: null,
    squads: null,
    pointsTable: null,
    formatLabel: 'T20',
    tossText: null,
    innings: [],
    current: null,
    statusLine: 'Alpha batting',
    resultText: null,
    startedAt: '2026-12-02T00:00:00.000Z',
    ...over,
  }) as any;

async function loadService() {
  vi.resetModules();
  return import('../infrastructure/live/LivePublishService');
}

beforeEach(() => {
  fsMock.setDoc.mockReset().mockResolvedValue(undefined);
  fsMock.updateDoc.mockReset().mockResolvedValue(undefined);
  fsMock.deleteDoc.mockReset().mockResolvedValue(undefined);
  // Bug Hunt 5 A5-9: existence checks during no-change stretches
  // find the document present unless a test says otherwise.
  fsMock.getDoc.mockReset().mockResolvedValue({ exists: () => true });
  stubWindow();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Publish and let the (fake) clock run past the throttle so the
 * trailing flush lands too. */
async function publishAndSettle(
  svc: Awaited<ReturnType<typeof loadService>>,
  snap: any,
): Promise<void> {
  svc.publishLiveMatch('uid-1', snap);
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(2000);
}

describe('computeLiveDelta — pure diff', () => {
  it('returns null when only updatedAtMs differs', async () => {
    const { computeLiveDelta } = await loadService();
    const prev = { a: 1, b: { c: [1, 2] }, updatedAtMs: 5 };
    expect(computeLiveDelta(prev, { ...prev, updatedAtMs: 9 })).toBeNull();
  });

  it('returns exactly the changed top-level fields', async () => {
    const { computeLiveDelta } = await loadService();
    const prev = { a: 1, b: 'x', innings: [{ runs: 1 }], updatedAtMs: 5 };
    const next = { a: 1, b: 'y', innings: [{ runs: 2 }], updatedAtMs: 6 };
    expect(computeLiveDelta(prev, next)).toEqual({ b: 'y', innings: [{ runs: 2 }] });
  });
});

describe('delta publish — write path', () => {
  it('first publish is a full setDoc (no updateDoc)', async () => {
    vi.useFakeTimers();
    const svc = await loadService();
    await publishAndSettle(svc, snapshot('d-first'));
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);
    expect(fsMock.updateDoc).not.toHaveBeenCalled();
    const written = fsMock.setDoc.mock.calls[0][1];
    expect(written.teamA).toBe('Alpha');
    expect(written.ownerUid).toBe('uid-1');
    expect(typeof written.updatedAtMs).toBe('number');
  });

  it('a subsequent publish writes ONLY the changed fields + updatedAtMs', async () => {
    vi.useFakeTimers();
    const svc = await loadService();
    await publishAndSettle(svc, snapshot('d-delta'));
    fsMock.setDoc.mockClear();
    fsMock.updateDoc.mockClear();

    await publishAndSettle(
      svc,
      snapshot('d-delta', {
        statusLine: 'Alpha 12/0 (1.0 ov)',
        current: { battingTeam: 'Alpha', runs: 12, wickets: 0 },
      }),
    );
    expect(fsMock.setDoc).not.toHaveBeenCalled();
    expect(fsMock.updateDoc).toHaveBeenCalledTimes(1);
    const payload = fsMock.updateDoc.mock.calls[0][1];
    expect(Object.keys(payload).sort()).toEqual(['current', 'statusLine', 'updatedAtMs']);
    expect(payload.statusLine).toBe('Alpha 12/0 (1.0 ov)');
    expect(payload.current.runs).toBe(12);
  });

  it('a no-change publish performs NO Firestore write but records ok health', async () => {
    vi.useFakeTimers();
    const svc = await loadService();
    await publishAndSettle(svc, snapshot('d-same'));
    fsMock.setDoc.mockClear();
    fsMock.updateDoc.mockClear();

    await publishAndSettle(svc, snapshot('d-same'));
    expect(fsMock.setDoc).not.toHaveBeenCalled();
    expect(fsMock.updateDoc).not.toHaveBeenCalled();
    expect(svc.getLivePublishHealth('d-same')?.state).toBe('ok');
  });

  it('Bug Hunt 4 A-F2: a stale no-change republish refreshes updatedAtMs with a one-field heartbeat write', async () => {
    vi.useFakeTimers();
    const svc = await loadService();
    await publishAndSettle(svc, snapshot('d-beat'));
    fsMock.setDoc.mockClear();
    fsMock.updateDoc.mockClear();

    // +5 minutes: the remembered document is still fresh — the
    // no-change publish writes nothing at all.
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    await publishAndSettle(svc, snapshot('d-beat'));
    expect(fsMock.setDoc).not.toHaveBeenCalled();
    expect(fsMock.updateDoc).not.toHaveBeenCalled();

    // +7 hours: without a refresh the server updatedAtMs would
    // cross the viewers' 6h staleness cutoff while the match sits
    // idle (rain delay) — the republish now sends exactly one
    // write carrying exactly one field.
    await vi.advanceTimersByTimeAsync(7 * 3600 * 1000);
    await publishAndSettle(svc, snapshot('d-beat'));
    expect(fsMock.setDoc).not.toHaveBeenCalled();
    expect(fsMock.updateDoc).toHaveBeenCalledTimes(1);
    expect(Object.keys(fsMock.updateDoc.mock.calls[0][1])).toEqual(['updatedAtMs']);
    expect(svc.getLivePublishHealth('d-beat')?.state).toBe('ok');

    // The heartbeat re-based the remembered document: another
    // no-change republish soon after writes nothing again.
    fsMock.updateDoc.mockClear();
    await publishAndSettle(svc, snapshot('d-beat'));
    expect(fsMock.updateDoc).not.toHaveBeenCalled();
    expect(fsMock.setDoc).not.toHaveBeenCalled();
  });

  it('updateDoc not-found falls back to a full setDoc and counts as success', async () => {
    vi.useFakeTimers();
    const svc = await loadService();
    await publishAndSettle(svc, snapshot('d-gone'));
    fsMock.setDoc.mockClear();
    fsMock.updateDoc.mockReset();
    fsMock.updateDoc.mockRejectedValue(
      Object.assign(new Error('No document to update'), { code: 'not-found' }),
    );

    await publishAndSettle(svc, snapshot('d-gone', { statusLine: 'resumed' }));
    expect(fsMock.updateDoc).toHaveBeenCalledTimes(1);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);
    // The fallback wrote the FULL document, not the delta.
    const written = fsMock.setDoc.mock.calls[0][1];
    expect(written.teamA).toBe('Alpha');
    expect(written.statusLine).toBe('resumed');
    expect(svc.getLivePublishHealth('d-gone')?.state).toBe('ok');
  });

  it('a failed delta write keeps the baseline: the retry re-sends the same delta', async () => {
    vi.useFakeTimers();
    const svc = await loadService();
    await publishAndSettle(svc, snapshot('d-retry'));
    fsMock.updateDoc.mockReset();
    fsMock.updateDoc.mockRejectedValueOnce(
      Object.assign(new Error('denied'), { code: 'permission-denied' }),
    );

    // Publish + leading-edge flush only: advancing further would
    // fire the 2s backoff retry and heal the episode inside the
    // assertion window.
    svc.publishLiveMatch('uid-1', snapshot('d-retry', { statusLine: 'v2' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(svc.getLivePublishHealth('d-retry')?.state).toBe('failing');

    fsMock.updateDoc.mockResolvedValue(undefined);
    svc.publishLiveMatch('uid-1', snapshot('d-retry', { statusLine: 'v2' }));
    // Since Bug Hunt 4 A-F3 the republish itself defers to the
    // failed write's backoff (2s) instead of attempting at once;
    // the backoff timer is what delivers the retry asserted here.
    await vi.advanceTimersByTimeAsync(2000);
    const lastPayload = fsMock.updateDoc.mock.calls[fsMock.updateDoc.mock.calls.length - 1][1];
    expect(lastPayload.statusLine).toBe('v2');
    expect(svc.getLivePublishHealth('d-retry')?.state).toBe('ok');
  });

  it('stripUndefined still guards the delta payload', async () => {
    vi.useFakeTimers();
    const svc = await loadService();
    await publishAndSettle(svc, snapshot('d-safe'));
    fsMock.updateDoc.mockClear();
    const dirty = snapshot('d-safe', {
      current: { striker: { name: 'S1', dismissalText: undefined }, runs: 3 },
    });
    await publishAndSettle(svc, dirty);
    expect(fsMock.updateDoc).toHaveBeenCalledTimes(1);
    const payload = fsMock.updateDoc.mock.calls[0][1];
    expect(JSON.stringify(payload)).not.toContain('dismissalText');
    expect(payload.current.striker.name).toBe('S1');
  });

  it('Bug Hunt 5 A5-9: a remotely deleted doc is restored by a full write at the existence check', async () => {
    vi.useFakeTimers();
    const svc = await loadService();
    await publishAndSettle(svc, snapshot('d-vanish'));
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);
    fsMock.setDoc.mockClear();
    fsMock.updateDoc.mockClear();

    // The document is deleted behind the service's back (console
    // action, a stray drain) while the broadcast sits idle.
    fsMock.getDoc.mockResolvedValue({ exists: () => false });

    // +2 min: inside the 5-minute check interval — no read and
    // no write; the check is deliberately not per-publish.
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
    await publishAndSettle(svc, snapshot('d-vanish'));
    expect(fsMock.getDoc).not.toHaveBeenCalled();
    expect(fsMock.setDoc).not.toHaveBeenCalled();
    expect(fsMock.updateDoc).not.toHaveBeenCalled();

    // +6 min: the check runs, finds the document missing, and
    // the republish restores it with a FULL write (the pre-fix
    // service reported ok health for up to 30 minutes while the
    // match was missing entirely).
    await vi.advanceTimersByTimeAsync(4 * 60 * 1000);
    await publishAndSettle(svc, snapshot('d-vanish'));
    expect(fsMock.getDoc).toHaveBeenCalledTimes(1);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);
    expect(fsMock.updateDoc).not.toHaveBeenCalled();
    expect(svc.getLivePublishHealth('d-vanish')?.state).toBe('ok');

    // The full write re-proved existence (and re-based the
    // delta): an immediate no-change republish checks nothing
    // and writes nothing.
    fsMock.getDoc.mockClear();
    fsMock.setDoc.mockClear();
    await publishAndSettle(svc, snapshot('d-vanish'));
    expect(fsMock.getDoc).not.toHaveBeenCalled();
    expect(fsMock.setDoc).not.toHaveBeenCalled();
    expect(fsMock.updateDoc).not.toHaveBeenCalled();
  });

  it('Bug Hunt 5 A5-9: an existing doc is left alone by the existence check', async () => {
    vi.useFakeTimers();
    const svc = await loadService();
    await publishAndSettle(svc, snapshot('d-present'));
    fsMock.setDoc.mockClear();
    fsMock.updateDoc.mockClear();

    await vi.advanceTimersByTimeAsync(6 * 60 * 1000);
    await publishAndSettle(svc, snapshot('d-present'));
    expect(fsMock.getDoc).toHaveBeenCalledTimes(1);
    expect(fsMock.setDoc).not.toHaveBeenCalled();
    expect(fsMock.updateDoc).not.toHaveBeenCalled();
    expect(svc.getLivePublishHealth('d-present')?.state).toBe('ok');
  });

  it('after unpublish, the next publish full-writes again', async () => {
    vi.useFakeTimers();
    const svc = await loadService();
    await publishAndSettle(svc, snapshot('d-cycle'));
    await svc.unpublishLiveMatch('d-cycle');
    fsMock.setDoc.mockClear();
    fsMock.updateDoc.mockClear();
    await publishAndSettle(svc, snapshot('d-cycle'));
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);
    expect(fsMock.updateDoc).not.toHaveBeenCalled();
  });
});

describe('builder invariant — stable top-level key set', () => {
  const EXPECTED_KEYS = [
    'current',
    'formatLabel',
    'innings',
    'matchId',
    'pointsTable',
    'resultText',
    'schemaVersion',
    'squads',
    'startedAt',
    'status',
    'statusLine',
    'teamA',
    'teamB',
    'tossText',
    'tournamentName',
    'venue',
  ];

  it('every builder output carries exactly the same top-level keys', () => {
    const engine = new EventSourcedMatchEngine({
      id: 'keys-1',
      teamA: 'Alpha',
      teamB: 'Beta',
      tossWinner: 'Alpha',
      tossDecision: 'Batting',
      totalOvers: 20,
      strikerName: 'S1',
      nonStrikerName: 'S2',
      bowlerName: 'Bowler 1',
    });
    const keySets: string[][] = [];
    keySets.push(Object.keys(buildLiveSnapshot(engine.toScorecard(), engine.events as any)).sort());
    for (let i = 0; i < 12; i++) engine.scoreBall({ runsScored: i % 3 });
    keySets.push(Object.keys(buildLiveSnapshot(engine.toScorecard(), engine.events as any)).sort());
    engine.completeMatch();
    keySets.push(Object.keys(buildLiveSnapshot(engine.toScorecard(), engine.events as any)).sort());
    for (const keys of keySets) expect(keys).toEqual(EXPECTED_KEYS);
  });
});

describe('payload size measurement — engine-played T20', () => {
  it('reports full vs delta sizes for mid-match publishes', () => {
    const engine = new EventSourcedMatchEngine({
      id: 'measure-1',
      teamA: 'Alpha',
      teamB: 'Beta',
      tossWinner: 'Alpha',
      tossDecision: 'Batting',
      totalOvers: 20,
      strikerName: 'S1',
      nonStrikerName: 'S2',
      bowlerName: 'Bowler 1',
    });
    const pointsTable: LivePointsTableRow[] = Array.from({ length: 6 }, (_, i) => ({
      team: `Team ${i + 1}`,
      played: 4,
      won: i,
      lost: 4 - i,
      tied: 0,
      points: i * 2,
      nrr: 0.125 * i,
    }));
    const bowlers = ['Bowler 1', 'Bowler 2', 'Bowler 3', 'Bowler 4', 'Bowler 5'];
    const pattern = [1, 0, 2, 4, 1, 0, 1, 6, 0, 1, 2, 0];
    let bowlerIdx = 0;
    let wickets = 0;
    let prevDoc: Record<string, unknown> | null = null;
    const fullSizes: number[] = [];
    const deltaSizes: number[] = [];
    const changedFieldCounts = new Map<string, number>();

    // computeLiveDelta is module-internal to the service; reach it
    // through a fresh import (the service module is already loaded
    // by the suites above via vi.resetModules in loadService, so
    // import it directly here).
    return import('../infrastructure/live/LivePublishService').then(({ computeLiveDelta }) => {
      for (let i = 0; i < 500; i++) {
        const sc0 = engine.toScorecard();
        if (sc0.status === 'COMPLETED') break;
        if (engine.currentInningsNumber === 1 && engine.isInningsOver) {
          engine.startSecondInnings('T1', 'T2', 'Bowler 1');
          bowlerIdx = 0;
          continue;
        }
        if (engine.currentInnings.isOverComplete) {
          bowlerIdx = (bowlerIdx + 1) % bowlers.length;
          if (!engine.changeBowler(bowlers[bowlerIdx]).success) break;
          continue;
        }
        const isWicket = i % 29 === 28 && wickets < 18;
        const before = engine.events.length;
        engine.scoreBall(
          isWicket
            ? { runsScored: 0, isWicket: true, dismissalType: 'Bowled' }
            : { runsScored: pattern[i % pattern.length] },
        );
        if (engine.events.length === before) break;
        if (isWicket) wickets++;

        const snap = buildLiveSnapshot(engine.toScorecard(), engine.events as any, {
          tournamentName: 'Measure Cup',
          pointsTable,
        });
        const doc = { ...snap, ownerUid: 'uid-1', updatedAtMs: 1_000_000 + i } as unknown as Record<
          string,
          unknown
        >;
        if (prevDoc && i >= 60) {
          const delta = computeLiveDelta(prevDoc, doc);
          fullSizes.push(JSON.stringify(doc).length);
          deltaSizes.push(
            delta
              ? JSON.stringify({ ...delta, updatedAtMs: doc.updatedAtMs }).length
              : JSON.stringify({ updatedAtMs: doc.updatedAtMs }).length,
          );
          if (delta) {
            for (const k of Object.keys(delta)) {
              changedFieldCounts.set(k, (changedFieldCounts.get(k) ?? 0) + 1);
            }
          }
        }
        prevDoc = doc;
      }

      const median = (a: number[]): number => {
        const s = [...a].sort((x, y) => x - y);
        return s[Math.floor(s.length / 2)];
      };
      // eslint-disable-next-line no-console
      console.log(
        `[phase6-measure] samples=${fullSizes.length} fullMedian=${median(fullSizes)}B ` +
          `fullMax=${Math.max(...fullSizes)}B deltaMedian=${median(deltaSizes)}B ` +
          `deltaMax=${Math.max(...deltaSizes)}B changedFields=${JSON.stringify(Object.fromEntries(changedFieldCounts))}`,
      );
      expect(fullSizes.length).toBeGreaterThan(50);
      expect(median(deltaSizes)).toBeLessThan(median(fullSizes));
    });
  });
});
