/**
 * Outer-gap standard guard (TAIMUR, 2026-12-06): the gap between the
 * phone's screen edge and the first content box's border must total
 * the international-standard 16px (Apple HIG / Material mobile
 * margin) at the 393px reference width — on EVERY surface.
 *
 * Two layer stacks produce that total:
 *  - Non-scoring pages: the shared Navigation content wrapper carries
 *    the full 16px horizontally at mobile base (`px-4 py-2 …`), and
 *    page roots must NOT stack their own horizontal padding on top.
 *  - Scoring page: the wrapper's scoring branch stays `p-1.5` (6px),
 *    so the `screen-x` token must evaluate to ~10px at 393px
 *    (6 + 10 = 16). The token stays fluid above 393px.
 *
 * This test pins the shared layers' arithmetic and the per-page
 * roots that previously double-padded, so the standard cannot
 * silently drift again.
 */
import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf-8');

/** Evaluate a `clamp(<rem>, <rem> + <vw>, <rem>)` length at a viewport width. */
function evalClamp(expr: string, vwPx: number): number {
  const m = expr.match(
    /clamp\(([0-9.]+)rem,\s*([0-9.]+)rem\s*\+\s*([0-9.]+)vw,\s*([0-9.]+)rem\)/
  );
  if (!m) throw new Error(`unrecognised clamp: ${expr}`);
  const floor = parseFloat(m[1]) * 16;
  const mid = parseFloat(m[2]) * 16 + (parseFloat(m[3]) * vwPx) / 100;
  const cap = parseFloat(m[4]) * 16;
  return Math.min(cap, Math.max(floor, mid));
}

describe('outer gap = 16px standard at 393px (TAIMUR, 2026-12-06)', () => {
  const config = fs.readFileSync(path.resolve(__dirname, '../../tailwind.config.js'), 'utf-8');
  const nav = read('components/layout/Navigation.tsx');

  it('screen-x token evaluates to ~10px at 393px', () => {
    const m = config.match(/'screen-x':\s*'([^']+)'/);
    expect(m).not.toBeNull();
    const at393 = evalClamp(m![1], 393);
    expect(at393).toBeGreaterThanOrEqual(9.5);
    expect(at393).toBeLessThanOrEqual(10.5);
  });

  it('scoring stack: wrapper p-1.5 (6px) + screen-x = 16 ± 0.5 at 393px', () => {
    expect(nav).toContain("'p-1.5 sm:p-2.5 md:p-3 lg:p-4 xl:p-5'");
    const m = config.match(/'screen-x':\s*'([^']+)'/);
    const total = 6 + evalClamp(m![1], 393);
    expect(total).toBeGreaterThanOrEqual(15.5);
    expect(total).toBeLessThanOrEqual(16.5);
  });

  it('non-scoring wrapper carries the full 16px horizontally at base', () => {
    expect(nav).toContain("'px-4 py-2 sm:p-3 md:p-4 lg:p-6 short:py-3 pb-safe'");
  });

  it('summary no longer stacks screen-x on top of the wrapper', () => {
    const summary = read('app/matches/summary/[matchId]/client.tsx');
    expect(summary).not.toContain('px-screen-x');
  });

  it('page roots that used to double-pad no longer carry horizontal padding', () => {
    const offenders: Array<[string, string]> = [
      ['app/players/page.tsx', 'pt-4 px-4 max-w-3xl'],
      ['app/players/[playerKey]/client.tsx', 'px-4 max-w-3xl'],
      ['app/live/[matchId]/client.tsx', 'max-w-xl px-4'],
      ['app/live/tournament/[key]/client.tsx', 'max-w-xl px-4'],
      ['app/matches/join/[matchId]/client.tsx', 'gap-4 px-4 py-12'],
      ['app/live/[matchId]/umpire/client.tsx', 'max-w-2xl flex-col px-5'],
      ['app/matches/center/[matchId]/client.tsx', 'mx-auto p-2.5 sm:p-6'],
      ['app/tournaments/[id]/client.tsx', 'pb-8 p-4 sm:p-6'],
      ['app/offline/page.tsx', 'min-h-[70vh] px-4'],
      ['app/error.tsx', 'justify-center px-4 py-12'],
      ['app/not-found.tsx', 'justify-center px-4 py-12'],
    ];
    for (const [rel, bad] of offenders) {
      expect(read(rel)).not.toContain(bad);
    }
  });
});
