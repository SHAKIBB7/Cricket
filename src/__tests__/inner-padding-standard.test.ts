/**
 * Inner-padding standard guard (TAIMUR, 2026-12-06): the app follows
 * the international spacing system (Material Design 3 / Apple HIG,
 * 4pt grid — every spacing value a multiple of 4px):
 *  - Card/box inner padding: 16px on normal pages, 12px (compact
 *    standard) on the dense scoring screen.
 *  - Gap between stacked cards 16px; small-element gaps 8px.
 *  - Table cells 12–16px horizontal, 8–12px vertical.
 *  - Buttons 16px horizontal, 10–12px vertical (the shared
 *    .btn-primary/.btn-secondary in globals.css already comply).
 *
 * This test pins the scoring cockpit's three key cards at the 12px
 * compact standard and scans the main surfaces so off-grid
 * (x.5-step) paddings/gaps cannot silently creep back onto card
 * containers or layout gaps. Controls (buttons, inputs, tab docks)
 * are governed by their own rules above and are excluded from the
 * card scan by their discriminators (hover:bg-, shadow-inset,
 * overflow-x-auto, input-field).
 */
import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf-8');

const SURFACES = [
  'app/page.tsx',
  'app/matches/history/page.tsx',
  'app/teams/page.tsx',
  'app/tournaments/page.tsx',
  'app/profile/page.tsx',
  'app/matches/summary/[matchId]/client.tsx',
  'app/matches/center/[matchId]/client.tsx',
  'app/live/[matchId]/client.tsx',
  'app/players/page.tsx',
  'app/players/[playerKey]/client.tsx',
  'app/tournaments/[id]/client.tsx',
  'app/matches/score/[matchId]/client.tsx',
  'components/scoring/ActiveBatsmenTable.tsx',
  'components/scoring/ActiveBowlerTable.tsx',
];

/** Unprefixed off-grid padding token, e.g. `p-1.5`, `px-2.5`, `py-3.5`
 *  (sm:/!/hover: variants are prefixed and intentionally not matched). */
const OFF_GRID_PAD = /(?:^|\s)(p|px|py|pt|pb|pl|pr)-(\d+\.5)(?=\s|$)/;
const OFF_GRID_GAP =
  /\b(gap|gap-x|gap-y|space-y|space-x)-(1\.5|2\.5|3\.5)\b/;
const CONTROL_SIGNALS = [
  'hover:bg-',
  'shadow-inset',
  'overflow-x-auto',
  'input-field',
  'active:scale-', // pressable chips/buttons (e.g. history filter chips)
];

function classStrings(src: string): string[] {
  const out: string[] = [];
  const re = /className=(?:"([^"]*)"|\{`([^`]*)`\})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) out.push(m[1] ?? m[2] ?? '');
  return out;
}

describe('inner padding = international 4pt-grid standard (TAIMUR, 2026-12-06)', () => {
  const score = read('app/matches/score/[matchId]/client.tsx');

  it('cockpit hero card is the 12px compact standard on mobile (was 10px)', () => {
    expect(score).toContain('border-emerald-500/25 p-3 sm:p-4');
    expect(score).not.toContain('border-emerald-500/25 p-2.5');
  });

  it('cockpit batsmen/bowler panel is 12px on mobile and desktop (was 6px / 10px)', () => {
    expect(score).toContain('p-3 sm:p-3 rounded-card space-y-1');
    expect(score).not.toContain('p-1.5 sm:p-2.5 rounded-card');
  });

  it('This Over card keeps its sanctioned 12px horizontal / 8px vertical base', () => {
    // gap-1 since the one-line layout (TAIMUR, 2026-12-06): the
    // tighter internal gap is what lets a full over fit the single
    // row without the strip scrolling.
    expect(score).toContain('rounded-xl gap-1 min-w-0 px-3 py-2 sm:px-3.5 sm:py-2.5');
  });

  it('cockpit table body cells sit on the grid: 8px vertical (was 6px)', () => {
    for (const rel of [
      'components/scoring/ActiveBatsmenTable.tsx',
      'components/scoring/ActiveBowlerTable.tsx',
    ]) {
      const src = read(rel);
      expect(src).toContain('py-2 sm:py-3 md:py-4');
      expect(src).not.toContain('py-1.5 sm:py-3');
      // cell patterns only — the bowler MAX-OV badge pill keeps px-1.5 (a control)
      expect(src).not.toContain('px-1.5 sm:');
    }
  });

  it('no off-grid gaps remain on the main surfaces', () => {
    for (const rel of SURFACES) {
      const src = read(rel);
      const bad = src.match(OFF_GRID_GAP);
      expect(bad, `${rel} contains off-grid gap ${bad?.[0]}`).toBeNull();
    }
  });

  it('no card container on the main surfaces carries off-grid padding', () => {
    for (const rel of SURFACES) {
      for (const cls of classStrings(read(rel))) {
        const isCard =
          cls.includes('floating-card') ||
          (cls.includes('bg-[var(--card)]') && cls.includes('border'));
        if (!isCard) continue;
        if (CONTROL_SIGNALS.some((s) => cls.includes(s))) continue;
        const bad = cls.match(OFF_GRID_PAD);
        expect(
          bad,
          `${rel}: card "${cls.slice(0, 90)}…" has off-grid padding ${bad?.[0]}`
        ).toBeNull();
      }
    }
  });

  it('normal-page hero cards use the 16px standard (Home + summary banners)', () => {
    const home = read('app/page.tsx');
    expect(home).not.toContain('floating-card shadow-elev1 p-3.5');
    const summary = read('app/matches/summary/[matchId]/client.tsx');
    expect(summary).not.toContain('rounded-2xl p-3.5');
    expect(summary).not.toContain('group p-2.5 sm:p-3');
  });
});
