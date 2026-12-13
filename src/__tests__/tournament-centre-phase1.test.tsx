// @vitest-environment jsdom
/**
 * Tournament Centre Phase 1 (2026-12-13) pins:
 *  - snapshot shape from buildTournamentSnapshot (fixtures with
 *    schedule fields, standings, leaders, champion);
 *  - strip-undefined: the written document contains no undefined
 *    anywhere (the failure class that once broke live publishing);
 *  - backward compat: pre-schedule fixtures publish cleanly;
 *  - switch OFF deletes the public doc and cancels queued writes;
 *  - Centre page renders tabs from a snapshot; legacy name-keyed
 *    fallback is covered by live-tournament-hub.test.tsx.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tournament } from '@/domain/tournament/types';
import type { LiveTournamentDocument } from '@/domain/live/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const fs = vi.hoisted(() => ({
  setDoc: vi.fn(async () => undefined),
  deleteDoc: vi.fn(async () => undefined),
}));

vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, collection: string, id: string) => ({ collection, id }),
  setDoc: fs.setDoc,
  deleteDoc: fs.deleteDoc,
}));

vi.mock('@/infrastructure/auth/firebase', () => ({
  checkFirebaseConfigured: () => true,
  firestore: {},
}));

const watch = vi.hoisted(() => ({
  snapshotCb: null as null | ((doc: LiveTournamentDocument | null) => void),
  hubCb: null as null | ((docs: unknown[]) => void),
}));

vi.mock('@/infrastructure/live/LiveWatchService', () => ({
  LIVE_STALE_AFTER_MS: 6 * 60 * 60 * 1000,
  subscribeLiveMatchesByTournament: (_key: string, cb: (docs: unknown[]) => void) => {
    watch.hubCb = cb;
    return () => undefined;
  },
  subscribeLiveTournament: (
    _id: string,
    cb: (doc: LiveTournamentDocument | null) => void,
  ) => {
    watch.snapshotCb = cb;
    return () => undefined;
  },
}));

vi.mock('@/infrastructure/live/LivePresenceService', () => ({
  useLiveViewerCount: () => null,
}));

vi.mock('@/lib/useShellRouteParam', () => ({
  useShellRouteParam: () => 'tourney-1',
}));

vi.mock('@/context/LanguageContext', () => ({
  useLanguage: () => ({
    t: (_key: string, fallback: string) => fallback,
    language: 'en' as const,
  }),
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: any) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import {
  buildTournamentSnapshot,
  publishTournament,
  unpublishTournament,
  __resetTournamentPublishForTests,
} from '@/infrastructure/live/TournamentPublishService';
import LiveTournamentHubPage from '@/app/live/tournament/[key]/client';

function makeTournament(over: Partial<Tournament> = {}): Tournament {
  return {
    id: 'tourney-1',
    name: 'Narsingdi Topy League',
    format: 'league',
    teams: ['HUNGRY XI', 'PASASH', 'SULTANPUR'],
    fixtures: [
      {
        id: 'f1',
        round: 1,
        homeTeam: 'HUNGRY XI',
        awayTeam: 'PASASH',
        isTie: false,
        stage: 'league',
        winner: 'HUNGRY XI',
        resultText: 'HUNGRY XI won by 4 runs',
        scheduledAt: '2026-12-12T08:00:00.000Z',
        venue: 'Narsingdi Stadium',
      },
      {
        id: 'f2',
        round: 2,
        homeTeam: 'SULTANPUR',
        awayTeam: 'HUNGRY XI',
        isTie: false,
        stage: 'league',
        scheduledAt: '2026-12-20T08:00:00.000Z',
        venue: 'Narsingdi Stadium',
      },
      // Pre-schedule fixture (backward compat): no date/venue.
      {
        id: 'f3',
        round: 3,
        homeTeam: 'PASASH',
        awayTeam: 'SULTANPUR',
        isTie: false,
        stage: 'league',
      },
    ],
    createdAt: '2026-12-01T00:00:00.000Z',
    leagueMeetings: 1,
    matchOvers: 20,
    publicPage: true,
    ...over,
  };
}

function hasUndefined(value: unknown): boolean {
  if (value === undefined) return true;
  if (Array.isArray(value)) return value.some(hasUndefined);
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some(hasUndefined);
  }
  return false;
}

describe('buildTournamentSnapshot', () => {
  it('carries fixtures with schedule, standings and leaders', () => {
    const snap = buildTournamentSnapshot(makeTournament(), [], 'uid-1', 1234);
    expect(snap.schemaVersion).toBe(1);
    expect(snap.tournamentId).toBe('tourney-1');
    expect(snap.ownerUid).toBe('uid-1');
    expect(snap.updatedAtMs).toBe(1234);
    expect(snap.fixtures).toHaveLength(3);
    expect(snap.fixtures[0].status).toBe('completed');
    expect(snap.fixtures[0].scheduledAt).toBe('2026-12-12T08:00:00.000Z');
    expect(snap.fixtures[0].venue).toBe('Narsingdi Stadium');
    expect(snap.fixtures[1].status).toBe('scheduled');
    expect(snap.standings.map((s) => s.team)).toContain('HUNGRY XI');
    expect(snap.leaders).toEqual({ batting: [], bowling: [], mvp: [] });
    expect(snap.champion).toBeUndefined();
  });

  it('backward compat: fixtures without schedule publish without undefined', () => {
    const snap = buildTournamentSnapshot(makeTournament(), [], 'uid-1', 1);
    const legacy = snap.fixtures[2];
    expect('scheduledAt' in legacy).toBe(false);
    expect('venue' in legacy).toBe(false);
    expect(hasUndefined(snap)).toBe(false);
  });

  it('includes champion only when set', () => {
    const snap = buildTournamentSnapshot(
      makeTournament({ champion: 'HUNGRY XI' }),
      [],
      'uid-1',
      1,
    );
    expect(snap.champion).toBe('HUNGRY XI');
  });
});

describe('publish / unpublish', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fs.setDoc.mockClear();
    fs.deleteDoc.mockClear();
    __resetTournamentPublishForTests();
  });
  afterEach(() => {
    __resetTournamentPublishForTests();
    vi.useRealTimers();
  });

  it('writes a strip-undefined snapshot to live_tournaments/{id}', async () => {
    publishTournament(makeTournament(), [], 'uid-1');
    await vi.runAllTimersAsync();
    expect(fs.setDoc).toHaveBeenCalledTimes(1);
    const [ref, data] = fs.setDoc.mock.calls[0] as any[];
    expect(ref).toEqual({ collection: 'live_tournaments', id: 'tourney-1' });
    expect(hasUndefined(data)).toBe(false);
    expect(data.name).toBe('Narsingdi Topy League');
  });

  it('switch OFF deletes the public doc and cancels queued writes', async () => {
    publishTournament(makeTournament(), [], 'uid-1');
    await unpublishTournament('tourney-1');
    await vi.runAllTimersAsync();
    expect(fs.deleteDoc).toHaveBeenCalledTimes(1);
    expect(fs.setDoc).not.toHaveBeenCalled();
  });

  it('no owner uid means no publish', async () => {
    publishTournament(makeTournament(), [], null);
    await vi.runAllTimersAsync();
    expect(fs.setDoc).not.toHaveBeenCalled();
  });
});

describe('Tournament Centre page', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('renders header + tabs from a published snapshot', async () => {
    const snapshot = buildTournamentSnapshot(makeTournament(), [], 'uid-1', Date.now());
    await act(async () => {
      root.render(<LiveTournamentHubPage />);
    });
    await act(async () => {
      watch.snapshotCb?.(snapshot);
    });
    // liveName changed key -> snapshot name, re-subscribing the
    // live strip; resolve that subscription too.
    await act(async () => {
      watch.hubCb?.([]);
    });
    const text = container.textContent ?? '';
    expect(text).toContain('Narsingdi Topy League');
    expect(text).toContain('Fixtures');
    expect(text).toContain('Points Table');
    // Fixtures tab default: upcoming fixture with venue, completed hidden
    expect(text).toContain('SULTANPUR vs HUNGRY XI');
    expect(text).toContain('Narsingdi Stadium');

    // Results tab
    const resultsBtn = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Results',
    );
    await act(async () => {
      resultsBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.textContent).toContain('HUNGRY XI won by 4 runs');

    // Points Table tab
    const tableBtn = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Points Table',
    );
    await act(async () => {
      tableBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.textContent).toContain('NRR');
    expect(container.textContent).toContain('HUNGRY XI');
  });
});
