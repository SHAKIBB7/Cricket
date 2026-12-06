/**
 * Keypad press celebration (TAIMUR, 2026-12-06) — international-style
 * premium interaction feedback for the run-scoring buttons.
 *
 * Intensity scales with the run value: duration, press depth (dip),
 * rebound and glow all grow from 0 (minimum) to 6 (maximum — a longer,
 * double-pulse celebration). The effect is pure CSS animation on
 * transform / filter / box-shadow, driven by direct DOM class +
 * custom-property writes: it never touches React state, never awaits
 * anything, and the scoring handler fires in the same click — rapid
 * consecutive scoring is never blocked. Re-triggering restarts the
 * animation via a forced reflow, so fast tapping always replays it.
 */

import { KEYPAD_GLOW } from '@/lib/theme/palette-constants';

export interface KeypadTier {
  /** Animation duration in ms — grows with the run value. */
  durationMs: number;
  /** Deepest press scale (1 = none) — deeper for bigger runs. */
  dip: number;
  /** Rebound overshoot scale on release. */
  rebound: number;
  /** Glow colour (rgba) flashed around the button at the dip. */
  glow: string;
  /** The SIX gets its own longer double-pulse keyframe. */
  celebration: boolean;
}

export const KEYPAD_TIERS: Record<number, KeypadTier> = {
  0: { durationMs: 180, dip: 0.97, rebound: 1.0, glow: KEYPAD_GLOW.dot, celebration: false },
  1: { durationMs: 220, dip: 0.955, rebound: 1.01, glow: KEYPAD_GLOW.single, celebration: false },
  2: { durationMs: 260, dip: 0.945, rebound: 1.015, glow: KEYPAD_GLOW.double, celebration: false },
  3: { durationMs: 300, dip: 0.935, rebound: 1.02, glow: KEYPAD_GLOW.three, celebration: false },
  4: { durationMs: 400, dip: 0.91, rebound: 1.03, glow: KEYPAD_GLOW.four, celebration: false },
  6: { durationMs: 680, dip: 0.88, rebound: 1.05, glow: KEYPAD_GLOW.six, celebration: true },
};

export const KEYPAD_CELEBRATE_CLASS = 'keypad-celebrate';
export const KEYPAD_CELEBRATE_SIX_CLASS = 'keypad-celebrate-six';

/**
 * Fire (or restart) the press celebration on a keypad button.
 * Safe to call on every tap, however fast they come.
 */
export function triggerKeypadCelebration(el: HTMLElement, run: number): void {
  const tier = KEYPAD_TIERS[run] ?? KEYPAD_TIERS[0];
  el.style.setProperty('--kp-duration', `${tier.durationMs}ms`);
  el.style.setProperty('--kp-dip', String(tier.dip));
  el.style.setProperty('--kp-rebound', String(tier.rebound));
  el.style.setProperty('--kp-glow', tier.glow);
  el.classList.remove(KEYPAD_CELEBRATE_CLASS, KEYPAD_CELEBRATE_SIX_CLASS);
  // Forced reflow: without it, re-adding the class in the same frame
  // would not restart the animation on rapid consecutive taps.
  void el.offsetWidth;
  el.classList.add(tier.celebration ? KEYPAD_CELEBRATE_SIX_CLASS : KEYPAD_CELEBRATE_CLASS);
}

/** Remove the celebration classes once the animation has finished. */
export function clearKeypadCelebration(el: HTMLElement): void {
  el.classList.remove(KEYPAD_CELEBRATE_CLASS, KEYPAD_CELEBRATE_SIX_CLASS);
}
