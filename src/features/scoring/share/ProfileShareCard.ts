/**
 * Profile share card images (TAIMUR, 2026-11-10).
 *
 * Renders a player's full profile — batsman or bowler — to ONE
 * compact portrait PNG, drawn with the same pure-layout + thin
 * canvas-painter pattern as ScoreShareCard (the layout builders
 * are pure functions so the card content is unit-testable without
 * a canvas). The card is purpose-drawn rather than a screenshot:
 * the profile modals scroll, so no single screenshot could hold
 * every section.
 *
 * Palette mirrors the modals' fixed dark design: background
 * #090d16, panel #111827, soft panel #1e293b (slate-800),
 * hairline #334155, foreground #f8fafc, muted #94a3b8.
 */
import { downloadBlob } from '@/lib/download';
import { SHARE_CARD_COLORS } from './ScoreShareCard';
import { estTextWidth, truncateToWidth } from './textMeasure';

export { estTextWidth, truncateToWidth } from './textMeasure';

export const PROFILE_CARD_WIDTH = 1080;

const FONT = 'Inter, system-ui, -apple-system, sans-serif';
const C = {
  ...SHARE_CARD_COLORS,
  panelSoft: '#1e293b',
  hairline: '#334155',
  blue: '#60a5fa',
  blueDeep: '#2563eb',
  teal: '#2dd4bf',
  red: '#f87171',
  redDeep: '#dc2626',
  white70: 'rgba(248,250,252,0.7)',
  white85: 'rgba(248,250,252,0.85)',
};

export type CardOp =
  | { kind: 'panel'; x: number; y: number; w: number; h: number; fill: string; border?: string; radius: number; gradient?: [string, string]; glow?: string }
  | { kind: 'text'; x: number; y: number; text: string; font: string; color: string; align: CanvasTextAlign; baseline?: CanvasTextBaseline; tracking?: number }
  | { kind: 'circle'; cx: number; cy: number; r: number; fill: string; border: string; text: string; textColor: string; font: string; glow?: string; borderWidth?: number }
  | { kind: 'bar'; x: number; y: number; w: number; h: number; segments: { w: number; color: string }[] }
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; color: string; width?: number }
  | { kind: 'image'; src: string; x: number; y: number; w: number; h: number; radius?: number; fit: 'cover' | 'contain'; opacity?: number; anchor?: 'center' | 'top' }
  // Design-2 vector graphics (TAIMUR, 2026-12-15): sparkline /
  // wave polylines, gauge arcs and the bat-ball brand mark are
  // drawn, never raster assets — the card keeps exactly its two
  // existing illustrations.
  | { kind: 'polyline'; points: { x: number; y: number }[]; color: string; width: number; fillUnder?: string; opacity?: number }
  | { kind: 'arc'; cx: number; cy: number; r: number; start: number; end: number; color: string; width: number; gradient?: [string, string, string]; glow?: string }
  | { kind: 'batBall'; x: number; y: number; size: number };

export interface ProfileCardLayout {
  width: number;
  height: number;
  background: string;
  ops: CardOp[];
}

/**
 * E: NaN/Infinity sanitize for card inputs. A forged or legacy
 * record with NaN stats rendered literal "NaN" text and NaN
 * geometry (bars, polylines) on the shared image. Deep-walk a
 * clone: non-finite numbers -> 0, standalone NaN/Infinity
 * strings -> '0'. Design values (colours, gradients) untouched.
 */
export function sanitizeCardInput<T>(input: T): T {
  const walk = (value: unknown): unknown => {
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    if (typeof value === 'string') {
      return /^(NaN|-?Infinity)$/.test(value.trim()) ? '0' : value;
    }
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = walk(v);
      }
      return out;
    }
    return value;
  };
  return walk(input) as T;
}

const MARGIN = 36;
const PANEL_X = MARGIN;
const CONTENT_X = 84;
const CONTENT_W = PROFILE_CARD_WIDTH - CONTENT_X * 2; // 912
const PANEL_W = PROFILE_CARD_WIDTH - MARGIN * 2; // 1008

interface Ctx {
  ops: CardOp[];
  y: number;
}

function text(ctx: Ctx, x: number, y: number, value: string, font: string, color: string, align: CanvasTextAlign = 'left', tracking?: number, baseline: CanvasTextBaseline = 'alphabetic') {
  ctx.ops.push({ kind: 'text', x, y, text: value, font, color, align, baseline, tracking });
}

function panel(ctx: Ctx, x: number, y: number, w: number, h: number, fill: string, radius = 24, border?: string, gradient?: [string, string], glow?: string) {
  ctx.ops.push({ kind: 'panel', x, y, w, h, fill, border, radius, gradient, glow });
}

function hline(ctx: Ctx, x1: number, x2: number, y: number, color = C.hairline) {
  ctx.ops.push({ kind: 'line', x1, y1: y, x2, y2: y, color });
}

/** Brand + optional match-context header; advances ctx.y. */
function cardHeader(ctx: Ctx, context: string | undefined, brandIcon = false) {
  if (brandIcon) ctx.ops.push({ kind: 'batBall', x: CONTENT_X, y: 78, size: 38 });
  text(ctx, CONTENT_X + (brandIcon ? 52 : 0), 108, 'CRICKET SCORER PRO', `800 27px ${FONT}`, C.muted, 'left', 3);
  if (context) {
    let shown = context;
    if (estTextWidth(shown, 25, 600) > 470 && shown.includes(' • ')) {
      shown = shown.split(' • ')[0];
    }
    text(ctx, CONTENT_X + CONTENT_W, 108, truncateToWidth(shown, 25, 600, 470), `600 25px ${FONT}`, C.muted, 'right');
  }
  hline(ctx, CONTENT_X, CONTENT_X + CONTENT_W, 138);
  ctx.y = 138;
}

/** Player identity block: avatar tile, name, meta segments. */
function identity(
  ctx: Ctx,
  opts: {
    name: string;
    tileGradient: [string, string];
    image?: string;
    dotColor?: string;
    meta: { text: string; color: string; bold?: boolean }[];
    chip?: string;
    /** Design-2 hero score box: big figure + label pill + sub
     *  line (batsman: runs/RUNS/balls; bowler: wickets/WICKETS/
     *  overs). A fact stated beside the name (not-out, econ) is
     *  never repeated in the hero. */
    hero?: { bigText: string; pillText: string; subText: string; accent?: string; subColor?: string; gradient?: [string, string] };
    /** Render meta[1] (status) as a pill instead of plain text. */
    statusPill?: boolean;
    /** Crease marker chip beside the position chip (design 2:
     *  the meta row is hand + status pill only). */
    creaseChip?: { text: string; color: string };
  }
) {
  const top = ctx.y + 30;
  panel(ctx, CONTENT_X, top, 118, 118, opts.tileGradient[0], 28, undefined, opts.tileGradient);
  const initials = opts.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
  // With an illustration the tile mirrors the modal exactly — the
  // picture alone, no initials behind it (the line-art is
  // transparent, so initials would show through around the figure).
  if (!opts.image) {
    text(ctx, CONTENT_X + 59, top + 60, initials, `900 46px ${FONT}`, '#ffffff', 'center', undefined, 'middle');
  }
  if (opts.image) {
    // The modal's avatar tile carries an illustration (TAIMUR,
    // 2026-12-06: it was missing from the PNG because the card
    // renderer had no image op at all). Cover-fit, clipped to the
    // tile's rounded corners, exactly over the initials layer;
    // the crease dot below still draws on top.
    ctx.ops.push({ kind: 'image', src: opts.image, x: CONTENT_X, y: top, w: 118, h: 118, radius: 28, fit: 'cover', anchor: 'top' });
  }
  if (opts.dotColor) {
    ctx.ops.push({ kind: 'circle', cx: CONTENT_X + 108, cy: top + 108, r: 13, fill: opts.dotColor, border: C.background, text: '', textColor: '#fff', font: `900 1px ${FONT}` });
  }
  const nameX = CONTENT_X + 142;
  const heroW = opts.hero ? 308 : 0;
  const nameEdge = CONTENT_X + CONTENT_W - (opts.hero ? heroW + 24 : 0);
  // Bug Hunt 8 H1: reserve the position + crease chips in the
  // name budget — the name used to consume the full width and
  // the crease chip was silently dropped for normal names.
  const chipReserve =
    (opts.chip ? estTextWidth(opts.chip, 24, 800) + 24 + 16 : 0) +
    (opts.creaseChip ? estTextWidth(opts.creaseChip.text, 22, 800) + 28 + 10 : 0);
  const shownName = truncateToWidth(
    opts.name.toUpperCase(),
    56,
    800,
    Math.max(120, nameEdge - nameX - chipReserve),
  );
  text(ctx, nameX, top + 52, shownName, `800 56px ${FONT}`, C.foreground);
  // Position chip beside the name (the modal shows #{position}).
  if (opts.chip) {
    const chipX = nameX + estTextWidth(shownName, 56, 800) + 16;
    const chipW = estTextWidth(opts.chip, 24, 800) + 24;
    if (chipX + chipW <= nameEdge) {
      panel(ctx, chipX, top + 16, chipW, 40, C.panelSoft, 10, C.hairline);
      text(ctx, chipX + chipW / 2, top + 37, opts.chip, `800 24px ${FONT}`, '#cbd5e1', 'center', undefined, 'middle');
    }
  }
  if (opts.creaseChip) {
    const chipW0 = opts.chip ? estTextWidth(opts.chip, 24, 800) + 24 : 0;
    const cx0 = nameX + estTextWidth(shownName, 56, 800) + 16 + (chipW0 ? chipW0 + 10 : 0);
    const cw = estTextWidth(opts.creaseChip.text, 22, 800) + 28;
    if (cx0 + cw <= nameEdge) {
      panel(ctx, cx0, top + 16, cw, 40, 'rgba(16,185,129,0.14)', 10, 'rgba(52,211,153,0.5)');
      text(ctx, cx0 + cw / 2, top + 37, opts.creaseChip.text, `800 22px ${FONT}`, opts.creaseChip.color, 'center', undefined, 'middle');
    }
  }
  // Meta segments flow — budgeted: a segment that would cross the
  // content edge is truncated and ends the flow (audit 2026-11-10:
  // a long dismissal text ran ~75px past the panel edge).
  let mx = nameX;
  const metaY = top + 96;
  const metaEdge = nameEdge;
  let statusLine: { text: string; color: string } | undefined;
  for (let i = 0; i < opts.meta.length; i++) {
    const seg = opts.meta[i]!;
    if (opts.hero && i === 1 && !opts.statusPill && estTextWidth(seg.text, 25, 800) > 280) {
      // Long dismissal text gets its own full-width line under
      // the identity row instead of squeezing beside the hero.
      statusLine = { text: seg.text, color: seg.color };
      continue;
    }
    if (opts.statusPill && i === 1) {
      // Status pill (design 2): dot + label in a tinted capsule.
      // Bug Hunt 8 H2: never ellipsize the status — if the full
      // label cannot fit beside the hand, it wraps to its own
      // full-width line under the identity row instead.
      const label = seg.text;
      const pillW = estTextWidth(label, 24, 800) + 52;
      if (mx + pillW > metaEdge + 8) {
        statusLine = { text: seg.text, color: seg.color };
        continue;
      }
      if (mx + pillW <= metaEdge + 8) {
        panel(ctx, mx + 6, metaY - 27, pillW, 40, 'rgba(16,185,129,0.14)', 12, 'rgba(52,211,153,0.55)');
        ctx.ops.push({ kind: 'circle', cx: mx + 28, cy: metaY - 7, r: 6, fill: seg.color, border: seg.color, text: '', textColor: '#fff', font: `900 1px ${FONT}` });
        text(ctx, mx + 44, metaY - 7, label, `800 24px ${FONT}`, seg.color, 'left', undefined, 'middle');
        mx += pillW + 22;
        continue;
      }
    }
    if (i > 0) {
      text(ctx, mx + 6, metaY, '•', `600 25px ${FONT}`, C.muted);
      mx += estTextWidth('•', 25, 600) + 22;
    }
    const weight = seg.bold ? 800 : 600;
    const w = estTextWidth(seg.text, 25, weight);
    if (mx + w > metaEdge) {
      text(ctx, mx, metaY, truncateToWidth(seg.text, 25, weight, Math.max(40, metaEdge - mx)), `${weight} 25px ${FONT}`, seg.color);
      break;
    }
    text(ctx, mx, metaY, seg.text, `${weight} 25px ${FONT}`, seg.color);
    mx += w + 10;
  }
  if (opts.hero) {
    const hx = CONTENT_X + CONTENT_W - heroW;
    const accent = opts.hero.accent ?? '#2dd4bf';
    panel(ctx, hx, top, heroW, 118, 'rgba(13,84,74,0.35)', 24, accent, opts.hero.gradient ?? ['#0b3b3a', '#0a2e35'], `${accent}73`);
    text(ctx, hx + 28, top + 68, opts.hero.bigText, `900 62px ${FONT}`, '#ffffff');
    const bigW = estTextWidth(opts.hero.bigText, 62, 900);
    const pillX = hx + 28 + bigW + 14;
    const pillW = estTextWidth(opts.hero.pillText, 20, 800) + 26;
    if (pillX + pillW <= hx + heroW - 16) {
      panel(ctx, pillX, top + 26, pillW, 40, 'rgba(148,163,184,0.18)', 10, C.hairline);
      text(ctx, pillX + pillW / 2, top + 47, opts.hero.pillText, `800 20px ${FONT}`, '#cbd5e1', 'center', undefined, 'middle');
    }
    text(ctx, hx + 28, top + 102, opts.hero.subText, `700 25px ${FONT}`, opts.hero.subColor ?? '#a7f3d0', 'left', 1);
  }
  ctx.y = top + 118;
  if (statusLine) {
    text(ctx, CONTENT_X, ctx.y + 38, truncateToWidth(statusLine.text, 26, 700, CONTENT_W), `700 26px ${FONT}`, statusLine.color);
    ctx.y += 52;
  }
}

function sectionTitle(ctx: Ctx, title: string, right?: { text: string; color: string; font?: string }) {
  ctx.y += 34;
  text(ctx, CONTENT_X, ctx.y + 8, title, `800 27px ${FONT}`, C.foreground, 'left', 1);
  if (right) {
    text(ctx, CONTENT_X + CONTENT_W, ctx.y + 8, right.text, right.font ?? `800 27px ${FONT}`, right.color, 'right');
  }
  ctx.y += 8;
}

/** Ball-token colours, mirroring the modals' getBallCircleStyle. */
export function ballTokenColors(token: string): { fill: string; border: string; text: string } {
  const t = token.trim();
  if (t === '4') return { fill: '#059669', border: '#34d399', text: '#ffffff' };
  if (t === '6') return { fill: '#14b8a6', border: '#5eead4', text: '#ffffff' };
  if (t === 'W' || t === 'Out' || t.startsWith('W-')) return { fill: '#dc2626', border: '#f87171', text: '#ffffff' };
  if (t === '0') return { fill: '#1e293b', border: '#334155', text: '#94a3b8' };
  if (t.startsWith('Wd') || t.startsWith('Nb')) return { fill: 'rgba(217,119,6,0.30)', border: '#f59e0b', text: '#fcd34d' };
  if (t.startsWith('B') || t.startsWith('LB')) return { fill: 'rgba(30,58,138,0.35)', border: '#2563eb', text: '#93c5fd' };
  if (t.startsWith('Retire')) return { fill: '#dc2626', border: '#f87171', text: '#ffffff' };
  return { fill: '#334155', border: '#475569', text: '#f1f5f9' };
}

export interface BatsmanCardInput {
  avatarImage?: string;
  name: string;
  hand: string;
  status: string;
  statusColor: string;
  crease?: { text: string; color: string };
  position?: number;
  context?: string;
  intent: string;
  intentDescription: string;
  intentGradient: [string, string];
  runs: number;
  balls: number;
  strikeRate: string;
  fours: number;
  sixes: number;
  boundaryRuns: number;
  boundaryPct: number;
  runningRuns: number;
  runningPct: number;
  dotBalls: number;
  dotPct: string;
  scoringBalls: number;
  scoringPct: string;
  shotControl: string;
  maxDotStreak: number;
  encounters: { bowler: string; runs: number; balls: number; econ: string; sr: string }[];
  ballLog: string[];
}

/** Runs a delivery token added to the team total (H9):
 * 'Nb4' 5, 'Nb+2' 3, 'Wd+2' 3, 'Wd' 1, '2+W' 2, 'B2'/'LB1'
 * face value, 'W'/'0' 0, plain digits face value. */
export function ballTokenRuns(token: string): number {
  const t = token.trim();
  if (!t) return 0;
  const plus = t.split('+');
  if (plus.length > 1) {
    return plus.reduce((sum, part) => sum + ballTokenRuns(part), 0);
  }
  if (/^Nb\d+$/.test(t)) return 1 + parseInt(t.slice(2), 10);
  if (/^Wd\d+$/.test(t)) return parseInt(t.slice(2), 10);
  if (t === 'Nb' || t === 'Wd') return 1;
  const n = parseInt(t.replace(/^(?:LB|B)/, ''), 10);
  return Number.isFinite(n) ? n : 0;
}

export function buildBatsmanCardLayout(rawInput: BatsmanCardInput): ProfileCardLayout {
  const input = sanitizeCardInput(rawInput);
  if (!Array.isArray(input.encounters)) input.encounters = [];
  if (!Array.isArray(input.ballLog)) input.ballLog = [];
  const ctx: Ctx = { ops: [], y: 0 };
  cardHeader(ctx, input.context, true);
  const meta: { text: string; color: string; bold?: boolean }[] = [
    { text: input.hand, color: '#cbd5e1' },
    { text: input.status, color: input.statusColor, bold: true },
  ];
  // Crease marker rides as a chip beside the name (design 2).
  identity(ctx, {
    name: input.name,
    image: input.avatarImage,
    tileGradient: ['#059669', '#0d9488'],
    // The modal's at-crease badge is emerald for BOTH crease
    // positions (it only pulses for the striker).
    dotColor: input.crease ? '#34d399' : undefined,
    meta,
    chip: input.position ? `#${input.position}` : undefined,
    statusPill: /not out|yet to bat|retired hurt/i.test(input.status),
    creaseChip: input.crease,
    hero: {
      bigText: `${input.runs}${/not out|retired hurt/i.test(input.status) && input.balls > 0 ? '*' : ''}`,
      pillText: 'RUNS',
      subText: `${input.balls} BALLS`,
    },
  });

  // Batting intent banner — only with evidence (audit 2026-11-10:
  // a yet-to-bat player has no intent and no shot control).
  if (input.balls > 0) {
  const bTop = ctx.y + 26;
  panel(ctx, CONTENT_X, bTop, CONTENT_W, 138, input.intentGradient[0], 24, 'rgba(251,146,60,0.65)', input.intentGradient);
  // Subtle wave-line graphics sweeping behind the illustration
  // (design 2) — drawn polylines, clipped by the banner budget.
  for (let wv = 0; wv < 7; wv++) {
    const pts: { x: number; y: number }[] = [];
    for (let i = 0; i <= 24; i++) {
      const fx = i / 24;
      pts.push({
        x: CONTENT_X + CONTENT_W * 0.52 + fx * CONTENT_W * 0.46,
        // Bug Hunt 8 H4: wave lines stay inside the banner.
        y: Math.max(
          bTop + 10,
          Math.min(
            bTop + 128,
            bTop + 118 - fx * fx * 92 + wv * 4 - Math.sin(fx * Math.PI) * 8,
          ),
        ),
      });
    }
    ctx.ops.push({ kind: 'polyline', points: pts, color: 'rgba(255,237,213,0.35)', width: 1.4, opacity: 0.5 });
  }
  // The modal banner carries the batting-intent illustration on
  // its right (TAIMUR, 2026-12-06: missing from the PNG). The
  // description budget below stays clear of its box.
  ctx.ops.push({ kind: 'image', src: '/assets/illustrations/batting_intent.png', x: CONTENT_X + CONTENT_W - 130, y: bTop + 11, w: 116, h: 116, fit: 'contain' });
  text(ctx, CONTENT_X + 24, bTop + 44, 'BATTING INTENT', `800 22px ${FONT}`, C.white70, 'left', 2);
  text(ctx, CONTENT_X + 24, bTop + 92, input.intent.toUpperCase(), `900 42px ${FONT}`, '#ffffff');
  text(ctx, CONTENT_X + 24, bTop + 124, truncateToWidth(input.intentDescription, 24, 500, CONTENT_W - 170), `500 24px ${FONT}`, C.white85);
  ctx.y = bTop + 138;
  }

  // Primary stat cards (design 2): balls + sparkline, strike
  // rate + gauge, boundaries combined. Runs live in the hero box.
  {
    const cTop = ctx.y + 26;
    const cH = 150;
    const gap = 20;
    const cardW = (PANEL_W - gap * 2) / 3;
    const card = (i: number) => {
      const x = PANEL_X + i * (cardW + gap);
      panel(ctx, x, cTop, cardW, cH, '#182236', 24, C.border);
      return x;
    };
    // Balls faced + cumulative-runs sparkline
    const bx = card(0);
    text(ctx, bx + 28, cTop + 44, 'BALLS FACED', `700 22px ${FONT}`, C.muted, 'left', 1);
    text(ctx, bx + 28, cTop + 104, String(input.balls), `900 52px ${FONT}`, C.foreground);
    {
      const sx = bx + cardW - 132;
      const sy = cTop + 52;
      const sw = 104;
      const sh = 52;
      // Bug Hunt 8 H9: parse compound tokens (Nb4 = 5 incl. the
      // penalty, Wd+2 = 3, 2+W = 2, byes) — parseInt read Nb4
      // as 0. Origin point included so the line starts at 0.
      const tokenRuns = input.ballLog.map(ballTokenRuns);
      const cum: number[] = [0];
      tokenRuns.reduce((a, b) => { const v = a + b; cum.push(v); return v; }, 0);
      // Bug Hunt 8 H5: zero runs = flat line, never rising.
      const series = cum.length >= 2 ? cum : [0, 0];
      const maxV = Math.max(1, ...series);
      const pts = series.map((v, i) => ({
        x: sx + (sw * i) / Math.max(1, series.length - 1),
        y: sy + sh - (sh * v) / maxV,
      }));
      ctx.ops.push({ kind: 'polyline', points: pts, color: '#2dd4bf', width: 3.5, fillUnder: 'rgba(45,212,191,0.18)' });
      // trend arrow (H5: not at zero)
      if (input.runs > 0) {
        text(ctx, bx + cardW - 28, cTop + cH - 18, '↗', `900 26px ${FONT}`, '#34d399', 'right');
      }
      ctx.ops.push({ kind: 'line', x1: bx + 28, y1: cTop + cH - 24, x2: bx + cardW - 64, y2: cTop + cH - 24, color: C.hairline });
    }
    // Strike rate + gauge
    const gx = card(1);
    text(ctx, gx + 28, cTop + 44, 'STRIKE RATE', `700 22px ${FONT}`, C.muted, 'left', 1);
    text(ctx, gx + 28, cTop + 104, input.strikeRate, `900 52px ${FONT}`, C.foreground);
    {
      const sr = parseFloat(input.strikeRate) || 0;
      const frac = Math.max(0, Math.min(1, sr / 300));
      const cxg = gx + cardW - 76;
      const cyg = cTop + 104;
      const r = 46;
      ctx.ops.push({ kind: 'arc', cx: cxg, cy: cyg, r, start: Math.PI, end: Math.PI * 2, color: '#334155', width: 11 });
      if (frac > 0) {
        ctx.ops.push({ kind: 'arc', cx: cxg, cy: cyg, r, start: Math.PI, end: Math.PI + Math.PI * frac, color: '#38bdf8', width: 11 });
      }
      const ang = Math.PI + Math.PI * frac;
      ctx.ops.push({ kind: 'line', x1: cxg, y1: cyg, x2: cxg + Math.cos(ang) * (r - 14), y2: cyg + Math.sin(ang) * (r - 14), color: '#e2e8f0' });
      ctx.ops.push({ kind: 'circle', cx: cxg, cy: cyg, r: 6, fill: '#e2e8f0', border: '#e2e8f0', text: '', textColor: '#fff', font: `900 1px ${FONT}` });
      if (sr > 0) {
        text(ctx, gx + cardW - 28, cTop + cH - 18, '↗', `900 26px ${FONT}`, '#fb923c', 'right');
      }
      ctx.ops.push({ kind: 'line', x1: gx + 28, y1: cTop + cH - 24, x2: gx + cardW - 64, y2: cTop + cH - 24, color: C.hairline });
    }
    // Boundaries combined card
    const fx2 = card(2);
    const half = cardW / 2;
    ctx.ops.push({ kind: 'line', x1: fx2 + half, y1: cTop + 24, x2: fx2 + half, y2: cTop + cH - 24, color: C.hairline });
    text(ctx, fx2 + half / 2, cTop + 44, '4s', `700 24px ${FONT}`, C.muted, 'center');
    text(ctx, fx2 + half + half / 2, cTop + 44, '6s', `700 24px ${FONT}`, C.muted, 'center');
    text(ctx, fx2 + half / 2, cTop + 104, String(input.fours), `900 52px ${FONT}`, C.foreground, 'center');
    text(ctx, fx2 + half + half / 2, cTop + 104, String(input.sixes), `900 52px ${FONT}`, C.foreground, 'center');
    text(ctx, fx2 + half / 2, cTop + 136, `${input.fours * 4} runs`, `500 22px ${FONT}`, C.muted, 'center');
    text(ctx, fx2 + half + half / 2, cTop + 136, `${input.sixes * 6} runs`, `500 22px ${FONT}`, C.muted, 'center');
    ctx.y = cTop + cH;
  }

  // Run production
  sectionTitle(ctx, 'RUN PRODUCTION SOURCES');
  {
    const pillText = `${input.runs} Total Runs`;
    const pillW = estTextWidth(pillText, 23, 600) + 36;
    panel(ctx, CONTENT_X + CONTENT_W - pillW, ctx.y - 30, pillW, 42, C.panelSoft, 12, C.hairline);
    text(ctx, CONTENT_X + CONTENT_W - pillW / 2, ctx.y - 9, pillText, `600 23px ${FONT}`, '#cbd5e1', 'center', undefined, 'middle');
  }
  const barY = ctx.y + 16;
  const bPct = Math.max(0, Math.min(100, input.boundaryPct));
  ctx.ops.push({
    kind: 'bar',
    x: PANEL_X,
    y: barY,
    w: PANEL_W,
    h: 26,
    // Bug Hunt 8 H5: at 0 runs the bar is empty track, not a
    // 100% blue "running" bar.
    segments:
      input.runs <= 0
        ? [{ w: PANEL_W, color: '#334155' }]
        : [
            { w: (PANEL_W * bPct) / 100, color: '#14b8a6' },
            { w: PANEL_W - (PANEL_W * bPct) / 100, color: '#2563eb' },
          ],
  });
  const legY = barY + 58;
  ctx.ops.push({ kind: 'circle', cx: CONTENT_X + 10, cy: legY - 8, r: 8, fill: '#10b981', border: '#10b981', text: '', textColor: '#fff', font: `900 1px ${FONT}` });
  text(ctx, CONTENT_X + 30, legY, `Boundaries: ${input.boundaryRuns}r (${Math.round(input.boundaryPct)}%)`, `600 24px ${FONT}`, '#cbd5e1');
  const runningText = `Running: ${input.runningRuns}r (${Math.round(input.runningPct)}%)`;
  ctx.ops.push({ kind: 'circle', cx: CONTENT_X + CONTENT_W - estTextWidth(runningText, 24, 600) - 28, cy: legY - 8, r: 8, fill: '#2563eb', border: '#2563eb', text: '', textColor: '#fff', font: `900 1px ${FONT}` });
  text(ctx, CONTENT_X + CONTENT_W, legY, runningText, `600 24px ${FONT}`, '#cbd5e1', 'right');
  ctx.y = legY;

  // Dot ball & shot control strip — same evidence gate as the banner.
  if (input.balls > 0) {
  sectionTitle(ctx, 'DOT BALL & SHOT CONTROL');
  {
    const cells = [
      { label: 'DOT BALLS', value: String(input.dotBalls), sub: `${input.dotPct}% of balls` },
      { label: 'SCORING BALLS', value: String(input.scoringBalls), sub: `${input.scoringPct}% score rate` },
      { label: 'SHOT CONTROL', value: `${input.shotControl}%`, sub: 'non-dot ratio' },
      { label: 'MAX DOT STREAK', value: String(input.maxDotStreak), sub: 'balls in a row' },
    ];
    const dTop2 = ctx.y + 22;
    const gap = 18;
    const cw = (PANEL_W - gap * 3) / 4;
    cells.forEach((cell, i) => {
      const x = PANEL_X + i * (cw + gap);
      panel(ctx, x, dTop2, cw, 148, '#182236', 24, C.border);
      text(ctx, x + cw / 2, dTop2 + 44, cell.label, `700 20px ${FONT}`, C.muted, 'center');
      text(ctx, x + cw / 2, dTop2 + 100, cell.value, `900 48px ${FONT}`, C.foreground, 'center');
      text(ctx, x + cw / 2, dTop2 + 132, cell.sub, `500 21px ${FONT}`, C.muted, 'center');
    });
    ctx.y = dTop2 + 148;
  }
  }

  // Encounter vs bowlers
  if (input.encounters.length > 0) {
    sectionTitle(ctx, 'ENCOUNTER VS BOWLERS', { text: 'Sorted by runs scored', color: C.muted, font: `500 23px ${FONT}` });
    const tTop = ctx.y + 14;
    const rowH = 56;
    const headH = 48;
    const h = headH + rowH * input.encounters.length;
    panel(ctx, PANEL_X, tTop, PANEL_W, h, '#182236', 24, C.border);
    const fracs = [4, 2, 2, 2, 2];
    const colX: number[] = [];
    {
      let acc = PANEL_X;
      const tot = fracs.reduce((a, b) => a + b, 0);
      for (const f of fracs) {
        colX.push(acc);
        acc += (PANEL_W * f) / tot;
      }
      colX.push(acc);
    }
    const headY = tTop + 32;
    text(ctx, colX[0] + 24, headY, 'BOWLER', `700 21px ${FONT}`, C.muted);
    text(ctx, (colX[1] + colX[2]) / 2, headY, 'RUNS', `700 21px ${FONT}`, C.muted, 'center');
    text(ctx, (colX[2] + colX[3]) / 2, headY, 'BALLS', `700 21px ${FONT}`, C.muted, 'center');
    text(ctx, (colX[3] + colX[4]) / 2, headY, 'ECON', `700 21px ${FONT}`, C.muted, 'center');
    text(ctx, colX[5] - 24, headY, 'STRIKE RATE', `700 21px ${FONT}`, C.muted, 'right');
    hline(ctx, PANEL_X + 24, PANEL_X + PANEL_W - 24, tTop + headH);
    input.encounters.forEach((row, i) => {
      const ry = tTop + headH + rowH * i + 38;
      text(ctx, colX[0] + 24, ry, truncateToWidth(row.bowler, 26, 700, colX[1] - colX[0] - 36), `700 26px ${FONT}`, C.foreground);
      text(ctx, (colX[1] + colX[2]) / 2, ry, String(row.runs), `900 27px ${FONT}`, '#34d399', 'center');
      text(ctx, (colX[2] + colX[3]) / 2, ry, String(row.balls), `600 26px ${FONT}`, '#cbd5e1', 'center');
      text(ctx, (colX[3] + colX[4]) / 2, ry, row.econ, `600 26px ${FONT}`, '#e2e8f0', 'center');
      text(ctx, colX[5] - 24, ry, row.sr, `800 26px ${FONT}`, '#2dd4bf', 'right');
      if (i < input.encounters.length - 1) {
        hline(ctx, PANEL_X + 24, PANEL_X + PANEL_W - 24, tTop + headH + rowH * (i + 1), 'rgba(51,65,85,0.55)');
      }
    });
    ctx.y = tTop + h;
  }

  // Deliveries faced
  if (input.ballLog.length > 0) {
    sectionTitle(ctx, `DELIVERIES FACED (${input.ballLog.length})`, { text: 'Chronological', color: C.muted, font: `500 23px ${FONT}` });
    const dTop = ctx.y + 14;
    const perRow = 14;
    const rows = Math.ceil(input.ballLog.length / perRow);
    const h = rows * 62 + 28;
    panel(ctx, PANEL_X, dTop, PANEL_W, h, '#182236', 24, C.border);
    input.ballLog.forEach((token, i) => {
      const row = Math.floor(i / perRow);
      const col = i % perRow;
      const cx = PANEL_X + 52 + col * 66;
      const cy = dTop + 45 + row * 62;
      const colors = ballTokenColors(token);
      ctx.ops.push({
        kind: 'circle',
        cx,
        cy,
        r: 25,
        fill: colors.fill,
        border: colors.border,
        text: token === '0' ? '0' : token,
        textColor: colors.text,
        font: `${token.length > 2 ? '700 16px' : '700 21px'} ${FONT}`,
        glow: token === '4' ? 'rgba(52,211,153,0.8)' : token === '6' ? 'rgba(45,212,191,0.85)' : undefined,
      });
    });
    ctx.y = dTop + h;
  }

  return finishLayout(ctx);
}

function finishLayout(ctx: Ctx): ProfileCardLayout {
  const fY = ctx.y + 44;
  hline(ctx, CONTENT_X, CONTENT_X + CONTENT_W, fY - 26);
  text(ctx, PROFILE_CARD_WIDTH / 2, fY + 8, 'Generated with Cricket Scorer Pro', `500 23px ${FONT}`, C.muted, 'center');
  const height = fY + 62;
  return {
    width: PROFILE_CARD_WIDTH,
    height,
    background: C.background,
    ops: [
      { kind: 'panel', x: PANEL_X, y: MARGIN, w: PANEL_W, h: height - MARGIN * 2, fill: C.panel, border: C.border, radius: 28 },
      ...ctx.ops,
    ],
  };
}

export interface BowlerCardOver {
  label: string;
  isOngoing: boolean;
  log: string[];
  runs: number;
  wickets: { player: string; detail: string }[];
}

export interface BowlerCardInput {
  name: string;
  context?: string;
  oversText: string;
  econText: string;
  econColor: string;
  isCurrentlyBowling: boolean;
  ballsBowled: number;
  maidens: number;
  runs: number;
  wickets: number;
  dotBalls: number;
  dotPct: string;
  wides: number;
  noBalls: number;
  overs: BowlerCardOver[];
  wicketsTaken: { player: string; detail: string }[];
}

export function buildBowlerCardLayout(rawInput: BowlerCardInput): ProfileCardLayout {
  const input = sanitizeCardInput(rawInput);
  if (!Array.isArray(input.overs)) input.overs = [];
  if (!Array.isArray(input.wicketsTaken)) input.wicketsTaken = [];
  for (const ov of input.overs) {
    if (!Array.isArray(ov.log)) ov.log = [];
    if (!Array.isArray(ov.wickets)) ov.wickets = [];
  }
  const ctx: Ctx = { ops: [], y: 0 };
  cardHeader(ctx, input.context, true);
  // Econ value lives ONCE, inside the speedometer dial below
  // (TAIMUR, 2026-12-15) — the identity line carries no second
  // copy of the number; overs live in the hero sub-line.
  const meta: { text: string; color: string; bold?: boolean }[] = [
    { text: 'Bowler', color: C.muted },
  ];
  if (input.isCurrentlyBowling) meta.push({ text: 'CURRENT BOWLER', color: C.blue, bold: true });
  identity(ctx, {
    name: input.name,
    tileGradient: ['#2563eb', '#4f46e5'],
    dotColor: input.isCurrentlyBowling ? '#3b82f6' : undefined,
    meta,
    hero: {
      bigText: String(input.wickets),
      pillText: input.wickets === 1 ? 'WICKET' : 'WICKETS',
      subText: `${input.oversText} OVERS`,
      accent: '#f87171',
      subColor: '#fecaca',
      gradient: ['#3b0a12', '#2e0a10'],
    },
  });

  // Primary stat cards — same grid as batting design 2
  // (26 gap from identity, 150 tall, 20 gutters): economy +
  // gauge, runs conceded + cumulative sparkline, maidens/balls.
  {
    const cTop = ctx.y + 26;
    const cH = 150;
    const gap = 20;
    const cardW = (PANEL_W - gap * 2) / 3;
    const card = (i: number) => {
      const x = PANEL_X + i * (cardW + gap);
      panel(ctx, x, cTop, cardW, cH, '#182236', 24, C.border);
      return x;
    };
    // Economy meter B "minimal luxury" (TAIMUR's pick,
    // 2026-12-15): one thin track, gradient progress arc to
    // the rate, dot marker instead of a needle, big value
    // centred inside — its only appearance on the card.
    // Mockup: proactivity/economy-meter-premium-2026-12-15.
    const ex = card(0);
    text(ctx, ex + 28, cTop + 38, 'ECONOMY', `700 22px ${FONT}`, C.muted, 'left', 1);
    text(ctx, ex + cardW - 28, cTop + 38, 'per over', `600 20px ${FONT}`, C.muted, 'right');
    {
      const econ = parseFloat(input.econText) || 0;
      const frac = Math.max(0, Math.min(1, econ / 20));
      const cxg = ex + cardW / 2;
      const cyg = cTop + 112;
      const r = 78;
      // Thin track (stroke 5), full 0-20 semicircle.
      ctx.ops.push({
        kind: 'arc', cx: cxg, cy: cyg, r,
        start: Math.PI, end: Math.PI * 2,
        color: 'rgba(148,175,214,0.16)', width: 5,
      });
      // Gradient progress arc to the value, soft glow.
      if (frac > 0 && input.ballsBowled > 0) {
        ctx.ops.push({
          kind: 'arc', cx: cxg, cy: cyg, r,
          start: Math.PI, end: Math.PI + Math.PI * frac,
          color: '#f5b544', width: 5,
          gradient: ['#10b981', '#f5b544', '#fb7185'],
          glow: 'rgba(251,113,133,0.45)',
        });
      }
      // Only the 0 / 20 end labels, inside the track ends.
      text(ctx, cxg - r - 16, cyg + 6, '0', `600 17px ${FONT}`, C.muted, 'center');
      text(ctx, cxg + r + 16, cyg + 6, '20', `600 17px ${FONT}`, C.muted, 'center');
      // Dot marker on the arc at the rate: halo + white dot
      // with rose ring (mockup r11 halo / r6 dot, ring 3).
      if (input.ballsBowled > 0) {
        const ang = Math.PI + Math.PI * frac;
        const dx = cxg + Math.cos(ang) * r;
        const dy = cyg + Math.sin(ang) * r;
        ctx.ops.push({ kind: 'circle', cx: dx, cy: dy, r: 11, fill: 'rgba(251,113,133,0.22)', border: 'rgba(251,113,133,0.22)', text: '', textColor: '#fff', font: `900 1px ${FONT}` });
        ctx.ops.push({ kind: 'circle', cx: dx, cy: dy, r: 6, fill: '#ffffff', border: '#fb7185', borderWidth: 3, text: '', textColor: '#fff', font: `900 1px ${FONT}` });
      }
      // Value 44px centred inside, RUNS / OVER below it.
      // Bug Hunt 8 H5/H7: 0 balls is not a perfect 0.00 econ
      // (show —, muted), and the number colour follows the
      // zones (green <8, amber <12, red ≥12).
      if (input.ballsBowled <= 0) {
        text(ctx, cxg, cyg + 2, '—', `800 44px ${FONT}`, C.muted, 'center');
      } else {
        const zoneColor = econ < 8 ? '#34d399' : econ < 12 ? '#fbbf24' : '#f87171';
        text(ctx, cxg, cyg + 2, input.econText, `800 44px ${FONT}`, zoneColor, 'center');
      }
      text(ctx, cxg, cyg + 26, 'RUNS / OVER', `600 15px ${FONT}`, C.muted, 'center', 2);
    }
    // Runs conceded + cumulative-per-over sparkline
    const rx = card(1);
    text(ctx, rx + 28, cTop + 44, 'RUNS', `700 22px ${FONT}`, C.muted, 'left', 1);
    text(ctx, rx + 28, cTop + 104, String(input.runs), `900 52px ${FONT}`, C.foreground);
    {
      const sx = rx + cardW - 132;
      const sy = cTop + 52;
      const sw = 104;
      const sh = 52;
      // Origin included; zero runs stays flat (H5/H9). Per-over
      // runs use the same definition as the row totals/card.
      const cum: number[] = [0];
      input.overs.reduce((a, ov) => { const v = a + ov.runs; cum.push(v); return v; }, 0);
      const series = cum.length >= 2 ? cum : [0, 0];
      const maxV = Math.max(1, ...series);
      const pts = series.map((v, i) => ({
        x: sx + (sw * i) / Math.max(1, series.length - 1),
        y: sy + sh - (sh * v) / maxV,
      }));
      ctx.ops.push({ kind: 'polyline', points: pts, color: '#f87171', width: 3.5, fillUnder: 'rgba(248,113,113,0.16)' });
      ctx.ops.push({ kind: 'line', x1: rx + 28, y1: cTop + cH - 24, x2: rx + cardW - 64, y2: cTop + cH - 24, color: C.hairline });
    }
    // Maidens / balls combined card (mirrors 4s/6s)
    const mx2 = card(2);
    const half = cardW / 2;
    ctx.ops.push({ kind: 'line', x1: mx2 + half, y1: cTop + 24, x2: mx2 + half, y2: cTop + cH - 24, color: C.hairline });
    text(ctx, mx2 + half / 2, cTop + 44, 'MAIDENS', `700 22px ${FONT}`, C.muted, 'center');
    text(ctx, mx2 + half + half / 2, cTop + 44, 'BALLS', `700 22px ${FONT}`, C.muted, 'center');
    text(ctx, mx2 + half / 2, cTop + 104, String(input.maidens), `900 52px ${FONT}`, C.foreground, 'center');
    text(ctx, mx2 + half + half / 2, cTop + 104, String(input.ballsBowled), `900 52px ${FONT}`, C.foreground, 'center');
    text(ctx, mx2 + half / 2, cTop + 136, 'clean overs', `500 22px ${FONT}`, C.muted, 'center');
    text(ctx, mx2 + half + half / 2, cTop + 136, 'deliveries', `500 22px ${FONT}`, C.muted, 'center');
    ctx.y = cTop + cH;
  }

  // Control & extras — four separate cards, same grid as the
  // batting dot-ball cards (section title, 22 gap, 148 tall).
  if (input.overs.length > 0 || input.ballsBowled === 0) {
    sectionTitle(ctx, 'CONTROL & EXTRAS');
    const cells = [
      { label: 'DOT BALLS', value: String(input.dotBalls), sub: `${input.dotPct}% of balls` },
      { label: 'DOT %', value: `${input.dotPct}%`, sub: 'dot ratio' },
      { label: 'WIDES', value: String(input.wides), sub: 'extras' },
      { label: 'NO BALLS', value: String(input.noBalls), sub: 'extras' },
    ];
    const dTop2 = ctx.y + 22;
    const gap = 18;
    const cw = (PANEL_W - gap * 3) / 4;
    cells.forEach((cell, i) => {
      const x = PANEL_X + i * (cw + gap);
      panel(ctx, x, dTop2, cw, 148, '#182236', 24, C.border);
      text(ctx, x + cw / 2, dTop2 + 44, cell.label, `700 20px ${FONT}`, C.muted, 'center');
      text(ctx, x + cw / 2, dTop2 + 100, cell.value, `900 48px ${FONT}`, C.foreground, 'center');
      text(ctx, x + cw / 2, dTop2 + 132, cell.sub, `500 21px ${FONT}`, C.muted, 'center');
    });
    ctx.y = dTop2 + 148;
  }

  // Over-by-over equation rows
  if (input.overs.length > 0) {
    // Same section-title rhythm as batting; econ value lives
    // inside the dial, so the right side carries the
    // chronological note instead of repeating it.
    sectionTitle(ctx, `OVER-BY-OVER DELIVERIES (${input.overs.length})`, { text: 'Chronological', color: C.muted, font: `500 23px ${FONT}` });

    // Measure total panel height first. Geometry is per-row: the
    // divider and the circles start AFTER the label chip (and the
    // LIVE pill on the ongoing row) — a fixed divider used to
    // strike through the pill (audit 2026-11-10).
    // Fixed columns for every row (batting-grid sequence): label
    // chip column, divider, ball chips, right-aligned total.
    // The ongoing row's LIVE pill sits inside the label column,
    // so the divider never moves between rows.
    const CIRCLE_R = 24;
    const CIRCLE_STEP = 58;
    const LABEL_COL_W = 228;
    const DIVIDER_X = CONTENT_X + LABEL_COL_W;
    const CIRCLES_X0 = DIVIDER_X + 26;
    const TOTAL_RESERVE = 196;
    const perRow = Math.max(3, Math.floor((CONTENT_X + CONTENT_W - TOTAL_RESERVE - CIRCLES_X0 - CIRCLE_R * 2) / CIRCLE_STEP) + 1);
    const rowGeom = input.overs.map(() => ({ dividerX: DIVIDER_X, circlesX: CIRCLES_X0, perRow }));
    const rowHeights = input.overs.map((ov) => {
      const circleRows = Math.max(1, Math.ceil(ov.log.length / perRow));
      return 22 + circleRows * 60 + ov.wickets.length * 38 + 10;
    });
    const totalH = rowHeights.reduce((a, b) => a + b, 0) + 16;
    const oTop = ctx.y + 14;
    panel(ctx, PANEL_X, oTop, PANEL_W, totalH, '#182236', 24, C.border);

    let ry = oTop + 8;
    input.overs.forEach((ov, oi) => {
      const geom = rowGeom[oi]!;
      const CIRCLES_X = geom.circlesX;
      const perRowMax = geom.perRow;
      const rowH = rowHeights[oi];
      const firstLineCy = ry + 22 + 30;
      // Label chip
      const chipText = ov.label;
      const chipW = ov.isOngoing ? 108 : 128;
      panel(ctx, CONTENT_X, firstLineCy - 20, chipW, 40, ov.isOngoing ? 'rgba(37,99,235,0.25)' : C.panelSoft, 10, ov.isOngoing ? '#2563eb' : C.hairline);
      text(ctx, CONTENT_X + chipW / 2, firstLineCy, chipText, `800 22px ${FONT}`, ov.isOngoing ? '#93c5fd' : '#e2e8f0', 'center', undefined, 'middle');
      let afterChip = CONTENT_X + chipW + 10;
      if (ov.isOngoing) {
        const liveW = estTextWidth('LIVE', 20, 800) + 44;
        panel(ctx, afterChip, firstLineCy - 18, liveW, 36, '#dc2626', 999);
        ctx.ops.push({ kind: 'circle', cx: afterChip + 15, cy: firstLineCy, r: 5, fill: '#ffffff', border: '#ffffff', text: '', textColor: '#fff', font: `900 1px ${FONT}` });
        text(ctx, afterChip + 26, firstLineCy, 'LIVE', `800 20px ${FONT}`, '#ffffff', 'left', undefined, 'middle');
      }
      // Divider
      ctx.ops.push({ kind: 'line', x1: geom.dividerX, y1: firstLineCy - 14, x2: geom.dividerX, y2: firstLineCy + 14, color: '#475569' });
      // Circles (wrap if needed)
      ov.log.forEach((token, i) => {
        const row = Math.floor(i / perRowMax);
        const col = i % perRowMax;
        const cx = CIRCLES_X + CIRCLE_R + col * CIRCLE_STEP;
        const cy = firstLineCy + row * 60;
        const colors = ballTokenColors(token);
        ctx.ops.push({
          kind: 'circle',
          cx,
          cy,
          r: CIRCLE_R,
          fill: colors.fill,
          border: colors.border,
          text: token,
          textColor: colors.text,
          font: `${token.length > 2 ? '700 15px' : '700 20px'} ${FONT}`,
          glow: token === '4' ? 'rgba(52,211,153,0.8)' : token === '6' ? 'rgba(45,212,191,0.85)' : token === 'W' ? 'rgba(248,113,113,0.8)' : undefined,
        });
      });
      // Total — fixed column (TAIMUR, 2026-12-15): the '=' sits
      // at one x for every row, the number is right-aligned in a
      // fixed-width slot (tabular column), and 'runs' starts at
      // one x — single- and double-digit totals align vertically
      // instead of the whole "= N runs" string shifting left as
      // the digit count grows.
      const EQ_X = CONTENT_X + CONTENT_W - 156;
      const NUM_RIGHT_X = CONTENT_X + CONTENT_W - 88;
      const RUNS_X = CONTENT_X + CONTENT_W - 76;
      text(ctx, EQ_X, firstLineCy, '=', `700 27px ${FONT}`, C.muted, 'left', undefined, 'middle');
      if (ov.runs === 0 && !ov.isOngoing) {
        text(ctx, CONTENT_X + CONTENT_W, firstLineCy, 'MAIDEN', `900 27px ${FONT}`, '#34d399', 'right', undefined, 'middle');
      } else {
        text(ctx, NUM_RIGHT_X, firstLineCy, String(ov.runs), `900 27px ${FONT}`, C.foreground, 'right', undefined, 'middle');
        text(ctx, RUNS_X, firstLineCy, 'runs', `900 27px ${FONT}`, C.foreground, 'left', undefined, 'middle');
      }
      // Wicket rows
      let wy = ry + 22 + Math.max(1, Math.ceil(ov.log.length / perRowMax)) * 60;
      for (const w of ov.wickets) {
        ctx.ops.push({ kind: 'circle', cx: CIRCLES_X + 12, cy: wy + 12, r: 11, fill: '#dc2626', border: '#f87171', text: 'W', textColor: '#ffffff', font: `900 13px ${FONT}` });
        const shownPlayer = truncateToWidth(w.player, 23, 700, 380);
        text(ctx, CIRCLES_X + 32, wy + 21, shownPlayer, `700 23px ${FONT}`, C.foreground);
        // E: detail gets only the width the player left over.
        const detailX = CIRCLES_X + 32 + estTextWidth(shownPlayer, 23, 700) + 24;
        const detailBudget = Math.max(0, CONTENT_X + CONTENT_W - detailX);
        if (detailBudget > 30) {
          text(ctx, detailX, wy + 21, truncateToWidth(`(${w.detail})`, 22, 500, detailBudget), `500 22px ${FONT}`, C.muted);
        }
        wy += 38;
      }
      ry += rowH;
      if (oi < input.overs.length - 1) {
        hline(ctx, PANEL_X + 24, PANEL_X + PANEL_W - 24, ry, 'rgba(51,65,85,0.55)');
      }
    });
    ctx.y = oTop + totalH;
  }

  // Wickets taken
  if (input.wicketsTaken.length > 0) {
    sectionTitle(ctx, `WICKETS TAKEN IN MATCH (${input.wicketsTaken.length})`);
    const wTop = ctx.y + 14;
    const rowH = 62;
    const h = rowH * input.wicketsTaken.length + 16;
    panel(ctx, PANEL_X, wTop, PANEL_W, h, '#182236', 24, C.border);
    input.wicketsTaken.forEach((w, i) => {
      const cy = wTop + 8 + rowH * i + rowH / 2;
      const tag = `W${i + 1}`;
      const tagW = 72;
      panel(ctx, CONTENT_X, cy - 18, tagW, 36, 'rgba(220,38,38,0.18)', 9, 'rgba(248,113,113,0.4)');
      text(ctx, CONTENT_X + tagW / 2, cy, tag, `800 21px ${FONT}`, '#fca5a5', 'center', undefined, 'middle');
      // E: detail truncated to a reserved budget; player gets
      // what remains — neither crosses the content box.
      const shownDetail = truncateToWidth(w.detail, 25, 600, 320);
      const playerBudget = Math.max(
        80,
        CONTENT_W - tagW - 22 - estTextWidth(shownDetail, 25, 600) - 24,
      );
      text(ctx, CONTENT_X + tagW + 22, cy, truncateToWidth(w.player, 26, 700, playerBudget), `700 26px ${FONT}`, C.foreground, 'left', undefined, 'middle');
      text(ctx, CONTENT_X + CONTENT_W, cy, shownDetail, `600 25px ${FONT}`, '#cbd5e1', 'right', undefined, 'middle');
      if (i < input.wicketsTaken.length - 1) {
        hline(ctx, PANEL_X + 24, PANEL_X + PANEL_W - 24, wTop + 8 + rowH * (i + 1), 'rgba(51,65,85,0.55)');
      }
    });
    ctx.y = wTop + h;
  }

  return finishLayout(ctx);
}

/** Thin canvas painter over a ProfileCardLayout. */
type LoadedCardImage = ImageBitmap | HTMLImageElement;

async function loadCardImage(src: string): Promise<LoadedCardImage | null> {
  try {
    const res = await fetch(src);
    if (!res.ok) return null;
    const blob = await res.blob();
    if (typeof createImageBitmap === 'function') {
      return await createImageBitmap(blob);
    }
    return await new Promise<LoadedCardImage>((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('image load failed'));
      };
      img.src = url;
    });
  } catch {
    return null;
  }
}

export async function generateProfileCardImage(layout: ProfileCardLayout): Promise<Blob> {
  const imageSrcs = [...new Set(layout.ops.filter((o) => o.kind === 'image').map((o) => o.src))];
  const loadedImages = new Map<string, LoadedCardImage>();
  await Promise.all(
    imageSrcs.map(async (src) => {
      const img = await loadCardImage(src);
      if (img) loadedImages.set(src, img);
    })
  );
  const canvas = document.createElement('canvas');
  canvas.width = layout.width;
  canvas.height = layout.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D is not available in this browser.');
  }
  ctx.fillStyle = layout.background;
  ctx.fillRect(0, 0, layout.width, layout.height);

  const rounded = (x: number, y: number, w: number, h: number, r: number) => {
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, r);
    else ctx.rect(x, y, w, h);
  };

  for (const op of layout.ops) {
    if (op.kind === 'panel') {
      ctx.save();
      if (op.glow) {
        ctx.shadowColor = op.glow;
        ctx.shadowBlur = 26;
      }
      rounded(op.x, op.y, op.w, op.h, op.radius);
      if (op.gradient) {
        const g = ctx.createLinearGradient(op.x, op.y, op.x + op.w, op.y);
        g.addColorStop(0, op.gradient[0]);
        g.addColorStop(1, op.gradient[1]);
        ctx.fillStyle = g;
      } else {
        ctx.fillStyle = op.fill;
      }
      ctx.fill();
      if (op.border) {
        ctx.strokeStyle = op.border;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();
    } else if (op.kind === 'text') {
      ctx.font = op.font;
      ctx.fillStyle = op.color;
      ctx.textAlign = op.align;
      ctx.textBaseline = op.baseline ?? 'alphabetic';
      const anyCtx = ctx as unknown as { letterSpacing?: string };
      if (typeof anyCtx.letterSpacing === 'string' || 'letterSpacing' in ctx) {
        try {
          anyCtx.letterSpacing = op.tracking ? `${op.tracking}px` : '0px';
        } catch {
          /* older engines: ignore */
        }
      }
      ctx.fillText(op.text, op.x, op.y);
    } else if (op.kind === 'circle') {
      ctx.save();
      if (op.glow) {
        ctx.shadowColor = op.glow;
        ctx.shadowBlur = 18;
      }
      ctx.beginPath();
      ctx.arc(op.cx, op.cy, op.r, 0, Math.PI * 2);
      ctx.fillStyle = op.fill;
      ctx.fill();
      ctx.restore();
      ctx.beginPath();
      ctx.arc(op.cx, op.cy, op.r, 0, Math.PI * 2);
      ctx.strokeStyle = op.border;
      ctx.lineWidth = op.borderWidth ?? 2;
      ctx.stroke();
      if (op.text) {
        const anyCtx2 = ctx as unknown as { letterSpacing?: string };
        try {
          anyCtx2.letterSpacing = '0px';
        } catch {
          /* older engines: ignore */
        }
        ctx.font = op.font;
        ctx.fillStyle = op.textColor;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(op.text, op.cx, op.cy + 1);
      }
    } else if (op.kind === 'bar') {
      ctx.save();
      rounded(op.x, op.y, op.w, op.h, op.h / 2);
      ctx.clip();
      let bx = op.x;
      for (const seg of op.segments) {
        ctx.fillStyle = seg.color;
        ctx.fillRect(bx, op.y, seg.w, op.h);
        bx += seg.w;
      }
      ctx.restore();
    } else if (op.kind === 'line') {
      ctx.beginPath();
      ctx.moveTo(op.x1, op.y1);
      ctx.lineTo(op.x2, op.y2);
      ctx.strokeStyle = op.color;
      ctx.lineWidth = op.width ?? 1.5;
      ctx.lineCap = 'round';
      ctx.stroke();
    } else if (op.kind === 'polyline') {
      if (op.points.length >= 2) {
        ctx.save();
        if (op.opacity !== undefined) ctx.globalAlpha = op.opacity;
        if (op.fillUnder) {
          const baseY = Math.max(...op.points.map((pt) => pt.y)) + 6;
          ctx.beginPath();
          ctx.moveTo(op.points[0]!.x, baseY);
          for (const pt of op.points) ctx.lineTo(pt.x, pt.y);
          ctx.lineTo(op.points[op.points.length - 1]!.x, baseY);
          ctx.closePath();
          ctx.fillStyle = op.fillUnder;
          ctx.fill();
        }
        ctx.beginPath();
        ctx.moveTo(op.points[0]!.x, op.points[0]!.y);
        for (const pt of op.points.slice(1)) ctx.lineTo(pt.x, pt.y);
        ctx.strokeStyle = op.color;
        ctx.lineWidth = op.width;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.stroke();
        ctx.restore();
      }
    } else if (op.kind === 'arc') {
      ctx.save();
      if (op.glow) {
        ctx.shadowColor = op.glow;
        ctx.shadowBlur = 12;
      }
      ctx.beginPath();
      ctx.arc(op.cx, op.cy, op.r, op.start, op.end);
      if (op.gradient) {
        const grad = ctx.createLinearGradient(op.cx - op.r, op.cy, op.cx + op.r, op.cy);
        grad.addColorStop(0, op.gradient[0]);
        grad.addColorStop(0.55, op.gradient[1]);
        grad.addColorStop(1, op.gradient[2]);
        ctx.strokeStyle = grad;
      } else {
        ctx.strokeStyle = op.color;
      }
      ctx.lineWidth = op.width;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();
    } else if (op.kind === 'batBall') {
      // Vector bat + ball brand mark (design 2 header).
      ctx.save();
      ctx.translate(op.x + op.size / 2, op.y + op.size / 2);
      const u = op.size / 38;
      ctx.rotate(-0.7);
      ctx.fillStyle = '#d6a35c';
      rounded(-4 * u, -17 * u, 9 * u, 30 * u, 4 * u);
      ctx.fill();
      ctx.fillStyle = '#8a5a2b';
      rounded(-2.5 * u, 10 * u, 6 * u, 9 * u, 3 * u);
      ctx.fill();
      ctx.restore();
      ctx.save();
      ctx.beginPath();
      ctx.arc(op.x + 9, op.y + 9, 8, 0, Math.PI * 2);
      ctx.fillStyle = '#e11d48';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(op.x + 9, op.y + 9, 5.5, 0.6, 2.4);
      ctx.stroke();
      // tiny bar-chart ticks under the bat, as in the reference
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(op.x + 20, op.y + 28, 4, 8);
      ctx.fillRect(op.x + 26, op.y + 24, 4, 12);
      ctx.fillRect(op.x + 32, op.y + 20, 4, 16);
      ctx.restore();
    } else if (op.kind === 'image') {
      const img = loadedImages.get(op.src);
      if (img) {
        const iw = 'naturalWidth' in img ? img.naturalWidth : img.width;
        const ih = 'naturalHeight' in img ? img.naturalHeight : img.height;
        if (iw > 0 && ih > 0) {
          const scale = op.fit === 'cover' ? Math.max(op.w / iw, op.h / ih) : Math.min(op.w / iw, op.h / ih);
          const dw = iw * scale;
          const dh = ih * scale;
          ctx.save();
          if (op.opacity !== undefined) ctx.globalAlpha = op.opacity;
          if (op.radius) {
            rounded(op.x, op.y, op.w, op.h, op.radius);
            ctx.clip();
          }
          const dy = op.anchor === 'top' ? op.y : op.y + (op.h - dh) / 2;
          ctx.drawImage(img, op.x + (op.w - dw) / 2, dy, dw, dh);
          ctx.restore();
        }
      }
    }
  }

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Could not render the profile image.'));
    }, 'image/png');
  });
}

export function profileCardFilename(kind: 'batsman' | 'bowler', name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'player';
  return `${slug}-${kind}-profile.png`;
}

export function downloadProfileCardImage(blob: Blob, kind: 'batsman' | 'bowler', name: string): void {
  void downloadBlob(blob, profileCardFilename(kind, name));
}

/**
 * Share the profile card through the Web Share API with a file
 * payload where supported; otherwise fall back to a PNG download.
 * Never throws (mirrors shareScoreCardImage).
 */
export async function shareProfileCardImage(
  kind: 'batsman' | 'bowler',
  input: BatsmanCardInput | BowlerCardInput
): Promise<'shared' | 'downloaded' | 'failed'> {
  let blob: Blob;
  try {
    const layout = kind === 'batsman' ? buildBatsmanCardLayout(input as BatsmanCardInput) : buildBowlerCardLayout(input as BowlerCardInput);
    blob = await generateProfileCardImage(layout);
  } catch {
    return 'failed';
  }

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      const file = new File([blob], profileCardFilename(kind, input.name), { type: 'image/png' });
      const shareData: ShareData = { files: [file], title: `${input.name} — ${kind === 'batsman' ? 'Batting' : 'Bowling'} Profile` };
      if (typeof navigator.canShare !== 'function' || navigator.canShare(shareData)) {
        await navigator.share(shareData);
        return 'shared';
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return 'shared';
    }
  }

  try {
    downloadProfileCardImage(blob, kind, input.name);
    return 'downloaded';
  } catch {
    return 'failed';
  }
}
