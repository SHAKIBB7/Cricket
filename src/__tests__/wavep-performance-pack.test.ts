// @vitest-environment jsdom
/**
 * Wave P (2026-12-05 audit fix-all) — performance pack pins:
 *
 *  #21 snapshot derivation cache: an in-place edit under the SAME
 *      eventId (Wave Y2 semantics) changes the published feed line
 *      and commentary for that ball and downstream; an unchanged
 *      rebuild is served from the cache; an undo splice drops the
 *      removed ball's line.
 *  #22 career stats session cache: an unchanged archive is not
 *      re-scanned; an archive change invalidates.
 *  #27 warm pass: metered/slow connections skip cross-route
 *      warming; no Network Information API → warm as before.
 *  #28 quota recovery: a quota-failed save runs the cleanup and
 *      retries once; a non-quota failure does not.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { DomainEvent, InningsData, MatchScorecard, Player, Bowler } from '../domain/cricket/types';
import {
  buildLiveSnapshot,
  clearLiveDerivationCaches,
  liveDerivationCacheStats,
} from '../domain/live/buildLiveSnapshot';
import { loadCareerPlayers, clearCareerPlayersCache } from '../features/players/careerStats';
import { MatchRepository } from '../infrastructure/storage/MatchRepository';
import { StorageManagerService } from '../infrastructure/storage/StorageManagerService';
import { ServiceWorkerManager } from '../infrastructure/pwa/ServiceWorkerManager';
import { db } from '../infrastructure/database/dexie-db';

// ── Fixtures ─────────────────────────────────────────────────────

function player(name: string, over: Partial<Player> = {}): Player {
  return {
    id: `p-${name}`, name, battingHand: 'Right', runs: 0, balls: 0, fours: 0, sixes: 0,
    dotBalls: 0, ballLog: [], bowlersFaced: {}, runsVsBowler: {}, isDismissed: false, ...over,
  };
}
function bowler(name: string, over: Partial<Bowler> = {}): Bowler {
  return { id: `b-${name}`, name, ballsBowled: 0, maidens: 0, runs: 0, wickets: 0, overHistory: [], ...over };
}
function innings(over: Partial<InningsData> = {}): InningsData {
  return {
    inningsNumber: 1, team: 'HUNGRY XI', bowlingTeam: 'PASASH', totalRuns: 0, totalWickets: 0,
    totalBalls: 0, oversString: '0.0', wideRuns: 0, nbRuns: 0, byeRuns: 0, lbRuns: 0,
    penaltyRuns: 0, penaltyRunsAgainst: 0, players: [], bowlers: [], fallOfWickets: [],
    pastPartnerships: [], currentPartnership: { batter1: '', batter2: '', runs: 0, balls: 0 },
    thisOverLog: [], strikerIdx: 0, nonStrikerIdx: 1, currentBowlerIdx: 0, nextPlayerIdx: 2,
    lastCompletedOverBowlerIdx: -1, isOverComplete: false, isFreeHit: false, ...over,
  };
}

function ballEvent(id: string, payload: Record<string, unknown>, ts: number): DomainEvent {
  return { eventId: id, matchId: 'wp1', version: 1, timestamp: ts, type: 'BALL_SCORED', payload };
}

/** Twelve balls, TAMIM facing everything: eleven 4s (44) then a
 * 2 — one edit away from a fifty ball. */
function fiftyChaseEvents(): DomainEvent[] {
  const events: DomainEvent[] = [];
  let runs = 0;
  for (let i = 0; i < 12; i++) {
    const isLast = i === 11;
    const scored = isLast ? 2 : 4;
    runs += scored;
    events.push(
      ballEvent(`wp-ev-${i}`, {
        inningsNumber: 1,
        overNumber: Math.floor(i / 6) + 1,
        runsScored: scored,
        totalRunsGained: scored,
        isLegalBall: true,
        striker: 'TAMIM',
        bowler: 'ALAMIN',
        score: runs,
        wickets: 0,
        ballInput: { runsScored: scored },
      }, 1_700_000_000_000 + i * 20_000),
    );
  }
  return events;
}

function oneInningsScorecard(): MatchScorecard {
  return {
    id: 'wp1', teamA: 'HUNGRY XI', teamB: 'PASASH', tossWinner: 'HUNGRY XI', tossDecision: 'Batting',
    totalOvers: 20, status: 'ONGOING', currentInnings: 1, targetScore: 0,
    advancedSettings: {
      players: 11, noBall: true, noBallReball: true, noBallRun: 1, wideBall: true,
      wideReball: true, wideRun: 1, isManualLimitEnabled: false, manualOverLimit: 4,
    },
    firstInnings: innings({
      totalRuns: 46, totalBalls: 12, oversString: '2.0',
      players: [player('TAMIM', { runs: 46, balls: 12, fours: 11 }), player('HABIB')],
      bowlers: [bowler('ALAMIN', { ballsBowled: 12, runs: 46 })],
    }),
    createdAt: '2026-01-01T10:00:00.000Z', updatedAt: '2026-01-01T10:05:00.000Z',
  } as MatchScorecard;
}

// ── #21: snapshot derivation cache ───────────────────────────────

describe('Wave P #21 — snapshot feed/commentary cache', () => {
  beforeEach(() => {
    clearLiveDerivationCaches();
  });

  it('an unchanged rebuild is served from the cache and is identical', () => {
    const sc = oneInningsScorecard();
    const events = fiftyChaseEvents();
    const first = buildLiveSnapshot(sc, events);
    expect(liveDerivationCacheStats.commentaryMisses).toBe(12);
    const second = buildLiveSnapshot(sc, events);
    expect(liveDerivationCacheStats.commentaryHits).toBe(12);
    expect(second).toEqual(first);
  });

  it('an in-place edit under the same eventId changes that ball’s feed line, commentary and the over summary', () => {
    const sc = oneInningsScorecard();
    const events = fiftyChaseEvents();
    const before = buildLiveSnapshot(sc, events);
    const feedBefore = before.innings[0].feed;
    const lastBefore = feedBefore[feedBefore.length - 1];
    // 46/0 after 12 balls: the 2-run ball is a plain runs line.
    expect(lastBefore.text).toContain('2 runs');
    expect(lastBefore.commentaryKind).toBe('runs');
    expect(lastBefore.commentaryOverEndEn).toContain('46/0');

    // Wave Y2 edit semantics: the payload is replaced IN PLACE
    // under the same eventId (2 → 6, bringing up TAMIM's fifty).
    const ev = events[11];
    events[11] = {
      ...ev,
      payload: {
        ...(ev.payload as Record<string, unknown>),
        runsScored: 6,
        totalRunsGained: 6,
        score: 50,
        ballInput: { runsScored: 6 },
      },
    };

    const after = buildLiveSnapshot(sc, events);
    const feedAfter = after.innings[0].feed;
    const lastAfter = feedAfter[feedAfter.length - 1];
    expect(lastAfter.text).toContain('SIX');
    expect(lastAfter.commentaryKind).toBe('milestone');
    expect(lastAfter.commentaryEn).toContain('FIFTY');
    expect(lastAfter.commentaryOverEndEn).toContain('50/0');
    // The eleven untouched balls keep their cached lines.
    expect(feedAfter.slice(0, 11)).toEqual(feedBefore.slice(0, 11));
  });

  it('an undo splice drops the removed ball and keeps the rest cached', () => {
    const sc = oneInningsScorecard();
    const events = fiftyChaseEvents();
    const before = buildLiveSnapshot(sc, events);
    expect(before.innings[0].feed).toHaveLength(12);
    const hitsBefore = liveDerivationCacheStats.commentaryHits;

    const after = buildLiveSnapshot(sc, events.slice(0, 11));
    expect(after.innings[0].feed).toHaveLength(11);
    expect(after.innings[0].feed).toEqual(before.innings[0].feed.slice(0, 11));
    // The surviving balls were cache hits, not recomputations.
    expect(liveDerivationCacheStats.commentaryHits).toBeGreaterThan(hitsBefore);
  });
});

// ── #22: career stats session cache ──────────────────────────────

function careerScorecard(id: string, updatedAt: string): MatchScorecard {
  return {
    id, teamA: 'HUNGRY XI', teamB: 'PASASH', tossWinner: 'HUNGRY XI', tossDecision: 'Batting',
    totalOvers: 20, status: 'COMPLETED', currentInnings: 2, targetScore: 0,
    advancedSettings: {
      players: 11, noBall: true, noBallReball: true, noBallRun: 1, wideBall: true,
      wideReball: true, wideRun: 1, isManualLimitEnabled: false, manualOverLimit: 4,
    },
    firstInnings: innings({
      totalRuns: 100, totalBalls: 60, oversString: '10.0',
      players: [player('TAMIM', { runs: 60, balls: 30, isDismissed: true }), player('HABIB', { runs: 40, balls: 30 })],
      bowlers: [bowler('ALAMIN', { ballsBowled: 30, runs: 50, wickets: 1 })],
    }),
    createdAt: '2026-01-01T10:00:00.000Z', updatedAt,
  } as MatchScorecard;
}

describe('Wave P #22 — career stats cache', () => {
  beforeEach(async () => {
    clearCareerPlayersCache();
    await db.matches.clear();
    await db.teams.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not re-scan an unchanged archive, and invalidates on change', async () => {
    await db.matches.put(careerScorecard('c1', '2026-01-01T10:00:00.000Z'));
    const scan = vi.spyOn(MatchRepository, 'getAllMatches');

    const first = await loadCareerPlayers();
    expect(scan).toHaveBeenCalledTimes(1);
    expect(first.find((p) => p.name === 'TAMIM')?.batting.runs).toBe(60);

    const second = await loadCareerPlayers();
    expect(scan).toHaveBeenCalledTimes(1); // cache hit — no re-scan
    expect(second).toBe(first);

    // A new match lands (count + max updatedAt move).
    await db.matches.put(careerScorecard('c2', '2026-01-02T10:00:00.000Z'));
    const third = await loadCareerPlayers();
    expect(scan).toHaveBeenCalledTimes(2);
    expect(third.find((p) => p.name === 'TAMIM')?.batting.runs).toBe(120);
  });
});

// ── #27: warm-pass connection gate ───────────────────────────────

describe('Wave P #27 — warm pass metered/slow gate', () => {
  const originalConnection = Object.getOwnPropertyDescriptor(window.navigator, 'connection');

  function setConnection(value: unknown): void {
    Object.defineProperty(window.navigator, 'connection', {
      value, configurable: true,
    });
  }

  afterEach(() => {
    if (originalConnection) Object.defineProperty(window.navigator, 'connection', originalConnection);
    else delete (window.navigator as unknown as Record<string, unknown>).connection;
    vi.restoreAllMocks();
  });

  it('reports metered/slow only on explicit API signals', () => {
    setConnection({ saveData: true, effectiveType: '4g' });
    expect(ServiceWorkerManager.isMeteredOrSlowConnection()).toBe(true);
    setConnection({ saveData: false, effectiveType: '3g' });
    expect(ServiceWorkerManager.isMeteredOrSlowConnection()).toBe(true);
    setConnection({ saveData: false, effectiveType: '2g' });
    expect(ServiceWorkerManager.isMeteredOrSlowConnection()).toBe(true);
    setConnection({ saveData: false, effectiveType: 'slow-2g' });
    expect(ServiceWorkerManager.isMeteredOrSlowConnection()).toBe(true);
    setConnection({ saveData: false, effectiveType: '4g' });
    expect(ServiceWorkerManager.isMeteredOrSlowConnection()).toBe(false);
    setConnection(undefined);
    expect(ServiceWorkerManager.isMeteredOrSlowConnection()).toBe(false);
  });

  it('warmRouteAssets fetches nothing on a metered connection', async () => {
    setConnection({ saveData: true, effectiveType: '4g' });
    const fetchSpy = vi.fn(async () => new Response('', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    await ServiceWorkerManager.warmRouteAssets(['/matches/history']);
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

// ── #28: quota recovery wiring ───────────────────────────────────

describe('Wave P #28 — save-path quota recovery', () => {
  beforeEach(async () => {
    await db.matches.clear();
    await db.app_metadata.clear();
    await db.sync_queue.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a quota failure runs the cleanup and retries the save once', async () => {
    const cleanup = vi
      .spyOn(StorageManagerService, 'handleQuotaExhaustion')
      .mockResolvedValue({ cleanedItems: 3, isStillFull: false });
    const realTransaction = db.transaction.bind(db);
    let calls = 0;
    vi.spyOn(db, 'transaction').mockImplementation(((...args: unknown[]) => {
      calls += 1;
      if (calls === 1) {
        const err = new Error('quota exceeded');
        err.name = 'QuotaExceededError';
        return Promise.reject(err);
      }
      return (realTransaction as (...a: unknown[]) => unknown)(...args);
    }) as never);

    await MatchRepository.saveMatch(careerScorecard('q1', '2026-01-01T10:00:00.000Z'));
    expect(cleanup).toHaveBeenCalledTimes(1);
    // The failed attempt plus the retried save (which itself may
    // open further transactions for the sync queue / metadata).
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(await db.matches.get('q1')).toBeDefined();
  });

  it('a non-quota failure propagates without cleanup or retry', async () => {
    const cleanup = vi.spyOn(StorageManagerService, 'handleQuotaExhaustion');
    let calls = 0;
    vi.spyOn(db, 'transaction').mockImplementation((() => {
      calls += 1;
      return Promise.reject(new Error('some other failure'));
    }) as never);

    await expect(
      MatchRepository.saveMatch(careerScorecard('q2', '2026-01-01T10:00:00.000Z')),
    ).rejects.toThrow('some other failure');
    expect(cleanup).not.toHaveBeenCalled();
    expect(calls).toBe(1);
  });
});
