// @vitest-environment jsdom
/**
 * Tournament Centre Phase 2 (2026-12-13) pins:
 *  - followed-tournaments store: parse validation, dedupe,
 *    cap, toggle persistence shape, name-snapshot refresh;
 *  - card helpers: next-fixture pick (future dated first,
 *    stale dated last, undated by round), latest result,
 *    mini table top 4;
 *  - Centre header Follow button toggles and persists;
 *  - Home section absent with zero followed; card renders
 *    next fixture + mini table + LIVE badge when followed,
 *    and the unavailable state when the snapshot is missing.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveTournamentDocument } from '@/domain/live/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const watch = vi.hoisted(() => ({
  snapshotCb: null as null | ((doc: LiveTournamentDocument | null) => void),
  hubCb: null as null | ((docs: unknown[]) => void),
  liveCb: null as null | ((docs: unknown[]) => void),
  snapshotById: new Map<string, (doc: LiveTournamentDocument | null) => void>(),
}));

vi.mock('@/infrastructure/live/LiveWatchService', () => ({
  LIVE_STALE_AFTER_MS: 6 * 60 * 60 * 1000,
  subscribeLiveMatches: (cb: (docs: unknown[]) => void) => {
    watch.liveCb = cb;
    return () => undefined;
  },
  subscribeLiveMatchesByTournament: (_key: string, cb: (docs: unknown[]) => void) => {
    watch.hubCb = cb;
    return () => undefined;
  },
  subscribeLiveTournament: (
    id: string,
    cb: (doc: LiveTournamentDocument | null) => void,
  ) => {
    watch.snapshotCb = cb;
    watch.snapshotById.set(id, cb);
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

vi.mock('@/components/motion/Entrance', () => ({
  Entrance: ({ children }: any) => <>{children}</>,
}));

import {
  MAX_FOLLOWED_TOURNAMENTS,
  parseFollowedTournaments,
  readFollowedTournaments,
  setTournamentFollowed,
} from '@/infrastructure/live/followedTournaments';
import {
  miniTableRows,
  pickLatestResult,
  pickNextFixture,
} from '@/domain/live/followedTournamentCard';
import LiveTournamentHubPage from '@/app/live/tournament/[key]/client';
import { FollowedTournamentsSectionLive } from '@/components/live/FollowedTournamentsSectionLive';

function makeSnapshot(over: Partial<LiveTournamentDocument> = {}): LiveTournamentDocument {
  return {
    schemaVersion: 1,
    tournamentId: 'tourney-1',
    ownerUid: 'uid-1',
    name: 'Narsingdi Topy League',
    format: 'league',
    matchOvers: 20,
    teams: ['HUNGRY XI', 'PASASH', 'SULTANPUR', 'ROYAL XI', 'TIGERS'],
    fixtures: [
      {
        id: 'f1', round: 1, stage: 'league', homeTeam: 'HUNGRY XI', awayTeam: 'PASASH',
        status: 'completed', winner: 'HUNGRY XI', resultText: 'HUNGRY XI won by 4 runs',
        scheduledAt: '2026-12-12T08:00:00.000Z', venue: 'Narsingdi Stadium',
      },
      {
        id: 'f2', round: 2, stage: 'league', homeTeam: 'SULTANPUR', awayTeam: 'HUNGRY XI',
        status: 'scheduled',
        // Relative future date: a fixed 2026-12-20 fixture became
        // a date bomb once that day passed (2026-12-20).
        scheduledAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        venue: 'Narsingdi Stadium',
      },
      {
        id: 'f3', round: 3, stage: 'league', homeTeam: 'PASASH', awayTeam: 'ROYAL XI',
        status: 'scheduled',
      },
    ],
    standings: [
      { team: 'HUNGRY XI', played: 5, wins: 4, losses: 1, ties: 0, points: 8, netRunRate: 0.842 },
      { team: 'SULTANPUR', played: 5, wins: 3, losses: 2, ties: 0, points: 6, netRunRate: 0.315 },
      { team: 'PASASH', played: 5, wins: 3, losses: 2, ties: 0, points: 6, netRunRate: -0.104 },
      { team: 'ROYAL XI', played: 5, wins: 2, losses: 3, ties: 0, points: 4, netRunRate: -0.226 },
      { team: 'TIGERS', played: 5, wins: 1, losses: 4, ties: 0, points: 2, netRunRate: -0.512 },
    ],
    leaders: { batting: [], bowling: [], mvp: [] },
    updatedAtMs: Date.now(),
    ...over,
  };
}

describe('followed tournaments store', () => {
  beforeEach(() => window.localStorage.clear());

  it('parses defensively: junk, dupes and missing names', () => {
    expect(parseFollowedTournaments(null)).toEqual([]);
    expect(parseFollowedTournaments('not json')).toEqual([]);
    expect(parseFollowedTournaments('{"id":"x"}')).toEqual([]);
    expect(
      parseFollowedTournaments(
        JSON.stringify([
          { id: 'a', name: 'Alpha' },
          { id: 'a', name: 'Alpha again' },
          { id: '', name: 'No id' },
          { id: 'b' },
          'junk',
        ]),
      ),
    ).toEqual([
      { id: 'a', name: 'Alpha' },
      { id: 'b', name: 'b' },
    ]);
  });

  it('toggle persists id + name snapshot and removes cleanly', () => {
    const after = setTournamentFollowed({ id: 't1', name: 'League One' }, true);
    expect(after).toEqual([{ id: 't1', name: 'League One' }]);
    expect(readFollowedTournaments()).toEqual(after);
    // Re-follow refreshes the name snapshot in place.
    expect(setTournamentFollowed({ id: 't1', name: 'League One Renamed' }, true)).toEqual([
      { id: 't1', name: 'League One Renamed' },
    ]);
    expect(setTournamentFollowed({ id: 't1', name: 'x' }, false)).toEqual([]);
    expect(window.localStorage.getItem('csp:followedTournaments')).toBeNull();
  });

  it('caps the followed list', () => {
    for (let i = 0; i < MAX_FOLLOWED_TOURNAMENTS + 3; i += 1) {
      setTournamentFollowed({ id: `t${i}`, name: `T${i}` }, true);
    }
    expect(readFollowedTournaments()).toHaveLength(MAX_FOLLOWED_TOURNAMENTS);
  });
});

describe('card helpers', () => {
  const now = Date.parse('2026-12-13T12:00:00.000Z');

  it('next fixture: future dated first, then undated, stale dated last', () => {
    expect(pickNextFixture(makeSnapshot(), now)?.id).toBe('f2');
    const noFuture = makeSnapshot({
      fixtures: [
        {
          id: 'stale', round: 2, stage: 'league', homeTeam: 'A', awayTeam: 'B',
          status: 'scheduled', scheduledAt: '2026-12-10T08:00:00.000Z',
        },
        {
          id: 'undated', round: 5, stage: 'league', homeTeam: 'C', awayTeam: 'D',
          status: 'scheduled',
        },
      ],
    });
    expect(pickNextFixture(noFuture, now)?.id).toBe('undated');
    expect(pickNextFixture(makeSnapshot({ fixtures: [] }), now)).toBeNull();
  });

  it('latest result is the highest completed round; mini table caps at 4', () => {
    expect(pickLatestResult(makeSnapshot())?.id).toBe('f1');
    expect(miniTableRows(makeSnapshot()).map((r) => r.team)).toEqual([
      'HUNGRY XI', 'SULTANPUR', 'PASASH', 'ROYAL XI',
    ]);
  });
});

describe('Centre follow button + Home card', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    window.localStorage.clear();
    watch.snapshotById.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('Follow button toggles, persists, and flips to Following', async () => {
    await act(async () => {
      root.render(<LiveTournamentHubPage />);
    });
    await act(async () => {
      watch.snapshotCb?.(makeSnapshot());
    });
    await act(async () => {
      watch.hubCb?.([]);
    });
    const followBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Follow'),
    );
    expect(followBtn?.textContent).toContain('+ Follow');
    await act(async () => {
      followBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.textContent).toContain('✓ Following');
    expect(readFollowedTournaments()).toEqual([
      { id: 'tourney-1', name: 'Narsingdi Topy League' },
    ]);
    const followingBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Following'),
    );
    await act(async () => {
      followingBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(readFollowedTournaments()).toEqual([]);
  });

  it('Home section is absent with zero followed', async () => {
    await act(async () => {
      root.render(<FollowedTournamentsSectionLive />);
    });
    expect(container.textContent).toBe('');
  });

  it('Home card shows next fixture, mini table and LIVE badge', async () => {
    setTournamentFollowed({ id: 'tourney-1', name: 'Narsingdi Topy League' }, true);
    await act(async () => {
      root.render(<FollowedTournamentsSectionLive />);
    });
    await act(async () => {
      watch.snapshotById.get('tourney-1')?.(makeSnapshot());
    });
    await act(async () => {
      watch.liveCb?.([
        {
          matchId: 'm1', status: 'live', tournamentName: 'Narsingdi Topy League',
          updatedAtMs: Date.now(),
        },
      ]);
    });
    const text = container.textContent ?? '';
    expect(text).toContain('Followed Tournaments');
    expect(text).toContain('Narsingdi Topy League');
    expect(text).toContain('LIVE');
    expect(text).toContain('Next match');
    expect(text).toContain('SULTANPUR vs HUNGRY XI');
    expect(text).toContain('HUNGRY XI');
    expect(text).not.toContain('TIGERS'); // mini table caps at 4
    const link = container.querySelector('a');
    expect(link?.getAttribute('href')).toBe('/live/tournament/tourney-1');
  });

  it('Home card degrades gracefully when the snapshot is missing', async () => {
    setTournamentFollowed({ id: 'gone-1', name: 'Old League' }, true);
    await act(async () => {
      root.render(<FollowedTournamentsSectionLive />);
    });
    await act(async () => {
      watch.snapshotById.get('gone-1')?.(null);
    });
    const text = container.textContent ?? '';
    expect(text).toContain('Old League');
    expect(text).toContain('Public page is not available right now');
    // Unfollow affordance still present.
    const unfollow = container.querySelector('button[aria-label^="Unfollow"]');
    expect(unfollow).not.toBeNull();
    await act(async () => {
      unfollow?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(readFollowedTournaments()).toEqual([]);
    expect(container.textContent).toBe('');
  });
});
