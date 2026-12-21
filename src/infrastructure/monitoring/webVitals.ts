/**
 * Web Vitals sampling (Offline Phase 4, 2026-12-21).
 *
 * Observes LCP / CLS / INP with PerformanceObserver and reports
 * ONLY poor values, from a 10% session sample, to Sentry — so a
 * real-device regression (slow phone, heavy route) becomes
 * visible without burning the free-tier quota on healthy loads.
 * Inert without a Sentry DSN (captureClientVital checks), never
 * throws, no new dependency (the web-vitals package would add
 * bundle weight to every route for three observers).
 */
import { captureClientVital } from './sentryClient';

export type VitalName = 'LCP' | 'CLS' | 'INP';

/** Poor thresholds (web.dev): above these a vital needs work. */
export const VITAL_POOR_THRESHOLDS: Record<VitalName, number> = {
  LCP: 2500,
  CLS: 0.1,
  INP: 200,
};

export const VITAL_SAMPLE_RATE = 0.1;

export function isPoorVital(name: VitalName, value: number): boolean {
  return Number.isFinite(value) && value > VITAL_POOR_THRESHOLDS[name];
}

/** Deterministic per-session sample decision (injectable for tests). */
export function isSampledSession(random: number = Math.random()): boolean {
  return random < VITAL_SAMPLE_RATE;
}

let started = false;

/**
 * Start observing. Idempotent, browser-only, sampled. Reports
 * each poor vital at most once per page load, on page hide
 * (final LCP/CLS values) or as soon as INP crosses poor.
 */
export function initWebVitals(): void {
  if (started || typeof window === 'undefined') return;
  if (!process.env.NEXT_PUBLIC_SENTRY_DSN) return;
  if (typeof PerformanceObserver === 'undefined') return;
  if (!isSampledSession()) return;
  started = true;

  const route = window.location.pathname;
  const reported = new Set<VitalName>();
  let lcp = 0;
  let cls = 0;

  const report = (name: VitalName, value: number) => {
    if (reported.has(name) || !isPoorVital(name, value)) return;
    reported.add(name);
    captureClientVital(name, Math.round(value * 1000) / 1000, route);
  };

  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) lcp = Math.max(lcp, e.startTime);
    }).observe({ type: 'largest-contentful-paint', buffered: true });

    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        const shift = e as PerformanceEntry & { value?: number; hadRecentInput?: boolean };
        if (!shift.hadRecentInput && typeof shift.value === 'number') cls += shift.value;
      }
    }).observe({ type: 'layout-shift', buffered: true });

    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        const dur = (e as PerformanceEntry & { duration?: number }).duration ?? 0;
        if (dur > 0) report('INP', dur);
      }
    }).observe({ type: 'event', buffered: true, durationThreshold: 40 } as PerformanceObserverInit);

    const flush = () => { report('LCP', lcp); report('CLS', cls); };
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
    window.addEventListener('pagehide', flush);
  } catch {
    // Monitoring must never break the app (unsupported entry types).
  }
}
