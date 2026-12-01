/**
 * Wagon Wheel — shot-direction zones (Live improvement programme
 * Phase 4, reviving TAIMUR's approved 2026-11-15 mockup).
 *
 * Eight SEMANTIC zones, always relative to the batter (identical
 * meaning for right- and left-handers, broadcast-style):
 *
 *   0 Third Man · 1 Point · 2 Cover · 3 Long Off
 *   4 Long On · 5 Midwicket · 6 Square Leg · 7 Fine Leg
 *
 * i.e. starting behind square on the off side, sweeping through the
 * off side, down the ground, and around the leg side. Capture UIs
 * draw the field from the striker's viewpoint and mirror it for a
 * left-handed striker, but the RECORDED value is always the
 * semantic zone — a left-hander's Point is still 1.
 *
 * Attribution rule (shared by the career profile and the live
 * snapshot): a delivery counts only when it carries a valid zone
 * AND the runs came off the bat — never a wide, byes or leg-byes
 * (a no-ball's bat runs DO count; its penalty run does not, since
 * only `runsScored` is credited).
 */

import type { DomainEvent } from './types';
import { cleanPlayerName } from './formatters';

export const SHOT_ZONE_NAMES = [
  'Third Man',
  'Point',
  'Cover',
  'Long Off',
  'Long On',
  'Midwicket',
  'Square Leg',
  'Fine Leg',
] as const;

export const SHOT_ZONE_COUNT = SHOT_ZONE_NAMES.length;

/** A stored zone is valid only as an integer in [0, 7]. Anything
 * else (out of range, fractional, non-number) is ignored — never
 * thrown on — so a corrupt or hand-edited log degrades to "no
 * zone" instead of breaking scoring or replay. */
export function isValidShotZone(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value < SHOT_ZONE_COUNT
  );
}

/** Returns the zone when valid, else undefined (the "absent" form
 * every payload uses). */
export function normalizeShotZone(value: unknown): number | undefined {
  return isValidShotZone(value) ? value : undefined;
}

/**
 * Wedge centre angle for a zone, in degrees, for an SVG drawn with
 * 0° pointing UP (the bowler's end) and angles increasing CLOCKWISE
 * — the striker's viewpoint for a RIGHT-hander (off side to the
 * right, as in the approved mockup). Each zone spans 45°.
 *
 *   Long Off 22.5° · Cover 67.5° · Point 112.5° · Third Man 157.5°
 *   Fine Leg 202.5° · Square Leg 247.5° · Midwicket 292.5° · Long On 337.5°
 *
 * For a left-handed striker the field mirrors horizontally, so the
 * drawn angle is 360 − centre; the semantic zone is unchanged.
 */
export function shotZoneCenterAngle(zone: number, leftHanded: boolean): number {
  // Clockwise-from-top order starting at Long Off (zone 3).
  const clockwiseOrder = [3, 2, 1, 0, 7, 6, 5, 4];
  const idx = clockwiseOrder.indexOf(zone);
  const center = idx >= 0 ? idx * 45 + 22.5 : 0;
  return leftHanded ? (360 - center) % 360 : center;
}

/** Minimal ball-payload shape the aggregation reads (the engine's
 * BALL_SCORED payload; also matches the live builder's view of it). */
export interface ZonedBallPayload {
  shotZone?: unknown;
  runsScored?: number;
  isWide?: boolean;
  isByes?: boolean;
  isLegByes?: boolean;
  striker?: string;
}

/** True when a ball payload carries a usable off-the-bat zone. */
export function zonedBatRuns(p: ZonedBallPayload): number | null {
  if (!isValidShotZone(p.shotZone)) return null;
  if (p.isWide || p.isByes || p.isLegByes) return null;
  return p.runsScored ?? 0;
}

export interface WagonAggregate {
  /** Runs off the bat per zone, always length 8. */
  runsByZone: number[];
  /** Zoned deliveries per zone, always length 8. */
  shotsByZone: number[];
  totalRuns: number;
  totalShots: number;
}

export function emptyWagonAggregate(): WagonAggregate {
  return {
    runsByZone: new Array(SHOT_ZONE_COUNT).fill(0),
    shotsByZone: new Array(SHOT_ZONE_COUNT).fill(0),
    totalRuns: 0,
    totalShots: 0,
  };
}

/** Fold one ball payload into an aggregate (mutates and returns it). */
export function addBallToWagon(agg: WagonAggregate, p: ZonedBallPayload): WagonAggregate {
  const runs = zonedBatRuns(p);
  if (runs === null) return agg;
  const zone = p.shotZone as number;
  agg.runsByZone[zone] += runs;
  agg.shotsByZone[zone] += 1;
  agg.totalRuns += runs;
  agg.totalShots += 1;
  return agg;
}

/**
 * Aggregate zoned shots over an event log. When `batterNames` is
 * given (cleaned names, any case), only balls faced by one of those
 * names count — the career profile passes the player's recorded
 * name variants. Without it, every batter is aggregated together.
 * Returns null when no zoned shot exists at all, so callers can
 * hide the section entirely.
 */
export function aggregateWagonFromEvents(
  events: readonly DomainEvent[],
  batterNames?: ReadonlySet<string>,
): WagonAggregate | null {
  const wanted = batterNames
    ? new Set([...batterNames].map((n) => cleanPlayerName(n).toLowerCase()))
    : null;
  const agg = emptyWagonAggregate();
  for (const ev of events) {
    if (ev.type !== 'BALL_SCORED') continue;
    const p = (ev.payload ?? {}) as ZonedBallPayload;
    if (wanted) {
      const striker = cleanPlayerName(p.striker ?? '').toLowerCase();
      if (!striker || !wanted.has(striker)) continue;
    }
    addBallToWagon(agg, p);
  }
  return agg.totalShots > 0 ? agg : null;
}

/** Per-batter wagon aggregates for one innings' ball payloads (the
 * live snapshot's shape): one entry per batter with ≥1 zoned shot,
 * in first-appearance order. Returns null when nobody has one. */
export interface WagonBatterAggregate {
  name: string;
  runsByZone: number[];
  /** Zoned deliveries per zone, always length 8. */
  shotsByZone: number[];
  shots: number;
}

export function aggregateWagonByBatter(
  payloads: readonly ZonedBallPayload[],
): WagonBatterAggregate[] | null {
  const byName = new Map<string, WagonAggregate>();
  const order: string[] = [];
  for (const p of payloads) {
    if (zonedBatRuns(p) === null) continue;
    const name = (p.striker ?? '').trim();
    if (!name) continue;
    let agg = byName.get(name);
    if (!agg) {
      agg = emptyWagonAggregate();
      byName.set(name, agg);
      order.push(name);
    }
    addBallToWagon(agg, p);
  }
  if (order.length === 0) return null;
  return order.map((name) => {
    const agg = byName.get(name)!;
    return {
      name,
      runsByZone: agg.runsByZone,
      shotsByZone: agg.shotsByZone,
      shots: agg.totalShots,
    };
  });
}

/** The strongest zone of an aggregate (most runs; ties break to
 * the most shots, then the lowest zone index), with its share of
 * total runs as a whole percent. Null when there are no runs. */
export function strongestZone(
  agg: Pick<WagonAggregate, 'runsByZone' | 'shotsByZone' | 'totalRuns'>,
): { zone: number; name: string; runs: number; pct: number } | null {
  if (agg.totalRuns <= 0) return null;
  let best = -1;
  for (let z = 0; z < SHOT_ZONE_COUNT; z++) {
    if (agg.runsByZone[z] <= 0) continue;
    if (
      best < 0 ||
      agg.runsByZone[z] > agg.runsByZone[best] ||
      (agg.runsByZone[z] === agg.runsByZone[best] &&
        agg.shotsByZone[z] > agg.shotsByZone[best])
    ) {
      best = z;
    }
  }
  if (best < 0) return null;
  return {
    zone: best,
    name: SHOT_ZONE_NAMES[best],
    runs: agg.runsByZone[best],
    pct: Math.round((agg.runsByZone[best] / agg.totalRuns) * 100),
  };
}
