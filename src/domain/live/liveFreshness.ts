/**
 * Live freshness (2026-12-20, TAIMUR's live-expiry orders).
 *
 * One `updatedAtMs`, two states, shared by every viewer surface
 * so they can never disagree:
 *  - 'live':  updated < 45 min ago — pulsing LIVE badge, listed.
 *  - 'ended': 45 min or more without an update (or not a live doc
 *             at all) — live is fully OFF: removed from LIVE
 *             lists/badges; the broadcast page shows its ended
 *             state over the last scorecard. TAIMUR chose this
 *             hard-off over the earlier Paused tier the same day.
 *
 * The scorer heartbeat (5 min while Go Live is on and the scoring
 * page is open) means a present scorer never ages out; if the
 * scorer returns and publishes again, the match revives as live.
 *
 * The overs-based cap below no longer gates live presentation —
 * it survives only as the retention window for a completed
 * match's points table on the tournament hub.
 *
 * Pure and clock-injected: surfaces pass Date.now() and re-render
 * on their existing 60s tick.
 */

/** No update for this long = live fully off (TAIMUR, 2026-12-20). */
export const LIVE_OFF_AFTER_MS = 45 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;
const MIN_CAP_MS = 2 * HOUR_MS;
const DEFAULT_CAP_MS = 4 * HOUR_MS;
/** Widest cap any doc can have (50 overs). */
export const LIVE_MAX_CAP_MS = 8.5 * HOUR_MS;

export type LiveFreshness = 'live' | 'ended';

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

/** Completed-table retention cap for a format:
 * max(2h, overs × 9min + 1h). No longer gates live. */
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
  return age < LIVE_OFF_AFTER_MS ? 'live' : 'ended';
}

export function isLiveNow(doc: LiveFreshnessDoc, now: number): boolean {
  return liveFreshness(doc, now) === 'live';
}

/** Listed on live surfaces — identical to live since the
 * 45-min hard-off removed the paused tier. */
export function isLiveVisible(doc: LiveFreshnessDoc, now: number): boolean {
  return isLiveNow(doc, now);
}

/** Whole minutes since the last publish, for the ended line. */
export function liveMinutesAgo(doc: LiveFreshnessDoc, now: number): number {
  const updated = doc.updatedAtMs ?? 0;
  if (!Number.isFinite(updated) || updated <= 0) return 0;
  return Math.max(0, Math.floor((now - Math.min(updated, now)) / 60_000));
}

/** A tournament's badge state from its live docs: 'live' when
 * any doc is truly live, else nothing (45-min hard-off). */
export function tournamentFreshness(
  docs: readonly (LiveFreshnessDoc & { tournamentName?: string | null })[],
  tournamentName: string,
  now: number,
): 'live' | null {
  for (const d of docs) {
    if (d.tournamentName !== tournamentName) continue;
    if (liveFreshness(d, now) === 'live') return 'live';
  }
  return null;
}

/** Earliest live-start (epoch ms) among a tournament's truly-live
 * docs, for the "Live since …" line on tournament cards. Null
 * when nothing is live or no doc carries a parseable start. */
export function tournamentLiveSinceMs(
  docs: readonly (LiveFreshnessDoc & { tournamentName?: string | null; startedAt?: string })[],
  tournamentName: string,
  now: number,
): number | null {
  let earliest: number | null = null;
  for (const d of docs) {
    if (d.tournamentName !== tournamentName) continue;
    if (liveFreshness(d, now) !== 'live') continue;
    const ms = Date.parse(d.startedAt ?? '');
    if (!Number.isFinite(ms) || ms <= 0 || ms > now) continue;
    if (earliest == null || ms < earliest) earliest = ms;
  }
  return earliest;
}

/** "2:10 PM" (EN) / Bengali-digit equivalent, or null when the
 * start stamp is missing/unparseable/in the future — old docs
 * without an honest start simply hide the line. */
export function liveSinceTimeLabel(
  startedAt: string | number | null | undefined,
  language: string,
  now: number,
): string | null {
  const ms = typeof startedAt === 'number' ? startedAt : Date.parse(startedAt ?? '');
  if (!Number.isFinite(ms) || ms <= 0 || ms > now) return null;
  return new Date(ms).toLocaleTimeString(language === 'bn' ? 'bn-BD' : 'en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });
}
