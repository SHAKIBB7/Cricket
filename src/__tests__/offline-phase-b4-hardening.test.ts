/**
 * Offline-First Phase B4 — small hardening bundle pins.
 *
 * (a) ID generation: newly minted ids in the sync / scoring
 *     core (outbox clientOpId, pull-push op ids, match ids,
 *     event ids, fallback event ids) draw their entropy from
 *     crypto.randomUUID() where the platform provides it —
 *     the pattern newPlayerId already used — while keeping
 *     their historical formats (`op_…`, `match_…`, `ev_…`,
 *     `evt_…` prefixes + timestamp segments). These pins
 *     assert the formats and uniqueness; the fallback path
 *     (no randomUUID) is pinned by stubbing crypto.
 *
 * (b) Sync-state label taxonomy: the engine's ERROR state
 *     covers a transient failure (auto-retry scheduled → the
 *     label stays "Sync Retrying") and a terminal one (ops
 *     parked FAILED, attempts exhausted → the label becomes
 *     "Sync Failed"). The indicator branches on the snapshot's
 *     failedCount, now exposed through SyncContext.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { db } from '../infrastructure/database/dexie-db';
import { SyncEngine } from '../infrastructure/sync/SyncEngine';
import { EventSourcedMatchEngine } from '../domain/cricket/match-engine/EventSourcedMatchEngine';
import { randomIdToken } from '../lib/uniqueId';
import { enDictionary as en } from '../i18n/en';
import { bnDictionary as bn } from '../i18n/bn';

// ── SyncIndicator label rendering (mutable SyncContext mock) ──
const { indicatorState } = vi.hoisted(() => ({
  indicatorState: {
    syncState: 'ERROR' as string,
    failedCount: 0,
    errorMessage: null as string | null,
  },
}));

vi.mock('@/context/SyncContext', () => ({
  useSyncStatus: () => ({
    syncState: indicatorState.syncState,
    pendingCount: 0,
    failedCount: indicatorState.failedCount,
    lastSyncedAt: null,
    errorMessage: indicatorState.errorMessage,
    isOnline: true,
    isServerReachable: true,
    triggerSync: vi.fn(),
    storageEstimate: null,
    refreshStorage: vi.fn(),
    isOfflineReady: false,
    isUpdateAvailable: false,
    applyUpdate: vi.fn(),
    offlineSetup: { status: 'completed', isOfflineReady: true, progress: 100, message: null, error: null },
    retryOfflineSetup: vi.fn(),
  }),
}));

import { SyncIndicator } from '../components/common/SyncIndicator';

describe('B4a — randomIdToken', () => {
  it('returns 16 hex chars from crypto.randomUUID and is unique per call', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const token = randomIdToken();
      expect(token).toMatch(/^[0-9a-f]{16}$/);
      seen.add(token);
    }
    expect(seen.size).toBe(200);
  });

  it('falls back to the Math.random + timestamp mix when randomUUID is unavailable', () => {
    const original = crypto.randomUUID;
    // Simulate an older browser / non-secure context.
    (crypto as any).randomUUID = undefined;
    try {
      const token = randomIdToken();
      expect(typeof token).toBe('string');
      expect(token.length).toBeGreaterThan(0);
    } finally {
      (crypto as any).randomUUID = original;
    }
  });
});

describe('B4a — ids minted by the sync / scoring core', () => {
  beforeEach(async () => {
    await db.sync_queue.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('outbox clientOpId keeps the op_<ts>_<token> format with UUID entropy', async () => {
    await (SyncEngine as any).queueMutation(
      'UPSERT_TEAM',
      { id: 't_b4', name: 'B4 XI', updatedAt: new Date().toISOString() },
      't_b4',
    );
    const ops = await db.sync_queue.toArray();
    expect(ops).toHaveLength(1);
    expect(ops[0].clientOpId).toMatch(/^op_\d+_[0-9a-f]{16}$/);
  });

  it('two ops queued back-to-back never share a clientOpId', async () => {
    await (SyncEngine as any).queueMutation('UPSERT_TEAM', { id: 't_a' }, 't_a');
    await (SyncEngine as any).queueMutation('UPSERT_TEAM', { id: 't_b' }, 't_b');
    const ids = (await db.sync_queue.toArray()).map((o: any) => o.clientOpId);
    expect(new Set(ids).size).toBe(2);
  });

  it('match ids keep the match_<ts>_<token> format; event ids keep ev_<ts>_<version>_<token>', () => {
    const engine = new EventSourcedMatchEngine({
      teamA: 'Alpha XI',
      teamB: 'Beta XI',
      tossWinner: 'Alpha XI',
      tossDecision: 'Batting',
      totalOvers: 10,
      strikerName: 'Tamim',
      nonStrikerName: 'Litton',
      bowlerName: 'Mustafizur',
    });
    expect(engine.id).toMatch(/^match_\d+_[0-9a-f]{16}$/);

    engine.scoreBall({ runsScored: 1 });
    engine.scoreBall({ runsScored: 4 });
    const ballEvents = engine.events.filter((e) => e.type === 'BALL_SCORED');
    expect(ballEvents.length).toBeGreaterThanOrEqual(2);
    for (const evt of ballEvents) {
      expect(evt.eventId).toMatch(/^ev_\d+_\d+_[0-9a-f]{16}$/);
    }
    expect(new Set(ballEvents.map((e) => e.eventId)).size).toBe(ballEvents.length);
  });

  it('an explicitly configured match id is never rewritten', () => {
    const engine = new EventSourcedMatchEngine({
      id: 'match_existing_123',
      teamA: 'Alpha XI',
      teamB: 'Beta XI',
      tossWinner: 'Alpha XI',
      tossDecision: 'Batting',
      totalOvers: 10,
      strikerName: 'Tamim',
      nonStrikerName: 'Litton',
      bowlerName: 'Mustafizur',
    });
    expect(engine.id).toBe('match_existing_123');
  });
});

describe('B4b — Sync Failed label taxonomy', () => {
  it('the dictionaries carry the failed label pair (EN + BN)', () => {
    expect((en as any).sync_status_failed_label).toBe('Sync Failed');
    expect(typeof (bn as any).sync_status_failed_label).toBe('string');
    expect((bn as any).sync_status_failed_label.length).toBeGreaterThan(0);
    expect(typeof (en as any).sync_status_failed_desc).toBe('string');
    expect(typeof (bn as any).sync_status_failed_desc).toBe('string');
    // The transient label is untouched.
    expect((en as any).sync_status_error_label).toBe('Sync Retrying');
  });

  it('ERROR with no parked FAILED ops reads "Sync Retrying" (transient, auto-retry scheduled)', () => {
    indicatorState.syncState = 'ERROR';
    indicatorState.failedCount = 0;
    indicatorState.errorMessage = 'Network request failed';
    const html = renderToStaticMarkup(React.createElement(SyncIndicator));
    expect(html).toContain('Sync Retrying');
    expect(html).not.toContain('Sync Failed');
  });

  it('ERROR with parked FAILED ops reads "Sync Failed" (terminal)', () => {
    indicatorState.syncState = 'ERROR';
    indicatorState.failedCount = 2;
    indicatorState.errorMessage = 'Missing or insufficient permissions.';
    const html = renderToStaticMarkup(React.createElement(SyncIndicator));
    expect(html).toContain('Sync Failed');
  });
});
