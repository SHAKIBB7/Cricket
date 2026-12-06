/**
 * TAIMUR (2026-12-06) — two scoring-screen interaction upgrades:
 *
 *  A. Integrated Dynamic Background Progress: the INNINGS PROGRESS
 *     section no longer has a separate progress bar underneath — the
 *     whole panel background fills green left → right with the
 *     innings percentage (MatchProgressBar renders an absolutely
 *     positioned fill layer that anchors to the panel, the nearest
 *     positioned ancestor).
 *
 *  B. Keypad press celebration: run-tiered animation for the scoring
 *     buttons — duration / dip / glow grow from 0 (min) to 6 (max,
 *     a longer double-pulse celebration), driven by direct DOM writes
 *     so rapid consecutive scoring is never blocked.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  KEYPAD_TIERS,
  KEYPAD_CELEBRATE_CLASS,
  KEYPAD_CELEBRATE_SIX_CLASS,
  triggerKeypadCelebration,
  clearKeypadCelebration,
} from '@/components/scoring/keypadCelebration';

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('A — MatchProgressBar integrated background progress', () => {
  const src = read('src/components/scoring/MatchProgressBar.tsx');

  it('no longer renders the separate track bar', () => {
    expect(src).not.toContain('motion-progress-track');
    expect(src).not.toContain('Progress Track');
  });

  it('renders a full-panel background fill layer anchored to the panel', () => {
    expect(src).toContain('absolute inset-0 overflow-hidden rounded-2xl');
    expect(src).toContain('from-emerald-600/55 via-emerald-500/45 to-emerald-400/55');
    // the fill width is the innings percentage, spring-animated
    expect(src).toContain('animate={{ width: `${percentage}%` }}');
  });

  it('keeps the root static so the fill anchors to the panel, not the component', () => {
    // The root div carries the progressbar semantics and must NOT be
    // positioned (relative/absolute) — otherwise the fill would stop
    // at the component box instead of covering the whole panel.
    expect(src).toContain('role="progressbar"');
    expect(src).toContain('aria-valuenow={Math.round(percentage)}');
    expect(src).not.toMatch(/className=\{`w-full flex flex-col gap-1\.5 select-none[^`]*relative/);
  });

  it('keeps the stat row above the fill', () => {
    expect(src).toContain('relative z-10 flex items-center justify-between');
  });
});

describe('C — TargetProgressBar integrated background progress (2nd innings chase)', () => {
  const src = read('src/components/scoring/TargetProgressBar.tsx');

  it('no longer renders the separate track bar', () => {
    expect(src).not.toContain('motion-progress-track');
    expect(src).not.toContain('Progress Track');
  });

  it('renders the same full-panel background fill layer as the 1st innings', () => {
    expect(src).toContain('absolute inset-0 overflow-hidden rounded-2xl');
    expect(src).toContain('animate={{\n            width: `${percentage}%`,');
    expect(src).toContain('relative z-10 flex items-center justify-between');
  });

  it('carries the progressbar semantics on the (static) root', () => {
    expect(src).toContain('role="progressbar"');
    expect(src).toContain('aria-valuenow={Math.round(percentage)}');
  });

  it('keeps the chase colour tiers on the background fill', () => {
    expect(src).toContain('from-blue-500/55');
    expect(src).toContain('from-teal-500/55');
    expect(src).toContain('from-emerald-500/55');
    expect(src).toContain('from-emerald-400/60');
  });
});

describe('D — This Over card is one compact line (TAIMUR, 2026-12-06)', () => {
  const client = read('src/app/matches/score/[matchId]/client.tsx');
  const start = client.indexOf('3. OVER DELIVERIES TIMELINE STRIP');
  const block = client.slice(start, client.indexOf('Over Complete Alert', start));

  it('the card is a single flex row, not a column stack', () => {
    expect(block).toContain('flex items-center shrink-0 rounded-xl gap-1 min-w-0 px-3 py-2');
    expect(block).not.toContain('flex flex-col shrink-0 rounded-xl');
    expect(block).not.toContain('justify-between');
  });

  it('orders label → chips → Undo/Swap on the one line', () => {
    const label = block.indexOf("t('score_over', 'Over')");
    const chips = block.indexOf('mobile-over-scroll-container');
    const undo = block.indexOf('handleUndo');
    const swap = block.indexOf('handleSwapStrike');
    expect(label).toBeGreaterThan(-1);
    expect(chips).toBeGreaterThan(label);
    expect(undo).toBeGreaterThan(chips);
    expect(swap).toBeGreaterThan(undo);
  });
});

describe('B — keypad celebration tiers', () => {
  const order = [0, 1, 2, 3, 4, 6];

  it('duration strictly increases with the run value (0 min → 6 max)', () => {
    for (let i = 1; i < order.length; i++) {
      expect(KEYPAD_TIERS[order[i]].durationMs).toBeGreaterThan(KEYPAD_TIERS[order[i - 1]].durationMs);
    }
    expect(KEYPAD_TIERS[0].durationMs).toBe(180);
    expect(KEYPAD_TIERS[6].durationMs).toBe(680);
  });

  it('press dip deepens (scale shrinks) as runs grow', () => {
    for (let i = 1; i < order.length; i++) {
      expect(KEYPAD_TIERS[order[i]].dip).toBeLessThan(KEYPAD_TIERS[order[i - 1]].dip);
    }
  });

  it('only the SIX uses the long celebration keyframe', () => {
    expect(KEYPAD_TIERS[6].celebration).toBe(true);
    for (const r of [0, 1, 2, 3, 4]) expect(KEYPAD_TIERS[r].celebration).toBe(false);
  });

  it('trigger writes the tier vars and restarts the class (rapid-tap safe)', () => {
    const classes = new Set<string>();
    const styleVars = new Map<string, string>();
    const el = {
      classList: {
        add: (...cs: string[]) => cs.forEach((c) => classes.add(c)),
        remove: (...cs: string[]) => cs.forEach((c) => classes.delete(c)),
      },
      style: { setProperty: (k: string, v: string) => styleVars.set(k, v) },
      offsetWidth: 100,
    } as unknown as HTMLElement;

    triggerKeypadCelebration(el, 4);
    expect(styleVars.get('--kp-duration')).toBe('400ms');
    expect(classes.has(KEYPAD_CELEBRATE_CLASS)).toBe(true);
    expect(classes.has(KEYPAD_CELEBRATE_SIX_CLASS)).toBe(false);

    triggerKeypadCelebration(el, 6);
    expect(styleVars.get('--kp-duration')).toBe('680ms');
    expect(classes.has(KEYPAD_CELEBRATE_SIX_CLASS)).toBe(true);
    expect(classes.has(KEYPAD_CELEBRATE_CLASS)).toBe(false);

    clearKeypadCelebration(el);
    expect(classes.size).toBe(0);
  });

  it('globals.css carries both keyframes and a reduced-motion opt-out', () => {
    const css = read('src/app/globals.css');
    expect(css).toContain('@keyframes keypad-celebrate {');
    expect(css).toContain('@keyframes keypad-celebrate-six {');
    expect(css).toContain('.keypad-celebrate { animation: keypad-celebrate');
    expect(css).toContain('.keypad-celebrate-six { animation: keypad-celebrate-six');
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{\s*\.keypad-celebrate, \.keypad-celebrate-six \{ animation: none; \}/);
  });

  it('both keypad grids (mobile + desktop) wire the celebration without touching the scoring call', () => {
    const client = read('src/app/matches/score/[matchId]/client.tsx');
    expect(client.split('triggerKeypadCelebration(e.currentTarget, item.run); handleScoreRun(item.run);').length - 1).toBe(2);
    expect(client.split('clearKeypadCelebration(e.currentTarget)').length - 1).toBe(2);
  });
});
