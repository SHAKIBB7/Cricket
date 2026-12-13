// @vitest-environment jsdom
/**
 * Live improvement programme Phase 6 (2026-12-02) — tournament hub.
 *
 * The hub at /live/tournament/[key] is keyed by tournamentName
 * (snapshots carry no tournamentId) and renders, from the docs of
 * one single-field Firestore query: live cards, the points table
 * of the freshest doc carrying one, and recent results. The viewer
 * page's Info tab links here for tournament matches only.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveMatchDocument } from '@/domain/live/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const watch = vi.hoisted(() => ({
  matchCb: null as null | ((doc: LiveMatchDocument | null) => void),
  hubCb: null as null | ((docs: LiveMatchDocument[]) => void),
  hubKey: null as string | null,
}));

vi.mock('@/infrastructure/live/LiveWatchService', () => ({
  LIVE_STALE_AFTER_MS: 6 * 60 * 60 * 1000,
  subscribeLiveMatch: (_id: string, cb: (doc: LiveMatchDocument | null) => void) => {
    watch.matchCb = cb;
    return () => undefined;
  },
  subscribeLiveMatchesByTournament: (
    key: string,
    cb: (docs: LiveMatchDocument[]) => void,
  ) => {
    watch.hubKey = key;
    watch.hubCb = cb;
    return () => undefined;
  },
  // Tournament Centre Phase 1: no published snapshot in these
  // legacy hub tests — the page must fall back to name-keyed hub.
  subscribeLiveTournament: (
    _id: string,
    cb: (doc: unknown) => void,
  ) => {
    cb(null);
    return () => undefined;
  },
}));

vi.mock('@/infrastructure/live/LivePresenceService', () => ({
  useLiveViewerCount: () => null,
}));

vi.mock('@/infrastructure/live/livePushHooks', () => ({
  useFollowedTeams: () => ({ followedTeams: [] as string[], toggleFollow: () => undefined }),
  useMatchNotify: () => ({
    support: 'unconfigured' as const,
    subscribed: false,
    permissionDenied: false,
    toggle: () => undefined,
  }),
}));

vi.mock('@/lib/useShellRouteParam', () => ({
  useShellRouteParam: (name: string) => (name === 'key' ? 'NARSINGDI TOPY' : 'm-live-1'),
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

import LiveTournamentHubPage from '@/app/live/tournament/[key]/client';
import LiveMatchPage from '@/app/live/[matchId]/client';

function baseDoc(over: Partial<LiveMatchDocument> = {}): LiveMatchDocument {
  return {
    schemaVersion: 2,
    matchId: 'm-1',
    status: 'live',
    teamA: 'SULTANPUR',
    teamB: 'HUNGRY XI',
    tournamentName: 'NARSINGDI TOPY',
    venue: 'SULTANPUR HIGH SCHOOL Ground',
    formatLabel: '6 overs',
    tossText: 'SULTANPUR won the toss & elected to bat',
    innings: [
      {
        inningsNumber: 1,
        team: 'SULTANPUR',
        bowlingTeam: 'HUNGRY XI',
        runs: 87,
        wickets: 3,
        oversText: '4.3',
        ballsBowled: 27,
        batting: [],
        bowling: [],
        extras: { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0, penalties: 0 },
        fallOfWickets: [],
        partnerships: [],
        yetToBat: [],
        feed: [],
        overs: [],
        winPctByOver: null,
        batterOvers: null,
        keyMoments: null,
      },
    ],
    current: {
      battingTeam: 'SULTANPUR',
      bowlingTeam: 'HUNGRY XI',
      runs: 87,
      wickets: 3,
      oversText: '4.3',
      ballsBowled: 27,
      target: null,
      crr: 19.33,
      reqRate: null,
      runsNeeded: null,
      ballsLeft: null,
      striker: null,
      nonStriker: null,
      bowler: null,
      recentBalls: [],
      feed: [],
      overs: [],
      winPct: null,
    },
    statusLine: 'SULTANPUR 87/3 (4.3 ov)',
    resultText: null,
    startedAt: '2026-12-02T13:00:00.000Z',
    squads: null,
    pointsTable: [
      { team: 'SULTANPUR', played: 3, won: 3, lost: 0, tied: 0, points: 6, nrr: 1.245 },
      { team: 'HUNGRY XI', played: 3, won: 1, lost: 2, tied: 0, points: 2, nrr: -0.512 },
      { team: 'PASASH', played: 3, won: 0, lost: 3, tied: 0, points: 0, nrr: -1.9 },
    ],
    ownerUid: 'uid-1',
    updatedAtMs: Date.now(),
    ...over,
  } as LiveMatchDocument;
}

describe('tournament hub', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    watch.matchCb = null;
    watch.hubCb = null;
    watch.hubKey = null;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function mountHub(docs: LiveMatchDocument[]) {
    act(() => {
      root.render(<LiveTournamentHubPage />);
    });
    expect(watch.hubCb).toBeTypeOf('function');
    act(() => {
      watch.hubCb!(docs);
    });
  }

  it('subscribes by the tournament name key', () => {
    mountHub([]);
    expect(watch.hubKey).toBe('NARSINGDI TOPY');
  });

  it('renders live cards, the points table and recent results', () => {
    const live = baseDoc();
    const done = baseDoc({
      matchId: 'm-0',
      status: 'completed',
      current: null,
      resultText: 'PASASH won by 4 wickets',
      teamA: 'PASASH',
      teamB: 'SULTANPUR',
      statusLine: 'PASASH won by 4 wickets',
      pointsTable: null,
      updatedAtMs: Date.now() - 60_000,
    });
    mountHub([live, done]);
    const text = container.textContent ?? '';
    // Header + live card
    expect(text).toContain('NARSINGDI TOPY');
    expect(text).toContain('Tournament hub');
    expect(text).toContain('87/3 (4.3 ov)');
    expect(text).toContain('SULTANPUR 87/3 (4.3 ov)');
    // Points table (from the live doc — the freshest carrying one)
    expect(text).toContain('Points table');
    expect(text).toContain('PASASH');
    expect(text).toContain('1.245');
    // Recent results
    expect(text).toContain('Recent results');
    expect(text).toContain('PASASH won by 4 wickets');
    // Card + result rows link to the broadcast pages
    const hrefs = Array.from(container.querySelectorAll('a')).map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('/live/m-1');
    expect(hrefs).toContain('/live/m-0');
  });

  it('uses the FRESHEST doc carrying a points table', () => {
    const older = baseDoc({
      matchId: 'm-old',
      status: 'completed',
      current: null,
      resultText: 'SULTANPUR won by 10 runs',
      updatedAtMs: Date.now() - 120_000,
      pointsTable: [
        { team: 'OLDTABLE XI', played: 1, won: 1, lost: 0, tied: 0, points: 2, nrr: 0.5 },
      ],
    });
    const fresher = baseDoc({ matchId: 'm-new', updatedAtMs: Date.now() });
    mountHub([fresher, older]);
    const text = container.textContent ?? '';
    expect(text).toContain('SULTANPUR');
    expect(text).not.toContain('OLDTABLE XI');
  });

  it('caps recent results at 10, newest first', () => {
    const results = Array.from({ length: 12 }, (_, i) =>
      baseDoc({
        matchId: `m-r${i}`,
        status: 'completed',
        current: null,
        pointsTable: null,
        resultText: `Result number ${i}`,
        updatedAtMs: Date.now() - i * 1000,
      }),
    );
    mountHub(results);
    const text = container.textContent ?? '';
    expect(text).toContain('Result number 0');
    expect(text).toContain('Result number 9');
    expect(text).not.toContain('Result number 10');
    expect(text).not.toContain('Result number 11');
  });

  it('shows the empty state when the tournament has no docs', () => {
    mountHub([]);
    const text = container.textContent ?? '';
    expect(text).toContain('No live matches for this tournament right now');
    expect(text).toContain('will appear here');
  });

  it('a stale live doc does not present as live', () => {
    const stale = baseDoc({ updatedAtMs: Date.now() - 7 * 60 * 60 * 1000, pointsTable: null });
    mountHub([stale]);
    const text = container.textContent ?? '';
    expect(text).toContain('No live matches for this tournament right now');
  });

  it('Bug Hunt 5 C5-3: identical team names — hub card shows BOTH innings, one BAT badge, no duplicate keys', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const inn = (over: Record<string, unknown>) => ({
        inningsNumber: 1,
        team: 'TIGERS',
        bowlingTeam: 'TIGERS',
        runs: 0,
        wickets: 0,
        oversText: '0.0',
        ballsBowled: 0,
        batting: [],
        bowling: [],
        extras: { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0, penalties: 0 },
        fallOfWickets: [],
        partnerships: [],
        yetToBat: [],
        feed: [],
        overs: [],
        winPctByOver: null,
        batterOvers: null,
        keyMoments: null,
        ...over,
      });
      const doc = baseDoc({
        teamA: 'TIGERS',
        teamB: 'TIGERS',
        innings: [
          inn({ inningsNumber: 1, runs: 100, wickets: 4, oversText: '20.0', ballsBowled: 120 }),
          inn({ inningsNumber: 2, runs: 150, wickets: 2, oversText: '15.0', ballsBowled: 90 }),
        ] as LiveMatchDocument['innings'],
        current: {
          battingTeam: 'TIGERS',
          bowlingTeam: 'TIGERS',
          runs: 150,
          wickets: 2,
          oversText: '15.0',
          ballsBowled: 90,
          target: 101,
          crr: 10,
          reqRate: 3.4,
          runsNeeded: null,
          ballsLeft: 30,
          striker: null,
          nonStriker: null,
          bowler: null,
          recentBalls: [],
          feed: [],
          overs: [],
          winPct: null,
        } as LiveMatchDocument['current'],
        statusLine: 'TIGERS 150/2 (15.0 ov)',
        // Two table rows with the same team name must not collide
        // on React keys either.
        pointsTable: [
          { team: 'TIGERS', played: 3, won: 3, lost: 0, tied: 0, points: 6, nrr: 1.245 },
          { team: 'TIGERS', played: 3, won: 1, lost: 2, tied: 0, points: 2, nrr: -0.512 },
          { team: 'PASASH', played: 3, won: 0, lost: 3, tied: 0, points: 0, nrr: -1.9 },
        ],
      });
      mountHub([doc]);
      const text = container.textContent ?? '';
      // Both innings appear exactly once each on the card (the old
      // name-only find() repeated the first innings on both rows).
      expect(text).toContain('100/4 (20.0 ov)');
      expect(text).toContain('150/2 (15.0 ov)');
      const batBadges = Array.from(container.querySelectorAll('span')).filter(
        (s) => (s.textContent ?? '').trim() === '● BAT',
      );
      expect(batBadges).toHaveLength(1);
      const keyWarnings = errSpy.mock.calls.filter((args) =>
        String(args[0]).includes('same key'),
      );
      expect(keyWarnings).toHaveLength(0);
    } finally {
      errSpy.mockRestore();
    }
  });

  it('a stale doc\'s points table is NOT shown (D-LOW-3: same 6h window as live cards)', () => {
    // The only doc is a 7h-old live doc still carrying a table —
    // the abandoned broadcast must not keep the hub populated.
    const stale = baseDoc({ updatedAtMs: Date.now() - 7 * 60 * 60 * 1000 });
    mountHub([stale]);
    const text = container.textContent ?? '';
    expect(text).not.toContain('Points table');
    expect(text).toContain('No live matches for this tournament right now');
    expect(text).toContain('will appear here');
  });

  it('a fresh table shows even when it arrives on a completed doc inside the window', () => {
    const done = baseDoc({
      matchId: 'm-done',
      status: 'completed',
      current: null,
      resultText: 'SULTANPUR won by 10 runs',
      statusLine: 'SULTANPUR won by 10 runs',
      updatedAtMs: Date.now() - 20 * 60 * 1000,
    });
    mountHub([done]);
    const text = container.textContent ?? '';
    expect(text).toContain('Points table');
    expect(text).toContain('1.245');
    expect(text).toContain('Recent results');
  });

  it('a stale table doc does not supply the table beside fresh results (D-LOW-3)', () => {
    const staleTable = baseDoc({
      matchId: 'm-stale',
      status: 'completed',
      current: null,
      resultText: 'Old result',
      statusLine: 'Old result',
      updatedAtMs: Date.now() - 7 * 60 * 60 * 1000,
      pointsTable: [
        { team: 'STALETEAM XI', played: 9, won: 9, lost: 0, tied: 0, points: 18, nrr: 3.5 },
      ],
    });
    const freshResult = baseDoc({
      matchId: 'm-fresh',
      status: 'completed',
      current: null,
      resultText: 'Fresh result',
      statusLine: 'Fresh result',
      pointsTable: null,
      updatedAtMs: Date.now() - 60_000,
    });
    mountHub([freshResult, staleTable]);
    const text = container.textContent ?? '';
    expect(text).toContain('Fresh result');
    expect(text).not.toContain('Points table');
    expect(text).not.toContain('STALETEAM XI');
  });
});

describe('viewer page Info tab — tournament hub link', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    watch.matchCb = null;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function mountViewer(doc: LiveMatchDocument) {
    act(() => {
      root.render(<LiveMatchPage />);
    });
    expect(watch.matchCb).toBeTypeOf('function');
    act(() => {
      watch.matchCb!(doc);
    });
    const btn = Array.from(container.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('Info'),
    );
    expect(btn).toBeTruthy();
    act(() => {
      (btn as HTMLButtonElement).click();
    });
  }

  it('links to the hub when the match belongs to a tournament', () => {
    mountViewer(baseDoc());
    const link = Array.from(container.querySelectorAll('a')).find(
      (a) => a.getAttribute('href') === '/live/tournament/NARSINGDI%20TOPY',
    );
    expect(link).toBeTruthy();
    expect(link!.textContent).toContain('Tournament hub');
  });

  it('shows no hub link for a non-tournament match', () => {
    mountViewer(baseDoc({ tournamentName: null }));
    const link = Array.from(container.querySelectorAll('a')).find((a) =>
      (a.getAttribute('href') ?? '').startsWith('/live/tournament/'),
    );
    expect(link).toBeUndefined();
  });
});
