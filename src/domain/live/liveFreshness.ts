/**
 * Live freshness tiers (2026-12-20, TAIMUR's live-expiry order).
 *
 * One `updatedAtMs`, three presentation tiers, shared by every
 * viewer surface so they can never disagree:
 *  - 'live':   updated < 45 min ago — pulsing LIVE badge, listed.
 *  - 'paused': 45 min .. format cap — scorer offline / long break;
 *              still listed but muted, "last update Xm ago", no
 *              pulse and no gold.
 *  - 'ended':  past the format cap (or not a live doc at all) —
 *              removed from LIVE lists/badges; the broadcast page
 *              shows its ended state over the last scorecard.
 *
 * Cap by overs: max(2h, overs × 9min + 1h), overs clamped to 50 —
 * 6ov → 2h, 10ov → 2.5h, 20ov → 4h, 50ov → 8.5h. A flat 3h would
 * cut genuine ODI / rain-delayed games. Unknown overs fall back to
 * the T20 cap (4h).
 *
 * Pure and clock-injected: surfaces pass Date.now() and re-render
 * on their existing 60s tick.
 */

export const LIVE_PAUSED_AFTER_MS = 45 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;
const MIN_CAP_MS = 2 * HOUR_MS;
const DEFAULT_CAP_MS = 4 * HOUR_MS;
/** Widest cap any doc can have (50 overs) — the viewer list query
 * window, so abandoned docs older than this can never crowd the
 * limit-50 result set. */
export const LIVE_MAX_CAP_MS = 8.5 * HOUR_MS;

export type LiveFreshness = 'live' | 'paused' | 'ended';

/** The subset of a live document freshness needs. */
export interface LiveFreshnessDoc {
  status?: string;
  updatedAtMs?: number;
  formatLabel?: string;
  current?: { totalOvers?: number } | null;
}

/** Overs allocation from the snapshot, else parsed from the
 * format label ("T20", "T10", "ODI · 50 overs", "6 overs"). */
export function liveDocOvers(doc: LiveFreshnessDoc): number | null {
  const fromCurrent = doc.current?.totalOvers;
  if (typeof fromCurrent === 'number' && Number.isFinite(fromCurrent) && fromCurrent > 0) {
    return fromCurrent;
  }
  const label = doc.formatLabel ?? '';
  if (/^T20\b/.test(label)) return 20;
  if (/^T10\b/.test(label)) return 10;
  if (/^ODI\b/.test(label)) return 50;
  const m = label.match(/^(\d+(?:\.\d+)?)\s*overs?\b/i);
  if (m) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

/** Presentation cap for a format: max(2h, overs × 9min + 1h). */
export function liveCapMs(overs: number | null | undefined): number {
  if (overs == null || !Number.isFinite(overs) || overs <= 0) return DEFAULT_CAP_MS;
  const clamped = Math.min(overs, 50);
  return Math.max(MIN_CAP_MS, clamped * 9 * 60 * 1000 + HOUR_MS);
}

export function liveFreshness(doc: LiveFreshnessDoc, now: number): LiveFreshness {
  if (doc.status !== 'live') return 'ended';
  const updated = doc.updatedAtMs ?? 0;
  if (!Number.isFinite(updated) || updated <= 0) return 'ended';
  // Forged future timestamps are clamped on normalize; clamp here
  // too so age can never go negative and pin a doc live forever.
  const age = now - Math.min(updated, now);
  if (age < LIVE_PAUSED_AFTER_MS) return 'live';
  if (age < liveCapMs(liveDocOvers(doc))) return 'paused';
  return 'ended';
}

export function isLiveNow(doc: LiveFreshnessDoc, now: number): boolean {
  return liveFreshness(doc, now) === 'live';
}

/** Still listed (live or paused) — past-cap docs drop out. */
export function isLiveVisible(doc: LiveFreshnessDoc, now: number): boolean {
  return liveFreshness(doc, now) !== 'ended';
}

/** Whole minutes since the last publish, for "last update Xm ago". */
export function liveMinutesAgo(doc: LiveFreshnessDoc, now: number): number {
  const updated = doc.updatedAtMs ?? 0;
  if (!Number.isFinite(updated) || updated <= 0) return 0;
  return Math.max(0, Math.floor((now - Math.min(updated, now)) / 60_000));
}

/** A tournament's badge state from its live docs: any truly-live
 * doc wins, else any paused doc, else nothing. */
export function tournamentFreshness(
  docs: readonly (LiveFreshnessDoc & { tournamentName?: string | null })[],
  tournamentName: string,
  now: number,
): 'live' | 'paused' | null {
  let paused = false;
  for (const d of docs) {
    if (d.tournamentName !== tournamentName) continue;
    const tier = liveFreshness(d, now);
    if (tier === 'live') return 'live';
    if (tier === 'paused') paused = true;
  }
  return paused ? 'paused' : null;
}
