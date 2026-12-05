/**
 * Per-device "Wagon Wheel capture" preference (TAIMUR, 2026-12-06).
 *
 * The shot-zone prompt after a scored ball is OPT-IN: this flag is
 * the scorer's device-level choice, flipped from the switch inside
 * the Match Info modal on the score page. It is deliberately NOT
 * match data — it never enters the scorecard, the event log or a
 * sync payload, so it survives scorecard rewrites unchanged.
 *
 * Default is OFF: a device that has never stored the key gets
 * `false`, and the zone prompt never appears. Client-only — call
 * from effects and handlers, never during render.
 */

const WAGON_WHEEL_KEY = 'csp:wagonWheelEnabled';

export function getWagonWheelEnabled(): boolean {
  try {
    return window.localStorage.getItem(WAGON_WHEEL_KEY) === '1';
  } catch {
    return false;
  }
}

export function setWagonWheelEnabled(on: boolean): void {
  try {
    if (on) window.localStorage.setItem(WAGON_WHEEL_KEY, '1');
    else window.localStorage.removeItem(WAGON_WHEEL_KEY);
  } catch {
    // Storage unavailable (private mode / quota): the in-memory
    // state on the score page still honours the toggle for this
    // session; it simply will not persist to the next visit.
  }
}
