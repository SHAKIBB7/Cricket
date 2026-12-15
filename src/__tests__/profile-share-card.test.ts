/**
 * Profile share cards (TAIMUR, 2026-11-10): the layout builders
 * are pure, so the full card content — every section of both
 * profiles in one image — is pinned here without a canvas.
 */
import { describe, it, expect } from 'vitest';
import {
  buildBatsmanCardLayout,
  buildBowlerCardLayout,
  ballTokenColors,
  profileCardFilename,
  type BatsmanCardInput,
  type BowlerCardInput,
  type CardOp,
} from '@/features/scoring/share/ProfileShareCard';

const texts = (ops: CardOp[]) =>
  ops.filter((o): o is Extract<CardOp, { kind: 'text' }> => o.kind === 'text').map((o) => o.text);
const circles = (ops: CardOp[]) => ops.filter((o) => o.kind === 'circle');

const batsmanInput: BatsmanCardInput = {
  name: 'Sanaj',
  hand: 'Right-hand Batsman',
  status: 'Not Out*',
  statusColor: '#34d399',
  crease: { text: '★ STRIKER', color: '#34d399' },
  context: 'Thunder Storm vs Hungry Eleven • 2nd Innings',
  intent: 'Attacking',
  intentDescription: 'Dominant strokeplay putting regular pressure on bowlers',
  intentGradient: ['#7f1d2d', '#9f1239'],
  runs: 17,
  balls: 6,
  strikeRate: '283.3',
  fours: 2,
  sixes: 1,
  boundaryRuns: 14,
  boundaryPct: 82.4,
  runningRuns: 3,
  runningPct: 17.6,
  dotBalls: 1,
  dotPct: '17',
  scoringBalls: 5,
  scoringPct: '83',
  shotControl: '83',
  maxDotStreak: 1,
  encounters: [
    { bowler: 'Naeem', runs: 11, balls: 4, econ: '16.50', sr: '275.0' },
    { bowler: 'Rakibul', runs: 6, balls: 2, econ: '18.00', sr: '300.0' },
  ],
  ballLog: ['4', '1', '6', '0', '4', '2'],
};

const bowlerInput: BowlerCardInput = {
  name: 'Naeem',
  context: 'Thunder Storm vs Hungry Eleven • 2nd Innings',
  oversText: '3.3',
  econText: '6.00',
  econColor: '#34d399',
  isCurrentlyBowling: true,
  ballsBowled: 21,
  maidens: 1,
  runs: 21,
  wickets: 1,
  dotBalls: 11,
  dotPct: '52',
  wides: 1,
  noBalls: 0,
  overs: [
    { label: 'Over 1', isOngoing: false, log: ['0', '4', '1', '4', 'W', '1'], runs: 10, wickets: [{ player: 'Roman', detail: '2-18, 0.5 ov' }] },
    { label: 'Over 2', isOngoing: false, log: ['0', '0', '0', '0', '0', '0'], runs: 0, wickets: [] },
    { label: 'Cur Over', isOngoing: true, log: ['0', '1', '1'], runs: 2, wickets: [] },
  ],
  wicketsTaken: [{ player: 'Roman', detail: '1-18 (0.5 ov)' }],
};

describe('buildBatsmanCardLayout', () => {
  const layout = buildBatsmanCardLayout(batsmanInput);
  const all = texts(layout.ops);

  it('is a single portrait card taller than wide', () => {
    expect(layout.width).toBe(1080);
    expect(layout.height).toBeGreaterThan(layout.width);
  });

  it('carries brand, context, identity and status', () => {
    expect(all).toContain('CRICKET SCORER PRO');
    // Long contexts drop the innings suffix rather than ellipsizing
    // mid-word (cardHeader) — the teams line is what survives here.
    expect(all).toContain('Thunder Storm vs Hungry Eleven');
    expect(all).toContain('SANAJ');
    expect(all).toContain('★ STRIKER');
    expect(all).toContain('Not Out*');
  });

  it('includes the intent banner and every stat section', () => {
    expect(all).toContain('BATTING INTENT');
    expect(all).toContain('ATTACKING');
    expect(all).toContain('STRIKE RATE');
    expect(all).toContain('283.3');
    expect(all).toContain('RUN PRODUCTION SOURCES');
    expect(all).toContain('Boundaries: 14r (82%)');
    expect(all).toContain('DOT BALL & SHOT CONTROL');
    expect(all).toContain('MAX DOT STREAK');
  });

  it('includes the encounter table with the Econ column', () => {
    expect(all).toContain('ENCOUNTER VS BOWLERS');
    expect(all).toContain('ECON');
    expect(all).toContain('16.50');
    expect(all).toContain('Naeem');
  });

  it('includes one circle per delivery faced', () => {
    expect(all.some((t) => t.startsWith('DELIVERIES FACED (6)'))).toBe(true);
    // 6 ball circles + striker dot + 2 legend dots + status-pill
    // dot + gauge hub (design 2)
    expect(circles(layout.ops).length).toBe(6 + 5);
  });

  it('omits empty sections', () => {
    const empty = buildBatsmanCardLayout({ ...batsmanInput, encounters: [], ballLog: [] });
    const t = texts(empty.ops);
    expect(t).not.toContain('ENCOUNTER VS BOWLERS');
    expect(t.some((x) => x.startsWith('DELIVERIES FACED'))).toBe(false);
    expect(empty.height).toBeLessThan(layout.height);
  });
});

describe('buildBowlerCardLayout', () => {
  const layout = buildBowlerCardLayout(bowlerInput);
  const all = texts(layout.ops);

  it('carries identity, figures and pressure strips', () => {
    expect(all).toContain('NAEEM');
    expect(all).toContain('CURRENT BOWLER');
    expect(all).toContain('MAIDENS');
    expect(all).toContain('DOT %');
    expect(all).toContain('52%');
  });

  it('renders overs as equation rows with totals and MAIDEN', () => {
    expect(all.some((t) => t.startsWith('OVER-BY-OVER DELIVERIES (3)'))).toBe(true);
    expect(all).toContain('=');
    expect(all).toContain('10');
    expect(all).toContain('runs');
    expect(all).toContain('MAIDEN');
    expect(all).toContain('LIVE');
    // Econ value once, inside the speedometer dial (2026-12-15)
    expect(all).toContain('6.00');
    expect(all).not.toContain('Econ 6.00');
    expect(all.filter((t) => t.includes('6.00'))).toHaveLength(1);
  });

  it('includes wickets taken and per-over wicket rows', () => {
    expect(all.some((t) => t.startsWith('WICKETS TAKEN IN MATCH (1)'))).toBe(true);
    expect(all.filter((t) => t === 'Roman').length).toBeGreaterThanOrEqual(2);
  });

  it('omits the wickets section at zero wickets', () => {
    const none = buildBowlerCardLayout({ ...bowlerInput, wicketsTaken: [], overs: bowlerInput.overs.map((o) => ({ ...o, wickets: [] })) });
    expect(texts(none.ops).some((t) => t.startsWith('WICKETS TAKEN'))).toBe(false);
  });
});

describe('ballTokenColors + filename', () => {
  it('mirrors the modal token palette', () => {
    expect(ballTokenColors('4').fill).toBe('#059669');
    expect(ballTokenColors('W').fill).toBe('#dc2626');
    expect(ballTokenColors('0').text).toBe('#94a3b8');
    expect(ballTokenColors('Wd').text).toBe('#fcd34d');
    expect(ballTokenColors('2').fill).toBe('#334155');
  });

  it('slugs filenames per player and kind', () => {
    expect(profileCardFilename('batsman', 'Sanaj Mia')).toBe('sanaj-mia-batsman-profile.png');
    expect(profileCardFilename('bowler', 'Naeem')).toBe('naeem-bowler-profile.png');
  });
});

describe('profile card illustrations (TAIMUR, 2026-12-06)', () => {
  const images = (ops: CardOp[]) =>
    ops.filter((o): o is Extract<CardOp, { kind: 'image' }> => o.kind === 'image');

  it('batsman card carries the avatar illustration and the intent illustration', () => {
    const layout = buildBatsmanCardLayout({
      ...batsmanInput,
      avatarImage: '/assets/illustrations/strike_batsman.png',
    });
    const imgs = images(layout.ops);
    expect(imgs).toHaveLength(2);
    const avatar = imgs.find((i) => i.src.includes('strike_batsman'));
    expect(avatar).toMatchObject({ x: 84, w: 118, h: 118, fit: 'cover', radius: 28 });
    const intent = imgs.find((i) => i.src.includes('batting_intent'));
    expect(intent).toMatchObject({ fit: 'contain' });
    // The intent illustration sits in the banner's right-hand box,
    // clear of the left-aligned text.
    expect(intent!.x).toBeGreaterThan(84 + 500);
  });

  it('without avatarImage only the intent illustration is drawn', () => {
    const imgs = images(buildBatsmanCardLayout(batsmanInput).ops);
    expect(imgs).toHaveLength(1);
    expect(imgs[0]!.src).toContain('batting_intent');
  });

  it('a yet-to-bat batsman gets no intent banner and no intent illustration', () => {
    const imgs = images(buildBatsmanCardLayout({ ...batsmanInput, balls: 0 }).ops);
    expect(imgs.filter((i) => i.src.includes('batting_intent'))).toHaveLength(0);
  });

  it('bowler card stays imageless in this scope (TAIMUR chose batsman-only)', () => {
    expect(images(buildBowlerCardLayout(bowlerInput).ops)).toHaveLength(0);
  });
});

describe('batting share card design 2 (TAIMUR, 2026-12-15)', () => {
  const layout = buildBatsmanCardLayout({
    ...batsmanInput,
    name: 'TAIMUR',
    position: 1,
    intent: 'Finisher',
    intentDescription: 'High-velocity boundary hitting with elevated strike rate',
    intentGradient: ['#92400e', '#b45309'],
    runs: 155,
    balls: 65,
    strikeRate: '238.5',
    fours: 15,
    sixes: 11,
    ballLog: ['0', '4', '6', '1'],
  });
  const all = texts(layout.ops);

  it('hero score box carries runs* + RUNS pill + balls, not-out stated once', () => {
    expect(all).toContain('155*');
    expect(all).toContain('RUNS');
    expect(all).toContain('65 BALLS');
    expect(all.filter((t) => /not out/i.test(t))).toHaveLength(1);
    expect(all).toContain('Not Out*');
  });

  it('dismissed batsman hero has no asterisk and no not-out text', () => {
    const out = buildBatsmanCardLayout({
      ...batsmanInput,
      status: 'c Roman b RAFIQ',
      statusColor: '#f87171',
      crease: undefined,
      runs: 42,
      balls: 30,
    });
    const t = texts(out.ops);
    expect(t).toContain('42');
    expect(t).not.toContain('42*');
    expect(t.filter((x) => /not out/i.test(x))).toHaveLength(0);
  });

  it('draws bat-ball mark, sparkline, gauge and wave lines as vector ops', () => {
    expect(layout.ops.some((o) => o.kind === 'batBall')).toBe(true);
    const lines = layout.ops.filter((o) => o.kind === 'polyline');
    // 7 banner wave lines + 1 sparkline
    expect(lines.length).toBe(8);
    expect(layout.ops.filter((o) => o.kind === 'arc').length).toBe(2);
  });

  it('stat cards and dot cards are separate panels with boundary glow chips', () => {
    expect(all).toContain('BALLS FACED');
    expect(all).toContain('4s');
    expect(all).toContain('60 runs');
    expect(all).toContain('66 runs');
    expect(all).toContain('155 Total Runs');
    const glow = layout.ops.filter(
      (o): o is Extract<CardOp, { kind: 'circle' }> => o.kind === 'circle' && !!o.glow
    );
    expect(glow.map((g) => g.text).sort()).toEqual(['4', '6']);
    // Encounter SR is green (design 2)
    const sr = layout.ops.find(
      (o): o is Extract<CardOp, { kind: 'text' }> => o.kind === 'text' && o.text === '275.0'
    );
    expect(sr?.color).toBe('#2dd4bf');
  });

  it('keeps exactly the two existing raster images', () => {
    const imgs = layout.ops.filter((o) => o.kind === 'image');
    expect(imgs).toHaveLength(1); // intent only; avatar not seeded here
    const withAvatar = buildBatsmanCardLayout({
      ...batsmanInput,
      avatarImage: '/assets/illustrations/strike_batsman.png',
    });
    expect(withAvatar.ops.filter((o) => o.kind === 'image')).toHaveLength(2);
  });
});

describe('bowler share card refine (TAIMUR, 2026-12-15)', () => {
  const romel = buildBowlerCardLayout({
    name: 'ROMEL',
    context: 'নরসিংদী vs গাজীপুর • 2nd Innings',
    oversText: '4.0',
    econText: '11.50',
    econColor: '#f87171',
    isCurrentlyBowling: false,
    ballsBowled: 24,
    maidens: 0,
    runs: 46,
    wickets: 1,
    dotBalls: 8,
    dotPct: '33',
    wides: 0,
    noBalls: 0,
    overs: [
      { label: 'Over 1', isOngoing: false, log: ['0', '0', '0', '4', '1', '0'], runs: 5, wickets: [] },
      { label: 'Over 3', isOngoing: false, log: ['1', '1', '0', '4', '1', '1'], runs: 8, wickets: [] },
      { label: 'Over 15', isOngoing: false, log: ['6', '6', '4', '0', '0', 'W'], runs: 16, wickets: [{ player: 'GAZI', detail: '3-159, 15.0 ov' }] },
      { label: 'Over 18', isOngoing: false, log: ['4', '6', '1', '2', '2', '2'], runs: 17, wickets: [] },
    ],
    wicketsTaken: [{ player: 'GAZI', detail: '3-159 (15.0 ov)' }],
  });
  const all = texts(romel.ops);

  it('hero box carries wickets + WICKET pill + overs, econ stated once', () => {
    expect(all).toContain('WICKET');
    expect(all).toContain('4.0 OVERS');
    // Econ value appears exactly once — inside the dial; the
    // identity line and over-by-over header never repeat it.
    expect(all.filter((t) => t.includes('11.50'))).toHaveLength(1);
    expect(all).toContain('11.50');
    expect(all).not.toContain('Econ 11.50');
    expect(all).toContain('ECONOMY');
    expect(all).toContain('CONTROL & EXTRAS');
  });

  it('plural wickets pill and gauge/sparkline vector ops', () => {
    const multi = buildBowlerCardLayout({ ...bowlerInput, wickets: 3 });
    expect(texts(multi.ops)).toContain('WICKETS');
    expect(romel.ops.filter((o) => o.kind === 'arc')).toHaveLength(2);
    expect(romel.ops.filter((o) => o.kind === 'polyline')).toHaveLength(1);
  });

  it('economy meter B minimal luxury: thin track, gradient progress, dot marker, value centred', () => {
    const arcs = romel.ops.filter(
      (o): o is Extract<CardOp, { kind: 'arc' }> => o.kind === 'arc'
    );
    // Track + progress only — no zoned segments, no needle.
    expect(arcs).toHaveLength(2);
    const [track, progress] = arcs;
    expect(track!.color).toBe('rgba(148,175,214,0.16)');
    expect(track!.width).toBe(5);
    expect(track!.start).toBe(Math.PI);
    expect(track!.end).toBe(Math.PI * 2);
    expect(progress!.width).toBe(5);
    expect(progress!.gradient).toEqual(['#10b981', '#f5b544', '#fb7185']);
    expect(progress!.start).toBe(Math.PI);
    expect(progress!.end).toBeCloseTo(Math.PI + Math.PI * (11.5 / 20), 10);
    expect(progress!.cx).toBe(track!.cx);
    expect(progress!.cy).toBe(track!.cy);
    expect(progress!.r).toBe(track!.r);
    const cx = track!.cx;
    const cy = track!.cy;
    // No needle line from a hub
    expect(
      romel.ops.some(
        (o) => o.kind === 'line' && o.x1 === cx && o.y1 === cy
      )
    ).toBe(false);
    // Dot marker on the arc at 11.50/20: halo r11 + white dot
    // r6 with rose ring 3, same centre
    const ang = Math.PI + Math.PI * (11.5 / 20);
    const dx = cx + Math.cos(ang) * track!.r;
    const dy = cy + Math.sin(ang) * track!.r;
    const halo = romel.ops.find(
      (o): o is Extract<CardOp, { kind: 'circle' }> => o.kind === 'circle' && o.r === 11
    );
    const dot = romel.ops.find(
      (o): o is Extract<CardOp, { kind: 'circle' }> => o.kind === 'circle' && o.r === 6
    );
    expect(halo!.cx).toBeCloseTo(dx, 10);
    expect(halo!.cy).toBeCloseTo(dy, 10);
    expect(dot!.cx).toBeCloseTo(dx, 10);
    expect(dot!.cy).toBeCloseTo(dy, 10);
    expect(dot!.fill).toBe('#ffffff');
    expect(dot!.border).toBe('#fb7185');
    expect(dot!.borderWidth).toBe(3);
    // Value 44px centred inside, RUNS / OVER below, 0/20 only
    const value = romel.ops.find(
      (o): o is Extract<CardOp, { kind: 'text' }> => o.kind === 'text' && o.text === '11.50'
    );
    expect(value!.x).toBe(cx);
    expect(value!.align).toBe('center');
    expect(value!.font).toContain('44px');
    expect(all).toContain('RUNS / OVER');
    // End labels only: 0 and 20 at the track ends, no 5/10/15
    // tick labels in the meter card row
    const meterLabels = romel.ops.filter(
      (o): o is Extract<CardOp, { kind: 'text' }> =>
        o.kind === 'text' && Math.abs(o.y - (cy + 6)) < 1 && o.x < cx + track!.r + 30
    );
    expect(meterLabels.map((o) => o.text).sort()).toEqual(['0', '20']);
    // Expensive economy: progress reaches 16/20, value once
    const pricey = buildBowlerCardLayout({ ...bowlerInput, econText: '16.00' });
    const priceyArcs = pricey.ops.filter(
      (o): o is Extract<CardOp, { kind: 'arc' }> => o.kind === 'arc'
    );
    expect(priceyArcs[1]!.end).toBeCloseTo(Math.PI + Math.PI * 0.8, 10);
    expect(texts(pricey.ops).filter((t) => t.includes('16.00'))).toHaveLength(1);
  });

  it('over rows share fixed columns: divider x and chip grid identical per row', () => {
    const dividers = romel.ops.filter(
      (o): o is Extract<CardOp, { kind: 'line' }> => o.kind === 'line' && o.x1 === o.x2 && o.y2 - o.y1 === 28
    );
    expect(dividers).toHaveLength(4);
    expect(new Set(dividers.map((d) => d.x1)).size).toBe(1);
    const chips = romel.ops.filter(
      (o): o is Extract<CardOp, { kind: 'circle' }> => o.kind === 'circle' && o.r === 24
    );
    expect(chips).toHaveLength(24);
    // First chip of each over starts at the same x; step is 58.
    const firstXs = [0, 6, 12, 18].map((i) => chips[i]!.cx);
    expect(new Set(firstXs).size).toBe(1);
    expect(chips[1]!.cx - chips[0]!.cx).toBe(58);
    // Boundary/wicket glow like batting design 2
    const glow = chips.filter((c) => c.glow).map((c) => c.text).sort();
    expect(glow).toEqual(['4', '4', '4', '4', '6', '6', '6', 'W']);
  });

  it('over totals share one fixed column: = / number / runs x identical per row', () => {
    const textOps = romel.ops.filter(
      (o): o is Extract<CardOp, { kind: 'text' }> => o.kind === 'text'
    );
    const eqs = textOps.filter((o) => o.text === '=');
    expect(eqs).toHaveLength(4);
    expect(new Set(eqs.map((o) => o.x)).size).toBe(1);
    // Number right-aligned in its fixed slot, whatever the digits
    for (const n of ['5', '8', '16', '17']) {
      const op = textOps.find((o) => o.text === n && o.font.includes('27px'));
      expect(op, n).toBeTruthy();
      expect(op!.align).toBe('right');
      expect(op!.x).toBe(eqs[0]!.x + 68);
    }
    const runsLabels = textOps.filter((o) => o.text === 'runs');
    expect(runsLabels).toHaveLength(4);
    expect(new Set(runsLabels.map((o) => o.x)).size).toBe(1);
    expect(runsLabels[0]!.x).toBe(eqs[0]!.x + 80);
    expect(runsLabels[0]!.align).toBe('left');
  });

  it('no content loss: every figure from the old strips survives', () => {
    for (const t of ['MAIDENS', 'BALLS', 'RUNS', 'DOT BALLS', 'DOT %', 'WIDES', 'NO BALLS', '33%', '5', '16', 'runs', 'GAZI', 'W1']) {
      expect(all).toContain(t);
    }
  });
});
