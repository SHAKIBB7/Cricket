/**
 * Micro-interactions pass (2026-12-08) — structural pins.
 *
 * The pass added press feedback, entrances and number ticks
 * across the app using ONLY the existing motion system
 * (framer-motion tokens, Entrance/Reveal, MotionNumber) and
 * transform/opacity. These pins hold the load-bearing shapes so
 * a future refactor cannot silently drop them:
 *  - toasts must keep their exit phase (leaving -> EXIT_MS ->
 *    unmount) instead of vanishing in the dismissal tick;
 *  - the scoring cockpit's secondary statistics (CRR, balls
 *    left) stay PLAIN — the navjank H3 decision the audit missed
 *    (see the dedicated test below);
 *  - the live page's tab underline is a shared layoutId element
 *    and its hero score ticks;
 *  - the Players list uses the shared load-reveal pattern;
 *  - the wagon sector tap flash and the chip-pop CSS exist.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (rel: string) =>
  readFileSync(join(process.cwd(), rel), 'utf8');

const appToast = read('src/components/common/AppToast.tsx');
const scoreClient = read('src/app/matches/score/[matchId]/client.tsx');
const liveClient = read('src/app/live/[matchId]/client.tsx');
const playersPage = read('src/app/players/page.tsx');
const globalsCss = read('src/app/globals.css');
const picker = read('src/components/scoring/ShotZonePicker.tsx');

describe('micro-interactions pass (2026-12-08)', () => {
  it('toasts leave in two phases so the exit animation plays', () => {
    expect(appToast).toContain('leaving: true');
    expect(appToast).toContain('EXIT_MS');
    expect(appToast).toContain('show={!t.leaving}');
  });

  it('the scoring cockpit keeps CRR / balls-left as plain text (navjank H3 decision)', () => {
    // The audit proposed rolling these like the totals, but the
    // H3 pin (rolling-number-odometer-suite) deliberately
    // de-rolled the secondary chase statistics — digit tracks on
    // every scored ball were a jank source on the scorer's
    // device. The pass respects that decision: the LIVE viewer
    // hero ticks (snapshot-rate updates), the cockpit does not.
    expect(scoreClient).not.toContain('<MotionNumber value={crr.toFixed(2)}');
    expect(scoreClient).not.toContain('<MotionNumber value={remainingBalls} />');
  });

  it('live hero score ticks and the tab underline is a shared layout element', () => {
    expect(liveClient).toContain('MotionNumber value={heroInn.runs}');
    expect(liveClient).toContain('WicketFlashNumber key={`${matchId}-${heroInn.inningsNumber}`} testId="live-score-wickets" value={heroInn.wickets}');
    expect(liveClient).toContain('layoutId="live-tab-underline"');
    expect(liveClient).toContain('chip-pop');
  });

  it('players list uses the shared load-reveal pattern', () => {
    expect(playersPage).toContain('useLoadReveal(loading)');
    expect(playersPage).toContain('showSkeleton');
    expect(playersPage).toContain('<RevealGroup active={reveal}>');
  });

  it('sector tap flash and chip pop CSS exist', () => {
    expect(globalsCss).toContain('.shot-zone-sector:active');
    expect(globalsCss).toContain('.chip-pop');
    const sectors = picker.match(/shot-zone-sector/g) ?? [];
    expect(sectors).toHaveLength(2);
  });
});
