// @vitest-environment jsdom
/**
 * Live improvement programme Phase 5 (2026-12-01) — the viewer
 * page's push UI, rendered with the livePushHooks stubbed:
 *  - 'unconfigured' (no VAPID key in the build) → the bell does
 *    not exist at all: no dead button;
 *  - 'unsupported' (e.g. an iOS Safari tab) → the bell is present
 *    and tapping it shows the installed-app hint;
 *  - 'supported' → the bell reflects subscription state and its
 *    tap toggles;
 *  - the Info tab carries a Follow toggle per team, wired to the
 *    local followed-teams state.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveMatchDocument } from '@/domain/live/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const watch = vi.hoisted(() => ({
  cb: null as null | ((doc: LiveMatchDocument | null) => void),
}));

vi.mock('@/infrastructure/live/LiveWatchService', () => ({
  LIVE_STALE_AFTER_MS: 6 * 60 * 60 * 1000,
  subscribeLiveMatch: (_id: string, cb: (doc: LiveMatchDocument | null) => void) => {
    watch.cb = cb;
    return () => undefined;
  },
}));

vi.mock('@/infrastructure/live/LivePresenceService', () => ({
  useLiveViewerCount: () => null,
}));

const pushState = vi.hoisted(() => ({
  notify: {
    support: 'supported' as string,
    subscribed: false,
    busy: false,
    permissionDenied: false,
    toggle: vi.fn(),
  },
  followed: [] as string[],
  toggleFollow: vi.fn(),
}));

vi.mock('@/infrastructure/live/livePushHooks', () => ({
  useMatchNotify: () => pushState.notify,
  useFollowedTeams: () => ({
    followedTeams: pushState.followed,
    toggleFollow: pushState.toggleFollow,
  }),
}));

vi.mock('@/lib/useShellRouteParam', () => ({
  useShellRouteParam: () => 'm-live-1',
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

import LiveMatchPage from '@/app/live/[matchId]/client';

function v2Doc(): LiveMatchDocument {
  return {
    schemaVersion: 2,
    matchId: 'm-live-1',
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
        batting: [
          { name: 'ROBIN', runs: 41, balls: 19, fours: 5, sixes: 1, out: false, sr: 215.79 },
        ],
        bowling: [
          { name: 'ALAMIN', oversText: '2.3', ballsBowled: 15, maidens: 0, runs: 31, wickets: 2, econ: 12.4 },
        ],
        extras: { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0, penalties: 0 },
        fallOfWickets: [],
        partnerships: [],
        yetToBat: [],
        feed: [{ overText: '4.3', text: 'ALAMIN to ROBIN, SIX', kind: 'six', ts: 5000 }],
        overs: [{ over: 5, runs: 11, wickets: 0, balls: ['1', '6', '4'], bowler: 'ALAMIN' }],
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
      striker: { name: 'ROBIN', runs: 41, balls: 19, fours: 5, sixes: 1, out: false, sr: 215.79 },
      nonStriker: { name: 'RIYAD', runs: 12, balls: 6, fours: 0, sixes: 1, out: false, sr: 200 },
      bowler: { name: 'ALAMIN', oversText: '2.3', ballsBowled: 15, maidens: 0, runs: 31, wickets: 2, econ: 12.4 },
      recentBalls: ['1', '6', '4'],
      feed: [{ overText: '4.3', text: 'ALAMIN to ROBIN, SIX', kind: 'six', ts: 5000 }],
      overs: [{ over: 5, runs: 11, wickets: 0, balls: ['1', '6', '4'], bowler: 'ALAMIN' }],
      winPct: null,
    },
    statusLine: 'SULTANPUR 87/3 (4.3 ov)',
    resultText: null,
    startedAt: '2026-12-01T13:00:00.000Z',
    ownerUid: 'uid-1',
    updatedAtMs: Date.now(),
    squads: null,
    pointsTable: null,
  } as LiveMatchDocument;
}

describe('Live viewer — push bell + follow toggles (Phase 5)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    watch.cb = null;
    pushState.notify = {
      support: 'supported',
      subscribed: false,
      busy: false,
      permissionDenied: false,
      toggle: vi.fn(),
    };
    pushState.followed = [];
    pushState.toggleFollow = vi.fn();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function mount(doc: LiveMatchDocument = v2Doc()) {
    act(() => {
      root.render(<LiveMatchPage />);
    });
    expect(watch.cb).toBeTypeOf('function');
    act(() => {
      watch.cb!(doc);
    });
  }

  function buttonByLabel(label: string): HTMLButtonElement | undefined {
    return Array.from(container.querySelectorAll('button')).find(
      (b) => b.getAttribute('aria-label') === label,
    ) as HTMLButtonElement | undefined;
  }

  function clickButtonWhere(pred: (b: HTMLButtonElement) => boolean) {
    const btn = Array.from(container.querySelectorAll('button')).find(pred);
    expect(btn).toBeTruthy();
    act(() => {
      (btn as HTMLButtonElement).click();
    });
  }

  it('unconfigured: no bell is rendered at all', () => {
    pushState.notify.support = 'unconfigured';
    mount();
    expect(buttonByLabel('Notify me')).toBeUndefined();
    expect(buttonByLabel('Notifications on')).toBeUndefined();
  });

  it('supported + not subscribed: bell offers Notify me and toggles on tap', () => {
    mount();
    const bell = buttonByLabel('Notify me');
    expect(bell).toBeTruthy();
    act(() => {
      bell!.click();
    });
    expect(pushState.notify.toggle).toHaveBeenCalledTimes(1);
  });

  it('supported + subscribed: bell reads Notifications on', () => {
    pushState.notify.subscribed = true;
    mount();
    expect(buttonByLabel('Notifications on')).toBeTruthy();
    expect(buttonByLabel('Notify me')).toBeUndefined();
  });

  it('unsupported: tapping the bell explains the installed-app requirement', () => {
    pushState.notify.support = 'unsupported';
    mount();
    const bell = buttonByLabel('Notify me');
    expect(bell).toBeTruthy();
    act(() => {
      bell!.click();
    });
    expect(pushState.notify.toggle).not.toHaveBeenCalled();
    expect(container.textContent ?? '').toContain('Notifications need the installed app');
  });

  it('Info tab: a Follow toggle per team, wired to the followed state', () => {
    mount();
    clickButtonWhere((b) => (b.textContent ?? '').trim() === 'Info');
    const text = container.textContent ?? '';
    expect(text).toContain('Follow teams');
    expect(text).toContain('Get notified when a followed team goes live');

    clickButtonWhere((b) => (b.textContent ?? '').trim() === 'Follow');
    expect(pushState.toggleFollow).toHaveBeenCalledWith('SULTANPUR');
  });

  it('Bug Hunt 4 C-LOW-5: a completed match renders no bell — a subscription there could never fire', () => {
    mount({ ...v2Doc(), status: 'completed', resultText: 'SULTANPUR won by 12 runs' });
    expect(buttonByLabel('Notify me')).toBeUndefined();
    expect(buttonByLabel('Notifications on')).toBeUndefined();
  });

  it('Bug Hunt 5 C5-5: a completed match KEEPS the bell while subscribed — an in-flight subscription stays visible and undoable', () => {
    pushState.notify.subscribed = true;
    mount({ ...v2Doc(), status: 'completed', resultText: 'SULTANPUR won by 12 runs' });
    expect(buttonByLabel('Notifications on')).toBeTruthy();
    expect(buttonByLabel('Notify me')).toBeUndefined();
  });

  it('Bug Hunt 4 C-LOW-4: identical team names render ONE follow row and no duplicate-key warnings', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const base = v2Doc();
      mount({
        ...base,
        teamA: 'TIGERS',
        teamB: 'TIGERS',
        innings: base.innings.map((inn) => ({ ...inn, team: 'TIGERS', bowlingTeam: 'TIGERS' })),
        current: base.current
          ? { ...base.current, battingTeam: 'TIGERS', bowlingTeam: 'TIGERS' }
          : base.current,
        squads: { teamA: ['PLAYER ONE', 'PLAYER TWO'], teamB: ['PLAYER THREE'] },
      });
      clickButtonWhere((b) => (b.textContent ?? '').trim() === 'Info');

      const followButtons = Array.from(container.querySelectorAll('button')).filter((b) =>
        ['Follow', 'Following'].includes((b.textContent ?? '').trim()),
      );
      expect(followButtons).toHaveLength(1);

      // Both squads still render (two blocks), keyed by position.
      const text = container.textContent ?? '';
      expect(text).toContain('PLAYER ONE');
      expect(text).toContain('PLAYER THREE');

      const keyWarnings = errSpy.mock.calls.filter((args) =>
        String(args[0]).includes('same key'),
      );
      expect(keyWarnings).toHaveLength(0);
    } finally {
      errSpy.mockRestore();
    }
  });

  it('Info tab: a followed team reads Following', () => {
    pushState.followed = ['HUNGRY XI'];
    mount();
    clickButtonWhere((b) => (b.textContent ?? '').trim() === 'Info');
    const followingButtons = Array.from(container.querySelectorAll('button')).filter(
      (b) => (b.textContent ?? '').trim() === 'Following',
    );
    expect(followingButtons).toHaveLength(1);
    expect(followingButtons[0].getAttribute('aria-pressed')).toBe('true');
  });
});
