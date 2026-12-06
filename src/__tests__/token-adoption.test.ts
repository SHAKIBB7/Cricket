/**
 * Token-adoption guard (Phase 17 follow-up sweep).
 *
 * Shared components must express semantic surface/text/border/primary
 * roles through the CSS-var design tokens in globals.css — the only way
 * all themes (light / dark) stay correct. The literal
 * Tailwind pairs below were swept out; this test keeps them out.
 *
 * Exemptions (whole-file, deliberate designs — see TOKEN_ADOPTION_REPORT.md):
 * - BatsmanProfileModal / BowlerProfileModal: fixed dark "broadcast"
 *   stat modals, slate-900 based in every theme by design.
 *
 * NOT banned (intentional literal palette, also documented in the report):
 * backdrop scrims (bg-slate-950/70), glass nav (bg-white/75), on-gradient
 * white tints, alpha tints (bg-slate-50/70 — Tailwind cannot alpha a CSS
 * var without color-mix), brand icon chips and status palette colors.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const COMPONENTS_DIR = path.join(process.cwd(), 'src', 'components');

const EXEMPT_FILES = new Set([
  'modals/BatsmanProfileModal.tsx',
  'modals/BowlerProfileModal.tsx',
]);

const BANNED_PATTERNS = [
  'text-slate-900 dark:text-slate-100',
  'text-slate-900 dark:text-white',
  'text-slate-600 dark:text-slate-400',
  'text-slate-500 dark:text-slate-400',
  'text-slate-400 dark:text-slate-500',
  'text-slate-700 dark:text-slate-300',
  'text-slate-700 dark:text-slate-200',
  'border-slate-200 dark:border-slate-800',
  'border-slate-200/80 dark:border-slate-800',
  'border-slate-200/90 dark:border-slate-800',
  'border-slate-100 dark:border-slate-800/60',
  'border-slate-300 dark:border-slate-700',
  'bg-white dark:bg-slate-900',
  'bg-slate-100 dark:bg-slate-800',
  'bg-slate-200 dark:bg-slate-800',
  'bg-emerald-600 text-white',
  'bg-emerald-600 hover:bg-emerald-500',
];

function listTsx(dir: string, base: string): Array<{ rel: string; full: string }> {
  const out: Array<{ rel: string; full: string }> = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.join(base, entry.name);
    if (entry.isDirectory()) out.push(...listTsx(full, rel));
    else if (entry.name.endsWith('.tsx')) out.push({ rel, full });
  }
  return out;
}

describe('token adoption in shared components', () => {
  const files = listTsx(COMPONENTS_DIR, '');

  it('finds the shared component tree', () => {
    expect(files.length).toBeGreaterThan(30);
  });

  it('no swept literal color pairs remain outside the exempt files', () => {
    const violations: string[] = [];
    for (const { rel, full } of files) {
      if (EXEMPT_FILES.has(rel)) continue;
      const src = fs.readFileSync(full, 'utf8');
      for (const pattern of BANNED_PATTERNS) {
        if (src.includes(pattern)) violations.push(`${rel}: ${pattern}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('semantic tokens are actually in use across shared components', () => {
    let tokenFiles = 0;
    for (const { full } of files) {
      if (fs.readFileSync(full, 'utf8').includes('var(--')) tokenFiles++;
    }
    expect(tokenFiles).toBeGreaterThanOrEqual(10);
  });
});

describe('token adoption in app pages (Phase 18 Batch 2)', () => {
  const appFiles = listTsx(path.join(process.cwd(), 'src', 'app'), 'app');

  // The exact neutral pairs swept out of the pages. What legitimately
  // remains in src/app is a documented keep-set, none of which uses
  // these pairs: amber accent pairings (text-slate-950 on amber),
  // scrims (bg-slate-950/70), fixed-dark hero wells/dropdowns, the
  // Google brand button (white bg/text kept; its border was swept),
  // and a neutral status dot (bg-slate-400).
  const PAGE_BANNED_PATTERNS = [
    'text-slate-600 dark:text-slate-400',
    'text-slate-700 dark:text-slate-300',
    'text-slate-700 dark:text-slate-200',
    'bg-slate-100 dark:bg-slate-800',
    'border-slate-200 dark:border-slate-700',
    'border-slate-300 dark:border-slate-700',
  ];

  it('no swept literal color pairs remain in app pages', () => {
    const violations: string[] = [];
    for (const { rel, full } of appFiles) {
      const src = fs.readFileSync(full, 'utf8');
      for (const pattern of PAGE_BANNED_PATTERNS) {
        if (src.includes(pattern)) violations.push(`${rel}: ${pattern}`);
      }
    }
    expect(violations).toEqual([]);
  });
});

/**
 * Adoption pass guard (2026-12-05).
 *
 * Component/page/feature sources must size type and radius from the
 * tailwind.config scales and take colours from the design tokens
 * (globals.css vars / config channel colors) or, for JS/SVG value
 * contexts, from src/lib/theme/palette-constants.ts.
 *
 * Allowlists (documented in ADOPTION_PASS_REPORT.md):
 * - FONT_ALLOWLIST: sizes with no scale step within 1px at the mobile
 *   reference width — sub-scale micro-labels (8/8.5px), between-step
 *   values (17/20px), and the bespoke umpire/live big-type numerals
 *   (23/24/26/31/88px; the semantic score tokens bundle weight/leading
 *   changes, so they are not pure size snaps for those surfaces).
 *   Plus 12px: TAIMUR-specified 12px for the This Over header on the
 *   mobile scoring surface, 2026-12-06 (xs ≈10px is too small and
 *   sm ≈14px too big for that section header, and TAIMUR asked for
 *   the header at exactly 12px). The ball chips briefly shared the
 *   12px, then moved to 8px the same day as a TAIMUR experiment
 *   ("make it 8px and see how it looks"); the header remains 12px.
 *   The sanctioned 12px uses and the sanctioned 8px uses (the two
 *   scoreboard micro-labels + the two mirrored OverBallButton chip
 *   copies) are each pinned by a dedicated test below.
 * - RADIUS_ALLOWLIST: radii between the sparse radius steps (the
 *   config scale jumps 16 -> 24 -> pill; hero/sheet/chip radii of
 *   10/14/18/20/22/26/28/30/32px have no step within 1px).
 * - Pure white/black hexes (#fff/#ffffff/#000/#000000) are fixed
 *   neutrals (SVG artwork strokes, on-danger label).
 * - Numeric rgb/rgba literals are allowed only for the scrim/tint
 *   channels white (255,255,255), black (0,0,0) and slate-900
 *   (15,23,42) — the documented scrim / on-gradient tint keep-set —
 *   and inside shadow-[...] arbitrary values (glow/elevation tints).
 *
 * Whole-file exemptions (deliberate fixed designs / non-UI sources):
 * - modals/BatsmanProfileModal + BowlerProfileModal (as above).
 * - app/layout.tsx: the pre-hydration bootstrap inlines token values
 *   before globals.css can load — it is a token copy, kept in sync by
 *   color-contrast-wcag.test.ts.
 * - app/global-error.tsx: standalone crisis page; renders when the
 *   app shell itself has failed, so it carries a self-contained palette.
 * - app/live/[matchId]/opengraph-image.tsx and features/scoring/pdf +
 *   features/scoring/share: generated-media renderers (share images,
 *   print documents) whose palettes belong to the generated artifact.
 */
describe('adoption pass: arbitrary sizes and colour literals stay out', () => {
  const SRC = process.cwd();
  const SCAN_ROOTS: Array<[string, string]> = [
    ['components', path.join(SRC, 'src', 'components')],
    ['app', path.join(SRC, 'src', 'app')],
    ['features', path.join(SRC, 'src', 'features')],
  ];
  const EXEMPT_FILES = new Set([
    'components/modals/BatsmanProfileModal.tsx',
    'components/modals/BowlerProfileModal.tsx',
    'app/layout.tsx',
    'app/global-error.tsx',
    'app/live/[matchId]/opengraph-image.tsx',
  ]);
  const EXEMPT_PREFIXES = ['features/scoring/pdf/', 'features/scoring/share/'];
  const FONT_ALLOWLIST = new Set(['8px', '8.5px', '12px', '17px', '20px', '23px', '24px', '26px', '31px', '88px']);
  const RADIUS_ALLOWLIST = new Set(['10px', '14px', '18px', '20px', '22px', '26px', '28px', '30px', '32px']);
  const NEUTRAL_HEXES = new Set(['#fff', '#ffffff', '#000', '#000000']);
  const KEEP_CHANNELS = new Set(['255,255,255', '0,0,0', '15,23,42']);

  function listSources(dir: string, base: string): Array<{ rel: string; full: string }> {
    const out: Array<{ rel: string; full: string }> = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.join(base, entry.name);
      if (entry.isDirectory()) out.push(...listSources(full, rel));
      else if (entry.name.endsWith('.tsx') || entry.name.endsWith('.ts')) out.push({ rel, full });
    }
    return out;
  }

  const files = SCAN_ROOTS.flatMap(([base, dir]) => listSources(dir, base)).filter(
    ({ rel }) => !EXEMPT_FILES.has(rel) && !EXEMPT_PREFIXES.some((p) => rel.startsWith(p)),
  );

  it('finds the source tree to guard', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it('no arbitrary font sizes outside the allowlist', () => {
    const violations: string[] = [];
    for (const { rel, full } of files) {
      const src = fs.readFileSync(full, 'utf8');
      for (const m of src.matchAll(/text-\[(\d+(?:\.\d+)?px)\]/g)) {
        if (!FONT_ALLOWLIST.has(m[1])) violations.push(`${rel}: text-[${m[1]}]`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('no arbitrary radii outside the allowlist', () => {
    const violations: string[] = [];
    for (const { rel, full } of files) {
      const src = fs.readFileSync(full, 'utf8');
      for (const m of src.matchAll(/rounded(?:-(?:t|b|l|r|tl|tr|bl|br|s|e))?-\[(\d+(?:\.\d+)?px)\]/g)) {
        if (!RADIUS_ALLOWLIST.has(m[1])) violations.push(`${rel}: rounded-[${m[1]}]`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('no colour literals outside tokens / palette-constants', () => {
    const violations: string[] = [];
    for (const { rel, full } of files) {
      const raw = fs.readFileSync(full, 'utf8');
      // Glow/elevation shadow tints are a documented keep-set.
      const src = raw.replace(/shadow-\[[^\]]*\]/g, '');
      for (const m of src.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) {
        if (!NEUTRAL_HEXES.has(m[0].toLowerCase())) violations.push(`${rel}: hex ${m[0]}`);
      }
      for (const m of src.matchAll(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/g)) {
        const channels = `${m[1]},${m[2]},${m[3]}`;
        if (!KEEP_CHANNELS.has(channels)) violations.push(`${rel}: rgb literal ${channels}`);
      }
      for (const m of src.matchAll(/hsla?\(\s*\d/g)) {
        violations.push(`${rel}: hsl literal ${m[0]}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('12px is used only by the This Over header (TAIMUR spec, 2026-12-06)', () => {
    // The 12px allowlist entry exists solely for the This Over header
    // in the score client (title + Undo/Swap labels). The ball chips
    // briefly shared the 12px, then moved to 8px the same day as a
    // TAIMUR experiment (pinned separately below); the header remains
    // 12px. Any other file reaching for text-[12px] must use the
    // type scale instead.
    const offenders: string[] = [];
    let clientUses = 0;
    let chipUses = 0;
    for (const { rel, full } of files) {
      const src = fs.readFileSync(full, 'utf8');
      const count = (src.match(/text-\[12px\]/g) ?? []).length;
      if (rel === 'app/matches/score/[matchId]/client.tsx') clientUses = count;
      else if (rel === 'components/scoring/OverBallButton.tsx') chipUses = count;
      else if (count > 0) offenders.push(`${rel}: ${count}x text-[12px]`);
    }
    expect(offenders).toEqual([]);
    // Score client: title + Undo + Swap labels = exactly 3 sanctioned
    // uses. Shared OverBallButton: its chips are 8px now — exactly 0.
    expect(clientUses).toBe(3);
    expect(chipUses).toBe(0);
  });

  it('8px stays confined to micro-labels + the chip experiment (TAIMUR, 2026-12-06)', () => {
    // The 8px allowlist entry covers exactly two documented uses:
    // (a) the scoreboard micro-labels — one span each in the score
    //     client and in IntegratedScoreboard (pre-existing), and
    // (b) TAIMUR's experiment of 2026-12-06: the This Over ball chips
    //     at 8px — the two mobile-branch size classes in each of the
    //     two mirrored OverBallButton copies (the shared component
    //     and the score client's local memoised copy, which is the
    //     one production renders). The This Over header remains 12px
    //     (see the pin above). Any other file reaching for text-[8px]
    //     must use the type scale instead.
    const EXPECTED: Record<string, number> = {
      'app/matches/score/[matchId]/client.tsx': 3,
      'components/scoring/OverBallButton.tsx': 2,
      'components/scoring/IntegratedScoreboard.tsx': 1,
    };
    const seen: Record<string, number> = {};
    const offenders: string[] = [];
    for (const { rel, full } of files) {
      const src = fs.readFileSync(full, 'utf8');
      const count = (src.match(/text-\[8px\]/g) ?? []).length;
      if (count === 0) continue;
      if (rel in EXPECTED) seen[rel] = count;
      else offenders.push(`${rel}: ${count}x text-[8px]`);
    }
    expect(offenders).toEqual([]);
    // Score client: 1 pre-existing micro-label + 2 chip classes in the
    // local mirror = exactly 3. Shared OverBallButton: 2 chip classes.
    // IntegratedScoreboard: 1 pre-existing micro-label. Exact counts —
    // a sanctioned file drifting from its count fails here just as an
    // unsanctioned file does.
    expect(seen).toEqual(EXPECTED);
  });
});
