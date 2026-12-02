// @vitest-environment jsdom
/**
 * Bug Hunt 4 fix wave C (2026-12-02) — LiveNowSection regressions:
 *  - C-LOW-4: when both teams of a live match share one display
 *    name, the Home card must show BOTH innings' scores (the
 *    second row used to repeat the first innings because rows
 *    were matched to innings by name alone), and the rows must
 *    not collide on React keys.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveMatchDocument } from '@/domain/live/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const watch = vi.hoisted(() => ({
  cb: null as null | ((docs: LiveMatchDocument[]) => void),
}));

vi.mock('@/infrastructure/live/LiveWatchService', () => ({
  LIVE_STALE_AFTER_MS: 6 * 60 * 60 * 1000,
  subscribeLiveMatches: (cb: (docs: LiveMatchDocument[]) => void) => {
    watch.cb = cb;
    return () => undefined;
  },
}));

vi.mock('@/infrastructure/live/LivePresenceService', () => ({
  useLiveViewerCount: () => null,
}));

vi.mock('@/infrastructure/live/LivePushService', () => ({
  readFollowedTeams: () => [] as string[],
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

import { LiveNowSection } from '@/components/live/LiveNowSection';

function innings(over: Record<string, unknown>) {
  return {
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
  };
}

function sameNameDoc(): LiveMatchDocument {
  return {
    schemaVersion: 2,
    matchId: 'm-same-name',
    status: 'live',
    teamA: 'TIGERS',
    teamB: 'TIGERS',
    tournamentName: null,
    venue: null,
    formatLabel: '20 overs',
    tossText: null,
    innings: [
      innings({ inningsNumber: 1, runs: 100, wickets: 4, oversText: '20.0', ballsBowled: 120 }),
      innings({ inningsNumber: 2, runs: 150, wickets: 2, oversText: '15.0', ballsBowled: 90 }),
    ],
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
    },
    statusLine: 'TIGERS 150/2 (15.0 ov)',
    resultText: null,
    startedAt: '2026-12-02T13:00:00.000Z',
    squads: null,
    pointsTable: null,
    ownerUid: 'uid-1',
    updatedAtMs: Date.now(),
  } as unknown as LiveMatchDocument;
}

describe('LiveNowSection — Bug Hunt 4 fix wave C', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    watch.cb = null;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('C-LOW-4: identical team names show BOTH innings scores on the Home card', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      act(() => {
        root.render(<LiveNowSection />);
      });
      expect(watch.cb).toBeTypeOf('function');
      act(() => {
        watch.cb!([sameNameDoc()]);
      });

      const text = container.textContent ?? '';
      expect(text).toContain('100/4 (20.0 ov)');
      expect(text).toContain('150/2 (15.0 ov)');

      const keyWarnings = errSpy.mock.calls.filter((args) =>
        String(args[0]).includes('same key'),
      );
      expect(keyWarnings).toHaveLength(0);
    } finally {
      errSpy.mockRestore();
    }
  });
});
