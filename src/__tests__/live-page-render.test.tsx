// @vitest-environment jsdom
/**
 * Live Pro viewer page — render smoke test (2026-12-01).
 *
 * The rebuilt /live/[matchId] page is a client component subscribed to
 * Firestore. This test mounts it with the watch service stubbed and
 * proves the two hard requirements of the rebuild:
 *  1. a v2 (Live Pro) document renders every new section — full feed,
 *     scorecard detail (extras / FoW / partnerships / yet-to-bat),
 *     graphs (SVG), squads and the points table;
 *  2. a v1 document (schemaVersion 1, none of the v2 fields) still
 *     renders the previous experience without crashing.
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

const presence = vi.hoisted(() => ({ count: null as number | null }));

vi.mock('@/infrastructure/live/LivePresenceService', () => ({
  useLiveViewerCount: () => presence.count,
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
          { name: 'RAKIB', runs: 14, balls: 8, fours: 2, sixes: 0, out: true, dismissalText: 'c FAHAD b ALAMIN', sr: 175 },
          { name: 'TAMIM', runs: 11, balls: 5, fours: 1, sixes: 1, out: true, dismissalText: 'b HIMO', sr: 220 },
          { name: 'SAKIB', runs: 9, balls: 7, fours: 1, sixes: 0, out: true, dismissalText: 'c SHAKIB b HIMO', sr: 128.57 },
          { name: 'ROBIN', runs: 41, balls: 19, fours: 5, sixes: 1, out: false, sr: 215.79 },
          { name: 'RIYAD', runs: 12, balls: 6, fours: 0, sixes: 1, out: false, sr: 200 },
        ],
        bowling: [
          { name: 'ALAMIN', oversText: '2.3', ballsBowled: 15, maidens: 0, runs: 31, wickets: 2, econ: 12.4 },
          { name: 'HIMO', oversText: '2', ballsBowled: 12, maidens: 0, runs: 26, wickets: 1, econ: 13 },
        ],
        extras: { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0, penalties: 0 },
        fallOfWickets: [
          { score: 18, wicket: 1, overText: '1.2', player: 'RAKIB' },
          { score: 41, wicket: 2, overText: '2.5', player: 'TAMIM' },
          { score: 62, wicket: 3, overText: '3.4', player: 'SAKIB' },
        ],
        partnerships: [
          { batter1: 'RAKIB', batter2: 'ROBIN', runs: 18, balls: 8, active: false },
          { batter1: 'ROBIN', batter2: 'RIYAD', runs: 25, balls: 17, active: true },
        ],
        yetToBat: ['ARIF', 'NAHID', 'SUMON'],
        feed: [
          { overText: '3.4', text: 'HIMO to SAKIB, OUT', kind: 'wicket', ts: 3000 },
          { overText: '4.1', text: 'ALAMIN to ROBIN, 1 run', kind: 'normal', ts: 4000 },
          { overText: '4.3', text: 'ALAMIN to ROBIN, SIX', kind: 'six', ts: 5000 },
        ],
        overs: [
          { over: 4, runs: 14, wickets: 1, balls: ['1', '0', '4', 'W', '2', '1'] },
          { over: 5, runs: 11, wickets: 0, balls: ['1', '6', '4'] },
        ],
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
      feed: [
        { overText: '4.3', text: 'ALAMIN to ROBIN, SIX', kind: 'six', ts: 5000 },
        { overText: '4.1', text: 'ALAMIN to ROBIN, 1 run', kind: 'normal', ts: 4000 },
      ],
      overs: [
        { over: 4, runs: 14, wickets: 1, balls: ['1', '0', '4', 'W', '2', '1'] },
        { over: 5, runs: 11, wickets: 0, balls: ['1', '6', '4'] },
      ],
      winPct: null,
    },
    statusLine: 'SULTANPUR 87/3 (4.3 ov)',
    resultText: null,
    startedAt: '2026-12-01T13:00:00.000Z',
    ownerUid: 'uid-1',
    updatedAtMs: Date.now(),
    squads: {
      teamA: ['ROBIN', 'RAKIB', 'SAKIB', 'TAMIM', 'RIYAD', 'ARIF', 'NAHID', 'SUMON', 'JEWEL', 'RANA', 'BIPLOB'],
      teamB: ['ALAMIN', 'HIMO', 'FAHAD', 'SHAKIB', 'KARIM', 'RAFI', 'EMON', 'SAJIB', 'TANIM', 'RUBEL', 'NAIM'],
    },
    pointsTable: [
      { team: 'SULTANPUR', played: 3, won: 3, lost: 0, tied: 0, points: 6, nrr: 1.245 },
      { team: 'HUNGRY XI', played: 3, won: 1, lost: 2, tied: 0, points: 2, nrr: -0.512 },
    ],
  } as LiveMatchDocument;
}

/** Phase 2 chase document: HUNGRY XI 40/1 after 3 overs chasing
 * 88 in a 6-over match, with the win% series, per-batter overs,
 * key moments and everything the DLS par row needs. */
function phase2Doc(): LiveMatchDocument {
  const doc = v2Doc();
  doc.innings.push({
    inningsNumber: 2,
    team: 'HUNGRY XI',
    bowlingTeam: 'SULTANPUR',
    runs: 40,
    wickets: 1,
    oversText: '3.0',
    ballsBowled: 18,
    batting: [
      { name: 'RAKIB', runs: 0, balls: 1, fours: 0, sixes: 0, out: true, dismissalText: 'b ALAMIN', sr: 0 },
      { name: 'ROBIN', runs: 30, balls: 15, fours: 3, sixes: 1, out: false, sr: 200 },
      { name: 'RIYAD', runs: 10, balls: 8, fours: 1, sixes: 0, out: false, sr: 125 },
    ],
    bowling: [
      { name: 'ALAMIN', oversText: '2', ballsBowled: 12, maidens: 0, runs: 26, wickets: 1, econ: 13 },
      { name: 'HIMO', oversText: '1', ballsBowled: 6, maidens: 0, runs: 14, wickets: 0, econ: 14 },
    ],
    extras: { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0, penalties: 0 },
    fallOfWickets: [{ score: 5, wicket: 1, overText: '0.3', player: 'RAKIB' }],
    partnerships: [{ batter1: 'ROBIN', batter2: 'RIYAD', runs: 35, balls: 17, active: true }],
    yetToBat: ['SHAKIB', 'KARIM'],
    feed: [
      { overText: '0.3', text: 'WICKET! ALAMIN removes RAKIB (Bowled)', kind: 'wicket', ts: 3000 },
      { overText: '2.1', text: 'SIX! HIMO to ROBIN — maximum!', kind: 'six', ts: 9000 },
    ],
    overs: [
      { over: 1, runs: 14, wickets: 1, balls: ['4', '1', 'W', '2', '6', '1'], bowler: 'ALAMIN' },
      { over: 2, runs: 12, wickets: 0, balls: ['1', '4', '1', '2', '4', '0'], bowler: 'HIMO' },
      { over: 3, runs: 14, wickets: 0, balls: ['6', '1', '2', '1', '4', '0'], bowler: 'ALAMIN' },
    ],
    winPctByOver: [42, 50, 55],
    batterOvers: [
      { name: 'RAKIB', runsByOver: [0, 0, 0] },
      { name: 'ROBIN', runsByOver: [10, 12, 8] },
      { name: 'RIYAD', runsByOver: [4, 0, 6] },
    ],
    keyMoments: [
      { overText: '0.3', kind: 'wicket', text: 'WICKET! ALAMIN removes RAKIB (Bowled)' },
    ],
  } as any);
  doc.current = {
    battingTeam: 'HUNGRY XI',
    bowlingTeam: 'SULTANPUR',
    runs: 40,
    wickets: 1,
    oversText: '3.0',
    ballsBowled: 18,
    target: 88,
    crr: 13.33,
    reqRate: 16,
    runsNeeded: 48,
    ballsLeft: 18,
    striker: { name: 'ROBIN', runs: 30, balls: 15, fours: 3, sixes: 1, out: false, sr: 200 },
    nonStriker: { name: 'RIYAD', runs: 10, balls: 8, fours: 1, sixes: 0, out: false, sr: 125 },
    bowler: { name: 'ALAMIN', oversText: '2', ballsBowled: 12, maidens: 0, runs: 26, wickets: 1, econ: 13 },
    recentBalls: ['6', '1', '2', '1', '4', '0'],
    feed: [
      { overText: '2.1', text: 'SIX! HIMO to ROBIN — maximum!', kind: 'six', ts: 9000 },
      { overText: '0.3', text: 'WICKET! ALAMIN removes RAKIB (Bowled)', kind: 'wicket', ts: 3000 },
    ],
    overs: doc.innings[1].overs,
    winPct: 55,
  };
  doc.statusLine = 'HUNGRY XI need 48 off 18 balls';
  return doc;
}

function v1Doc(): any {
  const doc: any = v2Doc();
  doc.schemaVersion = 1;
  for (const inn of doc.innings) {
    delete inn.extras;
    delete inn.fallOfWickets;
    delete inn.partnerships;
    delete inn.yetToBat;
    delete inn.feed;
    delete inn.overs;
    for (const b of inn.batting) delete b.sr;
    for (const b of inn.bowling) delete b.econ;
  }
  delete doc.squads;
  delete doc.pointsTable;
  return doc;
}

describe('Live Pro viewer page render', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    watch.cb = null;
    presence.count = null;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function mount(doc: LiveMatchDocument) {
    act(() => {
      root.render(<LiveMatchPage />);
    });
    expect(watch.cb).toBeTypeOf('function');
    act(() => {
      watch.cb!(doc);
    });
  }

  function clickTab(label: string) {
    const btn = Array.from(container.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes(label),
    );
    expect(btn, `tab button "${label}"`).toBeTruthy();
    act(() => {
      (btn as HTMLButtonElement).click();
    });
  }

  it('renders the v2 hero and live tab with pair, bowler and full feed', () => {
    mount(v2Doc());
    const text = container.textContent ?? '';
    expect(text).toContain('SULTANPUR');
    expect(text).toContain('87/3');
    expect(text).toContain('NARSINGDI TOPY');
    expect(text).toContain('ROBIN');
    expect(text).toContain('215.8'); // striker strike rate (1dp display)
    expect(text).toContain('ALAMIN to ROBIN, SIX'); // full innings feed
    // CREX layout (2026-12-01): the feed is ONE continuous list —
    // no collapsing — and each completed over closes with an
    // "End of over" summary bar.
    expect(text).toContain('HIMO to SAKIB, OUT');
    expect(text).toContain('End of over 4');
    // CREX formats: combined R (B) column for the pair at the
    // crease, W-R figures for the bowler.
    expect(text).toContain('41 (19)');
    expect(text).toContain('2-31');
  });

  it('renders scorecard detail: dismissals, fall of wickets, partnerships, yet to bat', () => {
    mount(v2Doc());
    clickTab('Scorecard');
    const text = container.textContent ?? '';
    expect(text).toContain('c FAHAD b ALAMIN');
    expect(text).toContain('ARIF'); // yet to bat
    expect(text).toContain('NAHID');
    expect(text).toContain('1-18'); // fall of wickets, wicket-score
    expect(text).toContain('3-62');
  });

  it('renders overs and graphs tabs (SVG charts)', () => {
    mount(v2Doc());
    clickTab('Overs');
    const oversText = container.textContent ?? '';
    expect(oversText).toContain('Over 5');
    // This fixture's over rows predate the bowler field (published
    // documents carry no `bowler` key): the rows render cleanly
    // without a name — no "undefined", no "null".
    expect(oversText).not.toContain('undefined');
    expect(oversText).not.toContain('null');
    clickTab('Graphs');
    expect(container.querySelectorAll('svg').length).toBeGreaterThan(0);
  });

  it('names the bowler on overs-tab rows and the end-of-over bar when the snapshot carries it', () => {
    const doc = v2Doc();
    for (const o of doc.innings[0].overs ?? []) o.bowler = o.over === 4 ? 'HIMO' : 'ALAMIN';
    for (const o of doc.current?.overs ?? []) o.bowler = o.over === 4 ? 'HIMO' : 'ALAMIN';
    mount(doc);
    // Live tab: the completed over 4 closes with a bar naming its bowler.
    expect(container.textContent ?? '').toContain('End of over 4');
    expect(container.textContent ?? '').toContain('· HIMO');
    clickTab('Overs');
    const oversText = container.textContent ?? '';
    expect(oversText).toContain('Over 4 · HIMO');
    expect(oversText).toContain('Over 5 · ALAMIN');
  });

  it('renders info tab with playing XI and points table', () => {
    mount(v2Doc());
    clickTab('Info');
    const text = container.textContent ?? '';
    expect(text).toContain('JEWEL'); // squad-only name
    expect(text).toContain('KARIM'); // team B squad
    expect(text).toContain('1.245'); // NRR
  });

  it('shows the watching count and a share button while live (Phase 1 presence)', () => {
    presence.count = 7;
    mount(v2Doc());
    const chip = container.querySelector('[aria-label="7 watching"]');
    expect(chip).toBeTruthy();
    expect(chip?.textContent).toContain('7');
    expect(container.querySelector('[aria-label="Share"]')).toBeTruthy();
  });

  it('hides the watching chip when the count is unavailable', () => {
    presence.count = null;
    mount(v2Doc());
    expect(container.querySelector('[aria-label$="watching"]')).toBeNull();
    // The share affordance is independent of presence.
    expect(container.querySelector('[aria-label="Share"]')).toBeTruthy();
  });

  it('Phase 2: renders the DLS par row and key moments on the live tab of a chase', () => {
    mount(phase2Doc());
    const text = container.textContent ?? '';
    // Par for 87 in 6 overs at 3 overs / 1 down is 43; the chase
    // is 40 — three behind (exact par math is pinned in the
    // dlsPar unit tests; here we pin the row renders truthfully).
    expect(text).toContain('DLS Par');
    expect(text).toContain('43');
    expect(text).toContain('behind');
    expect(text).toContain('Key moments');
    expect(text).toContain('WICKET! ALAMIN removes RAKIB (Bowled)');
  });

  it('Phase 2: renders win% worm, CRR vs RRR and batsman Manhattan on the graphs tab', () => {
    mount(phase2Doc());
    clickTab('Graphs');
    const text = container.textContent ?? '';
    expect(text).toContain('Win %');
    expect(text).toContain('CRR vs RRR');
    expect(text).toContain('Batsman Manhattan');
    expect(text).toContain('ROBIN · 30'); // top-scorer chip, selected by default
    // Manhattan, Worm, Win worm, Rates, Batsman Manhattan.
    expect(container.querySelectorAll('svg').length).toBeGreaterThanOrEqual(5);
  });

  it('Phase 2: a pre-Phase-2 document renders none of the new sections', () => {
    mount(v2Doc());
    const liveText = container.textContent ?? '';
    expect(liveText).not.toContain('Key moments');
    expect(liveText).not.toContain('DLS Par');
    clickTab('Graphs');
    const graphText = container.textContent ?? '';
    expect(graphText).not.toContain('Batsman Manhattan');
    expect(graphText).not.toContain('CRR vs RRR');
    expect(graphText).not.toContain('Win %');
  });

  it('Phase 4: renders the wagon wheel on the graphs tab when the snapshot carries zones', () => {
    const doc = phase2Doc();
    (doc.innings[1] as any).wagon = [
      {
        name: 'ROBIN',
        runsByZone: [2, 6, 12, 4, 0, 6, 0, 0],
        shotsByZone: [1, 2, 3, 1, 0, 2, 0, 0],
        shots: 9,
      },
      {
        name: 'RIYAD',
        runsByZone: [0, 0, 0, 0, 4, 0, 6, 0],
        shotsByZone: [0, 0, 0, 0, 1, 0, 2, 0],
        shots: 3,
      },
    ];
    mount(doc);
    clickTab('Graphs');
    const text = container.textContent ?? '';
    expect(text).toContain('Wagon Wheel');
    // Top zoned batter selected by default; his strongest zone is
    // Cover with 12 of his 30 zoned runs = 40%.
    expect(text).toContain('ROBIN · 30');
    expect(text).toContain('Cover');
    expect(text).toContain('40%');
    // The wheel itself is an SVG on top of the bar charts.
    expect(container.querySelectorAll('svg').length).toBeGreaterThanOrEqual(6);
  });

  it('Phase 4: a pre-Phase-4 document renders no wagon wheel', () => {
    mount(phase2Doc());
    clickTab('Graphs');
    expect(container.textContent ?? '').not.toContain('Wagon Wheel');
  });

  it('Phase 2.3: renders the innings-1 win% bar and commentary with a working language toggle', () => {
    const doc = v2Doc();
    // Innings 1 in progress: the innings-1 model supplies winPct.
    doc.current!.winPct = 62;
    // The current innings' feed carries EN/BN commentary; the 3.6
    // ball also carries the over-end summary that followed it,
    // and the 4.1 single is ROBIN's fifty (milestone kind).
    doc.innings[0].feed = [
      {
        overText: '3.4',
        text: 'HIMO to SAKIB, OUT',
        kind: 'wicket',
        ts: 3000,
        commentaryEn: 'HIMO to SAKIB, OUT! Slower ball, SAKIB holes out.',
        commentaryBn: 'হিমো টু সাকিব, আউট! স্লোয়ার বলে ধরা পড়লেন সাকিব।',
        commentaryKind: 'wicket',
      },
      {
        overText: '3.6',
        text: 'HIMO to ROBIN, 2 runs',
        kind: 'normal',
        ts: 3500,
        commentaryEn: 'HIMO to ROBIN, 2 runs, worked into the deep.',
        commentaryBn: 'হিমো টু রবিন, ২ রান।',
        commentaryKind: 'runs',
        commentaryOverEndEn: 'End of over 4 — SULTANPUR 76/3, ROBIN going strong',
        commentaryOverEndBn: '৪ ওভার শেষ — সুলতানপুর ৭৬/৩',
      },
      {
        overText: '4.1',
        text: 'ALAMIN to ROBIN, 1 run',
        kind: 'normal',
        ts: 4000,
        commentaryEn: 'Fifty for ROBIN! A superb knock, raised bat all around.',
        commentaryBn: 'রবিনের ফিফটি! দুর্দান্ত ইনিংস।',
        commentaryKind: 'milestone',
      },
      {
        overText: '4.3',
        text: 'ALAMIN to ROBIN, SIX',
        kind: 'six',
        ts: 5000,
        commentaryEn: 'ALAMIN to ROBIN, SIX! Launched over long-on!',
        commentaryBn: 'আলামিন টু রবিন, ছক্কা! লং-অনের উপর দিয়ে!',
        commentaryKind: 'six',
      },
    ];
    mount(doc);
    const text = container.textContent ?? '';
    // The win% bar renders in innings 1 with the batting side's %.
    expect(text).toContain('62%');
    expect(text).toContain('38%');
    expect(text).toContain('Realtime Win %');
    // Commentary section: heading, EN lines by default (the mocked
    // app language is 'en'), the over-end divider, no BN yet.
    expect(text).toContain('Commentary');
    expect(text).toContain('Fifty for ROBIN');
    expect(text).toContain('ROBIN going strong');
    expect(text).not.toContain('রবিনের ফিফটি');
    // Toggle to বাংলা: BN lines replace the EN ones.
    const bnBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => (b.textContent ?? '').trim() === 'বাংলা',
    );
    expect(bnBtn, 'commentary বাংলা toggle').toBeTruthy();
    act(() => {
      (bnBtn as HTMLButtonElement).click();
    });
    const bnText = container.textContent ?? '';
    expect(bnText).toContain('রবিনের ফিফটি');
    expect(bnText).toContain('৪ ওভার শেষ');
    expect(bnText).not.toContain('Fifty for ROBIN');
  });

  it('Phase 2.3: a document without commentary renders no commentary section', () => {
    mount(v2Doc());
    expect(container.textContent ?? '').not.toContain('Commentary');
  });

  it('renders a v1 document without crashing and keeps the core experience', () => {
    mount(v1Doc());
    const text = container.textContent ?? '';
    expect(text).toContain('SULTANPUR');
    expect(text).toContain('87/3');
    expect(text).toContain('ROBIN');
    clickTab('Scorecard');
    expect(container.textContent ?? '').toContain('c FAHAD b ALAMIN');
    clickTab('Graphs');
    expect(container.querySelectorAll('svg').length).toBeGreaterThan(0);
    clickTab('Info');
    expect(container.textContent ?? '').toContain('SULTANPUR HIGH SCHOOL');
  });
});
