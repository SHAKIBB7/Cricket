// @vitest-environment jsdom
/**
 * Tournament Discovery (2026-12-14) pins:
 *  - list mapping: malformed docs dropped, forged future
 *    updatedAtMs clamped, dedupe, most-recent-first, cap;
 *  - search filter over tournament + team names;
 *  - card state precedence champion > next > latest > none,
 *    and the updated-recency buckets;
 *  - page: cards render with next fixture / champion / LIVE
 *    badge, Follow toggles and persists, empty state, search
 *    narrows the list.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveTournamentDocument } from '@/domain/live/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const watch = vi.hoisted(() => ({
  publicCb: null as null | ((docs: LiveTournamentDocument[]) => void),
  liveCb: null as null | ((docs: unknown[]) => void),
}));

vi.mock('@/infrastructure/live/LiveWatchService', () => ({
  LIVE_STALE_AFTER_MS: 6 * 60 * 60 * 1000,
  subscribeLiveMatches: (cb: (docs: unknown[]) => void) => {
    watch.liveCb = cb;
    return () => undefined;
  },
  subscribePublicTournaments: (cb: (docs: LiveTournamentDocument[]) => void) => {
    watch.publicCb = cb;
    return () => undefined;
  },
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
  DISCOVERY_LIMIT,
  discoveryCardState,
  filterTournamentsByQuery,
  normalizeDiscoveryList,
  recencyBucket,
} from '@/domain/live/tournamentDiscovery';
import { readFollowedTournaments } from '@/infrastructure/live/followedTournaments';
import TournamentDiscoveryPage from '@/app/live/tournaments/client';
import { PublicTournamentsList } from '@/components/live/PublicTournamentsList';
import * as fs from 'node:fs';
import * as path from 'node:path';

const NOW = Date.parse('2026-12-14T12:00:00.000Z');

function makeDoc(over: Partial<LiveTournamentDocument> = {}): LiveTournamentDocument {
  return {
    schemaVersion: 1,
    tournamentId: 'tourney-1',
    ownerUid: 'uid-1',
    name: 'Narsingdi Topy League',
    format: 'league',
    matchOvers: 20,
    teams: ['HUNGRY XI', 'PASASH'],
    fixtures: [
      {
        id: 'f2', round: 2, stage: 'league', homeTeam: 'PASASH', awayTeam: 'HUNGRY XI',
        status: 'scheduled', scheduledAt: '2026-12-20T08:00:00.000Z', venue: 'Narsingdi Stadium',
      },
    ],
    standings: [],
    leaders: { batting: [], bowling: [], mvp: [] },
    updatedAtMs: NOW - 2 * 60 * 60 * 1000,
    ...over,
  };
}

describe('discovery list mapping', () => {
  it('drops malformed docs, dedupes, clamps future timestamps, sorts recent first', () => {
    const list = normalizeDiscoveryList(
      [
        makeDoc({ tournamentId: 'old', name: 'Old Cup', updatedAtMs: NOW - 86_400_000 }),
        makeDoc({ tournamentId: 'forged', name: 'Forged Cup', updatedAtMs: NOW + 999_999_999 }),
        makeDoc({ tournamentId: 'old', name: 'Old Cup dupe', updatedAtMs: NOW }),
        makeDoc({ tournamentId: '', name: 'No id' }),
        makeDoc({ tournamentId: 'noname', name: '' }),
        null as unknown as LiveTournamentDocument,
      ],
      NOW,
    );
    expect(list.map((d) => d.tournamentId)).toEqual(['forged', 'old']);
    expect(list[0].updatedAtMs).toBe(NOW);
  });

  it('caps the list at the discovery limit', () => {
    const docs = Array.from({ length: DISCOVERY_LIMIT + 10 }, (_, i) =>
      makeDoc({ tournamentId: `t${i}`, name: `Cup ${i}`, updatedAtMs: NOW - i * 1000 }),
    );
    const list = normalizeDiscoveryList(docs, NOW);
    expect(list).toHaveLength(DISCOVERY_LIMIT);
    expect(list[0].tournamentId).toBe('t0');
  });
});

describe('discovery search', () => {
  const list = [
    makeDoc({ tournamentId: 'a', name: 'Narsingdi Topy League', teams: ['HUNGRY XI', 'PASASH'] }),
    makeDoc({ tournamentId: 'b', name: 'Dhaka Premier Cup', teams: ['ROYAL XI', 'TIGERS'] }),
  ];

  it('matches tournament name and team name, case-insensitively', () => {
    expect(filterTournamentsByQuery(list, 'dhaka').map((d) => d.tournamentId)).toEqual(['b']);
    expect(filterTournamentsByQuery(list, 'hungry').map((d) => d.tournamentId)).toEqual(['a']);
    expect(filterTournamentsByQuery(list, '  XI  ')).toHaveLength(2);
    expect(filterTournamentsByQuery(list, 'sylhet')).toEqual([]);
  });

  it('empty query returns the list unchanged', () => {
    expect(filterTournamentsByQuery(list, '')).toBe(list);
    expect(filterTournamentsByQuery(list, '   ')).toBe(list);
  });
});

describe('discovery card state + recency', () => {
  it('champion beats next fixture beats latest result', () => {
    expect(discoveryCardState(makeDoc({ champion: 'PASASH' }), NOW)).toEqual({
      kind: 'champion',
      champion: 'PASASH',
    });
    expect(discoveryCardState(makeDoc(), NOW).kind).toBe('next');
    const done = makeDoc({
      fixtures: [
        {
          id: 'f1', round: 1, stage: 'final', homeTeam: 'PASASH', awayTeam: 'HUNGRY XI',
          status: 'completed', resultText: 'PASASH won by 3 wickets',
        },
      ],
    });
    expect(discoveryCardState(done, NOW).kind).toBe('latest');
    expect(discoveryCardState(makeDoc({ fixtures: [] }), NOW)).toEqual({ kind: 'none' });
  });

  it('recency buckets', () => {
    expect(recencyBucket(NOW - 30_000, NOW)).toEqual({ unit: 'now', value: 0 });
    expect(recencyBucket(NOW - 5 * 60_000, NOW)).toEqual({ unit: 'minutes', value: 5 });
    expect(recencyBucket(NOW - 3 * 3_600_000, NOW)).toEqual({ unit: 'hours', value: 3 });
    expect(recencyBucket(NOW - 2 * 86_400_000, NOW)).toEqual({ unit: 'days', value: 2 });
  });
});

describe('discovery page', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    window.localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('renders cards, LIVE badge, and Follow persists', async () => {
    await act(async () => {
      root.render(<TournamentDiscoveryPage />);
    });
    await act(async () => {
      watch.publicCb?.([
        makeDoc(),
        makeDoc({
          tournamentId: 'tourney-2',
          name: 'Dhaka Premier Cup',
          teams: ['ROYAL XI', 'TIGERS'],
          fixtures: [],
          champion: 'TIGERS',
          updatedAtMs: Date.now() - 60_000,
        }),
      ]);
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
    expect(text).toContain('Public Tournaments');
    expect(text).toContain('Narsingdi Topy League');
    expect(text).toContain('LIVE');
    expect(text).toContain('Next match');
    expect(text).toContain('PASASH vs HUNGRY XI');
    expect(text).toContain('Dhaka Premier Cup');
    expect(text).toContain('Champion: TIGERS');
    const centreLink = [...container.querySelectorAll('a')].find(
      (a) => a.getAttribute('href') === '/live/tournament/tourney-1',
    );
    expect(centreLink).toBeTruthy();

    const followBtn = [...container.querySelectorAll('button')].find((b) =>
      b.getAttribute('aria-label')?.startsWith('Follow Narsingdi'),
    );
    expect(followBtn?.textContent).toContain('+ Follow');
    await act(async () => {
      followBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(readFollowedTournaments()).toEqual([
      { id: 'tourney-1', name: 'Narsingdi Topy League' },
    ]);
    const followingBtn = [...container.querySelectorAll('button')].find((b) =>
      b.getAttribute('aria-label')?.startsWith('Unfollow Narsingdi'),
    );
    expect(followingBtn?.textContent).toContain('✓ Following');
    expect(followingBtn?.getAttribute('aria-pressed')).toBe('true');
  });

  it('empty state when nothing is public', async () => {
    await act(async () => {
      root.render(<TournamentDiscoveryPage />);
    });
    await act(async () => {
      watch.publicCb?.([]);
    });
    expect(container.textContent).toContain('No public tournaments yet');
  });

  it('search narrows the list and shows the no-results state', async () => {
    await act(async () => {
      root.render(<TournamentDiscoveryPage />);
    });
    await act(async () => {
      watch.publicCb?.([
        makeDoc(),
        makeDoc({ tournamentId: 'tourney-2', name: 'Dhaka Premier Cup', teams: ['TIGERS'] }),
      ]);
    });
    const input = container.querySelector('input[type="search"]') as HTMLInputElement;
    const setValue = (value: string) => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value',
      )?.set;
      setter?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    await act(async () => setValue('dhaka'));
    expect(container.textContent).toContain('Dhaka Premier Cup');
    expect(container.textContent).not.toContain('Narsingdi Topy League');
    await act(async () => setValue('sylhet'));
    expect(container.textContent).toContain('No tournaments match your search');
  });
});

describe('discovery entry redesign (TAIMUR, 2026-12-14)', () => {
  it('Home carries no separate browse box; Tournaments screen hosts the Public tab', () => {
    const home = fs.readFileSync(path.resolve(process.cwd(), 'src/app/page.tsx'), 'utf8');
    expect(home).not.toContain('/live/tournaments');
    expect(home).not.toContain('tc_browse_public');
    const tourneys = fs.readFileSync(
      path.resolve(process.cwd(), 'src/app/tournaments/page.tsx'),
      'utf8',
    );
    expect(tourneys).toContain('tc_my_tournaments');
    expect(tourneys).toContain('PublicTournamentsList');
    // Firestore chunk stays out of the route's initial bundle.
    expect(tourneys).toContain("import('@/components/live/PublicTournamentsList')");
  });

  it('shared list renders standalone (the Public tab surface)', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<PublicTournamentsList />);
    });
    await act(async () => {
      watch.publicCb?.([makeDoc()]);
    });
    expect(container.textContent).toContain('Narsingdi Topy League');
    expect(container.querySelector('input[type="search"]')).toBeTruthy();
    act(() => root.unmount());
    container.remove();
  });
});
