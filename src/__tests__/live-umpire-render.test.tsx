// @vitest-environment jsdom
/**
 * Umpire view — render test (International programme Phase 3.2,
 * 2026-12-04).
 *
 * Mounts /live/[matchId]/umpire with the watch service stubbed
 * (same harness as live-page-render.test.tsx) and pins the three
 * states an umpire can land on: innings 1 (balls remaining from
 * the snapshot's new current.totalOvers + CRR + projected),
 * innings 2 (target / needed / balls left / RRR + DLS par), and
 * the finished / waiting states. A pre-Phase-3.2 document (no
 * totalOvers, unparseable format label) must still render the
 * score with the balls-remaining figure hidden.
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

import UmpireMatchPage from '@/app/live/[matchId]/umpire/client';

function innings1Doc(): LiveMatchDocument {
  return {
    schemaVersion: 2,
    matchId: 'm-live-1',
    status: 'live',
    teamA: 'SULTANPUR',
    teamB: 'HUNGRY XI',
    tournamentName: null,
    venue: null,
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
          { name: 'RIYAD', runs: 12, balls: 6, fours: 0, sixes: 1, out: false, sr: 200 },
        ],
        bowling: [
          { name: 'ALAMIN', oversText: '2.3', ballsBowled: 15, maidens: 0, runs: 31, wickets: 2, econ: 12.4 },
        ],
        extras: { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0, penalties: 0 },
        fallOfWickets: [],
        partnerships: [],
        yetToBat: [],
        feed: [],
        overs: [
          { over: 4, runs: 14, wickets: 1, balls: ['1', '0', '4', 'W', '2', '1'], bowler: 'HIMO' },
          { over: 5, runs: 11, wickets: 0, balls: ['1', '6', '4'], bowler: 'ALAMIN' },
        ],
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
      totalOvers: 6,
      crr: 19.33,
      reqRate: null,
      runsNeeded: null,
      ballsLeft: null,
      striker: { name: 'ROBIN', runs: 41, balls: 19, fours: 5, sixes: 1, out: false, sr: 215.79 },
      nonStriker: { name: 'RIYAD', runs: 12, balls: 6, fours: 0, sixes: 1, out: false, sr: 200 },
      bowler: { name: 'ALAMIN', oversText: '2.3', ballsBowled: 15, maidens: 0, runs: 31, wickets: 2, econ: 12.4 },
      recentBalls: ['1', '6', '4'],
      feed: [],
      overs: [
        { over: 4, runs: 14, wickets: 1, balls: ['1', '0', '4', 'W', '2', '1'], bowler: 'HIMO' },
        { over: 5, runs: 11, wickets: 0, balls: ['1', '6', '4'], bowler: 'ALAMIN' },
      ],
      winPct: 62,
    },
    statusLine: 'SULTANPUR 87/3 (4.3 ov)',
    resultText: null,
    startedAt: '2026-12-04T10:00:00.000Z',
    ownerUid: 'uid-1',
    updatedAtMs: Date.now(),
    squads: null,
    pointsTable: null,
  } as LiveMatchDocument;
}

function innings2Doc(): LiveMatchDocument {
  const doc = innings1Doc();
  doc.innings.push({
    inningsNumber: 2,
    team: 'HUNGRY XI',
    bowlingTeam: 'SULTANPUR',
    runs: 40,
    wickets: 1,
    oversText: '3.0',
    ballsBowled: 18,
    batting: [
      { name: 'ROBIN', runs: 30, balls: 15, fours: 3, sixes: 1, out: false, sr: 200 },
      { name: 'RIYAD', runs: 10, balls: 8, fours: 1, sixes: 0, out: false, sr: 125 },
    ],
    bowling: [
      { name: 'ALAMIN', oversText: '2', ballsBowled: 12, maidens: 0, runs: 26, wickets: 1, econ: 13 },
    ],
    extras: { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0, penalties: 0 },
    fallOfWickets: [],
    partnerships: [],
    yetToBat: [],
    feed: [],
    overs: [{ over: 3, runs: 14, wickets: 0, balls: ['6', '1', '2', '1', '4', '0'], bowler: 'ALAMIN' }],
    winPctByOver: [42, 50, 55],
    batterOvers: null,
    keyMoments: null,
  });
  doc.current = {
    battingTeam: 'HUNGRY XI',
    bowlingTeam: 'SULTANPUR',
    runs: 40,
    wickets: 1,
    oversText: '3.0',
    ballsBowled: 18,
    target: 88,
    totalOvers: 6,
    crr: 13.33,
    reqRate: 16,
    runsNeeded: 48,
    ballsLeft: 18,
    striker: { name: 'ROBIN', runs: 30, balls: 15, fours: 3, sixes: 1, out: false, sr: 200 },
    nonStriker: { name: 'RIYAD', runs: 10, balls: 8, fours: 1, sixes: 0, out: false, sr: 125 },
    bowler: { name: 'ALAMIN', oversText: '2', ballsBowled: 12, maidens: 0, runs: 26, wickets: 1, econ: 13 },
    recentBalls: ['6', '1', '2', '1', '4', '0'],
    feed: [],
    overs: [{ over: 3, runs: 14, wickets: 0, balls: ['6', '1', '2', '1', '4', '0'], bowler: 'ALAMIN' }],
    winPct: 45,
  };
  doc.statusLine = 'HUNGRY XI need 48 off 18 balls';
  return doc;
}

describe('Umpire view (/live/[matchId]/umpire)', () => {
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

  function mount(doc: LiveMatchDocument) {
    act(() => {
      root.render(<UmpireMatchPage />);
    });
    expect(watch.cb).toBeTypeOf('function');
    act(() => {
      watch.cb!(doc);
    });
  }

  it('innings 1: huge score, balls remaining from totalOvers, CRR and projected', () => {
    mount(innings1Doc());
    const text = container.textContent ?? '';
    expect(text).toContain('Umpire View');
    expect(text).toContain('SULTANPUR');
    expect(text).toContain('87/3');
    expect(text).toContain('4.3 ov / 6');
    // 6 overs = 36 balls, 27 bowled → 9 remaining.
    expect(text).toContain('Balls remaining');
    expect(text).toContain('9');
    expect(text).toContain('CRR');
    expect(text).toContain('19.33');
    // Projected: 87 + 19.33 × 9/6 ≈ 116.
    expect(text).toContain('Projected');
    expect(text).toContain('116');
    // Pair (striker starred) and bowler figures.
    expect(text).toContain('ROBIN');
    expect(text).toContain('*');
    expect(text).toContain('41');
    expect(text).toContain('RIYAD');
    expect(text).toContain('ALAMIN');
    expect(text).toContain('2-31');
    // This over tokens + total.
    expect(text).toContain('This over');
    expect(text).toContain('= 11');
    // Win% mini-bar.
    expect(text).toContain('62%');
    expect(text).toContain('38%');
    // Freshness + back link to the full live page.
    expect(text).toContain('LIVE');
    expect(text).toContain('Last published');
    const back = container.querySelector('a[href="/live/m-live-1"]');
    expect(back).toBeTruthy();
    expect(back?.textContent).toContain('Full live view');
  });

  it('innings 1 on a pre-3.2 document: format label still yields balls remaining', () => {
    const doc = innings1Doc();
    delete doc.current!.totalOvers;
    mount(doc);
    const text = container.textContent ?? '';
    expect(text).toContain('87/3');
    expect(text).toContain('Balls remaining');
  });

  it('innings 1 with no known allocation: score renders, balls remaining hides', () => {
    const doc = innings1Doc();
    delete doc.current!.totalOvers;
    doc.formatLabel = 'Friendly';
    mount(doc);
    const text = container.textContent ?? '';
    expect(text).toContain('87/3');
    expect(text).not.toContain('Balls remaining');
    expect(text).not.toContain('Projected');
  });

  it('innings 2: target, runs needed, balls left, RRR and DLS par', () => {
    mount(innings2Doc());
    const text = container.textContent ?? '';
    expect(text).toContain('HUNGRY XI');
    expect(text).toContain('40/1');
    expect(text).toContain('Target');
    expect(text).toContain('88');
    expect(text).toContain('runs needed');
    expect(text).toContain('48');
    expect(text).toContain('Balls remaining');
    expect(text).toContain('18');
    expect(text).toContain('RRR');
    expect(text).toContain('16.00');
    expect(text).toContain('CRR');
    expect(text).toContain('13.33');
    // DLS par for 87 in 6 overs at 3.0 overs / 1 down is 43;
    // the chase is 40 — three behind (exact math pinned in the
    // dlsPar unit tests; this pins the row renders truthfully).
    expect(text).toContain('DLS Par');
    expect(text).toContain('43');
    expect(text).toContain('behind');
    expect(text).toContain('45%');
    expect(text).toContain('1-26');
  });

  it('finished match: result state with the innings lines', () => {
    const doc = innings1Doc();
    doc.status = 'completed';
    doc.resultText = 'SULTANPUR won by 7 runs';
    doc.statusLine = 'SULTANPUR won by 7 runs';
    doc.current!.winPct = null;
    mount(doc);
    const text = container.textContent ?? '';
    expect(text).toContain('Match finished');
    expect(text).toContain('SULTANPUR won by 7 runs');
    expect(text).toContain('87/3');
    expect(text).not.toContain('Balls remaining');
  });

  it('live document with no innings yet: waiting state', () => {
    const doc = innings1Doc();
    doc.innings = [];
    doc.current = null;
    doc.statusLine = 'SULTANPUR vs HUNGRY XI';
    mount(doc);
    const text = container.textContent ?? '';
    expect(text).toContain('Waiting for the match to start');
    expect(text).toContain('SULTANPUR vs HUNGRY XI');
  });
});
